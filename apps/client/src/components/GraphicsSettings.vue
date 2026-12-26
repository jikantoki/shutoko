<script setup lang="ts">
/** グラフィックの設定（画質プリセット／カスタム・天候・ミニマップ・性能表示） */
import { useId } from 'vue'
import { benchmark, settings, ui } from '../game/state.ts'
import { QUALITY, RENDER_SCALES, type QualityChoice, type QualityLevel } from '../game/quality.ts'
import { bloomFactor, currentDayOfYear, dayOfYearLabel } from '../game/world/season.ts'

const uid = useId()

const emit = defineEmits<{ apply: [what: 'quality' | 'memory']; benchmark: [] }>()
const levels = Object.keys(QUALITY) as QualityLevel[]
const DESCRIPTION: Record<QualityChoice, string> = {
  low: 'スマホで30fps目安。半径500m・前方優先表示（建物・ほかの車・店看板・小物）、光のにじみ・影・ぼやけ効果なし、小物と街路樹は最小限。表示範囲を絞った分、内部解像度は高め（×0.85、下限も×0.85）。',
  mid: 'オンボードで1080p30fps目安。建物は半径1.2kmまで、400m以内はLOD2、ぼやけさせる効果（ブルーム・FXAA等）なし、動的解像度あり（下限75%）。',
  high: 'GTX 1080で1080p60fps目安。建物は半径2kmまで、800m以内はLOD2、影・環境遮蔽・色収差・SMAAあり、動的解像度あり。',
  ultra: '考えられる限りの最高画質。建物は半径3kmまで、1.3km以内はLOD2、4K影・MSAA＋SMAA・被写界深度・モーションブラー・小物と街路樹は最大密度。',
  custom: '各項目を個別に設定しています。プリセットを選ぶとその値に戻ります。',
}
const RANGES = [250, 400, 800, 1600]
const c = () => settings.customQuality

function onPreset(e: Event) {
  const v = (e.target as HTMLSelectElement).value as QualityChoice
  settings.quality = v
  if (v !== 'custom') settings.customQuality = { ...QUALITY[v] }
  emit('apply', 'quality')
}
/** カスタム項目を変えたら「カスタム」扱いにして即時反映する */
function onCustom() {
  settings.quality = 'custom'
  emit('apply', 'quality')
}
/** レンダリング解像度は画質プリセットとは独立（変えてもカスタム扱いにしない） */
function onRenderScale() {
  emit('apply', 'quality')
}
/** メモリ使用量は画質プリセットとは独立（先読み半径・キャッシュ上限だけを変える） */
function onMemoryMode() {
  emit('apply', 'memory')
}
/**
 * ベンチマーク開始。プレイ中ならその場で始め、設定画面なら親に任せて
 * プレイ画面へ移ってから始める（計測はオフラインで完結する）。
 */
function onBenchmark() {
  if (benchmark.running) return
  if (ui.startBenchmark) {
    const err = ui.startBenchmark()
    if (err) {
      benchmark.finished = true
      benchmark.label = 'ベンチマークを開始できませんでした'
      benchmark.message = err
      benchmark.results = []
      benchmark.adopted = null
    }
  }
  emit('benchmark')
}
function lastResultText(): string {
  const r = settings.benchmarkResult
  if (!r) return ''
  const mine = r.results.find((v) => v.level === r.level)
  const date = r.at.slice(0, 10)
  const scale = r.renderScale && r.renderScale !== 1 ? `・レンダリング解像度${Math.round(r.renderScale * 100)}%で計測` : ''
  return `前回（${date}）: 「${QUALITY[r.level].label}」を採用${mine ? `（平均${mine.fps.toFixed(0)}fps）` : ''}${scale}。手動で変えることもできます。`
}
</script>

