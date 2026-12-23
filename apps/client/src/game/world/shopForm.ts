/**
 * 店の出店形態（都市部テナント型 / 郊外ロードサイド型）の判定軸。
 *
 * 都区内しかなかった頃の店先は、雑居ビル1階のテナントを前提に
 * 種類ごとの固定幅（飲食5.5m等）の看板帯＋日よけ＋ガラスで置いていた。
 * 郊外では建物丸ごと1店舗（マクドナルド・ファミレス・カラオケ・
 * ネットカフェ・紳士服・ラーメン/居酒屋チェーン等）が普通で、
 * 大きな建物の壁に小さなテナント看板だけ付くと見た目がおかしい。
 *
 * 判定は単一の条件では決めず、次の軸を点数化して合計で決める:
 *   1. 建物規模: 道路側の壁の長さ（edgeLen）・建物高さ・足元面積。
 *      壁が長く低層で足元が広いほど「建物丸ごと店舗」らしい。
 *      高層（>18m）はテナントビルなので強くテナント側。
 *      edgeLen/高さ/面積は fronts データの拡張要素（shop-fronts.ts。
 *      旧データには無いので、無い場合はその軸を数えない）。
 *   2. 立地のにぎやかさ: bustle（店密度の格子。Bustle.ts）。
 *      繁華街ほどテナント型、にぎやかさ0の郊外ほどロードサイド型。
 *   3. 周囲の店の密集: 18m以内にある他の店の数。
 *      同じ建物・同じ通りに何軒も並ぶ所はテナント型、孤立した1軒は
 *      ロードサイド型。
 *   4. 前面道路の幅: 幹線道路沿い（幅11m以上）はロードサイド型、
 *      細い路地はテナント型。
 *   5. 店先幅の切り詰め: fronts の幅が種類の標準幅よりかなり狭い
 *      （壁が短い）店はテナント/小規模店舗として扱う。
 *   6. 業態の出店傾向: ロードサイド出店が多いチェーン・業種
 *      （ファストフード、ファミレス、カラオケ、ネットカフェ、
 *      紳士服、ラーメン・居酒屋チェーン、コンビニ、スーパー、
 *      ゲームセンター、パチンコ）はロードサイド側へ少し寄せる。
 *      銀行・郵便・都市型カフェ等は寄せない。
 *
 * ロードサイド型と判定した店は、看板帯を建物幅に合わせて広く・高くし、
 * ガラスの店先も広げ、道路から見えるポール看板（袖看板の大型版）を
 * 立てる。テナント型は従来どおり。
 */

export type ShopForm = 'tenant' | 'roadside'

export interface ShopFormInput {
  /** 店先の幅（fronts の w。壁が短ければ標準幅より狭い） */
  frontW: number
  /** 種類ごとの標準の店先幅 */
  styleW: number
  /** 道路側の壁の長さ（m。fronts 拡張。旧データでは undefined） */
  edgeLen?: number
  /** 建物の高さ（m。fronts 拡張） */
  buildingH?: number
  /** 建物の足元面積（m²。fronts 拡張） */
  footprint?: number
  /** にぎやかさ 0〜1（bustle 格子。無ければ 0） */
  bustle: number
  /** 18m以内にある他の店の数 */
  neighbors: number
  /** 前面道路の幅（m。不明なら 0） */
  roadWidth: number
  /** ロードサイド出店が多い業態か（chainRoadsideAffinity） */
  affinity: boolean
}

export interface ShopFormResult {
  form: ShopForm
  /** 判定の点数（正ほどロードサイド型らしい） */
  score: number
  /** 看板帯・ガラス店先の幅（m） */
  signW: number
  /** 看板帯の高さ（m） */
  signH: number
  /** 看板帯の中心の高さ（m） */
  signY: number
  /** ガラス店先の高さ（m） */
  glassH: number
  /** 日よけの出（m） */
  awningDepth: number
  /** ポール看板を立てるか（ロードサイド型だけ） */
  poleSign: boolean
}

/** ロードサイド型と判定する点数の境目 */
export const ROADSIDE_THRESHOLD = 3

