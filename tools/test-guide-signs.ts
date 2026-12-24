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
import {
  entranceArrow,
  entranceBaseName,
  entranceText,
  entranceTitle,
  isEntranceApproach,
  isEntranceRamp,
} from '../apps/client/src/game/world/guideSignEntrance.ts'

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
// 入口案内: 入口ランプと一般道進入方向だけを対象にする
assert(isEntranceRamp({ kind: 'motorway', link: true }), '入口ランプ候補は motorway_link')
assert(!isEntranceRamp({ kind: 'motorway', link: false }), '本線は入口ランプ候補にしない')
assert(isEntranceApproach({ kind: 'primary', link: false }), '一般道は入口への進入方向')
assert(isEntranceApproach({ kind: 'primary', link: true }), '一般道の連絡路も入口への進入方向')
assert(!isEntranceApproach({ kind: 'service', link: false }), '施設内の道には入口案内を出さない')
assert(!isEntranceApproach({ kind: 'motorway', link: true }), 'ランプ自体には入口案内を出さない')
assert(entranceArrow(-0.8) === 'left', '左へ分かれる入口は左矢印')
assert(entranceArrow(0.1) === 'up', '直進する入口は上矢印')
assert(entranceArrow(0.8) === 'right', '右へ分かれる入口は右矢印')
assert(entranceArrow(3.0) === null, 'Uターン方向の入口は案内しない')
assert(entranceBaseName('芝公園入口') === '芝公園', '入口名から地名を取り出す')
assert(entranceBaseName('飯田橋出入口') === '飯田橋', '出入口名から地名を取り出す')
const entrance = entranceText({
  junctionName: '芝公園入口',
  rampDest: '羽田・横浜方面',
  mainName: '首都高速1号羽田線',
  mainRef: '1',
})
assert(
  entrance.name === '芝公園' && entrance.route === '1号羽田線' && entrance.ref === '1' &&
    entrance.dest === '羽田・横浜方面' && entrance.header === '首都高速入口',
  '入口名・路線・方面・見出しをデータから作る',
)
assert(entranceTitle(entrance) === '芝公園入口', '入口名がある場合は○○入口と出す')
const unnamed = entranceText({ mainName: '首都高速都心環状線', mainRef: 'C1' })
assert(unnamed.name === '' && entranceTitle(unnamed) === '都心環状線入口', '入口名が無ければ路線名で案内し地名を捏造しない')
const generic = entranceText({ mainName: '東名高速道路', mainRef: 'E1', rampDest: '名古屋' })
assert(generic.header === '高速入口' && generic.dest === '名古屋方面', '首都高以外は高速入口として方面を補う')
console.log('all OK')
