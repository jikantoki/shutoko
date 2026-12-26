/**
 * 道路網イメージ: サーバーの交通シミュレーションが使う静的な表の一式。
 *
 * 名前付きの型付き配列（区画）の集まりで、1つの連続したバッファへ並べられる。
 * ファイルから読んだバッファにはビューを張るだけで復元でき、エッジごとの処理はしない。
 * 初回（キャッシュなし）も同じ区画から同じ手順で道路網を作るので、
 * 「初回起動だけ・キャッシュ起動だけで起きる違い」が生まれない。
 *
 * バッファの並び（すべてリトルエンディアン）:
 *   0  識別子 'SHSIMNET'（8バイト）
 *   8  形式の版 u32 / 12 ヘッダー JSON の長さ u32
 *   16 全体の長さ f64 / 24 ヘッダー JSON の CRC32 u32 / 28 予備
 *   32 ヘッダー JSON（生成条件・件数・各区画の型／位置／長さ／CRC32）
 *   …  区画（64バイト境界）
 */
import type { RoadNetwork } from '../network.ts'
import { primeStopLines } from '../junctions.ts'
import { primeEdgeGeom, primeTrafficPools, type EdgeGeomCache, type TrafficMode, type TrafficPools } from '../traffic.ts'
import { primeTrafficSliceTable, type DensityStatics } from '../density.ts'
import { primeCongestionGeom, type CongestionGeom } from '../congestion.ts'
import { SimRoadNetwork, type SimNetworkInfo, type SimStore } from './simNetwork.ts'

/** 区画の増減・型・意味を変えたら上げる（古いキャッシュは読まれず、作り直される）。
 * 版2（2026-12-26）: 自転車の密度表（density.bicycle.*）を追加したため、
 * 版1のキャッシュは読まずに作り直す（初回起動だけ構築が重くなる） */
export const SIM_IMAGE_VERSION = 2
const MAGIC = 'SHSIMNET'
const FIXED_HEADER = 32
const ALIGN = 64

export type SimArray =
  | Float64Array | Float32Array | Int32Array | Uint32Array | Int16Array | Uint16Array | Int8Array | Uint8Array
const TYPES = { f64: Float64Array, f32: Float32Array, i32: Int32Array, u32: Uint32Array, i16: Int16Array, u16: Uint16Array, i8: Int8Array, u8: Uint8Array }
type TypeName = keyof typeof TYPES
const typeNameOf = (a: SimArray): TypeName => (Object.keys(TYPES) as TypeName[]).find((k) => a instanceof TYPES[k])!

export interface SimImageMeta extends SimNetworkInfo {
  /** 件数（読み込み時に区画の長さと突き合わせる） */
  edges: number
  allEdges: number
  points: number
  eventCandidates: number
}

export interface SimImage {
  meta: SimImageMeta
  sections: Record<string, SimArray>
}

export interface SimImageSection {
  name: string
  type: TypeName
  offset: number
  length: number
  crc: number
}
export interface SimImageHeader {
  meta: SimImageMeta
  /** 生成条件（入力データ・生成処理の識別。中身は保存する側が決める） */
  key: Record<string, string>
  sections: SimImageSection[]
}

export class SimImageError extends Error {}

const align = (n: number) => Math.ceil(n / ALIGN) * ALIGN
const bytesOf = (a: SimArray) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

/** 書き出す順のバイト列（先頭の固定部＋ヘッダー、続いて各区画）。大きな写しは作らない */
export function* packSimImage(
  image: SimImage,
  key: Record<string, string>,
  crc32: (data: Uint8Array) => number,
): Generator<Uint8Array, void, void> {
  const names = Object.keys(image.sections)
  const sections: SimImageSection[] = names.map((name) => {
    const a = image.sections[name]
    return { name, type: typeNameOf(a), offset: 0, length: a.length, crc: crc32(bytesOf(a)) }
  })
  // 位置の桁数でヘッダーの長さが変わるため、余裕を持った先頭から並べる
  const draft = new TextEncoder().encode(JSON.stringify({ meta: image.meta, key, sections } satisfies SimImageHeader))
  let at = align(FIXED_HEADER + draft.length + sections.length * 16)
  const first = at
  for (let i = 0; i < sections.length; i++) {
    sections[i].offset = at
    at = align(at + image.sections[names[i]].byteLength)
  }
  const header = new TextEncoder().encode(JSON.stringify({ meta: image.meta, key, sections } satisfies SimImageHeader))
  const head = new Uint8Array(first)
  head.set(new TextEncoder().encode(MAGIC))
  const dv = new DataView(head.buffer)
  dv.setUint32(8, SIM_IMAGE_VERSION, true)
  dv.setUint32(12, header.length, true)
  dv.setFloat64(16, at, true)
  dv.setUint32(24, crc32(header), true)
  head.set(header, FIXED_HEADER)
  yield head
  for (const name of names) {
    const b = bytesOf(image.sections[name])
    yield b
    const rest = align(b.length) - b.length
    if (rest) yield new Uint8Array(rest)
  }
}

