/** 設定の既定値・コマンドライン・プリセットの読み込み */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { R3_DIR } from './paths.mjs'

/** 終了コード。CI・後続AIはこれだけで分岐できる */
export const EXIT = { PASS: 0, FAIL: 1, INCONCLUSIVE: 2, ENVIRONMENT: 3, USAGE: 4, WARN_STRICT: 5 }

/**
 * 判定のしきい値。null は「判定しない」。
 * 目標fpsは docs/graphics.md の画質表に合わせた（低・中30、高・最高60）。
 */
export const DEFAULT_THRESHOLDS = {
  minAvgFps: { low: 30, mid: 30, high: 55, ultra: 45 },
  minLow1Fps: { low: 20, mid: 20, high: 35, ultra: 25 },
  maxBootSec: 60,
  maxFinalLoadingSec: 45,
  maxHeapGrowthMb: 200,
  minResolutionScale: 0.75,
  maxMemoryStage: 0,
  maxImageDiff: 0.12,
  maxLongTasksPerMin: 30,
  maxJsErrors: 0,
  maxFrameMs: 500,
}

export const DEFAULTS = {
  preset: 'smoke', quality: 'low', width: 1280, height: 720, dpr: 1, browser: 'auto', gpu: 'auto', headless: null, vsync: true,
  hour: 12, weather: 'clear', car: 'kei', traffic: 'regional', trafficCount: 1500, seed: 20261224, runs: 1,
  driveSec: 60, wallFactor: 6, durationMin: 10, routes: null, unit: true, strict: false, audio: true,
  loadTimeoutSec: 240, login: 'ui', renderScale: 1, label: null, baseline: null, saveBaseline: null, inlineImages: false, dist: null, out: null,
}

const BOOL = new Set(['strict', 'headless', 'headed', 'no-unit', 'no-vsync', 'no-build', 'inline-images', 'list', 'help', 'no-audio', 'keep-profile', 'cloud'])
const VALUE = new Set(['preset', 'quality', 'viewport', 'dpr', 'browser', 'gpu', 'hour', 'weather', 'car', 'traffic', 'traffic-count', 'seed', 'runs',
  'drive-sec', 'wall-factor', 'duration', 'routes', 'scenarios', 'load-timeout-sec', 'login', 'label', 'baseline', 'save-baseline', 'dist', 'out', 'threshold',
  'thresholds', 'render-scale'])

export class UsageError extends Error {}

export function parseArgs(argv) {
  const flags = {}
  const thresholds = {}
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]
    if (!raw.startsWith('--')) throw new UsageError(`不明な引数: ${raw}`)
    const eq = raw.indexOf('=')
    const key = raw.slice(2, eq > 0 ? eq : undefined)
    if (BOOL.has(key)) { flags[key] = true; continue }
    if (!VALUE.has(key)) throw new UsageError(`不明なオプション: --${key}`)
    const value = eq > 0 ? raw.slice(eq + 1) : argv[++i]
    if (value === undefined || value.startsWith('--')) throw new UsageError(`--${key} に値がありません`)
    if (key === 'threshold') {
      const [k, v] = value.split('=')
      if (!(k in DEFAULT_THRESHOLDS) || v === undefined) throw new UsageError(`--threshold は 名前=値（${Object.keys(DEFAULT_THRESHOLDS).join(', ')}）`)
      thresholds[k] = v === 'null' ? null : Number(v)
      if (Number.isNaN(thresholds[k])) throw new UsageError(`--threshold ${k} の値が数値ではありません`)
    } else flags[key] = value
  }
  return { flags, thresholds }
}

/** 「10m」「1h」「600s」「10」（分）を分に直す */
export function parseDuration(text) {
  const m = /^(\d+(?:\.\d+)?)(h|m|s)?$/.exec(String(text))
  if (!m) throw new UsageError(`時間の形が正しくありません: ${text}（例: 10m, 1h, 90s）`)
  return Number(m[1]) * { h: 60, m: 1, s: 1 / 60 }[m[2] ?? 'm']
}

