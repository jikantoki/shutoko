/**
 * 路面の近距離デカール（G4）の純粋計算（three.js に依存しない）。
 *
 * ひび割れ・補修パッチ・マンホール・排水桝・汚れ筋を、外部アセットなしで
 * 既存アスファルトシェーダー（asphaltShader.ts）の中に手続き生成する。
 * 別ジオメトリを重ねないため描画命令は増えず、z-fighting も起きない
 * （路面そのもののアルベド／粗さ／金属度／法線を書き換える）。
 *
 * 配置はワールド座標のセル格子＋決定的ハッシュ（asphaltCore.hash01 と
 * 同じ整数ハッシュを GLSL 側でも実装する）。カメラやタイルの出入りで
 * 位置が泳がず、同じ場所では常に同じ蓋・同じひびが出る。
 * 形状はセル内に収まる大きさに制限してあるので、隣セルを引かなくても
 * セル境界で形が切れない（1フラグメントあたり各種類1セルだけ評価）。
 *
 * ここにある定数（セル寸法・種・濡れ応答）は asphaltShader.ts が
 * import して GLSL 文字列へ埋め込むため、CPU 検証と GPU 実装でずれない。
 * 検証は tools/test-g4-road-decals.ts。
 */
import { clamp01, hash01, lerp, periodicValueNoise, smoothstep, type RoadKind } from './asphaltCore.ts'

export type DecalKind = 'manhole' | 'drain' | 'crack' | 'patch' | 'dirt'

/** 画質段階。0=低（無効）、1=中、2=高、3=最高。中以上だけ出す */
export type DecalQualityLevel = 0 | 1 | 2 | 3

export interface DecalQuality {
  enabled: boolean
  /** この距離（m）から薄くなり始める */
  fadeStartM: number
  /** この距離（m）で完全に消える（近距離タイルだけ、の実体） */
  fadeEndM: number
  /**
   * ひび・パッチ・汚れの出現密度倍率。マンホール・排水桝は実在の設備
   * なので画質で増減させない（中でも同じ場所に同じ蓋が出る）。
   */
  densityScale: number
}

export const DECAL_QUALITY: Record<DecalQualityLevel, DecalQuality> = {
  0: { enabled: false, fadeStartM: 0, fadeEndM: 0, densityScale: 0 },
  1: { enabled: true, fadeStartM: 55, fadeEndM: 95, densityScale: 0.75 },
  2: { enabled: true, fadeStartM: 85, fadeEndM: 140, densityScale: 1 },
  3: { enabled: true, fadeStartM: 120, fadeEndM: 190, densityScale: 1.1 },
}

/** 密度倍率から決まる強さ（中は少し控えめ。GLSL 側も同じ式） */
export const decalStrength = (densityScale: number): number =>
  clamp01(0.75 + 0.25 * densityScale)

/** セル寸法（m）とハッシュの種。種類ごとに互いに素な寸法にして周期を崩す */
export const DECAL_CELL: Record<DecalKind, { sizeM: number; seed: number }> = {
  manhole: { sizeM: 12, seed: 4101 },
  drain: { sizeM: 11, seed: 4207 },
  crack: { sizeM: 9, seed: 4303 },
  patch: { sizeM: 15, seed: 4409 },
  dirt: { sizeM: 12, seed: 4507 },
}

/**
 * 道路種別ごとの出現確率（1セルあたり）と強さ。
 * マンホール・排水桝は下道（一般道）中心で、首都高本線にはほぼ出さない
 * （本線の排水は既存の scupper ジオメトリが担う。点検蓋だけ稀に出る）。
 * ひび・パッチ・汚れは整備された高速で少なく、住宅街で多い。
 */
export interface DecalParams {
  manhole: number
  drain: number
  crack: number
  patch: number
  dirt: number
}

