/**
 * Electron ネイティブ性能プロファイル（純粋ロジック、Electron 非依存）。
 *
 * 重要: Electron 45（Chromium 156 / V8 15.6）は V8 ポインタ圧縮が有効で、
 * 1 アイソレートの JS ヒープは約 4GB の「ケージ」に閉じ込められる。
 * `--max-old-space-size` を 4096 より大きくしても実効上限は上がらない
 * （heap_size_limit は約 4192MB で頭打ち）。逆に小さくすることは効く。
 * そのため搭載 RAM 別の安全な上限を明示し、余った RAM は
 * ArrayBuffer 等の外部メモリ・GPU・別プロセス（Web Worker /
 * utilityProcess）のケージで使う前提の予算を返す。
 * 詳細と根拠は docs/r2-muse-native.md。
 */
'use strict'

const MB = 1024 * 1024
/** ポインタ圧縮ケージで意味のある old-space 上限（MB） */
const CAGE_OLD_SPACE_MB = 4096
/** heap_size_limit は old-space + 若い世代等の分だけ大きく出る（上限の目安。実測では端末メモリでも頭打ちになる） */
const HEAP_LIMIT_OVERHEAD_MB = 192

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v))
}

/**
 * 搭載 RAM（バイト）と論理 CPU 数からプロファイルを決める。
 * totalBytes が取れない（0・NaN）場合は中庸な既定に落とす。
 */
function profileForTotalMemory(totalBytes, cpuCount) {
  const totalMb =
    typeof totalBytes === 'number' && Number.isFinite(totalBytes) && totalBytes > 0
      ? Math.floor(totalBytes / MB)
      : 0
  const cpus =
    typeof cpuCount === 'number' && Number.isFinite(cpuCount) && cpuCount > 0
      ? Math.floor(cpuCount)
      : 4

  let tier
  let heapOldSpaceMb
  let externalBudgetMb
  if (totalMb === 0) {
    tier = 'unknown'
    heapOldSpaceMb = 2048
    externalBudgetMb = 1024
  } else if (totalMb <= 4608) {
    // 4GB 機: OS・GPU・外部メモリの取り分を残す。既定任せ（約4GB）だと
    // システム全体のメモリ圧迫で落ちるため、明示的に下げる
    tier = '4gb'
    heapOldSpaceMb = 1536
    externalBudgetMb = 768
  } else if (totalMb <= 6656) {
    tier = '6gb'
    heapOldSpaceMb = 2560
    externalBudgetMb = 1024
  } else if (totalMb <= 9216) {
    // 8GB 機: 従来は未指定（既定任せ）だった帯域。35% 相当を明示する
    tier = '8gb'
    heapOldSpaceMb = 3328
    externalBudgetMb = 1536
  } else if (totalMb <= 13312) {
    tier = '12gb'
    heapOldSpaceMb = 3840
    externalBudgetMb = 2560
  } else if (totalMb <= 20480) {
    tier = '16gb'
    heapOldSpaceMb = CAGE_OLD_SPACE_MB
    externalBudgetMb = 4096
  } else if (totalMb <= 40960) {
    tier = '32gb'
    heapOldSpaceMb = CAGE_OLD_SPACE_MB
    externalBudgetMb = 8192
  } else {
    tier = '64gb+'
    heapOldSpaceMb = CAGE_OLD_SPACE_MB
    externalBudgetMb = 12288
  }

  const workerCapByRam = totalMb > 0 && totalMb <= 4608 ? 2 : totalMb > 0 && totalMb <= 9216 ? 4 : 8
  return {
    tier,
    totalMb,
    heapOldSpaceMb,
    heapLimitApproxMb: Math.min(4192, heapOldSpaceMb + HEAP_LIMIT_OVERHEAD_MB),
    /** ArrayBuffer / TypedArray / WASM 等、JS ヒープ外に置いてよい目安 */
    externalBudgetMb,
    /** ネイティブキャッシュ（userData 配下）の総容量上限 */
    cacheQuotaMb: totalMb === 0 ? 512 : clamp(Math.floor(totalMb / 16), 256, 4096),
    maxCacheFileMb: 256,
    /** Web Worker の同時数目安（各 Worker は別アイソレート＝別ケージ） */
    suggestedWorkers: clamp(cpus - 2, 2, workerCapByRam),
    jsFlags: `--max-old-space-size=${heapOldSpaceMb}`,
  }
}

/**
 * app.getGPUFeatureStatus() の値からソフトウェア描画への意図しない
 * 移行を検出する。値は 'enabled' / 'disabled_software' /
 * 'disabled_off' / 'unavailable_software' 等の文字列。
 */
