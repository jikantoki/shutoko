/**
 * 送電鉄塔・送電線（K9、2026-12-26）の配置計画。Three.js 非依存の純粋計算
 * （tools/test-k9k10-power-logistics.ts から直接検証できる。描画は
 * PowerLines.ts）。
 *
 * データの出所と現状（正直な前提）:
 * - OSM の power=tower/line/minor_line は tools/osm/extract_extras.py が
 *   既に抽出しており、extras/power.json（大きければ power-01.json 等）に
 *   {items:[{id,t,k,x,z,pts?,tags?}]} 形式で出る（tower は ENOMAIN 生成分で
 *   140件。tags には height / voltage / cables が残る）。
 * - ただしクライアントはこれまで power を一切読んでおらず、1kmタイル化
 *   （extras/power-tiles/）もされていなかった。つまり bollard（K8）と
 *   同じく「抽出はあるがクライアントデータには届いていない」状態だった。
 *   K9 で tools/osm/tile_points.py に power のタイル化を足し、ここで読む。
 *   長い送電線は代表点（頂点平均）で1タイルへ入れると端が欠けるため、
 *   タイル化の段階で線をタイル境界で切って各タイルへ入れる。
 * - タイルが無い環境（未生成・古いデータパック）では何も出さない。
 *   全域JSONの一括読み込みへは落とさない（近傍タイルだけ読む方針）。
 *   再生成（データのある環境で）:
 *     python3 tools/osm/tile_points.py apps/client/public/data/extras
 *   （extras フォルダ渡しで bus / barrier / power をタイル化する。
 *    power*.json 自体が無い場合だけ先に
 *    python3 tools/osm/extract_extras.py apps/client/public/data/extras --only power）
 *
 * 導体の張り方: 線（power=line/minor_line）の折れ線へ、近傍（25m以内）の
 * 鉄塔を弧長順に射影して支持点にし、連続する鉄塔間を1径間として
 * 弛度（サグ）付きで張る。抽出時の1.5m簡略化で一直線上の鉄塔頂点は
 * 線の頂点から落ちているため、線の頂点だけを支持点にすると径間が
 * 不自然に長くなる。鉄塔が近くに無い線（minor_line の電柱は抽出対象外）
 * は線の頂点を支持点にし、長い区間は仮想支持点で割る。
 * 高さは height タグ優先、無ければ電圧からの推定（実測ではない）。
 *
 * 配置は座標・id 由来の決定的な計算だけで決まる（到着順に依らない）。
 * タイル上限の選別用 priority（電圧が高いほど優先）は配置に焼き込み、
 * 描画側が画質ゲートで間引く（barrierPlan.ts と同じ方式）。
 */

export type PowerQualityLevel = 'low' | 'mid' | 'high' | 'ultra'

/** extras/power*.json の1件（extract_extras.py の出力形式） */
export interface PowerItem {
  id?: number
  t?: string
  k?: string
  x?: number
  z?: number
  /** 線の外形 [x,z,x,z,...]（1.5m簡略化済み） */
  pts?: number[]
  lines?: number[][]
  tags?: Record<string, string>
}

export interface PowerTower {
  x: number
  z: number
  /** 鉄塔高さ m（height タグ、無ければ電圧からの推定） */
  height: number
  /** 電圧 V（不明は 0） */
  voltage: number
  /** 腕金の片側長 m */
  armHalf: number
  /** 腕金の向き（単位ベクトル。線方向と直交） */
  armDx: number
  armDz: number
  /** 回線数（1 or 2。腕金の段数・導体本数に使う） */
  circuits: 1 | 2
  /** タイル上限の選別用（小さいほど優先。高電圧優先） */
  priority: number
  srcId: number
}

/** 導体1本の支持点（地面からの高さつき） */
export interface ConductorEnd {
  x: number
  z: number
  /** 地面からの取付高さ m */
  h: number
}

export interface PowerSpan {
  /** 径間の両端（支持点の中心。導体は腕金方向へずらして張る） */
  a: ConductorEnd
  b: ConductorEnd
  /** 腕金方向（単位ベクトル。径間方向と直交） */
  armDx: number
  armDz: number
  /** 腕金片側長 m */
  armHalf: number
  circuits: 1 | 2
  minor: boolean
  /** 径間長 m */
  len: number
  /** 中央の弛度 m */
  sag: number
  voltage: number
  priority: number
  srcId: number
}

export interface PowerPlan {
  towers: PowerTower[]
  spans: PowerSpan[]
}

export interface PowerGate {
  enabled: boolean
  viewDist: number
  /** 内部タイル（POWER_TILE m）あたりの鉄塔上限 */
  towerCapPerTile: number
  /** 内部タイルあたりの径間上限 */
  spanCapPerTile: number
}

