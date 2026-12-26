/**
 * 低木・植栽帯・樹木足元の土の配置計画（G10、2026-12-26）。
 *
 * Three.js に依存しない純粋な計算だけを持つ（tools/test-shrubs-g10.ts から
 * 直接検証できるようにするため。season.ts と同じ形）。描画は Shrubs.ts。
 *
 * 既存の植え込み（Props.ts の K_HEDGE、Trees.ts の buildHedgeGeometries）は
 * 街路樹スロットの22%を植え込みに置き換える形で、並木の「間」と
 * 植樹帯（Roadside.ts の plant>0 区間、9mおきの並木）の足元は空いている。
 * G10 はその空きを埋める追加レイヤーで、既存の木・植え込みは置き換えない:
 * - 街路樹の両脇（道路方向 ±1.7〜2.6m）と歩道側に低木を寄せ植える
 * - 植樹帯の区間に沿って低木の列と土の帯（植栽帯）を敷く
 * - 樹木の足元に土・落ち葉の輪（soilRing）を敷く（植え枡の外側に広がる分）
 * - 公園・河川敷の木の周りにも低木を寄せる
 *
 * 車道への食い込み防止: 入力の clear（幹／帯中心から車道の縁までの距離）と
 * outX/outZ（車道から歩道へ向かう単位ベクトル）を使い、低木の中心が
 * 車道の縁から「半径 + 余白」以上離れる位置にしか置かない。寄せても
 * 収まらない場所（狭い歩道）では置かない。土の輪も車道の縁を越えない
 * 半径まで縮め、植え枡と大差ない大きさになる所では置かない。
 *
 * 配置は座標由来の決定的乱数だけで決まる（入力の順序・到着順に依らない）。
 * 密度（threshold）とタイル上限（priority）は配置に焼き込み、描画側が
 * 画質ゲートで間引く（Props.ts の threshold 方式と同じ）。
 */

export type ShrubKind = 'round' | 'trimmed' | 'flower' | 'soilRing' | 'soilStrip'

export type ShrubHabitat = 'street' | 'park' | 'riverside'

/**
 * 木1本分の入力。Props.ts の配置（kind=K_TREE の x/y/z/variant/clear）と
 * 公園の木（parks/parkVegetation.ts の ctx.trees）が供給元になる想定。
 * clear は Props が既に保持している「幹から車道の縁までの距離」そのまま。
 * outX/outZ・dirX/dirZ は Props の配置計画時にだけ分かる向きなので、
 * 統合時に配置へ足して渡す（yaw は個体の回転で道路の向きではない）。
 */
export interface ShrubTreeInput {
  x: number
  y: number
  z: number
  /** TREE_SPECIES の番号（2 = サクラ）。省略時は不明として扱う */
  species?: number
  habitat?: ShrubHabitat
  /** 幹から車道の縁までの距離（m）。公園など車道が無ければ省略（無限扱い） */
  clear?: number
  /** 車道から歩道へ向かう単位ベクトル（street では必須。無ければ両脇配置をしない） */
  outX?: number
  outZ?: number
  /** 道路の進行方向の単位ベクトル（street では必須） */
  dirX?: number
  dirZ?: number
  /** 木のスケール（土の輪の大きさに比例させる。既定1） */
  scale?: number
  /** 座標が同じ木が複数あるときの種の上書き（通常は不要） */
  seed?: number
}

/**
 * 植樹帯1区間分の入力。Props.ts の植樹帯ループ（sideAt の plant>=0.9 の
 * 区間）から、区間の中心・向き・長さ・植樹帯の幅を渡す想定。
 * clear は帯中心から車道の縁までの距離（植樹帯では plant/2 + 0.07 程度）。
 */
export interface ShrubStripInput {
  x: number
  y: number
  z: number
  /** 区間の向き（道路方向）の単位ベクトル */
  dirX: number
  dirZ: number
  /** 区間の長さ（m） */
  length: number
  /** 植樹帯の幅（m。Roadside の plant） */
  width: number
  /** 帯中心から車道の縁までの距離（m）。省略時は width/2 */
  clear?: number
  /** 車道から歩道へ向かう単位ベクトル。省略時は dir の右側を歩道とみなす */
  outX?: number
  outZ?: number
  /** 低木を置かない点（並木の幹など。1.1m 以内には置かない。土の帯は敷く） */
  avoid?: readonly { x: number; z: number }[]
  seed?: number
}

