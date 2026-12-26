/**
 * ゲームサーバー
 *
 * - MOB の交通シミュレーションを 10回/秒 で進める
 * - 各プレイヤーの周り（半径 RADIUS m）の車だけをバイナリで送る
 * - プレイヤーどうしの位置・ナンバーを JSON で配る
 * - ビルド済みのクライアント（apps/client/dist）とデータも配信する（ブラウザで遊べる）
 *     /         ゲームの紹介ページ
 *     /settings 設定画面
 *     /play     プレイ画面
 *     /view     観覧画面（地図・全 MOB・全プレイヤーの位置とサーバー負荷。プレイはしない）
 *     /stats    サーバーの使用状況（CPU・メモリ・ネットワーク帯域）
 *     /analysis アクセス統計（過去1ヶ月のアクセス数・接続地域・平均プレイ時間・
 *               時間帯とリアルタイム接続数、過去30日のチャット履歴。
 *               管理画面に入れるアカウント（ADMIN_USERS）だけが見られる）
 *     /stats.json その数値（JSON）
 *     /health   稼働確認（JSON。従来互換。ready / bootMs も含む）
 *     /healthz/live   生存確認（listen 後だけ応答する）
 *     /healthz/ready  準備完了確認（道路網構築・交通初期化の完了後だけ 200。
 *                     デプロイの切替判定と Docker healthcheck はこちらを使う）
 *
 * 環境変数
 *   PORT           待ち受けポート（既定 8787）
 *   STATIC_DIR     クライアントのビルド結果（既定 ../client/dist）
 *   DATA_DIR       道路・建物データ（既定 ../client/public/data。Docker では
 *                  読み取り専用マウントの /app/data）
 *   STATIC_FALLBACK_DIR 静的ファイルが STATIC_DIR に無いときの予備置き場
 *                  （Docker では /app/static/previous。クライアント差し替え直後に
 *                  古いクライアントが旧ハッシュ付き asset を取りに来ても 404 に
 *                  しないため。未設定なら予備なし）
 *   SIM_CACHE_DIR  道路網キャッシュ（起動を速くする派生データ約630MB）の置き場。既定は 一時フォルダ/shutoko-sim-cache。
 *                  Docker では永続ボリュームの /app/cache/sim。0・off・空文字で使わない
 *   SIM_NETWORK    legacy にすると従来の道路網構築を強制する（問題の切り分け用。遅く、ヒープ6GBが要る）
 *   DENSITY_THREAD 0 にすると、遠方MOBの密度計算を別スレッドで先に行うのをやめる（コアが1つなら自動でやめる）
 *   BOOT_PROFILE   1 で起動工程の詳しい表（件数・メモリ・GC）をログに出す
 *   BOOT_PROFILE_JSON 起動計測を JSON で書き出すファイル名
 *   GZ_CACHE_DIR   配信データの gzip 済みファイルを置くフォルダ（既定 一時フォルダ/shutoko-gz）
 *   TRAFFIC_COUNT  首都高の MOB の台数（見た目台数。既定 50000、上限 150000。実体は8000台までで遠方は密度）
 *   GROUND_TRAFFIC 一般道の MOB の台数（見た目台数。既定 200000、上限 850000。実体は16000台までで遠方は密度）
 *   BICYCLE_TRAFFIC 自転車 MOB の台数（見た目台数。既定 30000、上限 30000。実体は8000台までで遠方は密度。一般道の左端を時速15〜30kmで走る）
 *                  上限を超えた分は上限に丸め、数値として読めない場合は既定値で起動する
 *   START_HOUR     起動したときのゲーム内の時刻（0〜24、既定 17 = 夕方）
 *   DAY_MINUTES    ゲーム内の1日が現実の何分か（既定 20。0 にすると時刻が止まる）
 *   ADMIN_TOKEN    時刻を変える管理用URL（/admin/time）の合言葉。空なら管理用URLは使えない
 *   ADMIN_USERS    管理画面（/admin・/analysis）に入れるオンラインアカウントのユーザーID（@ の後ろ。カンマ区切り）。
 *                        空なら誰も入れない。変更はサーバーの再起動で反映する
 *   ACCOUNT_API_URL アカウントAPI（PHP）の中継先。既定 http://127.0.0.1:8788、Docker では http://account:80
 *   ACCOUNT_INTERNAL_KEY アカウントAPIの内部付与キー（イベント報酬・管理画面増減をDBへ直接反映する。
 *                        未設定だと付与できない。プレイ参加にはアカウントのログインが必須で、
 *                        hello のトークンをアカウントAPIで検証する。観覧（view）は未ログイン可。
 *                        アクセス統計とチャット履歴の記録・取得にも同じキーを使う）
 *   ACCESS_LOG     アクセス統計の記録（既定オン。0 で止める）
 *   ACCESS_GEOIP_CSV 地域判定用のローカルGeoIP CSV（開始IP,終了IP,国,都道府県／州,市区町村。
 *                        外部サービスへIPは送らない。未設定なら逆プロキシのヘッダだけ使う）
 *   TRUST_PROXY    1 のとき X-Forwarded-For 等の逆プロキシ用ヘッダを常に信用する
 *                        （Cloudflare等の外部逆プロキシ経由の場合。既定は接続元が
 *                        ローカルのときだけ信用する）
 *   NODE_OPTIONS   Node自体の起動オプション。Dockerでは既定
 *                        --max-old-space-size=6144（一都三県規模の全域構築で
 *                        起動時OOMにならないため。実効上限は起動ログに出る）
 *
 * 時刻の変更（例: 12時にして、1日を60分にする）
 *   curl "http://localhost:8787/admin/time?token=合言葉&hour=12&day=60"
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import { createHash, randomBytes } from 'node:crypto'
import { getHeapStatistics } from 'node:v8'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { ServerStats, type TickBreakdown } from './stats.ts'
import { PlayerDistributor, dedupeFocus, mobIntervalTicks, mobRadiusTier, nearIntervalTicks, playerMeta, PLAYER_FAR_EVERY } from './distribution.ts'
import { AccessLogger, clientIp } from './access.ts'
import { ChatLogger } from './chatLog.ts'
import { BootProfiler } from './bootProfile.ts'
import { bootRoads, readRoadInputs } from './roadBoot.ts'
import { densityThreadEnabled, startDensityThread } from './densityThread.ts'
import {
  TrafficSim,
  CongestionTracker,
  SignalPriority,
  type SignalUpdate,
  rateFromDayMinutes,
  sanitizeModel,
  sanitizeCarOptions,
  sanitizeName,
  sanitizeChatText,
  MOB_COUNT_MAX,
  MOB_COUNT_DEFAULT,
  MOB_ENTITY_CAP,
  sanitizeMobCount,
  PROTOCOL_VERSION,
  MIN_SUPPORTED_PROTOCOL,
  WS_CLOSE_UPDATE_REQUIRED,
  WS_CLOSE_LOGIN_REQUIRED,
  sanitizeProtocolVersion,
  CHAT_COOLDOWN_SEC,
  sanitizeHornFreqs,
  sanitizeHornType,
  sanitizePlate,
  sanitizeUserId,
  encodeCongestion,
  encodeCongestionDelta,
  encodeSimsNearMulti,
  encodeViewerMob,
  type ClientMessage,
  type DensityField,
  type GameTime,
  WindModel,
  WeatherModel,
  sanitizeWeatherKind,
  type Ghost,
  type PlayerState,
  type RemotePlayer,
  type ServerEvent,
  type ServerMessage,
  type ViewerPlayer,
} from '@shutoko/shared'

const PORT = Number(process.env.PORT ?? 8787)
const ACCOUNT_API_URL = process.env.ACCOUNT_API_URL ?? 'http://127.0.0.1:8788'
const ACCOUNT_INTERNAL_KEY = process.env.ACCOUNT_INTERNAL_KEY ?? ''
/** アクセス統計（/analysis）の記録。接続ごとにIP・地域・開始／終了をDBへ保管する */
const accessLog = new AccessLogger(ACCOUNT_API_URL, ACCOUNT_INTERNAL_KEY)
/** チャット履歴（/analysis で見る）の記録。30日間DBへ保管する */
const chatLog = new ChatLogger(ACCOUNT_API_URL, ACCOUNT_INTERNAL_KEY)

/** アカウントAPIを叩き、失敗理由も返す（管理画面のアカウント一覧中継用） */
async function accountApiDetailed(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; data: Record<string, unknown> | null }> {
  try {
    const res = await fetch(`${ACCOUNT_API_URL.replace(/\/$/, '')}${path}`, {
      ...init,
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    })
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    return { status: res.status, data }
  } catch {
    return { status: 0, data: null }
  }
}

/** アカウントAPIを叩く（トークン検証・内部付与用） */
async function accountApi(path: string, init: RequestInit = {}): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${ACCOUNT_API_URL.replace(/\/$/, '')}${path}`, {
      ...init,
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    })
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    return res.ok && data?.ok === true ? data : null
  } catch {
    return null
  }
}

/**
 * コイン増減をアカウントDBへ直接反映する（イベント報酬・管理画面調整）。
 * クライアント申告の残高は信用しない。成功したら取引後の絶対残高を返す。
 */
async function internalCoinAdjust(userId: string, delta: number, reason: string, key: string): Promise<number | null> {
  if (!ACCOUNT_INTERNAL_KEY) return null
  const data = await accountApi('/internal/coins/adjust', {
    method: 'POST',
    headers: { 'X-Internal-Key': ACCOUNT_INTERNAL_KEY },
    body: JSON.stringify({ userId, delta, reason, idempotencyKey: key }),
  })
  return typeof data?.coins === 'number' ? data.coins : null
}
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? '../client/dist')
const STATIC_FALLBACK_DIR = process.env.STATIC_FALLBACK_DIR ? resolve(process.env.STATIC_FALLBACK_DIR) : null
const DATA_DIR = resolve(process.env.DATA_DIR ?? '../client/public/data')
// 環境変数の初期値も管理画面と同じ上限で丸める（上限超え・数値でない値で起動できなくならないように）
const envMobCount = (name: string, fallback: number, max: number): number => {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const n = sanitizeMobCount(Number(raw), max)
  if (n === null) {
    console.warn(`${name}=${raw} は数値として読めないため既定の ${fallback} 台で起動します`)
    return fallback
  }
  if (n !== Number(raw)) console.warn(`${name}=${raw} は範囲（0〜${max}台）に丸めて ${n} 台で起動します`)
  return n
}
const TRAFFIC_COUNT = envMobCount('TRAFFIC_COUNT', MOB_COUNT_DEFAULT.express, MOB_COUNT_MAX.express)
const GROUND_TRAFFIC = envMobCount('GROUND_TRAFFIC', MOB_COUNT_DEFAULT.ground, MOB_COUNT_MAX.ground)
const BICYCLE_TRAFFIC = envMobCount('BICYCLE_TRAFFIC', MOB_COUNT_DEFAULT.bicycle, MOB_COUNT_MAX.bicycle)
const TICK = 0.1
const RADIUS = 1500
/** MOB スナップショットの基本配信間隔は distribution.ts の mobIntervalTicks で決める（通常5Hz） */
/** 符号化を使い回す範囲の格子（m）。同じ格子のプレイヤーは同じスナップショットを受け取る */
const ENCODE_CELL_M = 250
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? ''

// ---- ゲーム内の時計 ----
const clock: GameTime = {
  hour: (((Number(process.env.START_HOUR ?? 17) % 24) + 24) % 24) || 0,
  rate: rateFromDayMinutes(Number(process.env.DAY_MINUTES ?? 20)),
}
const timeMessage = () => JSON.stringify({ t: 'time', hour: clock.hour, rate: clock.rate } satisfies ServerMessage)
// ---- 風（気まぐれに吹く。全員に同じ風を配る。物理には使わない） ----
const wind = new WindModel()
const windMessage = () => JSON.stringify({ t: 'wind', ...wind.state } satisfies ServerMessage)
// ---- 天気（気まぐれに変わる。全員に同じ天気を配る） ----
const weather = new WeatherModel()
const weatherMessage = () => JSON.stringify({ t: 'weather', ...weather.state } satisfies ServerMessage)
const fmtHour = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`

