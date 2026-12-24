/**
 * 道路の高さ（標高）を、道路網全体でまとめて決める。build-network.ts から使う。
 *
 * 入力:
 *   - 地形の標高グリッド（heightmap.json の2面目 = 地面の標高。国土地理院 DEM5A）
 *   - PLATEAU の橋の床版の高さ（tools/plateau/extract_bridges.py が作る bridge_decks.bin。なくてもよい）
 *   - 各道路の「地面からの高さの目安」（OSM の bridge・tunnel・layer タグからの推定。build-network.ts の targetHeight）
 *
 * 決め方（道路の点をすべてつないだ網の上で、次の3つを同時に満たすように少しずつ直していく）:
 *   1. 目安に近い … 一般道は地面にしっかり合わせる。高架・トンネルは目安にゆるく合わせる
 *   2. PLATEAU の橋がある所は、その床版の上面の高さにしっかり合わせる（実測の高さ）
 *   3. なめらか … となりの点との高さの差を小さくする（道路のつなぎ目で段差ができない）
 *   さらに、立体交差（交差点でつながっていないのに平面上で交わる2本の道路）では、
 *   上を通る道路が下の道路より 6m（首都高どうしは 6.5m）以上高くなるように持ち上げる
 *   （下がトンネルなら、トンネルの方を下げる）。並んで走る首都高の高架が横に重なっている所も同じように離す。
 *   最後に、それでも足りない所をなめらかなこぶで直接直す（足りない所を残さない）。
 *   こぶの半径は不足量に応じて広げる（最大勾配 1.5×量/半径 を本線5.5%・他9.5%以内に保ち、
 *   大きな不足でも急勾配にせず埋める）。上下は交差ごとに決める（同じ2本でもループランプの
 *   ように交差ごとに上下が入れ替わる所があり、実際の高さが意図と3m超逆転している所は
 *   実際の上下を信じる）。横重なりは首都高どうしだけでなく、一般道の高架が絡む所も離す。
 *   勾配上限の最終適用で離隔が崩れた所は、こぶ→包絡線を最大3回くり返し、
 *   未解決が減った場合だけ採用する。残った未解決は場所・不足量の一覧で返す。
 *   ただし本線（ランプでない motorway）は、どの経路で決まった高さでも勾配に上限を付ける
 *   （都心・首都高は 6%、地形の起伏が大きい山岳地帯・地方は実態に合う範囲で最大 7% まで緩める。
 *   床版の孤立した面・立体交差の持ち上げ・layer の切り替わり・地形追従などで、
 *   建物1個を避けるような謎の急勾配が本線に残らないように。最終保証は包絡線法で行い、
 *   足りない上下間隔は急勾配を作らず未解決として残す）。
 *
 * 結果は標高そのもの（地形を足した後の高さ）なので、ゲームは読み込み時に地形を足さない
 * （network.json の terrain に、使った標高データの名前とハッシュを書いておく）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { EdgeData } from '../../packages/shared/src/network.ts'

/** 高さを決めるのに使う、道路ごとの情報 */
export interface HeightInfo {
  /** OSM の layer タグ */
  layer: number
  /** 地面からの高さの目安（m）。各点ごと */
  rel: number[]
}

interface Ground {
  originX: number
  originZ: number
  spacing: number
  cols: number
  rows: number
  /** 地面の標高（m） */
  raw: Float64Array
  /** 一般道用（±40m の平均。細かい凹凸を消す） */
  near: Float64Array
  /** 高架・トンネル用（±200m の平均。橋の下の川や谷で路面が沈まないように） */
  wide: Float64Array
  source: string
  hash: string
}

/** heightmap.json を読む（2面目 = 地面の標高） */
export function loadGround(path: string): Ground {
  const meta = JSON.parse(readFileSync(path, 'utf8'))
  const buf = Buffer.from(meta.data, 'base64')
  const n = meta.cols * meta.rows
  const raw = new Float64Array(n)
  for (let i = 0; i < n; i++) raw[i] = buf.readInt16LE((n + i) * 2) / 100
  const blur = (r: number) => {
    // 縦横に分けた箱型の平均
    const tmp = new Float64Array(n)
    const out = new Float64Array(n)
    const { cols, rows } = meta
    for (let z = 0; z < rows; z++) {
      for (let x = 0; x < cols; x++) {
        let s = 0, c = 0
        for (let k = Math.max(0, x - r); k <= Math.min(cols - 1, x + r); k++) {
          s += raw[z * cols + k]
          c++
        }
        tmp[z * cols + x] = s / c
      }
    }
    for (let z = 0; z < rows; z++) {
      for (let x = 0; x < cols; x++) {
        let s = 0, c = 0
        for (let k = Math.max(0, z - r); k <= Math.min(rows - 1, z + r); k++) {
          s += tmp[k * cols + x]
          c++
        }
        out[z * cols + x] = s / c
      }
    }
    return out
  }
  const step = meta.spacing as number
  return {
    originX: meta.originX,
    originZ: meta.originZ,
    spacing: step,
    cols: meta.cols,
    rows: meta.rows,
    raw,
    near: blur(Math.max(1, Math.round(40 / step))),
    wide: blur(Math.max(1, Math.round(200 / step))),
    source: meta.source ?? '',
    // tools/terrain/apply_terrain.py と同じハッシュ（同じ標高データかどうかの目印）
    hash: createHash('sha256').update(buf).digest('hex').slice(0, 16),
  }
}

function sampleGrid(g: Ground, arr: Float64Array, x: number, z: number): number {
  const gx = Math.min(Math.max((x - g.originX) / g.spacing, 0), g.cols - 1.001)
  const gz = Math.min(Math.max((z - g.originZ) / g.spacing, 0), g.rows - 1.001)
  const ix = Math.floor(gx), iz = Math.floor(gz)
  const fx = gx - ix, fz = gz - iz
  const i = iz * g.cols + ix
  return (
    arr[i] * (1 - fx) * (1 - fz) + arr[i + 1] * fx * (1 - fz) + arr[i + g.cols] * (1 - fx) * fz + arr[i + g.cols + 1] * fx * fz
  )
}

/** 合成地形（テスト用）。実データの heightmap.json が無くても高さソルバーを検証できる */
export function syntheticGround(
  heightAt: (x: number, z: number) => number,
  opts: { originX?: number; originZ?: number; spacing?: number; cols?: number; rows?: number } = {},
): Ground {
  const originX = opts.originX ?? -40000
  const originZ = opts.originZ ?? -40000
  const spacing = opts.spacing ?? 100
  const cols = opts.cols ?? 801
  const rows = opts.rows ?? 801
  const raw = new Float64Array(cols * rows)
  for (let iz = 0; iz < rows; iz++) {
    for (let ix = 0; ix < cols; ix++) raw[iz * cols + ix] = heightAt(originX + ix * spacing, originZ + iz * spacing)
  }
  return { originX, originZ, spacing, cols, rows, raw, near: raw, wide: raw, source: 'synthetic', hash: 'synthetic' }
}

/** 未解決の立体交差・横重なり1件（場所と不足量。生成ログと検査に使う） */
export interface UnresolvedCrossing {
  kind: 'crossing' | 'overlap'
  x: number
  z: number
  angleDeg: number
  gap: number
  clearance: number
  short: number
  upperEdge: number
  lowerEdge: number
  upper: string
  lower: string
  raiseUpper: boolean
}

/** PLATEAU の橋の床版（2m 四方のマスごとに、上向きの面の高さの一覧） */
export interface Decks {
  cell: number
  levels: Map<number, Float32Array>
}

/** bridge_decks.bin を読む（形式は tools/plateau/extract_bridges.py を参照） */
export function loadDecks(path: string): Decks | null {
  if (!existsSync(path)) return null
  const b = readFileSync(path)
  if (b.toString('ascii', 0, 4) !== 'DECK') throw new Error(`${path} は橋の床版のデータではありません`)
  const cell = b.readFloatLE(8)
  const count = b.readUInt32LE(12)
  const levels = new Map<number, Float32Array>()
  let o = 16
  for (let k = 0; k < count; k++) {
    const ix = b.readInt16LE(o)
    const iz = b.readInt16LE(o + 2)
    const n = b.readUInt8(o + 4)
    o += 5
    const lv = new Float32Array(n)
    for (let j = 0; j < n; j++) lv[j] = b.readInt16LE(o + j * 2) / 100
    o += n * 2
    levels.set((ix + 32768) * 65536 + (iz + 32768), lv)
  }
  return { cell, levels }
}

function deckLevels(d: Decks, x: number, z: number): Float32Array | undefined {
  const ix = Math.floor(x / d.cell), iz = Math.floor(z / d.cell)
  return d.levels.get((ix + 32768) * 65536 + (iz + 32768))
}

const isStructureEdge = (e: EdgeData, info: HeightInfo) =>
  e.bridge || e.tunnel || info.layer !== 0 || info.rel.some((r) => Math.abs(r) > 1.5)

