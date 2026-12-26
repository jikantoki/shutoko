/**
 * 水面（Water.ts）の画質段階と、岸際の泡帯・水域近傍判定の純粋関数。
 * three.js に依存しないので tools/test-water.ts でそのまま検証できる。
 *
 * 画質の分け方（Unity / Unreal の水に寄せるための段階）:
 * - 0（低・スマホ）: 法線サンプル2枚＋解析的な空反射だけ。平面反射なし
 * - 1（中・オンボード）: 法線サンプル3枚＋解析的な空反射・太陽のきらめき
 * - 2（高・GTX1080）: 1＋微細波＋平面反射512（3フレームに1回、水域の近くだけ）
 * - 3（最高）: 2の平面反射を1024・2フレームに1回＋縦方向のぼかしタップ
 * フレネル・空の色・太陽の反射は全段階共通（解析計算だけで安いため）。
 */

export type WaterTier = 0 | 1 | 2 | 3

export interface WaterTierParams {
  /** 法線マップを重ねる枚数（スケール・向き・流速を変えて繰り返しを隠す） */
  normalSamples: number
  /** 手続き生成の微細波（太陽のきらめきの粒）を足すか */
  microWaves: boolean
  /** 平面反射画像の横の解像度（0 = なし。高・最高のみ） */
  planarSize: number
  /** 平面反射を撮る間隔（フレーム） */
  planarInterval: number
  /** 平面反射の縦ぼかしタップ数（映り込みの縦伸び） */
  planarBlurTaps: number
  /** 岸際の泡帯を描くか */
  shoreFoam: boolean
  /** 浅瀬コースティクスの強さ 0..1（P9。低=なし、中=簡略、高・最高=フル） */
  causticStrength: number
  /** 頂点波（P10。最高のみ。近くの水面だけ小さく波打つ） */
  vertexWaves: boolean
}

const TIER_PARAMS: Record<WaterTier, WaterTierParams> = {
  0: { normalSamples: 2, microWaves: false, planarSize: 0, planarInterval: 0, planarBlurTaps: 1, shoreFoam: true, causticStrength: 0, vertexWaves: false },
  1: { normalSamples: 3, microWaves: false, planarSize: 0, planarInterval: 0, planarBlurTaps: 1, shoreFoam: true, causticStrength: 0.4, vertexWaves: false },
  2: { normalSamples: 3, microWaves: true, planarSize: 512, planarInterval: 3, planarBlurTaps: 3, shoreFoam: true, causticStrength: 0.85, vertexWaves: false },
  3: { normalSamples: 3, microWaves: true, planarSize: 1024, planarInterval: 2, planarBlurTaps: 5, shoreFoam: true, causticStrength: 1, vertexWaves: true },
}

export function clampWaterTier(v: unknown): WaterTier {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 1
  return Math.min(3, Math.max(0, n)) as WaterTier
}

export function waterTierParams(tier: WaterTier): WaterTierParams {
  return TIER_PARAMS[tier]
}

/** 水のフレネル（Schlick近似。F0=0.02 は水の垂直入射反射率） */
export function fresnelSchlick(cosTheta: number, f0 = 0.02): number {
  const c = Math.min(1, Math.max(0, cosTheta))
  return f0 + (1 - f0) * Math.pow(1 - c, 5)
}

/**
 * 水面ポリゴンの「穏やかさ」0〜1。海・大きな川は0（波が立つ）、
 * 池・お堀・高い場所の水は1に近く、波を弱めて緑がかった色にする。
 */
export function waterCalmFactor(areaM2: number, y: number): number {
  const byArea = areaM2 <= 0 ? 1 : Math.min(1, Math.max(0, 1 - Math.log10(areaM2 / 2000) / 2.2))
  const byHeight = Math.min(1, Math.max(0, (y - 0.5) / 4))
  return Math.min(1, Math.max(byArea, byHeight * 0.85))
}

