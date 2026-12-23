/**
 * 緑看板（高速道路式の門型案内標識）の生成条件の検証。
 * 一般道の二又分岐にも立てていたため、制限40km/h の一般道
 * （東部センター通り）に緑色門型案内標識が立っていた
 * （2026-12-24 実画面）。首都高本線の分岐だけに立てる。
 *
 * 使い方: node tools/test-guide-signs.ts
 */
import { isGreenSignFork } from '../apps/client/src/game/world/guideSignFork.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

assert(isGreenSignFork({ kind: 'motorway', link: false }), '首都高本線の分岐には緑看板を立てる')
assert(!isGreenSignFork({ kind: 'motorway', link: true }), 'ランプの分岐には緑看板を立てない')
for (const kind of ['trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified']) {
  assert(!isGreenSignFork({ kind, link: false }), `一般道（${kind}）には門型緑看板を立てない（青看板が担当）`)
}
console.log('all OK')
