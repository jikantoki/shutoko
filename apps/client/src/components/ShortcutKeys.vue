<script setup lang="ts">
/**
 * ショートカットキー一覧（画面右下・半透明）。
 * タッチボタン（TouchControls）が出る端末では出さない。判定は TouchControls と同じ式で、
 * タッチ対応PCのように両方ある環境でもタッチボタン側に合わせて隠す。
 * 表示・非表示は K キーで切り替え、設定に保存される（settings.showShortcuts）。
 * 非表示の間も、K キーで戻せることが分かるよう「K ショートカットキーを表示します」の
 * 1行だけは同じ位置・同じ見た目で残す。
 * 載せているキーは game/input/Input.ts と MapDialog.vue のキー処理と対応させること。
 */
import { settings } from '../game/state.ts'

const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)

const ROWS: [string, string][] = [
  ['W / ↑', 'アクセル'],
  ['S / ↓', 'ブレーキ・バック（自動運転解除）'],
  ['A D / ← →', 'ハンドル'],
  ['Space', 'サイドブレーキ'],
  ['H', 'クラクション（押している間・1回1コイン）'],
  ['V', '空ぶかし（押している間・ギアは N）'],
  ['F', 'パッシング（押している間）'],
  ['Q / E', 'ウィンカー左／右（もう一度で消す）'],
  ['X', 'ハザードのオン/オフ'],
  ['L', 'ライトのオン/オフ'],
  ['C', '視点の切り替え'],
  ['ドラッグ', '視点を回す'],
  ['M', '地図を開く／閉じる（クリックで案内・自動運転・ジャンプ）'],
  ['Enter / Esc', '地図でジャンプ確定／取消'],
  ['R', '道路に戻る'],
  ['K', 'この一覧の表示／非表示'],
  ['G', 'メーターの表示／非表示'],
  ['Y / U', '配達を受注（法定遵守／タイムアタック）'],
  ['N', '配達を拒否'],
  ['/', 'チャット入力（Enter送信・Esc取消・1回5コイン）'],
]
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
      <kbd>K</kbd>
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
  border-radius: 10px;
  background: rgba(8, 10, 18, 0.42);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(232, 236, 244, 0.88);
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
  background: rgba(26, 31, 48, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 5px;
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
