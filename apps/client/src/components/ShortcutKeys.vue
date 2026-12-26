<script setup lang="ts">
/**
 * ショートカットキー一覧（画面右下・半透明）。
 * タッチボタン（TouchControls）が出る端末では出さない。判定は TouchControls と同じ式で、
 * タッチ対応PCのように両方ある環境でもタッチボタン側に合わせて隠す。
 * 表示・非表示は K キーで切り替え、設定に保存される（settings.showShortcuts）。
 * 非表示の間も、K キーで戻せることが分かるよう「K ショートカットキーを表示します」の
 * 1行だけは同じ位置・同じ見た目で残す。
 * 表示は現在の割り当て（操作設定プロファイル）に追従する。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { settings } from '../game/state.ts'
import type { ActionId } from '../game/input/actions.ts'
import { bindingLabel } from '../game/input/bindings.ts'
import { inputProfileStore } from '../game/input/profile.ts'

const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)
const version = ref(0)
const unsubscribe = inputProfileStore.subscribe(() => { version.value++ })
onBeforeUnmount(unsubscribe)

const ROW_DEFS: [ActionId[], string][] = [
  [['throttle'], 'アクセル'],
  [['brake'], 'ブレーキ・バック（自動運転解除）'],
  [['steerLeft', 'steerRight'], 'ハンドル'],
  [['handbrake'], 'サイドブレーキ'],
  [['horn'], 'クラクション（押している間・1回1コイン）'],
  [['rev'], '空ぶかし（押している間・ギアは N）'],
  [['flash'], 'パッシング（押している間）'],
  [['indicatorLeft', 'indicatorRight'], 'ウィンカー左／右（もう一度で消す）'],
  [['hazard'], 'ハザードのオン/オフ'],
  [['lights'], 'ライトのオン/オフ'],
  [['cameraChange'], '視点の切り替え'],
  [['map'], '地図を開く／閉じる（クリックで案内・自動運転・ジャンプ）'],
  [['reset'], '道路に戻る'],
  [['shortcuts'], 'この一覧の表示／非表示'],
  [['gauge'], 'メーターの表示／非表示'],
  [['deliveryLegal', 'deliveryTime'], '配達を受注（法定遵守／タイムアタック）'],
  [['deliveryDecline'], '配達を拒否'],
  [['chat'], 'チャット入力（Enter送信・Esc取消・1回5コイン）'],
]

/** 現在の割り当て（キーボード分）に追従する */
const ROWS = computed<[string, string][]>(() => {
  void version.value
  const bindings = inputProfileStore.active.bindings
  const rows: [string, string][] = ROW_DEFS.map(([actions, label]) => {
    const keys = actions.flatMap((a) => bindings[a] ?? [])
      .filter((b) => b.kind === 'key' || b.kind === 'mouse')
      .map((b) => bindingLabel(b))
    return [keys.join(' / ') || '—', label]
  })
  rows.splice(11, 0, ['ドラッグ', '視点を回す'], ['Enter / Esc', '地図でジャンプ確定／取消'])
  return rows
})
const shortcutsKey = computed(() => {
  void version.value
  const keys = (inputProfileStore.active.bindings.shortcuts ?? [])
    .filter((b) => b.kind === 'key').map((b) => bindingLabel(b))
  return keys[0] ?? 'K'
})
</script>

<template>
  <div v-if="!isTouch && settings.showShortcuts" class="shortcuts" aria-label="ショートカットキー一覧">
    <div v-for="r in ROWS" :key="r[0]" class="row">
      <kbd>{{ r[0] }}</kbd>
      <span>{{ r[1] }}</span>
    </div>
  </div>
  <div v-else-if="!isTouch" class="shortcuts" aria-label="ショートカットキー一覧の表示方法">
    <div class="row">
      <kbd>{{ shortcutsKey }}</kbd>
      <span>ショートカットキーを表示します</span>
    </div>
  </div>
</template>

<style scoped>
/*
 * 右下。右上のミニマップ、中央下のメーター（画面幅の約39%まで）、
 * 左下の速度表示とは重ならない位置。最下部のクレジット表示の上に置く。
 */
.shortcuts {
  position: absolute;
  right: max(12px, env(safe-area-inset-right));
  bottom: calc(max(16px, env(safe-area-inset-bottom)) + 14px);
  display: grid;
  gap: 3px;
  padding: 8px 10px;
  border-radius: var(--radius);
  background: rgba(14, 16, 15, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(240, 242, 235, 0.92);
  font-size: 12px;
  line-height: 1.45;
  pointer-events: none;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  /* 配達の依頼・イベントなどの表示（HUD）より下に出す */
  z-index: 0;
}
.row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}
kbd {
  flex: none;
  min-width: 64px;
  text-align: center;
  background: rgba(22, 25, 22, 0.8);
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-bottom-width: 2px;
  border-radius: var(--radius);
  padding: 0 5px;
  font-variant-numeric: tabular-nums;
  font-family: inherit;
  font-size: 11px;
}
/* 小さい画面では文字を詰めて、右下に収まるようにする */
@media (max-width: 900px), (max-height: 640px) {
  .shortcuts {
    font-size: 11px;
    gap: 2px;
    padding: 6px 8px;
  }
  kbd {
    min-width: 56px;
    font-size: 10px;
  }
}
</style>
