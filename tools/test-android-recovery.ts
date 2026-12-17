/**
 * Android レンダラ異常終了からの省メモリ復帰（apps/client/src/androidRecovery.ts）の検証。
 * MainActivity（patch-android.mjs 注入）が SharedPreferences に残すフラグを
 * Web 側が既存の省メモリ起動チェックポイントへ書き換える部分を、合成入力で確認する。
 *
 * 使い方: node tools/test-android-recovery.ts
 */
import {
  LOADING_CHECKPOINT_KEY,
  applyAndroidRendererRecovery,
  checkpointForRendererGone,
  parseRendererGoneFlag,
} from '../apps/client/src/androidRecovery.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// フラグの読み取り（MainActivity が書く JSON 形式）
const flag = parseRendererGoneFlag('{"didCrash":false,"at":1766000000000,"count":2,"reason":"rendererGone"}')
assert(!!flag && !flag.didCrash && flag.count === 2 && flag.reason === 'rendererGone',
  'レンダラ異常終了フラグ（メモリ不足で終了）を読める')
const trim = parseRendererGoneFlag('{"didCrash":false,"at":1766000000000,"count":1,"reason":"trimMemory"}')
assert(!!trim && trim.reason === 'trimMemory', 'メモリ逼迫フラグを読める')
assert(parseRendererGoneFlag('') === null, 'フラグ無し（空文字）は null')
assert(parseRendererGoneFlag(undefined) === null, 'フラグ無し（undefined）は null')
assert(parseRendererGoneFlag('not json') === null, '壊れたフラグは null（通常起動に落とす）')
assert(parseRendererGoneFlag('{"didCrash":true}') === null, 'at の無いフラグは null')

// チェックポイント変換（Game.start が percent / label を表示する既存形式）
const cp = checkpointForRendererGone(flag!)
assert(cp.stage === 'rendererGone' && cp.percent === 100 && cp.label.includes('省メモリ'),
  `チェックポイント形式になる（${JSON.stringify(cp)}）`)
const cpCrash = checkpointForRendererGone({ didCrash: true, at: 1, count: 1, reason: 'rendererGone' })
assert(cpCrash.label.includes('異常終了'), 'クラッシュ時は異常終了と表示する')
const cpTrim = checkpointForRendererGone(trim!)
assert(cpTrim.stage === 'trimMemory' && cpTrim.label.includes('メモリ不足'), 'メモリ逼迫時はその旨を表示する')

// 適用: フラグが有ればチェックポイントへ書き、無ければ何もしない
function fakeStorage() {
  const map = new Map<string, string>()
  return { map, setItem: (k: string, v: string) => void map.set(k, v) }
}
{
  const storage = fakeStorage()
  const bridge = { consumeRendererGoneFlag: () => '{"didCrash":false,"at":1766000000000,"count":1,"reason":"rendererGone"}' }
  assert(applyAndroidRendererRecovery(bridge, storage), 'フラグ有りで適用される')
  const written = JSON.parse(storage.map.get(LOADING_CHECKPOINT_KEY) ?? '{}') as { stage?: string }
  assert(written.stage === 'rendererGone', `既存キー ${LOADING_CHECKPOINT_KEY} へ書く`)
}
{
  const storage = fakeStorage()
  const bridge = { consumeRendererGoneFlag: () => '' }
  assert(!applyAndroidRendererRecovery(bridge, storage) && storage.map.size === 0,
    'フラグ無しでは何も書かない（通常起動）')
}
{
  const storage = fakeStorage()
  assert(!applyAndroidRendererRecovery(undefined, storage) && storage.map.size === 0,
    'ネイティブでない環境（ブラウザ・Electron）では何もしない')
}
{
  const storage = fakeStorage()
  const bridge = {
    consumeRendererGoneFlag: () => {
      throw new Error('bridge gone')
    },
  }
  assert(!applyAndroidRendererRecovery(bridge, storage), 'ブリッジが例外でも通常起動に落とす')
}
{
  const bridge = { consumeRendererGoneFlag: () => '{"didCrash":true,"at":1,"count":1,"reason":"rendererGone"}' }
  const storage = {
    setItem: () => {
      throw new Error('quota')
    },
  }
  assert(!applyAndroidRendererRecovery(bridge, storage), 'localStorage へ書けなくても例外にしない')
}

console.log('全て合格')