export interface WaterPolygonLike {
  outer: number[]
  holes: number[][]
  y?: number
  /** タイル境界で切られる前の元ポリゴンの面積（m²）。穏やかさ・泡帯判定用 */
  area?: number
}

/** 輪の符号付き面積（x,z 平面。z は南向きなので符号は画面上の向きと逆になる） */
export function ringSignedArea(flat: number[]): number {
  let a = 0
  const n = Math.floor(flat.length / 2)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    a += flat[i * 2] * flat[j * 2 + 1] - flat[j * 2] * flat[i * 2 + 1]
  }
  return a / 2
}

export interface ShoreRibbon {
  /** 頂点座標（x,y,z の並び） */
  positions: number[]
  /** 岸からの距離の割合（0 = 岸際、1 = 帯の内側の端） */
  shore: number[]
  indices: number[]
}

/**
 * 岸際の泡帯のジオメトリ。水面ポリゴンの輪に沿って、水側へ width m
 * 入り込んだ帯を張る。頂点は輪の点だけなので、海の大きなポリゴンでも
 * 頂点数は輪の点数×3行で済む（水面本体の三角分割に内側の頂点がないため、
 * 岸からの距離は属性の補間では作れず、帯を別ジオメトリにする）。
 *
 * 外側の輪では水は内側、穴（島・中州）の輪では水は外側にある。
 * 向きは符号付き面積から決めるので、輪の巻き方向がどちらでもよい。
 *
 * tileCell（タイル1辺 m）を渡すと、タイル境界線（x または z が tileCell の
 * 倍数）上に乗った辺には帯を張らない。生成側で水面をタイルへ切り分けた
 * 人工の切断面に泡が出て、海の真ん中に格子状の泡線が見えるのを防ぐため。
 */
export function buildShoreRibbon(
  polygons: WaterPolygonLike[],
  width = 2.4,
  tileCell = 0,
  rowFractions: readonly number[] = [0, 0.45, 1],
): ShoreRibbon {
  const positions: number[] = []
  const shore: number[] = []
  const indices: number[] = []
  // 行の位置（0=岸際、1=帯の内側の端）。コースティクス帯（P9）は
  // 岸からの距離の勾配を細かく出すため行を増やして呼ぶ
  const rows = rowFractions

  const addRing = (flat: number[], isHole: boolean, y: number) => {
    // 連続する重複点を除く
    const pts: [number, number][] = []
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const p: [number, number] = [flat[i], flat[i + 1]]
      const last = pts[pts.length - 1]
      if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p)
    }
    if (pts.length > 1) {
      const [fx, fz] = pts[0]
      const [lx, lz] = pts[pts.length - 1]
      if (fx === lx && fz === lz) pts.pop()
    }
    const n = pts.length
    if (n < 3) return
    const area = ringSignedArea(flat)
    if (Math.abs(area) < 1) return
    // 符号付き面積が正（反時計回り）なら内側は進行方向の左。
    // 穴では水は内側の反対側にある
    const interiorLeft = area > 0
    const waterLeft = isHole ? !interiorLeft : interiorLeft
    const sign = waterLeft ? 1 : -1

    // 各辺の水側法線（単位ベクトル）
    const edgeNormal: [number, number][] = []
    for (let i = 0; i < n; i++) {
      const [x0, z0] = pts[i]
      const [x1, z1] = pts[(i + 1) % n]
      const dx = x1 - x0
      const dz = z1 - z0
      const len = Math.hypot(dx, dz) || 1
      // 左法線は (-dz, dx)
      edgeNormal.push([(-dz / len) * sign, (dx / len) * sign])
    }

    const base = positions.length / 3
    for (let i = 0; i < n; i++) {
      const [x, z] = pts[i]
      const prev = edgeNormal[(i + n - 1) % n]
      const next = edgeNormal[i]
      let mx = prev[0] + next[0]
      let mz = prev[1] + next[1]
      const mLen = Math.hypot(mx, mz)
      if (mLen < 1e-6) {
        mx = next[0]
        mz = next[1]
      } else {
        mx /= mLen
        mz /= mLen
      }
      // マイター（角で帯の幅が保たれるよう伸ばす。鋭角では上限で止める）
      const cosHalf = Math.max(0.4, mx * next[0] + mz * next[1])
      const reach = Math.min(width / cosHalf, width * 2.2)
      for (const f of rows) {
        positions.push(x + mx * reach * f, y, z + mz * reach * f)
        shore.push(f)
      }
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      // タイル境界線上の辺は人工の切断面なので泡帯を張らない
      if (tileCell > 0) {
        const [x0, z0] = pts[i]
        const [x1, z1] = pts[j]
        const onLine = (v: number) => Math.abs(v / tileCell - Math.round(v / tileCell)) < 1e-6
        if ((onLine(x0) && onLine(x1) && Math.abs(x0 - x1) < 0.01) ||
            (onLine(z0) && onLine(z1) && Math.abs(z0 - z1) < 0.01)) continue
      }
      for (let r = 0; r < rows.length - 1; r++) {
        const a = base + i * rows.length + r
        const b = base + j * rows.length + r
        const c = base + i * rows.length + r + 1
        const d = base + j * rows.length + r + 1
        indices.push(a, b, c, b, d, c)
      }
    }
  }

  for (const poly of polygons) {
    // タイル境界で切られた断片は元の面積で判定する（海の細い断片でも
    // 実在の岸には泡帯を付けるため）
    const area = poly.area ?? Math.abs(ringSignedArea(poly.outer))
    // 小さな池・水たまり級は帯が水面全体を覆ってしまうので付けない
    if (area < 400) continue
    const y = (poly.y ?? 0.1) + 0.02
    addRing(poly.outer, false, y)
    for (const hole of poly.holes) {
      if (Math.abs(ringSignedArea(hole)) >= 400) addRing(hole, true, y)
    }
  }
  return { positions, shore, indices }
}

