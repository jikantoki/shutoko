/**
 * 一般道の歩道の幅と植樹帯（道路と建物のすき間に合わせて決める）。
 *
 * データ作成時に、車道の端から建物（か隣の道路）までのすき間を約10mおきに測ってある（tools/road/setback.ts → road/setback.bin）。
 * すき間が歩道の標準の幅より明らかに広い所は、実際の幹線道路のように歩道を広く取り、車道側に植樹帯を入れる。
 *
 *   使える幅 = すき間 − 0.3m（建物との間を少し空ける）。25m 以内に何もない所（公園・川沿い）は 標準 + 2.4m とみなす
 *   幹線（国道・都道の主要道路）… 使える幅が 標準 + 2.0m 以上なら植樹帯 1.5m（標準 + 3m 以上なら 1.8m）。歩道は残り（最大 6m）
 *   区道クラス（tertiary）       … 標準 + 4.5m 以上なら植樹帯 1.2m（実際の区道は植樹帯が少ないので控えめに）。歩道は最大 3.5m
 *   歩道のある生活道路          … 植樹帯なし。歩道は最大 2m
 *   使える幅が標準より狭い所（建物のデータが道路にはみ出している所など）は標準のまま
 *
 * 植樹帯は 30m 以上続く所だけにし、歩道の幅は前後でならす。交差点の口から 8m の間は標準の歩道・植樹帯なしに戻し
 * （交差点の角は標準の歩道の幅で作ってある）、そこから 6m かけて広げる。中央分離帯の側は対象外。
 * 標準と変わらない道路は、今までどおり路面の絵に描いた歩道を使う。
 * setback.bin は全域分を1ファイルで持ち（23区で約2MB、一都三県でも約6〜8MB見込み）、
 * 添字は全域エッジID。タイル方式の部分構築でもそのまま引けるためタイル化はしない。
 */
import { isMedianSide, junctionsOf, sidewalkWidth, type Edge, type RoadNetwork } from '@shutoko/shared'

const OPEN = 255

interface RawData {
  /** エッジごとの区切りの数と、データの始まり */
  count: Uint16Array
  offset: Uint32Array
  bytes: Uint8Array
}

export interface SideProfile {
  /** 区切りの数（区切り k の真ん中は (k + 0.5) × 長さ / n） */
  n: number
  /** 植樹帯の幅（m。0 = なし） */
  plant: Float32Array
  /** 歩道の幅（m） */
  walk: Float32Array
}

const raws = new WeakMap<RoadNetwork, RawData>()
const profiles = new WeakMap<RoadNetwork, Map<number, SideProfile | null>>()

/**
 * setback.bin を解析する（形式が違う・途中で切れている場合は null）。
 * ヘッダのエッジ数は生成時の全域の本数で、添字は全域エッジID。
 * タイル方式の部分構築では常駐分（net.edges.length）より多いのが正常なので、
 * 呼び出し側は全域の本数（部分構築では manifest の totalEdges 由来の
 * net.edgeIdCapacity、全域構築では net.edges.length）を渡して照合すること。
 * 以前は常駐分と比較していたため、タイル方式では常に対象外になり、
 * 広い歩道・植樹帯・中央分離帯プロファイルが標準歩道に戻っていた。
 */
export function parseSetbackData(buf: Uint8Array, expectedEdges: number): RawData | null {
  if (buf.byteLength < 8 || String.fromCharCode(...buf.subarray(0, 4)) !== 'SBK1') return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const edges = dv.getUint32(4, true)
  if (edges !== expectedEdges) return null
  const count = new Uint16Array(edges)
  const offset = new Uint32Array(edges)
  // 全域エッジ数（部分構築では179万件級）のループになるため、
  // DataView.getUint16 の呼び出しではなくバイト直接読みにする（2026-12-24）
  const len = buf.byteLength
  let o = 8
  for (let i = 0; i < edges; i++) {
    if (o + 2 > len) return null
    const n = buf[o] | (buf[o + 1] << 8)
    count[i] = n
    offset[i] = o + 2
    o += 2 + n * 2
    if (o > len) return null
  }
  return { count, offset, bytes: buf }
}

