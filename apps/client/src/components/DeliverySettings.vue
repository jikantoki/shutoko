<script setup lang="ts">
/**
 * 配達の設定。設定画面（/settings）のカードと、プレイ中の設定パネルの両方で使う。
 * 変更は settings 経由でこの端末に保存される。
 */
import { settings } from '../game/state.ts'
import { delivery } from '../game/delivery.ts'
</script>

<template>
  <label class="check">
    <input v-model="settings.deliveryEnabled" type="checkbox" />
    配送の受注（配達の依頼を受け付ける）
  </label>
  <!-- 長文だと読むのが疲れるため、短い箇条書きにする -->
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
  <div class="balance">
    コイン残高: <strong :class="{ negative: delivery.coins < 0 }">{{ delivery.coins.toLocaleString() }}</strong> コイン
    <span class="sub">（配達完了 {{ delivery.completed }} 件・累計 {{ delivery.totalEarned.toLocaleString() }} コイン）</span>
  </div>
</template>

<style scoped>
.check {
  display: flex !important;
  align-items: center;
  gap: 8px;
}
.check input {
  width: auto !important;
}
.note {
  color: var(--sub);
  font-size: 12px;
  line-height: 1.6;
  margin-top: 6px;
}
ul.points {
  padding-left: 1.2em;
}
ul.points li {
  margin: 2px 0;
}
.balance {
  margin-top: 10px;
  font-size: 14px;
}
.balance .negative {
  color: #ff3b30;
  font-weight: 900;
}
.balance .sub {
  color: var(--sub);
  font-size: 12px;
}
</style>
