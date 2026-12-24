/**
 * エスコートライトの実在区間の定義と、その区間に当たるエッジ列の特定。
 *
 * 首都高全域への無差別配置はしない。公式資料・実写で設置を確認できた
 * 次の2区間だけを定義する。
 *
 * (a) 首都高3号渋谷線 下り 池尻〜三軒茶屋間
 *     首都高速道路株式会社「エスコートライト」公式資料
 *     https://www.shutoko.jp/ss/tech-shutoko/use/escortlight.html
 *     縦長灯具・狭い間隔・隣接2灯一組で順次発光する（公式資料確認済み）。
 * (b) 東京湾アクアライン 上り 浮島JCT付近 約1km
 *     青色LEDが進行方向へ流れる（参考: ドライブプラザ「渋滞予防」コラム
 *     https://www.driveplaza.com/trip/column/jutaiyohoshi/03.html ）。
 *
 * 山手トンネル・大橋JCT・湾岸線などは設置の実在を確認できていないため
 * ここには入れない。確認できたら区間を1件足す形で拡張すること。
 *
 * エッジ列の特定は「路線名/ref の一致を種（seed）にし、bbox と進行方向
 * heading で絞った本線エッジを next/prev のつながりでたどる」方式。
 * 対向車線は heading が逆なので混ざらない。名前が欠けた中間エッジも
 * つながりで拾える。座標変換は packages/shared/src/geo.ts の原点
 * （35.6795, 139.7625）の lonLatToLocal を使う。
 */
import { lonLatToLocal } from '@shutoko/shared'
import { escortChainLengthM, escortChainOffsets, type EscortSectionConfig } from './escortPhase.ts'

/** 区間定義（設定＋エッジ特定のための条件） */
export interface EscortRouteDef extends EscortSectionConfig {
  /** 路線名（Edge.name）に含まれる文字列の候補。どれか1つに一致すれば種になる */
  nameIncludes: readonly string[]
  /** 路線番号（Edge.ref）に含まれる文字列の候補 */
  refIncludes: readonly string[]
  /** 区間始点の緯度経度（概算。根拠は各区間のコメント） */
  fromLonLat: readonly [number, number]
  /** 区間終点の緯度経度（概算） */
  toLonLat: readonly [number, number]
  /** bbox の余白（m）。始点・終点を結ぶ矩形をこの分だけ広げる */
  bboxMarginM: number
  /** heading の許容差（度）。これより向きが違うエッジは対向・別路線として除く */
  headingToleranceDeg: number
  /** 設置の根拠（資料名・URL） */
  source: string
}

