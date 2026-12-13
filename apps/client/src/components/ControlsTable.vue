<script setup lang="ts">
/** 操作方法の表 */
const ROWS = [
  ['アクセル', 'W / ↑', 'RT', 'アクセル'],
  ['ブレーキ・バック', 'S / ↓', 'LT', 'ブレーキ'],
  ['ハンドル', 'A D / ← →', '左スティック・ハンドル', '◀ ▶'],
  ['サイドブレーキ', 'Space', 'A', '—'],
  ['道路に戻る', 'R', 'Y', '—'],
  ['視点の切り替え', 'C', 'Back', '—'],
  ['視点を回す', 'マウスでドラッグ', '—', '画面をドラッグ'],
  ['地図を開く', 'M（ミニマップをクリック）', '—', 'ミニマップをタップ'],
  ['ライトのオン/オフ', 'L', '—', '—'],
  ['クラクション（押している間・1回1コイン）', 'H', 'B', '—'],
  ['空ぶかし（押している間・ギアは N）', 'V', '—', '空ぶかしボタン'],
  ['パッシング（押している間）', 'F', 'X', '—'],
  ['ウィンカー左／右（もう一度で消す）', 'Q / E', 'LB / RB', '—'],
  ['ハザードのオン/オフ', 'X', '—', '—'],
  ['ショートカットキー一覧の表示/非表示', 'K', '—', '—'],
  ['メーターの表示/非表示', 'G', '—', '—'],
  ['配達を受注（法定遵守／タイムアタック）', 'Y / U', '—', '画面のボタン'],
  ['配達を拒否', 'N', '—', '画面のボタン'],
  ['全プレイヤーへチャット（Enter送信・Esc取消・1回5コイン・60秒クールダウン）', '/', '—', '—'],
]
</script>

<template>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>操作</th><th>キーボード</th><th>ゲームパッド・ハンコン</th><th>スマホ</th></tr>
      </thead>
      <tbody>
        <tr v-for="r in ROWS" :key="r[0]">
          <td>{{ r[0] }}</td>
          <td><kbd>{{ r[1] }}</kbd></td>
          <td>{{ r[2] }}</td>
          <td>{{ r[3] }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p class="note">視点は手を離して少しすると後ろに戻ります。速度違反は一般道で制限速度+30km/h以上、高速道路で+40km/h以上のときだけ「速度超過」として数えられます（赤切符のみ取り締まるイメージ）。自動運転は制限速度+15km/h程度で走ります。一時停止は時速10km以下まで落として通過すれば違反になりません。地図（Mキー）で場所をクリックして「ここまで案内」を選ぶと、道路上に青いコースと次の曲がり角が表示されます（自動運転中も表示。目的地は地図画面からクリアできます）。</p>
</template>

<style scoped>
.table-wrap {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th,
td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
th {
  color: var(--sub);
  font-weight: 600;
  font-size: 12px;
}
kbd {
  background: #1a1f30;
  border: 1px solid #333a52;
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 1px 6px;
  font-family: inherit;
  font-size: 13px;
}
</style>
