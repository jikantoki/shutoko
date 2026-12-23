/**
 * 大型商業施設の系列判定（郊外・田舎地域で増えた系列）の検証。
 * 使い方: node tools/test-large-facilities.ts
 */
import { readFileSync } from 'node:fs'
import {
  coTenantChains,
  largeFacilityChains,
  remapGenericChain,
  splitPerimeterSegments,
} from '../apps/client/src/game/world/largeChain.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const base = { h: 10, poly: [0, 0, 10, 0, 10, 10] }
const cases: [string, string][] = [
  ['ヨークマート', 'yorkmart'],
  ['ヨークフーズ ちはら台店', 'yorkmart'],
  ['ララガーデン川口', 'lalagarden'],
  ['LaLaガーデン春日部', 'lalagarden'],
  ['ライフしらとり台店', 'life'],
  ['オーケーストア', 'okstore'],
  ['サミットストア成城店', 'summit'],
  ['マルエツ', 'maruetsu'],
  ['ヤオコー', 'yaoko'],
  ['西友', 'seiyu'],
  ['ベルクス', 'belx'],
  ['ベルク', 'belc'],
  ['ロピア', 'lopia'],
  ['東急ストア根岸店', 'tokyustore'],
  ['ベイシア', 'beisia'],
  ['三井アウトレットパーク　横浜ベイサイド', 'mitsuioutlet'],
  ['伊勢丹', 'isetan'],
  ['コジマ', 'kojima'],
  ['ジョイフル本田', 'joyfulhonda'],
  ['コメリ', 'komeri'],
  ['無印良品', 'muji'],
  ['ユニクロ', 'uniqlo'],
  ['atré vie', 'atrevi'],
  ['Odakyu OX', 'odakyuox'],
  ['BeL\'X', 'belx'],
]
for (const [name, chain] of cases) {
  const got = remapGenericChain({ ...base, chain: 'generic-mall', name }).chain
  assert(got === chain, `${name} → ${chain}（実際 ${got}）`)
}
// 系列が既に決まっている棟と、代表名で判定できない汎用棟は変えない
assert(remapGenericChain({ ...base, chain: 'aeon', name: 'ライフ' }).chain === 'aeon', '既存系列は変えない')
assert(
  remapGenericChain({ ...base, chain: 'generic-mall', name: 'ノジマ' }).chain === 'generic-mall',
  '複数系列の代表名は汎用のまま',
)
// 生成側パターンとクライアント側パターンが同じ系列集合を持つこと
const gen = readFileSync(new URL('./plateau/large-facilities.ts', import.meta.url), 'utf8')
const tex = readFileSync(new URL('../apps/client/src/game/world/textures.ts', import.meta.url), 'utf8')
for (const [, chain] of cases) {
  assert(gen.includes(`['${chain}',`), `生成側に ${chain} がある`)
  assert(tex.includes(`  ${chain}: [`), `テクスチャに ${chain} がある`)
}

// 複数系列同居棟（面分割）: 名前の「 / 」区切りから系列一覧を復元する
const coCases: [string, string[]][] = [
  ['池袋西武百貨店 / ヨドバシカメラ', ['seibu', 'yodobashi']],
  ['ビックカメラ / 小田急百貨店', ['bic', 'odakyu']],
  ['イトーヨーカドー / ノジマ', ['yokado', 'nojima']],
  ['イオンスタイル / コジマ×ビックカメラ / ニトリデコホーム / ギーゴ', ['aeon', 'bic', 'nitori', 'gigo']],
  // 他系列名を含む店名でも先に判定する系列を取り違えない
  ['コジマ×ビックカメラニトリホームズ宮原店 / ニトリホームズ', ['bic', 'nitori']],
  ['ヤマダデンキ / MEGAドン・キホーテ', ['yamada', 'donki']],
  ['阪急メンズ東京 / ルミネ有楽町', ['hankyu', 'lumine']],
  ['北千住マルイ / ノジマ', ['marui', 'nojima']],
]
for (const [name, chains] of coCases) {
  const got = coTenantChains(name)
  assert(JSON.stringify(got) === JSON.stringify(chains), `${name} → ${chains}（実際 ${got}）`)
  // 同居棟は単独振り替えせず、面分割の系列一覧として返す
  const b = remapGenericChain({ ...base, chain: 'generic-mall', name })
  assert(b.chain === 'generic-mall', `${name} は単独系列に振り替えない`)
  assert(
    JSON.stringify(largeFacilityChains(b)) === JSON.stringify(chains),
    `${name} の面分割系列が ${chains}`,
  )
}
// 生成側が焼き込んだ chains を優先する
assert(
  JSON.stringify(
    largeFacilityChains({ chain: 'generic-mall', name: '何か', chains: ['aeon', 'nojima'] }),
  ) === JSON.stringify(['aeon', 'nojima']),
  '焼き込み chains を優先する',
)
// 単独名・系列不明は面分割しない
assert(coTenantChains('イトーヨーカドー').length === 0, '単独名は面分割しない')
assert(
  JSON.stringify(largeFacilityChains({ chain: 'generic-mall', name: '生鮮市場' })) ===
    JSON.stringify(['generic-mall']),
  '系列不明の汎用は汎用のまま',
)

