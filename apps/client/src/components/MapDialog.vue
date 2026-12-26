<script setup lang="ts">
/**
 * 全体地図のダイアログ。ミニマップのクリック（または M キー）で開く。
 * ドラッグで移動、ホイール・ピンチ・＋－ボタンで拡大縮小、「現在地」で自分の位置に戻る。
 * 地図の上をクリック（タップ）すると、そこまで自動運転で行くか、
 * そこまでナビ案内するか、近くの道路へジャンプするか、
 * その場所をGoogleマップで開くかを選べる。
 * 選択肢は自動運転を一番目立たせ、案内を次点、ジャンプは控えめにする。
 * 目的地を設定中は、地図画面から目的地のクリアもできる。
 * 最初のポップアップは場所名とボタンだけの短いものにし、ジャンプ／自動運転の
 * ボタンを押してから、項目ごとの注意事項（料金・高速出入りの精算、自動運転の
 * オプションと速度・違反の扱い）をスクロール可能な確認ダイアログで出して、
 * 実施するかどうか選べるようにする（スマホでも全部表示できるようにするため）
 * ほかのプレイヤーの一覧は地図を覆わないよう常時表示せず、ボタンから専用
 * ダイアログで開く。地図上のプレイヤーの矢印・名前をクリックしたときも、
 * 場所のポップアップより優先して同じ追従／視点の選択肢を出す。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { hud, ui, type JumpTarget } from '../game/state.ts'
import { localToLonLat } from '@shutoko/shared'
import type { MapView } from '../game/ui/WorldMap.ts'
import AutopilotSettings from './AutopilotSettings.vue'
import PlayerName from './PlayerName.vue'
import { delivery } from '../game/delivery.ts'
import { serverEvent } from '../game/event.ts'

const canvas = ref<HTMLCanvasElement>()
const view: MapView = { cx: 0, cz: 0, scale: 0.25 }
let follow = true
let raf = 0
let last = 0
const pointers = new Map<number, { x: number; y: number }>()
let pinchDist = 0
/** クリックかドラッグかを見分けるため、押した位置と動いた量 */
let downAt: { x: number; y: number; moved: number; multi: boolean } | null = null
/** ジャンプするか聞いている道路 */
const jump = ref<JumpTarget | null>(null)
const jumpMiss = ref(false)
/** 遠方クリック先の道路タイルを裏で用意している間 */
const jumpSearching = ref(false)
let pickSeq = 0
/** クリックした場所（ゲーム内座標。Googleマップで開くのに使う） */
const picked = ref<{ x: number; z: number } | null>(null)
/** 自動運転を始められなかった理由 */
const autoError = ref('')
/** 注意事項の確認ダイアログ（null = 最初の短いポップアップ） */
const confirmMode = ref<'jump' | 'autopilot' | null>(null)
/** ほかのプレイヤー（地図上のクリック判定にも使うため座標つき） */
type OtherPlayerInfo = { id: number; name: string; userId?: string; dist: number; x: number; z: number }
const players = ref<OtherPlayerInfo[]>([])
/** ほかのプレイヤー一覧の専用ダイアログを開いているか */
const playersOpen = ref(false)
/** 地図上でクリックしたプレイヤー（追従／視点の選択肢を出す） */
const selectedPlayer = ref<OtherPlayerInfo | null>(null)

function close() {
  hud.mapOpen = false
}

function center() {
  follow = true
}

function zoom(f: number, sx?: number, sy?: number) {
  const c = canvas.value
  if (!c) return
  const old = view.scale
  view.scale = Math.min(4, Math.max(0.03, view.scale * f))
  // マウスの位置を中心に拡大縮小
  if (sx !== undefined && sy !== undefined && !follow) {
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
  if (pointers.size === 1) downAt = { x: e.clientX, y: e.clientY, moved: 0, multi: false }
  else if (downAt) downAt.multi = true
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y)
  }
}