export function classifyShopForm(input: ShopFormInput): ShopFormResult {
  let score = 0
  // 1. 建物規模
  if (input.edgeLen !== undefined) {
    if (input.edgeLen >= 16) score += 2.5
    else if (input.edgeLen >= 12) score += 2
    else if (input.edgeLen >= 9) score += 1
    else if (input.edgeLen < 6) score -= 1.5
  }
  if (input.buildingH !== undefined && input.buildingH > 0) {
    if (input.buildingH <= 7) score += 1.5
    else if (input.buildingH <= 12) score += 0.5
    else if (input.buildingH > 18) score -= 2.5
    else score -= 1
  }
  if (input.footprint !== undefined && input.footprint > 0) {
    if (input.footprint >= 300) score += 1.5
    else if (input.footprint >= 150) score += 0.5
    else if (input.footprint < 60) score -= 1
  }
  // 2. にぎやかさ
  if (input.bustle >= 0.35) score -= 2.5
  else if (input.bustle >= 0.15) score -= 1.5
  else if (input.bustle <= 0.02) score += 1
  // 3. 周囲の店の密集
  if (input.neighbors >= 6) score -= 2
  else if (input.neighbors >= 3) score -= 1
  else if (input.neighbors === 0) score += 1
  // 4. 前面道路の幅
  if (input.roadWidth >= 11) score += 1
  else if (input.roadWidth >= 8) score += 0.5
  else if (input.roadWidth > 0 && input.roadWidth < 5) score -= 0.5
  // 5. 店先幅の切り詰め（壁が標準幅に足りない店はテナント/小規模）
  if (input.frontW < input.styleW * 0.7) score -= 1.5
  else if (input.frontW >= input.styleW * 0.98) score += 0.5
  // 6. 業態の出店傾向
  if (input.affinity) score += 1

  if (score < ROADSIDE_THRESHOLD) {
    return {
      form: 'tenant',
      score,
      signW: input.frontW,
      signH: 1.15,
      signY: 3.1,
      glassH: 2.3,
      awningDepth: 1.5,
      poleSign: false,
    }
  }
  // ロードサイド型: 看板帯を建物幅に合わせる。壁の長さが分かれば
  // その85%まで（最大24m）、分からなければ標準幅の2.4倍（最大15m）
  // まで広げる（建物からはみ出さないよう控えめに）。
  const signW =
    input.edgeLen !== undefined
      ? Math.max(input.frontW, Math.min(input.edgeLen * 0.85, 24))
      : Math.max(input.frontW, Math.min(input.styleW * 2.4, 15))
  return {
    form: 'roadside',
    score,
    signW,
    signH: 1.7,
    signY: 3.7,
    glassH: 2.7,
    awningDepth: 1.8,
    poleSign: true,
  }
}

/**
 * ロードサイド出店が多いチェーン（判定軸6）。
 * ファストフード・ファミレス・回転寿司・カラオケ・ネットカフェ・
 * ホテル・紳士服・ラーメン/居酒屋チェーン・大型小売など。
 * 銀行・郵便・都市型カフェ・薬局等は入れない（テナント型が自然）。
 */
