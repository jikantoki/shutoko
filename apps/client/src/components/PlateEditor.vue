<script setup lang="ts">
/** ナンバープレートと車の色の編集。入力すると下のプレビューがすぐ変わる */
import { computed, onMounted, ref, watch } from 'vue'
import { settings } from '../game/state.ts'
import { drawPlate } from '../game/vehicles/plateTexture.ts'
import {
  CALIPER_COLORS,
  CAR_MODELS,
  fixedWheelMaterial,
  randomPlateRegion,
  sanitizePlate,
  type FogLamp,
  type Headlight,
  type WheelColor,
  type WheelMaterial,
} from '@shutoko/shared'
import { PLAYER_CARS, REAR_DRUM_MODELS } from '../game/vehicles/CarFactory.ts'
import CarPreview from './CarPreview.vue'

/** embedded: 設定ページに埋め込むとき（閉じるボタンなし・入力するとすぐ保存） */
const props = defineProps<{ embedded?: boolean }>()
/** ボディカラーの候補 */
const COLORS = [
  ['#c8102e', 'レッド'], ['#f2f2ee', 'ホワイト'], ['#111214', 'ブラック'], ['#a9adb2', 'シルバー'],
  ['#4a4e56', 'ガンメタ'], ['#1d3f8f', 'ブルー'], ['#2b8fd6', 'ライトブルー'], ['#1f6b3a', 'グリーン'],
  ['#f2c200', 'イエロー'], ['#e86a10', 'オレンジ'], ['#6a1fa0', 'パープル'], ['#ff5fa2', 'ピンク'],
]
const FOG_LABELS: [FogLamp, string][] = [['off', 'なし'], ['yellow', '黄色'], ['white', '白']]
const HEAD_LABELS: [Headlight, string][] = [['white', '白'], ['halogen', 'ハロゲン'], ['yellow', '黄色']]
const WHEEL_MATERIAL_LABELS: [WheelMaterial, string][] = [['steel', '鉄チン'], ['aluminum', 'アルミ']]
/** 車種で決まっているホイールの素材（セダン・クーペ・バイクはアルミだけ） */
const fixedWheel = computed(() => fixedWheelMaterial(settings.carModel))
// 車種を変えたら、決まっている素材に合わせる
watch(
  () => settings.carModel,
  () => {
    if (fixedWheel.value) settings.carOptions.wheelMaterial = fixedWheel.value
    // タクシーはフォグランプなし・ヘッドライトは白で固定
    if (settings.carModel === 'taxi') {
      settings.carOptions.fog = 'off'
      settings.carOptions.head = 'white'
    }
    // 軽バンはフォグランプなし、ヘッドライトは白かハロゲンだけ（黄色は出ない）
    if (settings.carModel === 'kei-van') {
      settings.carOptions.fog = 'off'
      if (settings.carOptions.head === 'yellow') settings.carOptions.head = 'halogen'
    }
  },
  { immediate: true },
)
const WHEEL_COLOR_LABELS: [WheelColor, string][] = [['silver', 'シルバー'], ['black', 'ブラック']]
const emit = defineEmits<{ apply: []; close: [] }>()
const preview = ref<HTMLCanvasElement>()

function redraw() {
  if (preview.value) drawPlate(sanitizePlate(settings.plate), preview.value)
}
onMounted(redraw)
watch(() => ({ ...settings.plate }), redraw)

function save() {
  emit('apply')
  emit('close')
}
</script>

