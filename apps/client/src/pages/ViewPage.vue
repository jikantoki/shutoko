<script setup lang="ts">
/**
 * 観覧画面（/view）。プレイはせず、全体地図の上に全 MOB と全プレイヤーの位置を
 * リアルタイム表示し、下にサーバー負荷（/stats と同じ部品）を出す。
 *
 * サーバーへは観覧の申し出（{ t: 'view' }）だけを送り、プレイヤーとしては参加しない。
 * MOB は1秒ごとに間引いて届く全車の座標（shared の viewer.ts）を補間して描く。
 * 古いサーバーは観覧の申し出を知らないため、従来の全車スナップショットと
 * プレイヤー一覧が届く。その場合も読み替えて表示する（通信量は多い）。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  RoadNetwork,
  createSample,
  CongestionDecoder,
  decodeNetwork,
  decodeTraffic,
  decodeViewerMob,
  MSG_CONGESTION,
  MSG_VIEWER_MOB,
  PROTOCOL_VERSION,
  type CongestionSegment,
  type ServerEvent,
  type ServerMessage,
  type ViewerMobSnapshot,
  type ViewerPlayer,
} from '@shutoko/shared'
import { settings } from '../game/state.ts'
import { DATA } from '../game/dataSource.ts'
import { fetchNetworkWithProgress } from '../game/loadingProgress.ts'
import {
  fetchTilesManifest,
  loadCoarseNetwork,
  shouldUseCoarseForView,
  type ViewMapOverride,
} from '../game/networkTilesClient.ts'
import { WorldMap, type MapView } from '../game/ui/WorldMap.ts'
import { ViewDetailTiles } from '../game/ui/viewDetailTiles.ts'
import type { OtherPlayer } from '../game/vehicles/RemotePlayers.ts'
import ServerStats from '../components/ServerStats.vue'
import ChatHistoryDialog from '../components/ChatHistoryDialog.vue'
import { account } from '../game/account.ts'
import { classifyClose, maintenanceText, updateRequiredText } from '../game/connectionStatus.ts'
import { platformKind } from '../platform.ts'

const canvas = ref<HTMLCanvasElement>()
/** 粗グラフのみの地図か（生活道路が出ないことの注記用） */
const coarseMap = ref(false)
const status = ref('道路データを読み込み中…')
const mobCount = ref(0)
/** MOB の点が上限を超えて間引かれているか（台数表示の注記用） */
const mobSampled = ref(false)
const playerCount = ref(0)
const gameTime = ref('')
/** チャット履歴ダイアログ（閲覧＋通報）を開いているか */
const showChatHistory = ref(false)

let net: RoadNetwork | null = null
let worldMap: WorldMap | null = null
const view: MapView = { cx: 0, cz: 0, scale: 0.05 }
let fitted = false

let congestion: CongestionSegment[] = []
const congestionDecoder = new CongestionDecoder()
/** 開催中の抜き打ちイベント（半径100mをピンクで強調表示） */
const eventInfo = ref<ServerEvent | null>(null)
/** MOB の前回・今回のスナップショット（スロット順は固定なので、そのまま補間できる） */
let mobPrev: ViewerMobSnapshot | null = null
let mobCurr: ViewerMobSnapshot | null = null
let mobCurrAt = 0
/** 地図に渡す MOB 座標（詰めた x, z の並び） */
let mobDraw = new Float32Array(0)

/** プレイヤーの表示位置（届いた位置へなめらかに追いつかせる） */
interface ShownPlayer extends OtherPlayer {
  id: number
  tx: number
  tz: number
  theading: number
}
const shownPlayers = new Map<number, ShownPlayer>()

let ws: WebSocket | null = null
let closed = false
let retry = 0
/** 規格不一致で止めたか（再接続しても直らない） */
let stopped = false
let wasConnected = false
let raf = 0
let lastDraw = 0

const pointers = new Map<number, { x: number; y: number }>()
let pinchDist = 0

