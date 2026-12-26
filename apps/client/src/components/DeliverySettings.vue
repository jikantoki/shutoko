<script setup lang="ts">
/**
 * 配達の設定。設定画面（/settings）のカードと、プレイ中の設定パネルの両方で使う。
 * 変更は settings 経由でこの端末に保存される。
 */
import { settings } from '../game/state.ts'
import { delivery } from '../game/delivery.ts'
</script>

<template>
  <div class="balance">
    コイン残高: <strong :class="{ negative: delivery.coins < 0 }">{{ delivery.coins.toLocaleString() }}</strong> コイン
    <span class="sub">（配達完了 {{ delivery.completed }} 件・累計 {{ delivery.totalEarned.toLocaleString() }} コイン）</span>
  </div>
  <label class="check">
    <input v-model="settings.deliveryEnabled" type="checkbox" />
    配送の受注（配達の依頼を受け付ける）
  </label>
  <!-- 仕組みの説明は畳んで、受付のオン/オフと残高を先に見せる -->
  <details class="how">
    <summary>報酬・料金の仕組み</summary>
    <ul class="note points">
    <li>約1分ごとに配達の依頼が届く（法定遵守 Y／タイムアタック U／拒否 N キーでも選べる）</li>
    <li><strong>基本報酬</strong>: 経路1kmあたり1000コイン（必ずもらえる）</li>
    <li><strong>法定遵守</strong>: ボーナス最大+300%。違反1回ごとに-5%（一時停止は時速10km以下まで落とせば違反にならない）</li>
    <li><strong>タイムアタック</strong>: 見込み時間より速いほどボーナス（最大+200%）</li>
    <li><strong>自動運転</strong>を使うと報酬は合計70%</li>
    <li><strong>タクシー仕事</strong>: タクシー車種のみ／安全運転モードのみ／基本報酬は配達の3倍</li>
    <li><strong>クエスト</strong>: 配達＋タクシー5回成功ごとに+5000コイン</li>
    <li><strong>運転中</strong>: 1分で1コイン（時速20km超の手動運転のみ）</li>
    <li><strong>抜き打ちイベント</strong>: 30分に1回。10分以内に半径100mへ入れば1000〜5000コイン（ジャンプは対象外）</li>
    <li><strong>使い道</strong>: 車両購入。軽自動車と原付は最初から解放、その他は30,000コイン</li>
    <li><strong>減るもの</strong>: 高速料金（直線1kmあたり首都高100・それ以外25）／ジャンプ1回200／ホーン1回1／チャット1回5コイン</li>
    <li>高速道路の使用可・配送先は集荷から経路20kmまで。残高はマイナスになることもある</li>
    <li>オフにすると新しい依頼は届かない（受注中の配達は続けられる）</li>
    </ul>
  </details>
</template>

<style scoped>
.check {
  display: flex !important;
  align-items: center;
  gap: 10px;
  min-height: var(--tap);
  margin: 0 !important;
  padding: 4px 0;
  box-sizing: border-box;
  color: var(--text) !important;
  font-size: 14px !important;
  cursor: pointer;
}
.check input {
  width: 20px !important;
  height: 20px;
  flex: none;
  margin: 0;
  accent-color: var(--accent);
}

.balance {
  margin: 0 0 6px;
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.balance strong {
  font-size: 20px;
}
.balance .negative {
  color: var(--danger);
  font-weight: 900;
}
.balance .sub {
  color: var(--sub);
  font-size: 12px;
}
.how {
  margin-top: 8px;
  border-top: 1px solid var(--line);
}
.how summary {
  display: flex;
  align-items: center;
  min-height: var(--tap);
  cursor: pointer;
  font-size: 14px;
  font-weight: 700;
}
.note {
  color: var(--sub);
  font-size: 12px;
  line-height: 1.6;
  margin-top: 6px;
  font-variant-numeric: tabular-nums;
}
ul.points {
  padding-left: 1.2em;
}
ul.points li {
  margin: 2px 0;
}
</style>
