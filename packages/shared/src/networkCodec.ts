/**
 * network.bin の読み書き。
 *
 * network.json は23区全域で90〜115MBと GitHub の100MB制限に当たるため、
 * 数値配列と文字列辞書を詰めたバイナリ形式にした。読み込み側は
 * network.bin を優先し、なければ従来の network.json にフォールバックする。
 *
 * 版2（2026-12-16、川崎・横浜・大宮・千葉等への範囲拡大を見越した軽量化）:
 * 版1はエッジ1本の固定部だけで59バイトあり、23区全域（464,247本・54.2MB）の
 * 半分以上が固定部だった。範囲が数倍になると250〜400MB級になり、初回
 * 読み込みにも GitHub の100MB制限にも収まらない。版2は次で詰める。
 * - 整数はすべて varint（小さい値ほど短い）。座標は cm 単位に量子化して
 *   前の点との差分を zigzag varint で書く（誤差は最大5mm。路面・当たり判定の
 *   精度として十分で、生成側も座標を cm 程度に丸めている）
 * - from / to の OSM ノードID（8バイト×2）は、実行時に「同じノードか」の
 *   同一性判定にしか使わないため、出現順の連番に置き換えて差分 varint で書く。
 *   復号後の from / to は元の OSM ID ではなく連番になる（同一性は保たれる）
 * - 名前・路線番号・行き先・規制時間帯は、有るものだけ書く（ビットマスク）
 * - 復号時の折れ線は number[]（1要素8バイト＋配列の管理領域）ではなく、
 *   大きな Float32Array を切り出した subarray で返す。23区全域では
 *   折れ線だけで約560万要素あり、number[] だと一時的に100MB級のヒープを
 *   使っていた（iPhone のタブメモリ上限・サーバーの RSS 対策）
 * 読み込みは版1・版2の両方に対応する。書き出しは版2のみのため、
 * 新しい network.bin を古いクライアント／サーバーでは読めない
 * （クライアント・サーバー・データを揃えて更新すること）。
 */
import type { EdgeData, NetworkData, PointData, RoadKind, TurnData } from './network.ts'

const MAGIC = 'SHNT'
const VERSION = 2
export const NETWORK_KINDS: RoadKind[] = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service']
const POINT_KINDS: PointData['kind'][] = ['traffic_signals', 'stop', 'motorway_junction']

class Writer {
  private out = new Uint8Array(1 << 20)
  private view = new DataView(this.out.buffer)
  private o = 0
  private ensure(n: number) {
    if (this.o + n <= this.out.length) return
    const next = new Uint8Array(Math.max(this.out.length * 2, this.o + n))
    next.set(this.out.subarray(0, this.o))
    this.out = next
    this.view = new DataView(next.buffer)
  }
  raw(b: Uint8Array) { this.ensure(b.length); this.out.set(b, this.o); this.o += b.length }
  u8(v: number) { this.ensure(1); this.view.setUint8(this.o, v); this.o += 1 }
  u16(v: number) { this.ensure(2); this.view.setUint16(this.o, v, true); this.o += 2 }
  u32(v: number) { this.ensure(4); this.view.setUint32(this.o, v, true); this.o += 4 }
  /** 符号なし varint（LEB128）。2^53 未満の整数まで正確 */
  varint(v: number) {
    let x = v
    for (;;) {
      const b = x % 128
      x = Math.floor(x / 128)
      if (x === 0) { this.u8(b); return }
      this.u8(b | 0x80)
    }
  }
  /** 符号付き varint（zigzag） */
  svarint(v: number) { this.varint(v >= 0 ? v * 2 : -v * 2 - 1) }
  /** メートル → cm 量子化した差分 */
  cmDelta(v: number, prevCm: number): number {
    const cm = Math.round(v * 100)
    this.svarint(cm - prevCm)
    return cm
  }
  finish(): Uint8Array { return this.out.slice(0, this.o) }
}

/**
 * 復号側リーダー。Uint8Array view を直接読み、コピーを作らない
 * （呼び出し側の `.buffer.slice(byteOffset, ...)` が不要になる）。
 * 破損キャッシュ・途中切断を掴んでも巨大確保や無限ループにならないよう、
 * 全読み取りで境界を確かめ、varint の長さと値の範囲も制限する。
 */
