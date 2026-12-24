/**
 * 店先の「街並み」判定（three.js 非依存の純粋関数。検証は
 * tools/test-muse-street-shop-street.ts）。
 *
 * 既存の店看板（Shops.ts）は看板帯＋日よけ＋一律のガラス板で、
 * コンビニも居酒屋も銀行も足元が同じに見えた。ここでは実店舗データ
 * （大分類 k・チェーン/業種判定 chain・店名・タグ）と立地
 * （にぎやかさ bustle・周囲の店数・前面道路幅・建物規模・出店形態）
 * から、店先の型（archetype）と地域の型（region）を決める。
 * 位置・業態そのものは変えない。見た目の差別化だけに使う。
 *
 * 決定的であること: 同じ店はタイル境界や到着順によらず同じ型・
 * 同じバリアントになる（座標を丸めたハッシュ）。タイルをまたいで
 * 店先がチラついたり、行き来で姿が変わったりしないため。
 */
import type { OpeningSchedule } from './openingHours.ts'

/** 店先の型。shopStreetTexture.ts のアトラスのコマ番号と対応する */
export const STOREFRONT_ARCHETYPES = [
  'convenience', // 0 コンビニ: 明るい白い店内・棚・自動ドア・ポスター
  'supermarket', // 1 スーパー: 広い入口・カート置き場風・青い帯
  'drugstore', // 2 ドラッグストア: 商品棚が窓まで・価格ポスター
  'cafe', // 3 カフェ: 木枠・テーブル席・メニュー
  'fastfood', // 4 ファストフード: 明るいカウンター・メニュー帯
  'ramen', // 5 ラーメン: のれん・提灯・カウンター・券売機風
  'izakaya', // 6 居酒屋: 暖色・提灯・のれん・木格子
  'restaurant', // 7 飲食店: テーブル・メニュー・落ち着いた照明
  'bakery', // 8 パン・スイーツ: ショーケース・暖色
  'bank', // 9 銀行・郵便: ATM・待合・紺と白・閉店後もATMだけ光る
  'electronics', // 10 家電・携帯: 青白い店内・画面の壁
  'auto', // 11 自動車・ガソリン関連: ショールーム/整備・大きなガラス
  'hotel', // 12 ホテル: ロビー・受付・閉店概念なしの入口灯
  'retail', // 13 小売: 棚・ハンガー・ポスター
  'service', // 14 美容・クリニック等: 受付・椅子・清潔な白
  'game', // 15 ゲーム・パチンコ: ネオン・派手なポスター
  'fresh', // 16 生鮮・酒屋: 木箱・市場風の棚
  'generic', // 17 その他: 汎用の店先
] as const
export type StorefrontArchetype = (typeof STOREFRONT_ARCHETYPES)[number]

/** 地域の型。看板密度・小物の量・夜の明暗差を決める */
export type StreetRegion =
  | 'downtown' // 繁華街: 袖看板・ネオン帯・ポスター多め
  | 'shopping' // 商店街: 日よけ連続・のれん/メニュー・袖看板
  | 'office' // オフィス街1階: 控えめ・ガラスと枠・ポスター少なめ
  | 'residential' // 住宅街: 小規模・プランター・静かな夜
  | 'roadside' // 郊外ロードサイド: ポール看板・駐車場側の入口
  | 'industrial' // 工業地帯: 事業所/倉庫前・シャッター脇・簡素

export interface ShopStreetInput {
  /** 大分類 0コンビニ 1スーパー 2飲食 3小売 4薬局 5銀行郵便 6ゲーム 7パチンコ */
  k: number
  /** shopChains.ts の判定結果（チェーンIDまたは genre-*） */
  chain: string | null
  name: string
  /** shop/amenity/cuisine タグ（再生成後のデータにだけ入る） */
  tags?: string
  /** にぎやかさ 0〜1（Bustle.ts） */
  bustle: number
  /** 18m以内の他の店の数 */
  neighbors: number
  /** 前面道路の幅（m。不明 0） */
  roadWidth: number
  /** 道路側の壁の長さ（m。fronts 拡張。旧データでは undefined） */
  edgeLen?: number
  buildingH?: number
  footprint?: number
  /** shopForm.ts の出店形態 */
  form: 'tenant' | 'roadside'
  /** 店先中心の座標（バリアントの決定的ハッシュ用） */
  x: number
  z: number
  /** 壁面中心の車道クリアランス（m。負=車道に食い込み気味） */
  roadClearance: number
}