export function decalParamsForRoad(
  kind: RoadKind,
  opts: { tunnel?: boolean; bridge?: boolean } = {},
): DecalParams {
  const base: Record<RoadKind, DecalParams> = {
    motorway: { manhole: 0.04, drain: 0.06, crack: 0.35, patch: 0.55, dirt: 0.5 },
    trunk: { manhole: 0.18, drain: 0.22, crack: 0.5, patch: 0.65, dirt: 0.6 },
    primary: { manhole: 0.34, drain: 0.38, crack: 0.55, patch: 0.7, dirt: 0.65 },
    secondary: { manhole: 0.42, drain: 0.46, crack: 0.65, patch: 0.75, dirt: 0.7 },
    tertiary: { manhole: 0.48, drain: 0.5, crack: 0.75, patch: 0.8, dirt: 0.78 },
    residential: { manhole: 0.52, drain: 0.55, crack: 0.85, patch: 0.85, dirt: 0.85 },
    service: { manhole: 0.45, drain: 0.48, crack: 0.8, patch: 0.8, dirt: 0.8 },
  }
  const p = { ...base[kind] }
  // トンネル内は蓋・桝が少なく、排気の汚れ筋が強い。橋梁は蓋がほぼ無く
  // 補修境界（パッチ）が目立つ
  if (opts.tunnel) {
    p.manhole *= 0.35; p.drain *= 0.5; p.crack *= 0.6
    p.dirt = Math.min(1, p.dirt + 0.25)
  }
  if (opts.bridge) {
    p.manhole *= 0.15; p.drain *= 0.3
    p.patch = Math.min(1, p.patch + 0.15)
  }
  return p
}

/** 出現確率の上限（密度キャップ）。画質倍率を掛けてもこれを超えない */
export const DECAL_PROB_CAP = 0.95

/** 路面1km²あたりの最大個数（密度キャップの数値確認用） */
export function decalDensityCapPerKm2(kind: DecalKind, params: DecalParams, level: DecalQualityLevel): number {
  const q = DECAL_QUALITY[level]
  if (!q.enabled) return 0
  const scale = kind === 'manhole' || kind === 'drain' ? 1 : q.densityScale
  const prob = Math.min(DECAL_PROB_CAP, params[kind] * scale)
  const cell = DECAL_CELL[kind].sizeM
  return (prob / (cell * cell)) * 1_000_000
}

// ---------------------------------------------------------------- 配置

export interface DecalPlacement {
  present: boolean
  /** ワールド座標の中心（m） */
  cx: number
  cz: number
  /** 0〜1 の個体差（新しいパッチ／古いパッチ等） */
  variant: number
  /** 回転（rad） */
  rotation: number
  /** 大きさの個体差 0〜1 */
  size: number
}

/** 中心のずらし上限（m）。形状がセル内に収まる範囲に制限する */
export const DECAL_JITTER_M: Record<DecalKind, number> = {
  manhole: 4.6, drain: 4.4, crack: 0.5, patch: 3.4, dirt: 1.2,
}

/**
 * セル1個ぶんの配置（決定的）。GLSL 側も同じハッシュ・同じ式で求める。
 * presence は密度倍率込みの確率で判定する（蓋・桝は倍率なし）。
 */
export function decalPlacement(
  kind: DecalKind,
  cellX: number,
  cellZ: number,
  params: DecalParams,
  level: DecalQualityLevel,
): DecalPlacement {
  const { sizeM, seed } = DECAL_CELL[kind]
  const q = DECAL_QUALITY[level]
  const scale = kind === 'manhole' || kind === 'drain' ? 1 : q.densityScale
  const prob = Math.min(DECAL_PROB_CAP, params[kind] * scale)
  const present = q.enabled && hash01(cellX, cellZ, seed) < prob
  const jitter = DECAL_JITTER_M[kind]
  return {
    present,
    cx: (cellX + 0.5) * sizeM + (hash01(cellX, cellZ, seed + 1) - 0.5) * 2 * jitter,
    cz: (cellZ + 0.5) * sizeM + (hash01(cellX, cellZ, seed + 2) - 0.5) * 2 * jitter,
    variant: hash01(cellX, cellZ, seed + 3),
    rotation: hash01(cellX, cellZ, seed + 4) * Math.PI * 2,
    size: hash01(cellX, cellZ, seed + 5),
  }
}

