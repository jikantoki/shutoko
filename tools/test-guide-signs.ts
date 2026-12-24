/**
 * 緑看板（高速道路式の門型案内標識）の生成条件の検証。
 * 一般道の二又分岐にも立てていたため、制限40km/h の一般道
 * （東部センター通り）に緑色門型案内標識が立っていた
 * （2026-12-24 実画面）。首都高本線の分岐だけに立てる。
 *
 * 使い方: node tools/test-guide-signs.ts
 */
import {
  exitGuidableFromAny,
  isAlwaysTurnBanned,
  isGreenSignFork,
  isRestAreaName,
  prefRouteLabel,
  selectGreenForkOuts,
} from '../apps/client/src/game/world/guideSignFork.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

assert(isGreenSignFork({ kind: 'motorway', link: false }), '首都高本線の分岐には緑看板を立てる')
assert(!isGreenSignFork({ kind: 'motorway', link: true }), 'ランプの分岐には緑看板を立てない')
for (const kind of ['trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified']) {
  assert(!isGreenSignFork({ kind, link: false }), `一般道（${kind}）には門型緑看板を立てない（青看板が担当）`)
}
// 都道府県道標識は所在地の都道府県に合わせる
assert(JSON.stringify(prefRouteLabel('埼玉県')) === JSON.stringify({ top: '県道', bottom: '埼玉' }), '埼玉は県道・埼玉')
assert(JSON.stringify(prefRouteLabel('東京都')) === JSON.stringify({ top: '都道', bottom: '東京' }), '東京は都道・東京')
assert(JSON.stringify(prefRouteLabel('神奈川県')) === JSON.stringify({ top: '県道', bottom: '神奈川' }), '神奈川は県道・神奈川')
assert(JSON.stringify(prefRouteLabel('千葉県')) === JSON.stringify({ top: '県道', bottom: '千葉' }), '千葉は県道・千葉')
// PA・SA は出口ではなく休憩施設として案内する（「出口 EXIT」にしない）
for (const name of [
  '幕張PA（下り）',
  '幕張ＰＡ（下り）',
  '守谷SA（上り）',
  '海ほたるPA',
  '辰巳第一PA',
  '大黒PA入口',
  '幕張パーキングエリア',
  '蓮田サービスエリア',
  'Makuhari PA',
]) {
  assert(isRestAreaName(name), `休憩施設と判定する: ${name}`)
}
for (const name of ['飯田橋出口', '宮野木JCT', '幕張IC', '千葉方面', 'SAPA', '']) {
  assert(!isRestAreaName(name), `休憩施設と判定しない: ${name || '(空)'}`)
}
// 青看板は常時禁止の方向を案内しない（時間帯規制は除外しない）
assert(isAlwaysTurnBanned([{ to: 5 }], 5), '常時禁止を検出する')
assert(!isAlwaysTurnBanned([{ to: 5, t: [7, 9] }], 5), '時間帯規制は常時禁止にしない')
assert(!exitGuidableFromAny([[{ to: 5 }]], 5), '全進入から常時禁止なら案内しない')
assert(exitGuidableFromAny([[{ to: 5 }], []], 5), 'どれかの進入から行ければ案内する')
assert(!exitGuidableFromAny([], 5), '進入エッジが無ければ案内しない')
// 3分岐以上でも緑看板を出す（本線の続き＋最も分かれる分岐）
const main = { name: '3号渋谷線', ref: '3' }
const outs = [
  { id: 'main', link: false, lanes: 2, name: '3号渋谷線', ref: '3', side: 2 },
  { id: 'exit', link: true, lanes: 1, name: '', ref: '', side: 45 },
  { id: 'jct', link: false, lanes: 2, name: '中央環状線', ref: 'C2', side: -60 },
]
const picked = selectGreenForkOuts(outs, main)
assert(!!picked && picked[0].id === 'main' && picked[1].id === 'jct', '3分岐は本線の続きと最大分岐を選ぶ')
assert(selectGreenForkOuts(outs.slice(0, 2), main)?.length === 2, '2分岐はそのまま')
assert(selectGreenForkOuts(outs.slice(0, 1), main) === null, '1方向は分岐でない')
console.log('all OK')
