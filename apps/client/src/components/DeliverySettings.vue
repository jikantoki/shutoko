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
  <div class="note">
    オンにすると、約1分ごとに配達の依頼が届きます（受注は法定遵守 Y キー／タイムアタック U キー、拒否は N キーでも選べます）。配達を完了すると経路距離1kmあたり1000コインがもらえ、ボーナスは最大+200%（法定遵守は+200%から違反1回ごとに-5%、基本報酬は必ずもらえます。タイムアタックは見込み時間より速いほど多くなります）。自動運転を使うと合計70%です。配達に高速道路を使ってもよく、距離に上限はありませんが、高速を降りると入った地点からの直線距離1kmあたり100コインの高速料金が引かれます（残高はマイナスになることもあります）。地図ジャンプは1回200コインで、高速乗車中に下道へジャンプするとそこで降りたことにして高速料金を精算し、下道から高速へジャンプするとそこから入場したことになります。クラクション（ホーン）は1回押すごとに1コインかかります（押しっぱなしでは1回分だけ、設定画面の試聴は無料です）。全プレイヤー向けチャットは「/」キーで入力欄を開いてEnterで送信でき（Escでキャンセル）、1回5コインで送信後は60秒送れません。運転中は1分で1コイン溜まります（時速20kmを超えて走っている間だけカウントし、停車中・時速20km以下は数えません。自動運転中は付与されず、毎分の通知は出ず残高だけが増えます）。タクシー車種ではタクシー仕事の依頼も届き,安全運転（法定遵守）モードのみ受注可で基本報酬は配達の3倍です。配達とタクシーを合算して5回成功するごとにクエスト達成で5000コインが追加付与されます（進捗はコイン残高の下に表示）。サーバーの抜き打ちイベントは30分に1回開催され、10分以内に指定地点の半径100mへ入れば1000〜5000コインが付与されます（期間中のジャンプは対象外。場所は地図とピンクのビーコンで表示）。コインの使い道は車両購入で、軽自動車は最初から解放、それ以外の車種は「車・ナンバー」画面で1000コインで購入できます（未購入でも3Dプレビュー可、残高不足時は購入不可）。オフにすると新しい依頼は届きません（受注中の配達はそのまま続けられます）。
  </div>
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
