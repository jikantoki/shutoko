<script setup lang="ts">
/** ナンバープレートと車の色の編集。入力すると下のプレビューがすぐ変わる */
import { computed, onMounted, ref, watch } from 'vue'
import { settings } from '../game/state.ts'
import { drawPlate } from '../game/vehicles/plateTexture.ts'
import {
  CALIPER_COLORS,
  CAR_MODELS,
  fixedWheelMaterial,
  isKeiModel,
  isTwoWheelModel,
  plateKindForModel,
  plateUse,
  randomPlateRegion,
  sanitizePlate,
  type FogLamp,
  type Headlight,
  type PlateUse,
  type WheelColor,
  type WheelMaterial,
} from '@shutoko/shared'
import { PLAYER_CARS, REAR_DRUM_MODELS } from '../game/vehicles/CarFactory.ts'
import { CAR_PRICE, delivery } from '../game/delivery.ts'
import { account, purchaseCarServer } from '../game/account.ts'
import type { CarModel } from '@shutoko/shared'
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
/** プレビュー中の車種（未購入でも3Dプレビューで見られる。乗るには購入が要る） */
const previewModel = ref<CarModel>(settings.carModel)
const previewOwned = computed(() => settings.ownedCars.includes(previewModel.value))
const buyMessage = ref('')
const buying = ref(false)
async function buyCar() {
  buyMessage.value = ''
  if (previewOwned.value || buying.value) return
  if (delivery.coins < CAR_PRICE) {
    buyMessage.value = `コインが足りません（${CAR_PRICE.toLocaleString()}コイン必要・残高 ${delivery.coins.toLocaleString()} コイン）。配達やタクシー仕事で稼ぎましょう。`
    return
  }
  buying.value = true
  try {
    // 購入はサーバー側で残高・所有を判定して確定する
    await purchaseCarServer(previewModel.value)
    settings.carModel = previewModel.value
    buyMessage.value = `${PLAYER_CARS[previewModel.value].label}を購入しました（-${CAR_PRICE.toLocaleString()}コイン・残高 ${delivery.coins.toLocaleString()} コイン）`
  } catch (e) {
    buyMessage.value = e instanceof Error ? e.message : '購入に失敗しました'
  } finally {
    buying.value = false
  }
}
const preview = ref<HTMLCanvasElement>()

/** ナンバーの用途（自家用／事業用）。実際の色は車種から自動で決まる */
const plateUseSelection = computed<PlateUse>({
  get: () => plateUse(settings.plate.kind),
  set: (use) => {
    settings.plate.kind = plateKindForModel(use, settings.carModel)
    if (settings.plate.kind !== 'private') settings.plate.illuminated = false
  },
})
/** 今の車種・用途で付く色の説明 */
const plateColorNote = computed(() =>
  isKeiModel(settings.carModel)
    ? '軽自動車なので、自家用は黄色・事業用は黒になります。'
    : 'この車種は、自家用は白・事業用は緑になります。',
)

function redraw() {
  // プレビュー中の車種で描く（バイク・原付をプレビュー中は2輪の並びになる）
  if (preview.value)
    drawPlate(sanitizePlate(settings.plate, previewModel.value), preview.value, isTwoWheelModel(previewModel.value))
}
onMounted(redraw)
watch(() => ({ ...settings.plate, model: previewModel.value }), redraw)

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
    <div v-if="account.syncStatus" class="note">アカウント同期: {{ account.syncStatus }}</div>

    <label>プレビュー（ドラッグで回せます。未購入の車種も見られます）</label>
    <CarPreview :model="previewModel" />

    <label>車種（軽自動車と原付は最初から解放、それ以外は{{ CAR_PRICE.toLocaleString() }}コインで購入）</label>
    <div class="coin-balance">所持コイン: <strong :class="{ negative: delivery.coins < 0 }">{{ delivery.coins.toLocaleString() }}</strong> コイン</div>
    <div class="models">
      <button
        v-for="m in CAR_MODELS"
        :key="m"
        class="model"
        :class="{ on: previewModel === m, riding: settings.carModel === m, locked: !settings.ownedCars.includes(m), wide: PLAYER_CARS[m].label.length > 8 }"
        @click="previewModel = m; buyMessage = ''"
      >
        {{ PLAYER_CARS[m].label }}
        <span v-if="settings.carModel === m" class="model-tag">乗車中</span>
        <span v-else-if="!settings.ownedCars.includes(m)" class="model-tag price">🔒 {{ CAR_PRICE.toLocaleString() }}</span>
      </button>
    </div>
    <div class="note">{{ PLAYER_CARS[previewModel].note }}</div>
    <div class="buy-row">
      <button v-if="previewOwned && settings.carModel !== previewModel" type="button" class="btn primary" @click="settings.carModel = previewModel">
        {{ PLAYER_CARS[previewModel].label }}に乗る
      </button>
      <button v-else-if="!previewOwned" type="button" class="btn primary" :disabled="delivery.coins < CAR_PRICE" @click="buyCar">
        {{ CAR_PRICE.toLocaleString() }}コインで購入して乗る
      </button>
      <span v-if="!previewOwned && delivery.coins < CAR_PRICE" class="buy-warn">
        コインが足りません（あと{{ (CAR_PRICE - delivery.coins).toLocaleString() }}コイン。配達やタクシー仕事で稼ぎましょう）
      </span>
    </div>
    <div v-if="buyMessage" class="note buy-message">{{ buyMessage }}</div>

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
    <div v-if="fixedWheel === 'aluminum'" class="note">セダン・クーペ・バイク・原付はアルミホイールだけです。</div>
    <div v-if="settings.carModel === 'bike' || settings.carModel === 'super-bike' || settings.carModel === 'moped'" class="note">バイク・原付はスモーク・フォグランプが付きません（ヘッドライトの色だけ変わります）</div>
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
    <select v-model="plateUseSelection">
      <option value="private">自家用</option>
      <option value="commercial">事業用</option>
    </select>
    <div class="note">色は車種で自動で決まります。{{ plateColorNote }}</div>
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
    <div v-else class="note">入力した内容はアカウントに自動保存され、次に走るときに使われます。</div>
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
  /* ダイアログが広くなってもナンバーのプレビューだけ巨大にならないようにする */
  width: min(100%, 520px);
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
.model-tag {
  display: block;
  font-size: 10px;
  color: #ffd88a;
  margin-top: 2px;
}
.model.locked {
  opacity: 0.75;
}
.model.riding {
  border-color: rgba(110, 231, 168, 0.7);
}
.coin-balance {
  font-size: 13px;
  margin-bottom: 8px;
}
.coin-balance .negative {
  color: #ff3b30;
  font-weight: 900;
}
.buy-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 8px 0 4px;
}
.buy-warn {
  font-size: 12px;
  color: #ffb35c;
}
.buy-message {
  color: #7ee2a8;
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
