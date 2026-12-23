/**
 * 出店形態判定（都市部テナント型/郊外ロードサイド型）と
 * 新規チェーン判定（快活CLUB・カラオケ・ラーメン/居酒屋等）の検証。
 *   node tools/test-shop-form.ts
 */
import { chainRoadsideAffinity, classifyShopForm } from '../apps/client/src/game/world/shopForm.ts'
import { chainOf } from '../apps/client/src/game/world/shopChains.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`ok: ${name}`)
  } else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

// 木更津のマクドナルド型: 郊外・幹線沿い・孤立・にぎやかさ0・壁が長い低層
const suburbanMcD = classifyShopForm({
  frontW: 5.5, styleW: 5.5, edgeLen: 22, buildingH: 6, footprint: 420,
  bustle: 0, neighbors: 0, roadWidth: 14, affinity: true,
})
check('郊外マクドナルドはロードサイド型', suburbanMcD.form === 'roadside', JSON.stringify(suburbanMcD))
check('ロードサイド型の看板は建物幅に広がる', suburbanMcD.signW > 15, `${suburbanMcD.signW}`)
check('ロードサイド型はポール看板あり', suburbanMcD.poleSign)

// 旧frontsデータ（建物規模なし）でも郊外の孤立した幹線沿いはロードサイド型
const legacyMcD = classifyShopForm({
  frontW: 5.5, styleW: 5.5, bustle: 0, neighbors: 0, roadWidth: 14, affinity: true,
})
check('旧データでも郊外幹線沿いはロードサイド型', legacyMcD.form === 'roadside', JSON.stringify(legacyMcD))
check('旧データの看板幅は標準の2.4倍まで', legacyMcD.signW <= 15 && legacyMcD.signW > 10, `${legacyMcD.signW}`)

// 都心の雑居ビル1階テナント: 高層・繁華街・密集・細い道
const urbanTenant = classifyShopForm({
  frontW: 5.5, styleW: 5.5, edgeLen: 20, buildingH: 30, footprint: 400,
  bustle: 0.8, neighbors: 8, roadWidth: 6, affinity: true,
})
check('都心テナントはテナント型のまま', urbanTenant.form === 'tenant', JSON.stringify(urbanTenant))
check('テナント型の寸法は従来どおり', urbanTenant.signW === 5.5 && urbanTenant.signH === 1.15 && !urbanTenant.poleSign)

// 駅前の小規模店舗: 壁が短く店先幅が切り詰められている
const smallShop = classifyShopForm({
  frontW: 3.2, styleW: 5.5, edgeLen: 3.5, buildingH: 9, footprint: 40,
  bustle: 0.2, neighbors: 4, roadWidth: 7, affinity: false,
})
check('小規模店舗はテナント型', smallShop.form === 'tenant', JSON.stringify(smallShop))

// 郊外のコンビニ（建物丸ごと）vs 都心のコンビニ（ビル1階）
const suburbanConv = classifyShopForm({
  frontW: 8, styleW: 8, edgeLen: 18, buildingH: 5, footprint: 300,
  bustle: 0, neighbors: 1, roadWidth: 12, affinity: chainRoadsideAffinity('seven', 0),
})
check('郊外コンビニはロードサイド型', suburbanConv.form === 'roadside', JSON.stringify(suburbanConv))
const urbanConv = classifyShopForm({
  frontW: 8, styleW: 8, edgeLen: 12, buildingH: 25, footprint: 350,
  bustle: 0.6, neighbors: 7, roadWidth: 9, affinity: chainRoadsideAffinity('seven', 0),
})
check('都心コンビニはテナント型', urbanConv.form === 'tenant', JSON.stringify(urbanConv))

// 業態の傾向: 銀行は寄せない、ラーメン/居酒屋/カラオケは寄せる
check('銀行はロードサイド傾向なし', !chainRoadsideAffinity('mizuho', 5))
check('ラーメン業種はロードサイド傾向あり', chainRoadsideAffinity('genre-ramen', 2))
check('居酒屋業種はロードサイド傾向あり', chainRoadsideAffinity('genre-izakaya', 2))
check('カラオケ業種はロードサイド傾向あり', chainRoadsideAffinity('genre-karaoke', 3))
check('チェーン無しパチンコはロードサイド傾向あり', chainRoadsideAffinity(null, 7))
check('チェーン無し小売はロードサイド傾向なし', !chainRoadsideAffinity(null, 3))

// 新規チェーン判定
const cases: [string, string][] = [
  ['快活CLUB 木更津店', 'kaikatsu-club'],
  ['自遊空間 新宿店', 'jiyu-kukan'],
  ['DiCE 池袋店', 'dice-netcafe'],
  ['アパホテル〈浅草駅前〉', 'apa-hotel'],
  ['APAホテル', 'apa-hotel'],
  ['東横INN 東京駅八重洲北口', 'toyoko-inn'],
  ['トー横イン', 'toyoko-inn'],
  ['AOKI 木更津店', 'aoki'],
  ['カラオケまねきねこ 川口店', 'manekineko'],
  ['カラオケ ビッグエコー 新宿店', 'big-echo'],
  ['カラオケ館 渋谷店', 'karaoke-kan'],
  ['コート・ダジュール 横浜店', 'cote-dazur'],
  ['カラオケ歌広場 池袋店', 'utahiroba'],
  ['カラオケBanBan 船橋店', 'karaoke-banban'],
  ['カラオケの鉄人 新宿店', 'karaoke-tetsujin'],
  ['ラーメン山岡家 木更津店', 'yamaokaya'],
  ['幸楽苑 千葉店', 'korakuen'],
  ['来来亭 川口店', 'rairaitei'],
  ['町田商店 横浜店', 'machida-shoten'],
  ['横浜家系ラーメン 魂心家', 'konshinya'],
  ['ラーメンショップ 牛久結束店', 'ramen-shop'],
  ['蒙古タンメン中本 柏店', 'mouko-tanmen'],
  ['ラーメン豚山 大塚店', 'butayama'],
  ['丸源ラーメン 木更津店', 'marugen-ramen'],
  ['麺場 田所商店 千葉店', 'tadokoro-shoten'],
  ['横浜家系ラーメン 武蔵家', 'iekei-ramen'],
  ['ミライザカ 池袋店', 'miraizaka'],
  ['三代目鳥メロ 新宿店', 'torimero'],
  ['千年の宴 川口店', 'sennen-no-utage'],
  ['新時代 伝串 池袋店', 'shinjidai'],
  ['肉汁餃子のダンダダン 柏店', 'dandadan'],
  ['晩杯屋 新宿店', 'banpaiya'],
  ['和民 池袋店', 'watami'],
  ['鳥良 商店', 'toriyoshi'],
]
for (const [name, want] of cases) {
  check(`チェーン判定 ${name}`, chainOf(name) === want, `${chainOf(name)}`)
}
// 似た名前の別物を拾わない
check('扇屋（備長でない）は拾わない', chainOf('扇屋') !== 'ogiya')
check('秋吉商店は拾わない', chainOf('秋吉商店') !== 'akikichi')
check('青葉（中華そばでない）は拾わない', chainOf('青葉') !== 'aoba-ramen')

if (failures) {
  console.error(`${failures}件失敗`)
  process.exit(1)
}
console.log('全件合格')