export interface ShopStreetProfile {
  archetype: StorefrontArchetype
  /** アトラスのコマ番号（archetype 番号 × 2 + variant） */
  cell: number
  variant: 0 | 1
  region: StreetRegion
  /** 入口（自動ドア）の中心位置 0〜1（店先幅に対する比） */
  doorAt: number
  /** 入口の幅（m） */
  doorW: number
  /** 窓の方立（縦枠）の本数 */
  mullions: number
  /** 枠・看板筐体の色 */
  frameColor: number
  /** アクセント色（ネオン帯・提灯・ポスター枠） */
  accentColor: number
  /** 店内照明の色味（暖色/白色/青白） */
  interiorColor: number
  /** 営業中の看板・店内の明るさ倍率（1=通常。白飛び防止に上限あり） */
  nightBoost: number
  /** 閉店後も残る灯り（ATM・ホテル入口。0〜1） */
  closedGlow: number
  /** 袖看板を出すか */
  blade: boolean
  /** 袖看板を縦書きにするか（ラーメン・居酒屋・繁華街等） */
  bladeVertical: boolean
  /** のれんを掛けるか */
  noren: boolean
  /** 提灯を吊るすか */
  lantern: boolean
  /** 店先メニュー/価格ボードを置くか（Props.ts の立て看板とは別に壁際へ） */
  menuBoard: boolean
  /** ポスター面の枚数 0〜3 */
  posters: number
  /** プランター（住宅街・カフェの足元） */
  planter: boolean
  /** ネオン帯（看板下の細い発光ライン。繁華街・ゲーム・居酒屋） */
  neonStrip: boolean
  /** 日よけの出（m。車道クリアランスで安全側に切り詰め済み） */
  awningDepth: number
  /** 入口段差・マットの出（m。同上） */
  stepDepth: number
  /** 袖看板の壁からの出（m。同上） */
  bladeOut: number
  /** 看板筐体の厚み（m） */
  signDepth: number
}

