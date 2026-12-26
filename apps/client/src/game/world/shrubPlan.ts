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
 *
 * K12（2026-12-26）: 緑の量感（green masses）を文脈つき区間で足す。
 * 盛土法面（embankment）・高架下（viaduct）・敷地境界（boundary）・
 * 橋下の河川敷/土手（riverside）に、低木と立体草（grass）の体積
 * インスタンスを寄せる。入力は ShrubStripInput.context で区別し、
 * 既存の植樹帯（planting）と同じ経路（Props → Game → Shrubs）で流れる。
 * 車道への食い込み防止は G10 と同じ保証: 配置中心から最も近い車道の
 * 縁までの距離 clearDist が、横方向の張り出し半径 lateralRadius +
 * SHRUB_EDGE_MARGIN 以上になる位置にしか置かない（区間の幅の内側にも
 * 収める）。clear の意味は文脈ごとに供給側（Props.ts）が決める
 * （法面・境界は自道路の車道縁、高架下・河川敷は桁/橋の縁で、
 * 地上の道路が無いことは供給側が roadsideBlock で区間ごとに確かめる）。
 * 緑マスは G10 分とは別のタイル上限（massCapPerTile）で間引き、
 * 街路樹の足元を押し出さない。草は個体ごとに明るさ・黄緑の寄りを
 * 大きく振る（grassBrightness）。
 */

export type ShrubKind = 'round' | 'trimmed' | 'flower' | 'soilRing' | 'soilStrip' | 'grass'

/** 配置の文脈（K12）。planting = G10 の植樹帯 */
export type ShrubContext = 'planting' | 'embankment' | 'viaduct' | 'boundary' | 'riverside'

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
  /** K12: 配置の文脈。省略時は planting（G10 の植樹帯） */
  context?: ShrubContext
  /**
   * K12 embankment: 法面の総落差（m。車道側の縁から法尻まで）。
   * 区間中心 y は法面の中間の高さで、配置 y は横位置で線形に下げる
   */
  dropY?: number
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
  /** K12: 配置の文脈（色付けと上限の振り分け用。G10 分は planting） */
  context: ShrubContext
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
  context: ShrubContext = 'planting',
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
    // 緑マス（K12）は G10 分より上限で残りにくくする（別上限だが同点対策）
    priority: (context === 'planting' ? 0.25 : 0.4) +
      shrubHash01(seed, 32, slot) * (context === 'planting' ? 0.75 : 0.6),
    tintSeed: shrubHash01(seed, 33, slot),
    sakura,
    context,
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
      context: 'planting',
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

/**
 * K12 緑マスの文脈ごとの形。step = 進行方向の間隔、rate = 置く確率、
 * grass = 立体草の割合、rMin/rMax = 半径、hMin/hMax = 高さ倍率。
 * 高架下は影で育ちにくいので疎らに・花は付けず、敷地境界は刈り込み主体、
 * 河川敷は大きく明るく、法面は草主体で斜面に沿わせる。
 */
const MASS_SHAPE: Record<
  Exclude<ShrubContext, 'planting'>,
  { step: number; rate: number; grass: number; trimmed: number; flower: number; rMin: number; rMax: number; hMin: number; hMax: number }
> = {
  embankment: { step: 2.2, rate: 0.78, grass: 0.55, trimmed: 0.05, flower: 0.08, rMin: 0.42, rMax: 0.78, hMin: 0.55, hMax: 0.95 },
  viaduct: { step: 2.6, rate: 0.42, grass: 0.3, trimmed: 0.1, flower: 0, rMin: 0.38, rMax: 0.62, hMin: 0.6, hMax: 1.0 },
  boundary: { step: 1.8, rate: 0.85, grass: 0.12, trimmed: 0.62, flower: 0.16, rMin: 0.36, rMax: 0.55, hMin: 0.85, hMax: 1.25 },
  riverside: { step: 2.0, rate: 0.8, grass: 0.5, trimmed: 0.02, flower: 0.1, rMin: 0.45, rMax: 0.85, hMin: 0.6, hMax: 1.05 },
}