function fitAll() {
  const c = canvas.value
  if (!c || !worldMap) return
  const b = worldMap.bounds
  view.cx = (b.minX + b.maxX) / 2
  view.cz = (b.minZ + b.maxZ) / 2
  const w = c.clientWidth || 800
  const h = c.clientHeight || 500
  view.scale = Math.max(0.01, Math.min(w / (b.maxX - b.minX), h / (b.maxZ - b.minZ)) * 0.98)
  fitted = true
}

function zoom(f: number, sx?: number, sy?: number) {
  const c = canvas.value
  if (!c) return
  const old = view.scale
  view.scale = Math.min(4, Math.max(0.01, view.scale * f))
  if (sx !== undefined && sy !== undefined) {
    const r = c.getBoundingClientRect()
    const dx = sx - r.left - r.width / 2
    const dy = sy - r.top - r.height / 2
    view.cx += dx / old - dx / view.scale
    view.cz += dy / old - dy / view.scale
  }
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY)
}
function onDown(e: PointerEvent) {
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y)
  }
}
function onMove(e: PointerEvent) {
  const p = pointers.get(e.pointerId)
  if (!p) return
  if (pointers.size === 1) {
    view.cx -= (e.clientX - p.x) / view.scale
    view.cz -= (e.clientY - p.y) / view.scale
  }
  p.x = e.clientX
  p.y = e.clientY
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    if (pinchDist > 0) zoom(d / pinchDist)
    pinchDist = d
  }
}
function onUp(e: PointerEvent) {
  pointers.delete(e.pointerId)
  pinchDist = 0
}

/** MOB の表示座標を、前回→今回の補間で作る（1秒遅れでなめらかに動く） */
function buildMobDraw(now: number): number {
  if (!mobCurr) return 0
  const curr = mobCurr
  if (mobDraw.length < curr.count * 2) mobDraw = new Float32Array(curr.count * 2)
  const prev = mobPrev && mobPrev.count === curr.count ? mobPrev : curr
  // 前回が古すぎる（切断明け等）ときは補間せず現在位置を出す
  const alpha = now - mobCurrAt > 2000 ? 1 : Math.min(1, Math.max(0, (now - mobCurrAt) / 1000))
  // 表示範囲の外の点は補間も描画もしない（拡大しているときに全車を回さない。
  // 補間で動く分として余白150mを付ける）
  const c = canvas.value
  const halfW = c ? c.clientWidth / 2 / view.scale + 150 : Infinity
  const halfH = c ? c.clientHeight / 2 / view.scale + 150 : Infinity
  let used = 0
  for (let i = 0; i < curr.count; i++) {
    if (!curr.active[i]) continue
    let x = curr.positions[i * 2]
    let z = curr.positions[i * 2 + 1]
    if (Math.abs(x - view.cx) > halfW || Math.abs(z - view.cz) > halfH) continue
    if (prev.active[i] && alpha < 1) {
      const px = prev.positions[i * 2]
      const pz = prev.positions[i * 2 + 1]
      // 再出現などで大きく跳んだ車は補間しない（距離の2乗で判定し hypot を避ける）
      const dx = x - px
      const dz = z - pz
      if (dx * dx + dz * dz < 120 * 120) {
        x = px + dx * alpha
        z = pz + dz * alpha
      }
    }
    mobDraw[used * 2] = x
    mobDraw[used * 2 + 1] = z
    used++
  }
  return used
}

function frame(t: number) {
  raf = requestAnimationFrame(frame)
  // 地図は1秒に20回描けば十分（補間がなめらかに見える程度）
  if ((lastDraw > 0 && t - lastDraw < 50) || !canvas.value || !worldMap) return
  const dt = lastDraw > 0 ? Math.min(0.25, (t - lastDraw) / 1000) : 0
  lastDraw = t
  if (!fitted) fitAll()
  // プレイヤーは届いた位置へ指数的に追いつかせる
  const k = 1 - Math.exp(-dt * 4)
  const others: OtherPlayer[] = []
  for (const p of shownPlayers.values()) {
    p.x += (p.tx - p.x) * k
    p.z += (p.tz - p.z) * k
    let dh = p.theading - p.heading
    while (dh > Math.PI) dh -= Math.PI * 2
    while (dh < -Math.PI) dh += Math.PI * 2
    p.heading += dh * k
    others.push(p)
  }
  worldMap.draw(canvas.value, view, {
    x: 0,
    z: 0,
    fx: 1,
    fz: 0,
    showSelf: false,
    mobMinScale: 0,
    mob: mobDraw,
    mobCount: buildMobDraw(performance.now()),
    others,
    congestion,
    event: eventInfo.value
      ? { x: eventInfo.value.x, z: eventInfo.value.z, radius: eventInfo.value.radius }
      : null,
  })
}

