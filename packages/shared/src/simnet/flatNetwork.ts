/**
 * network.bin（版2）を、エッジごとのオブジェクトを作らずに型付き配列へ復号する。
 *
 * decodeNetwork() は EdgeData を1本ずつ作るため、一都三県（道路180万本）では復号だけで
 * 数百MBのヒープを使い、続く RoadNetwork 構築では Edge 342万個と subarray 1,400万個が
 * 生き残って、起動時間の約半分が GC になっていた。ここでは2回に分けて読む。
 *   1回目: 属性とつながりを読み、折れ線は点数と位置だけ覚えて読み飛ばす
 *   2回目: 点の総数が分かってから、確保済みの配列へ座標を直接書く
 *
 * 扱えない形（版1・番号が連番でない・タイル分割データ等）は UnsupportedNetworkError を投げる。
 * 呼び出し側は従来経路（decodeNetwork → RoadNetwork）へ戻すこと。
 */
import type { PointData, TurnData } from '../network.ts'
import { NetworkReader, decodeNetworkTail, parseNetworkHeader } from '../networkCodec.ts'

/** 直接構築では扱えない入力（従来経路なら読める可能性がある） */
export class UnsupportedNetworkError extends Error {}

export const FLAT_LINK = 1
export const FLAT_ONEWAY = 2
export const FLAT_BRIDGE = 4
export const FLAT_TUNNEL = 8

export interface FlatNetwork {
  edgeCount: number
  /** 始点・終点のノード番号（0〜nodeCount-1） */
  from: Int32Array
  to: Int32Array
  nodeCount: number
  /** NETWORK_KINDS の番号 */
  kind: Uint8Array
  /** FLAT_* */
  flags: Uint8Array
  lanes: Uint16Array
  /** 幅（cm。Edge.width = これ / 100） */
  widthCm: Int32Array
  limit: Uint16Array
  nameId: Int32Array
  refId: Int32Array
  strings: string[]
  /** データに入っている next（首都高のつながり） */
  nextStart: Uint32Array
  nextIds: Int32Array
  /** 折れ線（エッジ i の点は ptStart[i]〜ptStart[i+1]-1） */
  ptStart: Uint32Array
  xs: Float32Array
  ys: Float32Array
  zs: Float32Array
  points: PointData[]
  turns: TurnData[]
}

export function decodeFlatNetwork(input: Uint8Array): FlatNetwork {
  const r = new NetworkReader(input)
  const { version, header } = parseNetworkHeader(r)
  if (version !== 2) throw new UnsupportedNetworkError(`network.bin の版${version}は直接構築に対応していません`)
  const n = header.edges
  const bytes = r.bytes
  const size = bytes.length
  const from = new Int32Array(n), to = new Int32Array(n)
  const kind = new Uint8Array(n), flags = new Uint8Array(n)
  const lanes = new Uint16Array(n), widthCm = new Int32Array(n), limit = new Uint16Array(n)
  const nameId = new Int32Array(n), refId = new Int32Array(n)
  const nextStart = new Uint32Array(n + 1), ptStart = new Uint32Array(n + 1)
  const nextIds: number[] = []
  /** 折れ線のバイト位置（2回目に読む） */
  const ptOffset = new Uint32Array(n)
  let o = r.o
  // 末尾を越えた読み取りは 0 として返り、エッジごとの位置確認で弾く（1バイトごとには確かめない）
  const varint = (): number => {
    let b = bytes[o++]
    if (b < 0x80) return b
    let result = b & 0x7f
    let mul = 128
    for (let i = 1; i < 8; i++) {
      b = bytes[o++]
      result += (b & 0x7f) * mul
      if (!(b & 0x80)) return result
      mul *= 128
    }
    throw new Error('network.bin の varint が長すぎます（破損の可能性）')
  }
  const svarint = (): number => {
    const v = varint()
    return v % 2 === 0 ? v / 2 : -(v + 1) / 2
  }
  let prevId = 0, prevFrom = 0, prevTo = 0
  let maxNode = -1
  let totalPoints = 0
  for (let i = 0; i < n; i++) {
    prevId += svarint()
    if (prevId !== i) throw new UnsupportedNetworkError('エッジ番号が連番ではありません（タイル分割データ等）')
    prevFrom += svarint()
    prevTo += svarint()
    if (prevFrom < 0 || prevTo < 0 || prevFrom > 0x7fffffff || prevTo > 0x7fffffff) {
      throw new UnsupportedNetworkError('ノード番号が32bitに収まりません')
    }
    from[i] = prevFrom
    to[i] = prevTo
    if (prevFrom > maxNode) maxNode = prevFrom
    if (prevTo > maxNode) maxNode = prevTo
    const kindFlags = bytes[o++]
    if ((kindFlags & 7) === 7) throw new Error('network.bin の道路種別が範囲外です')
    kind[i] = kindFlags & 7
    flags[i] = (kindFlags >> 3) & 15
    const la = varint(), wi = varint(), li = varint()
    if (la > 0xffff || li > 0xffff || wi > 0x7fffffff) throw new UnsupportedNetworkError('車線数・幅・制限速度が範囲外です')
    lanes[i] = Math.max(1, la)
    widthCm[i] = wi
    limit[i] = li
    o++ // 駐車・バス・制限速度の出どころ（シミュレーションでは使わない）
    const mask = bytes[o++]
    if (mask & 8) { varint(); varint() }
    if (mask & 16) { varint(); varint() }
    if (mask & 1) nameId[i] = varint()
    if (mask & 2) refId[i] = varint()
    if (mask & 4) varint()
    if (nameId[i] >= header.strings.length || refId[i] >= header.strings.length) throw new Error('network.bin の文字列IDが範囲外です')
    if (mask & 32) throw new UnsupportedNetworkError('逆向きの番号が焼き込まれたデータ（タイル分割）です')
    const nextLen = varint()
    if (nextLen > size - o) throw new Error('network.bin の接続先件数が壊れています')
    for (let j = 0; j < nextLen; j++) nextIds.push(i + svarint())
    nextStart[i + 1] = nextIds.length
    const count = varint()
    if (count * 3 > size - o) throw new Error('network.bin の折れ線点数が壊れています')
    if (count < 2) throw new UnsupportedNetworkError('点が1つ以下の道路があります')
    ptOffset[i] = o
    for (let left = count * 3; left > 0; o++) if (!(bytes[o] & 0x80)) left--
    if (o > size) throw new Error('network.bin が途中で切れています')
    totalPoints += count
    ptStart[i + 1] = totalPoints
  }
  // ノード番号は network.bin の書き出し時に連番へ置き換わる。大きく飛んでいるデータは対象外
  if (maxNode + 1 > n * 4 + 16) throw new UnsupportedNetworkError('ノード番号が連番ではありません')
  r.o = o
  const { points, turns } = decodeNetworkTail(r, version, header)
  const xs = new Float32Array(totalPoints), ys = new Float32Array(totalPoints), zs = new Float32Array(totalPoints)
  for (let i = 0; i < n; i++) {
    o = ptOffset[i]
    let px = 0, py = 0, pz = 0
    for (let p = ptStart[i]; p < ptStart[i + 1]; p++) {
      px += svarint(); py += svarint(); pz += svarint()
      xs[p] = px / 100
      ys[p] = py / 100
      zs[p] = pz / 100
    }
  }
  return {
    edgeCount: n, from, to, nodeCount: maxNode + 1, kind, flags, lanes, widthCm, limit, nameId, refId,
    strings: header.strings, nextStart, nextIds: Int32Array.from(nextIds), ptStart, xs, ys, zs, points, turns,
  }
}
