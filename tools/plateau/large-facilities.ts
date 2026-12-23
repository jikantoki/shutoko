/**
 * 大型施設（ドン・キホーテ・イオン・イトーヨーカドー等の大型チェーン）の
 * 建物全体外装の対象を決める。
 *
 *   node tools/plateau/large-facilities.ts <shops.json> <building-names.json> \
 *     <建物タイルのフォルダ data/bldg> <出力 large.json> [facilities.json]
 *
 * facilities.json は任意。ラウンドワンのように店データではなく施設データにしか
 * 無いゲームセンター系列だけを拾うために使う（他系列の判定には使わない）。
 * パチンコ（店データ k=7）と飲み屋（居酒屋・バー等の名前判定）は系列ではなく
 * カテゴリとして扱い、系列主張のある建物には当てない（モール内の居酒屋で
 * モールの外装を潰さないため）。カテゴリ同士ではパチンコを優先する。
 *
 * 店データ（shops.json）と建物名データの名前を系列パターンで判定し、
 * その点を含む（なければ20m以内で一番近い）PLATEAU 建物の足元ポリゴンに
 * 対応付ける。系列が分かる建物は足元面積 120m² 以上を対象にする（新宿の
 * ヨドバシ各館やドンキのように、細長い建物を一棟まるごと使う店があるため。
 * それ未満はテナント区画の可能性が高いので対象外）。同じ建物を複数の系列が
 * 主張するもの（駅ビル内の複数テナント等）は、どちらか一方の系列色にはせず、
 * 主張系列を chains 配列で焼き込んで描画側で壁面を面分割する（系列ごとに
 * 色と看板を分ける。chain 自体は汎用 generic-* のまま）。施設固有の複合
 * ビル・モール（虎ノ門ヒルズ森タワー・TOCビル等25棟）は系列ではなく
 * 施設名そのものとして1棟ずつ専用デザインの対象にする。高さ 80m 超のタワーは
 * 下層の商業部分だけを shellH=45m まで覆い、上層のオフィス・住宅は残す。
 * 系列が特定できなくても、スーパー・百貨店・モール系の店（k=1）や商業施設らしい
 * 建物名があり、用途クラスが店舗（3）で足元 1,500m² 以上・高さ 9〜70m の棟は
 * 汎用テクスチャの対象にする。同じ系列の複数店舗が同じ建物にある場合は1棟にまとめる。
 *
 * 出力: { "buildings": [{ chain, chains?, name, h, shellH?, poly: [x, z, ...] }] }
 * 描画は apps/client/src/game/world/LargeFacilities.ts（系列共有テクスチャ）。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [shopsPath, namesPath, bldgDir, outPath, facilitiesPath] = process.argv.slice(2)
if (!shopsPath || !namesPath || !bldgDir || !outPath) {
  console.error(
    '使い方: node tools/plateau/large-facilities.ts <shops.json> <building-names.json> <data/bldg> <出力> [facilities.json]',
  )
  process.exit(1)
}

console.log(`大型施設の対象棟を決めます: ${shopsPath} + ${namesPath} → ${outPath}`)

/** 系列判定パターン（店名・建物名の先頭寄りで判定し、別物を拾わない） */
const CHAINS: [string, RegExp][] = [
  ['donki', /^((MEGA)?ドン[・･]?キホーテ|MEGAドンキUNY|ドン・キホーテUNY)/],
  ['aeon', /^イオン(モール|タウン|スタイル|フードスタイル|リカー)?($|[\s　店])/],
  ['yokado', /^イトーヨーカドー/],
  ['lalaport', /ららぽーと/],
  ['lalaterrace', /ららテラス/],
  ['ario', /^アリオ/],
  ['sevenpark', /セブンパーク/],
  ['costco', /^(コストコ|Costco)/i],
  ['ikea', /^IKEA($|[\s　])/i],
  ['nitori', /^ニトリ/],
  ['yodobashi', /^ヨドバシカメラ/],
  ['bic', /^(コジマ×)?ビックカメラ/],
  ['yamada', /^ヤマダデンキ/],
  ['edion', /^エディオン/],
  ['ks', /^ケーズデンキ/],
  ['nojima', /^ノジマ/],
  ['cainz', /^カインズ(ホーム)?/],
  ['kohnan', /^コーナン(PRO|プロ)?/],
  ['vivahome', /ビバホーム/],
  ['shimachu', /^島忠(ホーム|ホームズ)/],
  ['dcm', /^DCM($|[\s　])/],
  ['takashimaya', /^(高島屋|日本橋高島屋|日本橋髙島屋)/],
  ['mitsukoshi', /^三越($|[\s　店銀])/],
  ['daimaru', /^大丸($|[\s　店])/],
  ['matsuzakaya', /^松坂屋($|[\s　店])/],
  ['seibu', /(西武百貨店|西武池袋本店|西武渋谷店|旧西武渋谷店|西武新宿ペペ)/],
  ['tobu', /東武百貨店(?!総合)/],
  ['keio', /^京王百貨店/],
  ['odakyu', /^小田急(百貨店|ハルク)/],
  ['marui', /(マルイ(中野店|本館|メン)?$|上野マルイ|中野マルイ|錦糸町マルイ|北千住マルイ|新宿マルイ|マルイビル)/],
  ['lumine', /^ルミネ/],
  ['atre', /^アトレ/],
  ['parco', /^(渋谷Parco|PARCO|錦糸町PARCO|(渋谷|錦糸町|池袋|吉祥寺|調布|ひばりが丘)パルコ)/i],
  ['matsuya', /^松屋(銀座|浅草|本店)$/],
  ['hankyu', /^阪急(メンズ東京|大井町店)/],
  ['tokyuplaza', /^東急プラザ/],
  ['ginzasix', /^GINZA SIX$/],
  ['sunshine', /^サンシャインシティ/],
  ['divercity', /^ダイバーシティ東京/],
  ['laqua', /^ラクーア/],
  ['laforet', /^ラフォーレ原宿/],
  ['shibuya109', /^Shibuya 109$/],
  // 郊外・田舎地域で増えた大型商業施設
  ['yorkmart', /^ヨーク(マート|フーズ|ベニマル)/],
  ['lalagarden', /(ららガーデン|ララガーデン|LaLaガーデン)/i],
  ['life', /^(ライフ|LIFE)($|[\s　]|.+店$)/],
  ['okstore', /^(オーケー|OK)(ストア)?($|[\s　]|.+店$)/],
  ['summit', /^サミット(ストア|ストアー)?/],
  ['maruetsu', /^マルエツ(?!プチ)/],
  ['yaoko', /^ヤオコー/],
  ['seiyu', /^(西友|LIVIN|リヴィン)/],
  ['inageya', /^いなげや/],
  ['belc', /^ベルク(?!ス)/],
  ['belx', /^(ベルクス|BeL'X|Belx)/i],
  ['lopia', /^ロピア/],
  ['gyomu', /^業務スーパー/],
  ['olympic', /^オリンピック($|[\s　]|.+店$)/],
  ['tokyustore', /東急ストア/],
  ['tobustore', /^東武ストア/],
  ['keikyustore', /^京急ストア/],
  ['sotetsu', /^(相鉄ローゼン|そうてつローゼン)/],
  ['coop', /(コープみらい|ユーコープ|エーコープ|コープとうきょう|^コープ($|[\s　店]))/],
  ['beisia', /^ベイシア/],
  ['apita', /^(アピタ|ピアゴ)/],
  ['daiei', /^ダイエー/],
  ['maxvalu', /^(マックスバリュ|MaxValu)/i],
  ['kasumi', /^カスミ($|[\s　]|.+店$)/],
  ['mamiymart', /^マミーマート/],
  ['aoba', /^食品館あおば/],
  ['sanwa', /^(スーパー三和|三和|Sanwa)($|[\s　]|.+店$)/i],
  ['ozeki', /^(オオゼキ|スーパーオオゼキ|OZEKI)/i],
  ['comodi', /^(コモディイイダ|comodi-iida)/i],
  ['trial', /^(トライアル|Trial)($|[\s　店])/i],
  ['mitsuioutlet', /三井アウトレットパーク/],
  ['isetan', /^(伊勢丹|ISETAN)/i],
  ['sogo', /^そごう/],
  ['maruhiro', /^丸広/],
  ['kojima', /^コジマ($|[\s　]|.+店$)/],
  ['sofmap', /^ソフマップ/],
  ['joyfulhonda', /ジョイフル本田/],
  ['komeri', /^コメリ/],
  ['royalhome', /ロイヤルホームセンター/],
  ['keiyode2', /ケーヨーデイツー/],
  ['sekichu', /^セキチュー/],
  ['unidy', /^ユニディ/],
  ['doit', /^ドイト/],
  ['muji', /^無印良品/],
  ['uniqlo', /^ユニクロ/],
  ['shimamura', /^しまむら/],
  ['workman', /^ワークマン/],
  ['sportsdepo', /スポーツデポ/],
  ['xebio', /^(ゼビオ|スーパースポーツゼビオ)/],
  ['alpen', /^(アルペン|スポーツデポ)/],
  ['atrevi', /(アトレヴィ|atré vie|atre vie)/i],
  ['ikspiari', /^イクスピアリ/],
  ['dex', /^デックス東京ビーチ/],
  ['aquacity', /アクアシティ/],
  ['treccia', /トレッサ横浜/],
  ['joinus', /(JOINUS|ジョイナス)/i],
  ['cial', /^CIAL($|[\s　])/i],
  ['rise', /^(rise|ライズ)($|[\s　])/i],
  ['etomo', /^etomo($|[\s　])/i],
  ['odakyuox', /^Odakyu OX/i],
  ['keiostore', /^京王ストア/],
  ['peacock', /^ピーコックストア/],
  ['kinokuniya', /(紀ノ国屋|KINOKUNIYA)/i],
  ['fuji', /^(フジ|FUJI|Fuji)($|[\s　]|.+店$)/],
  ['ecos', /^エコス($|[\s　]|.+店$)/],
  ['top', /^(生鮮市場TOP|トップ)($|[\s　]|.+店$)/i],
  ['sendou', /^(せんどう|Sendo)/i],
  ['naritaya', /^ナリタヤ/],
  ['valor', /^バロー($|[\s　]|.+店$)/],
  ['wanzmall', /ワンズモール/],
  ['mona', /^MONA($|[\s　])/i],
  ['frente', /^フレンテ/],
  ['frel', /^フレル/],
  ['plare', /^プラーレ/],
  ['apire', /^アピレ/],
  ['southwood', /サウスウッド/],
  ['grandberry', /グランベリーパーク/],
  ['emio', /(エミオ|Emio)/i],
  ['beans', /^ビーンズ/],
  ['perie', /^(ペリエ|Perie)/i],
  ['shapo', /^シャポー/],
  ['celeo', /^セレオ/],
  ['ecuto', /^エキュート/],
  ['gransta', /^グランスタ/],
  ['terracemall', /テラスモール/],
  ['toho', /TOHOシネマズ/],
  ['aeoncinema', /イオンシネマ/],
  ['movix', /^MOVIX/i],
  ['unitedcinema', /ユナイテッド・シネマ/],
  ['cinema109', /109シネマズ/],
  // ゲームセンター系（コラボカフェ・たい焼き等の派生店や別物は末尾条件で除く）
  ['taito', /^タイトーF?ステーション/],
  ['gigo', /^(gigo|ギーゴ)($|[\s　0-9０-９号館店])/i],
  ['round1', /^(ラウンドワン|ROUND1)($|[\s　ス店])/i],
  ['adores', /^アドアーズ($|[\s　店])/],
  ['namco', /^ナムコ($|[\s　店])/],
  ['leisureland', /^(東京)?レジャーランド/],
  // チェーン・モール抜け漏れ監査で追加（2026-12-24。largeChain.ts と揃える）
  // チェーン・モール抜け漏れ監査で追加（2026-12-24。largeChain.ts と揃える）
  ['japanmeat', /^ジャパンミート/],
  ['bigyosan', /^ビッグヨーサン/],
  ['librekeisei', /^リブレ京成/],
  ['bayquarter', /^横浜ベイクォーター/],
  ['landmarkplaza', /^ランドマークプラザ/],
  ['marinewalk', /^Marine & Walk Yokohama/],
  ['asakusarox', /^浅草ROX/],
  ['yoshikei', /^吉池/],
  ['tokyusquare', /^(青葉台|中央林間)東急スクエア|^日吉東急/],
  ['presse', /^プレッセ/],
  ['susukino-tokyu', /^すすき野とうきゅう/],
  ['joshin', /^ジョーシン/],
  ['supervalue', /^スーパーバリュー/],
  ['landrome', /^ランドローム/],
  ['shoikago', /^しょいか[～〜~]?ご/],
  ['maibasket', /^まいばすけっと/],
  ['esupotto', /^エスポット/],
  ['vivamall', /^ビバモール/],
  ['frespo', /^フレスポ/],
  ['sunnymall', /^サニーモール/],
  ['iterras', /^アイテラス/],
  ['platz', /^プラッツ五香/],
  ['souq-makuhari', /^スーク海浜幕張/],
  ['prena-makuhari', /^プレナ幕張/],
  ['acrosplaza', /^アクロスプラザ/],
  ['cattleya-plaza', /^カトレアプラザ/],
  ['seafort', /^シーフォートスクエア/],
  ['shibans', /^シーバンス/],
  ['hiroo-plaza', /^広尾プラザ/],
  ['akafudado', /^赤札堂/],
  ['suzukiya', /^スーパーマーケット ?スズキヤ/],
  ['taiga', /^スーパー ?TAIGA/],
  ['selection', /^セレクション$/],
  ['marudai', /^マルダイスクエア/],
  ['yoshiya', /^よしや$/],
  ['furente-forte', /^フォルテ船橋/],
  ['stage-funabashi', /^Stage Funabashi/],
  ['cocoti', /^cocoti$/],
  ['petmall', /^PET MALL$/],
  ['anpanman-museum', /^横浜アンパンマンこどもミュージアム/],
  ['portplaza-chiba', /^ポートプラザちば/],
  ['parrette', /^パレッテ$/],
  ['sunsquare', /^サンスクエア$/],
  ['metropolaza', /^メトロプラザ$/],
  ['fukagawa-gatheria', /^深川ギャザリア/],
  ['aeon', /^(AEON|イオン(横浜|本牧|マリンピア|フードスタイル))/],
  ['donki', /^MEGAドンキUNY/],
  ['comodi', /^コモデティイイダ/],
  ['lumine', /^LUMINE/],
  ['mona', /^MONA新浦安/],
  ['santoku', /^(三徳|Santoku)($|[\s　])/],
  ['coop', /^(コープ市川|ちばコープ)/],
  ['belx', /^スーパーベルクス/],
  ['cial', /^CIAL横浜/],
  ['rise', /^rise[:：]/],
  ['takashimaya', /^髙島屋/],
  ['maruhiro', /^丸広百貨店/],
  // 施設固有の複合ビル・モール（2026-12-24。largeChain.ts と揃える）
  ['daiwa-shibuya', /^Daiwa渋谷スクエア/],
  ['hollywood-plaza', /^ハリウッドビューティプラザ/],
  ['premier-yokohama', /^プレミア ?ヨコハマ/],
  ['lionsplaza-kugahara', /^ライオンズプラザ久が原/],
  ['toyosu-prime', /^豊洲プライムスクエア/],
  ['kobikicho', /^木挽町広場/],
  ['new-shinbashi', /^NEWしんばしビル/],
  ['qplaza-harajuku', /^キュープラザ原宿/],
  ['petitmall-futatsugi', /^プチモールふたつぎ/],
  ['plaza-nakayama', /^プラザなかやま/],
  ['toranomon-hills', /^虎ノ門ヒルズ森タワー/],
  ['daiwa-azabu', /^Daiwa麻布テラス/],
  ['emall', /^eモール/],
  ['my-building', /^my$/i],
  ['tekko', /^TEKKO avenue/i],
  ['the-prime', /^THE PRIME$/i],
  ['toc', /^TOCビル/],
  ['islandmall', /^アイランドモール/],
  ['garden-air', /^ガーデン ?エアテラス/],
  ['skyplaza-akasaka', /^スカイプラザ赤坂/],
  ['forestterrace', /^フォレスト ?テラス ?明治神宮/],
  ['housquare-yokohama', /^ハウスクエア横浜/],
  ['palte-aobadai', /^パルテ青葉台/],
  ['yokohama-east', /^横浜イーストスクエア/],
  ['funabashi-square21', /^船橋スクエア21ビル/],
]
/** 施設データからも拾う系列（店データに無いものがあるため） */
const FACILITY_CHAINS = new Set(['taito', 'gigo', 'round1', 'adores', 'namco', 'leisureland'])
/** 飲み屋（居酒屋・バー等）の名前判定。バーガー・バーミヤン等の別物は除く */
const IZAKAYA_NAME =
  /(居酒屋|酒場|バル|ビアホール|ダイニングバー|スナック|パブ|焼鳥|やきとり|串焼|もつ焼|ホルモン|(^|[\s　])BAR($|[\s　])|バー$|バー[\s　])/i
const IZAKAYA_EXCLUDE = /(バーガー|バーミヤン|バーラト|ドラッグ|ガリバー|ユニバーサル|バーゲン|スナック菓子|お菓子)/
/** カテゴリ外装（パチンコ・飲み屋）の高さ上限。これを超える棟はテナント入居とみなす */
const CATEGORY_MAX_H = { pachinko: 40, izakaya: 25 } as const
const MIN_AREA = 120
/** これを超える高さはタワー下層の商業部分だけを覆う */
const TALL_HEIGHT = 80
const TALL_SHELL_H = 45
/** 汎用大型商業施設（系列不明）の下限 */
const GENERIC_MIN_AREA = 1500

interface Poly {
  pts: [number, number][]
  h: number
  area: number
  /** 用途クラス（BLU1 のみ。0 不明 / 3 店舗 等） */
  usage: number
}
const polys: Poly[] = []
for (const f of readdirSync(bldgDir)) {
  if (!f.endsWith('.bin')) continue
  const buf = readFileSync(join(bldgDir, f))
  const magic = buf.toString('latin1', 0, 4)
  if (magic !== 'BLD1' && magic !== 'BLU1') continue
  const head = magic === 'BLU1' ? 6 : 4
  const count = buf.readUInt32LE(4)
  let o = 8
  for (let b = 0; b < count; b++) {
    const n = buf.readUInt16LE(o)
    const h = buf.readUInt16LE(o + 2) / 10
    const usage = magic === 'BLU1' ? buf.readUInt16LE(o + 4) & 15 : 0
    o += head
    const pts: [number, number][] = []
    for (let i = 0; i < n; i++) {
      pts.push([buf.readFloatLE(o), buf.readFloatLE(o + 4)])
      o += 8
    }
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const [x1, z1] = pts[i]
      const [x2, z2] = pts[(i + 1) % n]
      area2 += x1 * z2 - x2 * z1
    }
    polys.push({ pts, h, area: Math.abs(area2) / 2, usage })
  }
}
console.log(`建物 ${polys.length} 棟`)

// 50mグリッド
const CELL = 50
const grid = new Map<string, number[]>()
polys.forEach((p, i) => {
  const xs = p.pts.map((q) => q[0])
  const zs = p.pts.map((q) => q[1])
  for (let gx = Math.floor(Math.min(...xs) / CELL); gx <= Math.floor(Math.max(...xs) / CELL); gx++) {
    for (let gz = Math.floor(Math.min(...zs) / CELL); gz <= Math.floor(Math.max(...zs) / CELL); gz++) {
      const key = `${gx}_${gz}`
      let list = grid.get(key)
      if (!list) grid.set(key, (list = []))
      list.push(i)
    }
  }
})

function inside(x: number, z: number, pts: [number, number][]): boolean {
  let c = false
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i]
    const [x2, z2] = pts[(i + 1) % pts.length]
    if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) c = !c
  }
  return c
}
function distSeg(x: number, z: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const l2 = dx * dx + dz * dz
  const t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)) : 0
  return Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t))
}
function match(x: number, z: number): number {
  const cand = new Set<number>()
  for (let gx = Math.floor(x / CELL) - 1; gx <= Math.floor(x / CELL) + 1; gx++) {
    for (let gz = Math.floor(z / CELL) - 1; gz <= Math.floor(z / CELL) + 1; gz++) {
      for (const i of grid.get(`${gx}_${gz}`) ?? []) cand.add(i)
    }
  }
  let best = -1
  let bestD = Infinity
  let bestArea = -1
  for (const i of cand) {
    const p = polys[i]
    const d = inside(x, z, p.pts)
      ? 0
      : Math.min(...p.pts.map((a, j) => distSeg(x, z, a, p.pts[(j + 1) % p.pts.length])))
    if (d <= 20 && (d < bestD || (d === bestD && p.area > bestArea))) {
      best = i
      bestD = d
      bestArea = p.area
    }
  }
  return best
}