export interface ShrubPlacement {
  kind: ShrubKind
  x: number
  y: number
  z: number
  yaw: number
  /** ジオメトリ（幅1m基準）への倍率。soilStrip は sx=区間長・sz=帯幅 */
  sx: number
  sy: number
  sz: number
  /** 車道方向への張り出し半径（m。食い込み判定に使った値） */
  lateralRadius: number
  /** 車道の縁までの距離（m。無限 = 車道なし）。中心距離 - lateralRadius が余白 */
  clearDist: number
  /** 密度のしきい値 0〜1（画質の density 以下だけ描く） */
  threshold: number
  /** タイル上限で残す優先度（小さいほど残る。土は低木より残りやすい） */
  priority: number
  /** 個体の明るさ・色むらの種 0〜1 */
  tintSeed: number
  /** サクラの木の足元か（開花期の色付け用） */
  sakura: boolean
}

/** 描画タイルの一辺（m）。Props の300mより小さく、低木の表示距離に合わせる */
export const SHRUB_TILE = 200

/** 車道の縁から低木の外周までの最小余白（m） */
export const SHRUB_EDGE_MARGIN = 0.15
/** これより小さい低木は置かない（半径 m） */
export const SHRUB_MIN_RADIUS = 0.26

const SAKURA_SPECIES = 2

