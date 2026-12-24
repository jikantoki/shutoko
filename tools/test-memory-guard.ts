/**
 * メモリ予算制・プレイ中セッションフラグ・初期画質判定（memoryGuard.ts）の検証。
 *
 * 背景（Issue #1、Android OOM）: 走行中にメモリが膨らんで落ちても
 * 次回が省メモリにならなかった。予算超過で段階劣化すること、
 * 中画質以上では通常時に発動しないこと、セッションフラグの鮮度判定で
 * 古い痕跡・時計ずれを誤検出しないことを確認する。
 *
 * 使い方: node tools/test-memory-guard.ts
 */
import {
  PLAY_SESSION_MAX_AGE_MS,
  budgetLevelFor,
  limitRenderRatio,
  initialQualityFor,
  isAbnormalPlaySession,
  memoryBudgetFor,
  memoryPressure,
  memoryRadiusScale,
  memoryResolutionScale,
  memoryStageFor,
  parsePlaySession,
  isMemoryRelatedAbnormalSession,
  restoredMemoryStage,
  sanitizeMemoryMode,
  streamProfileFor,
} from '../apps/client/src/game/memoryGuard.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const MB = 1024 * 1024
const sample = (heapMb: number | null, geometries = 0, textures = 0, limitMb: number | null = null) => ({
  heapUsedBytes: heapMb === null ? null : heapMb * MB,
  heapLimitBytes: limitMb === null ? null : limitMb * MB,
  geometries,
  textures,
})

// 予算: 画質が上がるほど大きく、中画質以上では通常の常駐量で発動しない
assert(memoryBudgetFor('low', null).heapBytes < memoryBudgetFor('mid', null).heapBytes, '低より中の予算が大きい')
assert(memoryBudgetFor('mid', null).heapBytes < memoryBudgetFor('high', null).heapBytes, '中より高の予算が大きい')
assert(memoryStageFor(memoryPressure(sample(900), memoryBudgetFor('mid', null))) === 0, '中画質・ヒープ900MBでは劣化しない')
assert(memoryStageFor(memoryPressure(sample(3000), memoryBudgetFor('high', null))) === 0, '高画質・ヒープ3GBでは劣化しない（デスクトップ実測域）')
assert(memoryStageFor(memoryPressure(sample(500), memoryBudgetFor('low', null))) === 0, '低画質・ヒープ500MBでは劣化しない')

// 予算超過で段階が上がる
assert(memoryStageFor(memoryPressure(sample(800), memoryBudgetFor('low', null))) === 1, '低画質・予算超過で段階1')
assert(memoryStageFor(memoryPressure(sample(950), memoryBudgetFor('low', null))) === 2, '低画質・さらに超過で段階2')
assert(memoryStageFor(memoryPressure(sample(1100), memoryBudgetFor('low', null))) === 3, '低画質・さらに超過で段階3')
assert(memoryStageFor(memoryPressure(sample(1300), memoryBudgetFor('low', null))) === 4, '低画質・限界域で段階4（再読み込み提案）')

// ジオメトリ／テクスチャ数でも逼迫する（ヒープが取れない環境でも効く）
assert(memoryStageFor(memoryPressure(sample(null, 7000, 0), memoryBudgetFor('low', null))) === 1, 'ヒープ不明でもジオメトリ数で段階1')
// R3: 個数だけでは段階2相当まで（小さいテクスチャの枚数で段階4にしない）。
// ヒープ逼迫の裏付けがあれば個数もそのまま効く
assert(memoryStageFor(memoryPressure(sample(null, 0, 2000), memoryBudgetFor('low', null))) === 2, 'テクスチャ数だけでは段階2まで')
assert(memoryStageFor(memoryPressure(sample(700, 0, 2000), memoryBudgetFor('low', null))) >= 3, 'ヒープ逼迫の裏付けがあれば個数で段階3以上')
assert(memoryPressure(sample(null), memoryBudgetFor('low', null)) === 0, '計測値が無ければ逼迫度0')