// 候補点（店＋建物名）
interface Cand {
  x: number
  z: number
  name: string
  k?: number
  fromBuildingName?: boolean
  fromFacility?: boolean
}
const cands: Cand[] = []
const shops = (JSON.parse(readFileSync(shopsPath, 'utf8')) as { shops: Cand[] }).shops
for (const s of shops) cands.push(s)
if (facilitiesPath) {
  try {
    const facs = (JSON.parse(readFileSync(facilitiesPath, 'utf8')) as { facilities: Cand[] }).facilities
    for (const f of facs) cands.push({ ...f, fromFacility: true })
  } catch {
    console.log('施設データなし（ゲームセンター系列は店・建物名データのみで判定）')
  }
}
try {
  const names = (JSON.parse(readFileSync(namesPath, 'utf8')) as {
    buildings: [number, number, number, string][]
  }).buildings
  for (const [x, z, , name] of names) cands.push({ x, z, name, fromBuildingName: true })
} catch {
  console.log('建物名データなし（店データのみで判定）')
}

// 建物ごとに主張する系列を集める
const claims = new Map<number, Map<string, string>>() // poly index -> chain -> name
/** カテゴリ主張（パチンコ・飲み屋）。系列主張がある建物には当てない */
const categoryClaims = new Map<number, Map<string, string>>()
const genericNames = new Map<number, { name: string; priority: number }>()
const GENERIC_NAME =
  /(ショッピング|モール|MALL|百貨店|デパート|アウトレット|プラザ|スクエア|ガーデン|テラス|ヒルズ|コレド|COREDO|キラリナ|エキュート|グランスタ|ラフォーレ|Shibuya 109|ROX|サンシャイン|ダイバーシティ|ラクーア|GINZA SIX|松屋|阪急|東急プラザ|マルイ|パルコ|PARCO|アトレ|ルミネ)/i