/** 描画側の内部タイル辺長 m（鉄塔は遠くから見えるので barrier より大きい） */
export const POWER_TILE = 500
/** 鉄塔を線の支持点とみなす線からの距離 m */
export const TOWER_SNAP_DIST = 25
/** これより長い径間は仮想支持点で割る m */
export const MAX_SPAN = 420

export function powerGate(level: PowerQualityLevel, lite = false): PowerGate {
  if (lite || level === 'low') {
    return { enabled: false, viewDist: 0, towerCapPerTile: 0, spanCapPerTile: 0 }
  }
  switch (level) {
    case 'mid': return { enabled: true, viewDist: 900, towerCapPerTile: 24, spanCapPerTile: 40 }
    case 'high': return { enabled: true, viewDist: 1300, towerCapPerTile: 40, spanCapPerTile: 64 }
    case 'ultra': return { enabled: true, viewDist: 1700, towerCapPerTile: 64, spanCapPerTile: 96 }
  }
}

/** カスタム画質用: treeDensity からゲートを決める（barrierGateForDensity と同じ境界） */
export function powerGateForDensity(treeDensity: number, lite = false): PowerGate {
  if (lite || !(treeDensity >= 0.25)) return powerGate('low')
  if (treeDensity < 0.55) return powerGate('mid')
  if (treeDensity < 0.85) return powerGate('high')
  return powerGate('ultra')
}

export function powerTileKey(x: number, z: number): string {
  return `${Math.floor(x / POWER_TILE)}_${Math.floor(z / POWER_TILE)}`
}

function hash01(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c, 1274126177)) | 0
  h = Math.imul(h ^ (h >>> 13), 1103515245)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** voltage タグ（"154000" / "154000;66000" 等）→ 最大電圧 V。不明は 0 */
export function parseVoltage(tags: Record<string, string> | undefined): number {
  const raw = tags?.voltage
  if (!raw) return 0
  let best = 0
  for (const part of raw.split(/[;,/]/)) {
    const v = Number.parseFloat(part.trim())
    if (Number.isFinite(v) && v > best) best = v
  }
  return best
}

/** 電圧からの鉄塔高さ推定 m（実測ではない。height タグが無い場合だけ） */
export function towerHeightForVoltage(voltage: number, minor = false): number {
  if (minor) return 16
  if (voltage >= 500_000) return 72
  if (voltage >= 275_000) return 56
  if (voltage >= 154_000) return 46
  if (voltage >= 66_000) return 36
  if (voltage >= 22_000) return 28
  return 34
}

/** 電圧からの腕金片側長 m */
export function armHalfForVoltage(voltage: number, minor = false): number {
  if (minor) return 1.5
  if (voltage >= 500_000) return 10
  if (voltage >= 275_000) return 7.5
  if (voltage >= 154_000) return 6
  if (voltage >= 66_000) return 4.5
  return 4
}

function parseHeight(tags: Record<string, string> | undefined, voltage: number): number {
  const raw = tags?.height ? Number.parseFloat(tags.height) : Number.NaN
  if (Number.isFinite(raw) && raw > 0) return Math.min(95, Math.max(10, raw))
  return towerHeightForVoltage(voltage)
}

/** cables タグ（導体総数）→ 回線数。6本以上は2回線 */
function circuitsOf(tags: Record<string, string> | undefined, minor: boolean): 1 | 2 {
  if (minor) return 1
  const raw = tags?.cables ? Number.parseInt(tags.cables, 10) : Number.NaN
  if (Number.isFinite(raw)) return raw >= 6 ? 2 : 1
  return 2
}

function cleanLine(flat: unknown): Array<[number, number]> {
  if (!Array.isArray(flat)) return []
  const pts: Array<[number, number]> = []
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const x = flat[i]
    const z = flat[i + 1]
    if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) continue
    const last = pts[pts.length - 1]
    if (last && Math.hypot(x - last[0], z - last[1]) < 0.5) continue
    pts.push([x, z])
  }
  return pts
}

interface RawLine {
  pts: Array<[number, number]>
  minor: boolean
  voltage: number
  circuits: 1 | 2
  srcId: number
}

interface Support {
  /** 線上の弧長 m */
  s: number
  x: number
  z: number
  /** 支持高さ m（鉄塔高さ、または仮想支持点の推定高さ） */
  h: number
  tower: PowerTower | null
}

/** 折れ線への射影（弧長と距離）。線が空なら null */
function projectOnLine(
  pts: Array<[number, number]>,
  cum: number[],
  x: number,
  z: number,
): { s: number; dist: number; dx: number; dz: number } | null {
  let best: { s: number; dist: number; dx: number; dz: number } | null = null
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i]
    const [bx, bz] = pts[i + 1]
    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    if (len2 < 1e-6) continue
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2))
    const px = ax + dx * t
    const pz = az + dz * t
    const dist = Math.hypot(x - px, z - pz)
    if (!best || dist < best.dist) {
      const len = Math.sqrt(len2)
      best = { s: cum[i] + len * t, dist, dx: dx / len, dz: dz / len }
    }
  }
  return best
}

