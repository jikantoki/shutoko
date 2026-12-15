<script setup lang="ts">
/** 音の設定（エンジン音の大きさと今の車のエンジン、風の音・雨の音の大きさ、クラクションの種類・重ね合わせの数・各音の高さ。試聴つき） */
import { settings } from '../game/state.ts'
import { previewHorn } from '../game/audio.ts'
import { computed } from 'vue'
import { ENGINES } from '../game/vehicles/engine.ts'
import { WIND_PROFILES } from '../game/windSound.ts'
import { PLAYER_CARS } from '../game/vehicles/CarFactory.ts'

const engine = computed(() => ENGINES[settings.carModel] ?? ENGINES.sedan)
const windProfile = computed(() => WIND_PROFILES[settings.carModel] ?? WIND_PROFILES.sedan)
const CAR_LABEL = computed(() => PLAYER_CARS[settings.carModel]?.label ?? '')

const FREQS = Array.from({ length: 15 }, (_, i) => 300 + i * 50) // 300〜1000Hz の50Hz刻み
const LABELS = ['1音目', '2音目', '3音目']

function preview(): void {
  previewHorn(settings.hornFreqs.slice(0, settings.hornCount), settings.hornType)
}
</script>

<template>
  <label>エンジン音の大きさ（{{ Math.round(settings.engineVolume * 100) }}%。0 で消す）</label>
  <input v-model.number="settings.engineVolume" type="range" min="0" max="1" step="0.05" />
  <div class="note">
    {{ CAR_LABEL }}のエンジン: {{ engine.name }}（{{ engine.cyl }}気筒・{{ engine.redline.toLocaleString() }}回転まで）。
    変速: {{ engine.gears.map((g, i) => `${i + 1}速 〜${g}km/h`).join('・') }}
  </div>

  <label>ほかの車のエンジン音の大きさ（{{ Math.round(settings.otherEngineVolume * 100) }}%。0 で消す）</label>
  <input v-model.number="settings.otherEngineVolume" type="range" min="0" max="1" step="0.05" />
  <div class="note">
    MOBとほかのプレイヤーのエンジン音が、500m先まで距離に応じて小さく・左右に寄って聞こえます（近い順に最大12台まで）。
  </div>

  <label>風の音・風切り音の大きさ（{{ Math.round(settings.windVolume * 100) }}%。0 で消す）</label>
  <input v-model.number="settings.windVolume" type="range" min="0" max="1" step="0.05" />
  <div class="note">時速30km以下では風の音、それより速いと{{ CAR_LABEL }}の風切り音（{{ windProfile.name }}）が鳴ります。</div>

  <label>雨の音の大きさ（{{ Math.round(settings.rainVolume * 100) }}%。0 で消す）</label>
  <input v-model.number="settings.rainVolume" type="range" min="0" max="1" step="0.05" />
  <div class="note">天気が雨のときに鳴ります（屋根やガラスに当たる雨粒、濡れた路面の跳ね上げは雨が止んでも路面が乾くまで）。</div>

  <label>バック中の警告音の大きさ（{{ Math.round(settings.reverseVolume * 100) }}%。0 で消す）</label>
  <input v-model.number="settings.reverseVolume" type="range" min="0" max="1" step="0.05" />
  <div class="note">後退している間「ピー、ピー」と鳴ります。ほかのプレイヤーがバックしているときの音もこの大きさで、その車の場所から聞こえます。</div>

  <label>クラクションの種類</label>
  <select v-model="settings.hornType">
    <option value="spiral">渦巻きホーン（厚い音）</option>
    <option value="flat">平型ホーン（安物・薄い音）</option>
  </select>

  <label>クラクションの重ね合わせ</label>
  <select v-model.number="settings.hornCount">
    <option :value="1">1つ</option>
    <option :value="2">2つ</option>
    <option :value="3">3つ</option>
  </select>

  <template v-for="(label, i) in LABELS" :key="label">
    <label v-if="i < settings.hornCount">{{ label }}の高さ</label>
    <select v-if="i < settings.hornCount" v-model.number="settings.hornFreqs[i]">
      <option v-for="f in FREQS" :key="f" :value="f">{{ f }}Hz</option>
    </select>
  </template>

  <div class="row">
    <button class="btn" type="button" @click="preview">試聴する</button>
  </div>
  <div class="note">
    Hキー（ゲームパッドはB）で鳴ります。1回押すごとに1コインかかります（押しっぱなしでは1回分だけ、ここの試聴は無料です）。ほかのプレイヤーの画面でも同じ音で聞こえます。
    MOBのクラクションは、軽自動車・ミニバン・バイクとそれ以外の5ナンバーが平型のシングル（400〜700Hzの1音）、
    セダン系・クーペ・バス・トラックはナンバー区分によらず渦巻き（400〜700Hzの1〜2音）です。
  </div>
</template>

<style scoped>
.row {
  margin-top: 10px;
}
</style>
