/**
 * 店舗・街並み改善（docs/muse-street.md）の純粋判定の検証。
 *   node tools/test-muse-street-shop-street.ts
 */
import {
  archetypeOf,
  clampBladeAlong,
  clampSignWidth,
  detailLevel,
  isAlwaysOpen,
  namePlateLayout,
  regionOf,
  safeProtrusion,
  shopStreetProfile,
  STOREFRONT_ARCHETYPES,
  type ShopStreetInput,
} from '../apps/client/src/game/world/shopStreet.ts'
import { chainOf } from '../apps/client/src/game/world/shopChains.ts'
import {
  ALWAYS_OPEN,
  DEFAULT_NON_RESIDENTIAL,
  openFractionAt,
  parseOpeningHours,
} from '../apps/client/src/game/world/openingHours.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`ok: ${name}`)
  else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

const base: ShopStreetInput = {
  k: 3, chain: null, name: 'テスト店', bustle: 0, neighbors: 0,
  roadWidth: 7, form: 'tenant', x: 100, z: 200, roadClearance: 1.2,
}
const prof = (over: Partial<ShopStreetInput>) =>
  shopStreetProfile({ ...base, ...over }, 1.5)

// --- 業態判定（実店舗名→チェーン判定→店先の型） ---
const archCases: [string, number, string][] = [
  ['セブン-イレブン 新宿店', 0, 'convenience'],
  ['ファミリーマート', 0, 'convenience'],
  ['イオン 品川シーサイド店', 1, 'supermarket'],
  ['マツモトキヨシ 池袋店', 4, 'drugstore'],
  ['スターバックス コーヒー', 2, 'cafe'],
  ['マクドナルド', 2, 'fastfood'],
  ['ラーメン二郎 三田本店', 2, 'ramen'],
  ['鳥貴族 新宿店', 2, 'izakaya'],
  ['みずほ銀行 新宿支店', 5, 'bank'],
  ['ビックカメラ 有楽町店', 3, 'electronics'],
  ['アパホテル〈浅草駅前〉', 3, 'hotel'],
  ['イエローハット', 3, 'auto'],
  ['無名の飲食店', 2, 'restaurant'],
  ['無名の小売店', 3, 'retail'],
]
for (const [name, k, expected] of archCases) {
  const got = archetypeOf({ k, chain: chainOf(name, k), name })
  check(`業態 ${name} -> ${expected}`, got === expected, `got ${got} chain=${chainOf(name, k)}`)
}
check('タグでも業態判定できる', archetypeOf({ k: 3, chain: null, name: 'x', tags: 'car_dealer' }) === 'auto')
check('全archetypeにアトラスコマがある', STOREFRONT_ARCHETYPES.length === 18)

// --- 地域判定 ---
check('繁華街', regionOf({ ...base, bustle: 0.8, neighbors: 10 }, 'retail') === 'downtown')
check('商店街', regionOf({ ...base, bustle: 0.15, neighbors: 5 }, 'retail') === 'shopping')
check('オフィス街1階', regionOf({ ...base, bustle: 0.08, neighbors: 2, buildingH: 30 }, 'cafe') === 'office')
check('住宅街', regionOf({ ...base, bustle: 0, neighbors: 0 }, 'retail') === 'residential')
check('郊外ロードサイド', regionOf({ ...base, form: 'roadside', bustle: 0 }, 'fastfood') === 'roadside')
check(
  '工業地帯',
  regionOf({ ...base, bustle: 0, neighbors: 0, footprint: 600, buildingH: 7 }, 'auto') === 'industrial',
)