function onMove(e: PointerEvent) {
  const p = pointers.get(e.pointerId)
  if (!p) return
  if (pointers.size === 1) {
    const dx = e.clientX - p.x, dy = e.clientY - p.y
    if (downAt) downAt.moved += Math.hypot(dx, dy)
    // 少しだけ動いたのはクリックとみなす（ドラッグで地図を動かさない）
    if (!downAt || downAt.moved > 6) {
      follow = false
      view.cx -= dx / view.scale
      view.cz -= dy / view.scale
    }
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
  const d = downAt
  if (pointers.size === 0) downAt = null
  if (e.type !== 'pointerup' || !d || d.multi || d.moved > 6 || pointers.size > 0) return
  pick(e.clientX, e.clientY)
}

/** クリックした画面の位置 → ゲーム内の座標 → 近くの道路 */
function pick(sx: number, sy: number) {
  const c = canvas.value
  if (!c || !ui.findJump) return
  const r = c.getBoundingClientRect()
  const x = view.cx + (sx - r.left - r.width / 2) / view.scale
  const z = view.cz + (sy - r.top - r.height / 2) / view.scale
  // 地図上のプレイヤー（青い矢印と、その上の名前・表示ID）をクリックしたら、
  // 場所のポップアップより優先して追従／視点の選択肢を出す。
  // 一覧は1秒更新なので、クリック時点の最新位置を取り直してから判定する。
  refreshPlayers()
  let hit: OtherPlayerInfo | null = null
  let hitScore = Infinity
  for (const pl of players.value) {
    const px = r.left + r.width / 2 + (pl.x - view.cx) * view.scale
    const py = r.top + r.height / 2 + (pl.z - view.cz) * view.scale
    const dx = sx - px
    const dy = sy - py
    // 矢印（中心付近）と名前・表示ID（矢印の上）の両方を押せる範囲にする
    if (Math.abs(dx) > 44 || dy < -38 || dy > 16) continue
    const score = Math.hypot(dx, dy + 8)
    if (score < hitScore) {
      hit = pl
      hitScore = score
    }
  }
  if (hit) {
    selectedPlayer.value = hit
    playerError.value = ''
    jump.value = null
    jumpMiss.value = false
    picked.value = null
    autoError.value = ''
    confirmMode.value = null
    view.marker = null
    last = 0
    return
  }
  selectedPlayer.value = null
  const seq = ++pickSeq
  const t = ui.findJump(x, z)
  picked.value = { x, z }
  jump.value = t
  jumpMiss.value = false
  jumpSearching.value = false
  autoError.value = ''
  confirmMode.value = null
  view.marker = t ? { x: t.x, z: t.z } : null
  last = 0
  if (t || !ui.prepareJumpTarget) {
    jumpMiss.value = !t
    return
  }
  // 常駐外の生活道路でも選べるよう、クリック地点まわりだけ裏で先読みしてから探し直す。
  // 地図も走行画面も止めず、別の場所をクリックしたら古い結果は捨てる
  jumpSearching.value = true
  void ui.prepareJumpTarget(x, z)
    .then((prepared) => {
      if (seq !== pickSeq) return
      jumpSearching.value = false
      jump.value = prepared
      jumpMiss.value = !prepared
      view.marker = prepared ? { x: prepared.x, z: prepared.z } : null
      last = 0
    })
    .catch(() => {
      if (seq !== pickSeq) return
      jumpSearching.value = false
      jumpMiss.value = true
      last = 0
    })
}

function cancelJump() {
  pickSeq++
  jumpSearching.value = false
  jump.value = null
  jumpMiss.value = false
  selectedPlayer.value = null
  picked.value = null
  autoError.value = ''
  confirmMode.value = null
  view.marker = null
  last = 0
}

function openGoogleMap() {
  if (!picked.value) return
  const [lon, lat] = localToLonLat(picked.value.x, picked.value.z)
  window.open(`https://www.google.com/maps/search/?api=1&query=${lat},${lon}`, '_blank', 'noopener')
  cancelJump()
}

function doJump() {
  if (jump.value && ui.jumpTo) ui.jumpTo(jump.value)
  view.marker = null
  jump.value = null
  confirmMode.value = null
  follow = true
  close()
}

function doNavigation() {
  if (!jump.value || !ui.startNavigation) return
  const err = ui.startNavigation(jump.value)
  if (err) {
    autoError.value = err
    return
  }
  view.marker = null
  jump.value = null
  confirmMode.value = null
  follow = true
  close()
}

/** 設定中の目的地（1秒ごとに更新して表示・クリアに使う） */
const navDest = ref<{ name: string; remaining: number; autopilot: boolean } | null>(null)
function refreshNavDest() {
  navDest.value = ui.navigationDest?.() ?? null
}
function clearNavDest() {
  ui.clearNavigation?.()
  refreshNavDest()
}

function doAutopilot() {
  if (!jump.value || !ui.startAutopilot) return
  const err = ui.startAutopilot(jump.value)
  if (err) {
    autoError.value = err
    return
  }
  view.marker = null
  jump.value = null
  confirmMode.value = null
  follow = true
  close()
}

// ほかのプレイヤーの一覧（追従・視点の対象選び。1秒ごとに更新）
const playerError = ref('')
let playerTimer: ReturnType<typeof setInterval> | null = null
function refreshPlayers() {
  players.value = (ui.otherPlayers?.() ?? []).sort((a, b) => a.dist - b.dist)
  // 選択中のプレイヤーは距離・位置を最新にし、切断したら選択肢を閉じる
  if (selectedPlayer.value) {
    selectedPlayer.value = players.value.find((pl) => pl.id === selectedPlayer.value?.id) ?? null
  }
  refreshNavDest()
}
function openPlayers() {
  refreshPlayers()
  playerError.value = ''
  selectedPlayer.value = null
  playersOpen.value = true
}
function doFollow(id: number) {
  const err = ui.followPlayer?.(id)
  if (err) {
    playerError.value = err
    return
  }
  close()
}
function doSpectate(id: number) {
  const err = ui.spectatePlayer?.(id)
  if (err) {
    playerError.value = err
    return
  }
  close()
}
const distLabel = (d: number) => (d < 1000 ? `${Math.round(d)}m` : `${(d / 1000).toFixed(1)}km`)

function onKey(e: KeyboardEvent) {
  if (playersOpen.value) {
    if (e.code === 'Escape') playersOpen.value = false
    return
  }
  if (selectedPlayer.value) {
    if (e.code === 'Escape') selectedPlayer.value = null
    return
  }
  if (jump.value || jumpMiss.value) {
    if (e.code === 'Escape') {
      if (confirmMode.value) confirmMode.value = null
      else cancelJump()
    } else if (e.code === 'Enter' && jump.value && !delivery.active) {
      // Enter はまずジャンプの注意事項を開き、確認ダイアログでもう一度押すと実施する
      if (confirmMode.value === 'jump') doJump()
      else if (!confirmMode.value) confirmMode.value = 'jump'
    }
    return
  }
  // マップ開閉キーは Input 側の割り当て（既定 M / 十字キー左）でトグルする。ここでは Esc のみ
  if (e.code === 'Escape') close()
}

function frame(t: number) {
  raf = requestAnimationFrame(frame)
  // 地図は 1秒に10回描けば十分
  if ((last > 0 && t - last < 100) || !canvas.value || !ui.worldMap || !ui.mapLive) return
  last = t
  const live = ui.mapLive()
  if (follow && !jump.value) {
    view.cx = live.x
    view.cz = live.z
  }
  ui.worldMap.draw(canvas.value, view, live)
}

onMounted(() => {
  refreshPlayers()
  playerTimer = setInterval(refreshPlayers, 1000)
  raf = requestAnimationFrame(frame)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  if (playerTimer) clearInterval(playerTimer)
  cancelAnimationFrame(raf)
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div class="overlay" @click.self="close">
    <div class="dialog">
      <div class="head">
        <strong>地図</strong>
        <span class="hint">ドラッグで移動・ホイールやピンチで拡大・クリックで自動運転／案内／ジャンプ／Googleマップ・プレイヤーをクリックで追従／視点</span>
        <button class="btn" @click="close">閉じる</button>
      </div>
      <canvas
        ref="canvas"
        class="map"
        @wheel="onWheel"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onUp"
      />
      <div v-if="jump && !confirmMode" class="confirm card">
        <div class="q">ここへどうしますか？</div>
        <div class="where">
          {{ jump.name }}
          <span v-if="jump.distance > 15" class="sub">（クリックした場所から約{{ Math.round(jump.distance) }}m）</span>
        </div>
        <div v-if="delivery.active" class="auto-error">案件受注中はジャンプできません（キャンセルすれば使えます）</div>
        <div v-if="autoError" class="auto-error">{{ autoError }}</div>
        <!-- 優先順位は自動運転 ＞ 案内 ＞ ジャンプ。自動運転を全幅の強調色で一番目立たせ、ジャンプは控えめにする -->
        <div class="actions">
          <button class="btn primary btn-autopilot" @click="confirmMode = 'autopilot'">自動運転で行く</button>
          <div class="row secondary-row">
            <button class="btn btn-navigation" @click="doNavigation">ここまで案内</button>
            <button class="btn btn-jump" :disabled="!!delivery.active" :title="delivery.active ? '案件受注中はジャンプできません' : ''" @click="confirmMode = 'jump'">ジャンプする（200コイン）{{ delivery.active ? '（受注中は不可）' : '' }}</button>
          </div>
          <div class="row tertiary-row">
            <button class="btn btn-subtle" @click="cancelJump">やめる</button>
            <button class="btn btn-subtle" @click="openGoogleMap">Googleマップで開く</button>
          </div>
        </div>
      </div>
      <div v-else-if="jump && confirmMode === 'jump'" class="confirm card">
        <div class="q">ジャンプしますか？</div>
        <div class="confirm-body">
          <div class="where">
            {{ jump.name }}
            <span v-if="jump.distance > 15" class="sub">（クリックした場所から約{{ Math.round(jump.distance) }}m）</span>
          </div>
          <ul class="jump-fee">
            <li>料金は200コイン（残高不足でもマイナスになる）</li>
            <li>高速→下道: 降りたことにして高速料金を精算（直線1kmあたり首都高100コイン・それ以外25コイン）</li>
            <li>下道→高速: そこから入場したことになる</li>
          </ul>
          <div v-if="serverEvent.current && !serverEvent.achieved && !serverEvent.jumped" class="jump-event-warning">
            ⚠ ゲリライベント開催中：ジャンプするとイベント報酬（{{ serverEvent.current.reward.toLocaleString() }}コイン）が無効になります
          </div>
        </div>
        <div class="row">
          <button class="btn" @click="confirmMode = null">戻る</button>
          <button class="btn primary" :disabled="!!delivery.active" @click="doJump">ジャンプする（200コイン）</button>
        </div>
      </div>
      <div v-else-if="jump && confirmMode === 'autopilot'" class="confirm card">
        <div class="q">ここまで自動運転で行きますか？</div>
        <div class="confirm-body">
          <div class="where">
            {{ jump.name }}
            <span v-if="jump.distance > 15" class="sub">（クリックした場所から約{{ Math.round(jump.distance) }}m）</span>
          </div>
          <div v-if="autoError" class="auto-error">{{ autoError }}</div>
          <div class="auto-options">
            <div class="auto-options-title">自動運転のオプション</div>
            <AutopilotSettings />
          </div>
        </div>
        <div class="row">
          <button class="btn" @click="confirmMode = null">戻る</button>
          <button class="btn primary" @click="doAutopilot">自動運転を開始する</button>
        </div>
      </div>
      <div v-else-if="jumpSearching" class="confirm card">
        <div class="q">近くの道路を探しています…</div>
        <div class="where sub">遠方の道路データを裏で読み込んでいます。画面は止まりません。</div>
        <div class="row">
          <button class="btn" @click="cancelJump">やめる</button>
          <button class="btn" @click="openGoogleMap">ここをGoogleマップで開く</button>
        </div>
      </div>
      <div v-else-if="jumpMiss" class="confirm card">
        <div class="q">近くに道路がありません</div>
        <div class="where sub">ジャンプするには道路の近く（300m以内）をクリックしてください</div>
        <div class="row">
          <button class="btn" @click="cancelJump">やめる</button>
          <button class="btn" @click="openGoogleMap">ここをGoogleマップで開く</button>
        </div>
      </div>
      <div v-if="navDest && !jump && !jumpMiss && !selectedPlayer" class="nav-dest card">
        <div class="players-title">目的地{{ navDest.autopilot ? '（自動運転中）' : '' }}</div>
        <div class="player-row">
          <span class="player-name">{{ navDest.name }}</span>
          <span class="sub">残り {{ distLabel(navDest.remaining) }}</span>
          <button class="btn" @click="clearNavDest">目的地をクリア</button>
        </div>
      </div>
      <!-- 一覧は常時表示せず、ボタンから専用ダイアログで開く（地図を覆わないため） -->
      <button
        v-if="!jump && !jumpMiss && !selectedPlayer"
        class="btn players-button"
        @click="openPlayers"
      >
        ほかのプレイヤーの情報を見る（{{ players.length }}人）
      </button>
      <div v-if="selectedPlayer" class="confirm card player-pick">
        <div class="q">このプレイヤーをどうしますか？</div>
        <div class="where">
          <PlayerName :name="selectedPlayer.name" :user-id="selectedPlayer.userId" />
          <span class="sub">（{{ distLabel(selectedPlayer.dist) }}）</span>
        </div>
        <div v-if="playerError" class="auto-error">{{ playerError }}</div>
        <div class="row">
          <button class="btn btn-subtle" @click="selectedPlayer = null">やめる</button>
          <button class="btn" @click="doFollow(selectedPlayer.id)">追従する</button>
          <button class="btn primary" @click="doSpectate(selectedPlayer.id)">視点で見る</button>
        </div>
      </div>
      <div v-if="playersOpen" class="players-overlay" @click.self="playersOpen = false">
        <div class="players-dialog" role="dialog" aria-label="ほかのプレイヤー">
          <div class="head">
            <strong>ほかのプレイヤー</strong>
            <span class="hint">近い順・1秒ごとに更新</span>
            <button class="btn" @click="playersOpen = false">閉じる</button>
          </div>
          <div class="players-body">
            <div v-if="playerError" class="auto-error">{{ playerError }}</div>
            <div v-if="players.length === 0" class="players-empty">ほかのプレイヤーはいません</div>
            <div v-for="pl in players" :key="pl.id" class="player-row">
              <span class="player-name"><PlayerName :name="pl.name" :user-id="pl.userId" /></span>
              <span class="sub">{{ distLabel(pl.dist) }}</span>
              <button class="btn" @click="doFollow(pl.id)">追従する</button>
              <button class="btn" @click="doSpectate(pl.id)">視点で見る</button>
            </div>
          </div>
        </div>
      </div>
      <div class="legend">
        <span class="swatch yellow"></span>混雑
        <span class="swatch red"></span>渋滞
        <span class="swatch route"></span>案内コース
        <template v-if="delivery.active || delivery.offer">
          <span class="pin pickup">集</span>集荷
          <span class="pin dropoff">配</span>配達
        </template>
      </div>
      <div class="tools">
        <button class="btn" @click="zoom(1.5)">＋</button>
        <button class="btn" @click="zoom(1 / 1.5)">－</button>
        <button class="btn" @click="center">現在地</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: rgba(0, 0, 0, 0.45);
  display: grid;
  place-items: center;
}
/* 地図も設定・車種ダイアログと同じ大きさ。
   パソコンは画面の80%（80dvw×80dvh）、スマホは全画面 */
.dialog {
  position: relative;
  width: 80vw;
  width: 80dvw;
  height: 80vh;
  height: 80dvh;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .dialog {
    width: 100vw;
    width: 100dvw;
    height: 100vh;
    height: 100dvh;
    border: none;
    border-radius: 0;
  }
  /* 全画面時は見出し帯もノッチを避ける */
  .head {
    padding-top: max(8px, env(safe-area-inset-top));
    padding-right: max(12px, env(safe-area-inset-right));
    padding-left: max(12px, env(safe-area-inset-left));
  }
  .hint { font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
}
/* 地図の見出し帯は案内標識: 緑地に白文字 */
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  background: var(--sign);
  color: #fff;
}
.head strong {
  font-size: 17px;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.hint {
  flex: 1;
  font-size: 12px;
  line-height: 1.45;
  color: rgba(255, 255, 255, 0.85);
}
.head .btn {
  flex: none;
  background: rgba(14, 16, 15, 0.35);
  border-color: rgba(255, 255, 255, 0.6);
  color: #fff;
}
.map {
  flex: 1;
  width: 100%;
  min-height: 0;
  touch-action: none;
  cursor: grab;
}
.legend {
  position: absolute;
  left: max(12px, env(safe-area-inset-left));
  bottom: calc(max(12px, env(safe-area-inset-bottom)) + 32px);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  font-size: 12px;
  color: var(--sub);
  background: rgba(14, 16, 15, 0.85);
  border: 1px solid var(--line);
  border-radius: 2px;
  pointer-events: none;
}
.legend .swatch {
  display: inline-block;
  width: 18px;
  height: 4px;
  border-radius: 2px;
}
.legend .yellow {
  background: var(--accent);
}
.legend .red {
  background: #ff2d20;
  margin-left: 8px;
}
.legend .pin {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 2px;
  color: #fff;
  font-size: 10px;
  font-weight: 800;
  margin-left: 8px;
}
.legend .route { background: #2f7bff; margin-left: 8px; }
.legend .pin.pickup { background: var(--accent); color: var(--accent-ink); }
.legend .pin.dropoff { background: var(--sign); }
.tools {
  position: absolute;
  right: max(12px, env(safe-area-inset-right));
  bottom: max(12px, env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tools .btn {
  min-width: 56px;
  min-height: var(--tap);
  background: rgba(14, 16, 15, 0.9);
}
.confirm {
  position: absolute;
  left: 50%;
  bottom: max(16px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  min-width: 280px;
  width: 440px;
  max-width: calc(100% - 32px);
  /* スマホの縦・横画面でも収まるよう高さを制限し、中身はスクロールさせる */
  max-height: min(560px, calc(100% - 76px));
  display: flex;
  flex-direction: column;
  padding: 14px 16px;
  background: rgba(14, 16, 15, 0.97);
  border: 1px solid var(--line);
  border-top: 3px solid var(--accent);
  border-radius: var(--radius);
}
.confirm .q {
  font-size: 13px;
  font-weight: 700;
  color: var(--sub);
  margin-bottom: 2px;
}
.confirm .where {
  font-size: 17px;
  font-weight: 800;
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}
.confirm .sub {
  color: var(--sub);
  font-size: 12px;
}
.confirm .btn:disabled {
  opacity: 0.45;
  filter: grayscale(0.8);
  cursor: not-allowed;
}
.confirm .row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  flex: none;
}
/* 最初のポップアップの選択肢の優先順位: 自動運転 ＞ 案内 ＞ ジャンプ ＞ その他 */
.confirm .actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: none;
}
.confirm .btn-autopilot {
  width: 100%;
  min-height: 56px;
  padding: 12px 16px;
  border-radius: var(--radius);
  font-size: 17px;
  font-weight: 800;
}
.confirm .secondary-row {
  justify-content: stretch;
}
.confirm .secondary-row .btn {
  /* 狭い画面では縦に折り返して、ラベルがはみ出さないようにする */
  flex: 1 1 150px;
  min-height: var(--tap);
  padding: 7px 10px;
}
/* 案内は標識緑、ジャンプは控えめに（優先順位を色でも示す） */
.confirm .btn-navigation {
  border-color: var(--sign);
  background: var(--sign);
  color: #fff;
  font-weight: 800;
}
.confirm .btn-jump {
  border-color: var(--line);
  background: transparent;
  color: var(--sub);
  font-size: 13px;
}
.confirm .tertiary-row {
  justify-content: space-between;
}
.confirm .btn-subtle {
  min-height: var(--tap);
  padding: 5px 12px;
  border-color: transparent;
  background: transparent;
  color: var(--sub);
  font-size: 13px;
}
.confirm-body {
  overflow-y: auto;
  min-height: 0;
  margin-bottom: 12px;
}
.confirm-body .where {
  margin-bottom: 8px;
}
.auto-options {
  border-top: 1px solid var(--line);
  padding-top: 10px;
  margin-bottom: 12px;
}
.auto-options-title {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 4px;
}
.auto-error {
  color: var(--accent);
  font-size: 13px;
  margin-bottom: 12px;
}
.jump-event-warning {
  font-size: 13px;
  font-weight: 700;
  line-height: 1.55;
  color: #ffd7d4;
  background: rgba(14, 16, 15, 0.9);
  border: 1px solid var(--line);
  border-left: 4px solid var(--danger);
  border-radius: var(--radius);
  padding: 6px 10px;
  margin: 8px 0;
}
.jump-fee {
  font-size: 12px;
  line-height: 1.55;
  padding-left: 28px;
  color: var(--text);
  background: var(--bg2);
  border: 1px solid var(--line);
  border-left: 4px solid var(--accent);
  border-radius: var(--radius);
  padding: 6px 10px;
  margin: 8px 0;
}

.nav-dest {
  position: absolute;
  left: max(12px, env(safe-area-inset-left));
  bottom: calc(max(12px, env(safe-area-inset-bottom)) + 72px);
  min-width: 240px;
  max-width: calc(100% - 24px);
}
.players-button {
  position: absolute;
  left: max(12px, env(safe-area-inset-left));
  top: calc(max(12px, env(safe-area-inset-top)) + 56px);
  max-width: calc(100% - 24px);
  min-height: var(--tap);
  padding: 8px 12px;
  background: rgba(14, 16, 15, 0.9);
  color: var(--sub);
  font-size: 13px;
}
/* 専用ダイアログも設定・車種ダイアログと同じ大きさ。
   パソコンは画面の80%（80dvw×80dvh）、スマホは全画面。
   地図ダイアログ自体がその大きさなので、内側では上限で収める */
.players-overlay {
  position: absolute;
  inset: 0;
  z-index: 5;
  background: rgba(0, 0, 0, 0.45);
  display: grid;
  place-items: center;
}
.players-dialog {
  width: 80vw;
  width: 80dvw;
  height: 80vh;
  height: 80dvh;
  max-width: 100%;
  max-height: 100%;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .players-dialog {
    width: 100vw;
    width: 100dvw;
    height: 100vh;
    height: 100dvh;
    border: none;
    border-radius: 0;
  }
}
.players-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 14px;
}
.players-empty {
  color: var(--sub);
  font-size: 14px;
  padding: 12px 0;
}
.players-title {
  font-weight: 700;
  margin-bottom: 6px;
}
.player-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  font-size: 13px;
  border-bottom: 1px solid var(--line);
}
.player-name {
  flex: 1 1 160px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.player-row .sub {
  color: var(--sub);
  font-size: 12px;
  white-space: nowrap;
}
.player-pick .row {
  justify-content: stretch;
}
.player-pick .row .btn {
  flex: 1 1 110px;
}
</style>