function setPlayers(list: ViewerPlayer[]) {
  playerCount.value = list.length
  const seen = new Set<number>()
  for (const p of list) {
    seen.add(p.id)
    const shown = shownPlayers.get(p.id)
    if (shown) {
      shown.name = p.name
      shown.userId = p.userId
      shown.tx = p.x
      shown.tz = p.z
      shown.theading = p.h
    } else {
      shownPlayers.set(p.id, { id: p.id, name: p.name, userId: p.userId, x: p.x, z: p.z, heading: p.h, tx: p.x, tz: p.z, theading: p.h })
    }
  }
  for (const id of [...shownPlayers.keys()]) if (!seen.has(id)) shownPlayers.delete(id)
}

function setMob(snap: ViewerMobSnapshot) {
  mobPrev = mobCurr
  mobCurr = snap
  mobCurrAt = performance.now()
  mobCount.value = snap.activeCount
  mobSampled.value = snap.sampled
}

/** 古いサーバーから届く全車スナップショットを、観覧用の座標の形に読み替える */
function mobFromTraffic(buf: ArrayBuffer): ViewerMobSnapshot | null {
  if (!net) return null
  const snap = decodeTraffic(buf)
  const positions = new Float32Array(snap.count * 2)
  const active = new Uint8Array(snap.count).fill(1)
  const smp = createSample()
  for (let i = 0; i < snap.count; i++) {
    const e = net.allEdgeById(snap.edge[i])
    if (!e) {
      active[i] = 0
      continue
    }
    net.sample(e, snap.s[i], RoadNetwork.laneOffset(e, Math.min(snap.lanePos[i], e.simLanes - 1)), smp)
    positions[i * 2] = smp.x
    positions[i * 2 + 1] = smp.z
  }
  return { count: snap.count, positions, active, activeCount: snap.count, sampled: false }
}

function connect() {
  const url = settings.serverUrl.trim()
  if (!url) {
    status.value = '接続先サーバーが設定されていないため、MOB・プレイヤーは表示できません（設定画面でサーバーを指定してください）'
    return
  }
  status.value = 'サーバーに接続中…'
  const sock = new WebSocket(url)
  sock.binaryType = 'arraybuffer'
  ws = sock
  sock.onopen = () => {
    retry = 0
    sock.send(JSON.stringify({ t: 'view', protocol: PROTOCOL_VERSION, compact: true }))
    wasConnected = true
    status.value = '接続中（観覧のみ・プレイには参加していません）'
  }
  sock.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      const kind = new Uint8Array(ev.data)[0]
      if (kind === MSG_VIEWER_MOB) setMob(decodeViewerMob(ev.data))
      else if (kind === MSG_CONGESTION) congestion = congestionDecoder.apply(ev.data)
      else {
        const snap = mobFromTraffic(ev.data)
        if (snap) setMob(snap)
      }
      return
    }
    const msg = JSON.parse(ev.data as string) as ServerMessage
    if (msg.t === 'updateRequired') {
      // 通信はできているが規格が合わない。メンテナンス中ではなく更新を促して止める
      stopped = true
      status.value = updateRequiredText(platformKind(), msg.protocol, msg.minProtocol)
      sock.close()
    }
    else if (msg.t === 'event') eventInfo.value = msg.event
    else if (msg.t === 'eventEnd') eventInfo.value = null
    else if (msg.t === 'viewPlayers') setPlayers(msg.list)
    else if (msg.t === 'players') {
      // 古いサーバー: プレイヤー一覧をそのまま使う
      setPlayers(msg.list.map((p) => ({ id: p.id, name: p.name, userId: p.userId, x: p.x, z: p.z, h: p.h, v: p.v, color: p.color })))
    } else if (msg.t === 'time') {
      const hh = Math.floor(msg.hour)
      const mm = Math.floor((msg.hour % 1) * 60)
      gameTime.value = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
    }
  }
  sock.onclose = (ev) => {
    if (closed || stopped) return
    const c = classifyClose(ev.code, wasConnected)
    if (!c.retry) {
      stopped = true
      status.value = c.state === 'update-required' ? updateRequiredText(platformKind()) : c.reason
      return
    }
    // サーバーと通信できない間は「メンテナンス中」と出し、間隔をあけて再接続する
    wasConnected = false
    status.value = maintenanceText(c.reason)
    const wait = Math.min(10000, 1000 * 2 ** retry++)
    setTimeout(() => !closed && connect(), wait)
  }
}