// ---------------------------------------------------------------- 濡れ応答

/**
 * 種類ごとの濡れ応答。GLSL へ埋め込む単一の正。
 * - albedoMul: 乾燥時／水膜が張った時のアルベド倍率（アスファルト比）
 * - roughness: 乾燥時／水膜時の粗さ目標。蓋は濡れると少し映る
 *   （粗さ 0.58→0.24。鏡にはしない）
 * - metalness: 鋳鉄の蓋・桝だけ金属。濡れると少し上がる
 * パッチは variant で古い（明るく粗い）〜新しい（黒く滑らか）が変わるため
 * albedoMul / roughness は variant 込みの式を decalAlbedoMul 等で返す。
 */
export const DECAL_WET = {
  manhole: { albedoDry: 0.78, albedoWet: 0.62, roughDry: 0.58, roughWet: 0.24, metalDry: 0.45, metalWet: 0.62 },
  drain: { albedoDry: 0.62, albedoWet: 0.5, roughDry: 0.55, roughWet: 0.26, metalDry: 0.4, metalWet: 0.55 },
  drainSlot: { albedoDry: 0.16, albedoWet: 0.12, roughDry: 0.7, roughWet: 0.18 },
  crack: { albedoDry: 0.42, albedoWet: 0.3, roughDry: 0.95, roughWet: 0.4 },
  patchSeam: { albedoDry: 0.45, albedoWet: 0.36, roughDry: 0.6, roughWet: 0.32 },
  dirt: { albedoDry: 0.74, albedoWet: 0.56, roughDry: 0.97, roughWet: 0.55 },
  /** 水たまりの下では粗さがここへ寄る（蓋だけ少し残す） */
  puddleRoughness: 0.09,
  /** 標示（白線・黄色線）の上ではデカールをこの割合だけ抑える */
  markingSuppress: 0.92,
} as const

/** film = 水膜 0〜1（asphaltShader の aspFilm と同じ smoothstep） */
export const decalFilm = (wet: number): number => smoothstep(0.02, 0.55, clamp01(wet))

export function decalAlbedoMul(kind: DecalKind | 'drainSlot' | 'patchSeam', wet: number, variant = 0.5): number {
  const film = decalFilm(wet)
  if (kind === 'patch') {
    // 古いパッチは明るく、新しいパッチは黒い。濡れるとどちらも沈む
    return lerp(lerp(1.14, 0.6, variant), lerp(0.82, 0.48, variant), film)
  }
  const w = DECAL_WET[kind]
  return lerp(w.albedoDry, w.albedoWet, film)
}

export function decalRoughnessTarget(kind: DecalKind | 'drainSlot' | 'patchSeam', wet: number, variant = 0.5): number {
  const film = decalFilm(wet)
  if (kind === 'patch') {
    return lerp(lerp(0.92, 0.68, variant), lerp(0.5, 0.3, variant), film)
  }
  const w = DECAL_WET[kind]
  return lerp(w.roughDry, w.roughWet, film)
}

export function decalMetalness(kind: DecalKind, wet: number): number {
  if (kind !== 'manhole' && kind !== 'drain') return 0
  const w = DECAL_WET[kind]
  return lerp(w.metalDry, w.metalWet, decalFilm(wet))
}

// ---------------------------------------------------------------- 距離・標示ゲート

export interface DecalGateOptions {
  /** カメラからの距離（m） */
  distanceM: number
  level: DecalQualityLevel
  /** 標示らしさ 0〜1（白線・黄色線の上は 1 に近い） */
  marking?: number
}