const CONVENIENCE = new Set([
  'seven', 'family', 'lawson', 'lawson100', 'natural-lawson', 'maibasket',
  'ministop', 'daily-yamazaki', 'poplar', 'three-f', 'newdays', 'genre-convenience',
])
const SUPERMARKET = new Set([
  'aeon', 'york-mart', 'york-foods', 'ricos', 'life', 'maruetsu', 'maruetsu-full',
  'summit', 'ok-store', 'seiyu', 'olympic', 'gyomu-super', 'hanamasa', 'seijo',
  'tokyu-store', 'genre-supermarket', 'inageya', 'yaoko', 'yokado', 'coop',
  'belc', 'belx', 'jason', 'tobu-store', 'lopia', 'kasumi', 'mamiymart',
  'daiei', 'maxvalu', 'beisia', 'aoba-foods', 'wais-mart', 'super-value',
  'super-alps', 'gourmet-city', 'sanwa-super', 'odakyu-ox', 'lincos',
  'japan-meat', 'big-yosan', 'libre-keisei', 'landrome', 'shoi-kago',
  'esupotto', 'keikyu-store', 'fuji-super', 'ecos', 'acore', 'mybasket',
])
const DRUGSTORE = new Set([
  'matsukiyo', 'tomods', 'sugi', 'cocokara', 'fukutaro', 'welcia', 'sundrug',
  'tsuruha', 'seims', 'daikoku-drug', 'papas', 'genre-pharmacy', 'create-sd',
  'cosmos-drug', 'kawachi', 'sakura-pharmacy', 'wellpark', 'nihon-chozai',
])
const CAFE = new Set([
  'starbucks', 'doutor', 'tullys', 'veloce', 'renoir', 'crie', 'pronto',
  'saintmarc', 'excelsior', 'komeda', 'kohikan', 'ueshima', 'hoshino',
  'genre-cafe', 'takakuramachi-coffee', 'musashino-mori', 'becks-coffee',
])
const FASTFOOD = new Set([
  'mcdonalds', 'kfc', 'mos', 'burger-king', 'lotteria', 'first-kitchen',
  'freshness', 'subway', 'genre-burger', 'mister-donut', 'baskin',
  'dominos', 'pizza-hut', 'pizzala', 'gindaco', 'hottomotto', 'origin',
  'genre-bento',
])
const RAMEN = new Set([
  'hidakaya', 'fujisoba', 'komoro', 'yudetaro', 'kagetsu', 'ramen-jiro',
  'genre-ramen', 'genre-soba', 'yamaokaya', 'korakuen', 'rairaitei',
  'machida-shoten', 'konshinya', 'ramen-shop', 'kurumaya', 'dosanko',
  'mouko-tanmen', 'butayama', 'kairikiya', 'marugen-ramen', 'tadokoro-shoten',
  'iekei-ramen', 'ikkakuya', 'tenkaippin', 'ichiran', 'ippudo', 'ringer-hut',
  'marugame', 'hanamaru', 'yamada-udon',
])
const IZAKAYA = new Set([
  'torikizoku', 'uomin', 'genre-izakaya', 'genre-bar', 'genre-yakitori',
  'isomaru', 'kushikatsu-tanaka', 'teketeke', 'miraizaka', 'torimero',
  'sennen-no-utage', 'shinjidai', 'dandadan', 'banpaiya', 'watami',
  'toriyoshi', 'sakura-suisan', 'yamauchi-nojo', 'hakata-gekijo',
  'kaburaya', 'tsukada', 'sekai-no-yamachan', 'wara-wara', 'shirokiya',
  'shoya', 'hanano-mai', 'domadoma', 'kin-no-kura', 'ikkenme', 'yoro-no-taki',
])
const ELECTRONICS = new Set([
  'bic-camera', 'yodobashi', 'yamada-denki', 'nojima', 'ks-denki', 'edion',
  'joshin', 'kojima', 'pc-depot', 'genre-electronics', 'softbank', 'docomo',
  'au', 'ymobile', 'janpara', 'iosys', 'dospara', 'sofmap', 'akibao',
])
const AUTO = new Set([
  'genre-car-service', 'yellowhat', 'autobacks', 'autobacs', 'tirekan',
  'shu-plaza', 'mister-tireman', 'cyclebase-asahi', 'seocycle', 'red-baron',
  'gulliver', 'upgarage', 'car-conveni', 'kobac', 'eneos', 'apollo-station',
  'cosmo-oil', 'idemitsu', 'shell', 'kygnus', 'esso', 'mobil', 'general-oil',
  'ja-ss', 'usami', 'mitsui-oil', 'jomo',
  'nippon-rentacar', 'toyota-rentacar', 'orix-rentacar', 'nissan-rentacar',
  'niconico-rentacar',
])
const HOTEL_HINT = /hotel|ホテル|旅館|inn$|イン$/
const BANK_HINT = /bank|shinkin|銀行|信用金庫|郵便|yucho|post$/

/** 座標と名前から決定的な 0〜1（タイル境界・到着順に依らない） */
export function streetHash(x: number, z: number, name: string, salt = 0): number {
  let h = 2166136261 ^ salt
  const s = `${Math.round(x * 2)},${Math.round(z * 2)},${name}`
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 10000) / 10000
}

export function archetypeOf(input: Pick<ShopStreetInput, 'k' | 'chain' | 'name' | 'tags'>): StorefrontArchetype {
  const chain = input.chain ?? ''
  const text = `${input.name} ${input.tags ?? ''}`
  if (CONVENIENCE.has(chain)) return 'convenience'
  if (SUPERMARKET.has(chain)) return 'supermarket'
  if (DRUGSTORE.has(chain)) return 'drugstore'
  if (CAFE.has(chain)) return 'cafe'
  if (FASTFOOD.has(chain)) return 'fastfood'
  if (RAMEN.has(chain)) return 'ramen'
  if (IZAKAYA.has(chain)) return 'izakaya'
  if (ELECTRONICS.has(chain)) return 'electronics'
  if (AUTO.has(chain)) return 'auto'
  if (HOTEL_HINT.test(chain) || /ホテル|旅館|hotel/i.test(text)) return 'hotel'
  if (BANK_HINT.test(chain) || input.k === 5) return 'bank'
  if (chain === 'genre-bakery' || chain === 'genre-cake' || chain === 'genre-wagashi') return 'bakery'
  if (chain === 'genre-game' || chain === 'genre-pachinko' || chain === 'genre-karaoke' || input.k >= 6) return 'game'
  if (
    chain === 'genre-meat' || chain === 'genre-fish' || chain === 'genre-greengrocer' ||
    chain === 'genre-liquor' || chain === 'genre-flower'
  ) return 'fresh'
  if (chain === 'genre-salon' || chain === 'genre-clinic' || chain === 'genre-massage') return 'service'
  if (/ガソリン|給油|自動車販売|ディーラー|中古車|タイヤ|整備|fuel|car_dealer|car_repair/i.test(text)) return 'auto'
  if (/家電|電気店|カメラ|携帯|スマホ|electronics|mobile_phone/i.test(text)) return 'electronics'
  switch (input.k) {
    case 0: return 'convenience'
    case 1: return 'supermarket'
    case 2: return 'restaurant'
    case 4: return 'drugstore'
    case 5: return 'bank'
    default: return input.k === 3 ? 'retail' : 'generic'
  }
}