/** すき間のデータを読み込む（なければ何もしない = 今までどおりの歩道） */
export async function loadRoadside(
  net: RoadNetwork,
  url: string,
  prefetched?: Promise<Uint8Array | null>,
): Promise<void> {
  try {
    let buf: Uint8Array
    if (prefetched) {
      const b = await prefetched
      if (!b) return
      buf = b
    } else {
      const res = await fetch(url)
      if (!res.ok) return
      buf = new Uint8Array(await res.arrayBuffer())
    }
    // 部分構築では全域の本数（edgeIdCapacity）、全域構築では常駐分＝全域分と照合する。
    // 全域構築でIDが疎な合成データでも従来どおり通るよう、常駐分との一致も受け付ける
    const expected = net.partial ? net.edgeIdCapacity : net.edges.length
    const raw = parseSetbackData(buf, expected) ??
      (net.partial ? null : parseSetbackData(buf, net.edgeIdCapacity))
    if (!raw) {
      const declared =
        buf.byteLength >= 8 && String.fromCharCode(...buf.subarray(0, 4)) === 'SBK1'
          ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(4, true)
          : null
      console.warn(
        `[歩道] setback.bin が道路データと合いません（setback ${declared ?? '形式不明'} 本 / 道路 全域 ${expected} 本・常駐 ${net.edges.length} 本）。npm run data:setback で作り直してください`,
      )
      return
    }
    raws.set(net, raw)
    profiles.delete(net)
    medians.delete(net)
  } catch (e) {
    console.warn('[歩道] setback.bin を読み込めませんでした', e)
  }
}

const key = (e: Edge, side: number) => e.id * 2 + (side < 0 ? 0 : 1)

/** 片側の歩道・植樹帯の形（標準の歩道のままなら null） */
export function sideProfile(net: RoadNetwork, e: Edge, side: number): SideProfile | null {
  let cache = profiles.get(net)
  if (!cache) profiles.set(net, (cache = new Map()))
  const k = key(e, side)
  let p = cache.get(k)
  if (p === undefined) cache.set(k, (p = computeProfile(net, e, side)))
  return p
}

function computeProfile(net: RoadNetwork, e: Edge, side: number): SideProfile | null {
  const raw = raws.get(net)
  if (!raw || e.id < 0 || e.id >= raw.count.length) return null
  const n = raw.count[e.id]
  if (!n) return null
  const base = sidewalkWidth(e)
  if (base <= 0) return null
  const J = junctionsOf(net)
  if (isMedianSide(J, e, side)) return null
  const major = e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary'
  const tert = e.kind === 'tertiary'
  const maxWalk = major ? 6 : tert ? 3.5 : 2
  // 区道クラスは植樹帯のある道が少ないので、すき間がかなり広い所（標準 + 4.5m 以上）だけ
  const plantNeed = major ? 2.0 : 4.5
  const at = raw.offset[e.id] + (side < 0 ? 0 : n)
  const plant = new Float32Array(n)
  const walk0 = new Float32Array(n)
  for (let k = 0; k < n; k++) {
    const v = raw.bytes[at + k]
    const avail = v === OPEN ? base + 2.4 : v / 10 - 0.3
    if ((major || tert) && avail >= base + plantNeed) {
      plant[k] = major ? (avail >= base + 3 ? 1.8 : 1.5) : 1.2
      walk0[k] = Math.min(maxWalk, Math.max(base, avail - plant[k]))
    } else {
      walk0[k] = Math.min(maxWalk, Math.max(base, avail))
    }
  }
  // 植樹帯は 3 区切り（約30m）以上続く所だけ
  for (let k = 0; k < n; ) {
    if (plant[k] <= 0) {
      k++
      continue
    }
    let j = k
    while (j < n && plant[j] > 0) j++
    if (j - k < 3) {
      for (let m = k; m < j; m++) {
        plant[m] = 0
        // 植樹帯のぶんは歩道にする
        const v = raw.bytes[at + m]
        const avail = v === OPEN ? base + 2.4 : v / 10 - 0.3
        walk0[m] = Math.min(maxWalk, Math.max(base, avail))
      }
    }
    k = j
  }
  // 歩道の幅を前後でならす
  const walk = new Float32Array(n)
  for (let k = 0; k < n; k++) {
    let s = 0, c = 0
    for (let j = Math.max(0, k - 1); j <= Math.min(n - 1, k + 1); j++) {
      s += walk0[j]
      c++
    }
    walk[k] = s / c
  }
  // 交差点の口の近くは標準に戻す
  const s0 = J.trimStart[e.id]
  const s1 = e.length - J.trimEnd[e.id]
  let custom = false
  for (let k = 0; k < n; k++) {
    const s = ((k + 0.5) * e.length) / n
    const d = Math.min(s - s0, s1 - s)
    if (d < 10) plant[k] = 0
    const f = Math.max(0, Math.min(1, (d - 8) / 6))
    walk[k] = base + (walk[k] - base) * f
    if (plant[k] > 0 || walk[k] > base + 0.4) custom = true
  }
  return custom ? { n, plant, walk } : null
}