<template>
  <div :class="props.embedded ? 'plate-editor' : 'panel'">
    <h2 v-if="!props.embedded">車・ナンバー</h2>
    <label>プレイヤー名（ほかのプレイヤーの画面で車の上に出ます）</label>
    <input v-model="settings.playerName" maxlength="16" placeholder="ドライバー" />

    <label>プレビュー（ドラッグで回せます）</label>
    <CarPreview />

    <label>車種</label>
    <div class="models">
      <button
        v-for="m in CAR_MODELS"
        :key="m"
        class="model"
        :class="{ on: settings.carModel === m, wide: PLAYER_CARS[m].label.length > 8 }"
        @click="settings.carModel = m"
      >
        {{ PLAYER_CARS[m].label }}
      </button>
    </div>
    <div class="note">{{ PLAYER_CARS[settings.carModel].note }}</div>

    <label>ボディカラー</label>
    <div class="swatches">
      <button
        v-for="[c, name] in COLORS"
        :key="c"
        class="swatch"
        :class="{ on: settings.carColor.toLowerCase() === c }"
        :style="{ background: c }"
        :title="name"
        :aria-label="name"
        @click="settings.carColor = c"
      />
      <label class="swatch custom" title="好きな色">
        <input v-model="settings.carColor" type="color" />
      </label>
    </div>

    <label>装備</label>
    <div class="opt-row">
      <span class="opt-name">リアガラススモーク</span>
      <div class="seg">
        <button :class="{ on: !settings.carOptions.smoke }" @click="settings.carOptions.smoke = false">なし</button>
        <button :class="{ on: settings.carOptions.smoke }" @click="settings.carOptions.smoke = true">あり</button>
      </div>
    </div>
    <div class="opt-row">
      <span class="opt-name">フォグランプ</span>
      <div class="seg">
        <button
          v-for="[v, label] in FOG_LABELS.filter(([v]) => (settings.carModel !== 'taxi' && settings.carModel !== 'kei-van') || v === 'off')"
          :key="v"
          :class="{ on: settings.carOptions.fog === v }"
          @click="settings.carOptions.fog = v"
        >
          {{ label }}
        </button>
      </div>
    </div>
    <div class="opt-row">
      <span class="opt-name">ヘッドライト</span>
      <div class="seg">
        <button
          v-for="[v, label] in HEAD_LABELS.filter(([v]) => (settings.carModel !== 'taxi' || v === 'white') && (settings.carModel !== 'kei-van' || v !== 'yellow'))"
          :key="v"
          :class="{ on: settings.carOptions.head === v }"
          @click="settings.carOptions.head = v"
        >
          {{ label }}
        </button>
      </div>
    </div>
    <div class="opt-row">
      <span class="opt-name">タイヤ扁平率</span>
      <div class="aspect">
        <input v-model.number="settings.carOptions.wheelAspect" type="range" min="35" max="65" step="5" />
        <span class="aspect-val">{{ settings.carOptions.wheelAspect }}</span>
      </div>
    </div>
    <div class="opt-row">
      <span class="opt-name">車高</span>
      <div class="aspect">
        <input v-model.number="settings.carOptions.rideHeightMm" type="range" min="-50" max="50" step="5" />
        <span class="aspect-val ride-val">{{ settings.carOptions.rideHeightMm > 0 ? '+' : '' }}{{ settings.carOptions.rideHeightMm }}mm</span>
      </div>
    </div>
    <div class="opt-row">
      <span class="opt-name">ホイール素材</span>
      <div class="seg">
        <button
          v-for="[v, label] in WHEEL_MATERIAL_LABELS.filter(([m]) => !fixedWheel || m === fixedWheel)"
          :key="v"
          :class="{ on: settings.carOptions.wheelMaterial === v }"
          @click="settings.carOptions.wheelMaterial = v"
        >
          {{ label }}
        </button>
      </div>
    </div>
    <div v-if="settings.carOptions.wheelMaterial === 'aluminum'" class="opt-row">
      <span class="opt-name">ホイール色</span>
      <div class="seg">
        <button
          v-for="[v, label] in WHEEL_COLOR_LABELS"
          :key="v"
          :class="{ on: settings.carOptions.wheelColor === v }"
          @click="settings.carOptions.wheelColor = v"
        >
          {{ label }}
        </button>
      </div>
    </div>
    <div class="note">扁平率が小さいほどタイヤが薄く、ホイールが大きく見えます。車高は±50mmまで5mm刻みで上下でき、マイナスがローダウンです（タイヤはそのままで車体が上下します）。</div>
    <div v-if="fixedWheel === 'aluminum'" class="note">セダン・クーペ・バイクはアルミホイールだけです。</div>
    <div v-if="settings.carModel === 'bike'" class="note">バイクはスモーク・フォグランプが付きません（ヘッドライトの色だけ変わります）</div>
    <div v-if="settings.carModel === 'taxi'" class="note">タクシーはフォグランプなし・ヘッドライトは白で固定です。</div>
    <div v-if="settings.carModel === 'kei-van'" class="note">軽バンはフォグランプなし、ヘッドライトは白かハロゲンだけです（黄色は出ません）。</div>

    <label>ブレーキキャリパー</label>
    <div v-if="settings.carOptions.wheelMaterial === 'steel'" class="note">鉄チンホイールのときはキャリパーは見えません（アルミホイールにすると色を選べます）。</div>
    <div v-else class="swatches">
      <button
        v-for="[c, name] in CALIPER_COLORS"
        :key="c"
        class="swatch"
        :class="{ on: settings.carOptions.caliper.toLowerCase() === c }"
        :style="{ background: c }"
        :title="name"
        :aria-label="name"
        @click="settings.carOptions.caliper = c"
      />
      <label class="swatch custom" title="好きな色">
        <input v-model="settings.carOptions.caliper" type="color" />
      </label>
    </div>
    <div v-if="settings.carOptions.wheelMaterial !== 'steel'" class="note">ホイールのすき間から見えるブレーキの部品です。<span v-if="REAR_DRUM_MODELS.has(settings.carModel)">この車種はリアがドラムブレーキなので、キャリパーはフロントだけに付きます。</span></div>

    <label>ナンバープレート</label>
    <canvas ref="preview" class="preview" />
    <label>種類</label>
    <select v-model="settings.plate.kind">
      <option value="private">自家用（白）</option>
      <option value="commercial">事業用（緑）</option>
      <option value="kei">軽自動車（黄）</option>
      <option value="keiCommercial">軽・事業用（黒）</option>
    </select>
    <label v-if="settings.plate.kind === 'private'" class="check">
      <input type="checkbox" v-model="settings.plate.illuminated" /> 字光式（文字が光る）
    </label>
    <label>地名</label>
    <div class="region-row">
      <input v-model="settings.plate.region" maxlength="4" placeholder="品川" />
      <button type="button" class="btn region-random" @click="settings.plate.region = randomPlateRegion()">ランダム</button>
    </div>
    <div class="note">ランダムは全国138の表示地名（ご当地ナンバー含む）から完全ランダムに選びます。</div>
    <label>分類番号</label>
    <input v-model="settings.plate.classNo" maxlength="3" placeholder="300" />
    <label>ひらがな</label>
    <input v-model="settings.plate.kana" maxlength="1" placeholder="さ" />
    <label>番号（1〜4桁）</label>
    <input v-model="settings.plate.number" maxlength="4" inputmode="numeric" placeholder="1234" />
    <div v-if="!props.embedded" class="row">
      <button class="btn" @click="emit('close')">閉じる</button>
      <button class="btn primary" @click="save">反映する</button>
    </div>
    <div v-else class="note">入力した内容はこの端末に保存され、次に走るときに使われます。</div>
  </div>