export function regionOf(input: ShopStreetInput, archetype: StorefrontArchetype): StreetRegion {
  if (input.form === 'roadside' && input.bustle < 0.2) return 'roadside'
  if (input.bustle >= 0.35 || input.neighbors >= 9) return 'downtown'
  if ((input.buildingH ?? 0) >= 18 && input.bustle >= 0.04) return 'office'
  if (
    (input.footprint ?? 0) >= 420 && (input.buildingH ?? 99) <= 9 &&
    input.bustle < 0.05 && input.neighbors <= 1 &&
    (archetype === 'auto' || archetype === 'electronics' || archetype === 'retail' || archetype === 'generic')
  ) return 'industrial'
  if (input.bustle >= 0.1 || input.neighbors >= 4) return 'shopping'
  if (input.form === 'roadside') return 'roadside'
  return 'residential'
}

interface ArchetypeStyle {
  frame: number
  accent: number
  interior: number
  nightBoost: number
  closedGlow: number
  doorW: number
  mullions: number
}

const STYLES: Record<StorefrontArchetype, ArchetypeStyle> = {
  convenience: { frame: 0xd8dde2, accent: 0x1a7a4a, interior: 0xfff6e0, nightBoost: 1.18, closedGlow: 0, doorW: 1.8, mullions: 4 },
  supermarket: { frame: 0x9fb4c8, accent: 0x1d4e9e, interior: 0xfff2d8, nightBoost: 1.05, closedGlow: 0, doorW: 2.6, mullions: 5 },
  drugstore: { frame: 0xe2e6e8, accent: 0x0e7a8a, interior: 0xf4fbff, nightBoost: 1.12, closedGlow: 0, doorW: 1.8, mullions: 4 },
  cafe: { frame: 0x5a4230, accent: 0x8a5a34, interior: 0xffdfae, nightBoost: 0.92, closedGlow: 0, doorW: 1.1, mullions: 3 },
  fastfood: { frame: 0xe8e2d8, accent: 0xc8102e, interior: 0xfff0d0, nightBoost: 1.1, closedGlow: 0, doorW: 1.6, mullions: 4 },
  ramen: { frame: 0x6a4a34, accent: 0xc8102e, interior: 0xffd9a0, nightBoost: 1.0, closedGlow: 0, doorW: 1.0, mullions: 2 },
  izakaya: { frame: 0x4a3428, accent: 0xe86a10, interior: 0xffbe78, nightBoost: 1.05, closedGlow: 0, doorW: 1.0, mullions: 3 },
  restaurant: { frame: 0x54483c, accent: 0xa03c26, interior: 0xffe2b8, nightBoost: 0.95, closedGlow: 0, doorW: 1.2, mullions: 3 },
  bakery: { frame: 0x7a5c42, accent: 0xd88a3a, interior: 0xffe8c4, nightBoost: 0.95, closedGlow: 0, doorW: 1.2, mullions: 3 },
  bank: { frame: 0x8a97a8, accent: 0x123a6e, interior: 0xeef4fb, nightBoost: 0.72, closedGlow: 0.38, doorW: 1.6, mullions: 4 },
  electronics: { frame: 0x3a4656, accent: 0x2a7ae8, interior: 0xdceeff, nightBoost: 1.08, closedGlow: 0, doorW: 2.0, mullions: 5 },
  auto: { frame: 0x6a727c, accent: 0xe86a10, interior: 0xe8f2fa, nightBoost: 0.9, closedGlow: 0.08, doorW: 2.2, mullions: 5 },
  hotel: { frame: 0x8a7a62, accent: 0xc8a44a, interior: 0xffe6bc, nightBoost: 0.95, closedGlow: 0.55, doorW: 2.0, mullions: 4 },
  retail: { frame: 0x5c6068, accent: 0xc8102e, interior: 0xfff0dc, nightBoost: 0.98, closedGlow: 0, doorW: 1.4, mullions: 4 },
  service: { frame: 0xd4d8da, accent: 0x7ab8c8, interior: 0xf2fafc, nightBoost: 0.85, closedGlow: 0, doorW: 1.1, mullions: 3 },
  game: { frame: 0x2a2e44, accent: 0xe6007e, interior: 0xbfe0ff, nightBoost: 1.15, closedGlow: 0, doorW: 2.0, mullions: 4 },
  fresh: { frame: 0x6a563e, accent: 0x3a7a34, interior: 0xffecc8, nightBoost: 0.95, closedGlow: 0, doorW: 1.6, mullions: 3 },
  generic: { frame: 0x6a6e74, accent: 0x44506a, interior: 0xffe8c8, nightBoost: 0.92, closedGlow: 0, doorW: 1.3, mullions: 3 },
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * 車道クリアランスから安全な張り出し量を決める。
 * 壁面が車道に食い込み気味（負）の店では日よけ・段差・袖看板を
 * 縮め、交差点や車道へのはみ出しを増やさない。正常な店
 * （クリアランス 0 以上）は従来寸法のまま。
 */
export function safeProtrusion(desired: number, roadClearance: number, minimum: number): number {
  if (roadClearance >= 0) return desired
  return clamp(desired * (1 + roadClearance * 0.45), minimum, desired)
}

export function shopStreetProfile(input: ShopStreetInput, awningDepthForm: number): ShopStreetProfile {
  const archetype = archetypeOf(input)
  const region = regionOf(input, archetype)
  const style = STYLES[archetype]
  const h1 = streetHash(input.x, input.z, input.name, 1)
  const h2 = streetHash(input.x, input.z, input.name, 2)
  const variant = (h1 < 0.5 ? 0 : 1) as 0 | 1
  const cell = STOREFRONT_ARCHETYPES.indexOf(archetype) * 2 + variant
  const lively = region === 'downtown' || region === 'shopping'
  const quiet = region === 'residential' || region === 'industrial'
  const food = archetype === 'ramen' || archetype === 'izakaya' || archetype === 'restaurant' ||
    archetype === 'cafe' || archetype === 'bakery' || archetype === 'fastfood'
  // 袖看板: 繁華街・商店街では密に、住宅街の汎用小売では間引く
  // （看板同士の重なりと住宅街の静かさのため）。飲食・ホテル・銀行は
  // 遠くから探す店なので住宅街でも出す
  const blade =
    input.form !== 'roadside' &&
    (lively || region === 'office' ||
      archetype === 'ramen' || archetype === 'izakaya' || archetype === 'hotel' ||
      archetype === 'bank' || archetype === 'game' || h2 < 0.4)
  const bladeVertical =
    archetype === 'ramen' || archetype === 'izakaya' || archetype === 'hotel' ||
    archetype === 'bank' || archetype === 'game' || (region === 'downtown' && h1 < 0.55)
  const posters = region === 'office' || region === 'industrial'
    ? (h2 < 0.3 ? 1 : 0)
    : region === 'downtown'
      ? 2 + (h2 < 0.5 ? 1 : 0)
      : region === 'shopping'
        ? 1 + (h2 < 0.6 ? 1 : 0)
        : h2 < 0.45 ? 1 : 0
  return {
    archetype,
    cell,
    variant,
    region,
    // 入口は中央固定にしない。コンビニ・スーパーは中央寄り、
    // 小規模飲食は端寄り（カウンター/厨房側を窓に残す）
    doorAt: archetype === 'convenience' || archetype === 'supermarket' || archetype === 'hotel'
      ? 0.42 + h1 * 0.16
      : h1 < 0.5 ? 0.22 + h1 * 0.2 : 0.58 + (h1 - 0.5) * 0.4,
    doorW: style.doorW,
    mullions: style.mullions + (input.form === 'roadside' ? 2 : 0),
    frameColor: style.frame,
    accentColor: style.accent,
    interiorColor: style.interior,
    // 深夜の住宅街は静かに、繁華街は少しだけ強く。倍率は白飛び
    // 防止のため 1.2 を上限にする（glare.ts の方針）
    // ただしコンビニ・ホテルは住宅街でも明るく残る（深夜の目印）
    nightBoost: clamp(
      style.nightBoost *
        (region === 'downtown' ? 1.04 : quiet && archetype !== 'convenience' && archetype !== 'hotel' ? 0.92 : 1),
      0.55,
      1.2,
    ),
    closedGlow: style.closedGlow,
    blade,
    bladeVertical,
    noren: (archetype === 'ramen' || archetype === 'izakaya') && region !== 'industrial',
    lantern: (archetype === 'izakaya' || archetype === 'ramen') && (lively || h2 < 0.7),
    // メニューボードは壁際に置く。車道に食い込む店・オフィス/工業では置かない
    menuBoard: food && region !== 'office' && region !== 'industrial' && input.roadClearance > 0.25,
    posters: archetype === 'bank' || archetype === 'hotel' ? Math.min(posters, 1) : posters,
    planter: (region === 'residential' || archetype === 'cafe' || archetype === 'bakery') &&
      input.roadClearance > 0.3 && h1 < 0.65,
    neonStrip: region === 'downtown' || archetype === 'game' || archetype === 'izakaya' ||
      (archetype === 'convenience' && region === 'shopping'),
    awningDepth: safeProtrusion(awningDepthForm, input.roadClearance, 0.55),
    stepDepth: safeProtrusion(1.1, input.roadClearance, 0.45),
    bladeOut: safeProtrusion(0.85, input.roadClearance, 0.4),
    signDepth: region === 'downtown' || archetype === 'game' ? 0.22 : 0.14,
  }
}

/** 24時間営業か（全曜日 0:00-24:00 級） */
export function isAlwaysOpen(schedule: OpeningSchedule): boolean {
  return schedule.days.every((ranges) =>
    ranges.some(([start, end]) => start <= 0 && end >= 24 * 60),
  )
}

/**
 * タイル内の店数から立体ディテールの密度を決める（LOD/メモリ予算）。
 * 店が多いタイル（繁華街）ほど1軒あたりの箱を減らし、
 * インスタンス総数が際限なく増えないようにする。
 * 戻り値は 2=全部 1=主要部だけ 0=筐体と入口枠だけ
 */
export function detailLevel(tileShopCount: number): 0 | 1 | 2 {
  if (tileShopCount > 420) return 0
  if (tileShopCount > 240) return 1
  return 2
}

/**
 * 実店舗名プレートのレイアウト。長い名前は「店名」と「○○店」等の
 * 支店名に分けて2行にし、横に潰さず読めるようにする。
 * widthRatio は看板帯幅に対するプレート幅の比。
 */
export function namePlateLayout(name: string): { main: string; sub: string; widthRatio: number } {
  const trimmed = name.trim()
  // 支店名の切り離し: 空白・括弧・「○○店/○○支店/○○営業所」で終わる部分
  const branch = trimmed.match(/^(.{2,}?)[\s　]+([^\s　]{1,12}(?:店|支店|営業所|本店))$/)
  if (branch && trimmed.length >= 9) {
    return { main: branch[1], sub: branch[2], widthRatio: 0.98 }
  }
  const paren = trimmed.match(/^(.{2,}?)[（(]([^）)]{1,14})[）)]$/)
  if (paren && trimmed.length >= 10) {
    return { main: paren[1], sub: paren[2], widthRatio: 0.98 }
  }
  // 短い名前はプレートを狭くして看板帯のデザインを残す
  const len = [...trimmed].length
  return { main: trimmed, sub: '', widthRatio: len <= 5 ? 0.62 : len <= 9 ? 0.82 : 0.98 }
}

/** 看板幅を壁の長さに収める（壁からはみ出して浮いて見えるのを防ぐ） */
export function clampSignWidth(signW: number, edgeLen: number | undefined): number {
  if (edgeLen === undefined || edgeLen <= 0) return signW
  return Math.min(signW, Math.max(2.2, edgeLen * 0.94))
}

/** 袖看板の壁沿い位置を壁の内側に収める */
export function clampBladeAlong(desired: number, edgeLen: number | undefined, signW: number): number {
  const limit = edgeLen !== undefined && edgeLen > 1.2
    ? edgeLen / 2 - 0.45
    : signW / 2 + 0.1
  return Math.min(desired, Math.max(0.6, limit))
}