onMounted(async () => {
  raf = requestAnimationFrame(frame)
  // 道路網は地図描画＋渋滞区間描画のためだけに持つ。全域が大きい
  // （一都三県級）場合は粗い全体グラフだけを部分構築し、初期ダウンロードと
  // ヒープを抑える（生活道路とその渋滞表示は出ない）。23区級では従来どおり
  // 全域構築で見た目を保つ。?viewMap=coarse|full で明示指定もできる。
  // 粗グラフが無い・取れない環境では従来方式へフォールバックする。
  // 粗グラフ地図でも拡大時は表示範囲の道路タイルだけを遅延読み込みして
  // 生活道路を重ねる（viewDetailTiles.ts）。静的レイヤーはキャッシュし、
  // 毎フレームは MOB・渋滞・プレイヤーだけを描く（WorldMap の cacheStatic）
  const q = new URLSearchParams(location.search).get('viewMap')
  const override: ViewMapOverride = q === 'coarse' || q === 'full' ? q : null
  const manifest = await fetchTilesManifest(DATA)
  const coarse = shouldUseCoarseForView(manifest, override)
    ? await loadCoarseNetwork(DATA, manifest)
    : null
  if (coarse) {
    coarseMap.value = true
    net = new RoadNetwork(coarse.data, {
      partial: true,
      totalEdges: coarse.manifest.totalEdges,
      totalAllEdges: coarse.manifest.totalAllEdges,
    })
  } else {
    const res = await fetchNetworkWithProgress(`${DATA}/road/network`, decodeNetwork, () => {})
    if (!res.ok || !res.data) {
      status.value = '道路データがありません（npm run data で作成してください）'
      return
    }
    net = new RoadNetwork(res.data)
  }
  worldMap = new WorldMap(
    net,
    `${DATA}/water/water.json`,
    `${DATA}/rail/rail.json`,
    `${DATA}/rail/stations.json`,
    `${DATA}/landuse/landuse.json`,
    `${DATA}/extras/subway.json`,
    {
      // 静的レイヤーはキャッシュして毎フレーム描き直さない（かくかく対策）。
      // 粗グラフ地図では拡大時だけ生活道路タイルを遅延読み込みして重ねる
      cacheStatic: true,
      buildingIndexUrl: `${DATA}/bldg/index.json`,
      detail: coarse && manifest ? new ViewDetailTiles(DATA, manifest) : null,
    },
  )
  fitted = false
  connect()
})
onBeforeUnmount(() => {
  closed = true
  cancelAnimationFrame(raf)
  ws?.close()
})
</script>

