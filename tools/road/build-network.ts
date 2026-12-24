/**
 * OSMから取り出した道路（GeoJSON）を、ゲーム用の道路ネットワーク（network.bin）に変換する。
 *
 * 使い方:
 *   node tools/road/build-network.ts work/osm/c1_area.geojson apps/client/public/data/road [work/jartic/regs_c1.csv]
 *        [--terrain apps/client/public/data/terrain/heightmap.json] [--decks work/plateau/bridge_decks.bin]
 *   （3つ目に JARTIC の交通規制情報を渡すと、制限速度・駐車禁止・方向規制などを当てはめる）
 *   （--terrain を渡すと、道路の高さを地形の標高込みで決める（7.）。--decks は PLATEAU の橋の床版の高さ）
 *
 * やっていること:
 *   1. 道路を交差点・JCT（他の道路と共有している点）で区切って「エッジ」にする
 *   2. 一方通行の向きをそろえる
 *   3. 車線数・幅・制限速度を決める（タグがなければ道路の種類から推定）
 *   4. 高さを決める（高架・トンネル・掘割をタグから推定し、つなぎ目はなめらかに坂にする）
 *   5. 高速道路どうしのつながり（次に進めるエッジ）を作る
 *   6. 分岐・合流で、ランプが本線に重ならないように横へずらす（本線の隣の車線から分かれていく形にする）
 *   7. 高さを道路網全体でまとめて決める（地形・PLATEAU の橋・立体交差。tools/road/heights.ts）
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ORIGIN, lonLatToLocal } from '../../packages/shared/src/geo.ts'
import type { EdgeData, NetworkData, PointData, RoadKind, TurnData } from '../../packages/shared/src/network.ts'
import { encodeNetwork } from '../../packages/shared/src/networkCodec.ts'
import { AREA_PROFILE_NAME } from '../area.ts'
import { applyJartic } from './jartic.ts'
import { loadDecks, loadGround, solveHeights, type HeightInfo } from './heights.ts'

interface Feature {
  geometry: { type: 'LineString' | 'Point'; coordinates: any }
  properties: Record<string, any>
}

// 位置で決まる引数と、--terrain / --decks
const args: string[] = []
const flags: Record<string, string> = {}
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i]
    else args.push(argv[i])
  }
}
const [src, outDir, jarticCsv] = args
if (!src || !outDir) {
  console.error('使い方: node tools/road/build-network.ts <入力.geojson> <出力フォルダ>')
  process.exit(1)
}

console.log(`道路ネットワークを作ります: ${src} → ${outDir}`)
const geo = JSON.parse(readFileSync(src, 'utf8')) as { features: Feature[] }
console.log(`入力 ${geo.features.length} 件を読み込みました。交差点で区切って高さを決めます`)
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
  if (['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(base)) return { kind: base as RoadKind, link }
  if (base === 'service') return { kind: 'service', link: false }
  // unclassified・residential・living_street など
  return { kind: 'residential', link: false }
}

/** 細い道（区道・生活道路・施設内の道）か */
const isMinor = (k: RoadKind) => k === 'residential' || k === 'service'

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
  if (kind === 'secondary' || kind === 'tertiary') return oneway ? 1 : 2
  // 細い道は、センターラインのない1車線（すれ違い）
  return 1
}

/** 細い道の幅（width タグがあればそれ、なければ種類から） */
function minorWidth(props: Record<string, any>, kind: RoadKind, oneway: boolean): number {
  const w = parseFloat(String(props.width ?? ''))
  if (Number.isFinite(w) && w >= 2.5 && w <= 12) return w
  if (kind === 'service') return oneway ? 3.5 : 4.0
  return oneway ? 4.0 : 5.0
}

function limitOf(props: Record<string, any>, kind: RoadKind, link: boolean): number {
  const m = parseInt(String(props.maxspeed ?? ''), 10)
  if (Number.isFinite(m) && m > 0) return m
  if (kind === 'motorway') return link ? 40 : 60
  if (kind === 'trunk') return 60
  if (kind === 'primary') return 50
  if (kind === 'secondary' || kind === 'tertiary') return 40
  if (kind === 'residential') return 30
  return 20
}

