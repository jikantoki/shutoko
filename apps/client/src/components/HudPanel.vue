<script setup lang="ts">
/** 速度・制限速度・道路名・風・違反回数と、性能の数字（fps など）を表示する */
import { computed, nextTick, ref, watch, type Component } from 'vue'
import { hud, settings, ui } from '../game/state.ts'
import { GAUGE_DESIGNS, cycleGaugeDesignId } from '../game/gaugeDesigns.ts'
import GaugeCluster from './GaugeCluster.vue'
import GaugeTriple from './GaugeTriple.vue'
import GaugeBikeLcd from './GaugeBikeLcd.vue'
import GaugeSport from './GaugeSport.vue'
import ViolationDialog from './ViolationDialog.vue'
import ChatHistoryDialog from './ChatHistoryDialog.vue'
import DeliveryPanel from './DeliveryPanel.vue'
import PlaceHud from './PlaceHud.vue'
import PlayerName from './PlayerName.vue'
import { violationFeed } from '../game/violations.ts'
import { chat } from '../game/chat.ts'
import { CHAT_FEE } from '../game/delivery.ts'
import { CHAT_MAX_LENGTH } from '@shutoko/shared'
import { platformKind } from '../platform.ts'
import { formatBytesPerSec } from '../game/netStats.ts'

/** 全プレイヤー向けチャットの入力欄（/ キーで開く。Enter 送信・Esc キャンセル） */
const chatText = ref('')
const chatError = ref('')
const chatInput = ref<HTMLInputElement | null>(null)
watch(
  () => chat.open,
  async (open) => {
    if (!open) return
    chatError.value = ''
    await nextTick()
    chatInput.value?.focus()
  },
)
function closeChat(): void {
  chat.open = false
  chatText.value = ''
  chatError.value = ''
  chatInput.value?.blur()
}
function submitChat(e: KeyboardEvent): void {
  // 日本語入力の変換確定 Enter では送信しない
  if (e.isComposing || e.keyCode === 229) return
  // sendChat は成功時に null を返すので、?? で受けると成功まで失敗扱いになる
  if (!ui.sendChat) {
    chatError.value = 'チャットを送信できませんでした'
    return
  }
  const err = ui.sendChat(chatText.value)
  if (err) {
    chatError.value = err
    return
  }
  closeChat()
}

/** 事故違反歴ダイアログを開いているか */
const showViolations = ref(false)
/** チャット履歴ダイアログを開いているか */
const showChatHistory = ref(false)

/**
 * 省メモリ（低画質）で読み直す（メモリ予算制の段階4の提案ボタン）。
 * チェックポイントを残すと次回起動が省メモリになる（PlayPage と同じ方式）
 */
function reloadLowQuality(): void {
  try {
    localStorage.setItem(
      'shutoko.loadingCheckpoint',
      JSON.stringify({ stage: 'manual', percent: 100, label: 'メモリ逼迫のため省メモリ再読み込み' }),
    )
  } catch {
    // 保存できなくても再読み込みはする
  }
  location.reload()
}
function dismissMemoryReload(): void {
  hud.memoryReloadSuggested = false
}

/**
 * メーターデザインの id → コンポーネント。
 * 新しいデザインを足すときは gaugeDesigns.ts の一覧とここに1件ずつ追加する。
 */
const GAUGE_COMPONENTS: Record<string, Component> = {
  kei: GaugeCluster,
  triple: GaugeTriple,
  'bike-lcd': GaugeBikeLcd,
  sport: GaugeSport,
}
const gaugeComponent = computed(() => GAUGE_COMPONENTS[settings.gaugeDesign] ?? GaugeCluster)
const gaugeDesignName = computed(
  () => GAUGE_DESIGNS.find((d) => d.id === settings.gaugeDesign)?.name ?? GAUGE_DESIGNS[0].name,
)
/** デザインが1種類だけのときは左右ボタンを無効にする */
const gaugeSwitchable = GAUGE_DESIGNS.length > 1
/** メーターの大きさ選択（画面比例サイズへの倍率。既定100%） */
const GAUGE_SCALES = [0.5, 0.75, 1, 1.25]
/**
 * メーター幅: 画面比例サイズ（39.0625vw、縦は77vhで頭打ち）に倍率を掛ける。
 * 125%でも左右ボタン込みで画面からはみ出さないよう 100vw-160px で頭打ちにする。
 */
const gaugeWidth = computed(
  () =>
    `min(calc(39.0625vw * ${settings.gaugeScale}), calc(77vh * ${settings.gaugeScale}), calc(100vw - 160px))`,
)
function cycleGauge(dir: 1 | -1): void {
  settings.gaugeDesign = cycleGaugeDesignId(settings.gaugeDesign, dir)
}