export const ESCORT_ROUTES: readonly EscortRouteDef[] = [
  {
    roadId: '首都高速3号渋谷線',
    sectionId: 'shuto-3-ikejiri-sangenjaya-down',
    // チェーン（池尻側の種エッジ先頭）から三軒茶屋側まで。実区間の正確な
    // 開始・終了位置は未確認のため、bbox で切れたチェーン全体を使う（仮値）。
    startM: 0,
    endM: Infinity,
    directionLabel: '下り（池尻→三軒茶屋）',
    // 池尻（35.6497, 139.6838 池尻大橋駅付近）→三軒茶屋（35.6439, 139.6696
    // 三軒茶屋駅付近）は西南西。方位角は約243度（駅座標からの概算）。
    headingDeg: 243,
    side: 'both', // 仮値: 左右どちらの壁かは実写未確認
    mountHeightM: 1.0, // 仮値
    spacingM: 8, // 仮値（公式資料の「狭い間隔」を数値化したもの。実寸未確認）
    shape: 'vertical', // 公式資料確認済み（縦長灯具）
    color: [0.25, 1.0, 0.45], // 仮値: 発光色は実写未確認（緑系と推定）
    guideSpeedKmh: 60, // 仮値（3号渋谷線の制限速度60km/hに合わせた推定）
    simultaneous: 2, // 公式資料確認済み（隣接2灯一組）
    groupGapM: 24, // 仮値
    intensity: 1,
    condition: 'always',
    pattern: 'flow',
    provisional: ['startM', 'endM', 'side', 'mountHeightM', 'spacingM', 'color', 'guideSpeedKmh', 'groupGapM'],
    nameIncludes: ['3号渋谷線', '渋谷線'],
    refIncludes: [],
    fromLonLat: [139.6838, 35.6497],
    toLonLat: [139.6696, 35.6439],
    bboxMarginM: 350,
    headingToleranceDeg: 45,
    source: '首都高速道路株式会社「エスコートライト」 https://www.shutoko.jp/ss/tech-shutoko/use/escortlight.html',
  },
  {
    roadId: '東京湾アクアライン',
    sectionId: 'aqualine-ukishima-up',
    // 浮島JCT手前約1km。チェーン末尾（JCT側）から1km分を使うため、
    // 実際の開始位置は escortLights 側でチェーン長から引く（startM は
    // 「末尾から何m手前か」を負で表す約束。-1000 = 末尾の1km手前から）。
    startM: -1000,
    endM: Infinity,
    directionLabel: '上り（浮島JCT付近）',
    // 海ほたる側（139.801, 35.518 付近）→浮島JCT（139.7897, 35.5214 付近）は
    // 西北西。方位角は約290度（概算座標からの計算）。
    headingDeg: 290,
    side: 'both', // 仮値
    mountHeightM: 1.0, // 仮値
    spacingM: 10, // 仮値
    shape: 'horizontal', // 仮値: 灯具形状は実写未確認
    color: [0.25, 0.5, 1.0], // 青色LED（資料確認済み。色味の数値は仮値）
    guideSpeedKmh: 80, // 仮値（アクアラインの制限速度80km/hに合わせた推定）
    simultaneous: 3, // 仮値
    groupGapM: 30, // 仮値
    intensity: 1,
    condition: 'always',
    pattern: 'flow',
    provisional: ['startM', 'endM', 'side', 'mountHeightM', 'spacingM', 'shape', 'color', 'guideSpeedKmh', 'simultaneous', 'groupGapM'],
    nameIncludes: ['アクアライン'],
    refIncludes: ['CA'],
    fromLonLat: [139.801, 35.518],
    toLonLat: [139.7897, 35.5214],
    bboxMarginM: 400,
    headingToleranceDeg: 45,
    source: 'ドライブプラザ「渋滞予防」コラム https://www.driveplaza.com/trip/column/jutaiyohoshi/03.html',
  },
]

/** selectEscortChain が必要とするエッジの形（shared の Edge がそのまま満たす） */
export interface EscortEdgeLike {
  id: number
  kind: string
  link: boolean
  name: string
  ref: string
  cx: number
  cz: number
  length: number
  xs: ArrayLike<number>
  zs: ArrayLike<number>
  next: readonly number[]
  prev: readonly number[]
}

/** チェーン上の1エッジと、その先頭の累積距離 */
export interface EscortChainEdge<E extends EscortEdgeLike = EscortEdgeLike> {
  edge: E
  /** チェーン累積距離での先頭位置（m）。エッジ境界でリセットしない */
  offsetM: number
  /** 手前の空き（m）。つながりが途切れた所だけ正になる */
  gapBeforeM: number
}

/** 区間の bbox（ゲーム内座標 m） */
export function escortRouteBbox(route: EscortRouteDef): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const [ax, az] = lonLatToLocal(route.fromLonLat[0], route.fromLonLat[1])
  const [bx, bz] = lonLatToLocal(route.toLonLat[0], route.toLonLat[1])
  const m = route.bboxMarginM
  return {
    minX: Math.min(ax, bx) - m,
    maxX: Math.max(ax, bx) + m,
    minZ: Math.min(az, bz) - m,
    maxZ: Math.max(az, bz) + m,
  }
}

/** 方位角（度、北=0・東=90）→ ゲーム内座標の単位ベクトル（x=東、z=南） */
export function headingVector(headingDeg: number): [number, number] {
  const r = (headingDeg * Math.PI) / 180
  return [Math.sin(r), -Math.cos(r)]
}

/** エッジ全体の向き（始点→終点）の単位ベクトル。長さ0なら null */
function edgeDirection(e: EscortEdgeLike): [number, number] | null {
  const n = e.xs.length
  if (n < 2) return null
  const dx = e.xs[n - 1] - e.xs[0]
  const dz = e.zs[n - 1] - e.zs[0]
  const l = Math.hypot(dx, dz)
  return l > 1e-6 ? [dx / l, dz / l] : null
}

/**
 * 区間に当たる本線エッジ列を、進行方向の順に累積距離付きで返す。
 *
 * - 候補: motorway・非link・中心が bbox 内・向きが heading の許容差以内
 *   （対向車線はここで落ちる）
 * - 種: 候補のうち路線名/ref が一致するもの。種が無ければ空（無差別配置しない）
 * - チェーン: 種を含む連結成分を next/prev でたどり、進行方向へ並べる。
 *   成分が複数あれば投影位置の順に連結し、空きは gapBeforeM として
 *   累積距離に含める（位相が境界で跳ばない）。
 */