const GENERIC_EXCLUDE =
  /(ホテル|レジデンス|マンション|健康プラザ|コミュニケーション・プラザ|大学|病院|体育館|劇場|美術館|博物館|図書館|会館テラス|プラザビル|スクエアビル)/
let matched = 0
let small = 0
for (const c of cands) {
  const name = (c.name || '').trim()
  if (!name) continue
  const hit = CHAINS.find(([, re]) => re.test(name))
  // 施設データはゲームセンター系列だけに使う（バンダイナムコの事務所等を拾わない）
  if (c.fromFacility && !(hit && FACILITY_CHAINS.has(hit[0]))) continue
  const isGenericShop = c.k === 1 // スーパー・百貨店・モール・卸売
  const isGenericName = c.fromBuildingName === true && GENERIC_NAME.test(name) && !GENERIC_EXCLUDE.test(name)
  // カテゴリ主張: パチンコ（k=7）・飲み屋（飲食 k=2 の名前判定）
  const category =
    c.k === 7
      ? 'pachinko'
      : c.k === 2 && IZAKAYA_NAME.test(name) && !IZAKAYA_EXCLUDE.test(name)
        ? 'izakaya'
        : null
  if (!hit && !category && !isGenericShop && !isGenericName) continue
  const pi = match(c.x, c.z)
  if (pi < 0) continue
  const poly = polys[pi]
  if (category && !hit) {
    if (poly.area < MIN_AREA || poly.h > CATEGORY_MAX_H[category]) continue
    let m = categoryClaims.get(pi)
    if (!m) categoryClaims.set(pi, (m = new Map()))
    if (!m.has(category)) m.set(category, name)
  } else if (hit) {
    // 研修センター・本社ビルや住宅名の「ルミネ○○」等、店舗でないものは系列主張にしない
    if (/研修|本社/.test(name)) continue
    if (hit[0] === 'lumine' && (poly.usage === 1 || poly.usage === 2)) continue
    matched++
    if (poly.area < MIN_AREA) {
      small++
      continue
    }
    let m = claims.get(pi)
    if (!m) claims.set(pi, (m = new Map()))
    if (!m.has(hit[0])) m.set(hit[0], name)
  } else if (
    poly.usage === 3 &&
    poly.area >= GENERIC_MIN_AREA &&
    poly.h >= 9 &&
    poly.h <= 70
  ) {
    // 建物名の方が施設名として正しいことが多いので優先する
    const priority = isGenericName ? 2 : 1
    const prev = genericNames.get(pi)
    if (!prev || priority > prev.priority) genericNames.set(pi, { name, priority })
  }
}

