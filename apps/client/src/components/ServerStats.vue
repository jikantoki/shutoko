<script setup lang="ts">
/**
 * サーバーの使用状況（CPU・メモリ・ネットワーク帯域）を1秒ごとに更新して表示する部品。
 * /stats ページと観覧画面（/view）の両方で使う。数値はサーバーの /stats.json から取る。
 * 接続先サーバーが設定されていればそちらを見る。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { settings } from '../game/state.ts'

interface Sample {
  t: number
  cpu: number
  rss: number
  rx: number
  tx: number
  clients: number
  tickMs: number
  tickBreakdown?: { sim: number; ground: number; encode: number; send: number; congestion: number; other: number }
  idle?: boolean
}

interface Stats {
  uptimeSec: number
  players: number
  vehicles: number
  time: string
  cpu: { percent: number; percentTotal: number; cores: number; loadavg: number[] }
  memory: { rss: number; heapUsed: number; heapTotal: number; external: number; systemTotal: number; systemFree: number }
  network: {
    rxPerSec: number
    txPerSec: number
    rxTotal: number
    txTotal: number
    wsRxTotal: number
    wsTxTotal: number
    connections: number
  }
  tickMs: number
  tickBreakdown?: { sim: number; ground: number; encode: number; send: number; congestion: number; other: number }
  idle?: boolean
  mobLod?: { near: number; mid: number; far: number }
  history: Sample[]
}

const stats = ref<Stats | null>(null)
const error = ref('')
const chartCpu = ref<HTMLCanvasElement>()
const chartMem = ref<HTMLCanvasElement>()
const chartNet = ref<HTMLCanvasElement>()
let timer: ReturnType<typeof setInterval> | null = null

function statsUrl(): string {
  const url = settings.serverUrl.trim()
  if (url) return `${url.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '')}/stats.json`
  return '/stats.json'
}

async function load() {
  try {
    const res = await fetch(statsUrl())
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    stats.value = (await res.json()) as Stats
    error.value = ''
    drawCharts()
  } catch {
    error.value = 'サーバーから数値を取れませんでした。サーバーが起動しているか、接続先の設定を確認してください。'
  }
}

onMounted(() => {
  void load()
  timer = setInterval(() => void load(), 1000)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})

const fmtBytes = (n: number): string => {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`
  return `${Math.round(n)} B`
}
const fmtRate = (n: number): string => `${fmtBytes(n)}/s`
const fmtUptime = (sec: number): string => {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return `${d > 0 ? `${d}日 ` : ''}${h}時間 ${m}分 ${s}秒`
}

const memPercent = computed(() =>
  stats.value ? Math.round((stats.value.memory.rss / stats.value.memory.systemTotal) * 1000) / 10 : 0,
)

/** 履歴の折れ線グラフを描く（系列ごとに色を変える） */
function drawChart(
  canvas: HTMLCanvasElement | undefined,
  series: { values: number[]; color: string }[],
  minMax: number,
) {
  if (!canvas) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  if (w === 0) return
  canvas.width = w * dpr
  canvas.height = h * dpr
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(dpr, dpr)
  ctx.clearRect(0, 0, w, h)
  const max = Math.max(minMax, ...series.flatMap((s) => s.values)) * 1.15
  // 横の目安線
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'
  ctx.lineWidth = 1
  for (const f of [0.25, 0.5, 0.75]) {
    ctx.beginPath()
    ctx.moveTo(0, h * f)
    ctx.lineTo(w, h * f)
    ctx.stroke()
  }
  for (const s of series) {
    if (s.values.length < 2) continue
    ctx.strokeStyle = s.color
    ctx.lineWidth = 1.8
    ctx.beginPath()
    s.values.forEach((v, i) => {
      const x = (i / (s.values.length - 1)) * w
      const y = h - (v / max) * (h - 6) - 3
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }
}

function drawCharts() {
  const hist = stats.value?.history ?? []
  requestAnimationFrame(() => {
    drawChart(chartCpu.value, [{ values: hist.map((s) => s.cpu), color: '#ffd400' }], 100)
    drawChart(chartMem.value, [{ values: hist.map((s) => s.rss / 1e6), color: '#3fae6a' }], 100)
    drawChart(
      chartNet.value,
      [
        { values: hist.map((s) => s.tx), color: '#ffd400' },
        { values: hist.map((s) => s.rx), color: '#3fae6a' },
      ],
      10_000,
    )
  })
}
</script>

<template>
  <p v-if="error" class="error">{{ error }}</p>
  <p v-else-if="!stats" class="note">読み込み中…</p>

  <template v-if="stats">
    <p class="note">
      稼働 {{ fmtUptime(stats.uptimeSec) }} ・ プレイヤー {{ stats.players }} 人 ・ MOB
      {{ stats.vehicles.toLocaleString() }} 台 ・ ゲーム内 {{ stats.time }} ・
      シミュレーション処理 {{ stats.tickMs.toFixed(2) }} ms/回<template v-if="stats.idle">
        ・ 無人のため交通シミュレーション停止中（時刻・天気・風のみ進行）</template
      ><template v-else-if="stats.tickBreakdown">
        <br />
        内訳: 首都高MOB {{ stats.tickBreakdown.sim.toFixed(2) }} ・ 一般道MOB
        {{ stats.tickBreakdown.ground.toFixed(2) }} ・ 符号化 {{ stats.tickBreakdown.encode.toFixed(2) }} ・ 送信
        {{ stats.tickBreakdown.send.toFixed(2) }} ・ 渋滞集計 {{ stats.tickBreakdown.congestion.toFixed(2) }} ・ その他
        {{ stats.tickBreakdown.other.toFixed(2) }} ms<template v-if="stats.mobLod">
          ・ MOB更新 近 {{ stats.mobLod.near.toLocaleString() }} / 中
          {{ stats.mobLod.mid.toLocaleString() }} / 遠 {{ stats.mobLod.far.toLocaleString() }} 台</template
        ></template
      >
    </p>

    <div class="grid">
      <section class="card">
        <h2>CPU</h2>
        <div class="big">{{ stats.cpu.percent.toFixed(1) }}<span class="unit">%</span></div>
        <p class="sub">
          1コア換算（全 {{ stats.cpu.cores }} コアでは {{ stats.cpu.percentTotal.toFixed(1) }}%）<br />
          ロードアベレージ {{ stats.cpu.loadavg.join(' / ') }}
        </p>
        <canvas ref="chartCpu" class="chart" />
        <p class="legend">直近3分（%）</p>
      </section>

      <section class="card">
        <h2>メモリ</h2>
        <div class="big">{{ fmtBytes(stats.memory.rss) }}</div>
        <p class="sub">
          プロセス使用量（システム全体 {{ fmtBytes(stats.memory.systemTotal) }} の {{ memPercent }}%）<br />
          ヒープ {{ fmtBytes(stats.memory.heapUsed) }} / {{ fmtBytes(stats.memory.heapTotal) }} ・
          システム空き {{ fmtBytes(stats.memory.systemFree) }}
        </p>
        <canvas ref="chartMem" class="chart" />
        <p class="legend">直近3分（MB）</p>
      </section>

      <section class="card wide">
        <h2>ネットワーク帯域</h2>
        <div class="rates">
          <div>
            <span class="rate-label tx">送信</span>
            <span class="big">{{ fmtRate(stats.network.txPerSec) }}</span>
          </div>
          <div>
            <span class="rate-label rx">受信</span>
            <span class="big">{{ fmtRate(stats.network.rxPerSec) }}</span>
          </div>
        </div>
        <p class="sub">
          起動からの合計 送信 {{ fmtBytes(stats.network.txTotal) }} ・ 受信
          {{ fmtBytes(stats.network.rxTotal) }}（うち WebSocket 送信
          {{ fmtBytes(stats.network.wsTxTotal) }} ・ 受信 {{ fmtBytes(stats.network.wsRxTotal) }}）<br />
          接続中のソケット {{ stats.network.connections }} 本
        </p>
        <canvas ref="chartNet" class="chart" />
        <p class="legend">直近3分（bytes/s、黄 = 送信・緑 = 受信）</p>
      </section>
    </div>
  </template>
</template>

<style scoped>
.note {
  color: var(--sub);
  line-height: 1.7;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.error {
  color: var(--danger);
  line-height: 1.7;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  gap: 16px;
  margin-top: 20px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0 18px 18px;
  box-sizing: border-box;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.card.wide {
  grid-column: 1 / -1;
}
.card h2 {
  margin: 0 -18px 12px;
  padding: 8px 18px;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius) var(--radius) 0 0;
  font-size: 15px;
  line-height: 1.4;
}
.big {
  font-size: 40px;
  font-weight: 800;
  line-height: 1.1;
  overflow-wrap: anywhere;
}
.unit {
  font-size: 20px;
  color: var(--sub);
}
.sub {
  color: var(--sub);
  line-height: 1.7;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.rates {
  display: flex;
  gap: 24px 48px;
  flex-wrap: wrap;
}
.rate-label {
  display: block;
  font-size: 13px;
  margin-bottom: 4px;
  font-weight: 700;
}
.rate-label.tx {
  color: var(--accent);
}
.rate-label.rx {
  color: var(--ok);
}
.chart {
  width: 100%;
  height: 90px;
  display: block;
  margin-top: 10px;
}
.legend {
  font-size: 12px;
  color: var(--sub);
  margin: 6px 0 0;
}
@media (max-width: 480px) {
  .big { font-size: 32px; }
  .card { padding: 0 14px 16px; }
  .card h2 { margin: 0 -14px 10px; padding: 8px 14px; }
}
</style>
