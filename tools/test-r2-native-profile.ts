/**
 * Muse 17（ネイティブ性能）プロファイル判定の検証。
 * Electron 側 nativeProfile.cjs と Web 側 src/native/profile.ts が
 * 同じ結論を出すこと、搭載RAM別の上限がケージ（4096MB）を超えないこと、
 * GPU/圧迫/Range/キー検証の境界を確認する。
 *
 * 使い方: node tools/test-r2-native-profile.ts
 */
import { createRequire } from 'node:module'
import {
  profileForTotalMemoryBytes,
  parseMobileMemoryInfo,
  isSoftwareRendererName,
  estimateRefreshRateHz,
  thermalThrottleStage,
} from '../apps/client/src/native/profile.ts'

const require = createRequire(import.meta.url)
const cjs = require('../apps/client/electron/nativeProfile.cjs') as {
  profileForTotalMemory: (bytes: number, cpus: number) => Record<string, unknown>
  classifyGpuFeatureStatus: (s: unknown) => Record<string, unknown>
  memoryPressureLevel: (o: object) => string
  isValidCacheKey: (k: unknown) => boolean
  parseRangeHeader: (r: string, size: number) => unknown
  isAllowedSenderUrl: (u: string, dev: string | null) => boolean
  sanitizeWindowBounds: (raw: unknown, displays: unknown) => unknown
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const GB = 1024 * 1024 * 1024
// 搭載RAM別プロファイル（検証マトリクス 4/8/16/32/64GB）
const cases: [number, string, number][] = [
  [4 * GB, '4gb', 1536],
  [8 * GB, '8gb', 3328],
  [16 * GB, '16gb', 4096],
  [32 * GB, '32gb', 4096],
  [64 * GB, '64gb+', 4096],
]
for (const [bytes, tier, heap] of cases) {
  const a = cjs.profileForTotalMemory(bytes, 8)
  const b = profileForTotalMemoryBytes(bytes, 8)
  assert(a.tier === tier && a.heapOldSpaceMb === heap, `${tier}: heapOldSpace=${heap}MB (cjs)`)
  assert(b.tier === tier && b.heapOldSpaceMb === heap, `${tier}: heapOldSpace=${heap}MB (ts)`)
  assert(
    a.externalBudgetMb === b.externalBudgetMb &&
      a.cacheQuotaMb === b.cacheQuotaMb &&
      a.suggestedWorkers === b.suggestedWorkers,
    `${tier}: cjs/ts の予算が一致`,
  )
  assert(heap <= 4096, `${tier}: ケージ上限 4096MB を超えない`)
}
// 従来設定との差分: 16GB機で従来は 5734MB 指定→実効約4192MB。
// 新プロファイルは 4096 指定で同じ実効上限、8GB機は未指定→3328 明示
assert(cjs.profileForTotalMemory(0, 0).tier === 'unknown', 'RAM不明時は unknown プロファイル')
assert(
  (cjs.profileForTotalMemory(64 * GB, 32).suggestedWorkers as number) <= 8,
  'Worker 数は最大8で頭打ち',
)
assert(
  (cjs.profileForTotalMemory(4 * GB, 16).suggestedWorkers as number) === 2,
  '4GB機の Worker は2まで',
)

// GPU 状態分類
{
  const ok = cjs.classifyGpuFeatureStatus({ webgl: 'enabled', gpu_compositing: 'enabled' })
  assert(ok.hardwareAccelerated === true && ok.softwareWebgl === false, 'GPU有効を判定')
  const sw = cjs.classifyGpuFeatureStatus({
    webgl: 'disabled_software',
    gpu_compositing: 'disabled_software',
  })
  assert(sw.softwareWebgl === true && sw.hardwareAccelerated === false, 'ソフトウェア描画を検出')
  const none = cjs.classifyGpuFeatureStatus(null)
  assert(none.webgl === 'unknown', 'GPU情報なしでも落ちない')
  assert(isSoftwareRendererName('ANGLE (Google, Vulkan SwiftShader)'), 'SwiftShader 名を検出')
  assert(!isSoftwareRendererName('ANGLE (NVIDIA GeForce GTX 1080)'), '実GPU名は誤検出しない')
}

// メモリ圧迫
assert(cjs.memoryPressureLevel({ freeRatio: 0.5, heapRatio: 0.5 }) === 'normal', '圧迫なし')
assert(cjs.memoryPressureLevel({ freeRatio: 0.05 }) === 'warning', '空き5%で warning')
assert(cjs.memoryPressureLevel({ freeRatio: 0.01 }) === 'critical', '空き1%で critical')
assert(cjs.memoryPressureLevel({ heapRatio: 0.95 }) === 'critical', 'ヒープ95%で critical')
assert(cjs.memoryPressureLevel({}) === 'normal', '値なしは normal')

// キャッシュキー検証（任意ファイルアクセス防止）
for (const good of ['road/tile-1.bin', 'a.json', 'x/y_z-2.ktx2']) {
  assert(cjs.isValidCacheKey(good), `正当キー ${good}`)
}
for (const bad of ['../secret.json', '/etc/passwd.json', 'a//b.bin', 'a\\b.bin', 'a.exe', '', 'a/../b.bin', '.hidden.bin']) {
  assert(!cjs.isValidCacheKey(bad), `不正キー ${JSON.stringify(bad)} を弾く`)
}

// Range 解釈
assert(JSON.stringify(cjs.parseRangeHeader('bytes=0-99', 1000)) === '{"start":0,"end":99}', 'Range 先頭')
assert(JSON.stringify(cjs.parseRangeHeader('bytes=900-', 1000)) === '{"start":900,"end":999}', 'Range 末尾まで')
assert(JSON.stringify(cjs.parseRangeHeader('bytes=-100', 1000)) === '{"start":900,"end":999}', 'Range suffix')
assert(cjs.parseRangeHeader('bytes=1000-', 1000) === 'unsatisfiable', 'Range 範囲外')
assert(cjs.parseRangeHeader('bytes=0-1,3-4', 1000) === null, '複数Rangeは未対応で null')
assert(cjs.parseRangeHeader('', 1000) === null, 'Range無しは null')

// IPC 送信元検証
assert(cjs.isAllowedSenderUrl('app://game/index.html', null), 'app:// を許可')
assert(!cjs.isAllowedSenderUrl('https://example.com/', null), '外部URLを拒否')
assert(cjs.isAllowedSenderUrl('http://localhost:5173/play', 'http://localhost:5173'), '開発サーバーを許可')
assert(!cjs.isAllowedSenderUrl('http://localhost:9999/', 'http://localhost:5173'), '別ポートを拒否')

// ウィンドウ位置の正規化
{
  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }]
  const ok = cjs.sanitizeWindowBounds({ x: 100, y: 50, width: 1600, height: 900 }, displays) as {
    x?: number
  }
  assert(ok.x === 100, '画面内の位置を保持')
  const off = cjs.sanitizeWindowBounds({ x: 5000, y: 50, width: 1600, height: 900 }, displays) as {
    x?: number
    width: number
  }
  assert(off.x === undefined && off.width === 1600, '画面外は位置だけ捨てる')
  assert(cjs.sanitizeWindowBounds(null, displays) === null, '保存なしは null')
}

// モバイルブリッジ JSON
{
  const info = parseMobileMemoryInfo(
    '{"totalMemoryBytes":8589934592,"availableMemoryBytes":1073741824,"lowMemory":true,"thermalState":"serious","refreshRateHz":120}',
  )
  assert(!!info && info.lowMemory && info.thermalState === 'serious' && info.refreshRateHz === 120, 'モバイル情報JSON')
  assert(parseMobileMemoryInfo('not json') === null, '壊れたJSONは null')
  assert(parseMobileMemoryInfo('{"thermalState":"burning"}')?.thermalState === null, '未知の発熱状態は null')
  assert(thermalThrottleStage('critical') === 2 && thermalThrottleStage('fair') === 1 && thermalThrottleStage('nominal') === 0, '発熱段階')
}

// リフレッシュレート推定
assert(estimateRefreshRateHz(Array(30).fill(16.7)) === 60, '60Hz 推定')
assert(estimateRefreshRateHz(Array(30).fill(8.33)) === 120, '120Hz 推定')
assert(estimateRefreshRateHz(Array(30).fill(6.94)) === 144, '144Hz 推定')
assert(estimateRefreshRateHz([16.7, 16.7]) === null, 'サンプル不足は null')

console.log('全て合格')
