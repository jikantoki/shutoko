/**
 * 小物 POI の立体形状の部品仕様（P7。ベンチ・駐輪場・シェアサイクル）。
 *
 * PoiProps.ts がこの仕様から種類ごとに 1 つの統合ジオメトリを作り、
 * InstancedMesh で近傍タイル分だけ出す（低画質では小物 POI 自体を読まない
 * ため中画質以上・近傍のみ）。ここは THREE に依存しない純粋な仕様だけを持ち、
 * 部品数・寸法・上限を tools/test-props-p6p8.ts で検証できるようにする。
 *
 * 座標系は PoiProps のインスタンス行列と同じで、原点は POI の足元、
 * +x が幅方向、+z が手前（道路側を向く向きが yaw で決まる）、y は上。
 * 色は部品ごとの頂点色（マテリアルは vertexColors）。
 */

export interface PropPart {
  kind: 'box' | 'cyl'
  /** 中心位置（m） */
  x: number
  y: number
  z: number
  /** 箱の寸法（幅・高さ・奥行き）。円柱では sx = 直径、sy = 長さ、sz は未使用 */
  sx: number
  sy: number
  sz: number
  /** 回転（rad）。箱は背もたれ・フレームの傾き、円柱は軸の向きに使う */
  rx?: number
  ry?: number
  rz?: number
  color: number
}

/** 駐輪場 1 か所に並べる自転車の上限（実物の台数はデータに無いため代表値） */
export const PARKED_BIKES_CAP = 6
/** シェアサイクル 1 か所に並べる自転車の上限 */
export const SHARE_BIKES_CAP = 5
/** ベンチの座面・背もたれの板の枚数 */
export const BENCH_SEAT_PLANKS = 3
export const BENCH_BACK_PLANKS = 2

const WOOD = 0x9a6a38
const WOOD_DARK = 0x7c5228
const STEEL = 0x3c434c
const TIRE = 0x22262c
const FRAME = 0x54606e
const FRAME_RED = 0xc0272d
const SADDLE = 0x2c2f36

/** ベンチ: 座面 3 枚・背もたれ 2 枚の板と、両端の脚（座面高 0.45m・幅 1.8m） */
export function benchParts(): PropPart[] {
  const parts: PropPart[] = []
  // 座面の板（奥行き方向に 3 枚、すき間 0.03m）
  for (let i = 0; i < BENCH_SEAT_PLANKS; i++) {
    parts.push({
      kind: 'box', x: 0, y: 0.45, z: -0.17 + i * 0.17,
      sx: 1.8, sy: 0.05, sz: 0.14, color: i === 1 ? WOOD_DARK : WOOD,
    })
  }
  // 背もたれの板（後ろへ少し倒す）
  for (let i = 0; i < BENCH_BACK_PLANKS; i++) {
    parts.push({
      kind: 'box', x: 0, y: 0.68 + i * 0.2, z: -0.27 - i * 0.035,
      sx: 1.8, sy: 0.15, sz: 0.04, rx: -0.18, color: i === 0 ? WOOD : WOOD_DARK,
    })
  }
  // 脚と背もたれの支え（両端）
  for (const sx of [-0.78, 0.78]) {
    parts.push({ kind: 'box', x: sx, y: 0.22, z: 0.14, sx: 0.07, sy: 0.44, sz: 0.07, color: STEEL })
    parts.push({ kind: 'box', x: sx, y: 0.22, z: -0.2, sx: 0.07, sy: 0.44, sz: 0.07, color: STEEL })
    parts.push({
      kind: 'box', x: sx, y: 0.66, z: -0.27, sx: 0.06, sy: 0.52, sz: 0.06, rx: -0.18, color: STEEL,
    })
  }
  return parts
}

/**
 * 駐輪中の自転車 1 台（前輪が +z 側）。車輪は円盤（円柱）で代用し、
 * フレームは斜めの箱 3 本＋ハンドル・サドルで読める形にする。
 * 原点は車体の中心の足元、長さ約 1.7m・高さ約 1.05m。
 */