/** 決定的な 0〜1 の乱数（Props.ts の hash01 と同じ形） */
export function shrubHash01(a: number, b: number, c: number): number {
  let h =
    Math.imul(a ^ 0x9e3779b9, 2654435761) ^
    Math.imul(b + 0x85ebca6b, 1597334677) ^
    Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

/** 座標由来の安定した種（入力順に依らない配置のため） */
function coordSeed(x: number, z: number, salt: number): number {
  return (
    Math.imul(Math.round(x * 10) + salt * 7919, 2654435761) ^
    Math.imul(Math.round(z * 10), 1597334677)
  ) | 0
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const finite = (v: number | undefined, fallback: number) =>
  v !== undefined && Number.isFinite(v) ? v : fallback

function unit(x: number | undefined, z: number | undefined): { x: number; z: number } | null {
  if (x === undefined || z === undefined || !Number.isFinite(x) || !Number.isFinite(z)) return null
  const len = Math.hypot(x, z)
  if (len < 1e-6) return null
  return { x: x / len, z: z / len }
}

function pickKind(u: number, sakura: boolean): ShrubKind {
  // 花つき（サツキ風）はサクラの足元で増やす（開花期に色がつながる）
  const flowerRate = sakura ? 0.55 : 0.28
  if (u < flowerRate) return 'flower'
  if (u < flowerRate + 0.3) return 'trimmed'
  return 'round'
}

interface Ctx {
  out: ShrubPlacement[]
}

function pushShrub(
  ctx: Ctx,
  kind: ShrubKind,
  x: number, y: number, z: number,
  yaw: number,
  radius: number,
  heightScale: number,
  clearDist: number,
  seed: number,
  slot: number,
  sakura: boolean,
): void {
  // ジオメトリは幅1m（半径0.5m）基準。刈り込みは道路方向に長くする
  const long = kind === 'trimmed' ? 1.9 : 1
  ctx.out.push({
    kind,
    x, y, z,
    yaw,
    sx: radius * 2 * long,
    sy: heightScale,
    sz: radius * 2,
    lateralRadius: radius,
    clearDist,
    threshold: shrubHash01(seed, 31, slot),
    priority: 0.25 + shrubHash01(seed, 32, slot) * 0.75,
    tintSeed: shrubHash01(seed, 33, slot),
    sakura,
  })
}

function planTree(ctx: Ctx, t: ShrubTreeInput): void {
  if (!Number.isFinite(t.x) || !Number.isFinite(t.y) || !Number.isFinite(t.z)) return
  const habitat = t.habitat ?? 'street'
  const sakura = t.species === SAKURA_SPECIES
  const seed = t.seed ?? coordSeed(t.x, t.z, 10)
  const treeScale = clamp(finite(t.scale, 1), 0.5, 1.6)
  const clear = t.clear !== undefined && Number.isFinite(t.clear) ? t.clear : Infinity

  // ---- 足元の土・落ち葉の輪 ----
  // 植え枡（Trees.ts planter、半幅0.6m）の外に広がる分だけ意味がある。
  // 車道の縁を越えない半径まで縮め、0.8m 未満になる所では置かない
  const ringR = Math.min(1.25 * treeScale, clear - 0.05)
  if (ringR >= 0.8) {
    ctx.out.push({
      kind: 'soilRing',
      x: t.x, y: t.y + 0.015, z: t.z,
      yaw: shrubHash01(seed, 1, 0) * Math.PI * 2,
      sx: ringR, sy: 1, sz: ringR,
      lateralRadius: ringR,
      clearDist: clear,
      threshold: shrubHash01(seed, 2, 0) * 0.5,
      priority: shrubHash01(seed, 3, 0) * 0.15,
      tintSeed: shrubHash01(seed, 4, 0),
      sakura,
    })
  }

  if (habitat !== 'street') {
    // 公園・河川敷: 幹の周りに寄せ植え（車道の制約なし）
    const n = 2 + Math.floor(shrubHash01(seed, 5, 0) * 3) // 2〜4個
    const baseAng = shrubHash01(seed, 6, 0) * Math.PI * 2
    for (let i = 0; i < n; i++) {
      if (shrubHash01(seed, 7, i) > 0.8) continue
      const ang = baseAng + (i / n) * Math.PI * 2 + (shrubHash01(seed, 8, i) - 0.5) * 0.9
      const dist = 1.5 + shrubHash01(seed, 9, i) * 0.8
      const r = 0.4 + shrubHash01(seed, 10, i) * 0.25
      const kind = pickKind(shrubHash01(seed, 11, i), sakura)
      pushShrub(
        ctx, kind,
        t.x + Math.cos(ang) * dist, t.y, t.z + Math.sin(ang) * dist,
        shrubHash01(seed, 12, i) * Math.PI * 2,
        r, 0.75 + shrubHash01(seed, 13, i) * 0.5,
        Infinity, seed, 100 + i, sakura,
      )
    }
    return
  }

  // ---- 街路樹: 両脇と歩道側 ----
  const out = unit(t.outX, t.outZ)
  const dir = unit(t.dirX, t.dirZ)
  if (!out || !dir) return // 向きが分からない木は土の輪だけ（車道側へ置く事故を防ぐ）
  const dirYaw = Math.atan2(-dir.z, dir.x)
  // 候補: 道路方向の両脇（並木の間を埋める）と、歩道側の背後
  const candidates: { along: number; outOff: number; rate: number }[] = [
    { along: -(1.7 + shrubHash01(seed, 14, 0) * 0.9), outOff: (shrubHash01(seed, 15, 0) - 0.25) * 0.5, rate: 0.62 },
    { along: 1.7 + shrubHash01(seed, 14, 1) * 0.9, outOff: (shrubHash01(seed, 15, 1) - 0.25) * 0.5, rate: 0.62 },
    { along: (shrubHash01(seed, 14, 2) - 0.5) * 1.6, outOff: 0.75 + shrubHash01(seed, 15, 2) * 0.3, rate: 0.35 },
  ]
  candidates.forEach((c, i) => {
    if (shrubHash01(seed, 16, i) > c.rate) return
    const r = 0.34 + shrubHash01(seed, 17, i) * 0.18
    // 車道の縁から半径+余白を確保するまで歩道側へ寄せる。
    // 寄せすぎ（歩道の真ん中・建物側へ出る）になる所では置かない
    const needOut = r + SHRUB_EDGE_MARGIN - clear
    const outOff = Math.max(c.outOff, needOut)
    if (outOff > 0.9) return
    const kind = pickKind(shrubHash01(seed, 18, i), sakura)
    const yaw = kind === 'trimmed'
      ? dirYaw + (shrubHash01(seed, 19, i) - 0.5) * 0.12
      : shrubHash01(seed, 19, i) * Math.PI * 2
    pushShrub(
      ctx, kind,
      t.x + dir.x * c.along + out.x * outOff,
      t.y,
      t.z + dir.z * c.along + out.z * outOff,
      yaw, r,
      0.7 + shrubHash01(seed, 20, i) * 0.45,
      clear + outOff, seed, 200 + i, sakura,
    )
  })
}

function planStrip(ctx: Ctx, s: ShrubStripInput): void {
  if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z)) return
  const dir = unit(s.dirX, s.dirZ)
  if (!dir || !(s.length > 1) || !(s.width > 0.3)) return
  // out 省略時は dir の右側（進行方向の右 = 日本の歩道側の目安）
  const out = unit(s.outX, s.outZ) ?? { x: -dir.z, z: dir.x }
  const seed = s.seed ?? coordSeed(s.x, s.z, 20)
  const clear = finite(s.clear, s.width / 2)
  const dirYaw = Math.atan2(-dir.z, dir.x)
  const half = s.length / 2

  // ---- 土の帯（3mごとの区画。帯の幅いっぱいに敷くが車道へは出さない） ----
  const stripHalfW = Math.min(s.width / 2, clear - 0.03)
  if (stripHalfW >= 0.25) {
    const chunk = 3
    const n = Math.max(1, Math.round(s.length / chunk))
    for (let i = 0; i < n; i++) {
      const along = -half + ((i + 0.5) / n) * s.length
      ctx.out.push({
        kind: 'soilStrip',
        x: s.x + dir.x * along,
        y: s.y + 0.02,
        z: s.z + dir.z * along,
        yaw: dirYaw,
        sx: s.length / n + 0.04, // 区画の継ぎ目を消すため僅かに重ねる
        sy: 1,
        sz: stripHalfW * 2,
        lateralRadius: stripHalfW,
        clearDist: clear,
        threshold: shrubHash01(seed, 41, i) * 0.4,
        priority: 0.05 + shrubHash01(seed, 42, i) * 0.15,
        tintSeed: shrubHash01(seed, 43, i),
        sakura: false,
      })
    }
  }

  // ---- 低木の列（約1.5mおき。幹の近くは空ける） ----
  const step = 1.5
  const n = Math.floor((s.length - 1.6) / step)
  for (let i = 0; i <= n; i++) {
    const slot = i
    if (shrubHash01(seed, 51, slot) > 0.82) continue
    const along = -half + 0.8 + i * step + (shrubHash01(seed, 52, slot) - 0.5) * 0.5
    if (Math.abs(along) > half - 0.5) continue
    const px = s.x + dir.x * along
    const pz = s.z + dir.z * along
    if (s.avoid?.some((a) => Math.hypot(a.x - px, a.z - pz) < 1.1)) continue
    let r = 0.36 + shrubHash01(seed, 53, slot) * 0.16
    r = Math.min(r, s.width / 2 - 0.08)
    if (r < SHRUB_MIN_RADIUS) continue
    // 横位置: 帯の中に収め、かつ車道の縁から半径+余白を確保する
    const latRoom = Math.max(0, s.width / 2 - r - 0.08)
    let lat = (shrubHash01(seed, 54, slot) * 2 - 1) * latRoom
    const needLat = r + SHRUB_EDGE_MARGIN - clear
    if (lat < needLat) lat = needLat
    if (lat > latRoom + 0.35) continue // 帯の外（歩道）へはみ出すなら置かない
    const kind = pickKind(shrubHash01(seed, 55, slot), false)
    const yaw = kind === 'trimmed'
      ? dirYaw + (shrubHash01(seed, 56, slot) - 0.5) * 0.1
      : shrubHash01(seed, 56, slot) * Math.PI * 2
    pushShrub(
      ctx, kind,
      px + out.x * lat, s.y + 0.04, pz + out.z * lat,
      yaw, r,
      0.7 + shrubHash01(seed, 57, slot) * 0.4,
      clear + lat, seed, 300 + slot, false,
    )
  }
}