const modeLabel = {
  online: 'オンライン',
  offline: 'オフライン（1人）',
  connecting: '接続中…',
  maintenance: 'メンテナンス中',
  'update-required': '更新が必要です',
  'login-required': 'ログインが必要です',
  kicked: '切断されました',
}
/** ブラウザ版だけ、更新案内からその場で再読み込みできるようにする */
const isBrowser = platformKind() === 'browser'
function reloadPage() {
  location.reload()
}
const camLabel = { chase: '後方', far: '後方（遠）', hood: 'ボンネット' }
</script>

<template>
  <!-- 場所・時刻・天気（左上）とスポーン／ジャンプ時の場所カード（G12） -->
  <PlaceHud />
  <!--
    左下は下から、従来表示パネル・事故違反歴／チャット履歴ボタン（横並び）・違反チャットの順に積む。
    違反チャットは違反・事故やコイン消費（ホーン1回1コイン）のたびに1行増え、30秒で消える（violations.ts）。
    全プレイヤー向けチャットも同じ場所に送信者名つきで出る（/ キーで入力、1回5コイン・60秒クールダウン）。
    チャットは60秒間必ず消えず、事故・違反が連発しても押し出されない（間引くのはチャット以外の行だけ）。
  -->
  <!-- サーバーと通信できない（メンテナンス中）／規格が合わない（更新案内）の表示。
       スマホ縦画面でも収まるよう幅は画面内に収め、文は折り返す -->
  <div
    v-if="hud.connectionDetail"
    class="connection-banner"
    :class="{ update: hud.mode === 'update-required' }"
    role="status"
    aria-live="polite"
  >
    <div class="connection-title">{{ modeLabel[hud.mode] }}</div>
    <div class="connection-detail">{{ hud.connectionDetail }}</div>
    <button v-if="isBrowser && hud.mode === 'update-required'" type="button" class="btn connection-reload" @click="reloadPage">
      再読み込みして更新
    </button>
  </div>
  <div class="left-stack">
    <div v-if="violationFeed.length" class="violation-feed" aria-live="polite">
      <div
        v-for="e in violationFeed"
        :key="e.id"
        class="violation-line"
        :class="{ accident: e.accident, chat: e.chat, admin: e.admin }"
      >
        <span v-if="e.accident" class="violation-tag">事故</span><span v-if="e.admin" class="admin-tag">管理者</span><span v-if="e.chat" class="chat-name"><PlayerName :name="e.name ?? ''" :user-id="e.userId" /></span>{{ e.text }}
      </div>
    </div>
    <div v-if="chat.open" class="chat-box">
      <input
        ref="chatInput"
        v-model="chatText"
        type="text"
        :maxlength="CHAT_MAX_LENGTH"
        :placeholder="`全プレイヤーへ送信（${CHAT_FEE}コイン・Enterで送信・Escでキャンセル）`"
        aria-label="チャットメッセージ"
        @keydown.enter.prevent="submitChat"
        @keydown.esc.prevent="closeChat"
      />
      <div class="chat-note">
        <span v-if="chatError" class="chat-error">{{ chatError }}</span>
        <span v-else-if="chat.cooldownRemainSec > 0">チャットはあと{{ chat.cooldownRemainSec }}秒送れません（1回{{ CHAT_FEE }}コイン・60秒クールダウン）</span>
        <span v-else>1回{{ CHAT_FEE }}コイン・送信後は60秒送れません（最大{{ CHAT_MAX_LENGTH }}文字）</span>
        <span class="chat-count">{{ chatText.length }}/{{ CHAT_MAX_LENGTH }}</span>
      </div>
    </div>
    <div v-else-if="chat.cooldownRemainSec > 0" class="chat-cooldown">チャット送信まであと{{ chat.cooldownRemainSec }}秒</div>
    <div class="hud-buttons">
      <button type="button" class="hud-button" @click="showViolations = true">事故違反歴</button>
      <button type="button" class="hud-button" @click="showChatHistory = true">チャットの履歴を見る</button>
    </div>
    <div class="speed" :class="{ over: hud.overSpeed }">
    <!-- 時刻は左上の場所・時刻・天気表示（PlaceHud）へ移したので、ここは道路名と風だけ -->
    <div class="road">{{ hud.roadName }}<span v-if="hud.wind" class="wind">風 {{ hud.wind }}</span></div>
    <div class="kmh">
      <span class="num">{{ hud.speedKmh }}</span><span class="unit">km/h</span><span class="gear">{{ hud.gear }}</span><span class="rpm">{{ hud.rpm.toLocaleString() }} rpm</span>
    </div>
    <div class="limit-row">
      <span v-if="hud.limit" class="limit">{{ hud.limit }}</span>
      <span v-if="hud.overSpeed" class="warn">速度超過</span>
      <span v-else-if="hud.violationText" class="warn">{{ hud.violationText }}</span>
      <span class="viol">違反 {{ hud.violations }} 件<template v-if="hud.accidents"> / 事故 {{ hud.accidents }} 件</template></span>
    </div>
    </div>
  </div>
  <ViolationDialog v-if="showViolations" @close="showViolations = false" />
  <ChatHistoryDialog v-if="showChatHistory" @close="showChatHistory = false" />
  <DeliveryPanel />
  <!-- 自動運転中の表示と、開始・解除・到着のお知らせ（画面上部中央） -->
  <div v-if="hud.autopilot" class="autopilot" aria-live="polite">{{ hud.autopilot }}</div>
  <!-- ナビ案内（次の曲がり角）。自動運転中の表示があるときはその下に出す -->
  <div v-if="hud.navText" class="nav-guide" :class="{ below: !!hud.autopilot }" aria-live="polite">
    <span class="nav-arrow">{{ hud.navArrow }}</span>
    <span class="nav-main">{{ hud.navText }}</span>
    <span v-if="hud.navSub" class="nav-sub">{{ hud.navSub }}</span>
  </div>
  <div v-if="hud.notice" class="notice" aria-live="polite">{{ hud.notice }}</div>
  <div v-if="hud.streamNotice" class="stream-notice" aria-live="polite">{{ hud.streamNotice }}</div>
  <!-- メモリ予算制の段階4: 省メモリ再読み込みの提案（押すまで勝手には読み直さない） -->
  <div v-if="hud.memoryReloadSuggested" class="memory-warning" role="alert">
    <div>メモリ使用量が限界に近いため、省メモリ（低画質）での再読み込みをおすすめします</div>
    <div class="memory-warning-actions">
      <button type="button" @click="reloadLowQuality">省メモリで読み直す</button>
      <button type="button" @click="dismissMemoryReload">このまま続ける</button>
    </div>
  </div>
  <!--
    自動運転の解除・終了の画面。自動運転中／ナビ案内（最上段）と
    お知らせ（その下）のさらに下に固定で出すので、どれとも重ならない。
    位置を固定するのは、お知らせが消えたときに跳ね上がらないため
  -->
  <div v-if="hud.autopilotEnd" class="autopilot-end" role="alert" aria-live="assertive">
    <div class="autopilot-end-main">{{ hud.autopilotEnd }}</div>
    <div v-if="hud.autopilotEndSub" class="autopilot-end-sub">{{ hud.autopilotEndSub }}</div>
  </div>
  <!-- 高速道路への出入りなど、画面中央に大きく出すお知らせ -->
  <div v-if="hud.centerNotice" class="center-notice" aria-live="polite">
    <div class="center-notice-main">{{ hud.centerNotice }}</div>
    <div v-if="hud.centerNoticeSub" class="center-notice-sub">{{ hud.centerNoticeSub }}</div>
    <div v-if="hud.centerNoticeSub2" class="center-notice-sub2">{{ hud.centerNoticeSub2 }}</div>
  </div>
  <div v-if="hud.spectate" class="spectate" aria-live="polite">
    <span><PlayerName :name="hud.spectateName" :user-id="hud.spectateUserId" /> の視点で見ています（自分の車はその場に残ります）</span>
    <button type="button" @click="ui.stopSpectate?.()">通常視点に戻る</button>
  </div>
  <!--
    二眼メーターは画面中央下。左下の従来表示とは別に出す。
    表示・非表示の切替ボタンはメーターの上（非表示時も残る）、
    デザイン切替の左右ボタンはメーターの左右に置く。
    透明度スライダーは表示・非表示ボタンの隣に置き、調整結果がその場で見えるようにする
    （メーター非表示時はスライダーも隠し、表示ボタンだけ残す）。
    表示領域に余裕がない画面ではボタンごと出さない。
  -->
  <div class="gauge-area">
    <div class="gauge-bar">
      <span v-if="settings.gaugeVisible && gaugeSwitchable" class="gauge-name">{{ gaugeDesignName }}</span>
      <label v-if="settings.gaugeVisible" class="gauge-opacity">
        透明度
        <input
          v-model.number="settings.gaugeOpacity"
          type="range"
          min="0.15"
          max="1"
          step="0.05"
          aria-label="メーターの透明度"
        />
        <span>{{ Math.round(settings.gaugeOpacity * 100) }}%</span>
      </label>
      <span v-if="settings.gaugeVisible" class="gauge-size" role="group" aria-label="メーターのサイズ">
        サイズ
        <button
          v-for="scale in GAUGE_SCALES"
          :key="scale"
          type="button"
          :class="{ active: settings.gaugeScale === scale }"
          :aria-pressed="settings.gaugeScale === scale"
          @click="settings.gaugeScale = scale"
        >
          {{ Math.round(scale * 100) }}%
        </button>
      </span>
      <button
        type="button"
        class="gauge-toggle"
        :aria-pressed="settings.gaugeVisible"
        @click="settings.gaugeVisible = !settings.gaugeVisible"
      >
        {{ settings.gaugeVisible ? 'メーターを隠す' : 'メーターを表示' }}
      </button>
    </div>
    <div v-if="settings.gaugeVisible" class="gauge-row">
      <button
        type="button"
        class="gauge-nav"
        :disabled="!gaugeSwitchable"
        :title="gaugeSwitchable ? '前のメーター' : 'メーターは1種類だけです'"
        aria-label="前のメーター"
        @click="cycleGauge(-1)"
      >
        ◀
      </button>
      <component
        :is="gaugeComponent"
        class="gauge-wrap"
        :style="{ opacity: settings.gaugeOpacity, width: gaugeWidth }"
      />
      <button
        type="button"
        class="gauge-nav"
        :disabled="!gaugeSwitchable"
        :title="gaugeSwitchable ? '次のメーター' : 'メーターは1種類だけです'"
        aria-label="次のメーター"
        @click="cycleGauge(1)"
      >
        ▶
      </button>
    </div>
  </div>
  <div v-if="settings.showStats" class="stats">
    <div>{{ hud.fps }} fps（{{ hud.frameMs.toFixed(1) }}ms）/ 1% Low {{ hud.fpsLow1 > 0 ? `${Math.round(hud.fpsLow1)} fps` : '計測中' }}</div>
    <div>CPU {{ hud.cpuMs.toFixed(1) }}ms / 描画 {{ hud.renderMs.toFixed(1) }}ms<template v-if="hud.gpuMs > 0"> / GPU {{ hud.gpuMs.toFixed(1) }}ms</template> / 解像度 ×{{ hud.pixelRatio.toFixed(2) }}</div>
    <div>描画命令 {{ hud.drawCalls }} / 三角形 {{ (hud.triangles / 1000).toFixed(0) }}k</div>
    <div>MOB 表示 {{ hud.mobVisible }} 台 / 建物 {{ hud.buildings.toLocaleString() }} 棟（LOD2 {{ hud.lod2.toLocaleString() }}）</div>
    <div>
      メモリ JS {{ hud.heapMb >= 0 ? `${Math.round(hud.heapMb)}MB` : '不明' }}<template v-if="hud.heapLimitMb >= 0"> / 上限 {{ Math.round(hud.heapLimitMb) }}MB</template><template v-if="hud.deviceMemoryGb >= 0"> / 端末 {{ hud.deviceMemoryGb }}GB</template><template v-if="hud.memoryStage > 0"> / 劣化段階{{ hud.memoryStage }}</template>
    </div>
    <div>ジオメトリ {{ hud.geometries.toLocaleString() }} / テクスチャ {{ hud.textures.toLocaleString() }} / 配列チャンク {{ hud.textureArrayChunks }} / 名前アトラス {{ hud.nameAtlases }}</div>
    <div v-if="hud.perfDetail" class="retained">{{ hud.perfDetail }}</div>
    <div v-if="hud.memoryDetail" class="retained">{{ hud.memoryDetail }}</div>
    <div v-if="hud.retainedTiles" class="retained">保持タイル {{ hud.retainedTiles }}</div>
    <div v-if="hud.streamStats" class="retained">{{ hud.streamStats }}</div>
    <div v-if="hud.problem" class="problem">⚠ {{ hud.problem }}</div>
    <div v-if="hud.mode === 'offline'">通信（WS） オフライン</div>
    <div v-else>通信（WS） ↑ {{ formatBytesPerSec(hud.netUpBytesPerSec) }} / ↓ {{ formatBytesPerSec(hud.netDownBytesPerSec) }}</div>
    <div>{{ modeLabel[hud.mode] }}<template v-if="hud.mode === 'online'"> / {{ hud.players }} 人</template></div>
    <div>視点: {{ camLabel[hud.camera] }}（C で切替）</div>
  </div>
