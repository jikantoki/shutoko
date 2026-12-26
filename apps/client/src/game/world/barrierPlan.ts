/**
 * 生垣・フェンス・門（G8、2026-12-26）の配置計画。Three.js 非依存の純粋計算
 * （tools/test-barriers-g8.ts から直接検証できる。描画は Barriers.ts）。
 *
 * データの出所と現状（正直な前提）:
 * - OSM の barrier=* は tools/osm/extract_extras.py が既に抽出しており、
 *   extras/barrier.json（大きければ barrier-01.json 等）に
 *   {items:[{id,t,k,x,z,pts?,lines?,tags?}]} 形式で出る。k は
 *   guard_rail/hedge/fence/wall/retaining_wall/bollard/gate。
 *   docs/world.md の見送り集計では barrier=* 15,446件
 *   （hedge 2,311・fence 1,786・gate 1,396 等）。
 * - ただしクライアントはこれまで barrier を一切読んでおらず、1kmタイル化
 *   （extras/barrier-tiles/）もされていなかった。つまり「抽出はあるが
 *   クライアントデータには届いていない」状態だった。G8 で
 *   tools/osm/tile_points.py に barrier のタイル化を足し、ここで読む。
 * - タイルが無い環境（未生成・古いデータパック）では何も出さない。
 *   全域JSONの一括読み込みへは落とさない（近傍タイルだけ読む方針）。
 *   生成コマンドは Barriers.ts の冒頭コメント参照。
 *
 * 対象は hedge / fence / gate（G8）と bollard（K8、2026-12-26）の4種。
 * wall・retaining_wall は建物・地形側の擁壁と二重になりやすく、guard_rail は
 * 道路側で既に描いているため対象外（タイル化の段階でも落とす）。bollard は
 * 点だが実在位置の車止めで、近距離・中画質以上・別上限でだけ描く（K8）。
 * なお ENOMAIN 生成済み barrier-tiles/ は bollard を落とした旧タイル化の
 * 産物なので、bollard を出すには tile_points.py の再実行が要る
 * （barrier*.json 自体には bollard が入っているため抽出の再実行は不要。
 * 旧タイルのままでは bollard が単に0件になるだけでエラーにはならない）。
 *
 * 車道への食い込み防止: 配置はデータの線分そのものの上に中心を置き、
 * 線から横へは広げない（厚みは線を中心に hedge 0.6m / fence 0.08m 程度）。
 * 点だけの hedge/fence は線が分からないので置かない（勝手に線を引かない）。
 * 点の gate は向きが決まる場合だけ置く（tags.direction、または呼び出し側が
 * 渡す最寄り道路方向）。向き不明の門を適当な角度で置くと車道を塞ぎうる。
 *
 * 配置は座標・id 由来の決定的ハッシュだけで決まる（到着順に依らない）。
 * 密度（threshold）とタイル上限（priority）は配置に焼き込み、描画側が
 * 画質ゲートで間引く（shrubPlan.ts と同じ方式）。
 */

export type BarrierKind = 'hedge' | 'fence' | 'gate' | 'bollard'
export type BarrierQualityLevel = 'low' | 'mid' | 'high' | 'ultra'

/** extras/barrier*.json の1件（extract_extras.py の出力形式） */
export interface BarrierItem {
  id?: number
  t?: string
  k?: string
  x?: number
  z?: number
  /** 線・面の外形 [x,z,x,z,...]（1.5m簡略化済み） */
  pts?: number[]
  /** relation の構成線 */
  lines?: number[][]
  /** relation の構成点 [x,z,x,z,...]（bollard の列など） */
  stops?: number[]
  tags?: Record<string, string>
}

/** 描画1単位（線分1区間、または門1つ） */
export interface BarrierSegment {
  kind: BarrierKind
  /** 中心 */
  x: number
  z: number
  /** 区間の向き（単位ベクトル）。門は扉の長辺方向 */
  dx: number
  dz: number
  /** 区間の長さ m（門は扉幅） */
  len: number
  /** 高さ m */
  height: number
  /** fence の見た目: mesh=金網、wood=板塀、metal=金属板 */
  variant: 'mesh' | 'wood' | 'metal' | 'hedge' | 'gate' | 'bollard'
  /** bollard の本体色（0xRRGGBB。colour タグ優先、無ければ決定的な実物寄り配色） */
  tint?: number
  /** 密度間引き用 0..1（gate 以下のとき表示） */
  threshold: number
  /** タイル上限の選別用（小さいほど優先。門は優先） */
  priority: number
  /** 由来アイテムの id（無ければ 0） */
  srcId: number
}