function pointAtS(pts: Array<[number, number]>, cum: number[], s: number): [number, number] {
  const total = cum[cum.length - 1]
  const target = Math.max(0, Math.min(total, s))
  for (let i = 0; i + 1 < pts.length; i++) {
    if (target <= cum[i + 1] || i + 2 === pts.length) {
      const len = cum[i + 1] - cum[i]
      const t = len > 1e-6 ? (target - cum[i]) / len : 0
      return [
        pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
        pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
      ]
    }
  }
  return pts[pts.length - 1]
}

/** 径間の弛度 m（径間長の約2.5%。短い径間でも少し垂れる） */
export function spanSag(len: number, minor = false): number {
  return Math.min(minor ? 3 : 10, Math.max(0.5, len * 0.025))
}

/**
 * 導体の取付位置（腕金方向オフセットと支持高さに対する比）。
 * 2回線は両側3段、1回線は片側3段、minor_line は上部に3本横並び。
 * あわせて架空地線（頂部中央）を1本足す。
 */
export function conductorOffsets(
  armHalf: number,
  circuits: 1 | 2,
  minor: boolean,
): Array<{ off: number; hRatio: number }> {
  if (minor) {
    return [
      { off: -armHalf, hRatio: 0.96 },
      { off: 0, hRatio: 1 },
      { off: armHalf, hRatio: 0.96 },
    ]
  }
  const out: Array<{ off: number; hRatio: number }> = [{ off: 0, hRatio: 1.02 }]
  const sides = circuits === 2 ? [-1, 1] : [1]
  for (const side of sides) {
    for (const hRatio of [0.97, 0.89, 0.81]) out.push({ off: side * armHalf, hRatio })
  }
  return out
}

/**
 * 導体1本の弛み曲線上の点（t=0..1）。y は地面からの高さで、
 * 両端の取付高さを線形補間して放物線の弛度を引く。
 */
export function conductorPoint(
  a: ConductorEnd,
  b: ConductorEnd,
  sag: number,
  t: number,
): { x: number; y: number; z: number } {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.h + (b.h - a.h) * t - sag * 4 * t * (1 - t),
    z: a.z + (b.z - a.z) * t,
  }
}

/**
 * extras の items（または {items} 形式そのもの、null/undefined/壊れた形）を
 * 鉄塔と径間の配置へ変換する。データが無い・空・壊れている場合は空
 * （例外を投げない＝不在フォールバック）。
 */
