/**
 * network.bin の読み書き。
 *
 * network.json は現在の範囲で約37MB、23区全域では90〜115MBと
 * GitHubの100MB制限に当たる見込みのため、数値配列と文字列辞書を
 * 詰めたバイナリ形式にした。読み込み側は network.bin を優先し、
 * なければ従来の network.json にフォールバックする（移行期間用）。
 * 座標は float32（RoadNetwork でも Float32Array に入る精度）。
 */
import type { EdgeData, NetworkData, PointData, RoadKind, TurnData } from './network.ts'

const MAGIC = 'SHNT'
const VERSION = 1
const KINDS: RoadKind[] = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service']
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
  u64(v: number) { this.ensure(8); this.view.setBigUint64(this.o, BigInt(v), true); this.o += 8 }
  f32(v: number) { this.ensure(4); this.view.setFloat32(this.o, v, true); this.o += 4 }
  f64(v: number) { this.ensure(8); this.view.setFloat64(this.o, v, true); this.o += 8 }
  finish(): Uint8Array { return this.out.slice(0, this.o) }
}

class Reader {
  private view: DataView
  private o = 0
  private buf: ArrayBuffer
  constructor(buf: ArrayBuffer) { this.buf = buf; this.view = new DataView(buf) }
  raw(n: number) { const b = new Uint8Array(this.buf, this.o, n); this.o += n; return b }
  u8() { const v = this.view.getUint8(this.o); this.o += 1; return v }
  u16() { const v = this.view.getUint16(this.o, true); this.o += 2; return v }
  u32() { const v = this.view.getUint32(this.o, true); this.o += 4; return v }
  u64() { const v = Number(this.view.getBigUint64(this.o, true)); this.o += 8; return v }
  f32() { const v = this.view.getFloat32(this.o, true); this.o += 4; return v }
  f64() { const v = this.view.getFloat64(this.o, true); this.o += 8; return v }
}

export function encodeNetwork(data: NetworkData): Uint8Array {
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

  const header = new TextEncoder().encode(JSON.stringify({
    origin: data.origin,
    terrain: data.terrain,
    area: data.area,
    strings,
    edges: data.edges.length,
    points: data.points.length,
    turns: data.turns?.length ?? 0,
    hasTurns: data.turns !== undefined,
  }))
  const w = new Writer()
  w.raw(new TextEncoder().encode(MAGIC))
  w.u16(VERSION)
  w.u32(header.length)
  w.raw(header)
  for (const e of data.edges) {
    w.u32(e.id); w.u64(e.from); w.u64(e.to)
    w.u32(e.pts.length)
    w.u8(e.lanes); w.f32(e.width); w.u16(e.limit); w.u8(KINDS.indexOf(e.kind))
    w.u8((e.link ? 1 : 0) | (e.oneway ? 2 : 0) | (e.bridge ? 4 : 0) | (e.tunnel ? 8 : 0))
    w.u8(e.ls ?? 0); w.u8(e.np ?? 0); w.u8(e.bus ?? 0); w.u8(e.nu ?? 0)
    w.u16(e.npt?.[0] ?? 0xffff); w.u16(e.npt?.[1] ?? 0xffff)
    w.u16(e.bust?.[0] ?? 0xffff); w.u16(e.bust?.[1] ?? 0xffff)
    w.u32(sid(e.name)); w.u32(sid(e.ref)); w.u32(sid(e.dest))
    w.u16(e.next.length)
    for (const n of e.next) w.u32(n)
    for (const v of e.pts) w.f32(v)
  }
  for (const p of data.points) {
    w.u8(POINT_KINDS.indexOf(p.kind)); w.f32(p.x); w.f32(p.z)
    w.u32(sid(p.name)); w.u32(sid(p.en))
  }
  for (const t of data.turns ?? []) {
    w.f32(t.x); w.f32(t.z); w.f32(t.ax); w.f32(t.az)
    w.u8(t.allow?.length ?? 0)
    for (const [x, z] of t.allow ?? []) { w.f32(x); w.f32(z) }
    w.u32(sid(t.ban))
    w.u16(t.t?.[0] ?? 0xffff); w.u16(t.t?.[1] ?? 0xffff)
  }
  return w.finish()
}

export function decodeNetwork(buf: ArrayBuffer): NetworkData {
  const r = new Reader(buf)
  const magic = new TextDecoder().decode(r.raw(4))
  if (magic !== MAGIC) throw new Error(`network.bin ではありません（magic=${magic}）`)
  const version = r.u16()
  if (version !== VERSION) throw new Error(`network.bin の版 ${version} は未対応です`)
  const header = JSON.parse(new TextDecoder().decode(r.raw(r.u32()))) as {
    origin: NetworkData['origin']; terrain?: NetworkData['terrain']; area?: string
    strings: string[]; edges: number; points: number; turns: number; hasTurns: boolean
  }
  const str = (id: number) => header.strings[id] || undefined
  const edges: EdgeData[] = []
  for (let i = 0; i < header.edges; i++) {
    const id = r.u32(), from = r.u64(), to = r.u64()
    const ptsLen = r.u32()
    const lanes = r.u8(), width = r.f32(), limit = r.u16(), kind = KINDS[r.u8()]
    const flags = r.u8()
    const ls = r.u8(), np = r.u8(), bus = r.u8(), nu = r.u8()
    const npt0 = r.u16(), npt1 = r.u16(), bust0 = r.u16(), bust1 = r.u16()
    const name = str(r.u32()), ref = str(r.u32()), dest = str(r.u32())
    const nextLen = r.u16()
    const next: number[] = []
    for (let j = 0; j < nextLen; j++) next.push(r.u32())
    const pts: number[] = new Array(ptsLen)
    for (let j = 0; j < ptsLen; j++) pts[j] = r.f32()
    edges.push({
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
    })
  }
  const points: PointData[] = []
  for (let i = 0; i < header.points; i++) {
    const kind = POINT_KINDS[r.u8()], x = r.f32(), z = r.f32()
    const name = str(r.u32()), en = str(r.u32())
    points.push({ kind, x, z, ...(name ? { name } : {}), ...(en ? { en } : {}) })
  }
  const turns: TurnData[] = []
  for (let i = 0; i < header.turns; i++) {
    const x = r.f32(), z = r.f32(), ax = r.f32(), az = r.f32()
    const allowLen = r.u8()
    const allow: [number, number][] = []
    for (let j = 0; j < allowLen; j++) allow.push([r.f32(), r.f32()])
    const ban = str(r.u32())
    const t0 = r.u16(), t1 = r.u16()
    turns.push({
      x, z, ax, az,
      ...(allowLen ? { allow } : {}),
      ...(ban ? { ban } : {}),
      ...(t0 !== 0xffff ? { t: [t0, t1] as [number, number] } : {}),
    })
  }
  return {
    version: 1,
    origin: header.origin,
    ...(header.area ? { area: header.area } : {}),
    edges, points,
    ...(header.hasTurns ? { turns } : {}),
    ...(header.terrain ? { terrain: header.terrain } : {}),
  }
}