/** 距離フェードと標示抑制を合わせた全体の効き 0〜1 */
export function decalGate(opts: DecalGateOptions): number {
  const q = DECAL_QUALITY[opts.level]
  if (!q.enabled) return 0
  const dist = 1 - smoothstep(q.fadeStartM, q.fadeEndM, Math.max(0, opts.distanceM))
  const marking = 1 - DECAL_WET.markingSuppress * clamp01(opts.marking ?? 0)
  return dist * marking * decalStrength(q.densityScale)
}

// ---------------------------------------------------------------- 形状サンプル（CPU鏡像）

export interface DecalSample {
  manhole: number
  /** 蓋の模様（リング・滑り止め突起）0〜1 */
  manholePattern: number
  drain: number
  drainSlot: number
  crack: number
  patch: number
  patchSeam: number
  patchVariant: number
  dirt: number
  /** 全種類を合わせた被覆 0〜1 */
  combined: number
  gate: number
  /** アルベド倍率（RGB。汚れだけ茶色寄り） */
  albedoMul: [number, number, number]
  /** 粗さ目標（デカールが無い所は null = 既存アスファルトのまま） */
  roughnessTarget: number | null
  metalness: number
  /** 法線摂動用の高さ差（蓋の縁は +, ひび・桝の溝は -） */
  height: number
}

const segDist = (
  px: number, pz: number, ax: number, az: number, bx: number, bz: number,
): number => {
  const abx = bx - ax, abz = bz - az
  const t = clamp01(((px - ax) * abx + (pz - az) * abz) / Math.max(1e-6, abx * abx + abz * abz))
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t))
}

const roundedRectSd = (x: number, z: number, hx: number, hz: number, corner: number): number => {
  const qx = Math.abs(x) - hx + corner
  const qz = Math.abs(z) - hz + corner
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - corner
}

export interface DecalSampleOptions {
  params: DecalParams
  level: DecalQualityLevel
  distanceM?: number
  marking?: number
  wet?: number
  /** 水たまりマスク 0〜1（既存 aspPuddle 相当） */
  puddle?: number
  /** 画面ピクセルの路面上の大きさ（m）。細部はこれより小さいと消す */
  footprintM?: number
  /** 車線内の轍 0〜1（轍の汚れ筋に使う） */
  rut?: number
  /** 路肩寄り度合い 0〜1（排水桝は路肩寄りで強く出る） */
  edge?: number
}

/**
 * ワールド座標1点のデカール状態（GLSL の鏡像。形状式・定数は同じで、
 * 汚れのむらだけ詳細テクスチャの代わりに値ノイズで近似する）。
 * 被覆率・密度・濡れ応答の合成検証に使う。
 */