/** 上下の順（大きいほど上）: layer、同じなら 橋 > 高架の首都高 > 地面 > 掘割 > トンネル。同じなら首都高が上 */
function stackScore(e: EdgeData, info: HeightInfo): number {
  let s = info.layer * 10
  if (e.tunnel) s -= 5
  else if (e.bridge) s += 3
  else if (e.kind === 'motorway' && info.rel.some((r) => r > 1.5)) s += 2
  if (e.kind === 'motorway') s += 1
  return s
}

/** 長い高架・長い橋の、地面からの高さ（下の道路をまたげる高さ）と、端から上っていく勾配 */
const VIADUCT_H = 6.8
const VIADUCT_GRADE = 0.04
/** 橋がこの長さ以上続くものを、長い高架とみなす（m） */
const VIADUCT_MIN = 300

/**
 * 一般道の長い高架・長い橋の、地面からの高さの目安（道路ごと・点ごと。対象でない道路は null）。
 *
 * 一般道の橋は「地面 + 0.5m」を目安にして、下の道路と交わる所だけを立体交差の条件で持ち上げている。
 * 短い陸橋はそれでよいが、国道357号の新木場立体（約2.2km）のような長い高架では、交差と交差の間で
 * 地面近くまで沈んで、路面が波打ってしまう。橋が VIADUCT_MIN 以上続く所は、
 * 両端から VIADUCT_GRADE の勾配で上り、途中は VIADUCT_H の高さを保つ。
 * 端 = 地面の道路につながるノード。途中に出入りするランプ（link）がつながるだけの所は端とみなさない
 */
function viaductHeights(edges: EdgeData[], infos: HeightInfo[]): (Float64Array | null)[] {
  const isBridge = (e: EdgeData, ei: number) =>
    e.kind !== 'motorway' && e.kind !== 'service' && !e.tunnel && (e.bridge || infos[ei].layer > 0)
  const out: (Float64Array | null)[] = edges.map(() => null)
  const at = new Map<number, number[]>()
  const len = new Float64Array(edges.length)
  edges.forEach((e, ei) => {
    if (!isBridge(e, ei)) return
    for (let i = 3; i < e.pts.length; i += 3) len[ei] += Math.hypot(e.pts[i] - e.pts[i - 3], e.pts[i + 2] - e.pts[i - 1])
    for (const n of [e.from, e.to]) {
      const l = at.get(n)
      if (l) l.push(ei)
      else at.set(n, [ei])
    }
  })
  const ground = new Set<number>()
  edges.forEach((e, ei) => {
    if (e.kind === 'motorway' || e.kind === 'service' || isBridge(e, ei)) return
    for (const n of [e.from, e.to]) {
      const l = at.get(n)
      if (l && (!e.link || l.length < 2)) ground.add(n)
    }
  })
  // 端のノードからの、橋の上だけを通った距離（距離の小さい順に広げる）
  const dist = new Map<number, number>()
  const heap: [number, number][] = []
  const push = (d: number, n: number) => {
    heap.push([d, n])
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1
      if (heap[p][0] <= heap[i][0]) break
      ;[heap[p], heap[i]] = [heap[i], heap[p]]
      i = p
    }
  }
  const pop = (): [number, number] => {
    const top = heap[0], last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ; ) {
        const a = i * 2 + 1, b = a + 1
        let m = i
        if (a < heap.length && heap[a][0] < heap[m][0]) m = a
        if (b < heap.length && heap[b][0] < heap[m][0]) m = b
        if (m === i) break
        ;[heap[m], heap[i]] = [heap[i], heap[m]]
        i = m
      }
    }
    return top
  }
  for (const n of ground) {
    dist.set(n, 0)
    push(0, n)
  }
  while (heap.length) {
    const [d, n] = pop()
    if (d > dist.get(n)!) continue
    for (const ei of at.get(n)!) {
      const o = edges[ei].from === n ? edges[ei].to : edges[ei].from
      const nd = d + len[ei]
      if (nd < (dist.get(o) ?? Infinity)) {
        dist.set(o, nd)
        push(nd, o)
      }
    }
  }
  edges.forEach((e, ei) => {
    if (!isBridge(e, ei)) return
    const a = dist.get(e.from) ?? Infinity, b = dist.get(e.to) ?? Infinity
    if (a + b + len[ei] < VIADUCT_MIN) return
    const n = e.pts.length / 3
    const h = new Float64Array(n)
    let s = 0
    for (let i = 0; i < n; i++) {
      if (i > 0) s += Math.hypot(e.pts[i * 3] - e.pts[i * 3 - 3], e.pts[i * 3 + 2] - e.pts[i * 3 - 1])
      h[i] = Math.min(VIADUCT_H, VIADUCT_GRADE * Math.min(a + s, b + len[ei] - s))
    }
    out[ei] = h
  })
  return out
}

/** 床版の高さの一覧を、5m 以上離れた「段」に分ける（段の高さはその中で一番低い面 = 路面。高欄の上面などを除く） */
function tiers(lv: Float32Array, above: number): number[] {
  const out: number[] = []
  let last = -Infinity
  for (const h of lv) {
    if (h < above) continue
    if (h - last >= 5) out.push(h)
    last = h
  }
  return out
}

/**
 * 道路の点の高さ（pts の y）を、標高そのものに書き換える。
 * 戻り値は集計（ログ用）
 */