export class NetworkReader {
  private view: DataView
  /** 生のバイト列と読み取り位置（simnet/ の復号が主経路をまとめて回すために触る） */
  readonly bytes: Uint8Array
  o = 0
  constructor(input: ArrayBuffer | Uint8Array) {
    this.bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength)
  }
  get remaining(): number { return this.bytes.length - this.o }
  private need(n: number) {
    if (n < 0 || this.o + n > this.bytes.length) {
      throw new Error(`network.bin が途中で切れています（offset=${this.o}, need=${n}, size=${this.bytes.length}）`)
    }
  }
  raw(n: number) { this.need(n); const b = this.bytes.subarray(this.o, this.o + n); this.o += n; return b }
  u8() { this.need(1); return this.bytes[this.o++] }
  u16() { this.need(2); const v = this.view.getUint16(this.o, true); this.o += 2; return v }
  u32() { this.need(4); const v = this.view.getUint32(this.o, true); this.o += 4; return v }
  u64() { this.need(8); const v = Number(this.view.getBigUint64(this.o, true)); this.o += 8; return v }
  f32() { this.need(4); const v = this.view.getFloat32(this.o, true); this.o += 4; return v }
  varint(): number {
    // DataView 経由の 1 バイト読みをやめ、Uint8Array を直接回す（復号の主経路）
    const bytes = this.bytes
    let result = 0
    let mul = 1
    for (let i = 0; i < 8; i++) {
      if (this.o >= bytes.length) {
        throw new Error(`network.bin が途中で切れています（varint, offset=${this.o}）`)
      }
      const b = bytes[this.o++]
      result += (b & 0x7f) * mul
      if (!(b & 0x80)) {
        if (result > Number.MAX_SAFE_INTEGER) throw new Error('network.bin の varint が大きすぎます')
        return result
      }
      mul *= 128
    }
    throw new Error('network.bin の varint が長すぎます（破損の可能性）')
  }
  svarint(): number {
    const v = this.varint()
    return v % 2 === 0 ? v / 2 : -(v + 1) / 2
  }
}

/**
 * 復号した折れ線の置き場。エッジごとに Float32Array を new すると
 * 管理領域が中身より大きくなるため、大きなかたまりを切り出して渡す
 * （network.ts の Edge 側プールと同じ考え方）。
 */
const POOL_CHUNK = 1 << 20
class FloatPool {
  private buf = new Float32Array(0)
  private used = 0
  alloc(n: number): Float32Array {
    if (this.used + n > this.buf.length) {
      this.buf = new Float32Array(Math.max(POOL_CHUNK, n))
      this.used = 0
    }
    const a = this.buf.subarray(this.used, this.used + n)
    this.used += n
    return a
  }
}

export interface NetworkFileHeader {
  origin: NetworkData['origin']
  terrain?: NetworkData['terrain']
  area?: string
  strings: string[]
  edges: number
  points: number
  turns: number
  hasTurns: boolean
}

export interface EncodeNetworkOptions {
  /**
   * from / to を連番に置き換えずそのまま書く（タイル分割用）。
   * タイルをまたいで同じノードだと分かるよう、分割前の連番を保つ。
   * 復号側は同じ形式として読める（値の意味だけが違う）
   */
  preserveNodeIds?: boolean
}

