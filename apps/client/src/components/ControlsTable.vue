<script setup lang="ts">
/** 操作方法の表。現在の割り当て（操作設定プロファイル）に追従する */
import { computed, onBeforeUnmount, ref } from 'vue'
import type { ActionId } from '../game/input/actions.ts'
import { bindingLabel } from '../game/input/bindings.ts'
import { inputProfileStore } from '../game/input/profile.ts'

const version = ref(0)
const unsubscribe = inputProfileStore.subscribe(() => { version.value++ })
onBeforeUnmount(unsubscribe)

const ROW_DEFS: { label: string; actions: ActionId[]; touch: string }[] = [
  { label: 'アクセル', actions: ['throttle'], touch: 'アクセル' },
  { label: 'ブレーキ・バック', actions: ['brake'], touch: 'ブレーキ' },
  { label: 'ハンドル', actions: ['steerLeft', 'steerRight', 'steer'], touch: '◀ ▶' },
  { label: 'クラッチ', actions: ['clutch'], touch: '—' },
  { label: 'サイドブレーキ', actions: ['handbrake'], touch: '—' },
  { label: 'シフトアップ／ダウン', actions: ['shiftUp', 'shiftDown'], touch: '—' },
  { label: 'AT/MT切り替え', actions: ['transmissionToggle'], touch: '—' },
  { label: '道路に戻る', actions: ['reset'], touch: '—' },
  { label: '視点の切り替え', actions: ['cameraChange'], touch: '—' },
  { label: '視点を回す', actions: ['cameraX', 'cameraY'], touch: '画面をドラッグ' },
  { label: '後方確認', actions: ['lookBack'], touch: '—' },
  { label: '地図を開く', actions: ['map'], touch: 'ミニマップをタップ' },
  { label: 'ライトのオン/オフ', actions: ['lights'], touch: '—' },
  { label: 'ハイビーム', actions: ['highBeam'], touch: '—' },
  { label: 'クラクション（押している間・1回1コイン）', actions: ['horn'], touch: '—' },
  { label: '空ぶかし（押している間・ギアは N）', actions: ['rev'], touch: '—' },
  { label: 'パッシング（押している間）', actions: ['flash'], touch: '—' },
  { label: 'ウィンカー左／右（もう一度で消す）', actions: ['indicatorLeft', 'indicatorRight'], touch: '—' },
  { label: 'ハザードのオン/オフ', actions: ['hazard'], touch: '—' },
  { label: 'ショートカットキー一覧の表示/非表示', actions: ['shortcuts'], touch: '—' },
  { label: 'メーターの表示/非表示', actions: ['gauge'], touch: '—' },
  { label: '配達を受注（法定遵守／タイムアタック）', actions: ['deliveryLegal', 'deliveryTime'], touch: '画面のボタン' },
  { label: '配達を拒否', actions: ['deliveryDecline'], touch: '画面のボタン' },
  { label: '全プレイヤーへチャット（Enter送信・Esc取消・1回5コイン・60秒クールダウン）', actions: ['chat'], touch: '—' },
  { label: 'メニュー／設定', actions: ['menu', 'settings'], touch: '画面のボタン' },
]

const rows = computed(() => {
  void version.value
  const bindings = inputProfileStore.active.bindings
  return ROW_DEFS.map((row) => {
    const all = row.actions.flatMap((a) => bindings[a] ?? [])
    const keyboard = all.filter((b) => b.kind === 'key' || b.kind === 'mouse').map((b) => bindingLabel(b))
    const pad = all.filter((b) => b.kind === 'padButton' || b.kind === 'padAxis').map((b) => bindingLabel(b))
    return [row.label, keyboard.join(' / ') || '—', pad.join(' / ') || '—', row.touch]
  })
})
</script>

<template>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>操作</th><th>キーボード</th><th>ゲームパッド・ハンコン</th><th>スマホ</th></tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r[0]">
          <td>{{ r[0] }}</td>
          <td><kbd>{{ r[1] }}</kbd></td>
          <td>{{ r[2] }}</td>
          <td>{{ r[3] }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p class="note">割り当ては上の「操作設定」で変更でき、この表も追従します。視点は手を離して少しすると後ろに戻ります。速度違反は一般道で制限速度+30km/h以上、高速道路で+40km/h以上のときだけ「速度超過」として数えられます（赤切符のみ取り締まるイメージ）。自動運転は制限速度+15km/h程度で走ります。一時停止は時速10km以下まで落として通過すれば違反になりません。地図で場所をクリックして「ここまで案内」を選ぶと、道路上に青いコースと次の曲がり角が表示されます（自動運転中も表示。目的地は地図画面からクリアできます）。</p>
</template>

<style scoped>
/* 360pxでも横スクロールさせない: 列幅を固定して折り返す */
.table-wrap { max-width: 100%; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 13px; font-variant-numeric: tabular-nums; }
th:nth-child(1) { width: 34%; }
th:nth-child(2) { width: 24%; }
th:nth-child(3) { width: 24%; }
th:nth-child(4) { width: 18%; }
th, td {
  text-align: left; padding: 8px; vertical-align: top;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere; line-height: 1.5;
}
th {
  background: var(--sign); color: var(--sign-text);
  font-weight: 700; font-size: 12px;
}
tbody tr:nth-child(even) td { background: rgba(240, 242, 235, 0.03); }
kbd {
  background: var(--bg2); border: 1px solid var(--line); border-bottom-width: 2px;
  border-radius: var(--radius); padding: 1px 6px; font-family: inherit; font-size: 12px;
  overflow-wrap: anywhere;
}
.note { color: var(--sub); font-size: 13px; line-height: 1.7; font-variant-numeric: tabular-nums; }
</style>
