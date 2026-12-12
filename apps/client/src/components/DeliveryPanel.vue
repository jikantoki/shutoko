<script setup lang="ts">
/**
 * 配達・タクシー・コイン・クエスト・抜き打ちイベントの表示（ミニマップの下）。
 * 初見でも詰め込みすぎないよう、常時表示は「コイン残高＋クエスト進捗」だけに絞り、
 * 詳しい説明は必要なタイミングで出す:
 * - 初回チュートリアルは3段階（稼ぐ／使う・減る／イベント）に分けて少しずつ案内する。
 *   依頼・受注中・イベントのカードが出ている間はチュートリアルを隠して重ねない
 * - 依頼カードは受注判断に必要な情報だけ（報酬・モード・自動運転70%・クエスト進捗）
 * - イベントカードは開催中だけ、高速料金の概算は高速乗車中だけ出す
 * - コイン残高は常時表示する。マイナスのときは赤字・点滅＋アラート
 * - 配送の受注がオフのときは、その旨の案内を半透明で出す（コイン表示とは重ねない）
 */
import { ref } from 'vue'
import { settings, ui } from '../game/state.ts'
import { delivery, legalBonusRate, QUEST_BONUS, QUEST_GOAL } from '../game/delivery.ts'
import { serverEvent } from '../game/event.ts'

/** コインのチュートリアル（初回だけ出す。閉じたら二度と出さない） */
const TUTORIAL_KEY = 'shutoko.coinTutorial.v1'
const showTutorial = ref(localStorage.getItem(TUTORIAL_KEY) !== 'done')
/** チュートリアルの段階（0: 稼ぐ / 1: 使う・減る / 2: イベント） */
const tutorialStep = ref(0)
function closeTutorial(): void {
  showTutorial.value = false
  try {
    localStorage.setItem(TUTORIAL_KEY, 'done')
  } catch {
    // 保存できなくても閉じられるようにする
  }
}