export interface BarrierGate {
  enabled: boolean
  density: number
  viewDist: number
  /** 内部タイル（BARRIER_TILE m）あたりの区間上限（bollard は含まない） */
  capPerTile: number
  /** bollard だけの別上限（区間上限を食わない。K8） */
  bollardCapPerTile: number
  /** bollard の表示距離 m（小さいので区間より近くだけ。K8） */
  bollardViewDist: number
}

/** 描画側の内部タイル辺長 m */
export const BARRIER_TILE = 250
/** 区間の最大長 m（これより長い辺は割る。地形への追従と上限の単位） */
export const BARRIER_MAX_SEG: Record<BarrierKind, number> = {
  hedge: 4,
  fence: 3,
  gate: 6,
  bollard: 1, // 区間分割しない（点配置）
}

export function barrierGate(level: BarrierQualityLevel, lite = false): BarrierGate {
  if (lite || level === 'low') return { enabled: false, density: 0, viewDist: 0, capPerTile: 0, bollardCapPerTile: 0, bollardViewDist: 0 }
  switch (level) {
    case 'mid': return { enabled: true, density: 0.7, viewDist: 260, capPerTile: 180, bollardCapPerTile: 60, bollardViewDist: 150 }
    case 'high': return { enabled: true, density: 0.9, viewDist: 340, capPerTile: 260, bollardCapPerTile: 90, bollardViewDist: 190 }
    case 'ultra': return { enabled: true, density: 1, viewDist: 420, capPerTile: 360, bollardCapPerTile: 120, bollardViewDist: 230 }
  }
}

/** カスタム画質用: treeDensity からゲートを決める（shrubGateForDensity と同じ境界） */
export function barrierGateForDensity(treeDensity: number, lite = false): BarrierGate {
  if (lite || !(treeDensity >= 0.25)) return barrierGate('low')
  if (treeDensity < 0.55) return barrierGate('mid')
  if (treeDensity < 0.85) return barrierGate('high')
  return barrierGate('ultra')
}

export function barrierTileKey(x: number, z: number): string {
  return `${Math.floor(x / BARRIER_TILE)}_${Math.floor(z / BARRIER_TILE)}`
}

/** OSM barrier 値 → 対象の種類。対象外（wall 等）は null */
export function barrierKindOf(k: unknown): BarrierKind | null {
  return k === 'hedge' || k === 'fence' || k === 'gate' || k === 'bollard' ? k : null
}

function hash01(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177)) | 0
  h = Math.imul(h ^ (h >>> 13), 1103515245)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function parseHeight(tags: Record<string, string> | undefined, kind: BarrierKind): number {
  const def = kind === 'hedge' ? 1.1 : kind === 'fence' ? 1.4 : kind === 'bollard' ? 0.75 : 1.6
  const raw = tags?.height ? Number.parseFloat(tags.height) : Number.NaN
  if (!Number.isFinite(raw) || raw <= 0) return def
  const [lo, hi] = kind === 'hedge' ? [0.6, 2.2] : kind === 'fence' ? [0.8, 2.4] : kind === 'bollard' ? [0.4, 1.1] : [1.2, 2.6]
  return Math.min(hi, Math.max(lo, raw))
}

function fenceVariant(tags: Record<string, string> | undefined): BarrierSegment['variant'] {
  const ft = `${tags?.fence_type ?? ''} ${tags?.material ?? ''}`.toLowerCase()
  if (/wood|timber|bamboo/.test(ft)) return 'wood'
  if (/metal|steel|aluminium|aluminum|iron/.test(ft) && !/chain|mesh|wire/.test(ft)) return 'metal'
  return 'mesh'
}

const BOLLARD_COLOURS: Record<string, number> = {
  black: 0x2b2e30, white: 0xe8e8e4, grey: 0x8a9096, gray: 0x8a9096,
  silver: 0xb9bfc4, brown: 0x5a4232, red: 0xa8322a, yellow: 0xd9a821,
  green: 0x33523c, blue: 0x2c4a72, orange: 0xc96a24,
}

