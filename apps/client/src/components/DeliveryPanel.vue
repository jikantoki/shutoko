<script setup lang="ts">
/**
 * 配達・タクシー・コイン・クエスト・抜き打ちイベントの表示（ミニマップの下）。
 * 初見でも詰め込みすぎないよう、常時表示は「コイン残高＋クエスト進捗」だけに絞り、
 * 詳しい説明は必要なタイミングで出す:
 * - 初回チュートリアルは3段階（稼ぐ／使う・減る／イベント）に分けて少しずつ案内する。
 *   依頼・受注中・イベントのカードが出ている間はチュートリアルを隠して重ねない
 * - 依頼カードは受注判断に必要な情報だけ（集荷・配達地点の道路名と住所・報酬・モード・自動運転70%・クエスト進捗）。
 *   受注中カードは今向かう地点の道路名と住所だけ出す（タクシーも同じ）
 * - イベントカードは開催中だけ、高速料金の概算は高速乗車中だけ出す
 * - コイン残高は常時表示する。マイナスのときは赤字・点滅＋アラート
 * - 配送の受注がオフのときは、その旨の案内を半透明で出す（コイン表示とは重ねない）
 */
import { computed, ref } from 'vue'
import { settings, ui } from '../game/state.ts'
import { delivery, legalBonusRate, QUEST_BONUS, QUEST_GOAL } from '../game/delivery.ts'
import { serverEvent } from '../game/event.ts'

