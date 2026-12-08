/**
 * OSMから取り出した道路（GeoJSON）を、ゲーム用の道路ネットワーク（network.json）に変換する。
 *
 * 使い方:
 *   node tools/road/build-network.ts work/osm/c1_area.geojson apps/client/public/data/road
 *
 * やっていること:
 *   1. 道路を交差点・JCT（他の道路と共有している点）で区切って「エッジ」にする
 *   2. 一方通行の向きをそろえる
 *   3. 車線数・幅・制限速度を決める（タグがなければ道路の種類から推定）
 *   4. 高さを決める（高架・トンネル・掘割をタグから推定し、つなぎ目はなめらかに坂にする）
 *   5. 高速道路どうしのつながり（次に進めるエッジ）を作る
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ORIGIN, lonLatToLocal } from '../../packages/shared/src/geo.ts'
import type { EdgeData, NetworkData, PointData, RoadKind } from '../../packages/shared/src/network.ts'

interface Feature {
  geometry: { type: 'LineString' | 'Point'; coordinates: any }
  properties: Record<string, any>
}

const [src, outDir] = process.argv.slice(2)
if (!src || !outDir) {
  console.error('使い方: node tools/road/build-network.ts <入力.geojson> <出力フォルダ>')
  process.exit(1)
}

const geo = JSON.parse(readFileSync(src, 'utf8')) as { features: Feature[] }
const ways = geo.features.filter((f) => f.geometry.type === 'LineString')
const pointFeatures = geo.features.filter((f) => f.geometry.type === 'Point')

// ---- 1. 交差点で区切る ----
const usage = new Map<number, number>()
for (const w of ways) {
  for (const id of w.properties.node_ids as number[]) usage.set(id, (usage.get(id) ?? 0) + 1)
}

interface Piece {
  props: Record<string, any>
  ids: number[]
  xz: [number, number][]
}

const pieces: Piece[] = []
for (const w of ways) {
  const ids = w.properties.node_ids as number[]
  const coords = w.geometry.coordinates as [number, number][]
  let startIdx = 0
  for (let i = 1; i < ids.length; i++) {
    const isLast = i === ids.length - 1
    if (isLast || (usage.get(ids[i]) ?? 0) > 1) {
      const sl = ids.slice(startIdx, i + 1)
      const xz = coords.slice(startIdx, i + 1).map(([lon, lat]) => lonLatToLocal(lon, lat))
      pieces.push({ props: w.properties, ids: sl, xz })
      startIdx = i
    }
  }
}

// ---- 2〜3. 向き・車線・幅・制限速度 ----
function kindOf(hw: string): { kind: RoadKind; link: boolean } {
  const link = hw.endsWith('_link')
  const base = hw.replace('_link', '')
  const kind = (['motorway', 'trunk', 'primary', 'secondary'].includes(base) ? base : 'secondary') as RoadKind
  return { kind, link }
}

function onewayOf(props: Record<string, any>, kind: RoadKind): 1 | 0 | -1 {
  const o = props.oneway
  if (o === '-1') return -1
  if (o === 'yes' || o === 'true' || o === '1') return 1
  if (o === 'no') return 0
  // 高速道路（ランプ含む）は、タグがなくても一方通行として扱う
  if (kind === 'motorway') return 1
  if (props.junction === 'roundabout') return 1
  return 0
}

function lanesOf(props: Record<string, any>, kind: RoadKind, link: boolean, oneway: boolean): number {
  const n = Math.round(parseFloat(props.lanes))
  if (Number.isFinite(n) && n > 0) return Math.min(n, 6)
  if (kind === 'motorway') return link ? 1 : 2
  if (kind === 'trunk') return oneway ? 2 : 4
  if (kind === 'primary') return oneway ? 2 : 2
  return oneway ? 1 : 2
}

function limitOf(props: Record<string, any>, kind: RoadKind, link: boolean): number {
  const m = parseInt(String(props.maxspeed ?? ''), 10)
  if (Number.isFinite(m) && m > 0) return m
  if (kind === 'motorway') return link ? 40 : 60
  if (kind === 'trunk') return 60
  if (kind === 'primary') return 50
  return 40
}

/** タグから「その道路の本来の高さ」を推定する */
function targetHeight(props: Record<string, any>, kind: RoadKind): number {
  const layer = parseInt(props.layer ?? '0', 10) || 0
  const tunnel = props.tunnel && props.tunnel !== 'no'
  const bridge = props.bridge && props.bridge !== 'no'
  if (kind !== 'motorway') return tunnel ? -6 : 0
  if (tunnel) return Math.min(-8, layer * 7 - 1)
  if (bridge) return 8 + Math.max(0, layer - 1) * 7
  if (layer < 0) return layer * 6 // 掘割
  if (layer > 0) return layer * 7
  return 0
}

/** 長い直線は点を足して、坂を表現できるようにする */
function densify(xz: [number, number][], maxLen: number): [number, number][] {
  const out: [number, number][] = [xz[0]]
  for (let i = 1; i < xz.length; i++) {
    const [x0, z0] = xz[i - 1]
    const [x1, z1] = xz[i]
    const len = Math.hypot(x1 - x0, z1 - z0)
    const n = Math.ceil(len / maxLen)
    for (let k = 1; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n])
    out.push([x1, z1])
  }
  return out
}