// --- 店先プロファイルの差別化 ---
const conv = prof({ k: 0, chain: 'seven', name: 'セブン-イレブン' })
const izakaya = prof({ k: 2, chain: 'torikizoku', name: '鳥貴族', bustle: 0.5, neighbors: 8 })
const bank = prof({ k: 5, chain: 'mizuho', name: 'みずほ銀行' })
const hotel = prof({ k: 3, chain: 'apa-hotel', name: 'アパホテル' })
check('コンビニは夜に最も明るい部類', conv.nightBoost >= 1.1, `${conv.nightBoost}`)
check('銀行は夜に控えめでATMの残り灯がある', bank.nightBoost < 0.85 && bank.closedGlow > 0)
check('ホテルは閉店後も入口灯が残る', hotel.closedGlow > bank.closedGlow)
check('居酒屋はのれん・提灯・縦書き袖看板', izakaya.noren && izakaya.lantern && izakaya.bladeVertical)
check('繁華街はポスターが多い', izakaya.posters >= 2, `${izakaya.posters}`)
const officeCafe = prof({ k: 2, chain: 'doutor', name: 'ドトール', bustle: 0.08, neighbors: 2, buildingH: 30 })
check('オフィス街はポスター・メニューを抑える', officeCafe.posters <= 1 && !officeCafe.menuBoard)
check('夜間倍率は白飛び防止の上限内', [conv, izakaya, bank, hotel].every((p) => p.nightBoost <= 1.2))
check('アトラスコマは範囲内', [conv, izakaya, bank, hotel].every((p) => p.cell >= 0 && p.cell < 36))

// 決定的であること（タイル境界・到着順で姿が変わらない）
const again = prof({ k: 0, chain: 'seven', name: 'セブン-イレブン' })
check('同じ店は同じプロファイル', JSON.stringify(conv) === JSON.stringify(again))

// --- 配置ガード ---
check('看板幅は壁長に収まる', clampSignWidth(14, 10) <= 9.4)
check('壁長不明なら従来幅', clampSignWidth(14, undefined) === 14)
check('袖看板位置は壁の内側', clampBladeAlong(6, 10, 8) <= 4.55)
check('車道食い込み店は日よけを縮める', safeProtrusion(1.5, -0.8, 0.55) < 1.5)
check('正常な店は従来寸法', safeProtrusion(1.5, 0.5, 0.55) === 1.5)
check('縮めても最低限は残る', safeProtrusion(1.5, -5, 0.55) === 0.55)
const tight = prof({ k: 2, chain: 'genre-ramen', name: 'ラーメン店', roadClearance: -0.6 })
check('食い込み店はメニューボードを置かない', !tight.menuBoard && tight.awningDepth < 1.5)

// --- 密度LOD ---
check('店が少ないタイルは全部出す', detailLevel(50) === 2)
check('店が多いタイルは密度を落とす', detailLevel(300) === 1 && detailLevel(600) === 0)

// --- 名前プレート ---
const long = namePlateLayout('セブン-イレブン 新宿西口店')
check('長い名前は店名と支店名に分ける', long.main.includes('セブン') && long.sub.includes('店'), JSON.stringify(long))
const paren = namePlateLayout('アパホテル〈浅草駅前〉'.replace('〈', '（').replace('〉', '）'))
check('括弧の支店名も分ける', paren.sub === '浅草駅前', JSON.stringify(paren))
check('短い名前はプレートを狭く', namePlateLayout('松屋').widthRatio < 0.98)

// --- 営業時間（既存判定を維持していることの確認） ---
check('24時間営業の判定', isAlwaysOpen(ALWAYS_OPEN) && !isAlwaysOpen(DEFAULT_NON_RESIDENTIAL))
const parsed = parseOpeningHours('Mo-Su 00:00-24:00')
check('24時間表記の解析と判定', !!parsed && isAlwaysOpen(parsed))
const day = parseOpeningHours('Mo-Su 10:00-20:00')!
check('営業中は開いている', openFractionAt(day, 1, 12 * 60) === 1)
check('閉店後は閉まっている', openFractionAt(day, 1, 23 * 60) === 0)
const closing = openFractionAt(day, 1, 20 * 60 + 6)
check('閉店境界は段階表示（シャッターが下りる途中）', closing > 0 && closing < 1, `${closing}`)

if (failures) {
  console.error(`${failures}件失敗`)
  process.exit(1)
}
console.log('all ok')