/** 汎用テクスチャの種類を名前から決める（決まらなければ名前のハッシュで分散） */
function genericChain(name: string): string {
  if (name.includes(' / ') && !/百貨店/.test(name)) return 'generic-mall'
  if (/(百貨店|デパート|松屋|阪急|三越|高島屋|大丸|伊勢丹)/.test(name)) return 'generic-department'
  if (/(GINZA SIX|ヒルズ|ガラス|キュープラザ|東急プラザ)/i.test(name)) return 'generic-glass'
  if (/(ROX|109|ラフォーレ|サンシャイン|ダイバーシティ|ラクーア|アミューズメント|ゲーム)/i.test(name))
    return 'generic-entertainment'
  if (/(スーパー|ストア|マーケット|ライフ|サミット|マルエツ|オーケー|西友|東急ストア|まいばすけっと|成城石井)/.test(name))
    return 'generic-panel'
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
  return ['generic-mall', 'generic-panel', 'generic-department', 'generic-glass'][hash % 4]
}

/** 足元ポリゴンの簡略化（Douglas-Peucker。頂点数が多い建物の容量と描画を抑える） */
function simplify(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length <= 4) return pts
  const keep = new Array<boolean>(pts.length).fill(false)
  keep[0] = keep[pts.length - 1] = true
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let maxD = 0
    let maxI = -1
    for (let i = a + 1; i < b; i++) {
      const d = distSeg(pts[i][0], pts[i][1], pts[a], pts[b])
      if (d > maxD) {
        maxD = d
        maxI = i
      }
    }
    if (maxI > 0 && maxD > eps) {
      keep[maxI] = true
      stack.push([a, maxI], [maxI, b])
    }
  }
  const out = pts.filter((_, i) => keep[i])
  return out.length >= 3 ? out : pts
}