export function parkedBikeParts(frameColor = FRAME): PropPart[] {
  const parts: PropPart[] = []
  // 車輪（直径 0.66m の円盤。軸は x 方向）
  for (const z of [-0.52, 0.52]) {
    parts.push({ kind: 'cyl', x: 0, y: 0.33, z, sx: 0.66, sy: 0.045, sz: 0, rz: Math.PI / 2, color: TIRE })
  }
  // フレーム: 下パイプ（後輪軸→前寄り）・上パイプ・シートチューブ
  parts.push({ kind: 'box', x: 0, y: 0.52, z: 0.02, sx: 0.045, sy: 0.045, sz: 1.02, rx: 0.32, color: frameColor })
  parts.push({ kind: 'box', x: 0, y: 0.82, z: 0.08, sx: 0.045, sy: 0.045, sz: 0.82, rx: -0.06, color: frameColor })
  parts.push({ kind: 'box', x: 0, y: 0.62, z: -0.32, sx: 0.045, sy: 0.62, sz: 0.045, rx: 0.35, color: frameColor })
  // 前フォークとハンドル
  parts.push({ kind: 'box', x: 0, y: 0.62, z: 0.47, sx: 0.04, sy: 0.68, sz: 0.04, rx: 0.22, color: STEEL })
  parts.push({ kind: 'box', x: 0, y: 1.0, z: 0.42, sx: 0.44, sy: 0.04, sz: 0.04, color: STEEL })
  // サドルと後ろかご風の荷台
  parts.push({ kind: 'box', x: 0, y: 0.95, z: -0.28, sx: 0.2, sy: 0.06, sz: 0.26, color: SADDLE })
  parts.push({ kind: 'box', x: 0, y: 0.72, z: -0.52, sx: 0.3, sy: 0.04, sz: 0.34, color: STEEL })
  return parts
}

/**
 * 駐輪場・シェアサイクル 1 か所分: ラック（前輪止めの低い柵）と、
 * 横一列に並んだ自転車。台数は上限で切り、向きは 1 台おきに前後を
 * 入れ替える（実物の駐輪場でよくある交互停め。ハンドル同士が当たらない）。
 * 全体の幅は台数×0.55m（上限 6 台で 3.3m）。
 */
export function bicycleParkingParts(bikes = PARKED_BIKES_CAP, shareCycle = false): PropPart[] {
  const n = Math.max(0, Math.min(shareCycle ? SHARE_BIKES_CAP : PARKED_BIKES_CAP, Math.floor(bikes)))
  const parts: PropPart[] = []
  const width = Math.max(1.2, n * 0.55 + 0.24)
  // ラック: 両端の柱と横棒 2 本（自転車の列の後ろ）
  for (const sx of [-width / 2, width / 2]) {
    parts.push({ kind: 'box', x: sx, y: 0.3, z: -0.85, sx: 0.06, sy: 0.6, sz: 0.06, color: STEEL })
  }
  for (const y of [0.28, 0.55]) {
    parts.push({ kind: 'box', x: 0, y, z: -0.85, sx: width, sy: 0.05, sz: 0.05, color: STEEL })
  }
  // 地面の枠（駐輪スペースの白線風の薄い帯）
  parts.push({ kind: 'box', x: 0, y: 0.015, z: 0, sx: width, sy: 0.03, sz: 1.9, color: 0x4a5058 })
  const frame = shareCycle ? FRAME_RED : FRAME
  for (let i = 0; i < n; i++) {
    const bx = (i - (n - 1) / 2) * 0.55
    const flip = i % 2 === 1
    for (const p of parkedBikeParts(frame)) {
      parts.push({
        ...p,
        x: bx + p.x,
        z: flip ? -p.z : p.z,
        rx: flip ? -(p.rx ?? 0) : p.rx,
      })
    }
  }
  return parts
}

/** 種類 k（extract_poi.py と同じ並び）→ 立体形状。対象外は null（従来の箱・円柱） */
export function propPartsForKind(k: number): PropPart[] | null {
  if (k === 1) return benchParts()
  if (k === 4) return bicycleParkingParts(PARKED_BIKES_CAP, false)
  if (k === 5) return bicycleParkingParts(SHARE_BIKES_CAP, true)
  return null
}

/** 部品仕様の外形（幅・高さ・奥行き m）。検証と寸法の目安用 */
export function propPartsBounds(parts: readonly PropPart[]): { w: number; h: number; d: number } {
  let minX = Infinity, maxX = -Infinity, maxY = 0, minZ = Infinity, maxZ = -Infinity
  for (const p of parts) {
    // 円柱は軸を x 方向へ倒して使う（車輪）ため、幅方向は厚さ sy
    const hx = p.kind === 'cyl' ? p.sy / 2 : p.sx / 2
    const hz = p.kind === 'cyl' ? p.sx / 2 : p.sz / 2
    minX = Math.min(minX, p.x - hx)
    maxX = Math.max(maxX, p.x + hx)
    maxY = Math.max(maxY, p.y + (p.kind === 'cyl' ? p.sx / 2 : p.sy / 2))
    minZ = Math.min(minZ, p.z - hz)
    maxZ = Math.max(maxZ, p.z + hz)
  }
  if (!Number.isFinite(minX)) return { w: 0, h: 0, d: 0 }
  return { w: maxX - minX, h: maxY, d: maxZ - minZ }
}
