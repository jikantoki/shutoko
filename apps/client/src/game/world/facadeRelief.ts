/**
 * 近距離ファサードレリーフ（G5、2026-12-26）。
 *
 * 低層建物（高さ3.2〜15m）の壁面に、庇（日よけ／入口キャノピー）・
 * 出窓・入口の段差・手すり・室外機を3Dのインスタンスで足す。
 * シェーダーの窓格子だけだと近づいたときに壁が平らに見えるため、
 * 実物でも壁から張り出す部品だけを立体化する。
 *
 * 対象は LOD2 タイル（@2 層）だけ。LOD2 の三角形から「地面に接する
 * 垂直な壁」の下辺を buildingGeometry.ts が抜き出し（向きが確かな面
 * だけ。曖昧な面は捨てる）、ここで同一直線上の辺をまとめ、建物中心と
 * 壁の位置から決まる決定的な乱数で配置する。毎フレームの乱数は使わない。
 * 表示は400m以内（330mから画面ドア方式でフェード）、画質「高」以上
 * （lod2Radius が中画質の400mを超える）だけ。統合側の明示ゲート
 * （Buildings.setFacadeReliefEnabled）でも止められる。
 *
 * 店の看板を隠さないよう、庇の上端は2.45m以下（店看板帯の下端約2.5m
 * より下）に置き、店舗用途では入口の段差・キャノピーを作らない
 * （店先は Shops.ts が実店舗ごとに付ける）。当たり判定・ゲームプレイ
 * には触らない（見た目だけ。段差の張り出しは壁から0.75m以内）。
 *
 * 色は航空写真平均色（P5、aerialTint の壁 RGB565）があればそれへ寄せる。
 * 出窓の枠は壁色を少し暗く、段差は壁色とコンクリート灰の混合、庇は
 * 決定的パレットを壁色へ4割混ぜる。色なし（0）の建物は中立色へ戻る。
 *
 * このモジュールは three に依存しない純粋関数だけを持つ（合成テスト
 * tools/test-facade-relief.ts がそのまま読む）。InstancedMesh 化と
 * 距離フェードのシェーダーは Buildings.ts 側。
 */
import { decodeRgb565 } from '../../../../../packages/shared/src/aerialTint.ts'

/** レリーフを出す最大距離（m）。これより遠くはフラグメントで捨てる */
export const FACADE_RELIEF_MAX_DIST = 400
/** フェード開始距離（m）。330〜400mで画面ドア方式に薄れる */
export const FACADE_RELIEF_FADE_START = 330
/** タイル単位の表示切替（最近点）。境界の点滅を避けるヒステリシス */
export const FACADE_RELIEF_SHOW_DIST = 400
export const FACADE_RELIEF_HIDE_DIST = 440
/**
 * 画質ゲートの内部判定。lod2Radius は低0・中400・高800・最高1300
 * （quality.ts）。中画質の400ちょうどでは出さず、それを超えたら出す。
 * メモリ劣化で半径が縮んでも高画質（800×0.55=440）までは残り、
 * 段階4（×0.45=360）では消える。カスタムでLOD2半径を上げた場合は
 * 利用者が詳細表示を選んだものとして出す（統合側ゲートで止められる）。
 */
export const FACADE_RELIEF_MIN_LOD2_RADIUS = 401
/** 低層の定義（m）。これより低い小屋・高い中高層には付けない */
export const FACADE_RELIEF_MIN_HEIGHT = 3.2
export const FACADE_RELIEF_MAX_HEIGHT = 15
/** 1タイル（500m）のインスタンス上限（種類別と合計。部品単位で数える） */
export const FACADE_RELIEF_CAPS = {
  awning: 240,
  bay: 1100,
  steps: 650,
  railing: 800,
  ac: 1300,
  total: 2800,
} as const

export type ReliefKind = 'awning' | 'bay' | 'steps' | 'railing' | 'ac'

