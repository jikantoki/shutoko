/**
 * 地域再読み込み（タイル常駐範囲を外れたときのフルリロード）をまたいで
 * 引き継ぐ、表示・継続用の最小限の状態。
 *
 * 切り分け（偽装防止）:
 * - 報酬に直結する状態（コイン残高・クエスト・完了数・仕事の基本報酬・
 *   モード・集荷済みかどうか・経過時間・違反/事故件数・自動運転使用）は
 *   サーバーDB（jobs / player_state / violations）が正で、ここには
 *   「どの仕事か（id）」と表示・継続に要る地点の詳細（edgeId・s・高さ・
 *   住所）だけを残す。復元時はサーバーの現在仕事（/me/state の
 *   delivery.currentJob）と id が一致したときだけ地点詳細を使い、
 *   報酬計算に使う値はすべてサーバーの値で上書きする。
 * - ナビ目的地・自動運転中かどうか・高速の入場地点・カメラ・ライト・
 *   ウィンカー/ハザード・運転コインの蓄積・チャットクールダウンは
 *   サーバーに無い継続用状態なので、ここに残す。
 * - 設定・車種・所有車種・オドメーター・燃料・最後の位置は
 *   localStorage / サーバー同期で既に残るため、ここには入れない。
 * - 他プレイヤー追従・視点、抜き打ちイベント、チャットフィードは
 *   残さない（追従相手は切断・ID再割り当てがあり得る。イベントは
 *   サーバーが途中参加者へ再通知し、チャット履歴はサーバーにある）。
 *
 * 保存形式は version つき。古い版・壊れた値・期限切れ・別アカウントの
 * 保存は、例外を投げずに「無かったこと」にして通常起動する。
 * sessionStorage なのでタブを閉じれば消える（仕事自体はサーバーに
 * 残るため、次回ログイン時もサーバーの現在仕事から復元できる）。
 */
import type { DeliveryMode, DeliveryPhase, JobKind } from './delivery.ts'
import type { HighwayTollKind, HighwayTollSegments } from './highwayToll.ts'

export const REGION_RESUME_KEY = 'shutoko.regionResume.v1'
export const REGION_RESUME_VERSION = 1
/**
 * 保存の有効期限（ms）。地域再読み込みは十数秒で終わるため、それより
 * 十分長く取りつつ、手動リロードやタブ復帰でも継続できる範囲に留める。
 * これを過ぎた保存は古い目的地への案内再開を避けるため捨てる
 * （受注中の仕事はサーバー側から別途復元される）。
 */
export const REGION_RESUME_TTL_MS = 15 * 60_000

/** 座標の妥当範囲（m）。Game の validSavedPosition と同じ一都三県級の上限 */
const COORD_LIMIT = 120_000

export interface ResumePoint {
  x: number
  y: number
  z: number
  edgeId: number
  s: number
  name: string
  address: string
}

export interface ResumeJob {
  /** サーバー jobs.id（報酬まわりはこの id でサーバーと照合する） */
  id: number
  kind: JobKind
  /** offer = 提示中、active = 受注中 */
  state: 'offer' | 'active'
  pickup: ResumePoint
  dropoff: ResumePoint
  /** 以下は表示用。復元時にサーバーの値があればそちらで上書きする */
  routeM: number
  baseCoins: number
  estSec: number
  /** active のときだけ意味を持つ表示用（mode/phase はサーバー照合対象） */
  mode: DeliveryMode
  phase: DeliveryPhase
  targetSec: number
  /** 受注からの経過（秒、表示用。タイムアタック判定はサーバーの acceptedAt） */
  elapsedSec: number
  violations: number
  accidents: number
  /** 自動運転で走った距離（m）。autoUsed の判定材料で、確定はサーバーへ申告済み */
  autoM: number
  autoUsed: boolean
  /** offer の残り提示時間（秒）。サーバーの expiresAt が正で、これは補助 */
  offerRemainSec: number
}

export interface ResumeNav {
  dest: { edgeId: number; s: number; x: number; z: number; name: string }
  /** 自動運転に紐づく案内だったか（true なら復元後に自動運転も再開する） */
  autopilot: boolean
}