/** 水域近傍判定のセル大きさ（m） */
export const WATER_EDGE_CELL_M = 100

/**
 * 水面ポリゴンの輪が通るセル集合。平面反射は水域の近くにいるときだけ
 * 撮るための判定に使う（運河・川・岸辺では撮り、陸地の真ん中では撮らない。
 * 湾の真ん中は岸から遠いので解析的な空反射だけになるが、そこでは
 * 建物の映り込みより空の映り込みが支配的なので見た目は保たれる）。
 */
export function buildWaterEdgeGrid(polygons: WaterPolygonLike[]): Set<string> {
  const cells = new Set<string>()
  const mark = (x: number, z: number) => {
    cells.add(`${Math.floor(x / WATER_EDGE_CELL_M)},${Math.floor(z / WATER_EDGE_CELL_M)}`)
  }
  const markRing = (flat: number[]) => {
    const n = Math.floor(flat.length / 2)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const x0 = flat[i * 2]
      const z0 = flat[i * 2 + 1]
      const x1 = flat[j * 2]
      const z1 = flat[j * 2 + 1]
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (WATER_EDGE_CELL_M / 2)))
      for (let s = 0; s <= steps; s++) mark(x0 + ((x1 - x0) * s) / steps, z0 + ((z1 - z0) * s) / steps)
    }
  }
  for (const poly of polygons) {
    markRing(poly.outer)
    for (const hole of poly.holes) markRing(hole)
  }
  return cells
}

/** (x,z) から radiusM 以内に水面の輪があるか */
export function waterNearGrid(cells: Set<string>, x: number, z: number, radiusM: number): boolean {
  const r = Math.ceil(radiusM / WATER_EDGE_CELL_M)
  const cx = Math.floor(x / WATER_EDGE_CELL_M)
  const cz = Math.floor(z / WATER_EDGE_CELL_M)
  for (let i = cx - r; i <= cx + r; i++) {
    for (let j = cz - r; j <= cz + r; j++) {
      if (cells.has(`${i},${j}`)) return true
    }
  }
  return false
}