const MASS_SALT: Record<Exclude<ShrubContext, 'planting'>, number> = {
  embankment: 61, viaduct: 62, boundary: 63, riverside: 64,
}

/**
 * K12: 文脈つき区間に緑マスを置く。保証は2つ:
 * (1) clearDist - lateralRadius >= SHRUB_EDGE_MARGIN（車道/桁の縁へ食い込まない）
 * (2) 横方向の張り出しが区間の幅の内側に収まる（供給側が確かめた範囲の外へ出ない）
 * 縦方向も区間の端から張り出し分だけ内側に収める。収まらない半径は
 * 縮め、SHRUB_MIN_RADIUS 未満になる所では置かない。
 */
function planGreenMassStrip(
  ctx: Ctx,
  s: ShrubStripInput,
  context: Exclude<ShrubContext, 'planting'>,
): void {
  const dir = unit(s.dirX, s.dirZ)
  if (!dir || !(s.length > 3) || !(s.width > 0.5)) return
  const out = unit(s.outX, s.outZ) ?? { x: -dir.z, z: dir.x }
  const seed = s.seed ?? coordSeed(s.x, s.z, MASS_SALT[context])
  const clear = finite(s.clear, s.width / 2)
  const dirYaw = Math.atan2(-dir.z, dir.x)
  const half = s.length / 2
  const shape = MASS_SHAPE[context]
  const dropY = context === 'embankment' ? clamp(finite(s.dropY, 0), 0, 8) : 0

  const n = Math.floor((s.length - 2) / shape.step)
  for (let i = 0; i <= n; i++) {
    const slot = i
    if (shrubHash01(seed, 71, slot) > shape.rate) continue
    const along = -half + 1 + i * shape.step + (shrubHash01(seed, 72, slot) - 0.5) * shape.step * 0.45
    let r = shape.rMin + shrubHash01(seed, 73, slot) * (shape.rMax - shape.rMin)
    // 区間の幅に収まる半径まで縮める（両側に少し余白）
    r = Math.min(r, s.width / 2 - 0.06)
    if (r < SHRUB_MIN_RADIUS) continue
    // 横位置: 幅の内側に収め、かつ車道/桁の縁から半径+余白を確保する
    const latRoom = Math.max(0, s.width / 2 - r - 0.04)
    let lat = (shrubHash01(seed, 74, slot) * 2 - 1) * latRoom
    const needLat = r + SHRUB_EDGE_MARGIN - clear
    if (lat < needLat) lat = needLat
    if (lat > latRoom) continue // 寄せると区間の外へ出るなら置かない
    const px = s.x + dir.x * along + out.x * lat
    const pz = s.z + dir.z * along + out.z * lat
    if (s.avoid?.some((a) => Math.hypot(a.x - px, a.z - pz) < 1.1)) continue
    const u = shrubHash01(seed, 75, slot)
    const kind: ShrubKind =
      u < shape.grass ? 'grass'
      : u < shape.grass + shape.trimmed ? 'trimmed'
      : u < shape.grass + shape.trimmed + shape.flower ? 'flower'
      : 'round'
    // 縦方向の張り出し（刈り込みは長い）も区間の端の内側に収める
    const longHalf = r * (kind === 'trimmed' ? 1.9 : 1)
    if (Math.abs(along) > half - longHalf - 0.1) continue
    const yaw = kind === 'trimmed'
      ? dirYaw + (shrubHash01(seed, 76, slot) - 0.5) * 0.1
      : shrubHash01(seed, 76, slot) * Math.PI * 2
    // 法面は横位置で高さを下げる（中心 y は法面の中間。少し沈めて浮きを防ぐ）
    const y = s.y - (dropY * lat) / s.width - 0.04
    pushShrub(
      ctx, kind, px, y, pz, yaw, r,
      shape.hMin + shrubHash01(seed, 77, slot) * (shape.hMax - shape.hMin),
      clear + lat, seed, 400 + slot, false, context,
    )
  }
}