export function encodeNetwork(data: NetworkData, opts?: EncodeNetworkOptions): Uint8Array {
  const strings = ['']
  const stringId = new Map<string, number>([['', 0]])
  const sid = (s: string | undefined) => {
    if (!s) return 0
    let id = stringId.get(s)
    if (id === undefined) { id = strings.length; strings.push(s); stringId.set(s, id) }
    return id
  }
  // 文字列辞書を先に確定させる
  for (const e of data.edges) { sid(e.name); sid(e.ref); sid(e.dest) }
  for (const p of data.points) { sid(p.name); sid(p.en) }
  for (const t of data.turns ?? []) sid(t.ban)
  // ノードIDは同一性だけが意味を持つので、出現順の連番に置き換える
  const nodeId = new Map<number, number>()
  const nid = (v: number) => {
    if (opts?.preserveNodeIds) return v
    let id = nodeId.get(v)
    if (id === undefined) { id = nodeId.size; nodeId.set(v, id) }
    return id
  }
  for (const e of data.edges) { nid(e.from); nid(e.to) }

  const header = new TextEncoder().encode(JSON.stringify({
    origin: data.origin,
    terrain: data.terrain,
    area: data.area,
    strings,
    edges: data.edges.length,
    points: data.points.length,
    turns: data.turns?.length ?? 0,
    hasTurns: data.turns !== undefined,
  } satisfies NetworkFileHeader))
  const w = new Writer()
  w.raw(new TextEncoder().encode(MAGIC))
  w.u16(VERSION)
  w.u32(header.length)
  w.raw(header)
  let prevId = 0
  let prevFrom = 0
  let prevTo = 0
  for (const e of data.edges) {
    w.svarint(e.id - prevId); prevId = e.id
    const from = nid(e.from), to = nid(e.to)
    w.svarint(from - prevFrom); prevFrom = from
    w.svarint(to - prevTo); prevTo = to
    // 種類（3bit）＋ link / oneway / bridge / tunnel（各1bit）
    w.u8(NETWORK_KINDS.indexOf(e.kind) |
      ((e.link ? 1 : 0) | (e.oneway ? 2 : 0) | (e.bridge ? 4 : 0) | (e.tunnel ? 8 : 0)) << 3)
    w.varint(e.lanes)
    w.varint(Math.round(e.width * 100))
    w.varint(e.limit)
    // 規制の種類（各2bit）＋転回禁止（1bit）
    w.u8((e.ls ?? 0) | ((e.np ?? 0) << 2) | ((e.bus ?? 0) << 4) | ((e.nu ?? 0) << 6))
    const nameId = sid(e.name), refId = sid(e.ref), destId = sid(e.dest)
    // 有るものだけ書くためのビットマスク
    w.u8((nameId ? 1 : 0) | (refId ? 2 : 0) | (destId ? 4 : 0) |
      (e.npt ? 8 : 0) | (e.bust ? 16 : 0) | (e.rev !== undefined ? 32 : 0))
    if (e.npt) { w.varint(e.npt[0]); w.varint(e.npt[1]) }
    if (e.bust) { w.varint(e.bust[0]); w.varint(e.bust[1]) }
    if (nameId) w.varint(nameId)
    if (refId) w.varint(refId)
    if (destId) w.varint(destId)
    if (e.rev !== undefined) w.varint(e.rev)
    w.varint(e.next.length)
    for (const n of e.next) w.svarint(n - e.id)
    const pointCount = Math.floor(e.pts.length / 3)
    w.varint(pointCount)
    let px = 0, py = 0, pz = 0
    for (let i = 0; i < pointCount; i++) {
      px = w.cmDelta(e.pts[i * 3], px)
      py = w.cmDelta(e.pts[i * 3 + 1], py)
      pz = w.cmDelta(e.pts[i * 3 + 2], pz)
    }
  }
  for (const p of data.points) {
    const nameId = sid(p.name), enId = sid(p.en)
    w.u8(POINT_KINDS.indexOf(p.kind) | (nameId ? 8 : 0) | (enId ? 16 : 0))
    w.svarint(Math.round(p.x * 100))
    w.svarint(Math.round(p.z * 100))
    if (nameId) w.varint(nameId)
    if (enId) w.varint(enId)
  }
  for (const t of data.turns ?? []) {
    const banId = sid(t.ban)
    const xCm = Math.round(t.x * 100), zCm = Math.round(t.z * 100)
    w.svarint(xCm)
    w.svarint(zCm)
    w.svarint(Math.round(t.ax * 100) - xCm)
    w.svarint(Math.round(t.az * 100) - zCm)
    w.u8((banId ? 1 : 0) | (t.t ? 2 : 0))
    w.varint(t.allow?.length ?? 0)
    for (const [x, z] of t.allow ?? []) {
      w.svarint(Math.round(x * 100) - xCm)
      w.svarint(Math.round(z * 100) - zCm)
    }
    if (banId) w.varint(banId)
    if (t.t) { w.varint(t.t[0]); w.varint(t.t[1]) }
  }
  return w.finish()
}