</template>

<style scoped>
.region-row {
  display: flex;
  gap: 8px;
  align-items: stretch;
}
.region-row input {
  flex: 1;
  min-width: 0;
}
.region-random {
  white-space: nowrap;
}
.aspect {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  justify-content: flex-end;
}
.aspect input[type='range'] {
  width: min(180px, 45vw);
}
.aspect-val {
  min-width: 2em;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.ride-val {
  min-width: 4.2em;
}
.preview {
  width: 100%;
  aspect-ratio: 2 / 1;
  border-radius: 6px;
}
.models {
  display: grid;
  /* 画面の幅に合わせて列の数を変える（狭い画面でも枠からはみ出さない） */
  grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
  gap: 6px;
}
.model {
  background: #1a1f30;
  color: var(--text);
  border: 1px solid #333a52;
  border-radius: 8px;
  padding: 7px 4px;
  cursor: pointer;
  font-size: 13px;
  line-height: 1.25;
  /* 長い車種名（軽スーパーハイトワゴン）はボタンの中で折り返す。単語の切れ目で折れるブラウザではそこで折る */
  min-width: 0;
  white-space: normal;
  word-break: auto-phrase;
  overflow-wrap: anywhere;
}
/* 長い車種名は2列ぶんの幅を使う */
.model.wide {
  grid-column: span 2;
}
.model.on {
  border-color: var(--accent);
  background: rgba(240, 162, 58, 0.16);
  font-weight: 700;
}
.opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 4px 0 8px;
}
.opt-name {
  font-size: 13px;
}
.seg {
  display: flex;
  border: 1px solid #333a52;
  border-radius: 8px;
  overflow: hidden;
}
.seg button {
  background: #1a1f30;
  color: var(--text);
  border: none;
  border-left: 1px solid #333a52;
  padding: 7px 11px;
  font-size: 13px;
  cursor: pointer;
}
.seg button:first-child {
  border-left: none;
}
.seg button.on {
  background: rgba(240, 162, 58, 0.22);
  color: var(--accent);
  font-weight: 700;
}
.swatches {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(34px, 1fr));
  gap: 8px;
}
.swatch {
  aspect-ratio: 1;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.2);
  cursor: pointer;
  padding: 0;
  margin: 0 !important;
}
.swatch.on {
  border-color: #fff;
  box-shadow: 0 0 0 2px var(--accent);
}
.swatch.custom {
  display: grid !important;
  place-items: center;
  background: conic-gradient(red, yellow, lime, cyan, blue, magenta, red);
  overflow: hidden;
  position: relative;
}
.swatch.custom input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
  padding: 0 !important;
}
</style>