export function planPower(raw: unknown): PowerPlan {
  const items: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : []
  const towers: PowerTower[] = []
  const heightFromTag = new Set<PowerTower>()
  const towerKeys = new Set<string>()
  const lines: RawLine[] = []
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as PowerItem
    const srcId = typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : 0
    if (item.k === 'tower') {
      const x = item.x
      const z = item.z
      if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) continue
      const key = `${Math.round(x / 2)}_${Math.round(z / 2)}`
      if (towerKeys.has(key)) continue
      towerKeys.add(key)
      const voltage = parseVoltage(item.tags)
      const tower: PowerTower = {
        x,
        z,
        height: parseHeight(item.tags, voltage),
        voltage,
        armHalf: armHalfForVoltage(voltage),
        armDx: 1,
        armDz: 0,
        circuits: circuitsOf(item.tags, false),
        priority: -voltage + hash01(Math.round(x), Math.round(z), 9101 + (srcId % 100003)) * 1000,
        srcId,
      }
      if (item.tags?.height && Number.parseFloat(item.tags.height) > 0) heightFromTag.add(tower)
      towers.push(tower)
    } else if (item.k === 'line' || item.k === 'minor_line') {
      const minor = item.k === 'minor_line'
      const voltage = parseVoltage(item.tags)
      const polylines = [cleanLine(item.pts), ...(Array.isArray(item.lines) ? item.lines.map(cleanLine) : [])]
      for (const pts of polylines) {
        if (pts.length < 2) continue
        lines.push({ pts, minor, voltage, circuits: circuitsOf(item.tags, minor), srcId })
      }
    }
    // substation / plant / generator / mast 等は対象外（建物・施設側と二重になる）
  }

  const spans: PowerSpan[] = []
  // 鉄塔の腕金向きは最寄りの線方向から決める（線が無ければ決定的な角度）
  const towerDir = new Map<PowerTower, { dx: number; dz: number; dist: number }>()
  for (const line of lines) {
    const cum = [0]
    for (let i = 0; i + 1 < line.pts.length; i++) {
      cum.push(cum[i] + Math.hypot(line.pts[i + 1][0] - line.pts[i][0], line.pts[i + 1][1] - line.pts[i][1]))
    }
    const total = cum[cum.length - 1]
    if (total < 5) continue
    const supports: Support[] = []
    if (!line.minor) {
      for (const tower of towers) {
        const proj = projectOnLine(line.pts, cum, tower.x, tower.z)
        if (!proj || proj.dist > TOWER_SNAP_DIST) continue
        supports.push({ s: proj.s, x: tower.x, z: tower.z, h: tower.height, tower })
        const prev = towerDir.get(tower)
        if (!prev || proj.dist < prev.dist) {
          towerDir.set(tower, { dx: proj.dx, dz: proj.dz, dist: proj.dist })
        }
        // 線の電圧が分かれば鉄塔側の腕金・回線も線へ寄せる
        if (line.voltage > tower.voltage) {
          tower.voltage = line.voltage
          tower.armHalf = armHalfForVoltage(line.voltage)
          if (!heightFromTag.has(tower)) tower.height = towerHeightForVoltage(line.voltage)
          tower.priority = -line.voltage + (tower.priority % 1000)
        }
        if (line.circuits === 2) tower.circuits = 2
      }
    }
    // 線の両端は仮想支持点（タイル境界で切れた線の端・変電所への引き込み等）
    const virtualH = towerHeightForVoltage(line.voltage, line.minor)
    const [sx, sz] = line.pts[0]
    const [ex, ez] = line.pts[line.pts.length - 1]
    supports.push({ s: 0, x: sx, z: sz, h: virtualH, tower: null })
    supports.push({ s: total, x: ex, z: ez, h: virtualH, tower: null })
    supports.sort((a, b) => a.s - b.s)
    // 近すぎる支持点（10m未満）は鉄塔を優先してまとめる
    const merged: Support[] = []
    for (const sup of supports) {
      const last = merged[merged.length - 1]
      if (last && sup.s - last.s < 10) {
        if (sup.tower && !last.tower) merged[merged.length - 1] = sup
        continue
      }
      merged.push(sup)
    }
    for (let i = 0; i + 1 < merged.length; i++) {
      const a = merged[i]
      const b = merged[i + 1]
      const spanLen = b.s - a.s
      if (spanLen < 8) continue
      // 長すぎる径間は仮想支持点で割る（鉄塔の無い区間・簡略化で頂点が落ちた区間）
      const pieces = Math.max(1, Math.ceil(spanLen / MAX_SPAN))
      let prev: Support = a
      for (let p = 1; p <= pieces; p++) {
        const cur: Support =
          p === pieces
            ? b
            : (() => {
                const s = a.s + (spanLen * p) / pieces
                const [x, z] = pointAtS(line.pts, cum, s)
                return { s, x, z, h: a.h + (b.h - a.h) * (p / pieces), tower: null }
              })()
        const len = Math.hypot(cur.x - prev.x, cur.z - prev.z)
        if (len >= 8) {
          const dx = (cur.x - prev.x) / len
          const dz = (cur.z - prev.z) / len
          spans.push({
            a: { x: prev.x, z: prev.z, h: prev.h },
            b: { x: cur.x, z: cur.z, h: cur.h },
            armDx: -dz,
            armDz: dx,
            armHalf: armHalfForVoltage(line.voltage, line.minor),
            circuits: line.circuits,
            minor: line.minor,
            len,
            sag: spanSag(len, line.minor),
            voltage: line.voltage,
            priority:
              -line.voltage +
              hash01(Math.round(prev.x), Math.round(prev.z), 9202 + (line.srcId % 100003)) * 1000,
            srcId: line.srcId,
          })
        }
        prev = cur
      }
    }
  }

  for (const tower of towers) {
    const dir = towerDir.get(tower)
    if (dir) {
      tower.armDx = -dir.dz
      tower.armDz = dir.dx
    } else {
      const ang = hash01(Math.round(tower.x), Math.round(tower.z), 9303) * Math.PI
      tower.armDx = Math.cos(ang)
      tower.armDz = Math.sin(ang)
    }
  }
  return { towers, spans }
}

/**
 * 内部タイル1枚分の鉄塔・径間を画質ゲートで間引く（上限超過分は
 * 高電圧優先で残す。入力順に依らず決定的）。
 */
export function filterPowerByGate(
  towers: PowerTower[],
  spans: PowerSpan[],
  gate: PowerGate,
): PowerPlan {
  if (!gate.enabled) return { towers: [], spans: [] }
  const byPriority = <T extends { priority: number }>(list: T[], cap: number): T[] =>
    list.length <= cap ? list : [...list].sort((a, b) => a.priority - b.priority).slice(0, cap)
  return {
    towers: byPriority(towers, gate.towerCapPerTile),
    spans: byPriority(spans, gate.spanCapPerTile),
  }
}
