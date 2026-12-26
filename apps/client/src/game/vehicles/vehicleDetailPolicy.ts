/**
 * G9（駐車車両の接地影・塗装色分布）と G11（タイヤ／アーチ近距離詳細）の
 * 純粋な判定・定数。three に依存しないので tools/test-g9-g11-g2.ts で
 * 数値検証できる。描画側は CarFactory.ts（塗装・タイヤ・アーチ）、
 * TrafficRenderer.ts（高画質ゲートの配線）、world/Props.ts（駐車影）。
 */

// ---------------------------------------------------------------------------
// G9: MOB・駐車車両の塗装色分布
// ---------------------------------------------------------------------------

export type PaintFamily =
  | 'white'
  | 'black'
  | 'silver'
  | 'grey'
  | 'blue'
  | 'beige'
  | 'red'
  | 'brown'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'purple'

export interface PaintEntry {
  id: string
  hex: string
  family: PaintFamily
  /** 出現率（%）。全エントリの合計は 100 */
  weight: number
}

/**
 * 日本の道路で実際に見かける色の割合に寄せた分布（G9）。
 * 新車販売・保有台数の色統計では白が約3割強、黒が約2割、銀・灰の
 * 無彩色が合わせて2割強で、無彩色だけで全体の4分の3前後を占める。
 * 色ものは青・ベージュ・赤が数%ずつ、残りは1〜3%に留まる。
 * 旧分布は白29・黒18・銀15・灰10（無彩色72%）で色ものが多めだったため、
 * 白34・黒20・銀13・灰10（無彩色77%）へ寄せた。白はパールと
 * ソリッドの2階調に分け、同じ白でも単調にならないようにする。
 * タクシー（黒固定）・軽バン（白/銀のみ）・自転車（鮮やかめ）は
 * CarFactory.paintForType 側の車種別上書きが優先される。
 */
export const PAINT_DISTRIBUTION: readonly PaintEntry[] = [
  { id: 'pearl-white', hex: '#eceae4', family: 'white', weight: 24 },
  { id: 'solid-white', hex: '#f4f4f0', family: 'white', weight: 10 },
  { id: 'black', hex: '#121315', family: 'black', weight: 20 },
  { id: 'silver', hex: '#a9adb2', family: 'silver', weight: 13 },
  { id: 'grey', hex: '#56595f', family: 'grey', weight: 10 },
  { id: 'navy', hex: '#1d2b4a', family: 'blue', weight: 5 },
  { id: 'blue', hex: '#2f5ca8', family: 'blue', weight: 2 },
  { id: 'beige', hex: '#d8d0bc', family: 'beige', weight: 4 },
  { id: 'red', hex: '#8e1a20', family: 'red', weight: 4 },
  { id: 'brown', hex: '#5a4334', family: 'brown', weight: 3 },
  { id: 'green', hex: '#2f4d3a', family: 'green', weight: 2 },
  { id: 'yellow', hex: '#d6ae2c', family: 'yellow', weight: 1 },
  { id: 'orange', hex: '#c45a1e', family: 'orange', weight: 1 },
  { id: 'purple', hex: '#4a3a5e', family: 'purple', weight: 1 },
]

/** 家族ごとの合計出現率（%） */
export function paintFamilyShare(family: PaintFamily): number {
  let sum = 0
  for (const e of PAINT_DISTRIBUTION) if (e.family === family) sum += e.weight
  return sum
}

/**
 * 車の番号から塗装エントリを決定的に選ぶ（同じ車はいつも同じ色）。
 * ハッシュは従来 paintFor と同じ式で、重み表（合計100）へ写す。
 */
export function paintEntryForId(id: number): PaintEntry {
  const h = Math.imul((Number.isFinite(id) ? Math.trunc(id) : 0) ^ 0x9e3779b9, 2654435761) >>> 0
  let r = h % 100
  for (const e of PAINT_DISTRIBUTION) {
    if (r < e.weight) return e
    r -= e.weight
  }
  return PAINT_DISTRIBUTION[PAINT_DISTRIBUTION.length - 1]
}

// ---------------------------------------------------------------------------
// G9: 駐車車両の接地影（blob / AO クアッド）
// ---------------------------------------------------------------------------

/**
 * 駐車影を出す画質ゲート。中画質以上（G9）。
 * Props は画質プリセットそのものを受け取らず propDensity
 * （低0.05 / 中0.35 / 高0.7 / 最高1）で間引くため、その値で判定する。
 * カスタムで密度だけ下げた場合は影も消える（密度と連動する既存方針）。
 */
export const PARKED_SHADOW_MIN_PROP_DENSITY = 0.2

