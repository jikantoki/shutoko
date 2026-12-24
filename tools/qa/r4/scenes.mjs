/**
 * 固定シーン比較基盤（R4 Muse44、SATM計画 Phase 0 の軽量版）。
 * 4シーン × 画質4段階。スポーン・時刻・天候・ルート・交通・カメラ・
 * 解像度を固定し、R3 QA ハーネス（tools/qa/r3）のルートを再利用する。
 * 記録項目: スクショ / draw calls / 三角形 / フレームms（生集計）/ ヒープ /
 * 解像度倍率 / 劣化段階。2回測って ±5% 再現（analyze.reproducibility）、
 * リリース候補の回帰は各3回・閾値超えで止める（analyze.thresholdGate）。
 *
 * 画質を下げて・描画半径を狭めて・交通量を減らして・内部解像度を下げて
 * 改善扱いにしない。固定条件を変えたら基準値表を作り直すこと。
 */
export const QUALITIES = ['low', 'mid', 'high', 'ultra']

/** 基準機4種（低=スマホ / 中=内蔵GPU / 高=GTX1080・1080p / 最高=上限検証） */
export const REFERENCE_MACHINES = [
  { id: 'phone', label: 'スマホ（低画質の基準機）', quality: 'low', viewport: '端末実解像度・横向き' },
  { id: 'onboard', label: '内蔵GPU PC（中画質の基準機）', quality: 'mid', viewport: '1920x1080' },
  { id: 'gtx1080', label: 'GTX 1080（高画質の基準機）', quality: 'high', viewport: '1920x1080' },
  { id: 'max', label: '最高画質の上限検証機（実機名を記録）', quality: 'ultra', viewport: '1920x1080' },
]

export const SCENES = [
  {
    id: 'c1-day', label: 'C1昼', route: 'c1', hour: 12, weather: 'clear',
    focus: '首都高本線の描画命令・タイル先読み',
  },
  {
    id: 'bayshore-evening', label: '湾岸夕方', route: 'bayshore', hour: 17, weather: 'clear',
    focus: '夕景・水面・高速域の先読み',
  },
  {
    id: 'tunnel-night', label: 'トンネル夜', route: 'yamate', hour: 22, weather: 'clear',
    focus: 'トンネル照明・露出遷移・夜間発光',
  },
  {
    id: 'surface-day', label: '一般道昼', route: 'urban', hour: 12, weather: 'clear',
    focus: '密集市街地の建物・看板・MOB',
  },
]

/** 全セル共通の固定条件（R3 QA の既定に合わせ、変えたら記録する） */
export const FIXED_CONDITIONS = {
  seed: 20261224,
  traffic: 'regional',
  trafficCount: 1500,
  car: 'kei',
  camera: 'chase（追従）',
  renderScale: 1,
  dpr: 1,
  driveSec: 60,
  /** 比較計測は動的解像度を固定側（fixed）と製品動作（dynamic）を分けて記録する */
  resolutionModes: ['fixed', 'dynamic'],
  regressionRuns: 3,
  comparisonRuns: 2,
  reproducibilityTolerancePct: 5,
}

/** 画質ごとの回帰閾値（docs/graphics.md の目標: 低・中30fps、高・最高60fps） */
export const THRESHOLDS = {
  low: { minAvgFps: 30, minLow1Fps: 20, maxP99Ms: 66.7, maxOver250: 0, minScale: 0.75 },
  mid: { minAvgFps: 30, minLow1Fps: 20, maxP99Ms: 66.7, maxOver250: 0, minScale: 0.75 },
  high: { minAvgFps: 55, minLow1Fps: 35, maxP99Ms: 33.3, maxOver250: 0, minScale: 0.75 },
  ultra: { minAvgFps: 45, minLow1Fps: 25, maxP99Ms: 40, maxOver250: 0, minScale: 0.75 },
}

/** 1セル分の R3 QA 実行コマンド（実機・実GPUで実行する想定） */
export function cellCommand(scene, quality, runs = FIXED_CONDITIONS.comparisonRuns) {
  return [
    'npm run qa:game -- --preset performance',
    `--quality ${quality}`,
    `--routes ${scene.route}`,
    `--hour ${scene.hour} --weather ${scene.weather}`,
    `--viewport ${quality === 'low' ? '1280x720' : '1920x1080'} --dpr 1 --render-scale 1`,
    `--drive-sec ${FIXED_CONDITIONS.driveSec} --runs ${runs} --gpu hardware`,
    `--label r4-${scene.id}-${quality}`,
  ].join(' ')
}

export function matrix() {
  const cells = []
  for (const scene of SCENES) {
    for (const quality of QUALITIES) {
      cells.push({ scene: scene.id, label: scene.label, quality, command: cellCommand(scene, quality) })
    }
  }
  return cells
}