export function solveHeights(
  edges: EdgeData[],
  infos: HeightInfo[],
  ground: Ground,
  decks: Decks | null,
): {
  points: number; deckPoints: number; crossings: number; overlaps: number; unresolved: number; worst: number
  /** 0.5m以上不足したまま残った所の一覧（不足量の大きい順） */
  unresolvedList: UnresolvedCrossing[]
  /** 本線の勾配上限（都心6%・山岳最大7%）と、仕上げ後の最大勾配・上限超え区間数・上限適用で動かした最大量 */
  gradeCap: number; gradeCapMountain: number; gradeMax: number; gradeOver: number; gradeMovedMax: number
} {
  // ---- 点に番号を付ける（道路の端はノードで共有） ----
  const nodeVid = new Map<number, number>()
  const vids: Int32Array[] = []
  let V = 0
  for (const e of edges) {
    const n = e.pts.length / 3
    const ids = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      const node = i === 0 ? e.from : i === n - 1 ? e.to : -1
      if (i === 0 || i === n - 1) {
        let v = nodeVid.get(node)
        if (v === undefined) nodeVid.set(node, (v = V++))
        ids[i] = v
      } else ids[i] = V++
    }
    vids.push(ids)
  }
  const tw = new Float64Array(V) // Σ 重み × 目安
  const w = new Float64Array(V) // Σ 重み
  const X = new Float64Array(V)
  const Z = new Float64Array(V)
  // となりの点とのつながり（CSR）
  const deg = new Int32Array(V)
  for (const ids of vids) for (let i = 0; i + 1 < ids.length; i++) if (ids[i] !== ids[i + 1]) deg[ids[i]]++, deg[ids[i + 1]]++
  const off = new Int32Array(V + 1)
  for (let v = 0; v < V; v++) off[v + 1] = off[v] + deg[v]
  const nb = new Int32Array(off[V])
  const nk = new Float64Array(off[V])
  const fill = new Int32Array(V)
  /** なめらかさの強さ。重みの弱い高架は約100m、地面に合わせる一般道は約40m の範囲で目安からのずれをならす */
  const STIFF = 50
  let deckPoints = 0
  // 道路ごと・点ごとの目安と重み（点はノードで共有されるので、あとで足し合わせる）
  const estT: Float64Array[] = []
  const estW: Float64Array[] = []
  // 一般道の橋・陸橋の端のノード（ここにつながる地面の道路は、橋の手前 120m を坂にしてよい）
  const bridgeNodes = new Set<number>()
  // トンネルの出入口のノード（トンネルとそれ以外の道路がつながっている所。ここから 80m かけて地下へ下りる）
  const tunnelNodes = new Set<number>()
  const openNodes = new Set<number>()
  edges.forEach((e, ei) => {
    if (e.kind !== 'motorway' && !e.tunnel && (e.bridge || infos[ei].layer > 0)) {
      bridgeNodes.add(e.from)
      bridgeNodes.add(e.to)
    }
    for (const nd of [e.from, e.to]) (e.tunnel ? tunnelNodes : openNodes).add(nd)
  })
  const viaduct = viaductHeights(edges, infos)
  const portal = (nd: number) => tunnelNodes.has(nd) && openNodes.has(nd)
  /** PLATEAU の床版の面の高さ（地面より 1m 以上高いものだけ。橋脚の土台などを除く） */
  const lvAt: (number[] | null)[][] = []
  const onDeck = new Int32Array(edges.length)
  edges.forEach((e, ei) => {
    const info = infos[ei]
    const ids = vids[ei]
    const n = ids.length
    const motorway = e.kind === 'motorway'
    const T = new Float64Array(n)
    const W = new Float64Array(n)
    const LV: (number[] | null)[] = []
    const cum = new Float64Array(n)
    for (let i = 1; i < n; i++) {
      cum[i] = cum[i - 1] + Math.hypot(e.pts[i * 3] - e.pts[i * 3 - 3], e.pts[i * 3 + 2] - e.pts[i * 3 - 1])
    }
    for (let i = 0; i < n; i++) {
      const x = e.pts[i * 3], z = e.pts[i * 3 + 2]
      const v = ids[i]
      X[v] = x
      Z[v] = z
      const rel = info.rel[i]
      const gNear = sampleGrid(ground, ground.near, x, z)
      const gWide = sampleGrid(ground, ground.wide, x, z)
      let t: number
      let wt: number
      if (motorway) {
        if (e.tunnel || rel < -1.5) {
          t = gWide + rel
          wt = 0.05
        } else if (rel > 1.5 || e.bridge) {
          t = gWide + rel
          wt = 0.05
        } else {
          t = gNear + rel
          wt = 0.3
        }
      } else if (e.tunnel) {
        // 出入口から 80m かけて深くなる
        const d = Math.min(portal(e.from) ? cum[i] : Infinity, portal(e.to) ? cum[n - 1] - cum[i] : Infinity)
        t = gNear + rel * Math.min(1, d / 80)
        wt = 0.1
      } else if (e.bridge || info.layer > 0) {
        // 一般道の橋: 川の橋は地面とほぼ同じ高さ。道路や線路をまたぐ陸橋は、立体交差の条件で持ち上がる
        // 長い高架・長い橋は、交差と交差の間でも高さを保つ（viaductHeights）
        t = gNear + Math.max(0.5, rel, viaduct[ei]?.[i] ?? 0)
        wt = 0.05
      } else if (e.kind === 'service') {
        // 施設内の道は、首都高のパーキングのように高架の上にもあるので、つながっている道路の高さに任せる
        t = gNear
        wt = 0.02
      } else {
        t = gNear
        wt = 1
        // 陸橋の手前の坂（取り付け部）: 橋の端に近いほど地面に合わせる力を弱める
        if (bridgeNodes.has(e.from) || bridgeNodes.has(e.to)) {
          const sFrom = cum[i], sTo = cum[n - 1] - cum[i]
          const d = Math.min(bridgeNodes.has(e.from) ? sFrom : Infinity, bridgeNodes.has(e.to) ? sTo : Infinity)
          const k = Math.min(1, d / 120)
          wt = Math.max(0.05, k * k)
        }
      }
      T[i] = t
      W[i] = wt
      // PLATEAU の橋の床版（高架・橋の道路だけ。下をくぐる道路は合わせない）
      let lv: number[] | null = null
      // 掘割・トンネルの道路は合わせない（上に架かっている橋の床版は、その道路のものではない）
      if (decks && (e.bridge || info.layer > 0 || rel > 1.5) && !e.tunnel && rel >= -1.5) {
        const raw = deckLevels(decks, x, z)
        if (raw) {
          const g = sampleGrid(ground, ground.raw, x, z)
          lv = [...raw].filter((h) => h >= g + 1.0)
          if (!lv.length) lv = null
          else onDeck[ei]++
        }
      }
      LV.push(lv)
    }
    estT.push(T)
    estW.push(W)
    lvAt.push(LV)
    for (let i = 0; i + 1 < n; i++) {
      const a = ids[i], b = ids[i + 1]
      if (a === b) continue
      const d = Math.max(1, Math.hypot(e.pts[(i + 1) * 3] - e.pts[i * 3], e.pts[(i + 1) * 3 + 2] - e.pts[i * 3 + 2]))
      const k = STIFF / d
      nb[off[a] + fill[a]] = b
      nk[off[a] + fill[a]++] = k
      nb[off[b] + fill[b]] = a
      nk[off[b] + fill[b]++] = k
    }
  })

  // ---- PLATEAU の床版に合わせる ----
  // 道路に沿って床版の面をたどる（となりの点と高さが急に変わる面には乗り移らない。上を横切る別の橋や
  // 鉄道の高架、塔の上面などに飛び移らないように）。たどり始めの面は:
  //   - 道路の大部分（6割以上）が床版の上にある道路（橋・高架そのもの）は、上下の順で段を選ぶ
  //     （15m 以内で重なっている同じような道路のうち、自分より上の順の道路の数 = 上から何段目か。
  //     重なりがなければ一番上の段。レインボーブリッジの上下2層や JCT の立体交差もこれで分かれる）
  //   - それ以外は、目安に一番近い面（14m 以内）
  const big = (ei: number) => onDeck[ei] >= 0.6 * (edges[ei].pts.length / 3)
  const STACK = 15
  const sgrid = new Map<number, [number, number][]>()
  const skey = (x: number, z: number) => (Math.floor(x / STACK) + 32768) * 65536 + (Math.floor(z / STACK) + 32768)
  // 段を数える相手は、床版の上にある道路すべて（big でなくてもよい）。上の道路が
  // big でないために数え漏れると、下の道路が一番上の段（上の道路の床版）を選んでしまう
  edges.forEach((e, ei) => {
    if (!onDeck[ei]) return
    lvAt[ei].forEach((lv, i) => {
      if (!lv) return
      const k = skey(e.pts[i * 3], e.pts[i * 3 + 2])
      const l = sgrid.get(k)
      if (l) l.push([ei, i])
      else sgrid.set(k, [[ei, i]])
    })
  })
  const rankAt = (ei: number, i: number) => {
    const e = edges[ei]
    const x = e.pts[i * 3], z = e.pts[i * 3 + 2]
    const me = stackScore(e, infos[ei])
    // 自分の向き（前後の点から）。上下に重なっているのは、ほぼ平行に並ぶ道路だけを数える
    // （上を横切るだけの道路を数えると、交差の近くで段を1つ下へずらしてしまう）
    const n = e.pts.length / 3
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
    let mx = e.pts[b * 3] - e.pts[a * 3], mz = e.pts[b * 3 + 2] - e.pts[a * 3 + 2]
    const ml = Math.hypot(mx, mz) || 1
    mx /= ml; mz /= ml
    const above = new Set<number>()
    const cx = Math.floor(x / STACK), cz = Math.floor(z / STACK)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const [oj, oi] of sgrid.get((cx + dx + 32768) * 65536 + (cz + dz + 32768)) ?? []) {
          if (oj === ei || above.has(oj)) continue
          const o = edges[oj]
          if (Math.hypot(o.pts[oi * 3] - x, o.pts[oi * 3 + 2] - z) > STACK) continue
          if (stackScore(o, infos[oj]) <= me) continue
          const on = o.pts.length / 3
          const oa = Math.max(0, oi - 1), ob = Math.min(on - 1, oi + 1)
          const ox = o.pts[ob * 3] - o.pts[oa * 3], oz = o.pts[ob * 3 + 2] - o.pts[oa * 3 + 2]
          const ol = Math.hypot(ox, oz) || 1
          if (Math.abs((ox / ol) * mx + (oz / ol) * mz) < 0.7) continue
          above.add(oj)
        }
      }
    }
    return above.size
  }
  // 一般道が「高い橋の上」を走っているか（レインボーブリッジの下層のように、床版の一番低い段でも地面から
  // 15m 以上ある所がほとんど）。そうでない一般道（川の橋など）は、首都高の高架の下にあっても上下の順の段は使わず、
  // 目安の近く（−3m〜＋6m）の床版にだけ合わせる（高架の桁の上面などに乗らないように）
  const tallFor = (ei: number): boolean => {
    const e = edges[ei]
    const lows: number[] = []
    lvAt[ei].forEach((lv, i) => {
      if (lv) lows.push(lv[0] - sampleGrid(ground, ground.raw, e.pts[i * 3], e.pts[i * 3 + 2]))
    })
    if (!lows.length) return false
    lows.sort((a, b) => a - b)
    return lows[lows.length >> 1] > 15
  }
  const baseT = estT.map((a) => a.slice())
  const baseW = estW.map((a) => a.slice())
  edges.forEach((e, ei) => {
    if (!onDeck[ei]) return
    const n = e.pts.length / 3
    const stacked = big(ei) && (e.kind === 'motorway' || tallFor(ei))
    let prev = NaN
    let lastS = -1e9
    let s = 0
    for (let i = 0; i < n; i++) {
      if (i > 0) s += Math.hypot(e.pts[i * 3] - e.pts[i * 3 - 3], e.pts[i * 3 + 2] - e.pts[i * 3 - 1])
      const lv = lvAt[ei][i]
      if (!lv) continue
      if (s - lastS > 60) prev = NaN
      let pick = NaN
      if (Number.isNaN(prev)) {
        const t = estT[ei][i]
        const lo = e.kind === 'motorway' || stacked ? t - 14 : t - 3
        const hi = e.kind === 'motorway' || stacked ? t + 14 : t + 6
        let near = NaN
        for (const h of lv) if (h > lo && h < hi && (Number.isNaN(near) || Math.abs(h - t) < Math.abs(near - t))) near = h
        const tr = tiers(Float32Array.from(lv), -Infinity).reverse()
        if (stacked && tr.length) pick = tr[Math.min(rankAt(ei, i), tr.length - 1)]
        else pick = near
      } else {
        let near = NaN
        for (const h of lv) if (Number.isNaN(near) || Math.abs(h - prev) < Math.abs(near - prev)) near = h
        // 首都高本線は勾配上限 6% に合わせて面の乗り移りを絞る（従来の 12% 許容だと、
        // 床版の段や建物の屋根の面をたどって本線に急勾配がそのまま残る）
        const follow = e.kind === 'motorway' && !e.link ? 0.3 + 0.06 * (s - lastS) : 1.5 + 0.12 * (s - lastS)
        if (Math.abs(near - prev) <= follow) pick = near
      }
      if (Number.isNaN(pick)) continue
      estT[ei][i] = pick
      estW[ei][i] = 3
      prev = pick
      lastS = s
      deckPoints++
    }
  })
  // ---- 首都高本線の床版の孤立スパイクを除く ----
  // 建物1個の屋根や横切る構造物の面など、数点だけ周りから 2m 以上外れた床版の面を拾うと、
  // 本線がその1個を避けるような急勾配のこぶになる。前後 ±4 点の床版の高さがほぼそろっていて
  // 自分だけ外れている点は、周りの中央値に置き換える（持続する坂は周りも一緒に動くので残る）
  {
    let despiked = 0
    edges.forEach((e, ei) => {
      if (e.kind !== 'motorway' || e.link || !onDeck[ei]) return
      const n = e.pts.length / 3
      const orig = estT[ei].slice()
      for (let i = 0; i < n; i++) {
        if (estW[ei][i] !== 3) continue
        const around: number[] = []
        for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) {
          if (j !== i && estW[ei][j] === 3) around.push(orig[j])
        }
        if (around.length < 3) continue
        const sorted = [...around].sort((a, b) => a - b)
        const med = sorted[sorted.length >> 1]
        const agree = around.filter((v) => Math.abs(v - med) <= 1).length
        if (Math.abs(orig[i] - med) > 2 && agree >= Math.ceil(around.length * 0.75)) {
          estT[ei][i] = med
          despiked++
        }
      }
    })
    if (process.env.DEBUG_HEIGHTS) console.log(`  本線の床版の孤立スパイクを除いた点: ${despiked}`)
  }
  // ---- 上下に重なっている首都高が、同じ床版の面を選んでしまった所 ----
  // 江戸橋JCT の都心環状線（外回りが内回りの真上を走る）のように、2本の線がほぼ重なっていて、
  // OSM の layer では上下が分かれているのに、たどった面が同じになった所。layer の小さい（下の）道路を、
  // 5.5m 以上下の段があればその段へ、なければ床版に合わせるのをやめる（立体交差の条件で下がる）
  {
    const NEAR = 4
    const pgrid = new Map<number, [number, number][]>()
    const pkey = (x: number, z: number) => (Math.floor(x / 8) + 32768) * 65536 + (Math.floor(z / 8) + 32768)
    edges.forEach((e, ei) => {
      if (e.kind !== 'motorway' || !onDeck[ei]) return
      for (let i = 0; i < e.pts.length / 3; i++) {
        if (estW[ei][i] !== 3) continue
        const k = pkey(e.pts[i * 3], e.pts[i * 3 + 2])
        const l = pgrid.get(k)
        if (l) l.push([ei, i])
        else pgrid.set(k, [[ei, i]])
      }
    })
    let moved = 0
    edges.forEach((e, ei) => {
      if (e.kind !== 'motorway' || !onDeck[ei]) return
      for (let i = 0; i < e.pts.length / 3; i++) {
        if (estW[ei][i] !== 3) continue
        const x = e.pts[i * 3], z = e.pts[i * 3 + 2], t = estT[ei][i]
        let under = false
        const cx = Math.floor(x / 8), cz = Math.floor(z / 8)
        for (let dx = -1; dx <= 1 && !under; dx++) {
          for (let dz = -1; dz <= 1 && !under; dz++) {
            for (const [oj, oi] of pgrid.get((cx + dx + 32768) * 65536 + (cz + dz + 32768)) ?? []) {
              if (oj === ei || infos[oj].layer <= infos[ei].layer) continue
              const o = edges[oj]
              if (o.from === e.from || o.from === e.to || o.to === e.from || o.to === e.to) continue
              if (Math.hypot(o.pts[oi * 3] - x, o.pts[oi * 3 + 2] - z) > NEAR) continue
              if (Math.abs(estT[oj][oi] - t) > 1.5) continue
              under = true
              break
            }
          }
        }
        if (!under) continue
        const lv = lvAt[ei][i]
        let lower = NaN
        if (lv) for (const hh of lv) if (hh <= t - 5.5 && (Number.isNaN(lower) || hh > lower)) lower = hh
        if (!Number.isNaN(lower)) estT[ei][i] = lower
        else {
          estT[ei][i] = baseT[ei][i]
          estW[ei][i] = baseW[ei][i]
          deckPoints--
        }
        moved++
      }
    })
    if (process.env.DEBUG_HEIGHTS) console.log(`  上下に重なっていて下の段へ移した床版の点: ${moved}`)
  }
  edges.forEach((_, ei) => {
    const ids = vids[ei]
    for (let i = 0; i < ids.length; i++) {
      tw[ids[i]] += estW[ei][i] * estT[ei][i]
      w[ids[i]] += estW[ei][i]
    }
  })

  const h = new Float64Array(V)
  for (let v = 0; v < V; v++) h[v] = w[v] > 0 ? tw[v] / w[v] : 0

  // ---- 首都高本線の勾配上限 ----
  // 本線（ランプでない motorway。トンネル・橋・JCT の上下遷移も含む）は勾配 6% を上限にする。
  // 実在の首都高本線の縦断勾配はおおむねこの範囲で、それを超える坂はほぼすべて推定の副作用
  // （立体交差の持ち上げが約30mの範囲にしか広がらない、床版の段の乗り移り、layer の切り替わり等）。
  // ランプは対象外（合流・分岐の上下遷移は急でよい。こぶの上限は従来どおり約10%）。
  // 反復中は超えた分を両端の点を動かして前後へ広げる。床版に合わせた点・地面の一般道と
  // 共有する点は動かしにくくし（重み w が大きいほど動かない）、弱い目安の本線側を多めに動かす。
  // ただし隣の区間だけを少しずつ均す反復は、長く続く急勾配では収束しない
  // （必要パス数が連続長の二乗で増える拡散型のため。一都三県拡大では郊外高速の丘陵で
  // 地形追従の急勾配が長く続き、4000パス回しても上限超えが1,480区間残った）。
  // そのため仕上げの最後に包絡線法（applyGradeEnvelope）で上限を厳密に満たす高さへ寄せる。
  // 上限のために上下間隔が足りなくなる所は、急勾配を作らず未解決として残す
  const GRADE_CAP = 0.06
  // 山岳地帯・地方の高速は、実態に合う範囲で上限を緩める。道路構造令の縦断勾配は
  // 設計速度80km/hで標準4%・やむを得ない場合7%（100km/hでは3%・6%）であり、
  // 実在の高速もおおむね6%以内だが、山岳部では7%級の特例がありうる。
  // 一律6%に押し広げると、初期目安が地形追従した山岳区間で路面が地形から
  // 大きく浮く／沈むため、半径500mの地形の起伏が大きい所だけ上限を
  // 6%→7%へなめらかに緩める（起伏40m以下は6%、90m以上は7%）。
  // 都心・首都高本線は起伏が小さいため6%上限が厳密に効く。
  // 地形追従の7〜11%をそのまま残すのではなく、この上限へ寄せる
  const GRADE_CAP_MOUNTAIN = 0.07
  const gradeCapAt = (x: number, z: number): number => {
    let lo = Infinity, hi = -Infinity
    for (const [dx, dz] of [[0, 0], [500, 0], [-500, 0], [0, 500], [0, -500], [350, 350], [350, -350], [-350, 350], [-350, -350]] as const) {
      const g = sampleGrid(ground, ground.raw, x + dx, z + dz)
      if (g < lo) lo = g
      if (g > hi) hi = g
    }
    const mountain = Math.min(1, Math.max(0, (hi - lo - 40) / 50))
    return GRADE_CAP + (GRADE_CAP_MOUNTAIN - GRADE_CAP) * mountain
  }
  const gradeA: number[] = []
  const gradeB: number[] = []
  const gradeMaxDy: number[] = []
  const gradeLen: number[] = []
  const gradeCapSeg: number[] = []
  edges.forEach((e, ei) => {
    if (e.kind !== 'motorway' || e.link) return
    const ids = vids[ei]
    for (let i = 0; i + 1 < ids.length; i++) {
      if (ids[i] === ids[i + 1]) continue
      const len = Math.hypot(e.pts[(i + 1) * 3] - e.pts[i * 3], e.pts[(i + 1) * 3 + 2] - e.pts[i * 3 + 2])
      if (len < 0.5) continue
      const cap = gradeCapAt((e.pts[i * 3] + e.pts[(i + 1) * 3]) / 2, (e.pts[i * 3 + 2] + e.pts[(i + 1) * 3 + 2]) / 2)
      gradeA.push(ids[i])
      gradeB.push(ids[i + 1])
      // 2cm は書き戻しの cm 丸めの許容
      gradeMaxDy.push(cap * len + 0.01)
      gradeLen.push(len)
      gradeCapSeg.push(cap)
    }
  })
  const mobility = new Float64Array(V)
  for (let v = 0; v < V; v++) mobility[v] = 1 / (0.2 + w[v])
  /** 本線の勾配上限を超えた区間を、両端を動かして前後へ広げる。戻り値は残った最大の超過量（m） */
  const relaxGrade = (passes: number, tol: number): number => {
    let worstExcess = 0
    for (let p = 0; p < passes; p++) {
      worstExcess = 0
      for (let s = 0; s < gradeA.length; s++) {
        const a = gradeA[s], b = gradeB[s]
        const d = h[b] - h[a]
        const excess = Math.abs(d) - gradeMaxDy[s]
        if (excess <= 0) continue
        if (excess > worstExcess) worstExcess = excess
        const shareA = mobility[a] / (mobility[a] + mobility[b])
        const sign = Math.sign(d)
        h[a] += sign * excess * shareA
        h[b] -= sign * excess * (1 - shareA)
      }
      if (worstExcess <= tol) break
    }
    return worstExcess
  }

  /**
   * 包絡線法で本線の勾配上限を厳密に満たす高さへ寄せる（最終保証）。
   *
   * 本線の区間だけをつないだグラフの上で、各点 v について
   *   上包絡 U(v) = min_u ( h(u) + p(u) + 上限勾配 × 本線上の距離(u, v) )
   *   下包絡 L(v) = max_u ( h(u) - p(u) - 上限勾配 × 本線上の距離(u, v) )
   * を距離変換（多始点ダイクストラ法）で求め、h(v) = (U(v) + L(v)) / 2 にする。
   * U も L も区間ごとに上限勾配以内の変化しかしないため、その平均も上限を満たす。
   * 長く続く急勾配でも距離変換は1回で届くので、拡散型反復のような未収束が起きない。
   * 持続する上限以内の坂（5%など）は U = L = h になってそのまま残る。
   *
   * p(u) は点の「動かしにくさ」の余裕で、mobility（重み w が大きいほど小さい）に比例させる。
   * 床版に合わせた点・地面の一般道と共有する点は p が小さく、周りの点を強く引き寄せて
   * 自分はあまり動かない。弱い目安の本線の点は p が大きく、周りへあまり影響しない。
   * 上限のために上下間隔が足りなくなる所は、急勾配を作らず未解決として数える（従来どおり）
   */
  const applyGradeEnvelope = (): void => {
    const S = gradeA.length
    if (!S) return
    // 本線区間だけの隣接（CSR）
    const gdeg = new Int32Array(V)
    for (let s = 0; s < S; s++) gdeg[gradeA[s]]++, gdeg[gradeB[s]]++
    const goff = new Int32Array(V + 1)
    for (let v = 0; v < V; v++) goff[v + 1] = goff[v] + gdeg[v]
    const gnb = new Int32Array(goff[V])
    const gdy = new Float64Array(goff[V])
    const gfill = new Int32Array(V)
    const involved: number[] = []
    const seenV = new Uint8Array(V)
    for (let s = 0; s < S; s++) {
      const a = gradeA[s], b = gradeB[s]
      // cm 丸めで上限を超えないよう、区間ごとに 5mm だけ厳しくする
      const dy = Math.max(0, gradeCapSeg[s] * gradeLen[s] - 0.005)
      gnb[goff[a] + gfill[a]] = b
      gdy[goff[a] + gfill[a]++] = dy
      gnb[goff[b] + gfill[b]] = a
      gdy[goff[b] + gfill[b]++] = dy
      if (!seenV[a]) { seenV[a] = 1; involved.push(a) }
      if (!seenV[b]) { seenV[b] = 1; involved.push(b) }
    }
    // sign=+1 で上包絡、sign=-1 で下包絡の符号反転（どちらも最小化として解く）
    const envelope = (sign: number): Float64Array => {
      const dist = new Float64Array(V).fill(Infinity)
      const heapV: number[] = []
      const heapD: number[] = []
      const swap = (i: number, j: number) => {
        ;[heapV[i], heapV[j]] = [heapV[j], heapV[i]]
        ;[heapD[i], heapD[j]] = [heapD[j], heapD[i]]
      }
      for (const v of involved) {
        dist[v] = sign * h[v] + 0.3 * mobility[v]
        heapV.push(v)
        heapD.push(dist[v])
      }
      for (let i = (heapV.length >> 1) - 1; i >= 0; i--) {
        for (let k = i; ; ) {
          const l = k * 2 + 1, r = l + 1
          let m = k
          if (l < heapV.length && heapD[l] < heapD[m]) m = l
          if (r < heapV.length && heapD[r] < heapD[m]) m = r
          if (m === k) break
          swap(k, m)
          k = m
        }
      }
      while (heapV.length) {
        const v = heapV[0], d = heapD[0]
        const lastV = heapV.pop()!, lastD = heapD.pop()!
        if (heapV.length) {
          heapV[0] = lastV
          heapD[0] = lastD
          for (let k = 0; ; ) {
            const l = k * 2 + 1, r = l + 1
            let m = k
            if (l < heapV.length && heapD[l] < heapD[m]) m = l
            if (r < heapV.length && heapD[r] < heapD[m]) m = r
            if (m === k) break
            swap(k, m)
            k = m
          }
        }
        if (d > dist[v]) continue
        for (let j = goff[v]; j < goff[v + 1]; j++) {
          const u = gnb[j]
          const nd = d + gdy[j]
          if (nd < dist[u]) {
            dist[u] = nd
            heapV.push(u)
            heapD.push(nd)
            for (let k = heapV.length - 1; k > 0; ) {
              const p = (k - 1) >> 1
              if (heapD[p] <= heapD[k]) break
              swap(k, p)
              k = p
            }
          }
        }
      }
      return dist
    }
    const upper = envelope(1)
    const lowerNeg = envelope(-1)
    for (const v of involved) h[v] = (upper[v] - lowerNeg[v]) / 2
  }

  /** 点 va から道路網をたどって limit m 以内に点 vb があるか */
  const gdist = new Float64Array(V).fill(Infinity)
  const graphNear = (va: number, vb: number, limit: number): boolean => {
    const visited: number[] = [va]
    const queue: number[] = [va]
    gdist[va] = 0
    let found = false
    while (queue.length && !found) {
      let bi = 0
      for (let k = 1; k < queue.length; k++) if (gdist[queue[k]] < gdist[queue[bi]]) bi = k
      const v = queue[bi]
      queue[bi] = queue[queue.length - 1]
      queue.pop()
      if (v === vb) found = true
      for (let j = off[v]; j < off[v + 1] && !found; j++) {
        const u = nb[j]
        const d = gdist[v] + STIFF / nk[j]
        if (d < gdist[u] && d <= limit) {
          if (gdist[u] === Infinity) visited.push(u)
          gdist[u] = d
          queue.push(u)
        }
      }
    }
    for (const v of visited) gdist[v] = Infinity
    return found
  }
  // ---- 立体交差を探す ----
  interface Cross {
    ua: number; ub: number; ut: number
    la: number; lb: number; lt: number
    gap: number
    /** true = 上の道路を持ち上げる、false = 下の道路を下げる */
    raiseUpper: boolean
    /** ログ用: 上・下の道路の番号と場所 */
    ue: number
    le: number
    x: number
    z: number
    angleDeg: number
    kind: 'crossing' | 'overlap'
  }
  const crosses: Cross[] = []
  const CELL = 40
  const grid = new Map<number, number[]>()
  const segs: [number, number][] = [] // [edge, i]
  {
    edges.forEach((e, ei) => {
      const n = e.pts.length / 3
      for (let i = 0; i + 1 < n; i++) {
        const x0 = e.pts[i * 3], z0 = e.pts[i * 3 + 2], x1 = e.pts[i * 3 + 3], z1 = e.pts[i * 3 + 5]
        const s = segs.length
        segs.push([ei, i])
        for (let cx = Math.floor(Math.min(x0, x1) / CELL); cx <= Math.floor(Math.max(x0, x1) / CELL); cx++) {
          for (let cz = Math.floor(Math.min(z0, z1) / CELL); cz <= Math.floor(Math.max(z0, z1) / CELL); cz++) {
            const k = (cx + 32768) * 65536 + (cz + 32768)
            const l = grid.get(k)
            if (l) l.push(s)
            else grid.set(k, [s])
          }
        }
      }
    })
    const seen = new Set<string>()
    for (const list of grid.values()) {
      for (let p = 0; p < list.length; p++) {
        for (let q = p + 1; q < list.length; q++) {
          const [ea, ia] = segs[list[p]]
          const [eb, ib] = segs[list[q]]
          if (ea === eb) continue
          const A = edges[ea], B = edges[eb]
          if (A.from === B.from || A.from === B.to || A.to === B.from || A.to === B.to) continue
          const sa = isStructureEdge(A, infos[ea]), sb = isStructureEdge(B, infos[eb])
          if (!sa && !sb) continue
          const ax0 = A.pts[ia * 3], az0 = A.pts[ia * 3 + 2], ax1 = A.pts[ia * 3 + 3], az1 = A.pts[ia * 3 + 5]
          const bx0 = B.pts[ib * 3], bz0 = B.pts[ib * 3 + 2], bx1 = B.pts[ib * 3 + 3], bz1 = B.pts[ib * 3 + 5]
          const dax = ax1 - ax0, daz = az1 - az0, dbx = bx1 - bx0, dbz = bz1 - bz0
          const den = dax * dbz - daz * dbx
          const la = Math.hypot(dax, daz), lb = Math.hypot(dbx, dbz)
          if (la < 1e-3 || lb < 1e-3) continue
          // ほぼ平行（合流・分岐のそば）は立体交差とみなさない
          if (Math.abs(den) / (la * lb) < Math.sin((15 * Math.PI) / 180)) continue
          const ta = ((bx0 - ax0) * dbz - (bz0 - az0) * dbx) / den
          const tb = ((bx0 - ax0) * daz - (bz0 - az0) * dax) / den
          if (ta < 0 || ta > 1 || tb < 0 || tb > 1) continue
          const key = list[p] < list[q] ? `${list[p]}_${list[q]}` : `${list[q]}_${list[p]}`
          if (seen.has(key)) continue
          seen.add(key)
          // 道路網をたどって 150m 以内でつながっている2本は、合流・分岐の線が斜めに交わっているだけ（立体交差ではない）
          if (graphNear(vids[ea][ia], vids[eb][ib], 150)) continue
          const lvA = stackScore(A, infos[ea]), lvB = stackScore(B, infos[eb])
          if (lvA === lvB) {
            // 同じ高さの順位: 首都高どうし（平面交差はありえない）だけ、今の高さの高い方を上にする
            if (!(A.kind === 'motorway' && B.kind === 'motorway')) continue
          }
          // 上下は交差ごとに決める。同じ2本でもループランプのように交差ごとに
          // 上下が入れ替わる所があり、組で固定すると片方が原理的に未解決になる。
          // 意図（layer等の順）と実際の高さが3m超逆転している所は、床版などの
          // 実測側を信じて実際の上下で離す（意図どおり積み直すと大きな持ち上げになる）
          const ha = h[vids[ea][ia]] * (1 - ta) + h[vids[ea][ia + 1]] * ta
          const hb = h[vids[eb][ib]] * (1 - tb) + h[vids[eb][ib + 1]] * tb
          const intended = lvA > lvB || (lvA === lvB && ha >= hb) ? ea : eb
          const intendedClearance = intended === ea ? ha - hb : hb - ha
          const up = intendedClearance < -3 ? (intended === ea ? eb : ea) : intended
          const upper = up === ea ? 'a' : 'b'
          const U = upper === 'a' ? { e: A, ei: ea, i: ia, t: ta, s: sa } : { e: B, ei: eb, i: ib, t: tb, s: sb }
          const L = upper === 'a' ? { e: B, ei: eb, i: ib, t: tb, s: sb } : { e: A, ei: ea, i: ia, t: ta, s: sa }
          // 動かせるのは構造物（高架・橋・トンネル）だけ。地面の一般道は動かさない。
          // 下が掘割・トンネルで、上が一般道（掘割に架かる橋など）なら、下の方を下げる
          const lowerBelow =
            L.e.tunnel || infos[L.ei].layer < 0 || (L.e.kind === 'motorway' && infos[L.ei].rel.some((r) => r < -1.5))
          // 首都高本線（link でない motorway）の下を、layer の小さいランプ・一般道の高架が
          // くぐる所では、本線を持ち上げず下の道路を下げる。本線を上げると、交差点を頂点に
          // 前後100mのこぶができて本線に20%級の急勾配が生じる（東池袋ICの入口ランプと
          // 川越街道の高架が5号池袋線をくぐる所で、標高41.9m→55.6m→41.9mのこぶになっていた）。
          // layer が上より大きい下側（本線の上を渡るランプ）には適用しない
          const yieldLower =
            U.e.kind === 'motorway' && !U.e.link && L.s && !L.e.tunnel &&
            infos[L.ei].layer < infos[U.ei].layer && (L.e.link || L.e.kind !== 'motorway')
          const raiseUpper = !yieldLower && U.s && !U.e.tunnel && !(lowerBelow && U.e.kind !== 'motorway')
          // 下を下げる側でも条件は残す。掘割の首都高（layer は 0 でも目安が地面より下）に
          // 一般道の橋が架かる所で、ここで条件ごと捨てると上下が同じ高さになって壁で通れなくなる
          // （都心環状線外回り汐留付近の新尾張橋がこれだった）
          if (!raiseUpper && !(L.s && (lowerBelow || yieldLower))) continue
          let gap = L.e.tunnel ? 7 : U.e.kind === 'motorway' && L.e.kind === 'motorway' ? 6.5 : 6
          if (L.e.tunnel) {
            // トンネルの出入口のすぐそばは浅くてよい（出入口から 60m で 7m の深さ）
            const n = L.e.pts.length / 3
            let s0 = 0, total = 0
            for (let k = 1; k < n; k++) {
              const d = Math.hypot(L.e.pts[k * 3] - L.e.pts[k * 3 - 3], L.e.pts[k * 3 + 2] - L.e.pts[k * 3 - 1])
              if (k <= L.i) s0 += d
              if (k === L.i + 1) s0 += d * L.t
              total += d
            }
            const dPortal = Math.min(portal(L.e.from) ? s0 : Infinity, portal(L.e.to) ? total - s0 : Infinity)
            gap = Math.min(7, 1.5 + (dPortal * 5.5) / 60)
          }
          crosses.push({
            ua: vids[U.ei][U.i], ub: vids[U.ei][U.i + 1], ut: U.t,
            la: vids[L.ei][L.i], lb: vids[L.ei][L.i + 1], lt: L.t,
            gap,
            raiseUpper,
            ue: U.ei,
            le: L.ei,
            x: ax0 + dax * ta,
            z: az0 + daz * ta,
            angleDeg: (Math.asin(Math.min(1, Math.abs(den) / (la * lb))) * 180) / Math.PI,
            kind: 'crossing',
          })
        }
      }
    }
  }

  // ---- 横に重なっている高架（並んで走る2本の高架の路面が、平面上で重なっている所） ----
  // 交わる角度が小さいので立体交差としては見つからないが、高さが近いと壁や床版がぶつかる
  // （箱崎JCT 付近の9号深川線など）。次の条件をすべて満たす所に、上下 6.5m の条件を足す:
  //   - どちらも構造物（橋・高架）で、少なくとも一方が首都高か、どちらも橋
  //     （一般道の地下道と地上の車線が並ぶような所、施設内の道は除く）。
  //     以前は首都高どうし限定で、一般道の高架が首都高や別の高架と横に重なる所が対象外だった
  //   - ほぼ平行（25度以内）で、壁まで含めて横に 1m 以上重なっている（壁どうしが触れるだけの所は除く）
  //   - 直している途中の高さで、高さの差が 1.2m〜6.5m（1.2m 以下は同じ高さで並んでいる道路とみなす）。
  //     ただし OSM の layer が違う2本は、高さの差が 1.2m 以下でも上下に離す（layer の大きい方が上）。
  //     江戸橋JCT の都心環状線の内回り・外回りのように、小さい角度で交差していて立体交差として見つからない所
  //     高さは直している間に変わるので、何回か調べ直して見つかったものを足していく
  //   - 分岐・合流のそばではない（道路網をたどって 300m 以内でつながっている2本は、これから合流する・
  //     分かれたばかりの道路なので、同じ高さに近づいていくのが正しい）
  let overlaps = 0
  const findOverlaps = (): Cross[] => {
    const found: Cross[] = []
    const seen = new Set<string>()
    /** 2本の組ごとの候補（上下を決めるのは全部集めてから） */
    const cand = new Map<string, { ea: number; ia: number; eb: number; ib: number; tb: number; d: number; mx: number; mz: number; layer: number; side: number; angleDeg: number }[]>()
    for (const list of grid.values()) {
      for (let p = 0; p < list.length; p++) {
        for (let q = p + 1; q < list.length; q++) {
          const [ea, ia] = segs[list[p]]
          const [eb, ib] = segs[list[q]]
          if (ea === eb) continue
          const A = edges[ea], B = edges[eb]
          if (A.tunnel || B.tunnel || A.kind === 'service' || B.kind === 'service') continue
          if (A.kind !== 'motorway' && B.kind !== 'motorway' && !(A.bridge && B.bridge)) continue
          const sa = isStructureEdge(A, infos[ea]), sb = isStructureEdge(B, infos[eb])
          if (!sa || !sb) continue
          // ほぼ平行か
          let angleDeg = 0
          {
            const ax = A.pts[ia * 3 + 3] - A.pts[ia * 3], az = A.pts[ia * 3 + 5] - A.pts[ia * 3 + 2]
            const bx = B.pts[ib * 3 + 3] - B.pts[ib * 3], bz = B.pts[ib * 3 + 5] - B.pts[ib * 3 + 2]
            const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz)
            if (la < 1e-3 || lb < 1e-3) continue
            const cos = Math.abs(ax * bx + az * bz) / (la * lb)
            if (cos < Math.cos((25 * Math.PI) / 180)) continue
            angleDeg = (Math.acos(Math.min(1, cos)) * 180) / Math.PI
          }
          // A の区間の中点から B の区間までの距離
          const mx = (A.pts[ia * 3] + A.pts[ia * 3 + 3]) / 2, mz = (A.pts[ia * 3 + 2] + A.pts[ia * 3 + 5]) / 2
          const bx0 = B.pts[ib * 3], bz0 = B.pts[ib * 3 + 2]
          const dbx = B.pts[ib * 3 + 3] - bx0, dbz = B.pts[ib * 3 + 5] - bz0
          const l2 = dbx * dbx + dbz * dbz
          if (l2 < 1e-6) continue
          const tb = Math.max(0, Math.min(1, ((mx - bx0) * dbx + (mz - bz0) * dbz) / l2))
          const d = Math.hypot(mx - (bx0 + dbx * tb), mz - (bz0 + dbz * tb))
          if (d > (A.width + B.width) / 2 + 2 * 0.3 - 1.0) continue
          const key = ea < eb ? `${ea}_${eb}` : `${eb}_${ea}`
          // 同じ2本の組は、30m ごとに1つ
          const k2 = `${key}_${Math.round(mx / 30)}_${Math.round(mz / 30)}`
          if (seen.has(k2)) continue
          // 合流・分岐の除外（道路網300m）は、条件を足す候補だけに後で行う
          // （候補の全件にやると、対象を一般道の高架へ広げた分だけ生成が重くなる）
          // どちらも PLATEAU の床版に合わせた所（実測で並んでいる）は、データの線の幅が重なっているだけなので除く
          const pinned = (v: number) => w[v] >= 3
          if ((pinned(vids[ea][ia]) || pinned(vids[ea][ia + 1])) && (pinned(vids[eb][ib]) || pinned(vids[eb][ib + 1]))) continue
          seen.add(k2)
          const ha = (h[vids[ea][ia]] + h[vids[ea][ia + 1]]) / 2
          const hb = h[vids[eb][ib]] * (1 - tb) + h[vids[eb][ib + 1]] * tb
          const l = cand.get(key) ?? cand.set(key, []).get(key)!
          // B から見て A が左右どちらにあるか（2本の線が交わっていれば、場所によって入れ替わる）
          const side = Math.sign((mx - bx0) * dbz - (mz - bz0) * dbx)
          l.push({ ea, ia, eb, ib, tb, d: ha - hb, mx, mz, layer: Math.sign(infos[ea].layer - infos[eb].layer), side: d > 0.5 ? side : 0, angleDeg })
        }
      }
    }
    for (const [, list] of cand) {
      // 上下は重なっている所の高さの順（交差ごとに決める立体交差側と違い、重なりは
      // 並走区間全体で1つの上下にそろえる）。場所によって上下が入れ替わる2本
      // （重なったまま高さが入れ替わる）は、高さを合わせて並べる所なので除く
      const ea0 = list[0].ea
      const GAP = edges[ea0].kind === 'motorway' && edges[list[0].eb].kind === 'motorway' ? 6.5 : 6
      // 候補ごとに ea/eb の向きが入れ替わることがあるので、高さの差は ea0 基準にそろえる
      const dRef = (c: (typeof list)[number]) => (c.ea === ea0 ? c.d : -c.d)
      // OSM の layer が違う2本（上下に重なっていると書かれている）は、同じ高さになっていても離す
      const byLayer = list[0].ea === ea0 ? list[0].layer : -list[0].layer
      const crossing = list.some((c) => c.side > 0) && list.some((c) => c.side < 0)
      let aUp: boolean
      {
        const pos = list.filter((c) => dRef(c) > 0.3).length
        const neg = list.filter((c) => dRef(c) < -0.3).length
        const apart = list.some((c) => Math.abs(dRef(c)) > 1.2)
        if (!apart && byLayer && crossing) aUp = byLayer > 0 // どこも同じ高さで交わっている → layer の順
        else if (pos && neg) continue
        else aUp = pos > 0
      }
      // 同じ高さ（1.2m 以下）でも離すのは、どこも同じ高さで layer の順で決めたときで、
      // 2本の線が小さい角度で交わっている（左右が入れ替わる）ときだけ。並んでいるだけの2本は、データの線が近いだけ
      const sameLevelToo = byLayer !== 0 && crossing && !list.some((c) => Math.abs(c.d) > 1.2)
      for (const c of list) {
        const dd = aUp ? dRef(c) : -dRef(c)
        if ((!sameLevelToo && Math.abs(dd) <= 1.2) || dd >= GAP) continue
        if (graphNear(vids[c.ea][c.ia], vids[c.eb][c.ib], 300)) continue
        const A = edges[c.ea], B = edges[c.eb]
        const sa = isStructureEdge(A, infos[c.ea]), sb = isStructureEdge(B, infos[c.eb])
        const aIsUpper = aUp === (c.ea === ea0)
        const U = aIsUpper ? { ei: c.ea, i: c.ia, t: 0.5, s: sa, e: A } : { ei: c.eb, i: c.ib, t: c.tb, s: sb, e: B }
        const L = aIsUpper ? { ei: c.eb, i: c.ib, t: c.tb, s: sb, e: B } : { ei: c.ea, i: c.ia, t: 0.5, s: sa, e: A }
        found.push({
          ua: vids[U.ei][U.i], ub: vids[U.ei][U.i + 1], ut: U.t,
          la: vids[L.ei][L.i], lb: vids[L.ei][L.i + 1], lt: L.t,
          gap: GAP,
          // layer で上下を決めた所（同じ床版にいた下の道路を外した所）は、下の道路を下げる。
          // 本線の下に並ぶ layer の小さいランプも同じく下げる（本線にこぶを作らない。立体交差側と同じ）
          raiseUpper:
            U.s && !U.e.tunnel && !(sameLevelToo && Math.abs(c.d) <= 1.2) &&
            !(U.e.kind === 'motorway' && !U.e.link && L.s && infos[L.ei].layer < infos[U.ei].layer &&
              (L.e.link || L.e.kind !== 'motorway')),
          ue: U.ei, le: L.ei, x: c.mx, z: c.mz, angleDeg: c.angleDeg, kind: 'overlap',
        })
      }
    }
    return found
  }

  // ---- 少しずつ直す（ガウス・ザイデル法＋立体交差の条件） ----
  // 立体交差で足りない高さは「目安の持ち上げ（上の道路）・押し下げ（下の道路）」として足していく
  // （なめらかさで前後へ広がる）。足りない分は、動かしやすい方（目安に合わせる力が弱い方）を多めに動かす。
  // もとの方針（上を持ち上げる／下を下げる）の側を4倍動かしやすくする。
  // 地面の一般道や PLATEAU の床版に合わせた点（合わせる力が強い点）は、上下 1.5m までしか動かさない
  const liftUp = new Float64Array(V)
  const liftDown = new Float64Array(V)
  const CAP = 1.5
  /** どの点も、目安から 15m を超えては動かさない（条件どうしが食い違っていても、高さが限りなく上がらないように） */
  const MAX_LIFT = 15
  let unresolved = 0
  const ITER = 1000
  for (let it = 0; it < ITER; it++) {
    for (let v = 0; v < V; v++) {
      let s = (w[v] > 0 ? tw[v] / w[v] + liftUp[v] + liftDown[v] : h[v]) * w[v]
      let k = w[v]
      for (let j = off[v]; j < off[v + 1]; j++) {
        s += nk[j] * h[nb[j]]
        k += nk[j]
      }
      if (k > 0) h[v] = s / k
    }
    if (it % 5 === 4) {
      for (const c of crosses) {
        const hu = h[c.ua] * (1 - c.ut) + h[c.ub] * c.ut
        const hl = h[c.la] * (1 - c.lt) + h[c.lb] * c.lt
        // 足りなければ持ち上げ（下げ）、余っていれば動かしすぎた分を少し戻す（行き過ぎを防ぐ）
        const short = hl + c.gap - hu
        const step = short > 0.05 ? short * 0.3 : short < -0.3 ? short * 0.3 : 0
        if (step === 0) continue
        const mu = (c.raiseUpper ? 4 : 1) / (w[c.ua] + w[c.ub] + 0.1)
        const ml = (c.raiseUpper ? 1 : 4) / (w[c.la] + w[c.lb] + 0.1)
        const fu = mu / (mu + ml)
        for (const v of [c.ua, c.ub]) {
          liftUp[v] = Math.min(w[v] >= 1 ? CAP : MAX_LIFT, Math.max(0, liftUp[v] + step * fu))
        }
        for (const v of [c.la, c.lb]) {
          liftDown[v] = Math.max(w[v] >= 1 ? -CAP : -MAX_LIFT, Math.min(0, liftDown[v] - step * (1 - fu)))
        }
      }
      // 本線の勾配上限も並行して効かせる（持ち上げが狭い範囲に集中して急勾配になる前に、
      // 前後へ広げながら立体交差の条件と折り合いをつける）
      relaxGrade(10, 0)
    }
  }
  // ---- 仕上げ: まだ高さが足りない所を、なめらかなこぶ（くぼみ）で直接直す ----
  // 上の道路（または下の道路）を、交差する点を頂点に、道路に沿って前後へ 0 に戻る形で持ち上げる（下げる）。
  // つながっている先の道路にも同じように広がるので段差はできない。こぶで別の交差が足りなくなることがあるので6回くり返す。
  // 半径は不足量に応じて広げる（最小100m・最大500m）。以前は半径100m固定・本線は量4m上限で、
  // 大きな不足は勾配上限の中で埋められず未解決に残っていた
  const smoothstep = (t: number) => {
    const x = Math.min(1, Math.max(0, t))
    return x * x * (3 - 2 * x)
  }
  const dist = new Float64Array(V).fill(Infinity)
  const touched: number[] = []
  /** 仕上げで動かした量（点ごと。12m を超えては動かさない） */
  const moved = new Float64Array(V)
  const MAX_BUMP = 12
  // こぶの最大勾配は 1.5 × 量 / 半径（smoothstep の最大傾き）。半径を量に比例させて
  // 首都高本線は5.5%（勾配上限6%に余裕を持たせる）、ランプ・一般道の高架は9.5%以内に保つ。
  // 半径500mでも埋まらない分は未解決として残す（急勾配のこぶよりまし）
  const bumpGrade = (e: EdgeData) => (e.kind === 'motorway' && !e.link ? 0.055 : 0.095)
  const bump = (seeds: number[], amount: number, gradeLimit: number) => {
    const radius = Math.min(500, Math.max(100, (1.5 * Math.abs(amount)) / gradeLimit))
    // 道路網の上で、種の点からの距離（半径以内）を求める（ダイクストラ法を簡単にしたもの）
    const queue: number[] = []
    for (const v of seeds) {
      dist[v] = 0
      touched.push(v)
      queue.push(v)
    }
    while (queue.length) {
      // 距離の小さい順に取り出す（数が少ないので単純な探し方で十分）
      let bi = 0
      for (let k = 1; k < queue.length; k++) if (dist[queue[k]] < dist[queue[bi]]) bi = k
      const v = queue[bi]
      queue[bi] = queue[queue.length - 1]
      queue.pop()
      for (let j = off[v]; j < off[v + 1]; j++) {
        const u = nb[j]
        const d = dist[v] + STIFF / nk[j]
        if (d < dist[u] && d < radius) {
          if (dist[u] === Infinity) touched.push(u)
          dist[u] = d
          queue.push(u)
        }
      }
    }
    // 一番動かす点が上限を超えないように、量を減らす
    let lim = Math.min(Math.abs(amount), (gradeLimit * radius) / 1.5)
    for (const v of seeds) lim = Math.min(lim, Math.max(0, MAX_BUMP - Math.abs(moved[v])))
    const a = Math.sign(amount) * lim
    for (const v of touched) {
      const d = a * (1 - smoothstep(dist[v] / radius))
      h[v] += d
      moved[v] += d
      dist[v] = Infinity
    }
    touched.length = 0
  }
  const finalOverlaps: Cross[] = []
  // こぶは近くの条件どうしで重なって効くため、1回で全量を足すと行き過ぎる。
  // 量は不足の65%ずつにし、6回（＋包絡線後の再修正）で寄せる
  for (let round = 0; round < 6; round++) {
    const ov = findOverlaps()
    if (round === 0) overlaps = ov.length
    if (round === 5) finalOverlaps.push(...ov)
    for (const c of [...crosses, ...ov]) {
      const hu = h[c.ua] * (1 - c.ut) + h[c.ub] * c.ut
      const hl = h[c.la] * (1 - c.lt) + h[c.lb] * c.lt
      const short = hl + c.gap - hu
      if (short <= 0) continue
      if (c.raiseUpper) bump([c.ua, c.ub], (short + 0.3) * 0.65, bumpGrade(edges[c.ue]))
      else bump([c.la, c.lb], -(short + 0.3) * 0.65, bumpGrade(edges[c.le]))
    }
  }

  // ---- 本線の勾配上限を最終適用する ----
  // こぶの仕上げで重なった分も含め、包絡線法で本線の全区間を上限以内に厳密に収める
  // （隣区間だけを均す反復は長く続く急勾配で収束しないため、最終保証は距離変換で行う）。
  // 包絡線で上下間隔が崩れた所は、こぶ→包絡線を最大3回くり返して直し直す。
  // ただし未解決（件数、次に不足量の合計）が減った場合だけ採用し、悪化したら戻す。
  // それでも残る所は急勾配では埋めず、未解決一覧として返す
  const labelOf = (ei: number) => {
    const e = edges[ei]
    return `${e.kind}${e.link ? '_link' : ''} ${e.ref ?? ''} ${e.name ?? ''}`.trim()
  }
  const measureUnresolved = (): { list: UnresolvedCrossing[]; sum: number; worst: number } => {
    const list: UnresolvedCrossing[] = []
    let sum = 0
    let worst = 0
    for (const c of [...crosses, ...finalOverlaps]) {
      const hu = h[c.ua] * (1 - c.ut) + h[c.ub] * c.ut
      const hl = h[c.la] * (1 - c.lt) + h[c.lb] * c.lt
      const short = c.gap - (hu - hl)
      worst = Math.max(worst, short)
      if (short > 0.5) {
        sum += short
        list.push({
          kind: c.kind, x: c.x, z: c.z, angleDeg: c.angleDeg, gap: c.gap,
          clearance: hu - hl, short, upperEdge: c.ue, lowerEdge: c.le,
          upper: labelOf(c.ue), lower: labelOf(c.le), raiseUpper: c.raiseUpper,
        })
      }
    }
    list.sort((a, b) => b.short - a.short)
    return { list, sum, worst }
  }
  const beforeGrade = h.slice()
  applyGradeEnvelope()
  let best = measureUnresolved()
  for (let round = 0; round < 3 && best.list.length > 0; round++) {
    const savedH = h.slice()
    const savedMoved = moved.slice()
    for (const c of [...crosses, ...finalOverlaps]) {
      const hu = h[c.ua] * (1 - c.ut) + h[c.ub] * c.ut
      const hl = h[c.la] * (1 - c.lt) + h[c.lb] * c.lt
      const short = hl + c.gap - hu
      if (short <= 0.5) continue
      if (c.raiseUpper) bump([c.ua, c.ub], (short + 0.3) * 0.65, bumpGrade(edges[c.ue]))
      else bump([c.la, c.lb], -(short + 0.3) * 0.65, bumpGrade(edges[c.le]))
    }
    applyGradeEnvelope()
    const cur = measureUnresolved()
    if (cur.list.length < best.list.length || (cur.list.length === best.list.length && cur.sum < best.sum - 0.01)) {
      best = cur
    } else {
      h.set(savedH)
      moved.set(savedMoved)
      break
    }
  }
  unresolved = best.list.length
  const worst = best.worst
  if (process.env.DEBUG_HEIGHTS) {
    for (const u of best.list) {
      console.log(
        `  足りない${u.kind === 'crossing' ? '立体交差' : '横重なり'}: 上 ${u.upperEdge} ${u.upper} / 下 ${u.lowerEdge} ${u.lower} ` +
          `必要 ${u.gap.toFixed(1)}m・実際 ${u.clearance.toFixed(1)}m・不足 ${u.short.toFixed(1)}m（${u.x.toFixed(0)}, ${u.z.toFixed(0)}）` +
          `${u.raiseUpper ? '上を持ち上げ' : '下を下げる'}`,
      )
    }
  }
  let gradeMovedMax = 0
  for (let v = 0; v < V; v++) gradeMovedMax = Math.max(gradeMovedMax, Math.abs(h[v] - beforeGrade[v]))
  let gradeMax = 0
  let gradeOver = 0
  for (let s = 0; s < gradeA.length; s++) {
    const g = Math.abs(h[gradeB[s]] - h[gradeA[s]]) / gradeLen[s]
    if (g > gradeMax) gradeMax = g
    if (g > gradeCapSeg[s] + 0.005) gradeOver++
  }

  // ---- 書き戻す ----
  edges.forEach((e, ei) => {
    const ids = vids[ei]
    for (let i = 0; i < ids.length; i++) e.pts[i * 3 + 1] = Math.round(h[ids[i]] * 100) / 100
  })
  return {
    points: V, deckPoints, crossings: crosses.length, overlaps, unresolved, worst, unresolvedList: best.list,
    gradeCap: GRADE_CAP, gradeCapMountain: GRADE_CAP_MOUNTAIN, gradeMax, gradeOver, gradeMovedMax,
  }
}