// ---- 交通シミュレーション ----
/** 起動工程の計測（工程別の時間・件数・メモリ・GC。BOOT_PROFILE=1 で詳しい表を出す） */
const boot = new BootProfiler()
let roadInputs = readRoadInputs(DATA_DIR)
if (!roadInputs) {
  console.error(`道路データがありません: ${join(DATA_DIR, 'road', 'network.bin')}\n先に npm run data を実行してください。`)
  process.exit(1)
}
boot.mark('read-files', null, roadInputs.network.length)
// 道路網は、静的な表をまとめた道路網イメージから作る。通常はキャッシュ（SIM_CACHE_DIR）を読むだけで、
// 有向エッジ342万本の構築はしない。キャッシュがなければ network.bin から直接作って保存する。
// 経路と失敗時の戻り方は roadBoot.ts、形式と一致の検証は docs/r3-claude-server-core.md
const useDensityThread = densityThreadEnabled()
const roads = bootRoads(roadInputs, boot, process.env, useDensityThread)
roadInputs = null // network.bin の中身（約77MB）を抱え続けない
const { net, buildingCoverage, events: eventPlaces } = roads
const sim = new TrafficSim(net, { count: TRAFFIC_COUNT, entityCap: MOB_ENTITY_CAP.express, sharedDensity: useDensityThread })
boot.mark('traffic-express', TRAFFIC_COUNT, sim.vehicles.length)
// 一般道の MOB（番号は 100万から）
const ground = new TrafficSim(net, { count: GROUND_TRAFFIC, mode: 'ground', idBase: 1_000_000, entityCap: MOB_ENTITY_CAP.ground, sharedDensity: useDensityThread })
boot.mark('traffic-ground', GROUND_TRAFFIC, ground.vehicles.length)
// 自転車 MOB（番号は 200万から。一般道の左端を走り、首都高・橋・トンネルには入らない。
// 車とは別シミュレーションなので、車は自転車の右を追い越せて渋滞の原因にならない。
// 2026-12-26から車と同じく遠方は密度・近傍だけ実体（実体上限8000台））
const bicycle = new TrafficSim(net, { count: BICYCLE_TRAFFIC, mode: 'bicycle', idBase: 2_000_000, entityCap: MOB_ENTITY_CAP.bicycle, sharedDensity: useDensityThread })
boot.mark('traffic-bicycle', BICYCLE_TRAFFIC, bicycle.vehicles.length)
// 信号優先制御（自動運転車の接近でサーバーが位相をずらす。MOB も同じ実効色を見る）
const signalPriority = new SignalPriority(net)
// 渋滞方向優先（感応制御）の需要は一般道MOBの待ち行列から取る
signalPriority.demandProvider = () => ground.signalQueueDemand()
ground.signalControl = signalPriority.control
bicycle.signalControl = signalPriority.control
boot.mark('signal-priority', net.allEdgeCount, net.signalStats.groups)
// 渋滞情報（地図の黄色・赤い線）。2秒ごとに集計して全員へ配る
const congestion = new CongestionTracker(net)
// 抜き打ちイベント地点の候補（停車・到達できる下道。首都高・ランプ・トンネル・施設内の道と、
// 立体の建物が入っていない地域は除く。開催時に拾った地点でも再判定する）は eventPlaces。
// 従来経路で作ったときだけ、ここで型付き配列へ詰め替えて Edge オブジェクトを捨てる
roads.afterSims([sim, ground, bicycle, signalPriority])
// 遠方MOBの密度の計算は、tick と tick の間に別スレッドで先に済ませる（結果は同じ。densityThread.ts）。
// 密度モデルは台数の設定で後から作られることもあるので、毎tickの終わりに確かめて繋ぐ
const densityLinked = new Set<DensityField>()
let densityThreadOk = useDensityThread
function beginDensitySteps(): void {
  if (!densityThreadOk) return
  const fresh: DensityField[] = []
  for (const s of [sim, ground, bicycle]) if (s.densityField && !densityLinked.has(s.densityField)) fresh.push(s.densityField)
  if (fresh.length) {
    for (const f of fresh) densityLinked.add(f)
    startDensityThread(fresh, (reason) => {
      densityThreadOk = false
      console.warn(`[密度] 別スレッドを使えないため、同じスレッドで計算します（${reason}）`)
    })
  }
  sim.beginDensityStep()
  ground.beginDensityStep()
  bicycle.beginDensityStep()
}
// ---- 管理画面（/admin・/analysis） ----
// 入れるのは、環境変数 ADMIN_USERS に書いたユーザーIDのオンラインアカウントだけ。
// プレイヤー名は誰でも同じ名前に変えられるので使わない。
// ユーザーIDは DB 上で大文字・小文字を区別せず一意なので、小文字にそろえて比べる
const ADMIN_USERS = new Set(
  (process.env.ADMIN_USERS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/^@/, '').toLowerCase())
    .filter((s) => s !== ''),
)
/** 管理画面から切り替えられる設定（再起動で既定に戻る。永続化はしない） */
const adminSettings = { signalPriority: true, idleSaver: true, farMobSaver: true }
// ---- サーバー抜き打ちイベント ----
// 30分に1回、ランダムな下道の場所（半径100m）を10分間対象にし、期間内に一瞬でも
// 入ったプレイヤーへ報酬（1000〜5000コイン、500刻み）を付与する。
// 期間中に地図ジャンプをしたプレイヤーは対象外（クライアント申告＋位置の跳び検知）。
// 最初の開催は起動後10〜30分のランダムな時点（抜き打ち感のため）。
const EVENT_INTERVAL_MS = 30 * 60 * 1000
const EVENT_DURATION_MS = 10 * 60 * 1000
const EVENT_RADIUS_M = 100
interface ActiveEvent extends Omit<ServerEvent, 'remainSec'> {
  endsAt: number
  achieved: Set<number>
  jumped: Set<number>
}
let activeEvent: ActiveEvent | null = null
let nextEventAt = Date.now() + (10 + Math.random() * 20) * 60 * 1000
let eventSeq = 0
/** 管理画面のセッション（トークン → 有効期限 ms とユーザーID）。サーバー再起動で全て切れる */
const adminSessions = new Map<string, { exp: number; userId: string }>()
console.log(
  `道路 ${net.edgeCount} 本・有向エッジ ${net.allEdgeCount} 本 / MOB 首都高 ${TRAFFIC_COUNT} 台・一般道 ${GROUND_TRAFFIC} 台・自転車 ${BICYCLE_TRAFFIC} 台`,
)
const compactStats = net.compactForSimulation()
const bootMs = Math.round(performance.now() - boot.startedAt)
for (const line of roads.notes) console.log(line)
console.log(
  `[起動] 道路網と交通の準備 ${(bootMs / 1000).toFixed(1)}秒（${{ cache: 'キャッシュ', build: '直接構築', legacy: '従来の構築' }[roads.source]}）/ 有向エッジ${compactStats.edges}本・折れ線${compactStats.points}点・道路データ約${Math.round(compactStats.csrBytes / 1048576)}MB / イベント候補${eventPlaces.length}件`,
)
for (const line of boot.finish()) console.log(line)
// ヒープ上限の実効値（NODE_OPTIONS の --max-old-space-size が効いているかの確認用。
// キャッシュ・直接構築なら Node の既定値でも足りる。従来の構築に切り替わったときだけ6GBが要る）
console.log(
  `[メモリ] Nodeヒープ上限 約${Math.round(getHeapStatistics().heap_size_limit / 1048576)}MB / 使用中 約${Math.round(process.memoryUsage().heapUsed / 1048576)}MB / RSS 約${Math.round(process.memoryUsage().rss / 1048576)}MB`,
)

// ---- HTTP（静的ファイル配信） ----
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

/** 圧縮すると小さくなるファイル（地図・建物のデータなど） */
const COMPRESSIBLE = new Set(['.bin', '.json', '.js', '.css', '.html', '.svg', '.webmanifest'])
/**
 * 圧縮済みデータの置き場。
 * 以前はメモリに 300MB まで溜めていたが、23区全域のデータ（建物だけで 200MB 超）では
 * 常に上限まで埋まってサーバーのメモリを圧迫していた。圧縮結果は一時フォルダ（GZ_CACHE_DIR）の
 * ファイルに書いておき、そこからストリームで送る。メモリには最近使った小さいものだけ 48MB まで置く。
 * 対応しているブラウザには Brotli（gzip より1〜2割小さい）を優先し、なければ gzip。
 * 圧縮は初回だけ行ってキャッシュするため、品質は圧縮率寄りにしてよい
 */
const GZ_CACHE_DIR = process.env.GZ_CACHE_DIR ?? join(tmpdir(), 'shutoko-gz')
let gzDiskOk = true
try {
  mkdirSync(GZ_CACHE_DIR, { recursive: true })
} catch {
  gzDiskOk = false
}
const GZ_MEM_MAX = 48e6
const gzCache = new Map<string, { mtime: number; data: Buffer }>()
let gzCacheBytes = 0

/** 圧縮済みの中身（メモリにあれば Buffer）か、ディスク上の圧縮済みファイルのパスと大きさ */
function gzipped(file: string, mtime: number, encoding: 'br' | 'gzip' = 'gzip'): { data: Buffer } | { path: string; size: number } {
  const cacheKey = file + '|' + encoding
  const hit = gzCache.get(cacheKey)
  if (hit && hit.mtime === mtime) {
    // 最近使ったものを後ろへ（古いものから捨てるため）
    gzCache.delete(cacheKey)
    gzCache.set(cacheKey, hit)
    return { data: hit.data }
  }
  const diskPath =
    join(GZ_CACHE_DIR, createHash('sha1').update(file).digest('hex') + '-' + Math.floor(mtime) + (encoding === 'br' ? '.br' : '.gz'))
  if (gzDiskOk && existsSync(diskPath)) return { path: diskPath, size: statSync(diskPath).size }
  const raw = readFileSync(file)
  const data =
    encoding === 'br'
      ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } })
      : gzipSync(raw, { level: 6 })
  if (gzDiskOk) {
    try {
      writeFileSync(diskPath, data)
    } catch {
      gzDiskOk = false
    }
  }
  // 小さいもの（index.html・JSON 等）だけメモリにも置く
  if (data.length < 4e6) {
    if (hit) gzCacheBytes -= hit.data.length
    gzCache.delete(cacheKey)
    gzCache.set(cacheKey, { mtime, data })
    gzCacheBytes += data.length
    for (const [k, v] of gzCache) {
      if (gzCacheBytes <= GZ_MEM_MAX) break
      gzCache.delete(k)
      gzCacheBytes -= v.data.length
    }
  }
  return { data }
}