/** 先頭の固定部を読み、ヘッダーまでに必要なバイト数と全体の長さを返す。形式が違えば例外 */
export function readSimImagePrefix(head: Uint8Array): { headerEnd: number; total: number } {
  if (head.length < FIXED_HEADER) throw new SimImageError('ファイルが短すぎます')
  if (new TextDecoder().decode(head.subarray(0, 8)) !== MAGIC) throw new SimImageError('道路網イメージではありません')
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const version = dv.getUint32(8, true)
  if (version !== SIM_IMAGE_VERSION) throw new SimImageError(`形式の版が違います（ファイル ${version}・必要 ${SIM_IMAGE_VERSION}）`)
  const headerEnd = FIXED_HEADER + dv.getUint32(12, true)
  const total = dv.getFloat64(16, true)
  if (!Number.isSafeInteger(total) || headerEnd > total) throw new SimImageError('固定部が壊れています')
  return { headerEnd, total }
}

/** ヘッダーだけを読む（状態確認・生成条件の照合用。区画の中身は見ない） */
export function readSimImageHeader(head: Uint8Array, crc32: (data: Uint8Array) => number): SimImageHeader {
  const { headerEnd } = readSimImagePrefix(head)
  if (head.length < headerEnd) throw new SimImageError('ヘッダーが途中で切れています')
  const json = head.subarray(FIXED_HEADER, headerEnd)
  const want = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(24, true)
  if (crc32(json) !== want) throw new SimImageError('ヘッダーの検査値が一致しません')
  return JSON.parse(new TextDecoder().decode(json)) as SimImageHeader
}

/**
 * ファイル全体のバッファから復元する（写しを作らずビューを張る）。
 * 長さ・位置・検査値のどれかがおかしければ SimImageError を投げる
 */
export function openSimImage(
  buffer: ArrayBuffer | SharedArrayBuffer,
  crc32: (data: Uint8Array) => number,
): { image: SimImage; header: SimImageHeader } {
  const bytes = new Uint8Array(buffer)
  const { headerEnd, total } = readSimImagePrefix(bytes)
  if (total !== bytes.length) throw new SimImageError(`長さが合いません（${bytes.length} / ${total}）`)
  const header = readSimImageHeader(bytes, crc32)
  const sections: Record<string, SimArray> = {}
  for (const s of header.sections) {
    const T = TYPES[s.type]
    if (!T || s.offset % ALIGN !== 0 || s.offset < headerEnd || !Number.isSafeInteger(s.length) || s.length < 0 || s.offset + s.length * T.BYTES_PER_ELEMENT > total) {
      throw new SimImageError(`区画 ${s.name} の位置が壊れています`)
    }
    const a = new T(buffer as ArrayBuffer, s.offset, s.length) as SimArray
    if (crc32(bytesOf(a)) !== s.crc) throw new SimImageError(`区画 ${s.name} の検査値が一致しません`)
    sections[s.name] = a
  }
  return { image: { meta: header.meta, sections }, header }
}

/** 接頭辞の付いた区画をまとめて取り出す（'store.' → { from, to, ... }） */
function group<T>(sections: Record<string, SimArray>, prefix: string): T {
  const out: Record<string, SimArray> = {}
  for (const name of Object.keys(sections)) if (name.startsWith(prefix)) out[name.slice(prefix.length)] = sections[name]
  return out as T
}

/** イメージから道路網を作り、計算済みの静的な表をシミュレーションへ渡す */
export function networkFromSimImage(image: SimImage): SimRoadNetwork {
  const { sections, meta } = image
  const need = (name: string, length: number): void => {
    if (sections[name]?.length !== length) throw new SimImageError(`区画 ${name} の件数が合いません`)
  }
  need('store.from', meta.edges)
  need('store.state', meta.allEdges)
  need('geom.length', meta.allEdges)
  need('stopLine', meta.allEdges)
  need('store.xs', meta.points)
  need('event.ids', meta.eventCandidates)
  const geom = group<EdgeGeomCache>(sections, 'geom.')
  const store = group<SimStore>(sections, 'store.')
  // 交通側の表と同じ値は1本だけ持つ
  store.length = geom.length
  store.cx = geom.cx
  store.cz = geom.cz
  store.radius = geom.radius
  store.signal = geom.signal
  store.signalGroup = geom.signalGroup
  const net = new SimRoadNetwork(store, meta)
  primeStatics(net, image, geom)
  return net
}

function primeStatics(net: RoadNetwork, image: SimImage, geom: EdgeGeomCache): void {
  const { sections } = image
  primeEdgeGeom(net, geom)
  primeStopLines(net, sections.stopLine as Float32Array)
  primeTrafficSliceTable(net, sections.slice as Uint8Array)
  primeCongestionGeom(net, { ...group<CongestionGeom>(sections, 'congestion.'), length: geom.length })
  const pools = (mode: TrafficMode, density: boolean): TrafficPools => {
    const p = group<TrafficPools>(sections, `pool.${mode}.`)
    return { pool: p.pool, entries: p.entries ?? p.pool, weights: p.weights, density: density ? group<DensityStatics>(sections, `density.${mode}.`) : null }
  }
  primeTrafficPools(net, { motorway: pools('motorway', true), ground: pools('ground', true), bicycle: pools('bicycle', true) })
}

/** 抜き打ちイベントの候補（停車・到達できる下道）の番号と名前 */
export class EventCandidates {
  readonly ids: Int32Array
  private readonly nameIndex: Int32Array
  private readonly names: string[]
  constructor(image: SimImage) {
    this.ids = image.sections['event.ids'] as Int32Array
    this.nameIndex = image.sections['event.name'] as Int32Array
    this.names = JSON.parse(new TextDecoder().decode(image.sections['event.names'] as Uint8Array)) as string[]
  }
  get length(): number { return this.ids.length }
  nameAt(i: number): string { return this.names[this.nameIndex[i]] }
}