/**
 * 壁面の下辺1本。buildingGeometry.ts が LOD2 三角形から抜き出す。
 * (x1,z1)-(x2,z2) は地面に接する壁の下辺（ワールド座標 m）、
 * wallTop はその壁が届く高さ、height は建物高さ、usage/cls は
 * 用途クラス／建物分類、aerialWall は P5 の壁 RGB565（0=色なし）、
 * (cx,cz) は建物（三角形の塊）の外接矩形中心。
 * 向き（外向き）は辺の進行方向の右側…ではなく、抜き出し側が
 * 建物中心との位置関係で確かめた外向き法線が (nx,nz)。
 */
export interface FacadeSegment {
  x1: number
  z1: number
  x2: number
  z2: number
  nx: number
  nz: number
  wallTop: number
  height: number
  usage: number
  cls: number
  aerialWall: number
  cx: number
  cz: number
}

/** Float32Array へ詰めるときの1件あたりの要素数（Worker 転送用） */
export const FACADE_SEGMENT_STRIDE = 13

export function packFacadeSegments(segs: FacadeSegment[]): Float32Array {
  const out = new Float32Array(segs.length * FACADE_SEGMENT_STRIDE)
  segs.forEach((s, i) => {
    const o = i * FACADE_SEGMENT_STRIDE
    out[o] = s.x1; out[o + 1] = s.z1; out[o + 2] = s.x2; out[o + 3] = s.z2
    out[o + 4] = s.nx; out[o + 5] = s.nz; out[o + 6] = s.wallTop
    out[o + 7] = s.height; out[o + 8] = s.usage; out[o + 9] = s.cls
    out[o + 10] = s.aerialWall; out[o + 11] = s.cx; out[o + 12] = s.cz
  })
  return out
}

export function parseFacadeSegments(buf: Float32Array): FacadeSegment[] {
  const out: FacadeSegment[] = []
  for (let o = 0; o + FACADE_SEGMENT_STRIDE <= buf.length; o += FACADE_SEGMENT_STRIDE) {
    out.push({
      x1: buf[o], z1: buf[o + 1], x2: buf[o + 2], z2: buf[o + 3],
      nx: buf[o + 4], nz: buf[o + 5], wallTop: buf[o + 6],
      height: buf[o + 7], usage: buf[o + 8], cls: buf[o + 9],
      aerialWall: buf[o + 10], cx: buf[o + 11], cz: buf[o + 12],
    })
  }
  return out
}

/**
 * インスタンス1部品。箱は底面原点（y が下端、sy が高さ。Buildings の
 * propGeo と同じ約束）、disc は室外機ファンの円盤（法線方向へ薄い）。
 * yaw はローカル +Z が壁の外向き法線になる回転、rotX は庇・手すりの
 * 傾き（正で外側が下がる）。色は 0〜1 の線形寄り RGB（instanceColor）。
 */
export interface ReliefInstance {
  kind: ReliefKind
  shape: 'box' | 'disc'
  x: number
  y: number
  z: number
  yaw: number
  rotX: number
  sx: number
  sy: number
  sz: number
  r: number
  g: number
  b: number
}

export interface ReliefResult {
  instances: ReliefInstance[]
  /** 種類別の部品数（上限判定に使った実数） */
  counts: Record<ReliefKind, number>
  /** レリーフが付いた建物数・壁面数（診断用） */
  buildings: number
  facades: number
}

/** 低層かどうか（高さだけの判定。用途の絞り込みは生成側） */
export function isLowRise(height: number): boolean {
  return height >= FACADE_RELIEF_MIN_HEIGHT && height <= FACADE_RELIEF_MAX_HEIGHT
}

/** 画質ゲート（内部判定）。統合側ゲートと両方通ったときだけ表示する */
export function facadeReliefQualityOk(lod2Radius: number, lite: boolean): boolean {
  return !lite && lod2Radius >= FACADE_RELIEF_MIN_LOD2_RADIUS
}

/** 距離フェード率（1=そのまま、0=消える）。シェーダー側と同じ式 */
export function facadeReliefFade(dist: number): number {
  if (dist <= FACADE_RELIEF_FADE_START) return 1
  if (dist >= FACADE_RELIEF_MAX_DIST) return 0
  const t = (dist - FACADE_RELIEF_FADE_START) /
    (FACADE_RELIEF_MAX_DIST - FACADE_RELIEF_FADE_START)
  return 1 - t * t * (3 - 2 * t)
}

