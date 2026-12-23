/**
 * チェーン店・ショッピングモールの抜け漏れ監査（2026-12-24）の検証。
 *   node tools/test-chain-audit.ts
 * 実データ（shops 159,621件・facilities 153,123件・large 2,339棟）で
 * 専用看板が無く件数の多かった系列を追加した分と、表記ゆれで
 * 判定から漏れていた既存系列（MEGAドン・キホーテ等）を確認する。
 */
import { readFileSync } from 'node:fs'
import { chainOf } from '../apps/client/src/game/world/shopChains.ts'
import { chainRoadsideAffinity } from '../apps/client/src/game/world/shopForm.ts'
import { remapGenericChain } from '../apps/client/src/game/world/largeChain.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`ok: ${name}`)
  else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

const cases: [string, string][] = [
  // 実データ上位の未対応チェーン
  ['クリエイトSD', 'create-sd'],
  ['クリエイト薬局', 'create-sd'],
  ['ワークマン 木更津店', 'workman'],
  ['横浜銀行 藤棚支店', 'yokohama-bank'],
  ['西松屋チェーン', 'nishimatsuya'],
  ['はま寿司 川口前川店', 'hamasushi'],
  ['眼鏡市場 青梅店', 'megane-ichiba'],
  ['ハードオフ', 'hardoff'],
  ['オフハウス ベルクスモール浦和南店', 'offhouse'],
  ['いなげやina21', 'inageya'],
  ['ヤオコー横浜天神橋店', 'yaoko'],
  ['夢庵', 'yumean'],
  ['安楽亭', 'anrakutei'],
  ['千葉銀行蘇我支店', 'chiba-bank'],
  ['ノジマ 西友鶴見店', 'nojima'],
  ['シャトレーゼ', 'chateraise'],
  ['さくら薬局', 'sakura-pharmacy'],
  ['しゃぶ葉', 'shabuyo'],
  ['ウェルパーク', 'welpark'],
  ['DCMホーマックさいたま蓮沼店', 'dcm'],
  ['イトーヨーカドー食品館', 'yokado'],
  ['イエローハット', 'yellowhat'],
  ['オートバックス', 'autobacs'],
  ['ベルク', 'belc'],
  ['スーパーベルクス', 'belx'],
  ['ピザーラ', 'pizza-la'],
  ['焼肉きんぐ', 'yakiniku-king'],
  ['アコレ', 'acolle'],
  ['ケーズデンキ草加店', 'ks-denki'],
  ['カメラのキタムラ', 'kitamura'],
  ['銚子丸', 'choshimaru'],
  ['京葉銀行', 'keiyo-bank'],
  ['コナカ川崎本店', 'konaka'],
  ['ハックドラッグ横浜根岸店', 'hack-drug'],
  ['かっぱ寿司', 'kappasushi'],
  ['山田うどん食堂', 'yamada-udon'],
  ['ぎょうざの満洲', 'gyoza-manshu'],
  ['からやま', 'karayama'],
  ['ステーキガスト', 'steak-gusto'],
  ['ビッグボーイ', 'bigboy'],
  ['道とん堀', 'michitonbori'],
  ['がってん寿司', 'gattensushi'],
  ['華屋与兵衛', 'hanaya-yohei'],
  ['朝日信用金庫', 'asahi-shinkin'],
  ['JAバンク', 'ja-bank'],
  ['マンマチャオ', 'mammachao'],
  ['小僧寿し', 'kozo-sushi'],
  ['HAC', 'hac-drug'],
  ['テルル', 'teruru'],
  ['コバック', 'kobac'],
  ['ツツミ', 'tsutsumi'],
  ['ロイヤルホームセンター', 'royal-home'],
  ['生鮮市場TOP', 'seisen-top'],
  ['高倉町珈琲', 'takakuramachi-coffee'],
  ['ゾフ', 'zoff'],
  // 施設データ側のチェーン（ジム・レンタカー・不動産・塾）
  ['エニタイムフィットネス', 'anytime-fitness'],
  ['chocoZAP', 'chocozap'],
  ['ニッポンレンタカー', 'nippon-rentacar'],
  ['トヨタレンタカー', 'toyota-rentacar'],
  ['ピタットハウス', 'pitat-house'],
  ['アパマンショップ', 'apaman-shop'],
  ['KUMON', 'kumon'],
  ['明光義塾', 'meiko-gijuku'],
  ['ほけんの窓口', 'hoken-no-madoguchi'],
  ['ヤマト運輸', 'yamato'],
  ['佐川急便', 'sagawa'],
  ['ラウンドワン', 'round1'],
  // 表記ゆれで漏れていた既存系列（空白除去後に一致しない形だったもの）
  ['MEGAドン・キホーテ武蔵浦和店', 'donki'],
  ['ヤマダ電機 大和店', 'yamada-denki'],
  ['Pepper Lunch', 'pepper-lunch'],
  ["BECK'S COFFEE SHOP", 'becks'],
  ['7-Eleven', 'seven'],
  ['Pizza Hut', 'pizza-hut'],
  ['串かつでんがな', 'dengana'],
]
for (const [name, chain] of cases) {
  check(`チェーン判定 ${name}`, chainOf(name) === chain, `${chainOf(name)}`)
}
// 似た名前の別店舗・一般名詞は拾わない
check('西松屋は松屋にしない', chainOf('西松屋') !== 'matsuya')
check('さくら水産はさくら薬局にしない', chainOf('さくら水産') === 'sakura-suisan')
check('ノジマ薬局はノジマにしない', chainOf('ノジマ薬局') !== 'nojima')
check('サンキューカットはサンキにしない', chainOf('サンキューカット') !== 'sanki')
check('ベルクスはベルクにしない', chainOf('ベルクス') === 'belx')
check('コインランドリー単独は専用チェーンにしない', chainOf('コインランドリー', 3) === 'genre-cleaning')
check('トヨタ単独は専用チェーンにしない（ディーラー名は見送り）', chainOf('トヨタ', 3) === null)
// ロードサイド傾向（郊外で建物丸ごと店舗が多い系列）
check('はま寿司はロードサイド傾向あり', chainRoadsideAffinity('hamasushi', 2))
check('ワークマンはロードサイド傾向あり', chainRoadsideAffinity('workman', 3))
check('横浜銀行はロードサイド傾向なし', !chainRoadsideAffinity('yokohama-bank', 5))
check('クリエイトSDはロードサイド傾向なし', !chainRoadsideAffinity('create-sd', 4))