const ROADSIDE_CHAINS = new Set([
  'mcdonalds', 'kfc', 'mos', 'burger-king', 'lotteria', 'first-kitchen', 'freshness',
  'gusto', 'jonathan', 'dennys', 'royal-host', 'cocos', 'bamiyan', 'saizeriya',
  'sushiro', 'kura-sushi', 'sushizanmai', 'gyoza-ohsho', 'osaka-ohsho',
  'matsuya', 'sukiya', 'yoshinoya', 'nakau', 'matsu-no-ya', 'katsuya', 'tenya',
  'marugame', 'hanamaru', 'komeda', 'hoshino',
  'seven', 'family', 'lawson', 'ministop', 'daily-yamazaki', 'poplar', 'three-f',
  'aeon', 'york-mart', 'york-foods', 'life', 'maruetsu-full', 'summit', 'ok-store',
  'seiyu', 'olympic', 'gyomu-super', 'hanamasa', 'donki', 'daiso', 'cando', 'seria',
  'uniqlo', 'gu', 'shimamura', 'aoki', 'aoyama-cloth', 'nitori', 'geo', 'bookoff',
  'tsutaya', 'yamada-denki', 'bic-camera', 'yodobashi', 'abc-mart',
  'kaikatsu-club', 'jiyu-kukan', 'dice-netcafe',
  'apa-hotel', 'toyoko-inn', 'super-hotel', 'route-inn', 'dormy-inn',
  'manekineko', 'big-echo', 'karaoke-kan', 'cote-dazur', 'utahiroba', 'karaoke-banban',
  'karaoke-tetsujin', 'joysound', 'shidax', 'karaoke-mac', 'club-dam', 'pasela',
  'yamaokaya', 'korakuen', 'rairaitei', 'machida-shoten', 'konshinya', 'ramen-shop',
  'kurumaya', 'dosanko', 'mouko-tanmen', 'butayama', 'kairikiya', 'marugen-ramen',
  'tadokoro-shoten', 'iekei-ramen', 'hidakaya', 'kagetsu', 'ikkakuya', 'tenkaippin',
  'ichiran', 'ippudo', 'ramen-jiro',
  'torikizoku', 'uomin', 'wara-wara', 'shirokiya', 'shoya', 'hanano-mai', 'isomaru',
  'kushikatsu-tanaka', 'teketeke', 'domadoma', 'kin-no-kura', 'ikkenme', 'yoro-no-taki',
  'sakura-suisan', 'yamauchi-nojo', 'hakata-gekijo', 'kaburaya', 'tsukada',
  'sekai-no-yamachan', 'miraizaka', 'torimero', 'sennen-no-utage', 'shinjidai',
  'dandadan', 'banpaiya', 'watami', 'toriyoshi', 'gyukaku', 'on-yasai',
  'genre-ramen', 'genre-izakaya', 'genre-karaoke', 'genre-yakiniku', 'genre-sushi',
  'genre-convenience', 'genre-supermarket', 'genre-game', 'genre-pachinko',
  // チェーン抜け漏れ監査で追加したロードサイド出店の多い系列（2026-12-24）
  'gattensushi', 'hanaya-yohei', 'kase-souko', 'anan-yakiniku', 'laundry-depot', 'kobac',
  'suehirokan', 'yuzuan', 'curtain-oukoku', 'minmin-yakiniku', 'joshuuya', 'royal-home',
  'seisen-top', 'takakuramachi-coffee', 'yamato', 'sagawa',
  'cosmos-drug', 'kawachi', 'inageya', 'yaoko', 'yokado', 'coop',
  'belc', 'belx', 'jason', 'tobu-store', 'lopia', 'kasumi',
  'sotetsu-rosen', 'mamiymart', 'daiei', 'maxvalu', 'beisia', 'aoba-foods',
  'wais-mart', 'super-value', 'super-alps', 'gourmet-city', 'sanwa-super', 'odakyu-ox',
  'lincos', 'japan-meat', 'big-yosan', 'libre-keisei', 'landrome', 'shoi-kago',
  'esupotto', 'keikyu-store', 'fuji-super', 'ecos', 'hamasushi', 'yumean',
  'anrakutei', 'shabuyo', 'choshimaru', 'tonden', 'bikkuri-donkey', 'jolly-pasta',
  'yakiniku-king', 'kappasushi', 'yamada-udon', 'karayama', 'steak-gusto', 'bigboy',
  'michitonbori', 'steak-no-don', 'aji-no-mingei', 'aiya', 'washoku-sato', 'olive-no-oka',
  'karayoshi', 'uobei', 'bronco-billy', 'musashino-mori', 'chateraise', 'workman',
  'nishimatsuya', 'megane-ichiba', 'hardoff', 'offhouse', 'hobbyoff', 'cyclebase-asahi',
  'tokyo-kutsu', 'nojima', 'dcm', 'yellowhat', 'tirekan', 'autobacs',
  'konaka', 'seocycle', 'kohnan', 'cainz', 'kojima', 'pasios',
  'treasure-factory', 'gulliver', 'red-baron', 'golf-partner', 'car-conveni', 'pc-depot',
  'avail', 'birthday', 'toysrus', 'akachan-honpo', 'shimachu', 'vivahome',
  'upgarage', 'sanki', 'joshin', 'edion', 'ks-denki', 'tackleberry',
  'shu-plaza', 'mister-tireman', 'thanks-conveni', 'taito-station', 'gigo', 'round1',
  'anytime-fitness', 'konami-sports', 'joyfit', 'nippon-rentacar', 'toyota-rentacar', 'orix-rentacar',
  'nissan-rentacar', 'niconico-rentacar',
])

/** チェーン/業種と大分類から、ロードサイド出店が多い業態か */
export function chainRoadsideAffinity(chain: string | null, k: number): boolean {
  if (chain) return ROADSIDE_CHAINS.has(chain)
  // チェーン判定なしでも、コンビニ・スーパー・ゲームセンター・パチンコは
  // 郊外では建物丸ごと店舗が多い
  return k === 0 || k === 1 || k === 6 || k === 7
}