/** コインのチュートリアル（初回だけ出す。閉じたら二度と出さない） */
const showTutorial = computed(() => !settings.tutorialDone)
/** チュートリアルの段階（0: 稼ぐ / 1: 使う・減る / 2: イベント） */
const tutorialStep = ref(0)
function closeTutorial(): void {
  // アカウントに保存され、別の端末でも再表示されない
  settings.tutorialDone = true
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
    <div v-else class="coin-hint">運転1分で1コイン／配達・タクシーで稼ぐ／車は30,000コインで購入</div>
    <!-- クエスト進捗（配達＋タクシー合算で5回成功ごとに5000コイン） -->
    <div class="quest-hint" title="クエスト: 配達とタクシーの成功を合算して5回成功するごとに5000コイン追加付与">
      クエスト {{ delivery.questProgress }}/{{ QUEST_GOAL }}<span class="quest-detail">（あと{{ QUEST_GOAL - delivery.questProgress }}回成功で +{{ QUEST_BONUS.toLocaleString() }} コイン）</span>
    </div>
   </div>
   <div class="card-stack">

    <!-- サーバー抜き打ちイベント（30分に1回・10分以内に半径100mへ入れば報酬） -->
    <div v-if="serverEvent.current" class="card event">
      <div class="title">抜き打ちイベント <span class="remain">残り{{ mmss(serverEvent.remainSec) }}</span></div>
      <div v-if="serverEvent.address" class="sub address">{{ serverEvent.address }} 付近</div>
      <div class="sub">
        <strong>{{ serverEvent.current.name }}</strong> 付近（半径{{ serverEvent.current.radius }}m）で
        <strong>{{ serverEvent.current.reward.toLocaleString() }} コイン</strong>・
        <template v-if="serverEvent.achieved">達成済み</template>
        <template v-else-if="serverEvent.jumped">ジャンプのため対象外</template>
        <template v-else>あと {{ km(serverEvent.distM) }}（地図の★とピンクのビーコン。ジャンプは対象外）</template>
      </div>
    </div>

    <!-- コインのチュートリアル（初回のみ・3段階。依頼やイベントが出ている間は隠す） -->
    <div v-if="showTutorial && !delivery.offer && !delivery.active && !serverEvent.current" class="card tutorial">
      <div class="title">{{ ['コインの稼ぎ方', 'コインの使い道と減り方', '抜き打ちイベント'][tutorialStep] }}
        <span class="remain">{{ tutorialStep + 1 }} / 3</span>
      </div>
      <!-- 長文だと読むのが疲れるため、短い箇条書きで1項目1行にする -->
      <ul v-if="tutorialStep === 0" class="sub points">
        <li><strong>配達</strong>: 約1分ごとに依頼。完了で経路1kmあたり<strong>1000コイン</strong></li>
        <li><strong>法定遵守</strong>: ボーナス<strong>最大+300%</strong>。違反1回ごとに-5%（基本報酬は必ずもらえる）</li>
        <li class="indent">速度違反は一般道で制限+30km/h以上、高速で+40km/h以上のときだけ</li>
        <li class="indent">一時停止は時速10km以下まで落とせば違反にならない</li>
        <li><strong>タイムアタック</strong>: 速いほどボーナス<strong>最大+200%</strong></li>
        <li><strong>自動運転</strong>を使うと報酬は合計70%</li>
        <li><strong>タクシー仕事</strong>: タクシー車種のみ／安全運転モードのみ／報酬は配達の<strong>3倍</strong></li>
        <li><strong>クエスト</strong>: 配達＋タクシー<strong>5回成功ごとに+5000コイン</strong></li>
        <li><strong>運転中</strong>: <strong>1分で1コイン</strong>（時速20km超の手動運転のみ）</li>
      </ul>
      <ul v-else-if="tutorialStep === 1" class="sub points">
        <li><strong>使い道</strong>: 車両購入</li>
        <li><strong>軽自動車・原付</strong>: 最初から解放</li>
        <li><strong>その他の車種</strong>: 「車・ナンバー」で<strong>30,000コイン</strong>（未購入でも3Dプレビュー可）</li>
        <li><strong>減るもの</strong>:</li>
        <li class="indent">高速料金: 降りたとき直線1kmあたり首都高100コイン・それ以外25コイン</li>
        <li class="indent">地図ジャンプ: 1回200コイン</li>
        <li class="indent">ホーン: 1回1コイン</li>
        <li class="indent">チャット（「/」キー）: 1回5コイン</li>
      </ul>
      <ul v-else class="sub points">
        <li><strong>30分に1回</strong>、抜き打ちイベント開催</li>
        <li>通知後<strong>10分以内</strong>に指定地点の<strong>半径100m</strong>へ入る（一瞬でもOK）</li>
        <li><strong>報酬</strong>: 1000〜5000コイン</li>
        <li><strong>場所</strong>: 地図＋道路上のピンクの光るビーコン</li>
        <li>期間中に<strong>ジャンプすると対象外</strong></li>
      </ul>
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
      <div class="title">{{ delivery.offer.kind === 'taxi' ? 'タクシー仕事の依頼（報酬3倍）' : '配達の依頼' }} <span class="remain">残り{{ Math.ceil(delivery.offerRemainSec) }}秒</span></div>
      <div class="countdown"><div class="countdown-bar" :style="{ width: `${Math.max(0, Math.min(100, (delivery.offerRemainSec / 60) * 100))}%` }" /></div>
      <div class="route">
        <div class="route-point">
          <span class="tag pickup">{{ delivery.offer.kind === 'taxi' ? '客' : '集' }}</span>
          <span class="route-text">
            <span class="route-name">{{ delivery.offer.pickup.name }}</span>
            <span v-if="delivery.offer.pickup.address" class="point-address">{{ delivery.offer.pickup.address }} 付近</span>
          </span>
        </div>
        <div class="route-arrow" aria-hidden="true">↓</div>
        <div class="route-point">
          <span class="tag dropoff">{{ delivery.offer.kind === 'taxi' ? '目' : '配' }}</span>
          <span class="route-text">
            <span class="route-name">{{ delivery.offer.dropoff.name }}</span>
            <span v-if="delivery.offer.dropoff.address" class="point-address">{{ delivery.offer.dropoff.address }} 付近</span>
          </span>
        </div>
      </div>
      <div class="sub">
        経路 {{ (delivery.offer.routeM / 1000).toFixed(1) }}km・基本報酬
        <strong>{{ delivery.offer.baseCoins.toLocaleString() }} コイン</strong>
        （法定遵守で最大+300%＝最大{{ (delivery.offer.baseCoins * 4).toLocaleString() }}コイン）
      </div>
      <div class="row">
        <button type="button" class="btn primary" @click="ui.acceptDelivery?.('legal')">{{ delivery.offer.kind === 'taxi' ? '安全運転で受注' : '法定遵守で受注' }} <kbd>Y</kbd></button>
        <button v-if="delivery.offer.kind !== 'taxi'" type="button" class="btn primary time" @click="ui.acceptDelivery?.('time')">タイムアタックで受注 <kbd>U</kbd></button>
        <button type="button" class="btn decline" @click="ui.declineDelivery?.()">拒否 <kbd>N</kbd></button>
      </div>
      <ul class="note points">
        <template v-if="delivery.offer.kind === 'taxi'">
          <li>安全運転（法定遵守）モードのみ受注可</li>
          <li>基本報酬は配達の3倍</li>
          <li>ボーナス+300%から違反1回ごとに-5%（基本報酬は必ずもらえる）</li>
        </template>
        <template v-else>
          <li>法定遵守: ボーナス+300%から違反1回ごとに-5%（基本報酬は必ずもらえる）</li>
          <li>タイムアタック: 見込み時間より速いほどボーナス（最大+200%）</li>
        </template>
        <li>高速道路の使用可（降りると直線1kmあたり首都高100コイン・それ以外25コインの高速料金）</li>
        <li>自動運転を使うと合計70%</li>
        <li>受注中はジャンプ不可</li>
        <li>成功でクエスト進捗（{{ delivery.questProgress }}/{{ QUEST_GOAL }}）が1つ進む</li>
      </ul>
    </div>

    <!-- 受注中 -->
    <div v-else-if="delivery.active" class="card active">
      <div class="title">
        {{ delivery.active.kind === 'taxi' ? (delivery.active.phase === 'pickup' ? '乗客の所へ' : '目的地へ') : delivery.active.phase === 'pickup' ? '集荷地点へ' : '配達地点へ' }}
        <span class="mode">{{ delivery.active.mode === 'legal' ? '法定遵守' : 'タイムアタック' }}</span>
      </div>
      <div class="route">
        <div class="route-point">
          <span class="tag" :class="delivery.active.phase">
            {{ delivery.active.kind === 'taxi' ? (delivery.active.phase === 'pickup' ? '客' : '目') : delivery.active.phase === 'pickup' ? '集' : '配' }}
          </span>
          <span class="route-text">
            <span class="route-name">
              {{ delivery.active.phase === 'pickup' ? delivery.active.pickup.name : delivery.active.dropoff.name }}
              <span class="dist">{{ km(delivery.active.distM) }}</span>
            </span>
            <span
              v-if="delivery.active.phase === 'pickup' ? delivery.active.pickup.address : delivery.active.dropoff.address"
              class="point-address"
            >
              {{ delivery.active.phase === 'pickup' ? delivery.active.pickup.address : delivery.active.dropoff.address }} 付近
            </span>
          </span>
        </div>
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
      <div v-if="delivery.result.questBonusCoins > 0" class="sub quest-done">クエスト達成！ 5回成功で +{{ delivery.result.questBonusCoins.toLocaleString() }} コイン追加</div>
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
  /* 上部ボタン44px+ミニマップ190px の下 */
  top: calc(max(12px, env(safe-area-inset-top)) + 258px);
  right: max(12px, env(safe-area-inset-right));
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
    /* 上部ボタン44px + ミニマップ112px の下 */
    top: calc(max(8px, env(safe-area-inset-top)) + 170px);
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
    /* 左の速度表示(184px)と右のペダル帯に被らない幅 */
    width: clamp(260px, calc(100vw - 384px), 440px);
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
  .coin { font-size: 13px; padding: 3px 9px; }
  .toll-estimate {
    font-size: 11px;
    padding: 4px 9px;
    white-space: normal;
    text-align: right;
  }
  .coin-alert { font-size: 12px; padding: 4px 9px; }
  .quest-hint { font-size: 11px; white-space: nowrap; }
  .card { padding: 9px 11px; }
  .title { font-size: 14px; margin-bottom: 4px; }
  .route { font-size: 13px; line-height: 1.4; }
  .point-address { font-size: 11.5px; }
  .sub { font-size: 12px; line-height: 1.45; }
  /* 依頼カードの長い注記はスマホでは出さない（報酬・ボーナスの要点は本文と
     チュートリアル/設定/説明ページにある）。受注判断のボタンを見える位置に残す */
  .card.offer .note,
  .card.active .note { display: none; }
  .note { font-size: 10.5px; margin-top: 5px; }
  .row { gap: 6px; margin-top: 7px; }
  .row .btn { font-size: 12.5px; min-height: var(--tap); padding: 6px 10px; }
  /* キーボードのないスマホではショートカット表記を出さない */
  .row .btn kbd { display: none; }
  .total { font-size: 19px; }
  .off-hint { font-size: 11.5px; padding: 6px 10px; }
}
/* コイン残高は計器の表示窓: 黒地・黄の数字・四角 */
.coin {
  background: rgba(10, 11, 10, 0.78);
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  color: var(--accent);
  font-size: 15px;
  font-weight: 800;
  padding: 4px 10px;
  border-radius: 2px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.coin-icon {
  color: var(--accent);
  margin-right: 4px;
}
.coin.negative {
  color: #ff6a5f;
  font-weight: 900;
  border-left-color: var(--danger);
  animation: coin-blink 0.8s steps(2, start) infinite;
}
.coin.negative .coin-icon {
  color: #ff6a5f;
}
@keyframes coin-blink {
  50% { opacity: 0.25; }
}
/* 高速料金は料金所の表示: 案内標識の緑地に白文字 */
.toll-estimate {
  background: var(--sign);
  border: 1px solid rgba(255, 255, 255, 0.6);
  color: #fff;
  font-size: 13px;
  font-weight: 800;
  padding: 4px 10px;
  border-radius: 2px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.toll-dist {
  font-size: 11px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.8);
}
.coin-hint {
  font-size: 10.5px;
  color: rgba(240, 242, 235, 0.55);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  text-align: right;
}
.coin-alert {
  background: rgba(14, 16, 15, 0.94);
  border: 1px solid var(--line);
  border-left: 4px solid var(--danger);
  color: #ffd7d4;
  font-size: 13px;
  font-weight: 800;
  padding: 6px 10px;
  border-radius: 2px;
  text-align: right;
}
.countdown {
  height: 5px;
  border-radius: 2px;
  background: var(--line);
  overflow: hidden;
  margin-bottom: 8px;
}
.countdown-bar {
  height: 100%;
  background: var(--accent);
  transition: width 0.25s linear;
}
.btn.decline {
  background: transparent;
  color: var(--sub);
}
.row .btn kbd {
  background: rgba(0, 0, 0, 0.35);
  border: 1px solid var(--line);
  border-bottom-width: 2px;
  border-radius: 2px;
  padding: 0 5px;
  font-family: inherit;
  font-size: 11px;
  margin-left: 4px;
}
.off-hint {
  background: rgba(14, 16, 15, 0.66);
  border: 1px solid var(--line);
  color: var(--sub);
  font-size: 12px;
  line-height: 1.5;
  padding: 6px 10px;
  border-radius: var(--radius);
  text-align: right;
}
/* 仕事カードは次の行動: 黒地に上辺の色だけ種類で変える（依頼=黄/受注中=緑/イベント=黄） */
.card {
  pointer-events: auto;
  width: 100%;
  box-sizing: border-box;
  background: rgba(14, 16, 15, 0.94);
  border: 1px solid var(--line);
  border-top: 3px solid var(--accent);
  border-radius: var(--radius);
  padding: 11px 14px;
  color: var(--text);
}
.quest-hint {
  font-size: 11px;
  font-weight: 600;
  color: rgba(240, 242, 235, 0.62);
  font-variant-numeric: tabular-nums;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  text-align: right;
}
.card.event {
  border-top-color: var(--accent);
}
.quest-done {
  color: var(--accent);
  font-weight: 800;
}
.card.active {
  border-top-color: var(--sign);
}
.card.result {
  border-top-color: var(--ok);
}
.card.tutorial {
  border-top-color: var(--sign);
}
.title {
  font-weight: 800;
  font-size: 16px;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.remain, .mode {
  margin-left: auto;
  font-size: 12.5px;
  font-weight: 800;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.route {
  font-size: 14px;
  line-height: 1.45;
  margin-bottom: 4px;
}
.route-point {
  display: flex;
  align-items: flex-start;
  gap: 0;
  min-width: 0;
}
.route-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.route-name {
  font-weight: 700;
  overflow-wrap: anywhere;
}
/* 集荷・配達地点（タクシーは乗客・目的地）の住所。道路名の下に小さく添える */
.point-address {
  font-size: 12px;
  line-height: 1.4;
  color: var(--sub);
  overflow-wrap: anywhere;
}
.route-arrow {
  margin-left: 6px;
  line-height: 1.1;
  color: var(--sub);
}
.tag {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 2px;
  color: #fff;
  font-size: 12px;
  font-weight: 800;
  margin-right: 5px;
  vertical-align: -4px;
}
/* 集荷=黄地に黒、配達=標識緑に白。受注中の現在フェーズも同じ色分け */
.tag.pickup { background: var(--accent); color: var(--accent-ink); }
.tag.dropoff { background: var(--sign); }
.tag.pickup, .tag.dropoff { font-weight: 800; }
.dist { margin-left: 8px; font-weight: 800; color: var(--accent); font-variant-numeric: tabular-nums; }
.sub {
  font-size: 13px;
  color: var(--sub);
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}
.sub.stop { color: var(--ok); font-weight: 800; }
/* 箇条書き（チュートリアル・依頼カードの注記）。長文を避けて1項目1行で読めるようにする */
ul.points {
  margin: 0;
  padding-left: 1.15em;
  list-style: disc;
}
ul.points li {
  margin: 2px 0;
}
ul.points li.indent {
  margin-left: 1em;
  list-style: circle;
  font-size: 0.92em;
  color: var(--sub);
}
ul.note.points {
  margin-top: 8px;
}
.warn { color: var(--accent); font-weight: 700; }
.note {
  font-size: 11px;
  color: var(--sub);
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
  min-height: var(--tap);
  padding: 6px 12px;
}
/* タイムアタックは法定遵守（黄）と色で分ける: 赤地に白 */
.btn.primary.time {
  background: var(--danger);
  border-color: var(--danger);
  color: #fff;
}
.total {
  font-size: 24px;
  font-weight: 800;
  color: var(--accent);
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}
</style>