function sendFile(req: IncomingMessage, res: ServerResponse, file: string): boolean {
  if (!existsSync(file)) return false
  const st = statSync(file)
  if (!st.isFile()) return false
  // ファイル名にハッシュが付いている assets/ は長くキャッシュ。データ（/data/）は
  // 5分キャッシュ＋その後1時間は古いものを出しながら裏で確認（stale-while-revalidate）し、
  // 確認は ETag の 304 で済ませる。以前は no-cache で ETag もなかったため、
  // 再訪のたびに道路・建物データを全部ダウンロードし直していた（自宅回線の無駄）。
  // index.html・sw.js は従来どおり毎回確認（更新をすぐ反映するため。ETag で 304 になる）
  const immutable = file.includes(`${sep}assets${sep}`)
  const isData = file.startsWith(DATA_DIR + sep)
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`
  const headers: Record<string, string> = {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': immutable
      ? 'public, max-age=31536000, immutable'
      : isData
        ? 'public, max-age=300, stale-while-revalidate=3600'
        : 'no-cache',
    ETag: etag,
    Vary: 'Accept-Encoding',
  }
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers)
    res.end()
    return true
  }
  // 建物データ（LOD2）は圧縮すると 1/3 くらいになるので、対応しているブラウザには圧縮して送る
  const accept = String(req.headers['accept-encoding'] ?? '')
  const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null
  if (COMPRESSIBLE.has(extname(file)) && st.size > 1024 && encoding) {
    const z = gzipped(file, st.mtimeMs, encoding)
    if ('data' in z) {
      res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': String(z.data.length) })
      res.end(z.data)
    } else {
      res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': String(z.size) })
      createReadStream(z.path).pipe(res)
    }
    return true
  }
  res.writeHead(200, headers)
  createReadStream(file).pipe(res)
  return true
}

/**
 * ページごとのメタタグ・OGP（トップ /・紹介 /about・観覧 /view）。
 * SPA の index.html はトップ用の内容が書いてあるので、/about・/view へ
 * 直接アクセスしたとき（SNS のクローラーは JS を実行しない）は、配信時に
 * ここで title・description・og:*・twitter:*・canonical を書き換えて返す。
 * ドメインは https://kei.enoki.xyz 前提で、og:url・og:image は絶対URL。
 * 画像は apps/client/public/images/ogp/ の 1200×630 JPEG
 * （元画像: top=images/hero.webp、about=store/google-play/feature-graphic.png、
 *   view=images/aerial.webp。WebP は一部のSNSが読めないため JPEG にしている）。
 * 文面を変えるときは index.html（トップ）とクライアントの router.ts も合わせること。
 */
const SITE_ORIGIN = 'https://kei.enoki.xyz'
interface PageMeta { title: string; description: string; image: string; imageAlt: string }
const PAGE_META: Record<string, PageMeta> = {
  '/': {
    title: 'Kei Drive ― 実在の街を、みんなで走る。',
    description:
      '実在の日本を100km超再現したオープンワールドを、みんなで走るマルチプレイ・ドライブゲーム。自分の家まで走って帰れる。ブラウザ・Android・Windowsで遊べます。',
    image: `${SITE_ORIGIN}/images/ogp/top.jpg`,
    imageAlt: '黄色い軽自動車ナンバープレートのアイコンと、実在の街を走るドライブゲーム Kei Drive',
  },
  '/about': {
    title: 'Kei Drive ― 実在の街を、みんなで走る。紹介',
    description:
      '実在の街を、みんなで走る。実在の日本を100km超再現したオープンワールドをマルチプレイで走り、自分の家まで帰れるドライブゲームです。',
    image: `${SITE_ORIGIN}/images/ogp/about.jpg`,
    imageAlt: '黄色い軽自動車ナンバープレートのアイコンと、実在の街を走るドライブゲーム Kei Drive',
  },
  '/view': {
    title: '観覧 — Kei Drive | 東京の交通をリアルタイムで見る',
    description:
      'Kei Driveの観覧画面。全体地図の上に全MOBと全プレイヤーの位置をリアルタイム表示し、サーバー負荷も確認できます。プレイせずに東京の交通を眺められます。',
    image: `${SITE_ORIGIN}/images/ogp/view.jpg`,
    imageAlt: '上空から見た東京の街並みと、窓明かりのビル群の中を走る都市高速',
  },
}

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** index.html のメタタグをページごとの内容へ書き換える */
function applyPageMeta(html: string, path: string, meta: PageMeta): string {
  const url = SITE_ORIGIN + (path === '/' ? '/' : path)
  const set = (attr: string, key: string, value: string) => {
    const re = new RegExp(`(<meta ${attr}="${key}" content=")[^"]*(")`)
    html = html.replace(re, `$1${escapeAttr(value)}$2`)
  }
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeAttr(meta.title)}</title>`)
  set('name', 'description', meta.description)
  set('property', 'og:title', meta.title)
  set('property', 'og:description', meta.description)
  set('property', 'og:url', url)
  set('property', 'og:image', meta.image)
  set('property', 'og:image:alt', meta.imageAlt)
  set('name', 'twitter:title', meta.title)
  set('name', 'twitter:description', meta.description)
  set('name', 'twitter:image', meta.image)
  set('name', 'twitter:image:alt', meta.imageAlt)
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${escapeAttr(url)}$2`)
  return html
}

/** 書き換え済み index.html のキャッシュ（元ファイルの更新時刻が変わったら作り直す） */
const indexCache = new Map<string, { file: string; mtime: number; body: Buffer; gz: Buffer }>()

/**
 * 静的ファイルの実パス解決。STATIC_DIR（current）になければ
 * STATIC_FALLBACK_DIR（previous）を見る。クライアント差し替え直後でも
 * 古いクライアントが旧ハッシュ付き asset を取得できるようにするため。
 * パスは呼び出し側で正規化済み（../ は除去済み）であること
 */
function resolveStaticFile(relPath: string): string | null {
  const current = join(STATIC_DIR, relPath)
  if (existsSync(current)) return current
  if (STATIC_FALLBACK_DIR) {
    const previous = join(STATIC_FALLBACK_DIR, relPath)
    if (existsSync(previous)) return previous
  }
  return null
}

/** 静的ファイルを current → previous の順で探して配信する */
function sendStaticFile(req: IncomingMessage, res: ServerResponse, relPath: string): boolean {
  const file = resolveStaticFile(relPath)
  return file !== null && sendFile(req, res, file)
}

/** SPA の入口（index.html）を、ページごとのメタタグに書き換えて返す */
function sendIndex(req: IncomingMessage, res: ServerResponse, path: string): boolean {
  const file = resolveStaticFile('index.html')
  if (file === null) return false
  const meta = PAGE_META[path] ?? PAGE_META['/']
  const mtime = statSync(file).mtimeMs
  // current symlink の差し替え（クライアント高速デプロイ）でも確実に
  // 作り直すため、実パス（realpath）もキャッシュ判定に入れる。
  // mtime だけだと同ミリ秒に作られた release 同士で古い本文が残る
  let realFile = file
  try { realFile = realpathSync(file) } catch { /* そのまま */ }
  let hit = indexCache.get(path)
  if (!hit || hit.mtime !== mtime || hit.file !== realFile) {
    const body = Buffer.from(applyPageMeta(readFileSync(file, 'utf8'), PAGE_META[path] ? path : '/', meta), 'utf8')
    hit = { file: realFile, mtime, body, gz: gzipSync(body, { level: 6 }) }
    indexCache.set(path, hit)
  }
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
    Vary: 'Accept-Encoding',
  }
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': String(hit.gz.length) })
    res.end(hit.gz)
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': String(hit.body.length) })
    res.end(hit.body)
  }
  return true
}

/** アクセス統計でページ表示として数える画面（/admin・/analysis 自体は除く） */
const PAGE_ROUTES = new Set([
  '/', '/about', '/view', '/play', '/settings', '/profile', '/violations',
  '/account', '/info', '/credits', '/stats',
])

const stats = new ServerStats()

/** 走っているプレイヤーの人数（観覧画面の接続は数えない） */
function playerCount(): number {
  let n = 0
  for (const c of clients.values()) if (c.player) n++
  return n
}


/**
 * アカウントAPI（PHP + MySQL、別コンテナ）への中継。
 * ブラウザは同一オリジンの /account-api/* だけを叩き、ここから
 * ACCOUNT_API_URL へ転送する。https の本番ページから平文 HTTP の
 * 8788 番ポートへ直接 fetch すると TLS 不一致・ポート未公開で失敗し、
 * ボタンが無反応に見えるため、この経路を正とする。
 * アカウント側が起動していない場合は、理由つきの JSON を必ず返す。
 */
function accountApiProxy(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const fail = (status: number, error: string) => {
    if (res.headersSent) { res.destroy(); return }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ ok: false, error }))
  }
  let target: URL
  try {
    target = new URL(ACCOUNT_API_URL)
  } catch {
    fail(502, 'アカウントAPIの中継先（ACCOUNT_API_URL）が不正です')
    return
  }
  const upstreamPath = (url.pathname.slice('/account-api'.length) || '/') + url.search
  const headers = { ...req.headers, host: target.host }
  delete headers.connection
  const doRequest = target.protocol === 'https:' ? httpsRequest : httpRequest
  const upstream = doRequest(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: upstreamPath,
      method: req.method ?? 'GET',
      headers,
      timeout: 15_000,
    },
    (up) => {
      const outHeaders = { ...up.headers }
      delete outHeaders.connection
      delete outHeaders['transfer-encoding']
      res.writeHead(up.statusCode ?? 502, outHeaders)
      up.pipe(res)
    },
  )
  upstream.on('timeout', () => {
    upstream.destroy()
    fail(504, 'アカウントサーバーから応答がありません。アカウント側（MySQL + PHP）が起動しているか確認してください')
  })
  upstream.on('error', (e) => {
    console.error(`アカウントAPIへ中継できません (${ACCOUNT_API_URL}): ${e.message}`)
    fail(502, 'アカウントサーバーに接続できません。アカウント側（MySQL + PHP）が起動しているか確認してください')
  })
  req.pipe(upstream)
}

const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '')
  if (path.startsWith('/data/')) {
    if (sendFile(req, res, join(DATA_DIR, path.slice('/data/'.length)))) return
  } else if (path === '/healthz/live' || path === '/healthz/ready') {
    // listen は道路網構築・交通初期化の完了後なので、ここに応答できる時点で
    // 準備完了。構築中は接続自体できない（準備未完了を正常と偽装しない）。
    // live は生存、ready は切替判定用（版数と起動所要を含む）
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(path === '/healthz/live'
      ? { ok: true, live: true }
      : { ok: true, ready: true, protocol: PROTOCOL_VERSION, minProtocol: MIN_SUPPORTED_PROTOCOL, bootMs, roads: roads.source, uptimeSec: Math.floor(process.uptime()) }))
    return
  } else if (path === '/health') {
    // アプリ（Android・Windows）の設定画面から確認できるように、ほかのサイトからの読み取りも許可
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' })
    res.end(JSON.stringify({ ok: true, ready: true, bootMs, players: playerCount(), vehicles: sim.activeCount + ground.activeCount + bicycle.activeCount, time: fmtHour(clock.hour), weather: weather.state.weather, congestion: congestion.segments().length, protocol: PROTOCOL_VERSION, minProtocol: MIN_SUPPORTED_PROTOCOL }))
    return
  } else if (path === '/stats.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' })
    res.end(
      JSON.stringify(
        stats.snapshot({
          players: playerCount(),
          vehicles: sim.activeCount + ground.activeCount + bicycle.activeCount,
          time: fmtHour(clock.hour),
          mobLod: {
            near: sim.lodCounts.near + ground.lodCounts.near + bicycle.lodCounts.near,
            mid: sim.lodCounts.mid + ground.lodCounts.mid + bicycle.lodCounts.mid,
            far: sim.lodCounts.far + ground.lodCounts.far + bicycle.lodCounts.far + Math.round(sim.densityCount + ground.densityCount + bicycle.densityCount),
          },
        }),
      ),
    )
    return
  } else if (path === '/admin/time') {
    adminTime(url, res)
    return
  } else if (path === '/account-api' || path.startsWith('/account-api/')) {
    accountApiProxy(req, res, url)
    return
  } else if (path.startsWith('/admin/api/')) {
    void adminApi(req, res, path)
    return
  } else {
    // トップ・紹介・観覧はページごとのメタタグ・OGPに書き換えた index.html を返す
    const pagePath = path.length > 1 ? path.replace(/\/+$/, '') : path
    // アクセス統計: 既知の画面のページ表示だけを数える（静的ファイル・データ・
    // 管理画面・統計画面自体は数えない）
    const recordPage = () => {
      if (req.method === 'GET' && PAGE_ROUTES.has(pagePath)) accessLog.page(req, pagePath)
    }
    if (PAGE_META[pagePath]) {
      if (sendIndex(req, res, pagePath)) {
        recordPage()
        return
      }
    } else if (sendStaticFile(req, res, path)) {
      return
    } else if (sendIndex(req, res, pagePath)) {
      // SPA のほかの画面（/play 等）はトップ用のメタタグのまま返す
      recordPage()
      return
    }
  }
  res.writeHead(404)
  res.end('not found')
})

/** 時刻を変える管理用URL。?token=合言葉&hour=時刻&day=1日の長さ（分） */
function adminTime(url: URL, res: import('node:http').ServerResponse): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (!ADMIN_TOKEN || url.searchParams.get('token') !== ADMIN_TOKEN) {
    res.writeHead(403)
    res.end(JSON.stringify({ ok: false, error: ADMIN_TOKEN ? '合言葉が違います' : 'ADMIN_TOKEN が設定されていません' }))
    return
  }
  const hour = url.searchParams.get('hour')
  const day = url.searchParams.get('day')
  if (hour !== null && Number.isFinite(Number(hour))) clock.hour = ((Number(hour) % 24) + 24) % 24
  if (day !== null && Number.isFinite(Number(day))) clock.rate = rateFromDayMinutes(Number(day))
  const msg = timeMessage()
  for (const c of clients.values()) sendRaw(c.ws, msg)
  console.log(`時刻を変更: ${fmtHour(clock.hour)}（1日 ${clock.rate > 0 ? (24 / clock.rate / 60).toFixed(1) + '分' : '停止'}）`)
  res.writeHead(200)
  res.end(JSON.stringify({ ok: true, time: fmtHour(clock.hour), dayMinutes: clock.rate > 0 ? 24 / clock.rate / 60 : 0 }))
}


// ---- 管理画面 API（/admin/api/*）----
// ログイン中のオンラインアカウントが ADMIN_USERS に載っていれば、
// HttpOnly Cookie のセッションを発行する（verifyAdminToken・adminApi）。
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000

function adminJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}