/**
 * 木と植樹帯から全配置を作る。密度・上限の間引きは描画側（画質ゲート）で
 * 行うため、ここでは threshold / priority を焼き込むだけ。
 * 入力の順序を変えても配置の集合は変わらない（種が座標由来のため）。
 */
export function planShrubs(
  trees: readonly ShrubTreeInput[],
  strips: readonly ShrubStripInput[] = [],
): ShrubPlacement[] {
  const ctx: Ctx = { out: [] }
  for (const t of trees) planTree(ctx, t)
  for (const s of strips) planStrip(ctx, s)
  return ctx.out
}

// ---------------------------------------------------------------------------
// 画質ゲート
// ---------------------------------------------------------------------------

export type ShrubQualityLevel = 'low' | 'mid' | 'high' | 'ultra'

export interface ShrubGate {
  enabled: boolean
  /** threshold がこの値以下の配置だけ描く */
  density: number
  /** 表示距離の上限（m） */
  viewDist: number
  /** 200mタイル1枚あたりの配置上限（土・低木の合計） */
  capPerTile: number
}

/**
 * G10 は中画質以上だけ（低画質・LITE では丸ごと出さない）。
 * 既存の植え込みは低画質でも treeDensity 0.1 で僅かに出るが、
 * G10 は「間を埋める」追加分なので低画質では切って負荷を増やさない。
 */