<template>
  <h4 class="group">画質・解像度・メモリ</h4>
  <label :for="`${uid}-0`">画質</label>
  <select :id="`${uid}-0`" :value="settings.quality" @change="onPreset">
    <option v-for="l in levels" :key="l" :value="l">{{ QUALITY[l].label }}</option>
    <option value="custom">カスタム</option>
  </select>
  <div class="note">{{ DESCRIPTION[settings.quality] }}</div>
  <label :for="`${uid}-1`">レンダリング解像度</label>
  <select :id="`${uid}-1`" v-model.number="settings.renderScale" @change="onRenderScale">
    <option v-for="s in RENDER_SCALES" :key="s" :value="s">
      {{ Math.round(s * 100) }}%{{ s === 1 ? '（標準）' : s > 1 ? '（スーパーサンプリング・負荷大）' : '' }}
    </option>
  </select>
  <div class="note">
    3D描画だけを表示解像度のこの割合で描いて拡大（150%以上は縮小）表示します。WQHD（2560×1440）で50%なら
    内部は1280×720で、負荷はピクセル数で約1/4になります。HUDやメーターなどのUIは表示解像度のまま鮮明です。
    動的解像度はこの上限の範囲内でさらに下げます。150%・200%は検証用のスーパーサンプリングで、
    ピクセル数が2.25倍・4倍になり負荷が大きく上がります。画質プリセットとは独立で、変えてもカスタム扱いにはなりません。
  </div>
  <label :for="`${uid}-2`">メモリ使用量（道路の先読み）</label>
  <select :id="`${uid}-2`" v-model="settings.memoryMode" @change="onMemoryMode">
    <option value="auto">自動（端末と画質に合わせる）</option>
    <option value="low">省メモリ（先読みを狭くする）</option>
    <option value="high">多く使う（先読み・保持を広げる）</option>
  </select>
  <div class="note">
    走行中・ジャンプ時に初回読み込み画面を出さず、道路タイルを裏で先読みするための設定です。
    自動では画質・端末メモリ・ブラウザのJSヒープ上限から先読み半径とキャッシュ上限を決めます。
    「多く使う」はメモリに余裕のあるパソコン向けで、ブラウザ自体の上限は上げられません。
    低メモリ端末や省メモリ起動では自動で狭い範囲に寄せます。
  </div>
  <div class="bench-row">
    <button class="btn" :disabled="benchmark.running" @click="onBenchmark">
      {{ benchmark.running ? 'ベンチマーク実行中…' : 'ベンチマークで自動設定（最大約30秒）' }}
    </button>
  </div>
  <div class="note">
    首都高の決まった区間を自動運転しながら低・中・高・最高を試し、目標fps（低・中は30、高・最高は60）を
    満たす一番上の画質を採用して保存します。計測は現在のレンダリング解像度のまま行い、採用するのは画質だけです。
    計測はオフラインで行うので、サーバーや他のプレイヤー、違反・事故の履歴には影響しません。
  </div>
  <div v-if="settings.benchmarkResult" class="note">{{ lastResultText() }}</div>
  <div class="note">下の項目を変えると自動で「カスタム」になります。テクスチャ解像度とアンチエイリアス（描画方式）は走り直したときに反映されます。</div>

  <details class="custom">
    <summary>カスタム設定（個別項目）<span class="summary-current">現在: {{ settings.quality === 'custom' ? 'カスタム' : QUALITY[settings.quality].label }}</span></summary>

    <h5 class="group">解像度・fps</h5>
    <label :for="`${uid}-3`">解像度倍率（上限） {{ c().pixelRatio.toFixed(2) }}</label>
    <input :id="`${uid}-3`" v-model.number="c().pixelRatio" type="range" min="0.4" max="2" step="0.05" @change="onCustom" />
    <label class="check"><input v-model="c().dynamicResolution" type="checkbox" @change="onCustom" /> 動的解像度（fpsに合わせて自動調整）</label>
    <label :for="`${uid}-4`">目標fps</label>
    <select :id="`${uid}-4`" v-model.number="c().targetFps" @change="onCustom">
      <option :value="30">30</option><option :value="60">60</option><option :value="90">90</option><option :value="120">120</option>
    </select>
    <label :for="`${uid}-5`">動的解像度の下限 {{ Math.round(c().minResolutionScale * 100) }}%</label>
    <input :id="`${uid}-5`" v-model.number="c().minResolutionScale" type="range" min="0.4" max="1" step="0.05" @change="onCustom" />

    <h5 class="group">効果・アンチエイリアス</h5>
    <label :for="`${uid}-6`">ポストプロセス段階</label>
    <select :id="`${uid}-6`" v-model.number="c().postFx" @change="onCustom">
      <option :value="0">0: なし</option>
      <option :value="1">1: ブルーム＋グレード</option>
      <option :value="2">2: ＋色収差・フレア</option>
      <option :value="3">3: ＋被写界深度・モーションブラー</option>
    </select>
    <label class="check"><input v-model="c().bloom" type="checkbox" @change="onCustom" /> ブルーム（光のにじみ）</label>
    <label class="check"><input v-model="c().ao" type="checkbox" @change="onCustom" /> 環境遮蔽（GTAO・半解像度）</label>
    <label :for="`${uid}-7`">GTAOサンプル数</label>
    <select :id="`${uid}-7`" v-model.number="c().aoSamples" @change="onCustom">
      <option :value="4">4</option><option :value="8">8</option><option :value="16">16</option><option :value="32">32</option>
    </select>
    <label :for="`${uid}-8`">アンチエイリアス</label>
    <select :id="`${uid}-8`" v-model="c().aa" @change="onCustom">
      <option value="none">なし</option>
      <option value="fxaa">FXAA（軽い）</option>
      <option value="smaa">SMAA（輪郭が綺麗）</option>
      <option value="msaa">MSAA（綺麗・重い）</option>
      <option value="msaa-smaa">MSAA＋SMAA（最強・重い）</option>
    </select>
    <label :for="`${uid}-9`">MSAAサンプル数</label>
    <select :id="`${uid}-9`" v-model.number="c().msaa" @change="onCustom">
      <option :value="0">0</option><option :value="2">2</option><option :value="4">4</option><option :value="8">8</option>
    </select>

    <h5 class="group">影</h5>
    <label class="check"><input v-model="c().shadows" type="checkbox" @change="onCustom" /> 太陽の影</label>
    <label :for="`${uid}-10`">影マップ解像度</label>
    <select :id="`${uid}-10`" v-model.number="c().shadowMapSize" @change="onCustom">
      <option :value="512">512</option><option :value="1024">1024</option><option :value="2048">2048</option><option :value="4096">4096</option>
    </select>
    <label :for="`${uid}-11`">影の範囲 {{ c().shadowRadius }}m</label>
    <input :id="`${uid}-11`" v-model.number="c().shadowRadius" type="range" min="60" max="600" step="20" @change="onCustom" />
    <label :for="`${uid}-12`">影の更新間隔（フレーム）</label>
    <select :id="`${uid}-12`" v-model.number="c().shadowUpdateInterval" @change="onCustom">
      <option :value="1">毎フレーム</option><option :value="2">2</option><option :value="3">3</option><option :value="4">4</option><option :value="8">8</option>
    </select>

    <h5 class="group">反射・水面</h5>
    <label :for="`${uid}-13`">反射の解像度</label>
    <select :id="`${uid}-13`" v-model.number="c().reflectionSize" @change="onCustom">
      <option :value="0">なし（空だけ）</option><option :value="64">64</option><option :value="128">128</option><option :value="256">256</option><option :value="512">512</option>
    </select>
    <label :for="`${uid}-14`">反射を撮る方向の数</label>
    <select :id="`${uid}-14`" v-model.number="c().reflectionFaces" @change="onCustom">
      <option :value="0">0</option><option :value="1">1</option><option :value="2">2</option><option :value="3">3</option>
    </select>
    <label :for="`${uid}-15`">反射の更新間隔（フレーム）</label>
    <select :id="`${uid}-15`" v-model.number="c().reflectionInterval" @change="onCustom">
      <option :value="1">毎フレーム</option><option :value="2">2</option><option :value="3">3</option><option :value="4">4</option><option :value="6">6</option><option :value="12">12</option>
    </select>
    <label class="check"><input v-model="c().reflectTraffic" type="checkbox" @change="onCustom" /> 反射にMOBも写す（重い）</label>
    <label :for="`${uid}-16`">雨の路面反射（濡れた路面に車が映る）</label>
    <select :id="`${uid}-16`" v-model.number="c().wetReflectionSize" @change="onCustom">
      <option :value="0">なし</option><option :value="256">256</option><option :value="512">512</option><option :value="1024">1024</option>
    </select>
    <label :for="`${uid}-17`">水面（川・海の映り込み）</label>
    <select :id="`${uid}-17`" v-model.number="c().waterQuality" @change="onCustom">
      <option :value="0">低（空の映り込みのみ）</option>
      <option :value="1">中</option>
      <option :value="2">高（対岸・橋も映る）</option>
      <option :value="3">最高（対岸・橋も映る・高解像度）</option>
    </select>
    <label :for="`${uid}-18`">環境マップ解像度</label>
    <select :id="`${uid}-18`" v-model.number="c().envSize" @change="onCustom">
      <option :value="64">64</option><option :value="128">128</option><option :value="256">256</option><option :value="512">512</option>
    </select>

    <h5 class="group">表示距離</h5>
    <label :for="`${uid}-19`">建物の表示距離 {{ c().buildingRadius }}m</label>
    <input :id="`${uid}-19`" v-model.number="c().buildingRadius" type="range" min="300" max="4000" step="100" @change="onCustom" />
    <label :for="`${uid}-20`">LOD2（屋根の形）の距離 {{ c().lod2Radius }}m</label>
    <input :id="`${uid}-20`" v-model.number="c().lod2Radius" type="range" min="0" max="2500" step="100" @change="onCustom" />
    <label :for="`${uid}-21`">道路の表示距離 {{ c().roadRadius }}m</label>
    <input :id="`${uid}-21`" v-model.number="c().roadRadius" type="range" min="500" max="4500" step="100" @change="onCustom" />
    <label :for="`${uid}-22`">ほかの車（MOB）の表示距離 {{ c().mobRadius }}m</label>
    <input :id="`${uid}-22`" v-model.number="c().mobRadius" type="range" min="150" max="2000" step="50" @change="onCustom" />
    <label class="check"><input v-model="c().frontOnly" type="checkbox" @change="onCustom" /> 前方優先表示（後方・側方の遠いものを描かない）</label>
    <label class="check"><input v-model="c().lite" type="checkbox" @change="onCustom" /> 軽量シェーダー（インテリア・影・反射・環境マップの計算をしない）</label>
    <label :for="`${uid}-23`">店看板・小物の表示距離 {{ c().detailRadius }}m</label>
    <input :id="`${uid}-23`" v-model.number="c().detailRadius" type="range" min="200" max="3000" step="50" @change="onCustom" />
    <label :for="`${uid}-24`">描画距離（霧） {{ c().viewDistance }}m</label>
    <input :id="`${uid}-24`" v-model.number="c().viewDistance" type="range" min="600" max="5000" step="100" @change="onCustom" />

    <h5 class="group">密度・粒子・細部</h5>
    <label :for="`${uid}-25`">小物の密度 {{ Math.round(c().propDensity * 100) }}%</label>
    <input :id="`${uid}-25`" v-model.number="c().propDensity" type="range" min="0" max="1" step="0.05" @change="onCustom" />
    <label :for="`${uid}-26`">街路樹の密度 {{ Math.round(c().treeDensity * 100) }}%</label>
    <input :id="`${uid}-26`" v-model.number="c().treeDensity" type="range" min="0" max="1" step="0.05" @change="onCustom" />
    <label :for="`${uid}-27`">雨粒の数 {{ c().rainParticles }}</label>
    <input :id="`${uid}-27`" v-model.number="c().rainParticles" type="range" min="0" max="12000" step="500" @change="onCustom" />
    <label :for="`${uid}-28`">桜の花びらの数（開花期のみ） {{ c().petalParticles }}</label>
    <input :id="`${uid}-28`" v-model.number="c().petalParticles" type="range" min="0" max="20000" step="500" @change="onCustom" />
    <label class="check"><input v-model="c().lightPools" type="checkbox" @change="onCustom" /> 路面の光だまり</label>
    <label class="check"><input v-model="c().carDetail" type="checkbox" @change="onCustom" /> 車の細部（ガラス透過）</label>
    <label class="check"><input v-model="c().wheels" type="checkbox" @change="onCustom" /> ホイールの描画と回転</label>
    <label :for="`${uid}-29`">テクスチャ解像度倍率（要・走り直し） {{ c().textureScale }}</label>
    <select :id="`${uid}-29`" v-model.number="c().textureScale" @change="onCustom">
      <option :value="0.5">0.5</option><option :value="1">1</option><option :value="2">2</option>
    </select>
  </details>

  <h4 class="group">画面・季節・天気</h4>
  <label class="check"><input v-model="settings.fullscreenOnPlay" type="checkbox" /> スマホでフルスクリーン＋横向きで開く</label>
  <div class="note">
    プレイ画面で最初にタップしたときに、フルスクリーン化と横向き固定を試みます（ブラウザの決まりで、
    ページを開いた直後の自動フルスクリーンはできません）。iPhone の Safari は要素フルスクリーンに
    対応していないため、ホーム画面に追加して開くとアドレスバーのないフルスクリーン表示になります。
    オフにすると自動では切り替わりません（プレイ画面のボタンからは手動で切り替えられます）。
  </div>
  <label :for="`${uid}-30`">季節（日付）</label>
  <select :id="`${uid}-30`" v-model="settings.seasonMode">
    <option value="real">現実の日付に同期</option>
    <option value="spring">春に固定（桜・満開）</option>
    <option value="manual">日付を指定</option>
  </select>
  <template v-if="settings.seasonMode === 'manual'">
    <label :for="`${uid}-31`">日付 {{ dayOfYearLabel(settings.seasonDay) }}</label>
    <input :id="`${uid}-31`" v-model.number="settings.seasonDay" type="range" min="1" max="365" step="1" />
  </template>
  <div class="note">
    現在は{{ dayOfYearLabel(currentDayOfYear()) }}として描きます{{
      bloomFactor(currentDayOfYear()) > 0
        ? `（桜の開花度 ${Math.round(bloomFactor(currentDayOfYear()) * 100)}%）`
        : '（桜は咲いていません）'
    }}。太陽の高さ・日の出と日没の時刻が季節で変わり、3月下旬〜4月上旬は桜が咲いて花びらが舞います（低画質では花びらなし）。
    太陽と花びらは設定を変えるとすぐ反映され、街路樹の樹種と花色は走り直したときに反映されます。自分の画面だけに効きます。
  </div>
  <label class="check"><input v-model="settings.alwaysDay" type="checkbox" /> サーバーの時間に関わらず昼にする</label>
  <label class="check"><input v-model="settings.alwaysClear" type="checkbox" /> サーバーの天気に関わらず晴れにする</label>
  <div class="note">天気はサーバーが気まぐれに決めて時々変えます（オフラインではブラウザ内で決めます）。雨では路面が濡れて映り込み、雨粒が降ります（低画質では雨粒なし）。上の2つは自分の画面だけに効き、ほかのプレイヤーやサーバーの時間・天気には影響しません。</div>

  <h4 class="group">表示</h4>
  <label :for="`${uid}-32`">ミニマップの表示範囲</label>
  <select :id="`${uid}-32`" v-model.number="settings.minimapRange">
    <option v-for="r in RANGES" :key="r" :value="r">半径 {{ r }}m</option>
  </select>

  <label class="check"><input v-model="settings.showStats" type="checkbox" /> 性能の数字（fps・フレーム時間・描画命令など）を表示</label>
</template>

<style scoped>
.group {
  margin: 20px 0 2px;
  padding-bottom: 3px;
  border-bottom: 2px solid var(--sign);
  font-size: 14px;
}
.group:first-child {
  margin-top: 2px;
}
h5.group {
  font-size: 13px;
  border-bottom-width: 1px;
}
label {
  font-variant-numeric: tabular-nums;
}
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
input[type='range'] {
  min-height: var(--tap);
  accent-color: var(--accent);
  padding: 0 !important;
}
select {
  min-height: var(--tap);
  font-variant-numeric: tabular-nums;
}
.custom {
  margin: 14px 0 6px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}
.custom summary {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: var(--tap);
  cursor: pointer;
  font-weight: 700;
  font-size: 14px;
}
.summary-current {
  margin-left: auto;
  color: var(--sub);
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
}
.bench-row {
  margin: 12px 0 4px;
}
.bench-row .btn {
  width: 100%;
}
</style>
