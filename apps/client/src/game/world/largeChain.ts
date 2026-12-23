/**
 * 既存データで汎用（generic-*）になっている棟のうち、建物名から系列が
 * 一意に分かるものは、データ再生成を待たず系列外装へ振り替える。
 * 判定パターンは tools/plateau/large-facilities.ts の新規系列と揃える。
 *
 * 複数系列が同居する棟（名前が「イトーヨーカドー / ノジマ」の形）は
 * 1系列の色にすると嘘になるため単独振り替えはしないが、街のシンボルに
 * なる棟が大半なので汎用のままにもしない。壁面を周長で等分して系列ごとに
 * 色と看板を分ける（面分割。LargeFacilities.ts）。生成側は主張系列を
 * chains 配列で焼き込み、既存データは名前の「 / 」区切りから復元する。
 * 施設固有の複合ビル・モール（虎ノ門ヒルズ森タワー・TOCビル等25棟）は
 * 系列ではなく施設名そのものなので、1棟ずつ専用デザインへ振り替える。
 */
const GENERIC_REMAP: [string, RegExp][] = [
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
  // チェーン・モール抜け漏れ監査で追加（2026-12-24）
  // チェーン・モール抜け漏れ監査で追加（2026-12-24）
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
  // 施設固有の複合ビル・モール（2026-12-24。汎用104棟のうち施設名そのものの25棟。
  // 生成側 tools/plateau/large-facilities.ts にも同じパターンを入れてある）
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
export function remapGenericChain<T extends { chain: string; name: string }>(b: T): T {
  if (!b.chain.startsWith('generic-')) return b
  const hit = GENERIC_REMAP.find(([, re]) => re.test((b.name || '').trim()))
  return hit ? { ...b, chain: hit[0] } : b
}

/**
 * 同居棟の名前の各部分（「イトーヨーカドー / ノジマ」の各系列名）から
 * 系列IDを引く判定。生成側の主張系列IDと揃える（コジマ×ビックカメラは
 * 生成側でも bic 主張になる）。具体的な名前を先に置く。
 */
const CO_TENANT_CHAINS: [string, RegExp][] = [
  ['donki', /(MEGA)?ドン[・･]?キホーテ/],
  ['aeon', /イオン/],
  ['yokado', /イトーヨーカドー/],
  ['lalaport', /ららぽーと/],
  ['ario', /アリオ/],
  // 「コジマ×ビックカメラニトリホームズ宮原店」のように他系列名を含む
  // 店名があるため、ビックカメラ・コジマはニトリより先に判定する
  ['bic', /ビックカメラ/],
  ['kojima', /コジマ/],
  ['nitori', /ニトリ/],
  ['yodobashi', /ヨドバシ/],
  ['yamada', /ヤマダデンキ/],
  ['nojima', /ノジマ/],
  ['cainz', /カインズ/],
  ['kohnan', /コーナン/],
  ['vivahome', /ビバホーム/],
  ['shimachu', /島忠/],
  ['dcm', /^DCM($|[\s　])/],
  ['takashimaya', /(高島屋|髙島屋)/],
  ['seibu', /西武/],
  ['tobu', /東武/],
  ['keio', /京王百貨店/],
  ['odakyu', /小田急/],
  ['marui', /マルイ/],
  ['lumine', /(ルミネ|LUMINE)/i],
  ['atre', /アトレ/],
  ['parco', /(PARCO|パルコ)/i],
  ['matsuya', /松屋/],
  ['hankyu', /阪急/],
  ['divercity', /ダイバーシティ/],
  ['taito', /タイトー/],
  ['gigo', /(GiGO|ギーゴ)/i],
  ['round1', /(ラウンドワン|ROUND1)/i],
  ['namco', /ナムコ/],
  ['leisureland', /レジャーランド/],
]

/** 同居棟の名前から系列IDの一覧を復元する（2系列以上分かる場合だけ） */
export function coTenantChains(name: string): string[] {
  const parts = (name || '').split(' / ').map((s) => s.trim()).filter(Boolean)
  if (parts.length < 2) return []
  const chains: string[] = []
  for (const part of parts) {
    const hit = CO_TENANT_CHAINS.find(([, re]) => re.test(part))
    if (hit && !chains.includes(hit[0])) chains.push(hit[0])
  }
  return chains.length >= 2 ? chains : []
}

/**
 * 建物の外装系列の一覧。同居棟は生成側が焼き込んだ chains を優先し、
 * 無ければ名前から復元する。単独系列・汎用は [chain] の1要素。
 */
export function largeFacilityChains(b: { chain: string; name: string; chains?: string[] }): string[] {
  if (b.chains && b.chains.length >= 2) return [...new Set(b.chains)]
  if (b.chain.startsWith('generic-')) {
    const co = coTenantChains(b.name)
    if (co.length >= 2) return co
  }
  return [b.chain]
}

export interface PerimeterPiece {
  /** 元の辺の番号 */
  edge: number
  /** 辺の始点からの距離（m） */
  from: number
  to: number
  /** 割り当てられた系列の番号（chains の添字） */
  chainIndex: number
}

/**
 * 壁面の面分割: 足元ポリゴンの周長を系列数で等分し、各辺を境界で切って
 * 系列ごとに割り当てる。実物の同居棟も面で分かれているため、周方向に
 * 分けるのが一番実物らしく、どの方向から見ても各系列の面が見える。
 */
export function splitPerimeterSegments(edgeLengths: number[], count: number): PerimeterPiece[] {
  const total = edgeLengths.reduce((a, b) => a + b, 0)
  const pieces: PerimeterPiece[] = []
  if (total <= 0 || count < 1) return pieces
  const share = total / count
  let pos = 0
  edgeLengths.forEach((len, edge) => {
    let from = 0
    while (from < len - 1e-9) {
      const chainIndex = Math.min(count - 1, Math.floor((pos + from) / share))
      const boundary = (chainIndex + 1) * share - pos
      const to = Math.min(len, Math.max(from + 1e-6, boundary))
      pieces.push({ edge, from, to, chainIndex })
      from = to
    }
    pos += len
  })
  return pieces
}