export function shrubGate(level: ShrubQualityLevel, lite = false): ShrubGate {
  if (lite || level === 'low') return { enabled: false, density: 0, viewDist: 0, capPerTile: 0 }
  switch (level) {
    case 'mid': return { enabled: true, density: 0.55, viewDist: 240, capPerTile: 200 }
    case 'high': return { enabled: true, density: 0.8, viewDist: 320, capPerTile: 300 }
    case 'ultra': return { enabled: true, density: 1, viewDist: 400, capPerTile: 420 }
  }
}

/**
 * カスタム画質用: treeDensity（低0.1・中0.4・高0.7・最高1）からゲートを決める。
 * プリセット名が分かる場合は shrubGate を使うこと。
 */
export function shrubGateForDensity(treeDensity: number, lite = false): ShrubGate {
  if (lite || !(treeDensity >= 0.25)) return shrubGate('low')
  if (treeDensity < 0.55) return shrubGate('mid')
  if (treeDensity < 0.85) return shrubGate('high')
  return shrubGate('ultra')
}

export function shrubTileKey(x: number, z: number): string {
  return `${Math.floor(x / SHRUB_TILE)}_${Math.floor(z / SHRUB_TILE)}`
}

/**
 * ゲートで間引いた配置（密度 → タイル上限の順）。描画側のタイル構築と
 * 同じ判定を、検証用に配置配列へ直接当てられる形にしたもの。
 * 上限の選別は priority の小さい順（同点は座標順）で決定的。
 */
export function filterShrubsByGate(
  placements: readonly ShrubPlacement[],
  gate: ShrubGate,
): ShrubPlacement[] {
  if (!gate.enabled) return []
  const byTile = new Map<string, ShrubPlacement[]>()
  for (const p of placements) {
    if (p.threshold > gate.density) continue
    const key = shrubTileKey(p.x, p.z)
    const arr = byTile.get(key)
    if (arr) arr.push(p)
    else byTile.set(key, [p])
  }
  const out: ShrubPlacement[] = []
  for (const arr of byTile.values()) {
    if (arr.length > gate.capPerTile) {
      arr.sort((a, b) =>
        a.priority - b.priority || a.x - b.x || a.z - b.z || a.kind.localeCompare(b.kind))
      arr.length = gate.capPerTile
    }
    out.push(...arr)
  }
  return out
}

// ---------------------------------------------------------------------------
// 季節の色（P2〜P4 のサクラとつなぐ）
// ---------------------------------------------------------------------------

/**
 * インスタンス色の倍率（頂点色に掛かる）。開花期は花つき低木と
 * サクラの足元の土（花びらの絨毯）が桃色に寄り、秋は低木が暖色に、
 * 冬は僅かに沈む。bloom は season.ts の bloomFactor、doy は通日。
 */
export function seasonalShrubTint(
  kind: ShrubKind,
  sakura: boolean,
  bloom: number,
  dayOfYear: number,
): [number, number, number] {
  const b = clamp(finite(bloom, 0), 0, 1)
  const doy = clamp(Math.round(finite(dayOfYear, 92)), 1, 365)
  let r = 1, g = 1, bl = 1
  if (kind === 'flower' && b > 0) {
    const k = b * (sakura ? 0.85 : 0.45)
    r += 0.28 * k; g -= 0.2 * k; bl -= 0.04 * k
  }
  if (kind === 'soilRing' && sakura && b > 0) {
    // 散った花びらで足元が薄桃になる
    r += 0.16 * b; g -= 0.1 * b; bl -= 0.02 * b
  }
  if (kind === 'round' || kind === 'trimmed' || kind === 'flower') {
    // 紅葉の山（10月中旬〜11月下旬）。常緑の低木なので控えめに
    const autumn = clamp(Math.min((doy - 282) / 22, (348 - doy) / 20), 0, 1)
    if (autumn > 0) {
      const k = autumn * (kind === 'flower' ? 0.25 : 0.45)
      r += 0.2 * k; g -= 0.14 * k; bl -= 0.3 * k
    }
    if (doy < 55 || doy > 352) { r *= 0.94; g *= 0.97; bl *= 0.92 }
  }
  return [r, g, bl]
}