// ヒープ上限の78%も予算として効く（上限が小さい端末で先に劣化する）
assert(
  memoryStageFor(memoryPressure(sample(600, 0, 0, 700), memoryBudgetFor('low', null))) >= 1,
  'ヒープ上限700MB・使用600MBでは上限基準で劣化する',
)
assert(
  memoryStageFor(memoryPressure(sample(600, 0, 0, 4400), memoryBudgetFor('low', null))) === 0,
  'ヒープ上限が大きければ画質別予算だけが効く',
)

// deviceMemory が小さい端末では予算が下がる
assert(memoryBudgetFor('mid', 4).heapBytes < memoryBudgetFor('mid', null).heapBytes, '端末4GBでは中画質の予算が下がる')
assert(memoryBudgetFor('low', 2).heapBytes <= 450 * MB, '端末2GBでは低画質の予算が450MB以下')
assert(memoryBudgetFor('high', 8).heapBytes === memoryBudgetFor('high', null).heapBytes, '端末8GB（上限丸め）では高画質の予算を下げない')
assert(memoryBudgetFor('low', 0).heapBytes === memoryBudgetFor('low', null).heapBytes, 'deviceMemory不正値は無視する')

// 段階ごとの倍率（解像度は段階1から、半径は段階2から縮む）
assert(memoryResolutionScale(0) === 1 && memoryResolutionScale(2) === 1 && memoryResolutionScale(4) < 1, '解像度は段階3以上でのみ下がる（R3）')
assert(memoryRadiusScale(1) === 1 && memoryRadiusScale(2) < 1, '段階2で表示半径が縮む')
assert(memoryRadiusScale(4) < memoryRadiusScale(3), '段階4は段階3より半径が狭い')

// カスタム画質の予算段階への寄せ方
assert(budgetLevelFor('custom', { lite: true, buildingRadius: 3000 }, false) === 'low', 'カスタム・軽量シェーダーは低扱い')
assert(budgetLevelFor('custom', { lite: false, buildingRadius: 500 }, false) === 'low', 'カスタム・半径500mは低扱い')
assert(budgetLevelFor('custom', { lite: false, buildingRadius: 1200 }, false) === 'mid', 'カスタム・半径1200mは中扱い')
assert(budgetLevelFor('custom', { lite: false, buildingRadius: 2000 }, false) === 'high', 'カスタム・半径2000mは高扱い')
assert(budgetLevelFor('ultra', { lite: false, buildingRadius: 3000 }, true) === 'low', '省メモリ起動中は低扱い')
assert(budgetLevelFor('custom', { lite: false, buildingRadius: 3000, viewDistance: 4000 }, false) === 'ultra', 'カスタム・最高級半径は最高予算')
assert(budgetLevelFor('mid', { lite: false, buildingRadius: 1200 }, false) === 'mid', 'プリセットはそのまま')

// 初期画質: スマホ・タッチ・低メモリ端末は低、それ以外は中
assert(initialQualityFor({ smartphone: true, touch: false, deviceMemoryGb: 8 }) === 'low', 'スマホは低から')
assert(initialQualityFor({ smartphone: false, touch: true, deviceMemoryGb: 8 }) === 'low', 'タッチ端末は低から')
assert(initialQualityFor({ smartphone: false, touch: false, deviceMemoryGb: 2 }) === 'low', '端末2GBは低から')
assert(initialQualityFor({ smartphone: false, touch: false, deviceMemoryGb: 4 }) === 'mid', '端末4GBは中から（予算制で守る）')
assert(initialQualityFor({ smartphone: false, touch: false, deviceMemoryGb: null }) === 'mid', 'deviceMemory不明のデスクトップは中から')

// セッションフラグの鮮度判定
const now = 1_700_000_000_000
const session = (updatedAt: number) => ({ id: 'x', startedAt: updatedAt - 60000, updatedAt, quality: '低', heapMb: 900, stage: 2 })
assert(isAbnormalPlaySession(session(now - 60000), now) === true, '1分前のフラグは異常終了とみなす')
assert(isAbnormalPlaySession(session(now - PLAY_SESSION_MAX_AGE_MS - 1), now) === false, '24時間超の古いフラグはみなさない')
assert(isAbnormalPlaySession(session(now + 60 * 60 * 1000), now) === false, '未来の時刻（時計ずれ）はみなさない')
assert(isAbnormalPlaySession(null, now) === false, 'フラグが無ければ通常起動')