function classifyGpuFeatureStatus(status) {
  const s = status && typeof status === 'object' ? status : {}
  const pick = (k) => (typeof s[k] === 'string' ? s[k] : 'unknown')
  const webgl = pick('webgl')
  const compositing = pick('gpu_compositing')
  const raster = pick('rasterization')
  const isSoftware = (v) => v.includes('software')
  const isDisabled = (v) => v.startsWith('disabled') || v.startsWith('unavailable')
  return {
    webgl,
    gpuCompositing: compositing,
    rasterization: raster,
    /** WebGL 自体がソフトウェア描画（SwiftShader 等）に落ちている */
    softwareWebgl: isSoftware(webgl) || isDisabled(webgl),
    /** 合成だけソフトウェア（描画は GPU でもフレームペーシングが崩れる） */
    softwareCompositing: isSoftware(compositing) || isDisabled(compositing),
    hardwareAccelerated: !isSoftware(webgl) && !isDisabled(webgl) && !isSoftware(compositing),
  }
}

/** WebGL の UNMASKED_RENDERER 文字列がソフトウェア描画か */
function isSoftwareRendererName(name) {
  if (typeof name !== 'string') return false
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(name)
}

/**
 * メモリ圧迫レベル。freeRatio は空き RAM 比率、heapRatio は
 * レンダラーの JS ヒープ使用率（used / limit）。取れない値は null。
 * 戻り値: 'normal' | 'warning' | 'critical'
 */
function memoryPressureLevel({ freeRatio = null, heapRatio = null } = {}) {
  let level = 'normal'
  if (typeof heapRatio === 'number' && Number.isFinite(heapRatio)) {
    if (heapRatio >= 0.92) return 'critical'
    if (heapRatio >= 0.8) level = 'warning'
  }
  if (typeof freeRatio === 'number' && Number.isFinite(freeRatio)) {
    if (freeRatio <= 0.03) return 'critical'
    if (freeRatio <= 0.08 && level === 'normal') level = 'warning'
  }
  return level
}

const CACHE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/
const CACHE_EXT_RE = /\.(bin|json|gz|br|wasm|png|jpg|jpeg|webp|ktx2|glb|txt)$/i

/**
 * ネイティブキャッシュのキーを検証する。任意ファイルアクセスを
 * 許さないため、相対パス風でも `..`・絶対パス・区切り文字の
 * 連続・許可外拡張子はすべて弾く。
 */
function isValidCacheKey(key) {
  return (
    typeof key === 'string' &&
    CACHE_KEY_RE.test(key) &&
    CACHE_EXT_RE.test(key) &&
    !key.includes('..') &&
    !key.includes('//') &&
    !key.includes('\\') &&
    !key.endsWith('/')
  )
}

/**
 * HTTP Range ヘッダ（単一範囲のみ）を解釈する。
 * 戻り値: { start, end }（両端含む）/ 'unsatisfiable' / null（Range 無し・不正）
 */
function parseRangeHeader(range, size) {
  if (typeof range !== 'string' || !Number.isFinite(size) || size < 0) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  if (size === 0) return 'unsatisfiable'
  let start
  let end
  if (m[1] === '') {
    // suffix range: 末尾 N バイト
    const n = Number(m[2])
    if (n <= 0) return 'unsatisfiable'
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
    if (start > end || start >= size) return 'unsatisfiable'
  }
  return { start, end }
}

/** IPC 呼び出し元フレームが自アプリ（app://game/ か開発サーバー）か */
function isAllowedSenderUrl(url, devUrl) {
  if (typeof url !== 'string') return false
  if (url.startsWith('app://game/')) return true
  if (devUrl) {
    try {
      return new URL(url).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }
  return false
}

/** 保存したウィンドウ位置が現在の画面内に収まるか検証して正規化する */
function sanitizeWindowBounds(raw, displays) {
  if (!raw || typeof raw !== 'object') return null
  const { x, y, width, height } = raw
  if (![x, y, width, height].every((v) => Number.isFinite(v))) return null
  const w = clamp(Math.round(width), 800, 7680)
  const h = clamp(Math.round(height), 500, 4320)
  const areas = Array.isArray(displays) && displays.length > 0 ? displays : [{ x: 0, y: 0, width: 1920, height: 1080 }]
  // タイトルバーが掴める位置（画面内 80px 以上重なる）でなければ中央寄せに戻す
  const visible = areas.some(
    (a) => x + 80 < a.x + a.width && x + w - 80 > a.x && y >= a.y - 10 && y + 40 < a.y + a.height,
  )
  if (!visible) return { width: w, height: h }
  return { x: Math.round(x), y: Math.round(y), width: w, height: h }
}

module.exports = {
  MB,
  CAGE_OLD_SPACE_MB,
  HEAP_LIMIT_OVERHEAD_MB,
  profileForTotalMemory,
  classifyGpuFeatureStatus,
  isSoftwareRendererName,
  memoryPressureLevel,
  isValidCacheKey,
  parseRangeHeader,
  isAllowedSenderUrl,
  sanitizeWindowBounds,
}