/** 距離 s での片側の植樹帯と歩道の幅（標準なら plant = 0, walk = 標準） */
export function sideAt(net: RoadNetwork, e: Edge, side: number, s: number, out = { plant: 0, walk: 0 }): { plant: number; walk: number } {
  const p = sideProfile(net, e, side)
  if (!p) {
    out.plant = 0
    out.walk = isMedianSide(junctionsOf(net), e, side) ? 0 : sidewalkWidth(e)
    return out
  }
  const f = Math.max(0, Math.min(p.n - 1, (s / e.length) * p.n - 0.5))
  const k = Math.floor(f)
  const t = f - k
  const k2 = Math.min(p.n - 1, k + 1)
  // 植樹帯は途中で細くしない（区切りの境目で切り替える）
  out.plant = t < 0.5 ? p.plant[k] : p.plant[k2]
  out.walk = p.walk[k] + (p.walk[k2] - p.walk[k]) * t
  return out
}

/** 中央分離帯の半分の幅（cut = 交差点の近くで切った幅、full = 切る前） */
export interface MedianProfile {
  cut: Float32Array
  full: Float32Array
}
const medians = new WeakMap<RoadNetwork, Map<number, MedianProfile | null>>()

/**
 * 中央分離帯の側の、車道の端から分離帯の真ん中までの幅（区切りごと。分離帯でない・測れないなら null）。
 * すき間のデータは向かいの道路の歩道の外側までなので、向かいの道路の標準の歩道の幅（自分と同じとみなす）を足して半分にする。
 * 上下線それぞれが自分の側の半分を描くと、真ん中でつながる
 */
export function medianProfile(net: RoadNetwork, e: Edge, side: number): MedianProfile | null {
  let cache = medians.get(net)
  if (!cache) medians.set(net, (cache = new Map()))
  const k = key(e, side)
  let p = cache.get(k)
  if (p !== undefined) return p
  p = null
  const raw = raws.get(net)
  const n = raw && e.id >= 0 && e.id < raw.count.length ? raw.count[e.id] : 0
  if (raw && n && isMedianSide(junctionsOf(net), e, side)) {
    const at = raw.offset[e.id] + (side < 0 ? 0 : n)
    const half = new Float32Array(n)
    let any = false
    for (let i = 0; i < n; i++) {
      const v = raw.bytes[at + i]
      if (v === OPEN) continue
      // 半分の幅は最大 4m まで。すき間の測定が向かいの道路を取りこぼすと
      // 実際より大きく出て、植え込みが向かいの車線まで張り出すため
      half[i] = Math.min(4, (v / 10 + sidewalkWidth(e)) / 2)
      if (half[i] >= 0.3) any = true
    }
    // 交差点の口の近くは分離帯を切る（横断歩道・右折の車が通るため。切った所は舗装）
    const J = junctionsOf(net)
    const s0 = J.trimStart[e.id], s1 = e.length - J.trimEnd[e.id]
    const cut = half.slice()
    for (let i = 0; i < n; i++) {
      const s = ((i + 0.5) * e.length) / n
      if (Math.min(s - s0, s1 - s) < 9) cut[i] = 0
    }
    if (any) p = { cut, full: half }
  }
  cache.set(k, p)
  return p
}

/** 距離 s での中央分離帯の半分の幅（0 = なし）。full = 交差点の近くで切る前の幅 */
export function medianAt(net: RoadNetwork, e: Edge, side: number, s: number, full = false): number {
  const mp = medianProfile(net, e, side)
  if (!mp) return 0
  const p = full ? mp.full : mp.cut
  const n = p.length
  const f = Math.max(0, Math.min(n - 1, (s / e.length) * n - 0.5))
  const k = Math.floor(f)
  const k2 = Math.min(n - 1, k + 1)
  // 0 の区切り（交差点の近く）との境目では切り替える
  if (p[k] === 0 || p[k2] === 0) return f - k < 0.5 ? p[k] : p[k2]
  return p[k] + (p[k2] - p[k]) * (f - k)
}