</template>

<style scoped>
.connection-banner {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  width: min(560px, calc(100vw - 24px));
  box-sizing: border-box;
  background: rgba(14, 16, 15, 0.94);
  border: 1px solid var(--line);
  border-top: 3px solid var(--danger);
  border-radius: var(--radius);
  color: var(--text);
  padding: 10px 14px;
  text-align: center;
  pointer-events: none;
  z-index: 30;
}
.connection-banner.update {
  border-top-color: var(--sign);
}
.connection-title {
  font-size: 16px;
  font-weight: 800;
  line-height: 1.35;
}
.connection-detail {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.connection-reload {
  margin-top: 8px;
  pointer-events: auto;
}
.left-stack {
  position: absolute;
  left: max(16px, env(safe-area-inset-left));
  bottom: max(16px, env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  max-width: min(520px, calc(100vw - 32px));
  pointer-events: none;
}
.violation-feed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.violation-line {
  background: rgba(14, 16, 15, 0.78);
  border-left: 3px solid var(--accent);
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
  line-height: 1.35;
  padding: 5px 10px;
  border-radius: 2px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  animation: violation-line-life 30s linear forwards;
}
.violation-line.accident {
  border-left-color: var(--danger);
  color: #ffd7d4;
}
.violation-line.chat {
  border-left-color: var(--line);
  color: var(--text);
  font-weight: 600;
  max-width: min(520px, calc(100vw - 32px));
  overflow-wrap: anywhere;
  /* チャットは60秒保持（削除タイマーも violations.ts で60秒） */
  animation: chat-line-life 60s linear forwards;
}
.chat-name {
  color: var(--accent);
  font-weight: 800;
  margin-right: 6px;
}
/* 管理者（admin）発言は金色のバッジと枠で見分ける */
.violation-line.chat.admin {
  color: var(--text);
  border: 1px solid var(--accent);
  border-left: 3px solid var(--accent);
  background: rgba(14, 16, 15, 0.9);
}
.violation-line.chat.admin .chat-name {
  color: var(--accent);
}
.admin-tag {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 2px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 12px;
  font-weight: 800;
}
.chat-box {
  pointer-events: auto;
  width: min(460px, calc(100vw - 32px));
  background: rgba(14, 16, 15, 0.94);
  border: 1px solid var(--line);
  border-top: 3px solid var(--sign);
  border-radius: var(--radius);
  padding: 8px;
}
.chat-box input {
  width: 100%;
  box-sizing: border-box;
  background: var(--bg2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text);
  /* 16px未満だとiOSが入力時に画面を拡大する */
  font-size: 16px;
  min-height: var(--tap);
  padding: 8px 10px;
  outline: none;
}
.chat-box input:focus {
  border-color: var(--accent);
}
.chat-note {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
  color: var(--sub);
  font-size: 12px;
  line-height: 1.4;
}
.chat-error {
  color: #ff8a7e;
  font-weight: 700;
}
.chat-count {
  flex: none;
  opacity: 0.75;
}
.chat-cooldown {
  background: rgba(14, 16, 15, 0.66);
  color: var(--sub);
  font-size: 11.5px;
  padding: 3px 8px;
  border-radius: 2px;
}
.violation-tag {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 2px;
  background: var(--danger);
  color: #fff;
  font-size: 11px;
  font-weight: 800;
  vertical-align: 1px;
}
/* チャットは60秒の直前まで不透明のまま保持し、最後だけフェードアウトする */
@keyframes chat-line-life {
  0% {
    opacity: 0;
    transform: translateY(4px);
  }
  1% {
    opacity: 1;
    transform: none;
  }
  98% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
/* 30秒保持して、最後にフェードアウトする（削除は violations.ts のタイマー） */
@keyframes violation-line-life {
  0% {
    opacity: 0;
    transform: translateY(4px);
  }
  2% {
    opacity: 1;
    transform: none;
  }
  92% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
.hud-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 100%;
}
/* 履歴ボタンは副操作: 見た目は控えめに、タップ面は44px確保する */
.hud-button {
  pointer-events: auto;
  white-space: nowrap;
  font-size: 12px;
  color: var(--sub);
  background: rgba(14, 16, 15, 0.66);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 4px 12px;
  cursor: pointer;
}
.hud-button:hover {
  color: var(--text);
  background: rgba(27, 30, 26, 0.9);
}
/* 計器盤: 黒地に白い数字。速度が最優先、道路名はその上、違反件数は最下段に小さく */
.speed {
  background: rgba(10, 11, 10, 0.78);
  border: 1px solid var(--line);
  border-top: 3px solid var(--sign);
  border-radius: var(--radius);
  padding: 8px 14px 9px;
  min-width: 204px;
  box-sizing: border-box;
  pointer-events: none;
}
.speed.over {
  border-top-color: var(--danger);
}
.road {
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wind {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--sub);
  margin-left: 10px;
}
.kmh {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.num {
  font-size: 52px;
  line-height: 1.05;
  font-weight: 800;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}
.unit {
  font-size: 13px;
  font-weight: 700;
  color: var(--sub);
}
.rpm {
  margin-left: 8px;
  font-size: 11.5px;
  color: var(--sub);
  font-variant-numeric: tabular-nums;
}
.gear {
  margin-left: auto;
  font-size: 20px;
  font-weight: 800;
  color: var(--accent);
}
.over .num {
  color: #ff6a5f;
}
.limit-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}
.limit {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 4px solid var(--danger);
  background: #fff;
  color: #1b3f9a;
  font-weight: 800;
  font-size: 14px;
}
.warn {
  color: #ff6a5f;
  font-weight: 800;
}
/* 違反・事故の累計は運転の判断に要らない副情報として小さく落とす */
.viol {
  color: var(--sub);
  font-size: 11.5px;
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.problem {
  color: var(--accent);
}
.autopilot {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  background: rgba(14, 16, 15, 0.82);
  border: 1px solid var(--sign);
  border-left: 4px solid var(--sign);
  color: var(--text);
  font-size: 13px;
  font-weight: 700;
  padding: 6px 12px;
  border-radius: var(--radius);
  pointer-events: none;
  white-space: nowrap;
  /* 左の現在地標識と右の上部ボタンに被らない幅まで */
  max-width: min(560px, max(240px, calc(100vw - 640px)));
  overflow: hidden;
  text-overflow: ellipsis;
}
.nav-guide {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: baseline;
  gap: 10px;
  /* 次の行動は案内標識そのもの: 緑地・白文字・白い縁取りで最優先に置く */
  background: var(--sign);
  border: 2px solid rgba(255, 255, 255, 0.85);
  color: #fff;
  padding: 6px 14px;
  border-radius: var(--radius);
  pointer-events: none;
  white-space: nowrap;
  max-width: min(600px, max(260px, calc(100vw - 640px)));
  overflow: hidden;
}
.nav-guide.below {
  top: calc(max(12px, env(safe-area-inset-top)) + 48px);
}
.nav-arrow {
  font-size: 28px;
  font-weight: 900;
  line-height: 1;
  color: #fff;
}
.nav-main {
  font-size: 19px;
  font-weight: 800;
  letter-spacing: 0.02em;
  overflow: hidden;
  text-overflow: ellipsis;
}
.nav-sub {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.82);
  overflow: hidden;
  text-overflow: ellipsis;
}
.spectate {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 48px);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  background: rgba(14, 16, 15, 0.9);
  border: 1px solid var(--line);
  border-left: 4px solid var(--accent);
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
  padding: 4px 4px 4px 14px;
  border-radius: var(--radius);
  white-space: nowrap;
  max-width: calc(100vw - 32px);
}
.spectate button {
  border: 1px solid var(--accent);
  background: transparent;
  color: var(--text);
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 4px 14px;
  font-size: 13px;
  cursor: pointer;
}
.center-notice {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: rgba(10, 11, 10, 0.86);
  border: 1px solid var(--line);
  border-top: 4px solid var(--accent);
  color: var(--text);
  padding: 14px 26px;
  border-radius: var(--radius);
  pointer-events: none;
  text-align: center;
  max-width: calc(100vw - 32px);
}
.center-notice-main {
  font-size: clamp(22px, 4vw, 34px);
  font-weight: 900;
  letter-spacing: 0.04em;
}
.center-notice-sub {
  margin-top: 6px;
  font-size: 14px;
  font-weight: 700;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.center-notice-sub2 {
  margin-top: 3px;
  font-size: 12px;
  font-weight: 600;
  color: var(--sub);
  font-variant-numeric: tabular-nums;
}
.stream-notice {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 92px);
  left: 50%;
  transform: translateX(-50%);
  max-width: min(520px, calc(100vw - 24px));
  box-sizing: border-box;
  padding: 4px 10px;
  border-radius: 2px;
  background: rgba(14, 16, 15, 0.78);
  border: 1px solid var(--line);
  color: var(--sub);
  font-size: 12px;
  text-align: center;
  pointer-events: none;
  z-index: 24;
}
.notice {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 48px);
  left: 50%;
  transform: translateX(-50%);
  background: rgba(14, 16, 15, 0.9);
  border: 1px solid var(--line);
  border-left: 4px solid var(--accent);
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
  padding: 8px 14px;
  border-radius: var(--radius);
  pointer-events: none;
  text-align: center;
  max-width: calc(100vw - 32px);
}
/* 自動運転の解除・終了（自動運転中・ナビ案内とお知らせの下、画面中央のお知らせより上） */
.autopilot-end {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 104px);
  left: 50%;
  transform: translateX(-50%);
  background: rgba(14, 16, 15, 0.94);
  border: 1px solid var(--line);
  border-top: 4px solid var(--danger);
  color: var(--text);
  padding: 12px 26px;
  border-radius: var(--radius);
  pointer-events: none;
  text-align: center;
  max-width: min(560px, calc(100vw - 32px));
  animation: autopilot-end-in 0.25s ease-out;
}
@keyframes autopilot-end-in {
  from { opacity: 0; transform: translate(-50%, -8px); }
  to { opacity: 1; transform: translate(-50%, 0); }
}
.autopilot-end-main {
  font-size: clamp(20px, 3.6vw, 30px);
  font-weight: 900;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.autopilot-end-sub {
  margin-top: 4px;
  font-size: 14px;
  font-weight: 700;
  color: var(--sub);
}
/*
 * 表示領域に余裕があるとき（パソコン等）は二眼メーターを画面中央下に出す。
 * 左下の従来表示（数値速度・ギア・rpm 等）はそのまま残す。
 * 大きさは画面幅に比例させる（WQHD 2560px で約1000px、FHD で約750px、
 * HD で約500px と、画面に占める割合が同じくらいになる）。
 * 縦に余裕がない画面では高さ側でも頭打ちにしてはみ出させない。
 * タッチボタンは左右下隅にあり、中央のメーターとは重ならない。
 */
.gauge-area {
  display: none;
}
@media (min-width: 900px) and (min-height: 600px) {
  .gauge-area {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    position: absolute;
    left: 50%;
    bottom: max(16px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    pointer-events: none;
  }
  .gauge-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    align-self: flex-end;
  }
  .gauge-name {
    font-size: 12px;
    color: var(--sub);
    background: rgba(14, 16, 15, 0.66);
    border-radius: 2px;
    padding: 4px 8px;
  }
  .gauge-toggle {
    pointer-events: auto;
    font-size: 12px;
    color: var(--sub);
    background: rgba(14, 16, 15, 0.66);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    min-height: var(--tap);
    padding: 4px 12px;
    cursor: pointer;
  }
  .gauge-toggle:hover {
    color: var(--text);
    background: rgba(27, 30, 26, 0.9);
  }
  .gauge-opacity {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--sub);
    background: rgba(14, 16, 15, 0.66);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    min-height: var(--tap);
    box-sizing: border-box;
    padding: 4px 12px;
    font-variant-numeric: tabular-nums;
  }
  .gauge-opacity input {
    width: 110px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .gauge-size {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--sub);
    background: rgba(14, 16, 15, 0.66);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    min-height: var(--tap);
    box-sizing: border-box;
    padding: 2px 4px 2px 12px;
    font-variant-numeric: tabular-nums;
  }
  .gauge-size button {
    font-size: 12px;
    color: var(--sub);
    background: transparent;
    border: 1px solid transparent;
    border-radius: 2px;
    min-height: var(--tap);
    min-width: var(--tap);
    padding: 2px 8px;
    cursor: pointer;
  }
  .gauge-size button:hover {
    color: var(--text);
    background: rgba(27, 30, 26, 0.9);
  }
  .gauge-size button.active {
    color: var(--accent-ink);
    font-weight: 800;
    background: var(--accent);
    border-color: var(--accent);
  }
  .gauge-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .gauge-wrap {
    width: min(39.0625vw, 77vh, calc(100vw - 160px));
    pointer-events: none;
  }
  .gauge-nav {
    pointer-events: auto;
    flex: none;
    width: 44px;
    height: 64px;
    font-size: 18px;
    color: var(--sub);
    background: rgba(14, 16, 15, 0.66);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    cursor: pointer;
  }
  .gauge-nav:hover:not(:disabled) {
    color: var(--text);
    background: rgba(27, 30, 26, 0.9);
  }
  .gauge-nav:disabled {
    opacity: 0.35;
    cursor: default;
  }
}
.memory-warning {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  width: min(520px, calc(100vw - 24px));
  box-sizing: border-box;
  background: rgba(14, 16, 15, 0.94);
  border: 1px solid var(--line);
  border-top: 3px solid var(--danger);
  border-radius: var(--radius);
  color: var(--text);
  padding: 10px 14px;
  text-align: center;
  font-size: 13px;
  line-height: 1.5;
  z-index: 31;
}
.memory-warning-actions {
  display: flex;
  gap: 8px;
  justify-content: center;
  margin-top: 8px;
}
.memory-warning-actions button {
  pointer-events: auto;
  cursor: pointer;
  min-height: var(--tap);
  padding: 6px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-weight: 700;
}
.memory-warning-actions button:first-child {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}
.stats .retained {
  max-width: 420px;
  overflow-wrap: anywhere;
}
/* 左上の現在地標識（PlaceHud、高さ約30px）の下に出す。性能表示は副情報 */
.stats {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 38px);
  left: max(12px, env(safe-area-inset-left));
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--sub);
  background: rgba(14, 16, 15, 0.72);
  border-left: 2px solid var(--line);
  border-radius: 2px;
  padding: 6px 10px;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}