export interface NetworkHeaderInfo {
  version: 1 | 2
  edges: number
  points: number
  turns: number
  hasTurns: boolean
  area?: string
  origin: NetworkData['origin']
  /** ヘッダー JSON のバイト数（本体開始位置の目安） */
  headerBytes: number
  /** 文字列辞書の件数（本文は展開しない） */
  stringCount: number
}

/** ヘッダーを読む（r は本体の先頭へ進む）。サーバーの直接構築（simnet/）とも共用する */
export function parseNetworkHeader(r: NetworkReader): { version: 1 | 2; header: NetworkFileHeader; headerBytes: number } {
  const magic = new TextDecoder().decode(r.raw(4))
  if (magic !== MAGIC) throw new Error(`network.bin ではありません（magic=${magic}）`)
  const version = r.u16()
  if (version !== 1 && version !== VERSION) {
    throw new Error(`network.bin の版 ${version} は未対応です`)
  }
  const headerBytes = r.u32()
  // ヘッダーが残り全体より大きい・異常に大きいものは破損として弾く
  if (headerBytes > r.remaining) {
    throw new Error(`network.bin のヘッダーが壊れています（${headerBytes} > 残り ${r.remaining}）`)
  }
  const header = JSON.parse(new TextDecoder().decode(r.raw(headerBytes))) as NetworkFileHeader
  for (const field of ['edges', 'points', 'turns'] as const) {
    const v = header[field]
    if (!Number.isSafeInteger(v) || v < 0) {
      throw new Error(`network.bin のヘッダーが壊れています（${field}=${String(v)}）`)
    }
  }
  if (!Array.isArray(header.strings) || header.strings.some((x) => typeof x !== 'string')) {
    throw new Error('network.bin の文字列辞書が壊れています')
  }
  // 件数に対して本体が明らかに足りないものは、巨大配列確保の前に弾く
  // （1件あたりの最小バイト数: 版2 edge=11 / point=3 / turn=6、版1 edge=59 / point=17 / turn=23）
  const minBytes = version === 1
    ? header.edges * 59 + header.points * 17 + header.turns * 23
    : header.edges * 11 + header.points * 3 + header.turns * 6
  if (minBytes > r.remaining) {
    throw new Error(
      `network.bin の件数とサイズが合いません（edges=${header.edges} points=${header.points} turns=${header.turns}, 残り ${r.remaining}）`,
    )
  }
  return { version, header, headerBytes }
}

/**
 * ヘッダーだけを読む（エッジ本文は展開しない）。
 * キャッシュ保存前の整合性確認・件数表示・世代判定に使う。
 * 壊れていれば例外を投げる。
 */
export function peekNetworkHeader(buf: ArrayBuffer | Uint8Array): NetworkHeaderInfo {
  const { version, header, headerBytes } = parseNetworkHeader(new NetworkReader(buf))
  return {
    version,
    edges: header.edges,
    points: header.points,
    turns: header.turns,
    hasTurns: header.hasTurns,
    ...(header.area ? { area: header.area } : {}),
    origin: header.origin,
    headerBytes,
    stringCount: header.strings.length,
  }
}

/**
 * network.bin を復号する。ArrayBuffer でも Uint8Array view でも受け付け、
 * view の場合はコピーを作らずその範囲だけを読む（部分読み込み・
 * OPFS / IndexedDB から取り出したバイト列をそのまま渡せる）。
 */