// 面分割: 周長を等分し、辺を境界で切って系列ごとに割り当てる
{
  const pieces = splitPerimeterSegments([100, 50, 100, 50], 3)
  const totals = [0, 0, 0]
  for (const p of pieces) totals[p.chainIndex] += p.to - p.from
  assert(totals.every((t) => Math.abs(t - 100) < 1e-6), `面分割が等分（${totals}）`)
  assert(pieces.every((p) => p.to > p.from), '面分割の各部分に長さがある')
  const single = splitPerimeterSegments([10, 20], 1)
  assert(single.length === 2 && single.every((p) => p.chainIndex === 0), '単独系列は分割しない')
}

// 施設固有の複合ビル・モール25棟は1棟ずつ専用デザインへ振り替える
const facilityCases: [string, string][] = [
  ['Daiwa渋谷スクエア', 'daiwa-shibuya'],
  ['ハリウッドビューティプラザ', 'hollywood-plaza'],
  ['プレミア ヨコハマ', 'premier-yokohama'],
  ['ライオンズプラザ久が原', 'lionsplaza-kugahara'],
  ['豊洲プライムスクエア', 'toyosu-prime'],
  ['木挽町広場', 'kobikicho'],
  ['NEWしんばしビル', 'new-shinbashi'],
  ['キュープラザ原宿', 'qplaza-harajuku'],
  ['プチモールふたつぎ', 'petitmall-futatsugi'],
  ['プラザなかやま', 'plaza-nakayama'],
  ['虎ノ門ヒルズ森タワー', 'toranomon-hills'],
  ['Daiwa麻布テラス', 'daiwa-azabu'],
  ['eモール', 'emall'],
  ['my', 'my-building'],
  ['TEKKO avenue', 'tekko'],
  ['THE PRIME', 'the-prime'],
  ['TOCビル', 'toc'],
  ['アイランドモール', 'islandmall'],
  ['ガーデン エアテラス', 'garden-air'],
  ['スカイプラザ赤坂', 'skyplaza-akasaka'],
  ['フォレスト テラス 明治神宮', 'forestterrace'],
  ['ハウスクエア横浜', 'housquare-yokohama'],
  ['パルテ青葉台', 'palte-aobadai'],
  ['横浜イーストスクエア', 'yokohama-east'],
  ['船橋スクエア21ビル', 'funabashi-square21'],
]
for (const [name, chain] of facilityCases) {
  const got = remapGenericChain({ ...base, chain: 'generic-mall', name }).chain
  assert(got === chain, `${name} → ${chain}（実際 ${got}）`)
  assert(gen.includes(`['${chain}',`), `生成側に ${chain} がある`)
  assert(tex.includes(`'${chain}': [`) || tex.includes(`  ${chain}: [`), `テクスチャに ${chain} がある`)
}
// 同居棟の系列デザインが全部あること
for (const [, chains] of coCases) {
  for (const chain of chains) {
    assert(tex.includes(`  ${chain}: [`), `同居系列のテクスチャに ${chain} がある`)
  }
}
console.log('全件合格')