export function selectEscortChain<E extends EscortEdgeLike>(
  edges: readonly E[],
  route: EscortRouteDef,
): EscortChainEdge<E>[] {
  const bbox = escortRouteBbox(route)
  const [hx, hz] = headingVector(route.headingDeg)
  const cosTol = Math.cos((route.headingToleranceDeg * Math.PI) / 180)
  const pool = new Map<number, E>()
  const seeds = new Set<number>()
  for (const e of edges) {
    if (e.kind !== 'motorway' || e.link) continue
    if (e.cx < bbox.minX || e.cx > bbox.maxX || e.cz < bbox.minZ || e.cz > bbox.maxZ) continue
    const dir = edgeDirection(e)
    if (!dir || dir[0] * hx + dir[1] * hz < cosTol) continue
    pool.set(e.id, e)
    const nameHit = route.nameIncludes.some((s) => s && e.name.includes(s))
    const refHit = route.refIncludes.some((s) => s && e.ref === s)
    if (nameHit || refHit) seeds.add(e.id)
  }
  if (!seeds.size) return []

  // 種を含む連結成分だけを残す（同じ bbox 内の別路線・並行ランプを除く）
  const keep = new Set<number>()
  const stack = [...seeds]
  while (stack.length) {
    const id = stack.pop()!
    if (keep.has(id)) continue
    const e = pool.get(id)
    if (!e) continue
    keep.add(id)
    for (const n of e.next) if (pool.has(n)) stack.push(n)
    for (const p of e.prev) if (pool.has(p)) stack.push(p)
  }

  // 進行方向への投影位置（並び順と空きの計算用）
  const proj = (e: EscortEdgeLike) => e.cx * hx + e.cz * hz
  const kept = [...keep].map((id) => pool.get(id)!).sort((a, b) => proj(a) - proj(b))

  // つながりの順序を優先する: 先頭（prev が keep 内に無いもの）から next をたどり、
  // たどれなかった残りは投影順に後ろへ足す
  const ordered: E[] = []
  const used = new Set<number>()
  const heads = kept.filter((e) => !e.prev.some((p) => keep.has(p)))
  for (const head of heads.length ? heads : kept.slice(0, 1)) {
    let cur: E | undefined = head
    while (cur && !used.has(cur.id)) {
      used.add(cur.id)
      ordered.push(cur)
      const nexts = cur.next
        .map((id) => pool.get(id))
        .filter((n): n is E => !!n && keep.has(n.id) && !used.has(n.id))
        .sort((a, b) => proj(a) - proj(b))
      cur = nexts[0]
    }
  }
  for (const e of kept) if (!used.has(e.id)) ordered.push(e)

  const lengths = ordered.map((e) => e.length)
  const gaps = ordered.map((e, i) => {
    if (i === 0) return 0
    const prev = ordered[i - 1]
    // 中心の投影差から前エッジの半分と自エッジの半分を引いた分が空き。
    // つながっているエッジ同士ではほぼ0になる
    const gap = proj(e) - proj(prev) - (prev.length + e.length) / 2
    return Math.min(200, Math.max(0, gap))
  })
  const offsets = escortChainOffsets(lengths, gaps)
  return ordered.map((edge, i) => ({ edge, offsetM: offsets[i], gapBeforeM: gaps[i] }))
}

/** チェーン全体の長さ（m） */
export function escortChainTotalM<E extends EscortEdgeLike>(chain: readonly EscortChainEdge<E>[]): number {
  return escortChainLengthM(
    chain.map((c) => c.edge.length),
    chain.map((c) => c.gapBeforeM),
  )
}

/**
 * 区間設定の startM/endM をチェーン長に合わせて実効範囲にする。
 * startM が負なら「チェーン末尾からその分手前」（アクアラインの約1km区間用）。
 */
export function escortEffectiveRangeM(
  route: EscortRouteDef,
  chainLengthM: number,
): { startM: number; endM: number } {
  const startM = route.startM < 0 ? Math.max(0, chainLengthM + route.startM) : Math.min(route.startM, chainLengthM)
  const endM = Math.min(route.endM, chainLengthM)
  return { startM, endM: Math.max(startM, endM) }
}