export function decodeNetwork(buf: ArrayBuffer | Uint8Array): NetworkData {
  const r = new NetworkReader(buf)
  const { version, header } = parseNetworkHeader(r)
  const str = stringLookup(header)
  const pool = new FloatPool()
  const edges: EdgeData[] = new Array(header.edges)
  if (version === 1) {
    for (let i = 0; i < header.edges; i++) {
      const id = r.u32(), from = r.u64(), to = r.u64()
      const ptsLen = r.u32()
      if (ptsLen > r.remaining / 4) throw new Error('network.bin の折れ線長が壊れています')
      const lanes = r.u8(), width = r.f32(), limit = r.u16(), kind = NETWORK_KINDS[r.u8()]
      if (!kind) throw new Error('network.bin の道路種別が範囲外です')
      const flags = r.u8()
      const ls = r.u8(), np = r.u8(), bus = r.u8(), nu = r.u8()
      const npt0 = r.u16(), npt1 = r.u16(), bust0 = r.u16(), bust1 = r.u16()
      const name = str(r.u32()), ref = str(r.u32()), dest = str(r.u32())
      const nextLen = r.u16()
      const next: number[] = new Array(nextLen)
      for (let j = 0; j < nextLen; j++) next[j] = r.u32()
      const pts = pool.alloc(ptsLen)
      for (let j = 0; j < ptsLen; j++) pts[j] = r.f32()
      edges[i] = {
        id, from, to, pts, lanes, width, limit, kind,
        link: !!(flags & 1), oneway: !!(flags & 2), bridge: !!(flags & 4), tunnel: !!(flags & 8),
        ...(name ? { name } : {}), ...(ref ? { ref } : {}), ...(dest ? { dest } : {}),
        ...(ls ? { ls: ls as 1 | 2 } : {}),
        ...(np ? { np: np as 1 | 2 } : {}),
        ...(npt0 !== 0xffff ? { npt: [npt0, npt1] as [number, number] } : {}),
        ...(bus ? { bus: bus as 1 | 2 } : {}),
        ...(bust0 !== 0xffff ? { bust: [bust0, bust1] as [number, number] } : {}),
        ...(nu ? { nu: 1 as const } : {}),
        next,
      }
    }
  } else {
    let prevId = 0
    let prevFrom = 0
    let prevTo = 0
    for (let i = 0; i < header.edges; i++) {
      const id = prevId + r.svarint(); prevId = id
      const from = prevFrom + r.svarint(); prevFrom = from
      const to = prevTo + r.svarint(); prevTo = to
      const kindFlags = r.u8()
      const kind = NETWORK_KINDS[kindFlags & 7]
      if (!kind) throw new Error('network.bin の道路種別が範囲外です')
      const flags = kindFlags >> 3
      const lanes = r.varint()
      const width = r.varint() / 100
      const limit = r.varint()
      const reg = r.u8()
      const ls = reg & 3, np = (reg >> 2) & 3, bus = (reg >> 4) & 3, nu = (reg >> 6) & 1
      const mask = r.u8()
      const npt = mask & 8 ? [r.varint(), r.varint()] as [number, number] : undefined
      const bust = mask & 16 ? [r.varint(), r.varint()] as [number, number] : undefined
      const name = mask & 1 ? str(r.varint()) : undefined
      const ref = mask & 2 ? str(r.varint()) : undefined
      const dest = mask & 4 ? str(r.varint()) : undefined
      const rev = mask & 32 ? r.varint() : undefined
      const nextLen = r.varint()
      if (nextLen > r.remaining) throw new Error('network.bin の接続先件数が壊れています')
      const next: number[] = new Array(nextLen)
      for (let j = 0; j < nextLen; j++) next[j] = id + r.svarint()
      const pointCount = r.varint()
      // 1点あたり最低3バイト（xyz 各 varint）。確保前に破損を弾く
      if (pointCount > r.remaining / 3) throw new Error('network.bin の折れ線点数が壊れています')
      const pts = pool.alloc(pointCount * 3)
      let px = 0, py = 0, pz = 0
      for (let j = 0; j < pointCount; j++) {
        px += r.svarint(); py += r.svarint(); pz += r.svarint()
        pts[j * 3] = px / 100
        pts[j * 3 + 1] = py / 100
        pts[j * 3 + 2] = pz / 100
      }
      edges[i] = {
        id, from, to, pts, lanes, width, limit, kind,
        link: !!(flags & 1), oneway: !!(flags & 2), bridge: !!(flags & 4), tunnel: !!(flags & 8),
        ...(name ? { name } : {}), ...(ref ? { ref } : {}), ...(dest ? { dest } : {}),
        ...(ls ? { ls: ls as 1 | 2 } : {}),
        ...(np ? { np: np as 1 | 2 } : {}),
        ...(npt ? { npt } : {}),
        ...(bus ? { bus: bus as 1 | 2 } : {}),
        ...(bust ? { bust } : {}),
        ...(nu ? { nu: 1 as const } : {}),
        ...(rev !== undefined ? { rev } : {}),
        next,
      }
    }
  }
  const { points, turns } = decodeNetworkTail(r, version, header)
  return {
    version: 1,
    origin: header.origin,
    ...(header.area ? { area: header.area } : {}),
    edges, points,
    ...(header.hasTurns ? { turns } : {}),
    ...(header.terrain ? { terrain: header.terrain } : {}),
  }
}