function adminSessionToken(req: IncomingMessage): string | null {
  const cookie = String(req.headers.cookie ?? '')
  for (const part of cookie.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === 'admin_session') return rest.join('=')
  }
  return null
}

/** 認証済みのセッションのユーザーID（なければ null） */
function adminUserOf(req: IncomingMessage): string | null {
  const token = adminSessionToken(req)
  if (!token) return null
  const session = adminSessions.get(token)
  if (!session || session.exp < Date.now()) {
    adminSessions.delete(token)
    return null
  }
  return session.userId
}

/**
 * アカウントのトークンから、管理画面に入れるユーザーIDを確かめる。
 * 無効化されたアカウント・期限切れのトークンはアカウントAPIが 401 を返す
 */
async function verifyAdminToken(token: string): Promise<{ userId: string } | { status: number; error: string }> {
  if (ADMIN_USERS.size === 0) {
    return { status: 403, error: '管理画面に入れるアカウントが設定されていません（環境変数 ADMIN_USERS）' }
  }
  if (!token) return { status: 401, error: 'オンラインアカウントでログインしてください' }
  let userId: unknown
  try {
    const r = await fetch(`${ACCOUNT_API_URL.replace(/\/$/, '')}/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    })
    if (r.status === 401 || r.status === 403) {
      return { status: 401, error: 'ログインの期限が切れています。もう一度ログインしてください' }
    }
    const data = (await r.json()) as { ok?: boolean; user?: { userId?: unknown } } | null
    if (r.ok && data?.ok === true) userId = data.user?.userId
  } catch {
    // 下でまとめて返す
  }
  if (typeof userId !== 'string' || !userId) {
    return { status: 502, error: 'アカウントを確認できませんでした（アカウント側（MySQL + PHP）が起動しているか確認してください）' }
  }
  if (!ADMIN_USERS.has(userId.toLowerCase())) {
    return { status: 403, error: `@${userId} には管理画面に入る権限がありません` }
  }
  return { userId }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody) => {
    let data = ''
    req.on('data', (chunk: Buffer) => {
      data += chunk
      if (data.length > 16384) req.destroy()
    })
    req.on('end', () => {
      try {
        const parsed: unknown = JSON.parse(data || '{}')
        resolveBody(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {})
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () => resolveBody({}))
  })
}

function adminState() {
  return {
    ok: true,
    settings: {
      expressCount: sim.targetCount,
      groundCount: ground.targetCount,
      bicycleCount: bicycle.targetCount,
      hour: clock.hour,
      time: fmtHour(clock.hour),
      dayMinutes: clock.rate > 0 ? 24 / clock.rate / 60 : 0,
      weather: weather.state.weather,
      weatherFixed: weather.fixedKind,
      signalPriority: adminSettings.signalPriority,
      idleSaver: adminSettings.idleSaver,
      farMobSaver: adminSettings.farMobSaver,
    },
    event: activeEvent
      ? {
          id: activeEvent.id,
          name: activeEvent.name,
          x: Math.round(activeEvent.x),
          z: Math.round(activeEvent.z),
          radius: activeEvent.radius,
          reward: activeEvent.reward,
          remainSec: Math.max(0, Math.round((activeEvent.endsAt - Date.now()) / 1000)),
          achievedCount: activeEvent.achieved.size,
          jumpedCount: activeEvent.jumped.size,
        }
      : null,
    nextEventInSec: activeEvent ? null : Math.max(0, Math.round((nextEventAt - Date.now()) / 1000)),
    players: [...clients.values()]
      .filter((c) => c.player || c.viewer)
      .map((c) => ({
        id: c.id,
        name: c.player?.name ?? '(観覧)',
        // 表示ID（名前の付近に @xxxxx と出す。観覧・未ログインは null）
        userId: c.player ? (sanitizeUserId(c.userId) ?? null) : null,
        viewer: c.viewer && !c.player,
        auto: c.auto,
        speedKmh: c.player ? Math.round(Math.abs(c.player.v) * 3.6) : 0,
        // コイン残高（ログイン時にアカウントDBから取得し、増減のたびに更新）
        coins: c.player ? c.coins : null,
      })),
  }
}

async function adminApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const method = req.method ?? 'GET'
  if (path === '/admin/api/check' && method === 'POST') {
    // トップページで管理画面への導線を出すかどうかの確認用。
    // セッションは発行も破棄もせず、自分のアカウントが ADMIN_USERS に
    // 載っているかどうかだけを返す（理由や他人の情報は出さない）
    const body = await readJsonBody(req)
    const result = await verifyAdminToken(typeof body.token === 'string' ? body.token : '')
    adminJson(res, 200, { ok: true, admin: 'userId' in result })
    return
  }
  if (path === '/admin/api/login' && method === 'POST') {
    // オンラインアカウントのトークンを確かめ、ADMIN_USERS にいれば Cookie のセッションを発行する
    const body = await readJsonBody(req)
    const result = await verifyAdminToken(typeof body.token === 'string' ? body.token : '')
    // 別のアカウントに切り替えたときに前の人のまま入れないよう、今のセッションは必ず捨てる
    const old = adminSessionToken(req)
    if (old) adminSessions.delete(old)
    if (!('userId' in result)) {
      adminJson(res, result.status, { ok: false, error: result.error }, {
        'Set-Cookie': 'admin_session=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0',
      })
      return
    }
    const now = Date.now()
    for (const [k, s] of adminSessions) if (s.exp < now) adminSessions.delete(k)
    const token = randomBytes(32).toString('hex')
    adminSessions.set(token, { exp: now + ADMIN_SESSION_MS, userId: result.userId })
    const secure = String(req.headers['x-forwarded-proto'] ?? '').includes('https') ? '; Secure' : ''
    adminJson(res, 200, { ...adminState(), adminUser: result.userId }, {
      'Set-Cookie': `admin_session=${token}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${ADMIN_SESSION_MS / 1000}${secure}`,
    })
    console.log(`管理画面にログインしました（@${result.userId}）`)
    return
  }
  if (!adminUserOf(req)) {
    adminJson(res, 401, { ok: false, error: 'ログインが必要です' })
    return
  }
  if (path === '/admin/api/analysis' && method === 'GET') {
    // アクセス統計（/analysis）。リアルタイム接続数はこのサーバーの現在値、
    // 過去1ヶ月の集計はアカウントDB（access_sessions）から取る。
    // IPアドレスを含む生データは出さず、集計だけを返す
    const daysParam = Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('days') ?? 30)
    const days = Number.isFinite(daysParam) ? Math.max(1, Math.min(366, Math.round(daysParam))) : 30
    const summary = await accessLog.summary(days)
    let viewers = 0
    let pending = 0
    for (const c of clients.values()) {
      if (c.viewer && !c.player) viewers++
      else if (!c.player) pending++
    }
    adminJson(res, 200, {
      ok: true,
      realtime: { players: playerCount(), viewers, pending, connections: clients.size },
      recording: accessLog.status(),
      summary,
      summaryError: summary
        ? null
        : accessLog.status().problem ??
          'アカウントAPIから集計を取得できませんでした（アカウント側（MySQL + PHP）が起動しているか確認してください）',
    })
    return
  }
  if (path === '/admin/api/chat' && method === 'GET') {
    // 過去30日のチャット履歴（新しい順。続きは beforeAt / beforeId）
    const params = new URL(req.url ?? '/', 'http://localhost').searchParams
    const limit = Number(params.get('limit') ?? 100)
    const beforeAt = Number(params.get('beforeAt') || NaN)
    const history = await chatLog.history({
      limit: Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.round(limit))) : 100,
      beforeAt: Number.isFinite(beforeAt) ? beforeAt : null,
      beforeId: (params.get('beforeId') ?? '').slice(0, 64),
      query: (params.get('q') ?? '').slice(0, 100),
    })
    if (!history) {
      adminJson(res, 200, {
        ok: false,
        error:
          chatLog.problem ??
          'アカウントAPIからチャット履歴を取得できませんでした（アカウント側（MySQL + PHP）が起動・更新されているか確認してください）',
      })
      return
    }
    adminJson(res, 200, {
      ok: true,
      ...history,
      recording: chatLog.status(),
    })
    return
  }
  if (path === '/admin/api/chat' && method === 'POST') {
    // 管理者（admin）として全プレイヤーへチャットを送る（/analysis のチャット履歴から）。
    // ここへ来る時点で管理セッション認証済み（セッションは ADMIN_USERS のアカウントにだけ発行）なので、
    // 一般ユーザーは送れない。通常チャットの60秒クールダウンと5コイン消費は付けない
    const adminUser = adminUserOf(req) as string
    const body = await readJsonBody(req)
    const text = sanitizeChatText(body.text)
    if (!text) {
      adminJson(res, 400, { ok: false, error: '本文を入力してください' })
      return
    }
    const now = Date.now()
    const out = JSON.stringify({
      t: 'chat',
      id: 0,
      name: '管理者（admin）',
      userId: adminUser,
      text,
      admin: true,
    } satisfies ServerMessage)
    let recipients = 0
    for (const o of clients.values()) {
      if (o.player && !o.viewer && o.chat) {
        sendRaw(o.ws, out)
        recipients++
      }
    }
    // 履歴にも通常チャットと同じ形で残す（絞り込みにそのまま乗る）
    chatLog.record({ userId: adminUser, userName: '管理者（admin）', text, ip: clientIp(req), sentAt: now })
    console.log(`管理者チャットを送信しました（@${adminUser}、${recipients}人へ）`)
    adminJson(res, 200, { ok: true, recipients, recording: chatLog.status() })
    return
  }
  if (path === '/admin/api/accounts' && method === 'GET') {
    // 有効アカウント一覧。ここへ来る時点で管理セッション認証済み
    // （セッションは ADMIN_USERS のアカウントにだけ発行）なので、
    // role=admin でなくても ADMIN_USERS に載っていれば見られる。
    // 一覧自体はアカウントAPI（MySQL）側にあるため、内部キーで中継する
    if (!ACCOUNT_INTERNAL_KEY) {
      adminJson(res, 502, {
        ok: false,
        error: 'アカウント一覧を取得できませんでした（ACCOUNT_INTERNAL_KEY が未設定です。role=admin のアカウントでは従来経路で取得できます）',
      })
      return
    }
    const includeDisabled = new URL(req.url ?? '/', 'http://localhost').searchParams.get('includeDisabled') === '1'
    const { status, data } = await accountApiDetailed('/internal/admin/users', {
      method: 'POST',
      headers: { 'X-Internal-Key': ACCOUNT_INTERNAL_KEY },
      body: JSON.stringify({ includeDisabled }),
    })
    if (status !== 200 || data?.ok !== true) {
      adminJson(res, 502, {
        ok: false,
        error:
          typeof data?.error === 'string'
            ? `アカウント一覧を取得できませんでした（${data.error}）`
            : 'アカウント一覧を取得できませんでした（アカウント側（MySQL + PHP）が起動・更新されているか確認してください）',
      })
      return
    }
    adminJson(res, 200, { ok: true, users: Array.isArray(data.users) ? data.users : [] })
    return
  }
  if (path === '/admin/api/accounts/status' && method === 'POST') {
    // アカウントの無効化・有効化（ADMIN_USERS の管理セッション認証済みのみ）。
    // 自分自身と、ADMIN_USERS に載っているアカウントの無効化はここで止める
    // （role=admin の無効化禁止はアカウントAPI側でも見る）
    const adminUser = adminUserOf(req) as string
    const body = await readJsonBody(req)
    const userId = typeof body.userId === 'string' ? body.userId.trim() : ''
    const disabled = body.disabled === true
    if (!userId) {
      adminJson(res, 400, { ok: false, error: '対象のアカウントが指定されていません' })
      return
    }
    if (disabled && ADMIN_USERS.has(userId.toLowerCase())) {
      adminJson(res, 400, {
        ok: false,
        error:
          userId.toLowerCase() === adminUser.toLowerCase()
            ? '自分自身のアカウントは無効化できません'
            : '管理画面に入れるアカウント（ADMIN_USERS）は無効化できません',
      })
      return
    }
    if (!ACCOUNT_INTERNAL_KEY) {
      adminJson(res, 502, {
        ok: false,
        error: 'アカウントを変更できませんでした（ACCOUNT_INTERNAL_KEY が未設定です。role=admin のアカウントでは従来経路で変更できます）',
      })
      return
    }
    const { status, data } = await accountApiDetailed('/internal/admin/users/status', {
      method: 'POST',
      headers: { 'X-Internal-Key': ACCOUNT_INTERNAL_KEY },
      body: JSON.stringify({ actorUserId: adminUser, userId, disabled }),
    })
    if (status !== 200 || data?.ok !== true) {
      adminJson(res, status >= 400 && status < 500 ? status : 502, {
        ok: false,
        error:
          typeof data?.error === 'string'
            ? data.error
            : 'アカウントを変更できませんでした（アカウント側（MySQL + PHP）が起動・更新されているか確認してください）',
      })
      return
    }
    console.log(`管理画面からアカウント @${userId} を${disabled ? '無効化' : '有効化'}しました（@${adminUser}）`)
    adminJson(res, 200, { ok: true })
    return
  }
  if (path === '/admin/api/state' && method === 'GET') {
    adminJson(res, 200, adminState())
    return
  }
  if (path === '/admin/api/logout' && method === 'POST') {
    const token = adminSessionToken(req)
    if (token) adminSessions.delete(token)
    adminJson(res, 200, { ok: true }, { 'Set-Cookie': 'admin_session=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0' })
    return
  }
  if (path === '/admin/api/settings' && method === 'POST') {
    const body = await readJsonBody(req)
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const express = sanitizeMobCount(body.expressCount, MOB_COUNT_MAX.express)
    if (express !== null) sim.setCount(express)
    const groundCount = sanitizeMobCount(body.groundCount, MOB_COUNT_MAX.ground)
    if (groundCount !== null) ground.setCount(groundCount)
    const bicycleCount = sanitizeMobCount(body.bicycleCount, MOB_COUNT_MAX.bicycle)
    if (bicycleCount !== null) bicycle.setCount(bicycleCount)
    const hour = num(body.hour)
    if (hour !== null) clock.hour = ((hour % 24) + 24) % 24
    const day = num(body.dayMinutes)
    if (day !== null) clock.rate = rateFromDayMinutes(Math.min(1440, Math.max(0, day)))
    if (body.weatherFixed === null) weather.setFixed(null)
    else {
      const kind = sanitizeWeatherKind(body.weatherFixed)
      if (kind) weather.setFixed(kind)
    }
    if (typeof body.signalPriority === 'boolean') adminSettings.signalPriority = body.signalPriority
    if (typeof body.idleSaver === 'boolean') adminSettings.idleSaver = body.idleSaver
    if (typeof body.farMobSaver === 'boolean') {
      adminSettings.farMobSaver = body.farMobSaver
      sim.farSaver = ground.farSaver = bicycle.farSaver = body.farMobSaver
    }
    // 時刻・天気はすぐ全員へ配る（通常は1秒ごとの配信でも届く）
    const tmsg = timeMessage()
    const wmsg = weatherMessage()
    for (const c of clients.values()) {
      sendRaw(c.ws, tmsg)
      if (!c.viewer) sendRaw(c.ws, wmsg)
    }
    console.log(
      `管理画面で設定変更: MOB 首都高 ${sim.targetCount} 台・一般道 ${ground.targetCount} 台・自転車 ${bicycle.targetCount} 台 / 時刻 ${fmtHour(clock.hour)} / 天気 ${weather.state.weather}${weather.fixedKind ? '（固定）' : ''} / 信号優先 ${adminSettings.signalPriority ? 'ON' : 'OFF'} / 無人時サボり ${adminSettings.idleSaver ? 'ON' : 'OFF'} / 遠方MOB簡略化 ${adminSettings.farMobSaver ? 'ON' : 'OFF'}`,
    )
    adminJson(res, 200, adminState())
    return
  }
  if (path === '/admin/api/coins' && method === 'POST') {
    // 参加中プレイヤーのコイン増減。アカウントDBへ直接反映し、本人へは表示用に通知する
    const body = await readJsonBody(req)
    const id = typeof body.id === 'number' ? body.id : -1
    const delta = typeof body.delta === 'number' && Number.isFinite(body.delta) ? Math.round(body.delta) : 0
    if (delta === 0 || Math.abs(delta) > 10_000_000) {
      adminJson(res, 400, { ok: false, error: '増減額は0以外の整数で指定してください（±1000万コインまで）' })
      return
    }
    for (const c of clients.values()) {
      if (c.id === id && c.player && c.userId) {
        const balance = await internalCoinAdjust(c.userId, delta, 'admin', `admin:${Date.now()}:${id}`)
        if (balance === null) {
          adminJson(res, 502, { ok: false, error: 'アカウントDBへ反映できませんでした（ACCOUNT_INTERNAL_KEY の設定を確認してください）' })
          return
        }
        c.coins = balance
        send(c.ws, { t: 'coinAdjust', delta, balance })
        console.log(`管理画面からプレイヤー${id}（${c.player.name}）のコインを${delta > 0 ? '+' : ''}${delta}しました`)
        adminJson(res, 200, adminState())
        return
      }
    }
    adminJson(res, 404, { ok: false, error: 'そのプレイヤーは接続していません' })
    return
  }
  if (path === '/admin/api/event' && method === 'POST') {
    // 抜き打ちイベントの手動開催・停止
    const body = await readJsonBody(req)
    if (body.action === 'start') {
      if (activeEvent) {
        adminJson(res, 400, { ok: false, error: 'イベントは既に開催中です' })
        return
      }
      startServerEvent()
      adminJson(res, 200, adminState())
      return
    }
    if (body.action === 'stop') {
      if (!activeEvent) {
        adminJson(res, 400, { ok: false, error: '開催中のイベントはありません' })
        return
      }
      endServerEvent()
      adminJson(res, 200, adminState())
      return
    }
    adminJson(res, 400, { ok: false, error: 'action は start / stop で指定してください' })
    return
  }
  if (path === '/admin/api/mob-reset' && method === 'POST') {
    // MOB の全削除＋新規出現（何かあったときの立て直し用）。
    // 首都高・一般道・自転車の全区分で、実体も遠方の密度も消してばらまき直す。
    // プレイヤーが観測中でも強制的に消える（番号を振り直すため補間で滑らない）。
    // 誤操作防止に、画面側の確認を通った印（confirm: true）が無ければ受け付けない
    const adminUser = adminUserOf(req) as string
    const body = await readJsonBody(req)
    if (body.confirm !== true) {
      adminJson(res, 400, { ok: false, error: '確認を通してから実行してください' })
      return
    }
    const express = sim.resetAll()
    const groundResult = ground.resetAll()
    const bicycleResult = bicycle.resetAll()
    // 古い渋滞表示が残らないよう集計を捨て、次回は全区間を送り直す
    congestion.reset()
    for (const c of clients.values()) if (c.congestion) c.congestionFull = true
    const removed =
      express.removedEntities + express.removedDensity +
      groundResult.removedEntities + groundResult.removedDensity +
      bicycleResult.removedEntities + bicycleResult.removedDensity
    const spawned =
      express.spawnedEntities + express.waiting + express.density +
      groundResult.spawnedEntities + groundResult.waiting + groundResult.density +
      bicycleResult.spawnedEntities + bicycleResult.waiting + bicycleResult.density
    console.log(
      `管理画面から MOB を全削除して再出現させました（@${adminUser}、削除 ${removed} 台・再出現 ${spawned} 台。` +
        `首都高 実体${express.removedEntities}→${express.spawnedEntities}・密度${express.removedDensity}→${express.density} / ` +
        `一般道 実体${groundResult.removedEntities}→${groundResult.spawnedEntities}・密度${groundResult.removedDensity}→${groundResult.density} / ` +
        `自転車 ${bicycleResult.removedEntities}→${bicycleResult.spawnedEntities}）`,
    )
    adminJson(res, 200, {
      ...adminState(),
      mobReset: { express, ground: groundResult, bicycle: bicycleResult, removed, spawned },
    })
    return
  }
  if (path === '/admin/api/kick' && method === 'POST') {
    const body = await readJsonBody(req)
    const id = typeof body.id === 'number' ? body.id : -1
    for (const c of clients.values()) {
      if (c.id === id) {
        c.ws.close(4001, 'kicked by admin')
        console.log(`管理画面からプレイヤー${id}を切断しました`)
        adminJson(res, 200, { ok: true })
        return
      }
    }
    adminJson(res, 404, { ok: false, error: 'その接続は見つかりません' })
    return
  }
  adminJson(res, 404, { ok: false, error: 'not found' })
}

// ---- WebSocket ----
interface Client {
  id: number
  ws: WebSocket
  player: RemotePlayer | null
  ghost: Ghost | null
  /** MOB を押した回数を数える窓（連打を防ぐ） */
  pushWindow: number
  pushCount: number
  /** 近傍／遠方の2段配信を受け取れるクライアントか（hello の印） */
  playersTier: boolean
  /** MOB 配信半径の段（画質の表示距離。500/700/1100/1500） */
  mobRadius: number
  /** 追従・視点の対象（距離によらず近傍扱いで送る） */
  watchId: number | null
  /** 静的情報を送った相手と版（差分送信の管理。light=名前等、full=ナンバー・装備込み） */
  metaSent: Map<number, number>
  fullMetaSent: Map<number, number>
  /** 前回送った近傍の人数（送信間隔の適応用） */
  nearCount: number
  /** この tick に送る近傍バイナリ（符号化フェーズで入れる） */
  nearBuf: ArrayBuffer | null
  /** 渋滞情報のバイナリを受け取れるクライアントか（hello の印。古いクライアントには送らない） */
  congestion: boolean
  /** 観覧画面（/view）か。プレイヤーとしては参加せず、間引いた全 MOB・全プレイヤーの位置だけ受け取る */
  viewer: boolean
  /** 信号優先制御の実効信号を受け取れるクライアントか（hello の印） */
  signals: boolean
  /** 自動運転中か（state の auto。信号優先要求の検証用） */
  auto: boolean
  /** 信号優先要求の連打防止の窓 */
  sigWindow: number
  sigCount: number
  /** 全プレイヤー向けチャットを受け取れるクライアントか（hello の印） */
  chat: boolean
  /** 最後にチャットを送った時刻（ms。60秒クールダウンのサーバー側制限） */
  lastChatAt: number
  /** 接続元IPアドレス（チャット履歴に残す） */
  ip: string
  /** コイン残高（アカウントDBの値。管理画面の表示用） */
  coins: number | null
  /** ログイン済みアカウントの表示ID（hello のトークン検証で確定。未ログインは null） */
  userId: string | null
  /** 抜き打ちイベント通知を受け取れるクライアントか（hello の印） */
  event: boolean
  /** 最後に state を受けた時刻（ms。位置の跳び＝ジャンプ検知用） */
  lastStateAt: number
  /** この tick に送る MOB スナップショット（符号化フェーズで入れる） */
  mobBuf: ArrayBuffer | null
  /** 圧縮形式（交通版3・プレイヤー版2・渋滞差分）を受け取れるクライアントか（hello / view の印） */
  compact: boolean
  /** 前回送った MOB スナップショットの大きさ（配信間隔の適応用） */
  mobBytes: number
  /** 渋滞差分を取りこぼした（送信待ちで捨てた）ため次回は全区間が要る */
  congestionFull: boolean
  /** アクセス統計のセッションキー（DBの access_sessions と対応） */
  accessKey: string
  /** アクセス統計に player 移行を記録済みか */
  accessPlayerRecorded: boolean
}

const clients = new Map<WebSocket, Client>()
let nextId = 1
const wss = new WebSocketServer({ server: http })

/**
 * 送信。droppable なもの（MOB・プレイヤー位置・渋滞・時刻等の定期配信）は、
 * 送信待ちが溜まっている相手には捨てる（古い位置を送っても意味がなく、
 * 1000人では遅い回線の相手の待ち行列がサーバーのメモリを圧迫するため。
 * 次の配信で新しい値が届く）。bytes は分かっている場合に渡すと
 * 文字列のバイト数計算（全員へ同じ文字列を送るときの繰り返し）を省ける
 */
const SEND_BUFFER_MAX = 512 * 1024
function sendRaw(ws: WebSocket, data: string | Uint8Array | ArrayBuffer, droppable = false, bytes?: number): void {
  if (ws.readyState !== ws.OPEN) return
  if (droppable && ws.bufferedAmount > SEND_BUFFER_MAX) return
  stats.recordWsOut(bytes ?? (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength))
  ws.send(data)
}

function send(ws: WebSocket, msg: ServerMessage): void {
  sendRaw(ws, JSON.stringify(msg))
}

/** 信号優先制御で変化した交差点の分だけ、対応クライアント全員へ配る */
function broadcastSignals(updates: SignalUpdate[]): void {
  if (!updates.length) return
  const msg = JSON.stringify({ t: 'signals', list: updates } satisfies ServerMessage)
  for (const c of clients.values()) if (c.signals && !c.viewer) sendRaw(c.ws, msg)
}

/** イベント通知のメッセージ（本人分の達成・対象外フラグつき） */
function eventMessageFor(c: Client): ServerMessage {
  const ev = activeEvent!
  return {
    t: 'event',
    event: {
      id: ev.id,
      x: ev.x,
      y: ev.y,
      z: ev.z,
      name: ev.name,
      radius: ev.radius,
      reward: ev.reward,
      remainSec: Math.max(0, Math.round((ev.endsAt - Date.now()) / 1000)),
    },
    achieved: ev.achieved.has(c.id),
    jumped: ev.jumped.has(c.id),
  }
}

/** 抜き打ちイベントを開始する（場所は到達できる下道からランダム、報酬は1000〜5000の500刻み） */
function startServerEvent(): void {
  if (activeEvent || eventPlaces.length === 0) return
  // 立体の建物が入っていない地域は目的地にしない（候補はエッジ中心で
  // 除外済みだが、長いエッジが境界をまたぐ場合に備えて地点でも判定し、
  // 外れたら候補を引き直す）
  let candIdx = -1
  let smp: ReturnType<typeof net.sample> | null = null
  for (let i = 0; i < 20 && !smp; i++) {
    candIdx = Math.floor(Math.random() * eventPlaces.length)
    const e = net.allEdgeById(eventPlaces.idAt(candIdx))!
    const s = 25 + Math.random() * Math.max(1, e.length - 50)
    const pt = net.sample(e, s, 0, { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 })
    if (!buildingCoverage || buildingCoverage.hasBuildings(pt.x, pt.z)) smp = pt
  }
  if (!smp) return
  activeEvent = {
    id: ++eventSeq,
    x: smp.x,
    y: smp.y,
    z: smp.z,
    // 詰め替え後のエッジは name / ref を持たないため、候補抽出時に写した名前を使う
    name: eventPlaces.nameAt(candIdx),
    radius: EVENT_RADIUS_M,
    reward: 1000 + 500 * Math.floor(Math.random() * 9),
    endsAt: Date.now() + EVENT_DURATION_MS,
    achieved: new Set(),
    jumped: new Set(),
  }
  nextEventAt = Date.now() + EVENT_INTERVAL_MS
  // 参加者と観覧画面（/view）の両方へ知らせる
  for (const c of clients.values()) if ((c.player && c.event) || c.viewer) send(c.ws, eventMessageFor(c))
  console.log(`抜き打ちイベント開始: ${activeEvent.name} 付近（半径${EVENT_RADIUS_M}m）報酬${activeEvent.reward}コイン・10分間`)
}

/** 抜き打ちイベントを終了する（達成者には入った時点で付与済み） */
function endServerEvent(): void {
  if (!activeEvent) return
  const ev = activeEvent
  activeEvent = null
  const msg = JSON.stringify({ t: 'eventEnd', id: ev.id, reward: ev.reward, achievedCount: ev.achieved.size } satisfies ServerMessage)
  for (const c of clients.values()) if ((c.player && c.event) || c.viewer) sendRaw(c.ws, msg)
  console.log(`抜き打ちイベント終了: 達成${ev.achieved.size}人`)
}

/**
 * イベントの進行（開催時刻・達成判定・終了）。無人でも時刻だけは進めるため、
 * メインループの無人サボりより前に毎tick呼ぶ。達成判定は1秒ごとで十分
 * （半径100mに一瞬でも入ればよいので、通常の走行では取りこぼさない）。
 */
let lastEventCheckAt = 0
function updateServerEvent(): void {
  const now = Date.now()
  if (!activeEvent) {
    if (now < nextEventAt) return
    // 誰もいない間は開催せず、参加者が来てから1分以内に始める
    if (playerCount() === 0) {
      nextEventAt = now + 60 * 1000
      return
    }
    startServerEvent()
    return
  }
  if (now >= activeEvent.endsAt) {
    endServerEvent()
    return
  }
  if (now - lastEventCheckAt < 1000) return
  lastEventCheckAt = now
  for (const c of clients.values()) {
    if (!c.player || c.viewer || !c.event) continue
    if (activeEvent.achieved.has(c.id) || activeEvent.jumped.has(c.id)) continue
    if (Math.hypot(c.player.x - activeEvent.x, c.player.z - activeEvent.z) <= activeEvent.radius) {
      activeEvent.achieved.add(c.id)
      const ev = activeEvent
      const userId = c.userId
      if (!userId) continue
      // 報酬はアカウントDBへ直接付与し、本人へは表示用に通知する
      void internalCoinAdjust(userId, ev.reward, 'event', `event:${ev.id}:${userId}`).then((balance) => {
        if (balance === null) {
          console.error(`抜き打ちイベント報酬を付与できませんでした（プレイヤー${c.id}。ACCOUNT_INTERNAL_KEY を確認）`)
          return
        }
        c.coins = balance
        send(c.ws, { t: 'coinAdjust', delta: ev.reward, balance, reason: 'event' })
        console.log(`抜き打ちイベント達成: プレイヤー${c.id}（${c.player?.name}）+${ev.reward}コイン`)
      })
    }
  }
}

/** プレイヤーごとの静的情報の版（参加・plate 変更で進む。差分送信の判定用） */
const metaVersion = new Map<number, number>()
let metaVersionSeq = 0

/** 規格版数が最低対応版数に届かない接続へ、更新案内を送って切断する（届いていれば false） */
function rejectOutdatedProtocol(ws: WebSocket, protocol: unknown): boolean {
  if (sanitizeProtocolVersion(protocol) >= MIN_SUPPORTED_PROTOCOL) return false
  console.log(`規格が古い接続を拒否: 版数${sanitizeProtocolVersion(protocol)}（対応は版数${MIN_SUPPORTED_PROTOCOL}以降）`)
  send(ws, { t: 'updateRequired', protocol: PROTOCOL_VERSION, minProtocol: MIN_SUPPORTED_PROTOCOL })
  ws.close(WS_CLOSE_UPDATE_REQUIRED, 'update required')
  return true
}

/** ログイン検証済みの接続をプレイヤーとして参加させる（hello / plate 共通） */
function joinPlayer(c: Client, msg: Extract<ClientMessage, { t: 'hello' | 'plate' }>): void {
  const ws = c.ws
  if (msg.t === 'hello') {
    c.viewer = false
    c.congestion = msg.congestion === true
    c.signals = msg.signals === true
    c.chat = msg.chat === true
    c.event = msg.event === true
    c.playersTier = msg.playersTier === true
    c.compact = msg.compact === true
    c.congestionFull = true
    c.mobRadius = mobRadiusTier(msg.mobRadius)
    // イベント開催中の途中参加にも場所と残り時間を送る
    if (c.event && activeEvent) send(ws, eventMessageFor(c))
    // 途中参加でも優先制御中の交差点の色が合うよう、今の状態を送る
    if (c.signals) {
      const snap = signalPriority.control.snapshot(ground.time)
      if (snap.length) send(ws, { t: 'signals', list: snap })
    }
    // つないだ直後から地図に出るよう、今の渋滞情報をすぐ送る（圧縮形式の相手には全区間）
    if (c.congestion) sendRaw(ws, c.compact ? encodeCongestionDelta(congestion.segments(), null).buf : congestion.encode())
  }
  if (!c.accessPlayerRecorded) {
    c.accessPlayerRecorded = true
    accessLog.update(c.accessKey, 'player', c.userId)
  }
  const base: PlayerState = c.player ?? { x: 0, y: 0, z: 0, h: 0, v: 0 }
  c.player = {
    ...base,
    id: c.id,
    name: sanitizeName(msg.name),
    // 表示IDはトークン検証で確定した c.userId だけを使う（申告値は受け取らない）
    userId: sanitizeUserId(c.userId),
    model: sanitizeModel(msg.model),
    plate: sanitizePlate(msg.plate, sanitizeModel(msg.model)),
    color: String(msg.color).slice(0, 16),
    opts: sanitizeCarOptions(msg.opts, msg.model),
  }
  if (msg.t === 'plate' && msg.mobRadius !== undefined) c.mobRadius = mobRadiusTier(msg.mobRadius)
  // 静的情報（名前・ナンバー等）が変わった印。2段配信の相手へ差分で送り直す
  metaVersion.set(c.id, ++metaVersionSeq)
}

wss.on('connection', (ws, req) => {
  const c: Client = { id: nextId++, ws, player: null, ghost: null, playersTier: false, mobRadius: 1500, watchId: null, metaSent: new Map(), fullMetaSent: new Map(), nearCount: 0, nearBuf: null, pushWindow: 0, pushCount: 0, congestion: false, viewer: false, signals: false, auto: false, sigWindow: 0, sigCount: 0, chat: false, lastChatAt: 0, ip: clientIp(req), coins: null, userId: null, event: false, lastStateAt: 0, mobBuf: null, compact: false, mobBytes: 0, congestionFull: true, accessKey: accessLog.connectionStart(req), accessPlayerRecorded: false }
  clients.set(ws, c)
  send(ws, { t: 'welcome', id: c.id, vehicles: sim.targetCount + ground.targetCount + bicycle.targetCount, protocol: PROTOCOL_VERSION, minProtocol: MIN_SUPPORTED_PROTOCOL })
  sendRaw(ws, timeMessage())
  sendRaw(ws, windMessage())
  sendRaw(ws, weatherMessage())
  console.log(`接続: プレイヤー${c.id}（${clients.size}人）`)

  ws.on('message', (data, isBinary) => {
    stats.recordWsIn(
      Array.isArray(data)
        ? data.reduce((a, b) => a + b.length, 0)
        : Buffer.isBuffer(data)
          ? data.length
          : data.byteLength,
    )
    if (isBinary) return
    let msg: ClientMessage
    try {
      msg = JSON.parse(String(data))
    } catch {
      return
    }
    if (msg.t === 'view') {
      if (rejectOutdatedProtocol(ws, msg.protocol)) return
      // 観覧画面。プレイヤーとしては参加しない（既に走っている接続では無視）
      if (!c.player && !c.viewer) {
        c.viewer = true
        accessLog.update(c.accessKey, 'viewer')
        c.congestion = true
        c.compact = msg.compact === true
        c.congestionFull = true
        sendRaw(ws, c.compact ? encodeCongestionDelta(congestion.segments(), null).buf : congestion.encode())
        // 開催中なら観覧画面にもイベント地点（半径100m）を表示させる
        if (activeEvent) send(ws, eventMessageFor(c))
        console.log(`観覧開始: 接続${c.id}`)
      }
    } else if (msg.t === 'hello' || msg.t === 'plate') {
      if (msg.t === 'plate' && !c.userId) return // 未ログインの接続はプレイヤーになれない
      if (msg.t === 'hello') {
        // 規格が合わない場合はログイン確認より先に更新を促す（通信はできている）
        if (rejectOutdatedProtocol(ws, msg.protocol)) return
        // プレイにはログイン必須。トークンをアカウントAPIで検証してから参加させる
        const token = typeof msg.token === 'string' ? msg.token : ''
        void (async () => {
          // 本人確認と残高取得は並列に投げる（参加が集中したときの待ち時間を半分にする）
          const [me, state] = token
            ? await Promise.all([
                accountApi('/me', { headers: { Authorization: `Bearer ${token}` } }),
                accountApi('/me/state', { headers: { Authorization: `Bearer ${token}` } }),
              ])
            : [null, null]
          // 確認を待つ間に切れた接続を参加させない（一覧や版の記録に残り続けるため）
          if (!clients.has(ws)) return
          const user = me?.user as { userId?: unknown } | undefined
          if (!user || typeof user.userId !== 'string') {
            console.log(`未ログイン接続を拒否: 接続${c.id}`)
            ws.close(WS_CLOSE_LOGIN_REQUIRED, 'login required')
            return
          }
          c.userId = user.userId
          const coins = (state?.state as { delivery?: { coins?: unknown } } | undefined)?.delivery?.coins
          if (typeof coins === 'number') c.coins = coins
          joinPlayer(c, msg)
        })()
        return
      }
      joinPlayer(c, msg)
    } else if (msg.t === 'watch' && c.player) {
      // 追従・視点の対象は距離によらず近傍扱いで毎tick送る
      c.watchId = typeof msg.id === 'number' && Number.isInteger(msg.id) ? msg.id : null
    } else if (msg.t === 'chat' && c.player && !c.viewer) {
      // 全プレイヤー向けテキストチャット。送信者名はサーバー側の名前を使い、
      // 文字数・空文・60秒クールダウンをサーバーでも制限する（内容のフィルタは最小限）
      const text = sanitizeChatText(msg.text)
      const now = Date.now()
      if (!text || now - c.lastChatAt < CHAT_COOLDOWN_SEC * 1000) return
      c.lastChatAt = now
      const out = JSON.stringify({ t: 'chat', id: c.id, name: c.player.name, userId: c.player.userId, text } satisfies ServerMessage)
      for (const o of clients.values()) if (o.player && !o.viewer && o.chat) sendRaw(o.ws, out)
      chatLog.record({ userId: c.player.userId ?? '', userName: c.player.name, text, ip: c.ip, sentAt: now })
    } else if (msg.t === 'jumped' && c.player) {
      // 地図ジャンプの申告。イベント開催中は対象外にする
      if (activeEvent) activeEvent.jumped.add(c.id)
    } else if (msg.t === 'push' && c.player) {
      // プレイヤーの車にぶつかられた MOB を押し出す（1人あたり1秒に30回まで、大きすぎる値は丸める）
      const now = Date.now()
      if (now - c.pushWindow > 1000) {
        c.pushWindow = now
        c.pushCount = 0
      }
      if (++c.pushCount > 30) return
      if (![msg.id, msg.dv, msg.ds].every(Number.isFinite)) return
      const dv = Math.max(-15, Math.min(15, msg.dv))
      const ds = Math.max(-3, Math.min(3, msg.ds))
      ;(msg.id >= 2_000_000 ? bicycle : msg.id >= 1_000_000 ? ground : sim).push(msg.id, dv, ds)
    } else if (msg.t === 'sigReq' && c.player) {
      // 自動運転の信号優先要求。自動運転中で、実際にその交差点へ近づいている
      // プレイヤーだけ受け付ける（連打・遠隔からの信号固定を防ぐ）
      const nowMs = Date.now()
      if (nowMs - c.sigWindow > 1000) {
        c.sigWindow = nowMs
        c.sigCount = 0
      }
      if (++c.sigCount > 5 || !c.auto) return
      const edge = net.allEdgeById(msg.edge)
      if (!edge || edge.signal < 0 || edge.signalGroup < 0) return
      const n = edge.pointCount - 1
      const dx = edge.xs[n] - c.player.x
      const dz = edge.zs[n] - c.player.z
      const euclid = Math.hypot(dx, dz)
      if (euclid > 240) return
      // 申告した停止線までの距離が実位置と大きく食い違う要求は捨てる
      if (!Number.isFinite(msg.dist) || msg.dist < euclid - 170 || msg.dist > euclid + 130) return
      // 交差点から離れる向きに走っている（通過済み等）場合は、停止線のすぐ近くでない限り受け付けない
      const fx = Math.cos(c.player.h)
      const fz = -Math.sin(c.player.h)
      if (euclid > 40 && (fx * dx + fz * dz) / euclid < -0.2) return
      if (adminSettings.signalPriority) broadcastSignals(signalPriority.request(c.id, { edge: msg.edge, dist: msg.dist, eta: msg.eta }, ground.time))
    } else if (msg.t === 'sigRel' && c.player) {
      broadcastSignals(signalPriority.release(c.id, ground.time, 'passed'))
    } else if (msg.t === 'state' && c.player) {
      const s = msg.s
      if (![s.x, s.y, s.z, s.h, s.v].every(Number.isFinite)) return
      // 位置が大きく跳んだらジャンプとみなす（申告がなくてもイベント対象外にする。
      // 接続直後・長い間隔が空いた後は判定しない）
      const nowMs = Date.now()
      if (
        activeEvent &&
        c.lastStateAt > 0 &&
        nowMs - c.lastStateAt < 2000 &&
        Math.hypot(s.x - c.player.x, s.z - c.player.z) > 250
      ) {
        activeEvent.jumped.add(c.id)
      }
      c.lastStateAt = nowMs
      Object.assign(c.player, {
        x: s.x, y: s.y, z: s.z, h: s.h, v: s.v,
        // 古いクライアントは省略するので、その場合は未定義のまま（受け手が時刻で自動判定）
        lights: typeof s.lights === 'boolean' ? s.lights : undefined,
        brake: typeof s.brake === 'boolean' ? s.brake : undefined,
        horn: s.horn === true ? true : undefined,
        flash: s.flash === true ? true : undefined,
        hazard: s.hazard === true ? true : undefined,
        indicator: s.indicator === -1 || s.indicator === 1 ? s.indicator : undefined,
        hornFreqs: sanitizeHornFreqs(s.hornFreqs),
        hornType: sanitizeHornType(s.hornType),
      })
      c.auto = s.auto === true
      c.ghost =
        Number.isInteger(s.e) && Number.isFinite(s.s) && Number.isFinite(s.l)
          ? { edge: s.e!, s: s.s!, lanePos: s.l!, v: s.v }
          : null
    }
  })
  ws.on('close', () => {
    clients.delete(ws)
    metaVersion.delete(c.id)
    accessLog.end(c.accessKey)
    // 切断したら保持中の信号ロックを解放する
    broadcastSignals(signalPriority.release(c.id, ground.time, 'cancel'))
    console.log(`切断: プレイヤー${c.id}（${clients.size}人）`)
  })
})

// アクセス統計の生存確認（1分ごと）。異常切断・サーバー停止で終了記録が
// 残らなかったセッションは、最後の生存確認時刻でプレイ時間を閉じる
setInterval(() => {
  if (clients.size) accessLog.heartbeat([...clients.values()].map((c) => c.accessKey))
}, 60_000).unref?.()

// ---- メインループ ----
// 負荷削減の方針:
// - プレイヤー・観覧者が誰もいない間は交通シミュレーション・渋滞集計・配信を止める
//   （ゲーム内時刻・天気・風だけは進め続ける。誰か来たらその場から再開する）
// - MOB はプレイヤーから遠いほど計算を間引く。遠方（4500m超）は加速度も位置も1秒ごとに
//   まとめて進める簡略更新（traffic.ts の MOB_LOD_*。管理画面で切れる）
// - MOB スナップショットは 5Hz で配り、近いプレイヤー同士は符号化結果を使い回す。
//   配信半径は画質の表示距離の段（500/700/1100/1500m）に合わせ、見えない範囲は送らない
// - プレイヤー位置は近傍（1700m・バイナリ・毎tick）と遠方（全員・バイナリ・2秒ごと）の
//   2段配信（distribution.ts）。旧方式の全員フル情報×毎tick×全員は1000人で約38Gbpsになる
// - 送信待ちが溜まった相手への定期配信は捨てる（古い位置は送らない）
let tickCount = 0
let tickMsAvg = 0
const breakdown: TickBreakdown = { sim: 0, ground: 0, encode: 0, send: 0, congestion: 0, other: 0 }
const zeroBreakdown: TickBreakdown = { sim: 0, ground: 0, encode: 0, send: 0, congestion: 0, other: 0 }
/** 無人になった時刻（ms。無人でなければ null） */
let idleSince: number | null = null
// 毎tickのアロケーションを避ける作業用
const ghostsArr: Ghost[] = []
const playersArr: RemotePlayer[] = []
const focusRaw: { x: number; z: number }[] = []
const focusArr: { x: number; z: number }[] = []
const focusSeen = new Set<number>()
const mobSims = [sim, ground, bicycle]
const encodeCache = new Map<number, ArrayBuffer>()
const distributor = new PlayerDistributor()
/** 渋滞差分の前回状態（圧縮形式の相手全員で共有。取りこぼした相手には全区間を送り直す） */
let congestionPrev: Map<number, number> | null = null
let congestionEncodeCount = 0
stats.attach(http)
setInterval(() => {
  const tickStart = performance.now()
  // ゲーム内時刻・天気・風は無人でも進め続ける（時刻だけ止まっている違和感をなくすため）
  clock.hour = (clock.hour + clock.rate * TICK) % 24
  updateServerEvent()
  wind.step(TICK)
  weather.step(TICK)
  tickCount++

  let players = 0
  let viewers = 0
  for (const c of clients.values()) {
    if (c.player) players++
    else if (c.viewer) viewers++
  }
  const idle = adminSettings.idleSaver && players === 0 && viewers === 0
  if (idle) {
    // 無人: 交通・渋滞・配信は止める。接続直後（hello 前）の相手に時刻だけは1秒ごとに配る
    if (idleSince === null) {
      idleSince = Date.now()
      console.log('無人になったので交通シミュレーションを止めます（時刻・天気・風は進み続けます）')
    }
    if (tickCount % 10 === 0) {
      if (clients.size > 0) {
        const msg = timeMessage()
        for (const c of clients.values()) sendRaw(c.ws, msg)
      }
      stats.sample(0, performance.now() - tickStart, zeroBreakdown, true)
    }
    return
  }
  if (idleSince !== null) {
    const idleSec = (Date.now() - idleSince) / 1000
    idleSince = null
    // 長く止まっていた明けは、古い渋滞表示が残らないよう集計を捨てて作り直す
    if (idleSec > 30) congestion.reset()
    console.log(`再開: ${idleSec.toFixed(0)}秒の無人から交通シミュレーションを再開します`)
  }

  const bd = { sim: 0, ground: 0, encode: 0, send: 0, congestion: 0 }
  let phaseStart = performance.now()

  // プレイヤーの位置を更新頻度の基準点にする（観覧者だけのときは全車が遠方扱い）
  focusRaw.length = 0
  ghostsArr.length = 0
  playersArr.length = 0
  for (const c of clients.values()) {
    if (c.ghost) ghostsArr.push(c.ghost)
    if (c.player) {
      playersArr.push(c.player)
      focusRaw.push({ x: c.player.x, z: c.player.z })
    }
  }
  // 基準点は125m格子で重複除去する（1000人が集まっても判定は格子数ぶん。
  // 格子内の最大距離約177mは近距離判定1800mと配信半径1500mの余裕の中）
  dedupeFocus(focusRaw, focusArr, focusSeen)
  sim.setFocus(focusArr)
  ground.setFocus(focusArr)
  bicycle.setFocus(focusArr)
  sim.setGhosts(ghostsArr)
  ground.setGhosts(ghostsArr)
  bicycle.setGhosts(ghostsArr)
  sim.step(TICK)
  bd.sim = performance.now() - phaseStart
  phaseStart = performance.now()
  ground.hour = clock.hour
  bicycle.hour = clock.hour
  // 信号ロックのタイムアウト・ハートビート切れを処理してから MOB を進める
  const sigUpdates = signalPriority.tick(ground.time)
  ground.step(TICK)
  bicycle.step(TICK)
  bd.ground = performance.now() - phaseStart
  phaseStart = performance.now()

  // 渋滞情報は2秒ごとに配る（色の付いた区間だけなので数KB程度。
  // 移動平均の時定数20秒に対して2秒間隔で十分）。
  // 集計は区間キーの剰余で20分割して毎tick少しずつ行う（密度セル約15万個を
  // 一括集計すると100ms級のスパイクになるため。各区間は2秒に1回集計される）
  let congestionBuf: ArrayBuffer | null = null
  let congestionDeltaBuf: ArrayBuffer | null = null
  let congestionFullBuf: ArrayBuffer | null = null
  // 渋滞集計は車だけ（自転車は遅いのが普通なので入れない）
  congestion.sample([sim, ground], 2, tickCount % 20, 20)
  if (tickCount % 20 === 0) {
    // 圧縮形式の相手には変わった区間だけ（差分）を送る。全区間を送ると現実的な密度では
    // 1000人で約656Mbpsになり回線を支配するため。30秒ごとに全区間を送って同期し直す
    congestionEncodeCount++
    const segs = congestion.segments()
    const delta = encodeCongestionDelta(segs, congestionEncodeCount % 15 === 0 ? null : congestionPrev)
    congestionDeltaBuf = delta.buf
    congestionPrev = delta.state
    // 取りこぼした相手・つないだばかりの相手向けの全区間（必要なときだけ作る）
    for (const c of clients.values())
      if (c.congestion && c.compact && c.congestionFull) {
        congestionFullBuf = encodeCongestionDelta(segs, null).buf
        break
      }
    // 従来形式の相手がいる場合だけ旧形式も作る（segments() を再走査せず、
    // 上で求めた segs から符号化する）
    for (const c of clients.values())
      if (c.congestion && !c.compact) {
        congestionBuf = encodeCongestion(segs)
        break
      }
  }
  bd.congestion = performance.now() - phaseStart
  phaseStart = performance.now()

  // ---- 符号化 ----
  // プレイヤー位置の2段配信（distribution.ts）。古いクライアントがいる場合だけ
  // 旧方式の全員分 JSON も作る
  distributor.begin(playersArr)
  let legacyPlayersMsg: string | null = null
  let legacyPlayersBytes = 0
  const metaMsgs = new Map<Client, string>()
  for (const c of clients.values()) {
    c.nearBuf = null
    if (c.viewer || !c.player || c.ws.readyState !== c.ws.OPEN) continue
    if (!c.playersTier) {
      if (legacyPlayersMsg === null) {
        legacyPlayersMsg = distributor.legacyMessage()
        legacyPlayersBytes = Buffer.byteLength(legacyPlayersMsg)
      }
      continue
    }
    // 近傍が多すぎる相手は送信間隔を落とす（前回の人数で判定。補間で滑らかに見せる）
    const interval = nearIntervalTicks(c.nearCount)
    const nearDue = (tickCount + c.id) % interval === 0
    const farDue = (tickCount + c.id) % PLAYER_FAR_EVERY === 0
    if (!nearDue && !farDue) continue
    const metaDiff: ReturnType<typeof playerMeta>[] = []
    if (nearDue) {
      const near = distributor.near(c.player.x, c.player.z, c.watchId, c.compact)
      c.nearBuf = near.buf
      c.nearCount = near.count
      // 近傍の相手の静的情報（ナンバー・装備込み）は変わった分だけ送る
      for (const id of near.ids) {
        const v = metaVersion.get(id) ?? 0
        if (c.fullMetaSent.get(id) === v) continue
        const target = distributor.get(id)
        if (!target) continue
        c.fullMetaSent.set(id, v)
        c.metaSent.set(id, v)
        metaDiff.push(playerMeta(target, true))
      }
    }
    if (farDue) {
      // 遠方一覧の名前表示に必要な軽い静的情報は、変わった分を少しずつ送る
      // （参加直後に1000人分を一度に送らない。1回100人まで）
      let sent = 0
      for (const pl of playersArr) {
        if (sent >= 100) break
        const v = metaVersion.get(pl.id) ?? 0
        if (c.metaSent.get(pl.id) === v) continue
        c.metaSent.set(pl.id, v)
        metaDiff.push(playerMeta(pl, false))
        sent++
      }
      // 切断した相手の記録は遠方配信のついでに掃除する
      if (c.metaSent.size > playersArr.length * 2 + 100) {
        const alive = new Set(playersArr.map((pl) => pl.id))
        for (const id of c.metaSent.keys()) if (!alive.has(id)) c.metaSent.delete(id)
        for (const id of c.fullMetaSent.keys()) if (!alive.has(id)) c.fullMetaSent.delete(id)
      }
    }
    if (metaDiff.length) metaMsgs.set(c, JSON.stringify({ t: 'playersMeta', list: metaDiff } satisfies ServerMessage))
  }
  let viewerMobBuf: ArrayBuffer | null = null
  let viewerPlayersMsg: string | null = null
  if (viewers > 0 && tickCount % 10 === 0) {
    // 観覧画面には1秒ごとに、全 MOB の間引き位置（上限3万点）と全プレイヤーの
    // 位置だけを送る。符号化は観覧者の人数によらず1回だけ行い、同じものを配る。
    // プレイヤーが多いとき（1000人では一覧だけで観覧者1人あたり約110KB/秒）は
    // 一覧を2秒ごとに落とす（観覧画面側で補間するので見た目は大きく変わらない）
    viewerMobBuf = encodeViewerMob(net, [sim, ground, bicycle])
    // 観覧者が多いときはプレイヤー一覧の間隔をさらに落とす（1000人では1回約110KBあるため）
    const viewerPlayersEvery = viewers > 20 ? 40 : playersArr.length > 200 ? 20 : 10
    if (tickCount % viewerPlayersEvery === 0) {
      const viewPlayers: ViewerPlayer[] = playersArr.map((p) => ({ id: p.id, name: p.name, userId: p.userId, x: p.x, z: p.z, h: p.h, v: p.v, color: p.color }))
      viewerPlayersMsg = JSON.stringify({ t: 'viewPlayers', list: viewPlayers } satisfies ServerMessage)
    }
  }
  // MOB は相手ごとに位相をずらして送る（人数が多いときは2.5Hz、半径内に車が多い
  // 相手はさらに間隔を落として1人あたり平均40KB/秒以内に収める。distribution.ts）
  const mobDue = (c: Client) => (tickCount + c.id) % mobIntervalTicks(players, c.mobBytes) === 0
  if (players > 0) {
    // 近いプレイヤー同士は同じスナップショットを使い回す（格子の中心で可視判定し、
    // 格子の対角の半分だけ半径を広げて、格子のどこにいても欠けないようにする）
    encodeCache.clear()
    const margin = Math.ceil((ENCODE_CELL_M / 2) * Math.SQRT2)
    // 必要な格子を集めてから、全車を1回だけ走査して格子ごとのスナップショットを作る
    // （格子ごとに走査するとプレイヤーの人数ぶん全車走査になるため）
    const cellKeys: number[] = []
    const centers: { x: number; z: number; radius: number; groundRadius: number; compact: boolean }[] = []
    // 格子の番号と配信半径の段（画質の表示距離より遠くは送らない）を1つの数にする
    // （文字列キーを毎回作らない）
    const cellKey = (cellX: number, cellZ: number, mobRadius: number, compact: boolean) =>
      (((cellX + 32768) * 65536 + (cellZ + 32768)) * 4 + (mobRadius === 500 ? 0 : mobRadius === 700 ? 1 : mobRadius === 1100 ? 2 : 3)) * 2 +
      (compact ? 1 : 0)
    for (const c of clients.values()) {
      c.mobBuf = null
      if (c.viewer || !c.player || c.ws.readyState !== c.ws.OPEN || !mobDue(c)) continue
      const cellX = Math.floor(c.player.x / ENCODE_CELL_M)
      const cellZ = Math.floor(c.player.z / ENCODE_CELL_M)
      const key = cellKey(cellX, cellZ, c.mobRadius, c.compact)
      if (!encodeCache.has(key)) {
        encodeCache.set(key, null as unknown as ArrayBuffer)
        cellKeys.push(key)
        const radius = Math.min(RADIUS, c.mobRadius)
        centers.push({
          x: (cellX + 0.5) * ENCODE_CELL_M,
          z: (cellZ + 0.5) * ENCODE_CELL_M,
          radius: radius + margin,
          groundRadius: Math.min(800, radius) + margin,
          compact: c.compact,
        })
      }
    }
    const bufs = encodeSimsNearMulti(net, mobSims, centers, RADIUS + margin, 800 + margin)
    for (let i = 0; i < cellKeys.length; i++) encodeCache.set(cellKeys[i], bufs[i])
    for (const c of clients.values()) {
      if (c.viewer || !c.player || c.ws.readyState !== c.ws.OPEN || !mobDue(c)) continue
      const cellX = Math.floor(c.player.x / ENCODE_CELL_M)
      const cellZ = Math.floor(c.player.z / ENCODE_CELL_M)
      c.mobBuf = encodeCache.get(cellKey(cellX, cellZ, c.mobRadius, c.compact)) ?? null
      if (c.mobBuf) c.mobBytes = c.mobBuf.byteLength
    }
  }
  bd.encode = performance.now() - phaseStart
  phaseStart = performance.now()

  // ---- 送信 ----
  broadcastSignals(sigUpdates)
  // 時刻と風と天気は1秒ごとに配る（あいだはクライアント側で進める・なめらかにする）
  if (tickCount % 10 === 0) {
    const msg = timeMessage()
    const wmsg = windMessage()
    const wemsg = weatherMessage()
    const msgBytes = Buffer.byteLength(msg)
    const wmsgBytes = Buffer.byteLength(wmsg)
    const wemsgBytes = Buffer.byteLength(wemsg)
    for (const c of clients.values()) {
      sendRaw(c.ws, msg, true, msgBytes)
      if (c.viewer) continue
      sendRaw(c.ws, wmsg, true, wmsgBytes)
      sendRaw(c.ws, wemsg, true, wemsgBytes)
    }
  }
  if (congestionBuf || congestionDeltaBuf) {
    for (const c of clients.values()) {
      if (!c.congestion) continue
      if (!c.compact) {
        if (congestionBuf) sendRaw(c.ws, congestionBuf, true)
        continue
      }
      const buf = c.congestionFull ? congestionFullBuf : congestionDeltaBuf
      if (!buf) continue
      // 送信待ちで捨てる場合は差分の前提が崩れるため、次回は全区間を送り直す
      if (c.ws.bufferedAmount > SEND_BUFFER_MAX) {
        c.congestionFull = true
        continue
      }
      sendRaw(c.ws, buf, true)
      c.congestionFull = false
    }
  }
  for (const c of clients.values()) {
    if (c.ws.readyState !== c.ws.OPEN) continue
    if (c.viewer) {
      if (viewerMobBuf) sendRaw(c.ws, viewerMobBuf, true)
      if (viewerPlayersMsg) sendRaw(c.ws, viewerPlayersMsg, true)
      continue
    }
    if (!c.player) continue
    if (c.mobBuf) sendRaw(c.ws, c.mobBuf, true)
    if (c.playersTier) {
      const meta = metaMsgs.get(c)
      if (meta) sendRaw(c.ws, meta)
      if (c.nearBuf) sendRaw(c.ws, c.nearBuf, true)
      // 遠方一覧は接続ごとに位相をずらして2秒ごとに送る（符号化は1回だけ）
      if ((tickCount + c.id) % PLAYER_FAR_EVERY === 0) sendRaw(c.ws, distributor.far(c.compact), true)
    } else if (legacyPlayersMsg) {
      // 旧形式（全員フル情報）は人数が多いと1回約469KBになるため、間隔を落として
      // 回線を守る（古いクライアントの表示は粗くなるが、接続は維持する）
      const legacyEvery = players > 200 ? 20 : players > 50 ? 5 : 1
      if ((tickCount + c.id) % legacyEvery === 0) sendRaw(c.ws, legacyPlayersMsg, true, legacyPlayersBytes)
    }
  }
  bd.send = performance.now() - phaseStart
  // 密度を読む処理はここまでに全部終わっている。次の tick の1歩を始めさせる
  beginDensitySteps()

  const tickMs = performance.now() - tickStart
  tickMsAvg = tickMsAvg === 0 ? tickMs : tickMsAvg * 0.95 + tickMs * 0.05
  const other = Math.max(0, tickMs - bd.sim - bd.ground - bd.encode - bd.send - bd.congestion)
  const ema = (prev: number, v: number) => (prev === 0 ? v : prev * 0.95 + v * 0.05)
  breakdown.sim = ema(breakdown.sim, bd.sim)
  breakdown.ground = ema(breakdown.ground, bd.ground)
  breakdown.encode = ema(breakdown.encode, bd.encode)
  breakdown.send = ema(breakdown.send, bd.send)
  breakdown.congestion = ema(breakdown.congestion, bd.congestion)
  breakdown.other = ema(breakdown.other, other)
  if (tickCount % 10 === 0) stats.sample(players, tickMsAvg, breakdown, false)
}, TICK * 1000)

// ---- 終了処理（デプロイ切替・コンテナ再作成時）----
// SIGTERM で即死すると WebSocket が異常切断（1006）になるため、
// 1012（Service Restart）で閉じてクライアントの自動再接続に乗せる。
// blue-green 切替では旧サーバー停止時にこれが効く
let shuttingDown = false
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[終了] ${signal} を受けました。接続を閉じて終了します（接続中 ${clients.size} 件）`)
    for (const c of clients.values()) {
      try { c.ws.close(1012, 'server restarting') } catch { /* 既に閉じている */ }
    }
    http.close(() => process.exit(0))
    // 閉じ切れない接続があっても長居しない
    setTimeout(() => process.exit(0), 5000).unref()
  })
}

http.listen(PORT, () => {
  console.log(`サーバー起動: http://localhost:${PORT}`)
  console.log(`天気 ${weather.state.weather}`)
  console.log(`ゲーム内の時刻 ${fmtHour(clock.hour)} / 1日 ${clock.rate > 0 ? (24 / clock.rate / 60).toFixed(1) + '分' : '停止'}${ADMIN_TOKEN ? '' : '（ADMIN_TOKEN 未設定のため /admin/time は無効）'}`)
  console.log(
    ADMIN_USERS.size
      ? `管理画面に入れるアカウント: ${[...ADMIN_USERS].map((u) => `@${u}`).join('、')}`
      : '管理画面に入れるアカウントがありません（環境変数 ADMIN_USERS が未設定）',
  )
})