interface Draft {
  from: number
  to: number
  xz: [number, number][]
  props: Record<string, any>
  kind: RoadKind
  link: boolean
  oneway: boolean
  lanes: number
  target: number
}

const drafts: Draft[] = []
for (const p of pieces) {
  const { kind, link } = kindOf(p.props.highway)
  const ow = onewayOf(p.props, kind)
  let ids = p.ids
  let xz = p.xz
  if (ow === -1) {
    ids = [...ids].reverse()
    xz = [...xz].reverse()
  }
  // 同じ点が続く（長さゼロ）は除外
  if (xz.length < 2) continue
  drafts.push({
    from: ids[0],
    to: ids[ids.length - 1],
    xz: densify(xz, kind === 'motorway' ? 15 : 30),
    props: p.props,
    kind,
    link,
    oneway: ow !== 0,
    lanes: lanesOf(p.props, kind, link, ow !== 0),
    target: targetHeight(p.props, kind),
  })
}

// ---- 4. 高さ ----
// ノードの高さ = つながっている道路の高さの平均。一般道が1本でもつながっていれば地面（0）
const nodeHeights = new Map<number, number[]>()
const groundNodes = new Set<number>()
for (const d of drafts) {
  for (const n of [d.from, d.to]) {
    if (d.kind !== 'motorway') groundNodes.add(n)
    let list = nodeHeights.get(n)
    if (!list) nodeHeights.set(n, (list = []))
    list.push(d.target)
  }
}
function nodeHeight(n: number): number {
  if (groundNodes.has(n)) return 0
  const list = nodeHeights.get(n)!
  return list.reduce((a, b) => a + b, 0) / list.length
}
const smooth = (t: number) => t * t * (3 - 2 * t)

const r2 = (v: number) => Math.round(v * 100) / 100

const edges: EdgeData[] = drafts.map((d, id) => {
  const cum: number[] = [0]
  for (let i = 1; i < d.xz.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(d.xz[i][0] - d.xz[i - 1][0], d.xz[i][1] - d.xz[i - 1][1]))
  }
  const len = cum[cum.length - 1]
  const hs = nodeHeight(d.from)
  const he = nodeHeight(d.to)
  const blend = Math.min(220, len / 2)
  const pts: number[] = []
  for (let i = 0; i < d.xz.length; i++) {
    const s = cum[i]
    const e = len - s
    let h = d.target
    if (blend > 0 && s < blend) h = hs + (h - hs) * smooth(s / blend)
    if (blend > 0 && e < blend) h = he + (h - he) * smooth(e / blend)
    pts.push(r2(d.xz[i][0]), r2(h), r2(d.xz[i][1]))
  }
  const perDir = d.oneway ? d.lanes : Math.max(1, Math.round(d.lanes / 2))
  const width =
    d.kind === 'motorway'
      ? perDir * 3.5 + (d.link ? 1.5 : 2.5)
      : (d.oneway ? d.lanes : perDir * 2) * 3.25 + 1.0
  const tunnel = !!d.props.tunnel && d.props.tunnel !== 'no'
  const bridge = !!d.props.bridge && d.props.bridge !== 'no'
  return {
    id,
    from: d.from,
    to: d.to,
    pts,
    lanes: d.lanes,
    width: r2(width),
    limit: limitOf(d.props, d.kind, d.link),
    kind: d.kind,
    link: d.link,
    oneway: d.oneway,
    bridge,
    tunnel,
    name: d.props.name,
    ref: d.props.ref,
    next: [],
  }
})

// ---- 5. 高速道路のつながり ----
const byFrom = new Map<number, number[]>()
for (const e of edges) {
  if (!(e.oneway && e.kind === 'motorway')) continue
  let list = byFrom.get(e.from)
  if (!list) byFrom.set(e.from, (list = []))
  list.push(e.id)
}
for (const e of edges) {
  if (!(e.oneway && e.kind === 'motorway')) continue
  e.next = (byFrom.get(e.to) ?? []).filter((n) => edges[n].to !== e.from)
}

// ---- 点（信号・一時停止・JCT名） ----
const points: PointData[] = pointFeatures.map((f) => {
  const [x, z] = lonLatToLocal(f.geometry.coordinates[0], f.geometry.coordinates[1])
  const p: PointData = { kind: f.properties.kind, x: r2(x), z: r2(z) }
  if (f.properties.name) p.name = f.properties.name
  return p
})

const data: NetworkData = { version: 1, origin: { lat: ORIGIN.lat, lon: ORIGIN.lon }, edges, points }
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, 'network.json')
writeFileSync(outFile, JSON.stringify(data))

const sim = edges.filter((e) => e.oneway && e.kind === 'motorway')
const simLen = sim.reduce((a, e) => {
  let l = 0
  for (let i = 3; i < e.pts.length; i += 3) l += Math.hypot(e.pts[i] - e.pts[i - 3], e.pts[i + 2] - e.pts[i - 1])
  return a + l
}, 0)
console.log(`エッジ ${edges.length} 本（高速道路 ${sim.length} 本・延長 ${(simLen / 1000).toFixed(1)}km）`)
console.log(`点 ${points.length} 個 → ${outFile}`)