export function parkedContactShadowEnabled(propDensity: number): boolean {
  return Number.isFinite(propDensity) && propDensity >= PARKED_SHADOW_MIN_PROP_DENSITY
}

/** 駐車影の濃さ。影マップ（高・最高）と重なっても二重影に見えない薄さ */
export const PARKED_SHADOW_ALPHA = 0.32

/**
 * 駐車影クアッドの大きさ（m）。車体の真下に絞り、横だけ少し広げる。
 * MOB の接地影（mob/mobLod.ts contactShadowScale）と同じ倍率にそろえる。
 */
export function parkedContactShadowScale(length: number, width: number): { x: number; z: number } {
  const l = Number.isFinite(length) && length > 0 ? length : 4.4
  const w = Number.isFinite(width) && width > 0 ? width : 1.8
  return { x: l * 1.02, z: w * 1.25 }
}

/** 駐車影を路面から浮かせる高さ（m）。z-fighting 回避の最小限 */
export const PARKED_SHADOW_LIFT_M = 0.02

/** 駐車影の表示距離（m）。駐車車両本体の VIEW_DIST（1000m）より手前で切る */
export const PARKED_SHADOW_VIEW_DIST_M = 420

// ---------------------------------------------------------------------------
// G11: タイヤ溝・サイドウォール／ホイールアーチの近距離詳細
// ---------------------------------------------------------------------------

/** 詳細を最大で出す距離（m）。自車と近くの MOB だけが対象 */
export const TYRE_DETAIL_FULL_M = 45
/** 詳細が消える距離（m）。ここから先は従来の絵のまま */
export const TYRE_DETAIL_FADE_M = 90

/**
 * タイヤ・アーチ詳細の効き 0〜1。
 * 高画質以上（carDetail = 高・最高）でのみ有効で、距離でフェードする。
 * 自車は常に対象距離内（カメラから数m）なので own=true で距離を無視する。
 * 毎フレームの CPU 計算は無く、シェーダー側が視距離で同じ式を評価する
 * （この関数はその CPU 参照実装で、テストが境界を検証する）。
 */
export function tyreArchDetailFactor(highDetail: boolean, distM: number, own = false): number {
  if (!highDetail) return 0
  if (own) return 1
  const d = Number.isFinite(distM) ? Math.max(0, distM) : Infinity
  if (d <= TYRE_DETAIL_FULL_M) return 1
  if (d >= TYRE_DETAIL_FADE_M) return 0
  const t = (d - TYRE_DETAIL_FULL_M) / (TYRE_DETAIL_FADE_M - TYRE_DETAIL_FULL_M)
  return 1 - t * t * (3 - 2 * t)
}

/**
 * トレッド溝の暗さ 0〜1（CPU 参照実装。シェーダーと同じ式）。
 * angle = タイヤ中心まわりの角度、across = 幅方向 -1〜1。
 * 中央の縦溝2本＋斜めの横溝（シェブロン）で、回転に追従して流れる。
 */
export function treadGroove(angle: number, across: number): number {
  const a = Number.isFinite(angle) ? angle : 0
  const z = Math.min(1, Math.max(-1, Number.isFinite(across) ? across : 0))
  // 縦溝: |z| が 0.18 / 0.62 付近で暗い
  const lon = Math.max(
    Math.exp(-((Math.abs(z) - 0.18) ** 2) / 0.004),
    Math.exp(-((Math.abs(z) - 0.62) ** 2) / 0.004) * 0.8,
  )
  // 横溝: 角度方向に36ブロック、幅方向へ斜めにずれる
  const phase = (a / (Math.PI * 2)) * 36 + Math.abs(z) * 0.9
  const frac = phase - Math.floor(phase)
  const lat = Math.exp(-((frac - 0.5) ** 2) / 0.01) * (1 - Math.abs(z) * 0.35)
  return Math.min(1, Math.max(lon, lat))
}

/**
 * アーチ内側の暗さ倍率（CPU 参照実装）。上ほど・奥ほど暗く、
 * 下端は路面の照り返しでわずかに残す。detail は 0〜1 の効き。
 * height01 = アーチ内の高さ 0（下端）〜1（天井）、depth01 = 奥行き 0〜1。
 */
export function archDarknessFactor(detail: number, height01: number, depth01: number): number {
  const d = Math.min(1, Math.max(0, Number.isFinite(detail) ? detail : 0))
  const h = Math.min(1, Math.max(0, Number.isFinite(height01) ? height01 : 0))
  const dep = Math.min(1, Math.max(0, Number.isFinite(depth01) ? depth01 : 0))
  const target = 1 - 0.55 * h - 0.3 * dep
  return 1 + (target - 1) * d
}