export function sampleRoadDecals(x: number, z: number, opts: DecalSampleOptions): DecalSample {
  const gate = decalGate({
    distanceM: opts.distanceM ?? 10,
    level: opts.level,
    marking: opts.marking ?? 0,
  })
  const wet = clamp01(opts.wet ?? 0)
  const puddle = clamp01(opts.puddle ?? 0)
  const foot = Math.max(0.001, opts.footprintM ?? 0.01)
  // 細いひび・桝の溝はピクセルより細くなったら消す（モアレ防止）。
  // 蓋・パッチのような大きな形は距離フェードだけで消す
  const detailFade = 1 - smoothstep(0.05, 0.14, foot)

  const masks = { manhole: 0, manholePattern: 0, drain: 0, drainSlot: 0, crack: 0, patch: 0, patchSeam: 0, patchVariant: 0.5, dirt: 0 }
  if (gate > 0) {
    // --- 汚れ筋（細長いカプセル＋轍の黒ずみ）
    {
      const cell = DECAL_CELL.dirt
      const cx = Math.floor(x / cell.sizeM), cz = Math.floor(z / cell.sizeM)
      const p = decalPlacement('dirt', cx, cz, opts.params, opts.level)
      if (p.present) {
        const halfLen = 1.8 + 2.4 * p.size
        const halfWid = 0.22 + 0.38 * p.variant
        const dx = Math.cos(p.rotation), dz = Math.sin(p.rotation)
        const d = segDist(x, z, p.cx - dx * halfLen, p.cz - dz * halfLen, p.cx + dx * halfLen, p.cz + dz * halfLen) - halfWid
        const mottle = 0.55 + 0.45 * periodicValueNoise(x * 0.23 + 17.31, z * 0.23 + 9.17, 64, 31)
        masks.dirt = (1 - smoothstep(-0.1, 0.35, d)) * mottle
      }
      const rutDirt = clamp01(opts.rut ?? 0)
        * smoothstep(0.58, 0.85, periodicValueNoise(x * 0.11 + 4.7, z * 0.11 + 2.3, 64, 37))
        * opts.params.dirt * 0.7
      masks.dirt = Math.max(masks.dirt, rutDirt)
    }
    // --- 補修パッチ（角丸矩形＋縁のタール継ぎ目）
    {
      const cell = DECAL_CELL.patch
      const cx = Math.floor(x / cell.sizeM), cz = Math.floor(z / cell.sizeM)
      const p = decalPlacement('patch', cx, cz, opts.params, opts.level)
      if (p.present) {
        const hx = 0.9 + 1.5 * p.size
        const hz = 0.6 + 0.9 * p.variant
        const lx = x - p.cx, lz = z - p.cz
        const c = Math.cos(-p.rotation), s = Math.sin(-p.rotation)
        const sd = roundedRectSd(lx * c - lz * s, lx * s + lz * c, hx, hz, 0.18)
        masks.patch = 1 - smoothstep(-0.03, 0.03, sd)
        masks.patchSeam = (1 - smoothstep(0.02, 0.09, Math.abs(sd + 0.045))) * masks.patch
        masks.patchVariant = p.variant
      }
    }
    // --- ひび割れ（折れ線＋枝。個体によって平行な副ひび＝ワニ皮状の入口）
    {
      const cell = DECAL_CELL.crack
      const cx = Math.floor(x / cell.sizeM), cz = Math.floor(z / cell.sizeM)
      const p = decalPlacement('crack', cx, cz, opts.params, opts.level)
      if (p.present) {
        const seed = DECAL_CELL.crack.seed
        const lens = [0, 1, 2].map((i) => 1.1 + 1.1 * hash01(cx, cz, seed + 10 + i))
        const total = lens[0] + lens[1] + lens[2]
        let ang = p.rotation
        let px = p.cx - Math.cos(ang) * total * 0.5
        let pz = p.cz - Math.sin(ang) * total * 0.5
        const pts: [number, number][] = [[px, pz]]
        for (let i = 0; i < 3; i++) {
          ang += (hash01(cx, cz, seed + 20 + i) - 0.5) * 0.9
          px += Math.cos(ang) * lens[i]
          pz += Math.sin(ang) * lens[i]
          pts.push([px, pz])
        }
        let d = Infinity
        for (let i = 0; i < 3; i++) d = Math.min(d, segDist(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]))
        // 枝ひび
        const branchAng = p.rotation + (p.variant > 0.5 ? 0.8 : -0.8)
        const branchLen = 0.7 + 0.7 * hash01(cx, cz, seed + 30)
        d = Math.min(d, segDist(x, z, pts[1][0], pts[1][1],
          pts[1][0] + Math.cos(branchAng) * branchLen, pts[1][1] + Math.sin(branchAng) * branchLen))
        // 副ひび（平行にずらした複製。ワニ皮状ひび割れの雰囲気）
        if (p.variant > 0.7) {
          const off = 0.3 + 0.3 * hash01(cx, cz, seed + 31)
          const ox = -Math.sin(p.rotation) * off, oz = Math.cos(p.rotation) * off
          for (let i = 0; i < 3; i++) {
            d = Math.min(d, segDist(x, z, pts[i][0] + ox, pts[i][1] + oz, pts[i + 1][0] + ox, pts[i + 1][1] + oz))
          }
        }
        const w = 0.016 + 0.028 * p.size
        masks.crack = (1 - smoothstep(w, w + 0.02 + foot * 0.5, d)) * detailFade
      }
    }
    // --- 排水桝（四角いグレーチング。路肩寄りで強く）
    {
      const cell = DECAL_CELL.drain
      const cx = Math.floor(x / cell.sizeM), cz = Math.floor(z / cell.sizeM)
      const p = decalPlacement('drain', cx, cz, opts.params, opts.level)
      if (p.present) {
        const half = 0.24 + 0.06 * p.size
        const rot = (p.rotation / (Math.PI * 2) - 0.5) * 0.35
        const lx0 = x - p.cx, lz0 = z - p.cz
        const c = Math.cos(-rot), s = Math.sin(-rot)
        const lx = lx0 * c - lz0 * s, lz = lx0 * s + lz0 * c
        const sd = roundedRectSd(lx, lz, half, half, 0.04)
        const edgeBoost = opts.edge === undefined ? 1 : 0.35 + 0.65 * clamp01(opts.edge)
        masks.drain = (1 - smoothstep(-0.012, 0.012, sd)) * edgeBoost
        const slotPhase = Math.abs(((lx / 0.09) % 1 + 1) % 1 - 0.5)
        const slot = smoothstep(0.16, 0.3, slotPhase) * (1 - smoothstep(half * 0.66, half * 0.78, Math.abs(lz)))
        masks.drainSlot = masks.drain * slot * detailFade
      }
    }
    // --- マンホール（鋳鉄蓋。縁リング＋同心円＋滑り止め突起）
    {
      const cell = DECAL_CELL.manhole
      const cx = Math.floor(x / cell.sizeM), cz = Math.floor(z / cell.sizeM)
      const p = decalPlacement('manhole', cx, cz, opts.params, opts.level)
      if (p.present) {
        const radius = 0.3 + 0.1 * p.size
        const lx = x - p.cx, lz = z - p.cz
        const r = Math.hypot(lx, lz)
        masks.manhole = 1 - smoothstep(radius - 0.015, radius + 0.015, r)
        const ring = 0.5 + 0.5 * Math.sin(r * 90 + p.variant * 6.283)
        const ang = Math.atan2(lz, lx)
        const segRaw = (ang / (Math.PI * 2)) * 18 + p.variant
        const seg = ((segRaw % 1) + 1) % 1
        const blocks = (seg > 0.5 ? 1 : 0)
          * smoothstep(radius * 0.5, radius * 0.58, r)
          * (1 - smoothstep(radius * 0.78, radius * 0.86, r))
        masks.manholePattern = clamp01(ring * 0.45 + blocks * 0.55) * masks.manhole
      }
    }
  }

  // ゲート適用（距離・標示・画質）。配置そのものは距離で変えない
  const g = gate
  const m = {
    manhole: masks.manhole * g,
    manholePattern: masks.manholePattern * g,
    drain: masks.drain * g,
    drainSlot: masks.drainSlot * g,
    crack: masks.crack * g,
    patch: masks.patch * g,
    patchSeam: masks.patchSeam * g,
    dirt: masks.dirt * g * 0.85,
  }

  // アルベド: 汚れ→パッチ→ひび→桝→蓋の順に重ねる（設備が一番上）
  let albedo: [number, number, number] = [1, 1, 1]
  const blendMul = (mul: number, amount: number, tint: [number, number, number] = [1, 1, 1]) => {
    const a = clamp01(amount)
    albedo = [
      albedo[0] * lerp(1, mul * tint[0], a),
      albedo[1] * lerp(1, mul * tint[1], a),
      albedo[2] * lerp(1, mul * tint[2], a),
    ]
  }
  blendMul(decalAlbedoMul('dirt', wet), m.dirt * 0.8, [1.04, 0.99, 0.88])
  blendMul(decalAlbedoMul('patch', wet, masks.patchVariant), m.patch * 0.9)
  blendMul(decalAlbedoMul('patchSeam', wet), m.patchSeam * 0.85)
  blendMul(decalAlbedoMul('crack', wet), m.crack * 0.9)
  blendMul(decalAlbedoMul('drain', wet), m.drain * 0.92, [0.96, 0.99, 1.05])
  blendMul(decalAlbedoMul('drainSlot', wet), m.drainSlot * 0.95)
  blendMul(decalAlbedoMul('manhole', wet) * (0.85 + 0.35 * masks.manholePattern), m.manhole * 0.94, [0.95, 0.99, 1.07])
  // 水たまりの下ではさらに沈む（既存の濡れ黒化と二重にならない程度）
  const puddleDarken = 1 - 0.18 * puddle * Math.max(m.manhole, m.drain, m.patch, m.crack, m.dirt)
  albedo = [albedo[0] * puddleDarken, albedo[1] * puddleDarken, albedo[2] * puddleDarken]

  // 粗さ・金属度: 同じ順序で目標へ寄せる。水たまりは最後に効くが
  // 蓋だけは水面から少し出ている想定で寄せ幅を弱める
  let roughness: number | null = null
  let metalness = 0
  const blendRough = (target: number, amount: number) => {
    roughness = roughness === null ? lerp(0.92, target, clamp01(amount)) : lerp(roughness, target, clamp01(amount))
  }
  if (m.dirt > 0.003) blendRough(decalRoughnessTarget('dirt', wet), m.dirt * 0.7)
  if (m.patch > 0.003) blendRough(decalRoughnessTarget('patch', wet, masks.patchVariant), m.patch * 0.85)
  if (m.patchSeam > 0.003) blendRough(decalRoughnessTarget('patchSeam', wet), m.patchSeam * 0.8)
  if (m.crack > 0.003) blendRough(decalRoughnessTarget('crack', wet), m.crack * 0.8)
  if (m.drain > 0.003) {
    blendRough(decalRoughnessTarget('drain', wet), m.drain * 0.9)
    metalness = lerp(metalness, decalMetalness('drain', wet), m.drain * 0.9)
  }
  if (m.drainSlot > 0.003) blendRough(decalRoughnessTarget('drainSlot', wet), m.drainSlot * 0.9)
  if (m.manhole > 0.003) {
    blendRough(decalRoughnessTarget('manhole', wet) + 0.06 * masks.manholePattern, m.manhole * 0.92)
    metalness = lerp(metalness, decalMetalness('manhole', wet), m.manhole * 0.92)
  }
  if (roughness !== null && puddle > 0) {
    const combined0 = Math.max(m.manhole, m.drain, m.patch, m.crack, m.dirt)
    roughness = lerp(roughness, DECAL_WET.puddleRoughness, puddle * combined0 * 0.55 * (1 - m.manhole * 0.45))
  }

  const combined = clamp01(1
    - (1 - m.manhole) * (1 - m.drain) * (1 - m.crack) * (1 - m.patch) * (1 - m.dirt))
  const height = (m.crack * -0.5 + m.patchSeam * -0.35 + m.drainSlot * -0.55
    + m.manholePattern * 0.22 - m.manhole * 0.1 + m.dirt * 0.02)

  return {
    manhole: m.manhole,
    manholePattern: m.manholePattern,
    drain: m.drain,
    drainSlot: m.drainSlot,
    crack: m.crack,
    patch: m.patch,
    patchSeam: m.patchSeam,
    patchVariant: masks.patchVariant,
    dirt: m.dirt,
    combined,
    gate: g,
    albedoMul: albedo,
    roughnessTarget: roughness,
    metalness,
    height,
  }
}