const buildings: {
  chain: string
  chains?: string[]
  name: string
  h: number
  shellH?: number
  poly: number[]
}[] = []
const byChain = new Map<string, number>()
let mixed = 0
let generic = 0
let tallCapped = 0
function addBuilding(pi: number, chain: string, name: string, chains?: string[]): void {
  const p = polys[pi]
  const shellH = p.h > TALL_HEIGHT ? TALL_SHELL_H : undefined
  if (shellH) tallCapped++
  buildings.push({
    chain,
    ...(chains && chains.length >= 2 ? { chains } : {}),
    name,
    h: Math.round(p.h * 10) / 10,
    ...(shellH ? { shellH } : {}),
    poly: simplify(p.pts, 0.5).flatMap(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]),
  })
  byChain.set(chain, (byChain.get(chain) ?? 0) + 1)
}
for (const [pi, m] of claims) {
  if (m.size > 1) {
    // 駅ビル等の複数系列テナントは、1系列の色にはせず主張系列を chains に
    // 焼き込み、描画側で壁面を面分割して系列ごとに色と看板を分ける
    mixed++
    const name = [...m.values()].join(' / ')
    addBuilding(pi, genericChain(name), name, [...m.keys()])
    continue
  }
  const [[chain, name]] = [...m.entries()]
  addBuilding(pi, chain, name)
}
let categoryCount = 0
for (const [pi, m] of categoryClaims) {
  // 系列主張（複数系列の汎用化含む）がある建物にはカテゴリ外装を当てない
  if (claims.has(pi)) continue
  // パチンコと飲み屋が同居する場合はパチンコを優先する
  const category = m.has('pachinko') ? 'pachinko' : 'izakaya'
  const name = m.get(category)!
  // 同じ見た目ばかりにならないよう名前のハッシュで2種の配色に分ける
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
  categoryCount++
  addBuilding(pi, hash % 2 ? `${category}-2` : category, name)
}
for (const [pi, g] of genericNames) {
  if (claims.has(pi) || categoryClaims.has(pi)) continue
  generic++
  addBuilding(pi, genericChain(g.name), g.name)
}
buildings.sort((a, b) => a.chain.localeCompare(b.chain) || a.name.localeCompare(b.name))
writeFileSync(outPath, JSON.stringify({ buildings }))
console.log(
  `系列候補点の対応付け ${matched} 件、面積${MIN_AREA}m²未満で除外 ${small} 件、複数系列同居（面分割） ${mixed} 棟、パチンコ・飲み屋カテゴリ ${categoryCount} 棟、系列不明の汎用大型商業施設 ${generic} 棟、高層タワーの下層だけ覆う ${tallCapped} 棟`,
)
for (const [chain, n] of [...byChain.entries()].sort()) console.log(`  ${chain}: ${n} 棟`)
console.log(`合計 ${buildings.length} 棟 → ${outPath}`)