// フラグの解析（壊れた保存で落ちない）
assert(parsePlaySession(null) === null, 'null は null')
assert(parsePlaySession('壊れたJSON') === null, '壊れたJSONは null')
assert(parsePlaySession(JSON.stringify({ id: 'a' })) === null, '必須項目が無ければ null')
const parsed = parsePlaySession(JSON.stringify(session(now)))
assert(parsed?.id === 'x' && parsed.heapMb === 900 && parsed.stage === 2, '正常なフラグを読み戻せる')

// 連続走行の先読みプロファイル（メモリ上限の打開策）
assert(streamProfileFor({ level: 'low', mode: 'auto', deviceMemoryGb: 8, heapLimitBytes: 8 * 1024 * MB }).tier === 'compact', '低画質は省メモリ先読み')
assert(streamProfileFor({ level: 'mid', mode: 'low', deviceMemoryGb: 8, heapLimitBytes: 8 * 1024 * MB }).tier === 'compact', '省メモリ設定は狭い先読み')
assert(streamProfileFor({ level: 'mid', mode: 'auto', deviceMemoryGb: 4, heapLimitBytes: null }).tier === 'compact', '中画質・端末4GB・上限不明は狭い先読み')
assert(streamProfileFor({ level: 'mid', mode: 'auto', deviceMemoryGb: 8, heapLimitBytes: 2 * 1024 * MB }).tier === 'standard', '中画質の通常環境は標準先読み')
assert(streamProfileFor({ level: 'high', mode: 'auto', deviceMemoryGb: 8, heapLimitBytes: 2 * 1024 * MB }).tier === 'large', '高画質・端末8GB表示は広い先読み（最大にはしない）')
assert(streamProfileFor({ level: 'high', mode: 'high', deviceMemoryGb: 8, heapLimitBytes: 2 * 1024 * MB }).tier === 'large', '多く使う設定でもヒープ上限が小ければ最大にしない')
assert(streamProfileFor({ level: 'ultra', mode: 'high', deviceMemoryGb: 8, heapLimitBytes: 8 * 1024 * MB }).tier === 'xlarge', '多く使う＋最高画質＋大きなヒープ上限は最大先読み')
assert(streamProfileFor({ level: 'ultra', mode: 'high', deviceMemoryGb: 8, heapLimitBytes: 8 * 1024 * MB, stage: 2 }).tier === 'compact', 'メモリ劣化中は先読みを狭める')
assert(streamProfileFor({ level: 'mid', mode: 'high', deviceMemoryGb: 2, heapLimitBytes: 8 * 1024 * MB }).tier === 'compact', '端末2GBは多く使う設定でも狭い先読み')
assert(sanitizeMemoryMode('high') === 'high' && sanitizeMemoryMode('low') === 'low' && sanitizeMemoryMode('x') === 'auto', 'メモリ設定の不正値は自動に戻す')

// R3: 異常終了のメモリ起因判定と復元段階の丸め
assert(!isMemoryRelatedAbnormalSession({ id: 'x', startedAt: 0, updatedAt: 0, quality: '高', heapMb: 1200, stage: 0 }), '通常域の残留フラグはメモリ起因とみなさない')
assert(isMemoryRelatedAbnormalSession({ id: 'x', startedAt: 0, updatedAt: 0, quality: '高', heapMb: 2600, stage: 1 }), '高ヒープ残留はメモリ起因')
assert(isMemoryRelatedAbnormalSession({ id: 'x', startedAt: 0, updatedAt: 0, quality: '高', heapMb: 900, stage: 4 }), '段階4残留はメモリ起因')
assert(restoredMemoryStage(4) === 2 && restoredMemoryStage(1) === 1 && restoredMemoryStage(0) === 0, '復元段階は2まで丸める')

console.log('全て合格')

assert(limitRenderRatio(1, 1920, 1080, 8192) === 1, '通常のフルHDは維持')
assert(limitRenderRatio(2, 4096, 1080, 4096) === 1, '横長の描画先も上限内')
assert(limitRenderRatio(2, 1080, 1920, 8192, 1920 * 1080) === 1, '縦長でも総画素数を制限')