export interface RegionResume {
  version: typeof REGION_RESUME_VERSION
  savedAt: number
  /** 保存したアカウント（別アカウントで復元しないため。空なら照合しない） */
  userId: string
  job: ResumeJob | null
  nav: ResumeNav | null
  /**
   * 高速乗車中だったかと入場地点（料金精算の起点。null = 高速外/不明）。
   * tripEntry は乗車全体の入場地点（概算表示用）、kind は今の区間の区分
   * （首都高／それ以外。未判別は null）、settled は乗り継ぎで確定した
   * 区間の直線距離。古い保存には無いので省略可（その場合は entry から
   * 区分未判別で再開する）。
   */
  highway: {
    entry: { x: number; z: number } | null
    noticeShown: boolean
    tripEntry?: { x: number; z: number } | null
    kind?: HighwayTollKind | null
    settled?: HighwayTollSegments
  } | null
  camera: 'chase' | 'far' | 'hood'
  lightsOn: boolean | null
  indicator: -1 | 0 | 1
  hazard: boolean
  /** 自動運転中だったときの速度（m/s）。手動運転では復元しないため 0 */
  autopilotSpeed: number
  /** 運転コイン（1分で1コイン）の蓄積（秒、0〜60） */
  drivingCoinSec: number
  /** チャット送信クールダウンの終了時刻（epoch ms。0 = なし） */
  chatCooldownUntilMs: number
  /** メモリ予算制の劣化段階（0〜4）。再読み込みで画質が戻って再び逼迫しないため */
  memoryStage: number
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function num(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null
}

function str(v: unknown, maxLen: number): string {
  return typeof v === 'string' ? v.slice(0, maxLen) : ''
}

function parsePoint(v: unknown): ResumePoint | null {
  if (!isRecord(v)) return null
  const x = num(v.x, -COORD_LIMIT, COORD_LIMIT)
  const y = num(v.y, -50, 500)
  const z = num(v.z, -COORD_LIMIT, COORD_LIMIT)
  const edgeId = num(v.edgeId, 0, 100_000_000)
  const s = num(v.s, 0, 1_000_000)
  if (x === null || y === null || z === null || edgeId === null || s === null) return null
  return {
    x, y, z,
    edgeId: Math.floor(edgeId),
    s,
    name: str(v.name, 120) || '一般道',
    address: str(v.address, 120),
  }
}

function parseJob(v: unknown): ResumeJob | null {
  if (!isRecord(v)) return null
  const id = num(v.id, 1, Number.MAX_SAFE_INTEGER)
  const pickup = parsePoint(v.pickup)
  const dropoff = parsePoint(v.dropoff)
  if (id === null || !pickup || !dropoff) return null
  return {
    id: Math.floor(id),
    kind: v.kind === 'taxi' ? 'taxi' : 'delivery',
    state: v.state === 'active' ? 'active' : 'offer',
    pickup,
    dropoff,
    routeM: num(v.routeM, 0, 1_000_000) ?? 0,
    baseCoins: num(v.baseCoins, 0, 10_000_000) ?? 0,
    estSec: num(v.estSec, 0, 86_400) ?? 0,
    mode: v.mode === 'time' ? 'time' : 'legal',
    phase: v.phase === 'dropoff' ? 'dropoff' : 'pickup',
    targetSec: num(v.targetSec, 0, 86_400) ?? 0,
    elapsedSec: num(v.elapsedSec, 0, 86_400) ?? 0,
    violations: Math.floor(num(v.violations, 0, 100_000) ?? 0),
    accidents: Math.floor(num(v.accidents, 0, 100_000) ?? 0),
    autoM: num(v.autoM, 0, 10_000_000) ?? 0,
    autoUsed: v.autoUsed === true,
    offerRemainSec: num(v.offerRemainSec, 0, 3600) ?? 0,
  }
}

function parseNav(v: unknown): ResumeNav | null {
  if (!isRecord(v) || !isRecord(v.dest)) return null
  const d = v.dest
  const edgeId = num(d.edgeId, 0, 100_000_000)
  const s = num(d.s, 0, 1_000_000)
  const x = num(d.x, -COORD_LIMIT, COORD_LIMIT)
  const z = num(d.z, -COORD_LIMIT, COORD_LIMIT)
  if (edgeId === null || s === null || x === null || z === null) return null
  return {
    dest: { edgeId: Math.floor(edgeId), s, x, z, name: str(d.name, 120) || '目的地' },
    autopilot: v.autopilot === true,
  }
}

/**
 * 保存文字列を検証して読む。版違い・壊れたJSON・期限切れ・
 * 別アカウント（userId が両方あって食い違う）は null。
 * 部分的に壊れた項目（job/nav/highway）はその項目だけ落として他は活かす。
 */
export function parseRegionResume(
  raw: string | null,
  nowMs: number,
  userId = '',
): RegionResume | null {
  if (!raw) return null
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(v) || v.version !== REGION_RESUME_VERSION) return null
  const savedAt = num(v.savedAt, 0, Number.MAX_SAFE_INTEGER)
  if (savedAt === null || nowMs - savedAt > REGION_RESUME_TTL_MS || savedAt - nowMs > 60_000) {
    return null
  }
  const owner = str(v.userId, 64)
  if (owner && userId && owner !== userId) return null
  let highway: RegionResume['highway'] = null
  if (isRecord(v.highway)) {
    const e = isRecord(v.highway.entry) ? v.highway.entry : null
    const ex = e ? num(e.x, -COORD_LIMIT, COORD_LIMIT) : null
    const ez = e ? num(e.z, -COORD_LIMIT, COORD_LIMIT) : null
    const t = isRecord(v.highway.tripEntry) ? v.highway.tripEntry : null
    const tx = t ? num(t.x, -COORD_LIMIT, COORD_LIMIT) : null
    const tz = t ? num(t.z, -COORD_LIMIT, COORD_LIMIT) : null
    const settledRaw = isRecord(v.highway.settled) ? v.highway.settled : null
    const settledShutoko = settledRaw ? num(settledRaw.shutokoM, 0, 250_000) : null
    const settledOther = settledRaw ? num(settledRaw.otherM, 0, 250_000) : null
    highway = {
      entry: ex !== null && ez !== null ? { x: ex, z: ez } : null,
      noticeShown: v.highway.noticeShown === true,
      tripEntry: tx !== null && tz !== null ? { x: tx, z: tz } : null,
      kind: v.highway.kind === 'shutoko' || v.highway.kind === 'other' ? v.highway.kind : null,
      settled:
        settledShutoko !== null && settledOther !== null
          ? { shutokoM: settledShutoko, otherM: settledOther }
          : { shutokoM: 0, otherM: 0 },
    }
  }
  return {
    version: REGION_RESUME_VERSION,
    savedAt,
    userId: owner,
    job: parseJob(v.job),
    nav: parseNav(v.nav),
    highway,
    camera: v.camera === 'far' || v.camera === 'hood' ? v.camera : 'chase',
    lightsOn: typeof v.lightsOn === 'boolean' ? v.lightsOn : null,
    indicator: v.indicator === -1 || v.indicator === 1 ? v.indicator : 0,
    hazard: v.hazard === true,
    autopilotSpeed: num(v.autopilotSpeed, 0, 60) ?? 0,
    drivingCoinSec: num(v.drivingCoinSec, 0, 60) ?? 0,
    chatCooldownUntilMs: num(v.chatCooldownUntilMs, 0, Number.MAX_SAFE_INTEGER) ?? 0,
    memoryStage: Math.floor(num(v.memoryStage, 0, 4) ?? 0),
  }
}

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return sessionStorage
  } catch {
    return null
  }
}