export function listPresets() {
  return readdirSync(join(R3_DIR, 'presets')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort()
}

export function loadPreset(name) {
  const path = join(R3_DIR, 'presets', `${name}.json`)
  if (!/^[\w-]+$/.test(name) || !existsSync(path)) throw new UsageError(`プリセット ${name} はありません（${listPresets().join(', ')}）`)
  return JSON.parse(readFileSync(path, 'utf8'))
}

const oneOf = (name, v, list) => { if (!list.includes(v)) throw new UsageError(`--${name} は ${list.join(' / ')} のどれか（指定: ${v}）`); return v }
const number = (name, v, min, max) => {
  const n = Number(v)
  if (!Number.isFinite(n) || n < min || n > max) throw new UsageError(`--${name} は ${min}〜${max} の数値（指定: ${v}）`)
  return n
}

export function buildConfig(argv, env = process) {
  const { flags, thresholds } = parseArgs(argv)
  const preset = loadPreset(flags.preset ?? DEFAULTS.preset)
  const c = { ...DEFAULTS, ...preset.config, preset: flags.preset ?? DEFAULTS.preset, scenarios: preset.scenarios, unitTests: preset.unitTests ?? [] }
  // GPUの無い環境向け。配置は変えずに3D描画だけ軽くし、遅いぶん長く待つ
  if (flags.cloud) Object.assign(c, { width: 1280, height: 720, quality: 'low', renderScale: 0.5, wallFactor: 20, driveSec: Math.min(c.driveSec, 30), runs: 1, loadTimeoutSec: 420, cloud: true })
  if (flags.viewport) {
    const m = /^(\d+)x(\d+)$/.exec(flags.viewport)
    if (!m) throw new UsageError(`--viewport は 1920x1080 の形（指定: ${flags.viewport}）`)
    c.width = number('viewport', m[1], 160, 7680)
    c.height = number('viewport', m[2], 120, 4320)
  }
  if (flags.quality) c.quality = oneOf('quality', flags.quality, ['low', 'mid', 'high', 'ultra'])
  if (flags.browser) c.browser = oneOf('browser', flags.browser, ['auto', 'chrome', 'msedge'])
  if (flags.gpu) c.gpu = oneOf('gpu', flags.gpu, ['auto', 'hardware', 'software'])
  if (flags.weather) c.weather = oneOf('weather', flags.weather, ['clear', 'cloudy', 'rain'])
  if (flags.traffic) c.traffic = oneOf('traffic', flags.traffic, ['regional', 'full', 'none'])
  if (flags.login) c.login = oneOf('login', flags.login, ['ui', 'token'])
  if (flags.car) c.car = flags.car
  if (flags['render-scale']) c.renderScale = Number(oneOf('render-scale', flags['render-scale'], ['0.5', '0.75', '1', '1.5', '2']))
  if (flags.dpr) c.dpr = number('dpr', flags.dpr, 0.5, 4)
  if (flags.hour) c.hour = number('hour', flags.hour, 0, 24)
  if (flags['traffic-count']) c.trafficCount = number('traffic-count', flags['traffic-count'], 0, 20000)
  if (flags.seed) c.seed = number('seed', flags.seed, 0, 2 ** 32 - 1)
  if (flags.runs) c.runs = Math.round(number('runs', flags.runs, 1, 20))
  if (flags['drive-sec']) c.driveSec = number('drive-sec', flags['drive-sec'], 5, 7200)
  if (flags['wall-factor']) c.wallFactor = number('wall-factor', flags['wall-factor'], 1, 60)
  if (flags['load-timeout-sec']) c.loadTimeoutSec = number('load-timeout-sec', flags['load-timeout-sec'], 30, 1800)
  if (flags.duration) c.durationMin = number('duration', parseDuration(flags.duration), 0.1, 600)
  if (flags.routes) c.routes = flags.routes.split(',').filter(Boolean)
  if (flags.scenarios) c.scenarios = flags.scenarios.split(',').filter(Boolean)
  for (const [k, to] of [['label', 'label'], ['baseline', 'baseline'], ['save-baseline', 'saveBaseline'], ['dist', 'dist'], ['out', 'out']]) if (flags[k]) c[to] = flags[k]
  for (const k of ['baseline', 'saveBaseline']) if (c[k] && !/^[\w.-]+$/.test(c[k])) throw new UsageError(`基準の名前に使えるのは英数字と _ . - だけです: ${c[k]}`)
  if (flags['no-unit']) c.unit = false
  if (flags['no-vsync']) c.vsync = false
  if (flags['no-audio']) c.audio = false
  if (flags['no-build']) c.noBuild = true
  if (flags['keep-profile']) c.keepProfile = true
  c.strict = !!flags.strict
  c.inlineImages = !!flags['inline-images']
  // 実GPUは画面のある窓で測る（ヘッドレスは描画の経路が違う）。画面の無い Linux だけヘッドレス
  c.headless = flags.headless ? true : flags.headed ? false : env.platform === 'linux' && !env.env.DISPLAY && !env.env.WAYLAND_DISPLAY
  c.thresholds = { ...DEFAULT_THRESHOLDS, ...preset.thresholds }
  if (flags.thresholds) {
    const extra = JSON.parse(readFileSync(resolve(flags.thresholds), 'utf8'))
    for (const k of Object.keys(extra)) if (!(k in DEFAULT_THRESHOLDS)) throw new UsageError(`しきい値 ${k} はありません`)
    Object.assign(c.thresholds, extra)
  }
  Object.assign(c.thresholds, thresholds)
  return c
}

/** しきい値は画質ごとの表でも、1つの数値でもよい */
export const thresholdFor = (thresholds, key, quality) => {
  const v = thresholds[key]
  return v !== null && typeof v === 'object' ? v[quality] ?? null : v ?? null
}