function planStrip(ctx: Ctx, s: ShrubStripInput): void {
  if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z)) return
  if (s.context && s.context !== 'planting') {
    planGreenMassStrip(ctx, s, s.context)
    return
  }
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
        context: 'planting',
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
  /** 200mタイル1枚あたりの配置上限（土・低木の合計。G10 分） */
  capPerTile: number
  /** K12 緑マスのタイル上限（G10 分とは別枠。街路樹の足元を押し出さない） */
  massCapPerTile: number
}

/**
 * G10 は中画質以上だけ（低画質・LITE では丸ごと出さない）。
 * 既存の植え込みは低画質でも treeDensity 0.1 で僅かに出るが、
 * G10 は「間を埋める」追加分なので低画質では切って負荷を増やさない。
 */
export function shrubGate(level: ShrubQualityLevel, lite = false): ShrubGate {
  if (lite || level === 'low') return { enabled: false, density: 0, viewDist: 0, capPerTile: 0, massCapPerTile: 0 }
  switch (level) {
    case 'mid': return { enabled: true, density: 0.55, viewDist: 240, capPerTile: 200, massCapPerTile: 90 }
    case 'high': return { enabled: true, density: 0.8, viewDist: 320, capPerTile: 300, massCapPerTile: 140 }
    case 'ultra': return { enabled: true, density: 1, viewDist: 400, capPerTile: 420, massCapPerTile: 200 }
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
  // G10 分と K12 緑マスは別枠の上限で間引く（緑マスが土・寄せ植えを押し出さない）
  const byTile = new Map<string, { base: ShrubPlacement[]; mass: ShrubPlacement[] }>()
  for (const p of placements) {
    if (p.threshold > gate.density) continue
    const key = shrubTileKey(p.x, p.z)
    let entry = byTile.get(key)
    if (!entry) byTile.set(key, (entry = { base: [], mass: [] }))
    ;(p.context === 'planting' ? entry.base : entry.mass).push(p)
  }
  const out: ShrubPlacement[] = []
  const cap = (arr: ShrubPlacement[], limit: number) => {
    if (arr.length > limit) {
      arr.sort((a, b) =>
        a.priority - b.priority || a.x - b.x || a.z - b.z || a.kind.localeCompare(b.kind))
      arr.length = limit
    }
    out.push(...arr)
  }
  for (const entry of byTile.values()) {
    cap(entry.base, gate.capPerTile)
    cap(entry.mass, gate.massCapPerTile)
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
  if (kind === 'grass') {
    // 草は秋に藁色へ、冬は枯れて沈む。夏は黄緑に明るく
    const autumn = clamp(Math.min((doy - 268) / 26, (352 - doy) / 22), 0, 1)
    if (autumn > 0) { r += 0.24 * autumn; g -= 0.05 * autumn; bl -= 0.26 * autumn }
    if (doy < 55 || doy > 352) { r *= 1.02; g *= 0.9; bl *= 0.82 }
    if (doy >= 150 && doy <= 250) { r *= 1.05; g *= 1.06 }
  }
  return [r, g, bl]
}

/**
 * K12: 立体草の個体ごとの明るさ・色むら（tintSeed 0〜1 → RGB倍率）。
 * 低木（0.88〜1.08）より大きく振り、明るい黄緑〜深い緑の幅を作る。
 * 平面の土地利用の芝（natureMath.landUseVertexTint）のむらと重ねて、
 * 一様な緑の面に見えないようにする。
 */
export function grassBrightness(tintSeed: number): [number, number, number] {
  const t = clamp(finite(tintSeed, 0.5), 0, 1)
  const bright = 0.7 + t * 0.62 // 0.70〜1.32
  // 明るい個体ほど黄緑（R寄り）、暗い個体ほど深緑（B寄り）
  return [bright * (0.9 + t * 0.22), bright, bright * (1.04 - t * 0.24)]
}

/** K12: 文脈による色の寄せ（高架下は影で暗く冷たく、河川敷は明るく） */
export function contextTint(context: ShrubContext): [number, number, number] {
  switch (context) {
    case 'viaduct': return [0.72, 0.78, 0.82]
    case 'riverside': return [1.06, 1.08, 0.98]
    case 'embankment': return [1.02, 1.03, 0.96]
    default: return [1, 1, 1]
  }
}