/** 決定的ハッシュ（建物中心・壁位置から。入力順に依存しない） */
function hash32(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663) ^
    Math.imul(c | 0, 83492791)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return h >>> 0
}

/** seed と番号から 0〜1 の決定的乱数 */
function rnd(seed: number, i: number): number {
  return (hash32(seed, i + 1, 0x9e3779b9) % 10007) / 10007
}

type RGB = [number, number, number]
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
const scale = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k]

/** 庇のパレット（実物の店・住宅の庇色。壁色へ寄せてから使う） */
const AWNING_PALETTE: RGB[] = [
  [0.13, 0.32, 0.24], [0.16, 0.24, 0.42], [0.45, 0.2, 0.16],
  [0.32, 0.3, 0.28], [0.55, 0.48, 0.36], [0.2, 0.36, 0.38],
]

interface MergedFacade extends FacadeSegment {
  /** 壁面の長さ（m） */
  len: number
  /** 壁面中心 */
  mx: number
  mz: number
  /** 接線方向（単位ベクトル。法線を90度回したもの） */
  tx: number
  tz: number
  seed: number
}

/**
 * 同じ建物・同じ壁面の辺をまとめる。LOD2 の壁は三角形分割や開口部で
 * 下辺が細切れになることがあるため、法線方向と壁面の位置（平面オフ
 * セット）がほぼ同じで、接線方向に隙間0.35m以内でつながる辺を1面に
 * する。wallTop は保守側に最小値（壁が無い高さに部品を付けない）。
 * 入力順に依存しないよう、最後に決定的な順序へ並べ替える。
 */
export function mergeFacadeSegments(segs: FacadeSegment[]): MergedFacade[] {
  interface Group {
    key: string
    base: FacadeSegment
    /** 接線座標の区間 [start, end] と壁上端 */
    spans: { a: number; b: number; top: number }[]
  }
  const groups = new Map<string, Group>()
  for (const s of segs) {
    const len = Math.hypot(s.x2 - s.x1, s.z2 - s.z1)
    if (len < 0.4 || !isLowRise(s.height)) continue
    const nl = Math.hypot(s.nx, s.nz)
    if (nl < 0.5) continue
    const nx = s.nx / nl
    const nz = s.nz / nl
    // 接線は法線の右回り90度で固定する（辺の向きに依存させない）
    const tx = -nz
    const tz = nx
    const mx = (s.x1 + s.x2) / 2
    const mz = (s.z1 + s.z2) / 2
    const plane = Math.round((mx * nx + mz * nz) / 0.3)
    const angle = Math.round(Math.atan2(nz, nx) / 0.03)
    const key = [
      Math.round(s.cx), Math.round(s.cz), angle, plane,
      Math.round(s.height), s.usage,
    ].join(',')
    const a = s.x1 * tx + s.z1 * tz
    const b = s.x2 * tx + s.z2 * tz
    const span = { a: Math.min(a, b), b: Math.max(a, b), top: s.wallTop }
    const g = groups.get(key)
    if (g) g.spans.push(span)
    else groups.set(key, { key, base: { ...s, nx, nz }, spans: [span] })
  }
  const out: MergedFacade[] = []
  for (const g of groups.values()) {
    const s = g.base
    const tx = -s.nz
    const tz = s.nx
    const spans = g.spans.sort((p, q) => p.a - q.a)
    let cur = { ...spans[0] }
    const flush = () => {
      const len = cur.b - cur.a
      if (len < 3) return
      // 区間中心を壁面上の点に戻す（平面オフセットは元の辺から取る）
      const mx0 = (s.x1 + s.x2) / 2
      const mz0 = (s.z1 + s.z2) / 2
      const planeOff = mx0 * s.nx + mz0 * s.nz
      const mid = (cur.a + cur.b) / 2
      const mx = s.nx * planeOff + tx * mid
      const mz = s.nz * planeOff + tz * mid
      out.push({
        ...s,
        x1: mx - (tx * len) / 2, z1: mz - (tz * len) / 2,
        x2: mx + (tx * len) / 2, z2: mz + (tz * len) / 2,
        wallTop: cur.top,
        len, mx, mz, tx, tz,
        seed: hash32(Math.round(s.cx), Math.round(s.cz),
          Math.round(mx * 2) * 131 + Math.round(mz * 2)),
      })
    }
    for (let i = 1; i < spans.length; i++) {
      const sp = spans[i]
      if (sp.a - cur.b <= 0.35) {
        cur.b = Math.max(cur.b, sp.b)
        cur.top = Math.min(cur.top, sp.top)
      } else {
        flush()
        cur = { ...sp }
      }
    }
    flush()
  }
  // 建物ハッシュ順（上限で切れても街全体へ散る。距離順にすると
  // 移動のたびに付く建物が変わって点滅するため、順序は固定する）
  out.sort((p, q) =>
    hash32(Math.round(p.cx), Math.round(p.cz), 7) -
      hash32(Math.round(q.cx), Math.round(q.cz), 7) ||
    p.seed - q.seed)
  return out
}