function stringLookup(header: NetworkFileHeader): (id: number) => string | undefined {
  return (id) => {
    if (!Number.isSafeInteger(id) || id < 0 || id >= header.strings.length) {
      throw new Error(`network.bin の文字列IDが範囲外です（${id}）`)
    }
    return header.strings[id] || undefined
  }
}

/** エッジの後ろに続く地点と方向規制を読む（r はエッジ本文の直後）。simnet/ とも共用する */
export function decodeNetworkTail(
  r: NetworkReader,
  version: 1 | 2,
  header: NetworkFileHeader,
): { points: PointData[]; turns: TurnData[] } {
  const str = stringLookup(header)
  const points: PointData[] = new Array(header.points)
  for (let i = 0; i < header.points; i++) {
    if (version === 1) {
      const kind = POINT_KINDS[r.u8()], x = r.f32(), z = r.f32()
      if (!kind) throw new Error('network.bin の地点種別が範囲外です')
      const name = str(r.u32()), en = str(r.u32())
      points[i] = { kind, x, z, ...(name ? { name } : {}), ...(en ? { en } : {}) }
    } else {
      const kindMask = r.u8()
      const kind = POINT_KINDS[kindMask & 7]
      if (!kind) throw new Error('network.bin の地点種別が範囲外です')
      const x = r.svarint() / 100
      const z = r.svarint() / 100
      const name = kindMask & 8 ? str(r.varint()) : undefined
      const en = kindMask & 16 ? str(r.varint()) : undefined
      points[i] = { kind, x, z, ...(name ? { name } : {}), ...(en ? { en } : {}) }
    }
  }
  const turns: TurnData[] = new Array(header.turns)
  for (let i = 0; i < header.turns; i++) {
    if (version === 1) {
      const x = r.f32(), z = r.f32(), ax = r.f32(), az = r.f32()
      const allowLen = r.u8()
      const allow: [number, number][] = new Array(allowLen)
      for (let j = 0; j < allowLen; j++) allow[j] = [r.f32(), r.f32()]
      const ban = str(r.u32())
      const t0 = r.u16(), t1 = r.u16()
      turns[i] = {
        x, z, ax, az,
        ...(allowLen ? { allow } : {}),
        ...(ban ? { ban } : {}),
        ...(t0 !== 0xffff ? { t: [t0, t1] as [number, number] } : {}),
      }
    } else {
      const xCm = r.svarint(), zCm = r.svarint()
      const ax = (xCm + r.svarint()) / 100
      const az = (zCm + r.svarint()) / 100
      const mask = r.u8()
      const allowLen = r.varint()
      if (allowLen > r.remaining / 2) throw new Error('network.bin の転回許可件数が壊れています')
      const allow: [number, number][] = new Array(allowLen)
      for (let j = 0; j < allowLen; j++) {
        allow[j] = [(xCm + r.svarint()) / 100, (zCm + r.svarint()) / 100]
      }
      const ban = mask & 1 ? str(r.varint()) : undefined
      const t = mask & 2 ? [r.varint(), r.varint()] as [number, number] : undefined
      turns[i] = {
        x: xCm / 100, z: zCm / 100, ax, az,
        ...(allowLen ? { allow } : {}),
        ...(ban ? { ban } : {}),
        ...(t ? { t } : {}),
      }
    }
  }
  return { points, turns }
}