/*
 * スマホ横画面（幅が700pxを超えても高さが小さいタッチ端末）:
 * 左下の速度表示を詰めてハンドルボタンと重ねず、性能表示も小さくする。
 * 中央下は配達/チュートリアルカード、右側はミニマップ・コイン・
 * アクセル/ブレーキに割り当て済み（DeliveryPanel.vue / TouchControls.vue）。
 */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .left-stack {
    left: max(8px, env(safe-area-inset-left));
    bottom: max(8px, env(safe-area-inset-bottom));
    gap: 5px;
    max-width: min(320px, calc(100vw - 16px));
  }
  .speed { min-width: 0; width: 184px; padding: 5px 10px 6px; }
  .road { font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wind { font-size: 11px; margin-left: 6px; }
  .num { font-size: 34px; }
  .unit { font-size: 12px; }
  .gear { font-size: 15px; }
  .rpm { font-size: 11px; margin-left: 5px; }
  .limit { width: 27px; height: 27px; border-width: 3px; font-size: 12px; }
  .limit-row { font-size: 11.5px; gap: 7px; }
  .hud-buttons { gap: 6px; }
  .hud-button { font-size: 11.5px; min-height: var(--tap); padding: 4px 10px; }
  .violation-feed { max-width: min(300px, 44vw); }
  .violation-line { font-size: 12px; padding: 4px 8px; overflow-wrap: anywhere; }
  .chat-box { width: clamp(260px, calc(100vw - 380px), 420px); }
  .chat-box input { font-size: 16px; padding: 7px 9px; }
  .chat-note { font-size: 11px; }
  .stats {
    /* 現在地標識（高さ約26px）の下 */
    top: calc(max(8px, env(safe-area-inset-top)) + 34px);
    left: max(8px, env(safe-area-inset-left));
    font-size: 10.5px;
    line-height: 1.45;
    padding: 5px 8px;
    max-width: 44vw;
  }
  .autopilot {
    top: max(8px, env(safe-area-inset-top));
    font-size: 12px;
    padding: 5px 11px;
    max-width: calc(100vw - 400px);
  }
  .nav-guide {
    top: max(8px, env(safe-area-inset-top));
    padding: 5px 11px;
    gap: 7px;
    max-width: calc(100vw - 400px);
  }
  .nav-guide.below { top: calc(max(8px, env(safe-area-inset-top)) + 42px); }
  .nav-arrow { font-size: 22px; }
  .nav-main { font-size: 15px; }
  .nav-sub { font-size: 11.5px; }
  .notice {
    top: calc(max(8px, env(safe-area-inset-top)) + 42px);
    font-size: 13px;
    padding: 7px 12px;
    max-width: min(440px, calc(100vw - 380px));
  }
  .autopilot-end {
    top: calc(max(8px, env(safe-area-inset-top)) + 92px);
    padding: 8px 16px;
    max-width: min(440px, calc(100vw - 32px));
  }
  .autopilot-end-main { font-size: clamp(17px, 4vw, 22px); }
  .autopilot-end-sub { font-size: 12px; }
  .spectate {
    top: calc(max(8px, env(safe-area-inset-top)) + 42px);
    font-size: 12.5px;
    max-width: calc(100vw - 380px);
  }
  .center-notice { padding: 11px 18px; max-width: min(460px, calc(100vw - 32px)); }
  .center-notice-main { font-size: clamp(18px, 4vw, 26px); }
  .center-notice-sub { font-size: 12.5px; }
}
</style>