export interface ReliefOptions {
  /** 地面の高さ（地形）。省略時は0。壁面の傾斜判定にも使う */
  groundAt?: (x: number, z: number) => number
  /** 上限の差し替え（テスト用） */
  caps?: Partial<typeof FACADE_RELIEF_CAPS>
}

/**
 * 壁面の集合からレリーフ部品を生成する。
 * 用途の絞り込み: 運輸倉庫(9)・工場(10)・公共系(6文化厚生/7教育/
 * 8官公庁)には付けない（学校・庁舎に架空の入口や室外機を並べない）。
 * 出窓は住宅系（用途1/2）、庇は店舗の店先庇と住宅・業務等の入口
 * キャノピー、段差・手すりは店舗以外（店先は Shops.ts 担当）。
 */
export function generateFacadeRelief(
  segs: FacadeSegment[],
  opts: ReliefOptions = {},
): ReliefResult {
  const caps = { ...FACADE_RELIEF_CAPS, ...opts.caps }
  const groundAt = opts.groundAt ?? (() => 0)
  const facades = mergeFacadeSegments(segs)
  const instances: ReliefInstance[] = []
  const counts: Record<ReliefKind, number> = {
    awning: 0, bay: 0, steps: 0, railing: 0, ac: 0,
  }
  const buildings = new Set<string>()
  let usedFacades = 0
  // 密集タイルでは確率を下げて上限を多くの棟へ散らす（上限で切れて
  // 一部の棟だけ濃く、残りが素の壁になるのを避ける）。壁面数だけで
  // 決まるので決定的で、移動しても付く棟は変わらない。
  const eligible = facades.filter((f) => f.usage < 6 && f.wallTop >= 2.8).length
  const density = Math.max(0.2, Math.min(1, 220 / Math.max(1, eligible)))

  // 入口を付ける壁面は建物ごとに1面だけ（最長面を決定的に選ぶ）
  const entranceFacade = new Map<string, MergedFacade>()
  for (const f of facades) {
    if (f.usage === 3 || f.usage >= 6) continue
    const key = `${Math.round(f.cx)},${Math.round(f.cz)}`
    const prev = entranceFacade.get(key)
    const score = f.len * (0.7 + rnd(f.seed, 900) * 0.6)
    if (!prev || score > prev.len * (0.7 + rnd(prev.seed, 900) * 0.6)) {
      entranceFacade.set(key, f)
    }
  }

  /** 部品のまとまり（出窓1つ分など）を上限内なら丸ごと足す */
  const addUnit = (unit: ReliefInstance[]): boolean => {
    const byKind = new Map<ReliefKind, number>()
    for (const u of unit) byKind.set(u.kind, (byKind.get(u.kind) ?? 0) + 1)
    for (const [kind, n] of byKind) {
      if (counts[kind] + n > caps[kind]) return false
    }
    if (instances.length + unit.length > caps.total) return false
    for (const u of unit) {
      instances.push(u)
      counts[u.kind]++
    }
    return true
  }

  for (const f of facades) {
    if (f.usage >= 6) continue // 公共系・倉庫・工場・その他(11含む)は対象外
    if (f.wallTop < 2.8) continue
    // 地面の傾斜: 壁の下辺両端と中央で高さが大きく違う所は、
    // 壁自体の接地が曖昧なので地面まわりを付けない（浮き防止）。
    // さらに急な所は壁面全体を見送る。
    const gEnds = [groundAt(f.x1, f.z1), groundAt(f.mx, f.mz), groundAt(f.x2, f.z2)]
    const gRange = Math.max(...gEnds) - Math.min(...gEnds)
    if (gRange > 1.8) continue
    const groundOk = gRange <= 1.0

    const yaw = Math.atan2(f.nx, f.nz)
    const wall: RGB = f.aerialWall !== 0
      ? decodeRgb565(f.aerialWall)
      : [0.62, 0.58, 0.52]
    const floors = Math.max(1, Math.round(f.height / 3.1))
    const floorH = Math.min(3.6, Math.max(2.7, f.height / floors))
    const topLimit = Math.min(f.wallTop, f.height) - 0.25
    let facadeUsed = false

    /** 壁面座標（接線位置 s・壁からの張り出し d・地面からの高さ y）→ 部品 */
    const part = (
      kind: ReliefKind, s: number, d: number, y: number,
      sx: number, sy: number, sz: number, col: RGB,
      rotX = 0, shape: 'box' | 'disc' = 'box',
    ): ReliefInstance => {
      const x = f.mx + f.tx * s + f.nx * d
      const z = f.mz + f.tz * s + f.nz * d
      return {
        kind, shape, x, y: groundAt(x, z) + y, z, yaw, rotX,
        sx, sy, sz, r: col[0], g: col[1], b: col[2],
      }
    }

    const isEntranceFacade =
      entranceFacade.get(`${Math.round(f.cx)},${Math.round(f.cz)}`) === f
    let entranceS: number | null = null

    // ---- 入口（段差＋手すり＋キャノピー）／店舗の店先庇 ----
    if (f.usage === 3) {
      // 店先庇: 上端2.45m以下で看板帯（下端約2.5m）を隠さない。
      // 実店舗の庇は Shops.ts が付けるため、ここは確率で間引く
      if (rnd(f.seed, 10) < 0.45 * (0.4 + 0.6 * density) && f.len >= 4) {
        const w = Math.min(f.len * 0.72, 8)
        const col = mix(
          AWNING_PALETTE[Math.floor(rnd(f.seed, 11) * AWNING_PALETTE.length)],
          wall, 0.4)
        if (addUnit([part('awning', 0, 0.34, 2.2, w, 0.09, 0.85, col, 0.3)])) {
          facadeUsed = true
        }
      }
    } else if (isEntranceFacade && rnd(f.seed, 12) < 0.78 * (0.4 + 0.6 * density)) {
      entranceS = (rnd(f.seed, 13) - 0.5) * Math.min(f.len - 3.4, f.len * 0.44)
      const unit: ReliefInstance[] = []
      // キャノピー（庇）: 上端2.45m以下、幅2.2m・張り出し0.95m
      if (rnd(f.seed, 14) < 0.7) {
        const col = mix(
          AWNING_PALETTE[Math.floor(rnd(f.seed, 15) * AWNING_PALETTE.length)],
          wall, 0.45)
        unit.push(part('awning', entranceS, 0.36, 2.24, 2.2, 0.09, 0.95, col, 0.28))
        // 付け根のブラケット2本
        for (const side of [-1, 1]) {
          unit.push(part('awning', entranceS + side * 0.95, 0.3, 2.02,
            0.06, 0.06, 0.72, scale(col, 0.55), -0.62))
        }
      }
      if (groundOk) {
        // 段差3段（壁から0.75m以内。下端は地面へ0.18m埋める）
        const stepCol = mix(wall, [0.55, 0.54, 0.52], 0.75)
        const depths = [0.75, 0.52, 0.3]
        const tops = [0.13, 0.25, 0.37]
        for (let i = 0; i < 3; i++) {
          unit.push(part('steps', entranceS, depths[i] / 2 - 0.03, -0.18,
            1.7, tops[i] + 0.18, depths[i], scale(stepCol, 0.92 + i * 0.05)))
        }
        // 手すり（両側: 支柱2本＋傾斜レール）
        if (rnd(f.seed, 16) < 0.75) {
          const railCol = mix([0.16, 0.17, 0.19], wall, 0.18)
          for (const side of [-1, 1]) {
            const s = entranceS + side * 0.82
            unit.push(part('railing', s, 0.68, 0, 0.05, 0.78, 0.05, railCol))
            unit.push(part('railing', s, 0.1, 0.3, 0.05, 0.72, 0.05, railCol))
            unit.push(part('railing', s, 0.39, 0.86, 0.055, 0.055, 0.78,
              railCol, 0.42))
          }
        }
      }
      if (unit.length > 0 && addUnit(unit)) facadeUsed = true
      else entranceS = null
    }

    // ---- 出窓（住宅系の2階以上。枠は壁色を暗く、前面はガラス） ----
    if ((f.usage === 1 || f.usage === 2) && floors >= 2) {
      const frameCol = scale(mix(wall, [0.5, 0.48, 0.45], 0.3), 0.9)
      const glassCol: RGB = [0.13, 0.19, 0.24]
      for (let fl = 1; fl < floors; fl++) {
        const base = fl * floorH + 0.8
        if (base + 1.55 > topLimit) break
        const slots = Math.floor((f.len - 2.4) / 3.8)
        for (let i = 0; i <= slots; i++) {
          const s = -((slots * 3.8) / 2) + i * 3.8 +
            (rnd(f.seed, 100 + fl * 31 + i) - 0.5) * 0.5
          if (Math.abs(s) > f.len / 2 - 1.3) continue
          if (entranceS !== null && fl === 1 && Math.abs(s - entranceS) < 1.6) continue
          if (rnd(f.seed, 200 + fl * 31 + i) > 0.2 * density) continue
          const w = 1.7 + rnd(f.seed, 300 + fl * 31 + i) * 0.5
          const unit = [
            part('bay', s, 0.17, base, w, 1.5, 0.46, frameCol),
            part('bay', s, 0.41, base + 0.12, w - 0.24, 1.26, 0.05, glassCol),
            part('bay', s, 0.2, base - 0.09, w + 0.16, 0.09, 0.56,
              scale(frameCol, 0.82)),
            part('bay', s, 0.2, base + 1.5, w + 0.16, 0.09, 0.56,
              scale(frameCol, 0.88)),
          ]
          if (addUnit(unit)) facadeUsed = true
        }
      }
    }

    // ---- 室外機（壁付け。店舗は店先を塞がないよう2階以上だけ） ----
    {
      const acColBase: RGB = [0.72, 0.72, 0.7]
      let placed = 0
      for (let fl = 0; fl < floors && placed < 3; fl++) {
        if (f.usage === 3 && fl === 0) continue
        const cy = fl * floorH + 0.78
        if (cy + 0.36 > topLimit) break
        const slots = Math.floor((f.len - 2) / 3.1)
        for (let i = 0; i <= slots && placed < 3; i++) {
          const s = -((slots * 3.1) / 2) + i * 3.1 + 1.1 +
            (rnd(f.seed, 400 + fl * 37 + i) - 0.5) * 0.6
          if (Math.abs(s) > f.len / 2 - 0.8) continue
          if (entranceS !== null && fl === 0 && Math.abs(s - entranceS) < 1.5) continue
          if (rnd(f.seed, 500 + fl * 37 + i) > 0.18 * density) continue
          const col = scale(mix(acColBase, wall, 0.12),
            0.88 + rnd(f.seed, 600 + fl * 37 + i) * 0.2)
          const unit = [
            part('ac', s, 0.1, cy - 0.3, 0.86, 0.6, 0.28, col),
            part('ac', s, 0.245, cy, 0.44, 0.03, 0.44,
              scale(col, 0.42), Math.PI / 2, 'disc'),
            part('ac', s - 0.3, 0.08, cy - 0.42, 0.06, 0.14, 0.22,
              scale(col, 0.6)),
            part('ac', s + 0.3, 0.08, cy - 0.42, 0.06, 0.14, 0.22,
              scale(col, 0.6)),
          ]
          if (addUnit(unit)) {
            placed++
            facadeUsed = true
          }
        }
      }
    }

    if (facadeUsed) {
      usedFacades++
      buildings.add(`${Math.round(f.cx)},${Math.round(f.cz)}`)
    }
  }

  return { instances, counts, buildings: buildings.size, facades: usedFacades }
}