<template>
  <div class="view">
    <header class="nav">
      <RouterLink to="/" class="logo">Kei Drive</RouterLink>
      <span class="links">
        <RouterLink to="/play">走る</RouterLink>
        <RouterLink to="/stats">サーバー状況</RouterLink>
        <RouterLink to="/settings">設定</RouterLink>
      </span>
    </header>

    <main>
      <h1>観覧</h1>
      <p class="note">
        {{ status }}
        <template v-if="mobCount > 0 || playerCount > 0">
          ・ MOB {{ mobCount.toLocaleString() }} 台<template v-if="mobSampled">（点は間引き表示）</template> ・ プレイヤー {{ playerCount }} 人
          <template v-if="gameTime"> ・ ゲーム内 {{ gameTime }}</template>
        </template>
      </p>

      <div class="map-wrap">
        <canvas
          ref="canvas"
          class="map"
          @wheel="onWheel"
          @pointerdown="onDown"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onUp"
        />
        <div class="legend">
          <span class="dot mob"></span>MOB
          <span class="dot player"></span>プレイヤー
          <span class="swatch yellow"></span>混雑
          <span class="swatch red"></span>渋滞
          <template v-if="eventInfo">
            <span class="dot event"></span>抜き打ちイベント（{{ eventInfo.name }} 付近・半径{{ eventInfo.radius }}m・{{ eventInfo.reward.toLocaleString() }}コイン）
          </template>
        </div>
        <div class="tools">
          <button class="btn" @click="zoom(1.5)">＋</button>
          <button class="btn" @click="zoom(1 / 1.5)">－</button>
          <button class="btn" @click="fitAll">全体</button>
        </div>
      </div>
      <p class="hint">
        ドラッグで移動、ホイール・ピンチで拡大縮小できます。地図は北が上です。
        <template v-if="coarseMap">範囲が広いため引いた地図は幹線のみ表示です。拡大すると生活道路も表示されます（生活道路の渋滞表示は出ません）。</template>
      </p>

      <h2 class="stats-title">チャット履歴</h2>
      <p class="note">
        全体チャットの履歴を閲覧できます。不適切な発言は、各発言の「通報」ボタンから
        理由を選んで通報できます（通報内容は運営へメールで届きます）。
      </p>
      <p v-if="account.loggedIn">
        <button class="btn" @click="showChatHistory = true">チャットの履歴を見る・通報する</button>
      </p>
      <p v-else class="note">
        チャット履歴の閲覧と通報にはログインが必要です。
        <RouterLink to="/account?redirect=/view">ログインする</RouterLink>
      </p>
      <ChatHistoryDialog v-if="showChatHistory" @close="showChatHistory = false" />

      <h2 class="stats-title">サーバー負荷</h2>
      <ServerStats />
    </main>
  </div>
</template>

<style scoped>
.view {
  min-height: 100vh;
}
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: max(14px, env(safe-area-inset-top)) clamp(16px, 4vw, 48px) 14px;
}
.logo {
  font-weight: 800;
  color: var(--text);
  text-decoration: none;
}
.links {
  display: flex;
  gap: 20px;
  font-size: 14px;
}
.links a {
  color: var(--text);
  text-decoration: none;
  opacity: 0.8;
}
main {
  max-width: 1280px;
  margin: 0 auto;
  padding: 12px clamp(16px, 4vw, 48px) 64px;
}
h1 {
  font-size: clamp(26px, 4vw, 38px);
  margin: 12px 0 8px;
}
.note {
  opacity: 0.8;
  line-height: 1.7;
}
.map-wrap {
  position: relative;
  height: min(72vh, 820px);
  min-height: 380px;
  background: #0a0e18;
  border: 1px solid var(--line, rgba(255, 255, 255, 0.14));
  border-radius: 14px;
  overflow: hidden;
}
.map {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  cursor: grab;
}
.legend {
  position: absolute;
  left: 12px;
  bottom: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.75);
  background: rgba(10, 14, 24, 0.75);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  pointer-events: none;
}
.legend .dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.legend .dot.mob {
  background: rgba(220, 228, 245, 0.9);
}
.legend .dot.player {
  background: #4fb3ff;
  margin-left: 8px;
}
.legend .swatch {
  display: inline-block;
  width: 18px;
  height: 4px;
  border-radius: 2px;
  margin-left: 8px;
}
.legend .yellow {
  background: #ffc400;
}
.legend .red {
  background: #ff2d20;
}
.legend .dot.event {
  background: #ff4fb8;
  margin-left: 8px;
  box-shadow: 0 0 0 3px rgba(255, 79, 184, 0.35);
}
.tools {
  position: absolute;
  right: 12px;
  bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tools .btn {
  min-width: 56px;
}
.hint {
  font-size: 13px;
  opacity: 0.65;
}
.stats-title {
  font-size: clamp(20px, 3vw, 28px);
  margin: 36px 0 4px;
}
</style>