const km = (m: number) => (m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(1)}km`)
const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
</script>

<template>
  <div class="delivery-stack">
   <div class="coin-stack">
    <!-- コイン残高（常時表示。マイナスのときは赤字・点滅・太字＋アラート） -->
    <div class="coin" :class="{ negative: delivery.coins < 0 }" title="所持コイン">
      <span class="coin-icon" aria-hidden="true">●</span>
      {{ delivery.coins.toLocaleString() }} コイン
    </div>
    <!-- 高速乗車中の料金の概算（入場地点から現在地までの直線距離。降りたら消える） -->
    <div v-if="delivery.highwayTollCoins !== null" class="toll-estimate" title="高速道路を降りたときに引かれる料金の概算">
      高速料金の概算 -{{ delivery.highwayTollCoins.toLocaleString() }} コイン
      <span class="toll-dist">（入場から直線 {{ delivery.highwayTollKm.toFixed(1) }}km）</span>
    </div>
    <div v-if="delivery.coins < 0" class="coin-alert" role="alert">配達してコインを稼ごう</div>
    <div v-else class="coin-hint">運転1分で1コイン／配達・タクシーで稼ぐ／車は1000コインで購入</div>
    <!-- クエスト進捗（配達＋タクシー合算で5回成功ごとに5000コイン） -->
    <div class="quest-hint" title="クエスト: 配達とタクシーの成功を合算して5回成功するごとに5000コイン追加付与">
      🎯 クエスト {{ delivery.questProgress }}/{{ QUEST_GOAL }}<span class="quest-detail">（あと{{ QUEST_GOAL - delivery.questProgress }}回成功で +{{ QUEST_BONUS.toLocaleString() }} コイン）</span>
    </div>
   </div>
   <div class="card-stack">

    <!-- サーバー抜き打ちイベント（30分に1回・10分以内に半径100mへ入れば報酬） -->
    <div v-if="serverEvent.current" class="card event">
      <div class="title">★ 抜き打ちイベント <span class="remain">残り{{ mmss(serverEvent.remainSec) }}</span></div>
      <div class="sub">
        <strong>{{ serverEvent.current.name }}</strong> 付近（半径{{ serverEvent.current.radius }}m）で
        <strong>{{ serverEvent.current.reward.toLocaleString() }} コイン</strong>・
        <template v-if="serverEvent.achieved">達成済み🎉</template>
        <template v-else-if="serverEvent.jumped">ジャンプのため対象外</template>
        <template v-else>あと {{ km(serverEvent.distM) }}（地図の★とピンクのビーコン。ジャンプは対象外）</template>
      </div>
    </div>

    <!-- コインのチュートリアル（初回のみ・3段階。依頼やイベントが出ている間は隠す） -->
    <div v-if="showTutorial && !delivery.offer && !delivery.active && !serverEvent.current" class="card tutorial">
      <div class="title">🪙 {{ ['コインの稼ぎ方', 'コインの使い道と減り方', '抜き打ちイベント'][tutorialStep] }}
        <span class="remain">{{ tutorialStep + 1 }} / 3</span>
      </div>
      <div v-if="tutorialStep === 0" class="sub">
        約1分ごとに届く<strong>配達</strong>の依頼を受注して完了すると、経路1kmあたり1000コインもらえます。
        法定遵守はボーナス+200%から違反1回ごとに-5%（速度違反は一般道で制限+30km/h以上、高速で+40km/h以上のときだけ）、
        タイムアタックは速いほど最大+200%。自動運転を使うと合計70%です。
        タクシー車種では<strong>タクシー仕事</strong>も届き、安全運転モードのみ受注可で報酬は配達の3倍。
        配達とタクシーを合算して<strong>5回成功ごとにクエスト達成で+5000コイン</strong>（進捗は残高の下に表示）。
        また、<strong>運転中は1分で1コイン</strong>溜まります（時速20kmを超えて走っている間だけ。停車中・時速20km以下は数えず、自動運転中は付与されません）。
      </div>
      <div v-else-if="tutorialStep === 1" class="sub">
        使い道は<strong>車両購入</strong>です。軽自動車は最初から解放されていて、それ以外の車種は「車・ナンバー」画面で
        1000コインで購入できます（未購入でも3Dプレビューで見られます）。
        減るのは、高速料金（降りたときに直線1kmあたり100コイン）、地図ジャンプ1回200コイン、
        ホーン1回1コイン、チャット（「/」キー）1回5コインです。
      </div>
      <div v-else class="sub">
        サーバーでは<strong>30分に1回、抜き打ちイベント</strong>が開催されます。
        「今から10分でこの場所に来たら○○コイン付与！」と通知され、指定地点の半径100mに
        制限時間内に一瞬でも入れば1000〜5000コインがもらえます。
        場所は地図と、道路上のピンクの光るビーコンで分かります。期間中にジャンプすると対象外です。
      </div>
      <div class="row">
        <button v-if="tutorialStep < 2" type="button" class="btn primary" @click="tutorialStep++">次へ</button>
        <button v-else type="button" class="btn primary" @click="closeTutorial">わかった</button>
        <button v-if="tutorialStep < 2" type="button" class="btn" @click="closeTutorial">スキップ</button>
      </div>
    </div>

    <!-- 配送の受注がオフのときの案内 -->
    <div v-if="!settings.deliveryEnabled && !delivery.active" class="off-hint">
      配送の受注をオンにすることで、ゲーム内通貨を稼ぐことができます
    </div>

    <!-- 依頼の提示 -->
    <div v-else-if="delivery.offer && !delivery.active" class="card offer">
      <div class="title">{{ delivery.offer.kind === 'taxi' ? '🚕 タクシー仕事の依頼（報酬3倍）' : '📦 配達の依頼' }} <span class="remain">残り{{ Math.ceil(delivery.offerRemainSec) }}秒</span></div>
      <div class="countdown"><div class="countdown-bar" :style="{ width: `${Math.max(0, Math.min(100, (delivery.offerRemainSec / 60) * 100))}%` }" /></div>
      <div class="route">
        <span class="tag pickup">{{ delivery.offer.kind === 'taxi' ? '客' : '集' }}</span>{{ delivery.offer.pickup.name }}
        <span class="arrow">→</span>
        <span class="tag dropoff">{{ delivery.offer.kind === 'taxi' ? '目' : '配' }}</span>{{ delivery.offer.dropoff.name }}
      </div>
      <div class="sub">
        経路 {{ (delivery.offer.routeM / 1000).toFixed(1) }}km・基本報酬
        <strong>{{ delivery.offer.baseCoins.toLocaleString() }} コイン</strong>
        （基準クリアで最大+200%＝最大{{ (delivery.offer.baseCoins * 3).toLocaleString() }}コイン）
      </div>
      <div class="row">
        <button type="button" class="btn primary" @click="ui.acceptDelivery?.('legal')">{{ delivery.offer.kind === 'taxi' ? '安全運転で受注' : '法定遵守で受注' }} <kbd>Y</kbd></button>
        <button v-if="delivery.offer.kind !== 'taxi'" type="button" class="btn primary time" @click="ui.acceptDelivery?.('time')">タイムアタックで受注 <kbd>U</kbd></button>
        <button type="button" class="btn decline" @click="ui.declineDelivery?.()">拒否 <kbd>N</kbd></button>
      </div>
      <div class="note">
        <template v-if="delivery.offer.kind === 'taxi'">タクシー仕事は安全運転（法定遵守）モードでしか受注できず、基本報酬は配達の3倍です。ボーナス+200%から違反1回ごとに-5%（基本報酬は必ずもらえます）。</template>
        <template v-else>法定遵守: ボーナス+200%から違反1回ごとに-5%（基本報酬は必ずもらえます）。タイムアタック: 見込み時間より速いほどボーナス。</template>
        高速道路の使用可（降りると入った地点からの直線距離1kmあたり100コインの高速料金）。自動運転を使うと合計70%。受注中はジャンプできません。成功するとクエスト進捗（{{ delivery.questProgress }}/{{ QUEST_GOAL }}）が1つ進みます。
      </div>
    </div>

    <!-- 受注中 -->
    <div v-else-if="delivery.active" class="card active">
      <div class="title">
        {{ delivery.active.kind === 'taxi' ? (delivery.active.phase === 'pickup' ? '🚕 乗客の所へ' : '🚕 目的地へ') : delivery.active.phase === 'pickup' ? '📦 集荷地点へ' : '📦 配達地点へ' }}
        <span class="mode">{{ delivery.active.mode === 'legal' ? '法定遵守' : 'タイムアタック' }}</span>
      </div>
      <div class="route">
        <span class="tag" :class="delivery.active.phase">
          {{ delivery.active.kind === 'taxi' ? (delivery.active.phase === 'pickup' ? '客' : '目') : delivery.active.phase === 'pickup' ? '集' : '配' }}
        </span>
        {{ delivery.active.phase === 'pickup' ? delivery.active.pickup.name : delivery.active.dropoff.name }}
        <span class="dist">{{ km(delivery.active.distM) }}</span>
      </div>
      <div class="sub">
        経過 {{ mmss(delivery.active.elapsedSec) }}
        <template v-if="delivery.active.mode === 'time'">／ 見込み {{ mmss(delivery.active.targetSec) }}</template>
        ・違反 {{ delivery.active.violations }} 件<template v-if="delivery.active.accidents">・事故 {{ delivery.active.accidents }} 件</template><template v-if="delivery.active.mode === 'legal'">・ボーナス +{{ Math.round(legalBonusRate(delivery.active.violations, delivery.active.accidents) * 100) }}%</template>
        <template v-if="delivery.active.autoUsed">・<span class="warn">自動運転使用（報酬70%）</span></template>
      </div>
      <div v-if="delivery.active.stopSec > 0" class="sub stop">
        {{ delivery.active.kind === 'taxi' ? (delivery.active.phase === 'pickup' ? '乗車中' : '降車中') : delivery.active.phase === 'pickup' ? '集荷中' : '配達中' }}… {{ delivery.active.stopSec.toFixed(1) }} / 2.0秒
      </div>
      <div v-else class="note">目的地の近く（25m以内）で2秒止まると{{ delivery.active.kind === 'taxi' ? (delivery.active.phase === 'pickup' ? '乗車' : '到着') : delivery.active.phase === 'pickup' ? '集荷' : '配達' }}完了です。地図（M）で場所を確認できます。</div>
      <div class="row">
        <button type="button" class="btn" @click="ui.cancelDelivery?.()">{{ delivery.active.kind === 'taxi' ? 'タクシー仕事' : '配達' }}をキャンセル</button>
      </div>
    </div>

    <!-- 完了結果 -->
    <div v-if="delivery.result && !delivery.active && !delivery.offer" class="card result">
      <div class="title">{{ delivery.result.kind === 'taxi' ? 'タクシー仕事完了！' : '配達完了！' }}</div>
      <div class="sub">
        経路 {{ delivery.result.routeKm.toFixed(1) }}km・基本 {{ delivery.result.baseCoins.toLocaleString() }} コイン
        <template v-if="delivery.result.bonusRate > 0">
          ＋ボーナス{{ Math.round(delivery.result.bonusRate * 100) }}%（{{ delivery.result.bonusCoins.toLocaleString() }}）
        </template>
        <template v-if="delivery.result.autoUsed">・自動運転で70%</template>
      </div>
      <div v-if="delivery.result.questBonusCoins > 0" class="sub quest-done">🎯 クエスト達成！ 5回成功で +{{ delivery.result.questBonusCoins.toLocaleString() }} コイン追加</div>
      <div class="total">+{{ (delivery.result.totalCoins + delivery.result.questBonusCoins).toLocaleString() }} コイン</div>
      <div class="row">
        <button type="button" class="btn" @click="delivery.result = null">閉じる</button>
      </div>
    </div>
   </div>
  </div>
</template>

<style scoped>
/*
 * PC: ミニマップの下にコイン残高・クエスト・カードを縦に積む。
 * スマホ横画面は幅が700pxを超えることが多いため、幅だけでなく
 * 「タッチ端末かつ高さが小さい」ことでもスマホ用配置に切り替える。
 * スマホでは右側をミニマップ・コイン・アクセル/ブレーキ専用にし、
 * 依頼/チュートリアル等のカードは左右のタッチボタンの間の中央下へ出す。
 * カード幅はタッチボタン帯（左右各172px想定）を避ける幅に制限するので、
 * ボタンに被らず、ボタンも押せる。常時の案内文は隠し、クエストは短縮表示。
 */
.delivery-stack {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 250px);
  right: 12px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  width: min(320px, calc(100vw - 24px));
  pointer-events: none;
}
.coin-stack,
.card-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  width: 100%;
  min-width: 0;
}
.coin-stack > *,
.card-stack > * {
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  overflow-wrap: anywhere;
}
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .delivery-stack {
    display: contents;
  }
  .coin-stack {
    position: absolute;
    /* 上部ボタン(約38px) + ミニマップ112px の下 */
    top: calc(max(8px, env(safe-area-inset-top)) + 158px);
    right: max(8px, env(safe-area-inset-right));
    width: 188px;
    gap: 4px;
    pointer-events: none;
    z-index: 5;
  }
  .card-stack {
    position: absolute;
    left: 50%;
    bottom: max(8px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    width: clamp(260px, calc(100vw - 360px), 440px);
    max-height: calc(100dvh - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    align-items: stretch;
    gap: 6px;
    pointer-events: none;
    z-index: 6;
    scrollbar-width: none;
  }
  .card-stack::-webkit-scrollbar { display: none; }
  /* 依頼・受注中・結果を先に、イベントは後ろに回してボタンが埋もれないようにする */
  .card-stack > .card { flex: none; order: 1; }
  .card-stack > .card.event { order: 2; }
  .card-stack > .off-hint { order: 1; text-align: center; }
  /* 常時の小さな案内は隠す（詳しい説明はチュートリアル・依頼カード・設定画面にある） */
  .coin-hint { display: none; }
  .quest-detail { display: none; }
  .toll-dist { display: none; }
  .coin { font-size: 13px; padding: 4px 10px; }
  .toll-estimate {
    font-size: 11px;
    padding: 4px 9px;
    white-space: normal;
    text-align: right;
  }
  .coin-alert { font-size: 12px; padding: 4px 9px; }
  .quest-hint { font-size: 11px; white-space: nowrap; }
  .card { padding: 9px 11px; border-radius: 10px; }
  .title { font-size: 14px; margin-bottom: 4px; }
  .route { font-size: 13px; line-height: 1.45; }
  .sub { font-size: 12px; line-height: 1.45; }
  /* 依頼カードの長い注記はスマホでは出さない（報酬・ボーナスの要点は本文と
     チュートリアル/設定/説明ページにある）。受注判断のボタンを見える位置に残す */
  .card.offer .note,
  .card.active .note { display: none; }
  .note { font-size: 10.5px; margin-top: 5px; }
  .row { gap: 6px; margin-top: 7px; }
  .row .btn { font-size: 12.5px; padding: 7px 10px; }
  /* キーボードのないスマホではショートカット表記を出さない */
  .row .btn kbd { display: none; }
  .total { font-size: 19px; }
  .off-hint { font-size: 11.5px; padding: 6px 10px; }
}
.coin {
  background: rgba(8, 10, 18, 0.55);
  border: 1px solid rgba(255, 200, 80, 0.45);
  color: #ffd88a;
  font-size: 14px;
  font-weight: 800;
  padding: 5px 12px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.coin-icon {
  color: #ffc832;
  margin-right: 4px;
}
.coin.negative {
  color: #ff3b30;
  font-weight: 900;
  border-color: rgba(255, 59, 48, 0.8);
  animation: coin-blink 0.8s steps(2, start) infinite;
}
.coin.negative .coin-icon {
  color: #ff3b30;
}
@keyframes coin-blink {
  50% { opacity: 0.25; }
}
.toll-estimate {
  background: rgba(6, 42, 28, 0.72);
  border: 1px solid rgba(74, 222, 128, 0.5);
  color: #bbf7d0;
  font-size: 13px;
  font-weight: 800;
  padding: 5px 12px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.toll-dist {
  font-size: 11px;
  font-weight: 600;
  color: rgba(187, 247, 208, 0.75);
}
.coin-hint {
  font-size: 11px;
  color: rgba(232, 236, 245, 0.65);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  text-align: right;
}
.coin-alert {
  background: rgba(120, 10, 10, 0.85);
  border: 1px solid rgba(255, 80, 70, 0.8);
  color: #ffd7d4;
  font-size: 13px;
  font-weight: 800;
  padding: 6px 12px;
  border-radius: 10px;
  text-align: right;
}
.countdown {
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
  margin-bottom: 8px;
}
.countdown-bar {
  height: 100%;
  background: linear-gradient(90deg, #e07b1f, #ffc832);
  transition: width 0.25s linear;
}
.btn.decline {
  background: rgba(255, 255, 255, 0.08);
  color: #ffb3ad;
}
.row .btn kbd {
  background: rgba(0, 0, 0, 0.35);
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 5px;
  font-family: inherit;
  font-size: 11px;
  margin-left: 4px;
}
.off-hint {
  background: rgba(8, 10, 18, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: rgba(232, 236, 245, 0.75);
  font-size: 12px;
  line-height: 1.5;
  padding: 6px 10px;
  border-radius: 10px;
  text-align: right;
}
.card {
  pointer-events: auto;
  width: 100%;
  box-sizing: border-box;
  background: rgba(10, 14, 24, 0.88);
  border: 1px solid rgba(255, 180, 60, 0.5);
  border-radius: 12px;
  padding: 12px 14px;
  color: #e8ecf5;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.45);
}
.quest-hint {
  font-size: 11px;
  font-weight: 700;
  color: rgba(255, 216, 138, 0.85);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  text-align: right;
}
.card.event {
  border-color: rgba(255, 79, 184, 0.85);
  background: rgba(36, 28, 4, 0.9);
}
.quest-done {
  color: #ffd88a;
  font-weight: 800;
}
.card.active {
  border-color: rgba(110, 231, 168, 0.55);
}
.title {
  font-weight: 800;
  font-size: 15px;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.remain, .mode {
  margin-left: auto;
  font-size: 12px;
  font-weight: 700;
  color: #ffd88a;
  white-space: nowrap;
}
.route {
  font-size: 14px;
  line-height: 1.6;
  margin-bottom: 4px;
}
.tag {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #fff;
  font-size: 12px;
  font-weight: 800;
  margin-right: 5px;
  vertical-align: -4px;
}
.tag.pickup { background: #e07b1f; }
.tag.dropoff { background: #1f9d55; }
.arrow { margin: 0 4px; color: #aab3c8; }
.dist { margin-left: 8px; font-weight: 800; color: #ffd88a; }
.sub {
  font-size: 13px;
  color: #c6cede;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}
.sub.stop { color: #7ee2a8; font-weight: 700; }
.warn { color: #ffb35c; }
.note {
  font-size: 11px;
  color: #8b94ab;
  line-height: 1.55;
  margin-top: 8px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.row .btn {
  font-size: 13px;
  padding: 7px 12px;
}
.btn.primary.time {
  background: linear-gradient(180deg, #e04a3a, #b92e20);
}
.total {
  font-size: 22px;
  font-weight: 800;
  color: #ffd88a;
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}
</style>