/** 水域の種類（見た目の描き分け用） */
export type WaterKind = 'bay' | 'river' | 'pond'

/**
 * 水域の種類を面積と高さから決める。
 * 大きく低い水面は東京湾・大きな川（うねりと空の映り込みが主役）、
 * 小さい・高い水面は池・お堀（穏やかで緑がかった色）、中間は都市河川。
 */
export function waterKind(areaM2: number, y: number): WaterKind {
  if (y > 2.5 || (areaM2 > 0 && areaM2 < 8000)) return 'pond'
  if (areaM2 >= 400000) return 'bay'
  return 'river'
}

/**
 * 岸際の泡の強さ 0〜1（Water.ts の泡シェーダーと同じ決め方）。
 * 雨では輪郭が崩れて弱まり、遠くではちらつき防止で消える。
 */
export function shoreFoamStrength(rain: number, viewDistM: number): number {
  const r = Math.min(1, Math.max(0, rain))
  const t = Math.min(1, Math.max(0, (viewDistM - 420) / (1100 - 420)))
  const distFade = 1 - t * t * (3 - 2 * t)
  return (1 - 0.4 * r) * distFade
}

/**
 * 水域の細分類（見た目の描き分け用。2026-12-24 Muse 18）。
 * 既存データ（waterData.ts）に水域種別属性は無いので、面積・高さ・
 * ポリゴン形状（細長さ）から保守的に推定する。属性が将来入ったら
 * そちらを優先し、この推定はフォールバックにすること。
 * 0=東京湾・外海 1=港湾・運河 2=大河川 3=都市河川 4=池・お堀
 */
export type WaterKind5 = 'bay' | 'harbor' | 'bigRiver' | 'urbanRiver' | 'pond'
export const WATER_KIND5_CODE: Record<WaterKind5, number> = {
  bay: 0, harbor: 1, bigRiver: 2, urbanRiver: 3, pond: 4,
}

export interface WaterShape {
  /** 主軸方向の細長さ（1=円形、大きいほど川のように細長い） */
  elongation: number
  /** 主軸の単位ベクトル（川の流れ方向の推定。符号は任意） */
  axisX: number
  axisZ: number
}

/** 外周リングの点分布から主軸と細長さを求める（PCA） */
export function waterPolygonShape(flat: number[]): WaterShape {
  const n = Math.floor(flat.length / 2)
  if (n < 3) return { elongation: 1, axisX: 1, axisZ: 0 }
  let mx = 0, mz = 0
  for (let i = 0; i < n; i++) { mx += flat[i * 2]; mz += flat[i * 2 + 1] }
  mx /= n; mz /= n
  let sxx = 0, szz = 0, sxz = 0
  for (let i = 0; i < n; i++) {
    const dx = flat[i * 2] - mx, dz = flat[i * 2 + 1] - mz
    sxx += dx * dx; szz += dz * dz; sxz += dx * dz
  }
  const trace = sxx + szz
  const disc = Math.sqrt(Math.max(0, (sxx - szz) ** 2 + 4 * sxz * sxz))
  const lMax = (trace + disc) / 2
  const lMin = Math.max(1e-9, (trace - disc) / 2)
  let ax = sxz, az = lMax - sxx
  if (Math.hypot(ax, az) < 1e-9) { ax = 1; az = 0 }
  const al = Math.hypot(ax, az)
  return { elongation: Math.sqrt(lMax / lMin), axisX: ax / al, axisZ: az / al }
}

export function waterKind5(areaM2: number, y: number, elongation = 1): WaterKind5 {
  if (y > 2.5 || (areaM2 > 0 && areaM2 < 8000)) return 'pond'
  if (areaM2 >= 400000) return 'bay'
  if (elongation >= 3.2) return areaM2 >= 60000 ? 'bigRiver' : 'urbanRiver'
  if (areaM2 >= 60000) return 'harbor'
  return 'urbanRiver'
}