export function saveRegionResume(
  resume: Omit<RegionResume, 'version' | 'savedAt'>,
  nowMs = Date.now(),
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(
      REGION_RESUME_KEY,
      JSON.stringify({ ...resume, version: REGION_RESUME_VERSION, savedAt: nowMs }),
    )
  } catch {
    // 保存できなくても再読み込み自体は続ける（仕事はサーバーから復元できる）
  }
}

/** 読むだけ（消さない）。タイル読み込み前に目的地周辺も常駐させる判断に使う */
export function peekRegionResume(
  nowMs = Date.now(),
  userId = '',
  storage: StorageLike | null = defaultStorage(),
): RegionResume | null {
  try {
    return parseRegionResume(storage?.getItem(REGION_RESUME_KEY) ?? null, nowMs, userId)
  } catch {
    return null
  }
}

/** 読んだら消す（二重復元・古い保存の再利用を防ぐ） */
export function takeRegionResume(
  nowMs = Date.now(),
  userId = '',
  storage: StorageLike | null = defaultStorage(),
): RegionResume | null {
  const resume = peekRegionResume(nowMs, userId, storage)
  try {
    storage?.removeItem(REGION_RESUME_KEY)
  } catch {
    // 消せなくても期限切れで捨てられる
  }
  return resume
}

export function clearRegionResume(storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.removeItem(REGION_RESUME_KEY)
  } catch {
    // 消せなくても期限切れで捨てられる
  }
}

/**
 * 復元時にタイル常駐へ足したい地点（ナビ目的地と仕事の両地点）。
 * 目的地の道路が常駐外だと経路探索が「目的地の道路が見つかりません」で
 * 失敗するため、読み込み前にここを見て目的地周辺のタイルも読む。
 */
export function resumeExtraCenters(
  resume: RegionResume | null,
): { x: number; z: number }[] {
  if (!resume) return []
  const centers: { x: number; z: number }[] = []
  if (resume.nav) centers.push({ x: resume.nav.dest.x, z: resume.nav.dest.z })
  if (resume.job) {
    centers.push({ x: resume.job.pickup.x, z: resume.job.pickup.z })
    centers.push({ x: resume.job.dropoff.x, z: resume.job.dropoff.z })
  }
  return centers
}