/**
 * タグから「その道路の地面からの高さ（路面）」の目安を推定する。
 *
 * 首都高の高架は、PLATEAU の橋のモデル（中央区・港区・江東区などの約30%の区間）で測った
 * 「床版の上面 − 地面」の中央値に合わせてある: layer=2 で約9m、layer=3 で約13m（1段あたり約4.4m）。
 * 以前は 8m＋1段7m としていて、layer=3〜4 の区間（両国付近の6号向島線など）が実際より10m以上高かった。
 * layer は「上下の順番」で高さではないので、立体交差で足りない高さは tools/road/heights.ts が持ち上げる。
 * 一般道の橋は、川の橋が多いので地面＋0.5m を目安にし、道路をまたぐ陸橋は立体交差の条件で持ち上がる。
 */
function targetHeight(props: Record<string, any>, kind: RoadKind): number {
  const layer = parseInt(props.layer ?? '0', 10) || 0
  const tunnel = props.tunnel && props.tunnel !== 'no'
  const bridge = props.bridge && props.bridge !== 'no'
  if (kind !== 'motorway') return tunnel ? -6 : bridge || layer > 0 ? 0.5 : 0
  if (tunnel) return Math.min(-8, layer * 7 - 1)
  if (bridge || layer > 0) return Math.max(6.5, 4.4 * layer + 0.5)
  if (layer < 0) return layer * 6 // 掘割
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
    xz: densify(xz, kind === 'motorway' ? 10 : 30),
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
// （施設内の道 service は、首都高のパーキングなど高架の上にもあるので、高さを決めるのには使わない）
for (const d of drafts) {
  if (d.kind === 'service') continue
  for (const n of [d.from, d.to]) {
    if (d.kind !== 'motorway') groundNodes.add(n)
    let list = nodeHeights.get(n)
    if (!list) nodeHeights.set(n, (list = []))
    list.push(d.target)
  }
}
// service は、つながっている先の高さに合わせる
for (const d of drafts) {
  if (d.kind !== 'service') continue
  const hs = nodeHeights.has(d.from) ? nodeHeight(d.from) : 0
  const he = nodeHeights.has(d.to) ? nodeHeight(d.to) : 0
  if (Math.abs(hs) > 0.5 || Math.abs(he) > 0.5) d.target = (hs + he) / 2
}
function nodeHeight(n: number): number {
  if (groundNodes.has(n)) return 0
  const list = nodeHeights.get(n)
  if (!list) return 0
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
  const hs = d.kind === 'service' && !nodeHeights.has(d.from) ? d.target : nodeHeight(d.from)
  const he = d.kind === 'service' && !nodeHeights.has(d.to) ? d.target : nodeHeight(d.to)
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
      : isMinor(d.kind) && !Number.isFinite(parseFloat(d.props.lanes))
        ? minorWidth(d.props, d.kind, d.oneway)
        : (d.oneway ? d.lanes : perDir * 2) * (d.kind === 'tertiary' || isMinor(d.kind) ? 3.0 : 3.25) + 1.0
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
    // 行き先（案内標識に使う。ほとんどの道路には入っていない）
    ...(d.props.destination || d.props['destination:ref']
      ? { dest: String(d.props.destination ?? d.props['destination:ref']).replace(/;/g, '・') }
      : {}),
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


// ---- 6. 分岐・合流のランプを本線の隣へずらす ----
// OSM では、ランプの線は本線の中心線から枝分かれしている。そのままだと分岐の根元でランプが本線に重なり、
// 車線や壁が重なって見える。そこで、ランプを「本線の一番外側の車線の隣」から少しずつ離れていく形に直す。
{
  const LANE = 3.5
  const TAPER = 80 // 本線の隣の位置まで離れるのにかける距離（m）
  const sim = edges.filter((e) => e.oneway && e.kind === 'motorway')
  const outOf = new Map<number, EdgeData[]>()
  const inOf = new Map<number, EdgeData[]>()
  for (const e of sim) {
    ;(outOf.get(e.from) ?? outOf.set(e.from, []).get(e.from)!).push(e)
    ;(inOf.get(e.to) ?? inOf.set(e.to, []).get(e.to)!).push(e)
  }
  const score = (e: EdgeData, ref?: EdgeData) =>
    (e.link ? 0 : 100) + e.lanes * 10 + (ref && e.name && e.name === ref.name ? 5 : 0) + (ref && e.ref && e.ref === ref.ref ? 3 : 0)
  const ptsOf = (e: EdgeData, reverse: boolean): [number, number][] => {
    const out: [number, number][] = []
    for (let i = 0; i < e.pts.length; i += 3) out.push([e.pts[i], e.pts[i + 2]])
    return reverse ? out.reverse() : out
  }
  /** 本線の折れ線（分岐点から先 maxLen m。少し手前からも含める） */
  function mainPath(first: EdgeData, forward: boolean, before: EdgeData | undefined, maxLen: number): [number, number][] {
    const line: [number, number][] = []
    if (before) {
      const b = ptsOf(before, !forward)
      // 分岐点の手前 40m 分（逆向きに並べ直す）
      const back: [number, number][] = []
      let len = 0
      for (let i = b.length - 1; i > 0 && len < 40; i--) {
        back.unshift(b[i - 1])
        len += Math.hypot(b[i][0] - b[i - 1][0], b[i][1] - b[i - 1][1])
      }
      line.push(...back)
    }
    let e: EdgeData | undefined = first
    let len = 0
    const seen = new Set<number>()
    while (e && len < maxLen && !seen.has(e.id)) {
      seen.add(e.id)
      const p = ptsOf(e, !forward)
      for (let i = line.length ? 1 : 0; i < p.length; i++) {
        if (line.length) len += Math.hypot(p[i][0] - line[line.length - 1][0], p[i][1] - line[line.length - 1][1])
        line.push(p[i])
      }
      const cands: EdgeData[] = forward ? (outOf.get(e.to) ?? []) : (inOf.get(e.from) ?? [])
      let best: EdgeData | undefined
      for (const c of cands) if (!best || score(c, e) > score(best, e)) best = c
      e = best
    }
    return line
  }
  /** 点の、折れ線からの横の距離（右がプラス） */
  function lateralTo(line: [number, number][], x: number, z: number): { d: number; nx: number; nz: number } {
    let best = { dist: Infinity, d: 0, nx: 0, nz: 0 }
    for (let i = 0; i < line.length - 1; i++) {
      const [ax, az] = line[i]
      const [bx, bz] = line[i + 1]
      const sx = bx - ax, sz = bz - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
      const px = ax + sx * t, pz = az + sz * t
      const dist = Math.hypot(x - px, z - pz)
      if (dist < best.dist) {
        const l = Math.sqrt(l2)
        const nx = -sz / l, nz = sx / l
        best = { dist, d: (x - px) * nx + (z - pz) * nz, nx, nz }
      }
    }
    return best
  }
  let moved = 0
  const handle = (node: number, main: EdgeData, branch: EdgeData, before: EdgeData | undefined, forward: boolean) => {
    // ランプの頂点を、分岐点から近い順に並べる（ランプが短ければ、その先の1本道も続ける）
    const chain: { e: EdgeData; i: number; s: number }[] = []
    let e: EdgeData | undefined = branch
    let s = 0
    let prev: [number, number] | null = null
    const seen = new Set<number>()
    while (e && s < 500 && !seen.has(e.id)) {
      seen.add(e.id)
      const n = e.pts.length / 3
      for (let k = 0; k < n; k++) {
        const i = forward ? k : n - 1 - k
        const x = e.pts[i * 3], z = e.pts[i * 3 + 2]
        if (prev) s += Math.hypot(x - prev[0], z - prev[1])
        prev = [x, z]
        chain.push({ e, i, s })
      }
      const endNode = forward ? e.to : e.from
      const nexts = forward ? (outOf.get(endNode) ?? []) : (inOf.get(endNode) ?? [])
      const backs = forward ? (inOf.get(endNode) ?? []) : (outOf.get(endNode) ?? [])
      e = nexts.length === 1 && backs.length === 1 ? nexts[0] : undefined
    }
    if (chain.length < 2) return
    const line = mainPath(main, forward, before, 650)
    if (line.length < 2) return
    // ランプはどちら側に分かれるか
    let side = 0
    for (const c of chain) {
      const d = lateralTo(line, c.e.pts[c.i * 3], c.e.pts[c.i * 3 + 2]).d * (forward ? 1 : -1)
      if (Math.abs(d) > 3) {
        side = Math.sign(d)
        break
      }
    }
    if (side === 0) return
    const mainW = main.lanes * LANE
    const brW = branch.lanes * LANE
    const end = mainW / 2 + brW / 2 // 本線の隣の車線の中心
    const start = Math.max(0, mainW / 2 - brW / 2) // 本線の一番外側の車線の中心
    const push: number[] = []
    let done = false
    for (const c of chain) {
      if (done) {
        push.push(0)
        continue
      }
      const want = start + (end - start) * smooth(Math.min(1, c.s / TAPER))
      const nat = lateralTo(line, c.e.pts[c.i * 3], c.e.pts[c.i * 3 + 2]).d * (forward ? 1 : -1) * side
      const p = Math.max(0, want - nat)
      push.push(p)
      if (c.s > TAPER && p <= 0) done = true
    }
    // ずらしたまま途中で終わる場合は、最後の 60m で元に戻す
    const last = chain[chain.length - 1].s
    if (push[push.length - 1] > 0) {
      for (let k = 0; k < chain.length; k++) {
        const r = (last - chain[k].s) / 60
        if (r < 1) push[k] *= Math.max(0, r)
      }
    }
    for (let k = 0; k < chain.length; k++) {
      if (push[k] <= 0.01) continue
      const c = chain[k]
      const lt = lateralTo(line, c.e.pts[c.i * 3], c.e.pts[c.i * 3 + 2])
      // 本線の向きの「右」= (nx, nz)。逆向きにたどった本線は向きが反対なので符号を戻す
      const sgn = side * (forward ? 1 : -1)
      c.e.pts[c.i * 3] = r2(c.e.pts[c.i * 3] + lt.nx * push[k] * sgn)
      c.e.pts[c.i * 3 + 2] = r2(c.e.pts[c.i * 3 + 2] + lt.nz * push[k] * sgn)
      moved++
    }
    void node
  }
  for (const [node, outs] of outOf) {
    const ins = inOf.get(node) ?? []
    if (outs.length === 2 && ins.length >= 1) {
      const before = ins.reduce((a, b) => (score(b) > score(a) ? b : a))
      const [a, b] = outs
      const main = score(a, before) >= score(b, before) ? a : b
      handle(node, main, main === a ? b : a, before, true)
    }
  }
  for (const [node, ins] of inOf) {
    const outs = outOf.get(node) ?? []
    if (ins.length === 2 && outs.length >= 1) {
      const after = outs.reduce((a, b) => (score(b) > score(a) ? b : a))
      const [a, b] = ins
      const main = score(a, after) >= score(b, after) ? a : b
      handle(node, main, main === a ? b : a, after, false)
    }
  }
  console.log(`分岐・合流のランプをずらした点 ${moved} 個`)
}

// ---- 7. 高さを道路網全体でまとめて決める（地形・PLATEAU の橋・立体交差） ----
let terrainMark: { source: string; hash: string } | undefined
if (flags.terrain && !existsSync(flags.terrain)) {
  console.warn(`地形の標高データがありません: ${flags.terrain}（高さは地面からの高さのまま。ゲームが読み込み時に地形を足します）`)
} else if (flags.terrain) {
  const ground = loadGround(flags.terrain)
  const decks = flags.decks ? loadDecks(flags.decks) : null
  if (flags.decks && !decks) console.warn(`PLATEAU の橋の床版のデータがありません: ${flags.decks}（タグからの推定だけで決めます）`)
  const infos: HeightInfo[] = edges.map((e, i) => {
    const rel: number[] = []
    for (let k = 1; k < e.pts.length; k += 3) rel.push(e.pts[k])
    return { layer: parseInt(drafts[i].props.layer ?? '0', 10) || 0, rel }
  })
  const r = solveHeights(edges, infos, ground, decks)
  terrainMark = { source: ground.source, hash: ground.hash }
  console.log(
    `高さ: 点 ${r.points} 個 / PLATEAU の橋に合わせた点 ${r.deckPoints} 個 / 立体交差 ${r.crossings} か所・横に重なった所 ${r.overlaps} か所（高さが 0.5m 以上足りないまま ${r.unresolved} か所、最大 ${r.worst.toFixed(1)}m）` +
      ` / 本線の勾配 最大 ${(r.gradeMax * 100).toFixed(1)}%（上限 ${(r.gradeCap * 100).toFixed(0)}%・山岳最大 ${(r.gradeCapMountain * 100).toFixed(0)}% 超え ${r.gradeOver} 区間、上限適用で動かした最大 ${r.gradeMovedMax.toFixed(1)}m）`,
  )
  // 未解決の上位は場所付きで出す（全件は DEBUG_HEIGHTS=1、生成後の検査は tools/road/audit-heights.ts）
  for (const u of r.unresolvedList.slice(0, 10)) {
    console.log(
      `  未解決 ${u.kind === 'crossing' ? '立体交差' : '横重なり'}: 不足 ${u.short.toFixed(1)}m（必要 ${u.gap.toFixed(1)}m・実際 ${u.clearance.toFixed(1)}m、交差角 ${u.angleDeg.toFixed(0)}°）` +
        ` 上 ${u.upper} / 下 ${u.lower}（${u.x.toFixed(0)}, ${u.z.toFixed(0)}）`,
    )
  }
}

// ---- 点（信号・一時停止・JCT名） ----
const points: PointData[] = pointFeatures.map((f) => {
  const [x, z] = lonLatToLocal(f.geometry.coordinates[0], f.geometry.coordinates[1])
  const p: PointData = { kind: f.properties.kind, x: r2(x), z: r2(z) }
  if (f.properties.name) p.name = f.properties.name
  if (f.properties['name:en']) p.en = f.properties['name:en']
  return p
})

// ---- JARTIC の交通規制 ----
let turns: TurnData[] | undefined
if (jarticCsv && existsSync(jarticCsv)) {
  const r = applyJartic(jarticCsv, edges, points)
  turns = r.turns
  console.log('JARTIC の交通規制:', Object.entries(r.stats).map(([k, v]) => `${k} ${v}`).join(' / '))
} else if (jarticCsv) {
  console.warn(`JARTIC の交通規制のファイルがありません: ${jarticCsv}（規制なしで作ります）`)
}

const data: NetworkData = {
  version: 1,
  origin: { lat: ORIGIN.lat, lon: ORIGIN.lon },
  area: AREA_PROFILE_NAME,
  edges,
  points,
  ...(turns ? { turns } : {}),
  // 高さに地形の標高が入っている（ゲームは読み込み時に地形を足さない）
  ...(terrainMark ? { terrain: terrainMark } : {}),
}
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, 'network.bin')
writeFileSync(outFile, encodeNetwork(data))
// 古い network.json が残ると読み込み側が古い範囲を掴む事故になるので消す
rmSync(join(outDir, 'network.json'), { force: true })

const sim = edges.filter((e) => e.oneway && e.kind === 'motorway')
const simLen = sim.reduce((a, e) => {
  let l = 0
  for (let i = 3; i < e.pts.length; i += 3) l += Math.hypot(e.pts[i] - e.pts[i - 3], e.pts[i + 2] - e.pts[i - 1])
  return a + l
}, 0)
console.log(`エッジ ${edges.length} 本（高速道路 ${sim.length} 本・延長 ${(simLen / 1000).toFixed(1)}km）`)
console.log(`点 ${points.length} 個 → ${outFile}`)