// 大型施設: 汎用177棟のうち単独名で分かるものを系列外装へ振り替える
const largeCases: [string, string][] = [
  ['ジャパンミート卸売市場', 'japanmeat'],
  ['ビッグヨーサン', 'bigyosan'],
  ['リブレ京成 アルビス前原店', 'librekeisei'],
  ['横浜ベイクォーター', 'bayquarter'],
  ['ランドマークプラザ', 'landmarkplaza'],
  ['浅草ROX', 'asakusarox'],
  ['吉池', 'yoshikei'],
  ['青葉台東急スクエア North-1', 'tokyusquare'],
  ['ジョーシン', 'joshin'],
  ['スーパーバリュー', 'supervalue'],
  ['まいばすけっと', 'maibasket'],
  ['ビバモール', 'vivamall'],
  ['フレスポ稲毛', 'frespo'],
  ['AEON', 'aeon'],
  ['イオン横浜新吉田店', 'aeon'],
  ['MEGAドンキUNY', 'donki'],
  ['コモデティイイダ', 'comodi'],
  ['LUMINE荻窪店', 'lumine'],
  ['MONA新浦安', 'mona'],
  ['Santoku', 'santoku'],
  ['コープ市川', 'coop'],
  ['スーパーベルクス', 'belx'],
  ['CIAL横浜ANNEX', 'cial'],
  ['髙島屋', 'takashimaya'],
  ['丸広百貨店', 'maruhiro'],
]
for (const [name, chain] of largeCases) {
  const got = remapGenericChain({ chain: 'generic-mall', name }).chain
  check(`大型施設 ${name} → ${chain}`, got === chain, got)
}
// 複数系列が主張する棟は代表名だけでは判定できないため汎用のまま
check(
  '複数系列の棟は汎用のまま',
  remapGenericChain({ chain: 'generic-mall', name: 'イトーヨーカドー / ノジマ' }).chain === 'generic-mall',
)

// 判定パターンの全系列に看板デザインがあること（IDだけ看板に出る事故の防止）
const chainsSrc = readFileSync(new URL('../apps/client/src/game/world/shopChains.ts', import.meta.url), 'utf8')
const texSrc = readFileSync(new URL('../apps/client/src/game/world/textures.ts', import.meta.url), 'utf8')
const patternIds = [...chainsSrc.matchAll(/, '([a-z0-9-]+)'\],/g)].map((m) => m[1])
const missing = [...new Set(patternIds)].filter(
  (id) =>
    !texSrc.includes(`'${id}': [`) &&
    !texSrc.includes(`  ${id}: {`) &&
    !texSrc.includes(`  "${id}": {`) &&
    !texSrc.includes(`chain === '${id}'`) &&
    id !== 'ministop', // コンビニ7系列は chainSignTexture の分岐で描く（ミニストップは末尾の else）
)
check('全チェーンに看板デザインがある', missing.length === 0, missing.join(','))
// 大型施設の振り替え先に外装デザインと生成側パターンがあること
const largeSrc = readFileSync(new URL('../apps/client/src/game/world/largeChain.ts', import.meta.url), 'utf8')
const genSrc = readFileSync(new URL('./plateau/large-facilities.ts', import.meta.url), 'utf8')
const largeIds = [...largeSrc.matchAll(/\['([a-z0-9-]+)', \//g)].map((m) => m[1])
const largeMissing = [...new Set(largeIds)].filter(
  (id) => !texSrc.includes(`  ${id}: [`) && !texSrc.includes(`  '${id}': [`),
)
check('大型施設の振り替え先に外装デザインがある', largeMissing.length === 0, largeMissing.join(','))
const genMissing = [...new Set(largeIds)].filter((id) => !genSrc.includes(`['${id}',`))
check('生成側にも大型施設パターンがある', genMissing.length === 0, genMissing.join(','))

if (failures) {
  console.error(`${failures}件不合格`)
  process.exit(1)
}
console.log('全件合格')