/** bollard 本体色。colour/color タグ優先、無ければ実物に多い配色を決定的に割り当てる */
function bollardTint(tags: Record<string, string> | undefined, x: number, z: number, srcId: number): number {
  const raw = (tags?.colour ?? tags?.color ?? '').trim().toLowerCase()
  if (raw in BOLLARD_COLOURS) return BOLLARD_COLOURS[raw]
  const hex = /^#?([0-9a-f]{6})$/.exec(raw)
  if (hex) return Number.parseInt(hex[1], 16)
  const h = hash01(Math.round(x * 2), Math.round(z * 2), 424243 + (srcId % 100003))
  // 濃灰・黒系が主、ステンレス、茶、白の順に実物の頻度へ寄せる
  return h < 0.5 ? 0x3a3f42 : h < 0.72 ? 0x9aa2a8 : h < 0.88 ? 0x54443a : 0xdcdcd6
}

/** 有限な数値ペアだけの点列に整える（壊れた入力は落とす） */
function cleanLine(flat: unknown): Array<[number, number]> {
  if (!Array.isArray(flat)) return []
  const pts: Array<[number, number]> = []
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const x = flat[i]
    const z = flat[i + 1]
    if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) continue
    const last = pts[pts.length - 1]
    if (last && Math.hypot(x - last[0], z - last[1]) < 0.3) continue
    pts.push([x, z])
  }
  return pts
}

export interface PlanBarriersOptions {
  /**
   * 点の gate の扉方向（単位ベクトル）を返す。向きが決められなければ null
   * （その門は置かない）。tags.direction がある門では呼ばれない。
   */
  gateDirFor?: (x: number, z: number) => { dx: number; dz: number } | null
}

/**
 * extras の items（または {items} 形式そのもの、null/undefined/壊れた形）を
 * 区間配置へ変換する。データが無い・空・壊れている場合は空配列
 * （例外を投げない＝不在フォールバック）。
 */
export function planBarriers(raw: unknown, opts: PlanBarriersOptions = {}): BarrierSegment[] {
  const items: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : []
  const out: BarrierSegment[] = []
  // bollard の近接重複除去（同じ車止めが node と way 頂点で二重に来る分）
  const bollardSeen = new Set<string>()
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as BarrierItem
    const kind = barrierKindOf(item.k)
    if (!kind) continue
    const height = parseHeight(item.tags, kind)
    const variant = kind === 'fence' ? fenceVariant(item.tags) : kind
    const srcId = typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : 0

    if (kind === 'bollard') {
      // 点配置（K8）: node は代表点、way/relation は頂点・構成点そのものが
      // 車止めの位置。頂点間を補間して勝手に列を増やさない
      const points: Array<[number, number]> = []
      const mainPts = cleanLine(item.pts)
      if (mainPts.length >= 2) points.push(...mainPts)
      if (Array.isArray(item.lines)) {
        for (const l of item.lines) points.push(...cleanLine(l))
      }
      if (Array.isArray(item.stops)) {
        for (let i = 0; i + 1 < item.stops.length; i += 2) {
          const sx = item.stops[i]
          const sz = item.stops[i + 1]
          if (Number.isFinite(sx) && Number.isFinite(sz)) points.push([sx, sz])
        }
      }
      if (points.length === 0 && Number.isFinite(item.x) && Number.isFinite(item.z)) {
        points.push([item.x as number, item.z as number])
      }
      for (const [bx, bz] of points) {
        const key = `${Math.round(bx / 0.35)}_${Math.round(bz / 0.35)}`
        if (bollardSeen.has(key)) continue
        bollardSeen.add(key)
        out.push(makeSegment(kind, bx, bz, 1, 0, 0.15, height, variant, srcId,
          bollardTint(item.tags, bx, bz, srcId)))
      }
      continue
    }

    const lines: Array<Array<[number, number]>> = []
    const main = cleanLine(item.pts)
    if (main.length >= 2) lines.push(main)
    if (Array.isArray(item.lines)) {
      for (const l of item.lines) {
        const line = cleanLine(l)
        if (line.length >= 2) lines.push(line)
      }
    }

    if (lines.length === 0) {
      // 点だけ: 門だけ、向きが決まる場合に置く。hedge/fence は置かない
      if (kind !== 'gate') continue
      const x = item.x
      const z = item.z
      if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) continue
      let dir: { dx: number; dz: number } | null = null
      const dirTag = item.tags?.direction ? Number.parseFloat(item.tags.direction) : Number.NaN
      if (Number.isFinite(dirTag)) {
        // direction は門の向く方位（度、北=0・時計回り）。扉はそれに直交する
        const rad = (dirTag * Math.PI) / 180
        dir = { dx: Math.cos(rad), dz: Math.sin(rad) }
      } else if (opts.gateDirFor) {
        dir = opts.gateDirFor(x, z)
      }
      if (!dir) continue
      const n = Math.hypot(dir.dx, dir.dz)
      if (!(n > 0)) continue
      const widthRaw = item.tags?.width ? Number.parseFloat(item.tags.width) : Number.NaN
      const len = Number.isFinite(widthRaw) && widthRaw > 0 ? Math.min(6, Math.max(1, widthRaw)) : 3
      out.push(makeSegment(kind, x, z, dir.dx / n, dir.dz / n, len, height, variant, srcId))
      continue
    }

    const maxSeg = BARRIER_MAX_SEG[kind]
    for (const line of lines) {
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, az] = line[i]
        const [bx, bz] = line[i + 1]
        const edgeLen = Math.hypot(bx - ax, bz - az)
        if (edgeLen < 0.5) continue
        const dx = (bx - ax) / edgeLen
        const dz = (bz - az) / edgeLen
        const chunks = Math.max(1, Math.ceil(edgeLen / maxSeg))
        const chunkLen = edgeLen / chunks
        for (let c = 0; c < chunks; c++) {
          const t = (c + 0.5) / chunks
          out.push(makeSegment(
            kind, ax + (bx - ax) * t, az + (bz - az) * t, dx, dz,
            chunkLen, height, variant, srcId,
          ))
        }
      }
    }
  }
  return out
}

function makeSegment(
  kind: BarrierKind, x: number, z: number, dx: number, dz: number,
  len: number, height: number, variant: BarrierSegment['variant'], srcId: number,
  tint?: number,
): BarrierSegment {
  const kindCode = kind === 'hedge' ? 1 : kind === 'fence' ? 2 : kind === 'gate' ? 3 : 4
  const threshold = hash01(Math.round(x * 2), Math.round(z * 2), kindCode * 7919 + (srcId % 100003))
  const priority = kind === 'gate'
    ? -1 + hash01(Math.round(z * 2), Math.round(x * 2), kindCode * 104729) * 0.1
    : hash01(Math.round(z * 2), Math.round(x * 2), kindCode * 104729)
  return { kind, x, z, dx, dz, len, height, variant, threshold, priority, srcId, ...(tint !== undefined ? { tint } : {}) }
}

/**
 * ゲートで間引いた配置（密度 → タイル上限の順）。上限の選別は priority の
 * 小さい順（同点は座標順）で決定的。描画側のタイル構築と同じ判定を、
 * 検証用に配置配列へ直接当てられる形にしたもの。
 */
export function filterBarriersByGate(
  segments: readonly BarrierSegment[],
  gate: BarrierGate,
): BarrierSegment[] {
  if (!gate.enabled) return []
  const byTile = new Map<string, BarrierSegment[]>()
  const bollardsByTile = new Map<string, BarrierSegment[]>()
  for (const s of segments) {
    // 門と bollard は実在の点で件数が限られるため密度間引きの対象外
    // （bollard は区間上限とは別の bollardCapPerTile で抑える。K8）
    if (s.kind !== 'gate' && s.kind !== 'bollard' && s.threshold > gate.density) continue
    const key = barrierTileKey(s.x, s.z)
    const map = s.kind === 'bollard' ? bollardsByTile : byTile
    const list = map.get(key)
    if (list) list.push(s)
    else map.set(key, [s])
  }
  const out: BarrierSegment[] = []
  const capList = (list: BarrierSegment[], cap: number): void => {
    if (list.length > cap) {
      list.sort((a, b) => a.priority - b.priority || a.x - b.x || a.z - b.z)
      list.length = cap
    }
    out.push(...list)
  }
  for (const list of byTile.values()) capList(list, gate.capPerTile)
  for (const list of bollardsByTile.values()) capList(list, gate.bollardCapPerTile)
  return out
}
