/**
 * 店の場所に、店っぽい見た目（看板・日よけ・ガラスの店先）を置く。
 * 場所と種類は tools/osm/extract_shops.py が OpenStreetMap から作った店データ。
 * エリア拡大に備え、全域 shops.json は一括読みせず、生成側が1kmタイルへ
 * 切り分けた shops/tiles/ をプレイヤー近傍だけ取得して配置し、離れたら
 * そのタイル分を捨てる（pointTiles.ts、docs/development.md L2）。
 * タイル本体は {shops, fronts} で、fronts は shops と同じ並び。
 * manifest が無い古いデータだけ、全域JSONを疑似タイル1枚として読む。
 * 店先は、建物の道路側の壁に沿わせて置く。壁の位置と向き・店先の幅はデータ作成時に PLATEAU の建物の足元から決めてある
 * （tools/plateau/shop-fronts.ts）。合う壁がない店は、店の点に一番近い道路の方を向けて置く。
 * 線路下の店など、店先の壁面が車道に大きく食い込む配置（壁面が車道の
 * 内側に 1m 以上入る、または中心が 0.5m 以上入り日よけの先端が 2.2m 以上
 * 入るもの）は、道路をふさいで見えるため描画しない。高架・橋の道路は
 * 平面で重なっても地面の店をふさがないので判定から外す。
 * 看板・ガラスは壁にほぼ密着、日よけと入口の段差は壁から外へ、袖看板は壁から直角に突き出す。
 * 種類ごとに InstancedMesh にまとめるので、描画命令は少しで済む。
 * 店舗数の多いトップ60チェーンと秋葉原の6チェーン（じゃんぱら・イオシス・ドスパラ・
 * ソフマップ・あきばお〜・モーゼスさんのケバブ）は店名で判定し、看板帯と日よけを
 * チェーン別の外観に差し替える（判定テーブルは CHAIN_PATTERNS、デザインは textures.ts の CHAIN_DESIGNS）。
 * 実店舗名は、看板帯の下部に重ねる名前プレートで出す。名前ごとに絵が違うため
 * 看板帯そのものは種類ごとの共有テクスチャのままにし、名前プレートだけ
 * タイル（400m）ごとのアトラスで近くの分だけ作って遠ざかったら捨てる
 * （BuildingSigns と同じ方式。名前が読める距離までしか作らない）。
 * 看板・日よけの絵の層もタイル単位で借りて返し（施設看板と同方式）、
 * 遭遇した全チェーン分を保持しない。低画質では層・アトラスとも半解像度で、
 * チャンクは16層級、保持マージンも短くする（textureMemory.ts。OOM 対策）。
 * 名前がない店と、業種名そのもの（「ラーメン」等）の店はプレートを出さず、
 * 業種名・一般名の看板だけになる。長い名前は文字を小さくし、それでも
 * 収まらなければ「…」で省略する。
 * 同じ壁（2.5m以内・同じ向き）にチェーン専用／業種別のカスタム看板がある店と
 * 重なる汎用看板（「飲食店」「お店」等）は出さない。同じ建物の複数テナントが
 * 同じ壁面に割り当てられて看板が重なって見えたため（2026-12-12）。
 * 同名・同チェーンの重複店も1つにまとめる。
 * タイル単位の距離カリングに加え、部品ごとに表示距離を分け（段差は近く、
 * 看板は遠くまで）、各メッシュは boundingSphere で視錐台カリングする。
 * 営業時間（extras/opening-hours.json。openingHours.ts）で店の明かりを点け消しする。
 * 営業中は看板・袖看板・名前プレートが発光しガラスの店先が暖色に光り、
 * 閉店中は発光がほぼ消えて店先はシャッター（横の筋・左右のガイドレール・
 * 下端バー・中央の錠前のある灰色の板）になる。看板・袖看板・名前プレート・
 * 日よけも拡散色を落とし、昼でも閉店中と分かるようにする
 * （看板自体は消えず、無点灯で色の沈んだ看板として見える。2026-12-19、
 * 閉店後もテクスチャ側が開店中のままに見える指摘への対応。2026-12-24に
 * 日よけ・看板の減光とシャッターの部品描き分けを追加）。
 * 開閉の境界では12分（ゲーム内時間）かけてシャッターが上から下りる／上がる
 * 段階表示にし、瞬間移動して見えないようにする（openingHours.ts）。
 * 営業時間が不明な店は住宅以外として10:00-20:00を既定にするため、
 * 不明な店も20時以降はシャッターが下りる。24時間営業の店は下りない。
 * 発光の強さは glare.ts で抑え、高画質のブルームで白飛びしないようにする。
 * インスタンスごとの明暗は aLit 属性でシェーダーの emissive に掛け、
 * 時刻が2分刻みの区切りを跨いだときだけ近くのタイル分を書き換える。
 *   0 コンビニ / 1 スーパー / 2 飲食 / 3 小売 / 4 薬局 / 5 銀行・郵便
 *   6 ゲームセンター / 7 パチンコ・スロット（leisure / amenity=gambling から）
 */
import * as THREE from 'three'
import { loadJsonCached } from './dataCache.ts'
import { TextureLayers, type LayerRef } from './textureLayers.ts'
import { atlasLayout, layerSpec, retainedMargin } from './textureMemory.ts'
import type { RoadNetwork } from '@shutoko/shared'
import {
  awningTexture,
  chainAwningTexture,
  chainSignTexture,
  drawSignNamePlate,
  shopSignTexture,
  type ShopChain,
} from './textures.ts'
import type { Terrain } from './Terrain.ts'
import { inFrontRect, type FrontDir, sortByDistance } from './frontFilter.ts'
import {
  DEFAULT_NON_RESIDENTIAL,
  OpeningHoursIndex,
  openFractionAt,
  realWeekday,
  type OpeningSchedule,
} from './openingHours.ts'
import { SHOP_SIGN_EMISSIVE, shopGlassEmissive } from '../glare.ts'
import { LEGACY_TILE_KEY, PointTileResident, PointTileSource } from './pointTiles.ts'

/** 閉店中の発光の残り（0だと真っ黒に潰れるため僅かに残す） */
const CLOSED_LIT = 0.04

/**
 * インスタンス（名前プレートは頂点）ごとの aLit 属性で emissive を絞る。
 * 閉店中は拡散色も落とし、昼でも無点灯で色の沈んだ看板として見せる。
 */
function applyLitPatch(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aLit;\nvarying float vLit;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLit = aLit;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLit;')
      .replace(
        '#include <map_fragment>',
        '#include <map_fragment>\ndiffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.2, 0.8, vLit));',
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vLit;',
      )
  }
  mat.customProgramCacheKey = () => 'shop-lit'
}

/**
 * ガラスの店先専用。閉店中（aLit が小さい）は拡散色をシャッターに差し替える。
 * 横の筋（約13cm間隔）・縦の継ぎ目・下端のレール・足元の汚れを描き、
 * 粗さを上げて金属感を落とすので、閉店後もガラスの映り込みで
 * 開店中に見えない。営業中は従来どおり暖色に光るガラス店先になる。
 * 店先の板は高さ2.3m・幅は店ごとに違うため、筋は uv の縦で数える。
 */
function applyShutterPatch(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aLit;\nvarying float vLit;\nvarying vec2 vShopUv;',
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLit = aLit;\nvShopUv = uv;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLit;\nvarying vec2 vShopUv;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float shopOpen = smoothstep(0.04, 1.0, vLit);
        {
          // シャッターは上から下りる。開閉の途中（vLit が中間）では
          // 上側だけシャッターで覆われ、下側に店内が見える段階表示になる
          float coverEdge = shopOpen; // シャッター下端の uv.y（0=全閉、1=全開）
          float covered = step(coverEdge, vShopUv.y);
          // 横の筋（約13cm間隔）: 上面が明るく下面が影になる段差
          float slatPhase = fract(vShopUv.y * 18.0);
          float slat = 0.72 + 0.28 * smoothstep(0.0, 0.25, slatPhase) - 0.18 * smoothstep(0.75, 1.0, slatPhase);
          // 縦の継ぎ目（幅の4分割）と左右端のガイドレール
          float seamDist = abs(fract(vShopUv.x * 4.0) - 0.5);
          float seam = 1.0 - 0.22 * (1.0 - smoothstep(0.0, 0.02, seamDist));
          float rail = 1.0 - 0.38 * (1.0 - smoothstep(0.0, 0.018, min(vShopUv.x, 1.0 - vShopUv.x)));
          vec3 shutter = vec3(0.47, 0.49, 0.51) * slat * seam * rail;
          // 上端の巻き取りボックス帯と、足元の汚れ
          shutter *= 1.0 - 0.3 * step(0.965, vShopUv.y);
          shutter *= 0.8 + 0.2 * smoothstep(0.0, 0.22, vShopUv.y);
          // シャッター下端バー（開閉の途中でも下端が分かる太い横材）
          float bottomBar = 1.0 - smoothstep(0.0, 0.028, abs(vShopUv.y - coverEdge));
          shutter *= 1.0 - 0.42 * bottomBar;
          // 中央下部の錠前プレート（全閉のときだけ。開いている途中は下端バーと一緒に動く位置）
          float lockPlate = step(abs(vShopUv.x - 0.5), 0.022) * step(abs(vShopUv.y - coverEdge - 0.045), 0.03) * step(shopOpen, 0.02);
          shutter = mix(shutter, vec3(0.16, 0.16, 0.17), lockPlate * 0.85);
          diffuseColor.rgb = mix(diffuseColor.rgb, shutter, covered);
        }`,      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.62, roughnessFactor, shopOpen);',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = mix(0.05, metalnessFactor, shopOpen);',
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vLit;',
      )
  }
  mat.customProgramCacheKey = () => 'shop-shutter'
}

/** 時刻（時）から2分刻みの区切り番号。曜日は現実の今日 */
function litBucketOf(hour: number): number {
  return realWeekday() * 720 + Math.floor((((hour % 24) + 24) % 24) * 30)
}

/**
 * aLit の値。開閉の境界から12分（ゲーム内時間）かけて 0〜1 が移るため、
 * シャッターが上から下りる／上がる段階表示になる（openingHours.ts）。
 * 全閉でも発光の残り CLOSED_LIT だけ残す（真っ黒に潰れないため）。
 */
function litFactor(schedule: OpeningSchedule, bucket: number): number {
  const weekday = Math.floor(bucket / 720)
  const minutes = (bucket % 720) * 2
  const open = openFractionAt(schedule, weekday, minutes)
  return CLOSED_LIT + (1 - CLOSED_LIT) * open
}

interface Shop {
  x: number
  z: number
  k: number
  name: string
  /** shop / amenity タグの値と cuisine タグ（再生成後のデータにだけ入る） */
  t?: string
  c?: string
}

/** 種類ごとの店先の幅（m）と日よけの色 */
const SHOP_STYLE: { w: number; awning: number }[] = [
  { w: 8, awning: 0x1a7a4a },
  { w: 14, awning: 0x1d4e9e },
  { w: 5.5, awning: 0xa03c26 },
  { w: 5.5, awning: 0x44506a },
  { w: 6.5, awning: 0x0e7a8a },
  { w: 7, awning: 0x123a6e },
  { w: 10, awning: 0x14264c }, // ゲームセンター: 紺
  { w: 12, awning: 0xc8102e }, // パチンコ: 赤
]

/**
 * 店名からチェーンを判定する（表記ゆれ・「○○店」付きも拾う）。
 * 判定順序が大事なもの: ローソンストア100・ナチュラルローソンは通常ローソンより先。
 * セブン銀行はコンビニではないのでセブン-イレブン表記だけ。松屋は西松屋・松屋銀座・松屋酒店等を
 * 除くため名前そのものだけ、ポニー・大黒屋は名前そのものだけ、ライフはライフ薬局等を除く前方一致。
 */
const CHAIN_PATTERNS: [RegExp, ShopChain][] = [
  [/セブン[-ー]?イレブン/, 'seven'],
  [/ファミリーマート|familymart/i, 'family'],
  [/ナチュラルローソン|naturallawson/i, 'natural-lawson'],
  [/ローソンストア100|lawsonstore100|100円lawson/i, 'lawson100'],
  [/ローソン|lawson/i, 'lawson'],
  [/まいばすけっと/, 'maibasket'],
  [/ミニストップ/, 'ministop'],
  [/スターバックス|starbucks/i, 'starbucks'],
  [/ドトール|doutor/i, 'doutor'],
  [/^松屋$/, 'matsuya'],
  [/マクドナルド|mcdonald/i, 'mcdonalds'],
  [/タリーズ|tully/i, 'tullys'],
  [/ソフトバンク|softbank/i, 'softbank'],
  [/みずほ銀行/, 'mizuho'],
  [/ドコモショップ|docomo/i, 'docomo'],
  [/^ポニー$/, 'pony'],
  [/すき家|sukiya/i, 'sukiya'],
  [/^auショップ/i, 'au'],
  [/吉野家/, 'yoshinoya'],
  [/ベローチェ|veloce/i, 'veloce'],
  [/マツモトキヨシ|matsumotokiyoshi/i, 'matsukiyo'],
  [/サイゼリヤ|saizeriya/i, 'saizeriya'],
  [/coco壱番屋/i, 'cocoichi'],
  [/サンマルク|saintmarc/i, 'saintmarc'],
  [/三菱UFJ銀行/i, 'mufg'],
  [/モスバーガー|モスカフェ|mosburger/i, 'mos'],
  [/日高屋/, 'hidakaya'],
  [/ダイソー|daiso/i, 'daiso'],
  [/富士そば/, 'fujisoba'],
  [/エクセルシオール|excelsior/i, 'excelsior'],
  [/newdays/i, 'newdays'],
  [/トモズ|tomod/i, 'tomods'],
  [/三井住友銀行/, 'smbc'],
  [/ルノアール/, 'renoir'],
  [/^ガスト(?!ロ)|レストランガスト/, 'gusto'],
  [/マルエツプチ/, 'maruetsu'],
  [/スギ薬局/, 'sugi'],
  [/カフェ・?ド・?クリエ|cafedecrie/i, 'crie'],
  [/ココカラ/, 'cocokara'],
  [/pronto/i, 'pronto'],
  [/ほっともっと/, 'hottomotto'],
  [/ケンタッキー|kfc/i, 'kfc'],
  [/りそな銀行|resona/i, 'resona'],
  [/福太郎/, 'fukutaro'],
  [/ユニクロ|uniqlo/i, 'uniqlo'],
  [/ジョナサン/, 'jonathan'],
  [/小諸そば/, 'komoro'],
  [/デイリーヤマザキ/, 'daily-yamazaki'],
  [/カクヤス/, 'kakuyasu'],
  [/なか卯/, 'nakau'],
  [/^牛角/, 'gyukaku'],
  [/鳥貴族/, 'torikizoku'],
  [/^ライフ(?!薬局)/, 'life'],
  [/オリジン弁当|キッチンオリジン/, 'origin'],
  [/成城石井/, 'seijo'],
  [/デニーズ|denny/i, 'dennys'],
  [/ドミノ|domino/i, 'dominos'],
  [/フレッシュネス|freshness/i, 'freshness'],
  [/大戸屋/, 'ootoya'],
  [/^大黒屋;?$/, 'daikokuya'],
  // 秋葉原の6チェーン。似た名前の別店舗を拾わないよう、すべて名前の先頭から判定する
  // （モーゼスさんのケバブは他のケバブ店と区別するためフルネームの先頭一致）
  [/^じゃんぱら/, 'janpara'],
  [/^イオシス/, 'iosys'],
  [/^ドスパラ/, 'dospara'],
  [/^ソフマップ/, 'sofmap'],
  [/^あきばお[〜ー~]/, 'akibao'],
  [/^モーゼスさんのケバブ/, 'moses-kebab'],
  // スーパー系チェーン。イオンはライオン薬局・銀座ライオン・ムーセイオン等を
  // 拾わないよう名前の先頭から判定し、イオシス（先に判定済み）とも分ける。
  // リコスは「スーパーマーケット リコス」表記があるので先頭一致にしない
  [/^イオン(?!シス)(?!.*郵便局)/, 'aeon'],
  [/^ヨークマート/, 'york-mart'],
  [/^ヨークフーズ/, 'york-foods'],
  [/リコス/, 'ricos'],
  // ドラッグストア・銀行の追加チェーン（件数の多いものだけ）
  [/ウエルシア/, 'welcia'],
  [/サンドラッグ/, 'sundrug'],
  [/ツルハ/, 'tsuruha'],
  [/セイムス/, 'seims'],
  [/ダイコクドラッグ/, 'daikoku-drug'],
  [/ゆうちょ銀行/, 'yucho'],
  // 追加チェーン（今回の5チェーン＋件数順の拡大＋ドミナント出店型。
  // 一般名詞・信用金庫・曖昧な名前は除外し、似た名前の別店舗を拾わないよう先頭一致を基本にする）
  [/^焼肉ライク/, 'yakiniku-like'],
  [/^ラーメン二郎/, 'ramen-jiro'],
  [/^丸亀製麺/, 'marugame'],
  [/^はなまるうどん/, 'hanamaru'],
  [/^(らあめん花月|ラーメン花月)/, 'kagetsu'],
  [/^ゆで太郎/, 'yudetaro'],
  [/^キャンドゥ/, 'cando'],
  [/^サブウェイ/, 'subway'],
  [/^やよい軒/, 'yayoiken'],
  [/^バーガーキング/, 'burger-king'],
  [/^マルエツ(?!プチ)/, 'maruetsu-full'],
  [/^無印良品/, 'muji'],
  [/^珈琲館/, 'kohikan'],
  [/^てんや/, 'tenya'],
  [/^ドン・キホーテ/, 'donki'],
  [/^(どらっぐ|ドラッグ)? ?ぱぱす/, 'papas'],
  [/^TSUTAYA/, 'tsutaya'],
  [/^サーティワン/, 'baskin'],
  [/^上島珈琲店/, 'ueshima'],
  [/^ブックオフ/, 'bookoff'],
  [/^ホワイト急便/, 'white-kyubin'],
  [/^かつや/, 'katsuya'],
  [/^サミット/, 'summit'],
  [/^魚民/, 'uomin'],
  [/^ちよだ鮨/, 'chiyoda-sushi'],
  [/^青山フラワーマーケット/, 'aoyama-flower'],
  [/^肉のハナマサ/, 'hanamasa'],
  [/^ミスタードーナツ/, 'mister-donut'],
  [/^QBハウス/, 'qb-house'],
  [/^いきなり！?ステーキ/, 'ikinari'],
  [/^磯丸水産/, 'isomaru'],
  [/^サイクルスポット/, 'cycle-spot'],
  [/^バーミヤン/, 'bamiyan'],
  [/^おかしのまちおか/, 'okashi-machioka'],
  [/^ABC(マート|[- ]?[Mm][Aa][Rr][Tt])/, 'abc-mart'],
  [/^オーケーストア/, 'ok-store'],
  [/^洋服の青山/, 'aoyama-cloth'],
  [/^メガネスーパー/, 'megane-super'],
  [/^築地銀だこ/, 'gindaco'],
  [/^はんこ屋さん21/, 'hanko21'],
  [/^東急ストア/, 'tokyu-store'],
  [/^コメダ珈琲店/, 'komeda'],
  [/^セリア/, 'seria'],
  [/^ロイヤルホスト/, 'royal-host'],
  [/^餃子の王将/, 'gyoza-ohsho'],
  [/^すしざんまい/, 'sushizanmai'],
  [/^日本調剤/, 'nihon-chozai'],
  [/^ピザハット/, 'pizza-hut'],
  [/^目利きの銀次/, 'mekiki-ginji'],
  [/^リンガーハット/, 'ringer-hut'],
  [/^天下一品/, 'tenkaippin'],
  [/^スシロー/, 'sushiro'],
  [/^ワイモバイル/, 'ymobile'],
  [/^てけてけ/, 'teketeke'],
  [/^業務スーパー/, 'gyomu-super'],
  [/^(しゃぶしゃぶ)?温野菜/, 'on-yasai'],
  [/^串カツ田中/, 'kushikatsu-tanaka'],
  [/^カルディ/, 'kaldi'],
  [/^ビックカメラ/, 'bic-camera'],
  [/^Pepper Lunch/, 'pepper-lunch'],
  [/^日乃屋カレー/, 'hinoya'],
  [/^星乃珈琲店/, 'hoshino'],
  [/^アクセア/, 'accea'],
  [/^AOKI/, 'aoki'],
  [/^白洋舎/, 'hakuyosha'],
  [/^銀座コージーコーナー/, 'cozy-corner'],
  [/^テング酒場/, 'tengu-sakaba'],
  [/^大阪王将/, 'osaka-ohsho'],
  [/^スリーエフ/, 'three-f'],
  [/^元祖寿司/, 'ganso-sushi'],
  [/^オリンピック/, 'olympic'],
  [/^一風堂/, 'ippudo'],
  [/^きらぼし銀行/, 'kirahoshi'],
  [/^くら寿司/, 'kura-sushi'],
  [/^さぼてん/, 'saboten'],
  [/^養老乃瀧/, 'yoro-no-taki'],
  [/^丼丸/, 'donmaru'],
  [/^西友/, 'seiyu'],
  [/^ねぎし/, 'negishi'],
  [/^(mini ?)?ピアゴ/, 'piago'],
  [/^一蘭/, 'ichiran'],
  [/^はなの舞/, 'hanano-mai'],
  [/^福しん/, 'fukushin'],
  [/^ディスクユニオン/, 'disk-union'],
  [/^とらふぐ亭/, 'torafugu-tei'],
  [/^三井住友信託銀行/, 'smbc-trust'],
  [/^アコム/, 'acom'],
  [/^ゴーゴーカレー/, 'gogo-curry'],
  [/^東日本銀行/, 'higashi-nippon-bank'],
  [/^叙々苑/, 'jojoen'],
  [/^パレットプラザ/, 'palette-plaza'],
  [/^ヤマザキショップ/, 'yamazaki-shop'],
  [/^壱角家/, 'ikkakuya'],
  [/^ピーコックストア/, 'peacock'],
  [/^オオゼキ/, 'ozeki'],
  [/^ファーストキッチン/, 'first-kitchen'],
  [/^魚がし日本一/, 'uogashi'],
  [/^(BRITISH PUB )?HUB/, 'hub'],
  [/^ターリー屋/, 'thali-ya'],
  [/^木曽路/, 'kisoji'],
  [/^牛繁/, 'gyushige'],
  [/^Blue Bottle Coffee/, 'blue-bottle'],
  [/^やまや/, 'yamaya'],
  [/^大勝軒/, 'taishoken'],
  [/^Re\.Ra\.Ku/, 'reraku'],
  [/^GU$/, 'gu'],
  [/^ヨドバシカメラ/, 'yodobashi'],
  [/^コモディイイダ/, 'comodi-iida'],
  [/^ロッテリア/, 'lotteria'],
  [/^とり鉄/, 'toritetsu'],
  [/^庄や/, 'shoya'],
  [/^ポプラ/, 'poplar'],
  [/^金の蔵/, 'kin-no-kura'],
  [/^土間土間/, 'domadoma'],
  [/^白木屋/, 'shirokiya'],
  [/^Zara/, 'zara'],
  [/^クオール/, 'qol'],
  [/^エイチ・アイ・エス/, 'his'],
  [/^しまむら/, 'shimamura'],
  [/^塚田農場/, 'tsukada'],
  [/^笑笑/, 'wara-wara'],
  [/^ゲオ/, 'geo'],
  [/^もうやんカレー/, 'moyan'],
  [/^ニトリ/, 'nitori'],
  [/^メガネストアー/, 'megane-store'],
  [/^しんぱち食堂/, 'shinpachi'],
  [/^ココス/, 'cocos'],
  [/^やなか珈琲店/, 'yanaka-coffee'],
  [/^セイジョー/, 'seijo-drug'],
  [/^丸善/, 'maruzen'],
  [/^不二家/, 'fujiya'],
  [/^ミネドラッグ/, 'mine-drug'],
  [/^ヤマダデンキ/, 'yamada-denki'],
  [/^JTB/, 'jtb'],
  [/^Gucci/, 'gucci'],
  [/^楽天モバイル/, 'rakuten-mobile'],
  [/^ハローストレージ/, 'hello-storage'],
  [/^一軒め酒場/, 'ikkenme'],
  [/^セカンドストリート/, 'second-street'],
  [/^おたからや/, 'otakaraya'],
  [/^鳴門鯛焼本舗/, 'naruto-taiyaki'],
  [/^山内農場/, 'yamauchi-nojo'],
  [/^博多劇場/, 'hakata-gekijo'],
  [/^みどりの窓口/, 'midori-no-madoguchi'],
  [/^松のや/, 'matsu-no-ya'],
  [/^世界の山ちゃん/, 'sekai-no-yamachan'],
  [/^BECK'S COFFEE/, 'becks'],
  [/^かぶら屋/, 'kaburaya'],
  [/^文化堂/, 'bunkado'],
  [/^Segafredo/, 'segafredo'],
  [/^赤札堂/, 'akafudado'],
  [/^Big-A/, 'big-a'],
  [/^靴専科/, 'kutsu-senka'],
  [/^さくら水産/, 'sakura-suisan'],
  [/^駿河屋/, 'surugaya'],
  [/^(三徳|Santoku)/, 'santoku'],
  [/^Bio C/, 'bio-c-bon'],
  [/^陳麻家/, 'chinmanya'],
  [/^京樽/, 'kyotaru'],
  [/^買取大吉/, 'kaitori-daikichi'],
  [/^ハンズ/, 'hands'],
  [/^つじ田/, 'tsujita'],
  [/^(ポニークリーニング|クリーニングポニー)/, 'pony-cleaning'],
  [/^魚金/, 'uokin'],
  [/^いろり庵きらく/, 'iori-an'],
  [/^K-[Bb][Oo][Oo][Kk][Ss]/, 'k-books'],
  [/^3COINS/, '3coins'],
  [/^(洋麺屋 ?)?五右衛門/, 'goemon'],
  [/^リバティー/, 'liberty-akiba'],
  [/^アニメイトカフェ/, 'animate-cafe'],
  [/^アニメイト(?!カフェ)/, 'animate'],
  [/^PCコンフル/, 'pc-comfull'],
  [/^カードラボ/, 'card-labo'],
  [/^ツクモ/, 'tsukumo'],
  [/^めいどりーみん/, 'maidreamin'],
  [/^靴のダイワ/, 'kutsu-daiwa'],
  [/^舟和/, 'funawa'],
  [/^宝島24/, 'takarajima24'],
  [/^らしんばん/, 'lashinbang'],
  [/^まんだらけ/, 'mandarake'],
  [/^ゲーマーズ/, 'gamers'],
]

/**
 * 業種別の大体の看板（チェーン判定に当たらなかった店だけ）。
 * 現行データには cuisine 等のタグが保存されていないため、店名のキーワードと
 * 大分類 k で判定する。誤判定を避けるため、大分類が合わないものは除く
 * （例: 「寿司」を含む小売店、「パン」を含むジャパン）。
 * 判定順序が大事なもの: 中華そばはそば・中華より先にラーメン、
 * 居酒屋は酒屋より先、洋麺屋は麺屋に含めない、浪花屋は花屋に含めない。
 * 第3要素は対象の大分類（省略時は全部）。
 */
const GENRE_PATTERNS: [RegExp, ShopChain, number[]?][] = [
  [/ラーメン|らーめん|拉麺|つけ麺|中華そば|(?<!洋)麺屋/, 'genre-ramen', [2, 3]],
  [/寿司|鮨|すし|寿し/, 'genre-sushi', [2, 3]],
  [/そば|蕎麦|うどん/, 'genre-soba', [2]],
  [/焼肉|焼き肉|ホルモン/, 'genre-yakiniku', [2, 3]],
  [/焼鳥|焼き鳥|やきとり|串焼|もつ焼/, 'genre-yakitori', [2]],
  [/居酒屋|酒場|ダイニングバー|バル$/, 'genre-izakaya', [2, 3]],
  [/イタリア|ピッツ|ピザ|パスタ|トラットリア|リストランテ|オステリア/, 'genre-italian', [2, 3]],
  [/中華|餃子|四川|中国料理|台湾料理|香港|上海|北京/, 'genre-chinese', [2]],
  [/カレー|curry|インド料理|ネパール/i, 'genre-curry', [2]],
  [/韓国|コリアン/, 'genre-korean', [2, 3]],
  [/タイ料理|ベトナム|アジアン|エスニック|ケバブ/, 'genre-asian', [2]],
  [/とんかつ|トンカツ|かつ丼|カツ丼/, 'genre-tonkatsu', [2, 3]],
  [/天ぷら|天麩羅|天丼/, 'genre-tempura', [2]],
  [/うなぎ|鰻/, 'genre-unagi', [2]],
  [/お好み焼|もんじゃ|たこ焼/, 'genre-okonomiyaki', [2]],
  [/しゃぶ|すき焼き|もつ鍋|モツ鍋|火鍋/, 'genre-nabe', [2]],
  [/バーガー|burger|ハンバーグ/i, 'genre-burger', [2]],
  [/カフェ|cafe|喫茶|珈琲|コーヒー/i, 'genre-cafe', [2, 3]],
  [/パン屋|焼きたてパン|ベーカリー|bakery|ブーランジェリー|パン工房|パン店/i, 'genre-bakery', [1, 2, 3]],
  [/ケーキ|パティスリー|洋菓子/, 'genre-cake', [2, 3]],
  [/和菓子|甘味処|たい焼き|団子|大福|どら焼/, 'genre-wagashi', [2, 3]],
  [/弁当|おにぎり/, 'genre-bento', [2, 3]],
  [/バー$|bar$|スナック|パブ|pub$/i, 'genre-bar', [2, 3]],
  [/薬局|ドラッグ|くすり|薬店/, 'genre-pharmacy', [3, 4]],
  [/美容室|美容院|ヘアサロン|理容|バーバー/, 'genre-salon', [3]],
  [/クリニック|医院|歯科|眼科|内科|外科|整骨院|接骨院|鍼灸/, 'genre-clinic', [3, 4]],
  [/書店|本屋|ブック|book/i, 'genre-book', [2, 3]],
  [/(?<!浪)花屋|フラワー|生花|花店/, 'genre-flower', [2, 3, 4]],
  [/酒店|酒販|リカー|ワインショップ|(?<!居)酒屋/, 'genre-liquor', [2, 3]],
  [/精肉|肉屋/, 'genre-meat', [2, 3]],
  [/鮮魚|魚屋|魚店/, 'genre-fish', [2, 3]],
  [/八百屋|青果/, 'genre-greengrocer', [2, 3]],
  [/カラオケ/, 'genre-karaoke', [2, 3]],
  [/郵便局/, 'genre-post', [3, 5]],
  [/銀行|信用金庫/, 'genre-bank', [3, 5]],
  // 業種別看板の追加分。順序: クリーニングは洋服より先、電気店は写真館より先
  [/クリーニング|コインランドリー|ランドリー|laundry/i, 'genre-cleaning', [2, 3]],
  [/電気(店|商会|$)|電器|家電|カメラ|パソコン/, 'genre-electronics', [3]],
  [/洋服|服屋|ファッション|アパレル|衣料|ブティック|洋品|呉服|着物/, 'genre-clothing', [3]],
  [/家具|インテリア|ホームセンター/, 'genre-furniture', [3]],
  [/文具|文房具|画材/, 'genre-stationery', [3]],
  [/玩具|おもちゃ|ホビー|模型/, 'genre-toy', [3]],
  [/自転車|サイクル|ゴルフ|釣具|スポーツ用品/, 'genre-cycle', [3]],
  [/メガネ|眼鏡|コンタクトレンズ|補聴器/, 'genre-glasses', [3]],
  [/宝石|ジュエリー|時計店|貴金属|質屋|買取/, 'genre-jewelry', [2, 3]],
  [/自動車|タイヤ|モータース|整備工場|カー用品/, 'genre-car-service', [3]],
  [/マッサージ|整体|エステ|ネイル|リラクゼーション/, 'genre-massage', [3]],
  [/写真|フォト|スタジオ/, 'genre-photo', [3]],
  [/葬儀|葬祭|仏壇/, 'genre-funeral', [3]],
  [/靴|シューズ/, 'genre-shoe', [2, 3]],
  [/(?<!トヨ)ペット|動物病院/, 'genre-pet', [3]],
]

/** 大分類だけで業種が決まるもの（名前で判定できなかった店の受け皿） */
const GENRE_BY_KIND: Record<number, ShopChain> = {
  0: 'genre-convenience',
  1: 'genre-supermarket',
  4: 'genre-pharmacy',
  5: 'genre-bank',
  6: 'genre-game',
  7: 'genre-pachinko',
}


/**
 * shop / amenity / cuisine タグからの業種判定（extract_shops.py の再生成後に効く。
 * 現行データにはタグが保存されていないため、今は店名キーワード判定が主）。
 */
const GENRE_TAG_PATTERNS: [RegExp, ShopChain][] = [
  [/ramen|noodle/, 'genre-ramen'],
  [/sushi/, 'genre-sushi'],
  [/soba|udon/, 'genre-soba'],
  [/yakiniku|bbq|korean_barbecue/, 'genre-yakiniku'],
  [/yakitori/, 'genre-yakitori'],
  [/izakaya/, 'genre-izakaya'],
  [/italian|pizza|pasta/, 'genre-italian'],
  [/chinese|dumpling|dim_sum/, 'genre-chinese'],
  [/curry|indian|nepalese/, 'genre-curry'],
  [/korean/, 'genre-korean'],
  [/thai|vietnamese|asian|kebab|turkish/, 'genre-asian'],
  [/tonkatsu/, 'genre-tonkatsu'],
  [/tempura/, 'genre-tempura'],
  [/unagi|eel/, 'genre-unagi'],
  [/okonomiyaki|takoyaki/, 'genre-okonomiyaki'],
  [/shabu|hot_pot|sukiyaki/, 'genre-nabe'],
  [/burger/, 'genre-burger'],
  [/^cafe$|coffee/, 'genre-cafe'],
  [/^bakery$|pastry/, 'genre-bakery'],
  [/cake|confectionery/, 'genre-cake'],
  [/^bar$|^pub$/, 'genre-bar'],
  [/pharmacy|chemist|drugstore/, 'genre-pharmacy'],
  [/hairdresser|beauty/, 'genre-salon'],
  [/clinic|dentist|doctors/, 'genre-clinic'],
  [/^books$/, 'genre-book'],
  [/florist/, 'genre-flower'],
  [/alcohol|wine|beverages/, 'genre-liquor'],
  [/butcher/, 'genre-meat'],
  [/seafood/, 'genre-fish'],
  [/greengrocer/, 'genre-greengrocer'],
  [/karaoke/, 'genre-karaoke'],
]

export function chainOf(name: string, k?: number, tags?: string): ShopChain | null {
  const n = name.replace(/[\s　]/g, '')
  for (const [re, chain] of CHAIN_PATTERNS) {
    if (re.test(n)) return chain
  }
  // チェーン専用看板がない店は業種の大体の看板にする（タグがあればそちら優先）
  if (tags) {
    for (const part of tags.split(/[;\s]+/)) {
      for (const [re, genre] of GENRE_TAG_PATTERNS) {
        if (re.test(part)) return genre
      }
    }
  }
  for (const [re, genre, kinds] of GENRE_PATTERNS) {
    if (kinds && k !== undefined && !kinds.includes(k)) continue
    if (re.test(n)) return genre
  }
  if (k !== undefined && GENRE_BY_KIND[k]) return GENRE_BY_KIND[k]
  return null
}

const TILE = 400

/** 内部400mタイルのキー */
function tileKeyOf(x: number, z: number): string {
  return `${Math.floor(x / TILE)}_${Math.floor(z / TILE)}`
}

/** 同名・同チェーン重複の先頭を到着順に依らず決めるための順序 */
function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    a.x - b.x || a.z - b.z || a.ox - b.ox || a.oz - b.oz || a.w - b.w ||
    a.shop.k - b.shop.k ||
    (a.src < b.src ? -1 : a.src > b.src ? 1 : a.idx - b.idx)
  )
}

/** 1回の update で新しくメッシュを作るタイルの数（初回は範囲内を全部作る） */
const BUILD_BUDGET = 3
/** 範囲から出たタイルのメッシュを捨てるまでの余裕（m） */
const DISPOSE_MARGIN = 600

/** 壁に沿わせた店先の位置（x, z）・外向き（ox, oz）・幅（tools/plateau/shop-fronts.ts） */
type Front = [number, number, number, number, number]

/**
 * 部品ごとの表示距離の上限（m）。update の radius より小さい方までしか出さない。
 * 入口の段差やガラスは遠くでは見分けがつかず、発光する看板だけ遠くまで残す。
 * radius の具体値には依存しない。
 */
const VIEW_DIST = { sign: 1100, blade: 700, awning: 500, glass: 500, step: 220 }

/**
 * 実店舗名プレートのアトラス（1コマ320×40を6列、最大24行＝144枚で1枚）。
 * 名前が読める距離（450m）までしか作らず、遠ざかったら捨てるので、
 * 名前ごとにテクスチャが増えてメモリを圧迫することはない。
 * 行数は実件数から決め（数件でも1920×960を確保しない）、低画質は半解像度。
 */
const NAME_VIEW_DIST = 450
const NAME_CELL_W = 320
const NAME_CELL_H = 40
const NAME_COLS = 6
const NAME_ROWS = 24
const NAME_PER_ATLAS = NAME_COLS * NAME_ROWS

/** 名前が業種名・一般名そのものの店は、看板の業種名と重なるためプレートを出さない */
const GENERIC_NAMES = new Set([
  'ラーメン', 'らーめん', '寿司', '鮨', 'すし', 'そば', 'うどん', '焼肉', '焼鳥', '居酒屋',
  'イタリアン', '中華', 'カレー', '韓国料理', 'アジアン', 'とんかつ', '天ぷら', 'うなぎ',
  'お好み焼', 'しゃぶしゃぶ', 'バーガー', 'カフェ', '喫茶店', 'パン屋', 'ケーキ', '和菓子',
  '弁当', 'バー', '薬局', 'ドラッグストア', '美容室', '美容院', 'クリニック', '医院',
  '書店', '本屋', '花屋', '酒屋', '精肉店', '鮮魚', '八百屋', 'カラオケ', '郵便局', '銀行',
  'スーパー', 'コンビニ', 'クリーニング', '電気店', '洋服', '家具', '文具', 'おもちゃ',
  'メガネ', '写真館', '葬儀', '靴', 'ペット', 'お店', '飲食店',
])

interface NamePlace {
  x: number
  y: number
  z: number
  ox: number
  oz: number
  w: number
  name: string
  schedule: OpeningSchedule
  /** 由来データタイルのキー（pointTiles.ts） */
  src: string
}

interface NameChunk {
  places: NamePlace[]
  mesh: THREE.Mesh | null
  texture: THREE.CanvasTexture | null
  material: THREE.MeshStandardMaterial | null
  /** 頂点ごとの aLit（プレート1枚に4頂点） */
  litAttr: THREE.BufferAttribute | null
  litBucket: number
}

/** 店先の1件（壁の位置・外向き・幅・営業時間・由来データタイル） */
type Place = { x: number; y: number; z: number; ox: number; oz: number; w: number; schedule: OpeningSchedule; src: string }

/**
 * 配置候補1件。重複整理で落とした分も常駐中は保持する
 * （境界の相手タイルが破棄されたら、落としていた側を復活させるため）。
 */
interface Candidate extends Place {
  shop: Shop
  chain: ShopChain | null
  /** データタイル内の並び（決定的な順序付け用） */
  idx: number
  /** 名前プレートを出す店か */
  named: boolean
  /** 重複整理を通って配置されているか */
  accepted: boolean
  /** 同名・同チェーン重複のキー（チェーン無しは null） */
  dupKey: string | null
}

/** データタイル本体（shops/tiles/<tx>_<tz>.json。fronts は shops と同じ並び） */
interface ShopTileData {
  shops: Shop[]
  fronts?: (Front | null)[]
}

/** タイルの中の、看板の種類（チェーン・業種）ごとの店の並び。メッシュは近づいたときに作る */
interface KindList {
  k: number
  chain: ShopChain | null
  list: Place[]
}

interface ShopTile {
  /** 内部400mタイルのキー */
  key: string
  cx: number
  cz: number
  group: THREE.Group
  /** 種類ごとの店（メッシュを作る元データ。軽い） */
  kinds: KindList[]
  /** メッシュを作ってあるか */
  built: boolean
  /** 描画シーンにつないでいるか（遠いタイルは外して、毎フレームの行列更新・走査から外す） */
  attached: boolean
  chunks: NameChunk[]
  /** このタイルが借りている看板・日よけの層のキー（捨てるときに返す） */
  signKeys: string[]
  awningKeys: string[]
  /** 種類ごとのインスタンス群（看板・袖看板・ガラスの aLit と店ごとの営業時間） */
  litGroups: { attrs: THREE.InstancedBufferAttribute[]; schedules: OpeningSchedule[] }[]
  litBucket: number
}

export class Shops {
  readonly group = new THREE.Group()
  /** 道路と被るため描画しなかった店の数 */
  suppressedOnRoad = 0
  /** 実店舗名プレートを出す店の数 */
  namedShops = 0
  /** カスタム看板と重なるため出さなかった汎用看板・重複店の数 */
  suppressedOverlap = 0
  private tiles: ShopTile[] = []
  private tileMap = new Map<string, ShopTile>()
  private glassMat: THREE.MeshStandardMaterial | null = null
  private litBucket = -1
  /** 一度でもタイルのメッシュを作ったか（初回だけ予算なしで全部作る） */
  private everBuilt = false
  private pendingWorkCount = 0
  /** 配置計画中のデータタイル数（営業時間の取得待ち含む） */
  private planningTiles = 0
  private readonly url: string
  private readonly terrain: Terrain | null
  private readonly hours: OpeningHoursIndex | null
  private readonly resident: PointTileResident<ShopTileData>
  /** データタイルキー → そのタイル由来の配置候補（落とした分も含む） */
  private candidatesBySrc = new Map<string, Candidate[]>()
  /** データタイルキー → 道路被りで落とした件数（破棄時に戻す） */
  private suppressedOnRoadBySrc = new Map<string, number>()
  /** 候補の空間格子（5m。カスタム看板2.5m重なりの境界判定用） */
  private candidateGrid = new Map<string, Candidate[]>()
  /** 同名・同チェーン重複のグループ（決定的な順序で保持し、先頭だけ配置） */
  private dupGroups = new Map<string, Candidate[]>()
  /** 内部400mタイルキー → そのタイルに置く候補（落とした分も含む） */
  private candidatesByTile = new Map<string, Set<Candidate>>()
  /** 道路の点の格子（60m。一番近い道路の向き用。net から1回だけ作って使い回す） */
  private roadGrid = new Map<string, { x: number; z: number; dx: number; dz: number }[]>()
  /** 車道区間の格子（20m。道路被り抑制用。net から1回だけ作って使い回す） */
  private segGrid = new Map<string, { ax: number; az: number; bx: number; bz: number; hw: number; y: number }[]>()
  /**
   * 23区全域では店が4万件・タイル×種類が数万組あり、全部のメッシュを起動時に作ると
   * InstancedMesh が約20万個（JSのメモリ約0.8GB）になり、three.js が毎フレーム全部の行列を
   * 更新・走査してそれだけで数十msかかっていた。メッシュは近づいたタイルだけ作り（1回の更新で
   * BUILD_BUDGET タイルまで）、遠ざかったら捨てる。表示しないタイルはシーンから外す
   */
  /**
   * 看板（袖看板も同じ絵）の絵をまとめたテクスチャ配列。1つに64種類まで
   * （低画質は512×96・16種類まで。layerSpec）。層はタイル単位で借りて返す
   */
  private signLayers = (() => {
    const spec = layerSpec(1024, 192, 64)
    return new TextureLayers(spec.width, spec.height, spec.chunkSize, {
      params: { roughness: 0.6, emissive: 0xffffff, emissiveIntensity: SHOP_SIGN_EMISSIVE, side: THREE.DoubleSide },
      emissiveFromMap: true,
      lit: true,
      dimWhenClosed: 0.55,
      key: 'shop-sign',
    })
  })()
  /** 日よけの絵のテクスチャ配列（低画質は64×64・64種類まで。層が小さいので16までは絞らない） */
  private awningLayers = (() => {
    const spec = layerSpec(128, 128, 256, undefined, 64)
    return new TextureLayers(spec.width, spec.height, spec.chunkSize, {
      params: { roughness: 0.85 },
      emissiveFromMap: false,
      lit: true,
      dimWhenClosed: 0.42,
      key: 'shop-awning',
    })
  })()
  private signGeo = new THREE.PlaneGeometry(1, 1)
  private awningGeo = new THREE.BoxGeometry(1, 0.12, 1)
  private glassGeo = new THREE.PlaneGeometry(1, 1)
  private bladeGeo = new THREE.BoxGeometry(1, 1, 1)
  private stepGeo = new THREE.BoxGeometry(1, 1, 1)
  private stepMat = new THREE.MeshStandardMaterial({ color: 0x6a675f, roughness: 0.95 })

  /** 夜ほどガラスの店先（店内の明かり）を強く光らせる。閉店中は aLit で消える */
  setNight(night: number): void {
    if (this.glassMat) this.glassMat.emissiveIntensity = shopGlassEmissive(night)
  }

  /** 営業時間の区切りが変わったタイルの aLit を書き換える */
  private applyLit(tile: ShopTile, bucket: number): void {
    tile.litBucket = bucket
    for (const group of tile.litGroups) {
      group.schedules.forEach((schedule, i) => {
        const v = litFactor(schedule, bucket)
        for (const attr of group.attrs) attr.setX(i, v)
      })
      for (const attr of group.attrs) attr.needsUpdate = true
    }
    for (const chunk of tile.chunks) {
      if (chunk.litAttr) this.applyChunkLit(chunk, bucket)
    }
  }

  private applyChunkLit(chunk: NameChunk, bucket: number): void {
    chunk.litBucket = bucket
    if (!chunk.litAttr) return
    chunk.places.forEach((p, i) => {
      const v = litFactor(p.schedule, bucket)
      for (let j = 0; j < 4; j++) chunk.litAttr!.setX(i * 4 + j, v)
    })
    chunk.litAttr.needsUpdate = true
  }

  /**
   * 近くのタイルだけ表示する（Game.ts から0.5秒ごとに呼ばれる）。
   * 実店舗名プレートのアトラスは近いタイルから1回に最大4枚まで作り、
   * 遠ざかったタイルの分は捨てる（BuildingSigns と同じ方式）。
   */
/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount + this.planningTiles + this.resident.pendingWork
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null, hour = 12): void {
    // 近傍のデータタイルだけ取得・配置し、保持半径の外は捨てる。
    // 取得半径は実効表示半径（看板 VIEW_DIST.sign まで）＋余裕300m、
    // 保持半径はその＋600m（行き来で読み直さないため）
    const fetchRadius = Math.min(radius, VIEW_DIST.sign) + 300
    this.resident.update(x, z, fetchRadius, fetchRadius + 600)
    const bucket = litBucketOf(hour)
    this.litBucket = bucket
    const nameView = Math.min(radius, NAME_VIEW_DIST)
    let budget = 4
    const sorted = sortByDistance(this.tiles, x, z)
    // 初回（データタイルが届いて最初に作るとき）は範囲内を全部作る
    let buildBudget = this.everBuilt ? BUILD_BUDGET : Infinity
    this.pendingWorkCount = 0
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      const inRange = d < radius + TILE * 0.71
      // 範囲に入ったタイルはメッシュを作る（近い順・1回の更新で BUILD_BUDGET まで。初回は全部）
      if (inRange && !t.built && buildBudget > 0) {
        this.buildTile(t)
        this.everBuilt = true
        buildBudget--
      } else if (inRange && !t.built) {
        this.pendingWorkCount++
      } else if (!inRange && t.built && d > radius + TILE * 0.71 + retainedMargin(DISPOSE_MARGIN)) {
        // 十分遠ざかったら捨てる（行き来で作り直さないよう余裕を持たせる）
        this.disposeTile(t)
      }
      // 前方判定は描画スキップだけ。名前プレートの生成・保持は全方向で行い、
      // 振り向くたびに作り直さない（破棄は nameView+300m のヒステリシス付き）
      const show = t.built && inRange && inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250)
      if (show !== t.attached) {
        if (show) this.group.add(t.group)
        else this.group.remove(t.group)
        t.attached = show
      }
      const near = d - TILE * 0.71
      if (inRange && t.built) {
        // 営業時間の区切りが変わっていたら、近くのタイルだけ明かりを書き換える
        if (t.litBucket !== bucket) this.applyLit(t, bucket)
        // 部品ごとはタイルの最近点で判定する（手前側の店が表示距離内なら消えない）
        for (const child of t.group.children) {
          const dist = child.userData.viewDist as number | undefined
          // 低画質（radius 500m）では袖看板・日よけ・ガラス・段差を近くだけにし、
          // 種類×タイルの描画命令を減らす（看板帯自体は500mまで残す）
          const limit = dist === undefined ? undefined
            : radius <= 500 ? Math.min(radius, dist * 0.45)
            : Math.min(radius, dist)
          child.visible = limit === undefined || near < limit
        }
        if (near < nameView) {
          for (const chunk of t.chunks) {
            if (!chunk.mesh && budget > 0) {
              this.buildNameChunk(t, chunk)
              budget--
            } else if (!chunk.mesh) {
              this.pendingWorkCount++
            }
          }
        }
      }
      if (near > nameView + retainedMargin(300)) {
        for (const chunk of t.chunks) this.disposeNameChunk(t, chunk)
      }
    }
  }

  /** 実店舗名プレートのアトラス1枚と、その板をまとめた形状を作る */
  private buildNameChunk(tile: ShopTile, chunk: NameChunk): void {
    const layout = atlasLayout(chunk.places.length, NAME_COLS, NAME_ROWS, NAME_CELL_W, NAME_CELL_H)
    const canvas = document.createElement('canvas')
    canvas.width = layout.width
    canvas.height = layout.height
    const ctx = canvas.getContext('2d')!
    // 描画は従来のコマ寸法の座標系のまま、低画質だけ半分に縮小して描く
    ctx.scale(layout.factor, layout.factor)
    chunk.places.forEach((p, i) => {
      const cx = (i % NAME_COLS) * NAME_CELL_W
      const cy = Math.floor(i / NAME_COLS) * NAME_CELL_H
      drawSignNamePlate(ctx, cx, cy, NAME_CELL_W, NAME_CELL_H, p.name)
    })
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: SHOP_SIGN_EMISSIVE,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
    applyLitPatch(material)
    const n = chunk.places.length
    const pos = new Float32Array(n * 4 * 3)
    const uv = new Float32Array(n * 4 * 2)
    const idx = new Uint32Array(n * 6)
    chunk.places.forEach((p, i) => {
      // 看板帯（中心3.1m・高さ1.15m）の下部に重ねるプレート
      const w = p.w * 0.98
      const h = 0.34
      const px = p.x + p.ox * 0.11
      const pz = p.z + p.oz * 0.11
      const cy = p.y + 2.72
      const ax = p.oz
      const az = -p.ox
      const corners: [number, number][] = [
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [w / 2, h / 2],
        [-w / 2, h / 2],
      ]
      corners.forEach(([along, up], j) => {
        const o = (i * 4 + j) * 3
        pos[o] = px + ax * along
        pos[o + 1] = cy + up
        pos[o + 2] = pz + az * along
      })
      const col = i % NAME_COLS
      const row = Math.floor(i / NAME_COLS)
      const u0 = col / NAME_COLS
      const u1 = (col + 1) / NAME_COLS
      const v1 = 1 - row / layout.rows
      const v0 = 1 - (row + 1) / layout.rows
      const uvs: [number, number][] = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ]
      uvs.forEach(([u, v], j) => {
        uv[(i * 4 + j) * 2] = u
        uv[(i * 4 + j) * 2 + 1] = v
      })
      const b = i * 4
      idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6)
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    const litAttr = new THREE.BufferAttribute(new Float32Array(n * 4).fill(1), 1)
    geo.setAttribute('aLit', litAttr)
    chunk.litAttr = litAttr
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeBoundingSphere()
    const mesh = new THREE.Mesh(geo, material)
    mesh.userData.viewDist = NAME_VIEW_DIST
    tile.group.add(mesh)
    chunk.mesh = mesh
    chunk.texture = texture
    chunk.material = material
    if (this.litBucket >= 0) this.applyChunkLit(chunk, this.litBucket)
  }

  private disposeNameChunk(tile: ShopTile, chunk: NameChunk): void {
    if (!chunk.mesh) return
    tile.group.remove(chunk.mesh)
    chunk.mesh.geometry.dispose()
    chunk.texture?.dispose()
    chunk.material?.dispose()
    chunk.mesh = null
    chunk.texture = null
    chunk.material = null
    chunk.litAttr = null
    chunk.litBucket = -1
  }

  private constructor(
    url: string,
    source: PointTileSource,
    net: RoadNetwork,
    terrain: Terrain | null,
    hours: OpeningHoursIndex | null,
  ) {
    this.url = url
    this.terrain = terrain
    this.hours = hours
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x2a3d4a,
      // 映り込みが強すぎるとヘッドライトで白く光るため控えめに（glare.ts）
      roughness: 0.24,
      metalness: 0.25,
      envMapIntensity: 0.7,
      side: THREE.DoubleSide,
      // 店内の明かり（暖色）。夜の強さは setNight、閉店中はシャッターになる
      emissive: 0xffc98a,
      emissiveIntensity: shopGlassEmissive(0),
    })
    applyShutterPatch(glassMat)
    this.glassMat = glassMat
    this.buildRoadGrids(net)
    // 店データは近傍タイルだけ常駐させる（update で取得・破棄を駆動する）
    this.resident = new PointTileResident<ShopTileData>(
      source,
      (key, data) => this.addDataTile(key, data),
      (key) => this.removeDataTile(key),
    )
  }

  /**
   * 道路の格子を net から1回だけ作ってキャッシュする
   * （データタイルが増減するたびに全構築しない）。
   * roadGrid: 一番近い道路の向きを探すための道路の点（60m格子）。
   * segGrid: 道路と被る店先を描画しないための車道区間（20m格子。
   * 高架・橋・トンネルは除く。区間を8mごとに刻んで格子に入れる）。
   */
  private buildRoadGrids(net: RoadNetwork): void {
    const cell = 60
    for (const e of net.edges) {
      if (e.kind === 'motorway') continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const dx = e.xs[i + 1] - e.xs[i]
        const dz = e.zs[i + 1] - e.zs[i]
        const len = Math.hypot(dx, dz) || 1
        const steps = Math.max(1, Math.floor(len / 25))
        for (let s = 0; s <= steps; s++) {
          const x = e.xs[i] + (dx * s) / steps
          const z = e.zs[i] + (dz * s) / steps
          const key = `${Math.floor(x / cell)}_${Math.floor(z / cell)}`
          let list = this.roadGrid.get(key)
          if (!list) this.roadGrid.set(key, (list = []))
          list.push({ x, z, dx: dx / len, dz: dz / len })
        }
      }
    }
    const segCell = 20
    for (const e of net.edges) {
      if (e.kind === 'motorway' || e.tunnel || e.bridge) continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const seg = {
          ax: e.xs[i],
          az: e.zs[i],
          bx: e.xs[i + 1],
          bz: e.zs[i + 1],
          hw: e.width / 2,
          y: (e.ys[i] + e.ys[i + 1]) / 2,
        }
        const len = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az)
        const steps = Math.max(1, Math.ceil(len / 8))
        let lastKey = ''
        for (let s = 0; s <= steps; s++) {
          const x = seg.ax + ((seg.bx - seg.ax) * s) / steps
          const z = seg.az + ((seg.bz - seg.az) * s) / steps
          const k = `${Math.floor(x / segCell)}_${Math.floor(z / segCell)}`
          if (k === lastKey) continue
          lastKey = k
          let list = this.segGrid.get(k)
          if (!list) this.segGrid.set(k, (list = []))
          list.push(seg)
        }
      }
    }
  }

  private nearestRoad(x: number, z: number): { x: number; z: number; dx: number; dz: number } | null {
    const cell = 60
    let best: { x: number; z: number; dx: number; dz: number } | null = null
    let bestD = Infinity
    const gx = Math.floor(x / cell)
    const gz = Math.floor(z / cell)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const p of this.roadGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          const d = (p.x - x) ** 2 + (p.z - z) ** 2
          if (d < bestD) {
            bestD = d
            best = p
          }
        }
      }
    }
    return best
  }

  /** 点が車道の縁からどれだけ外にあるか（負なら車道の内側にその分入っている） */
  private roadClearance(x: number, y: number, z: number): number {
    const segCell = 20
    let best = Infinity
    const gx = Math.floor(x / segCell)
    const gz = Math.floor(z / segCell)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const s of this.segGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          if (Math.abs(s.y - y) > 2.5) continue
          const vx = s.bx - s.ax
          const vz = s.bz - s.az
          const l2 = vx * vx + vz * vz
          const t = l2 ? Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / l2)) : 0
          const d = Math.hypot(x - (s.ax + vx * t), z - (s.az + vz * t)) - s.hw
          if (d < best) best = d
        }
      }
    }
    return best
  }

  /**
   * データタイル1枚分の配置計画。fronts・道路被り抑制・チェーン/業種・
   * 営業時間・名前プレート要否を決めて候補にし、常駐分との境界でも
   * 重複整理が効くよう格子/集合へ登録する。
   */
  private async addDataTile(key: string, data: ShopTileData): Promise<void> {
    if (this.candidatesBySrc.has(key)) return
    this.planningTiles++
    try {
      const shops = data?.shops ?? []
      let fronts: (Front | null)[] = []
      if (data?.fronts && data.fronts.length === shops.length) {
        fronts = data.fronts
      } else if (key === LEGACY_TILE_KEY) {
        // 旧形式（manifest無し）だけ、従来どおり fronts.json を別に読む
        try {
          const fd = await loadJsonCached<{ fronts: (Front | null)[] }>(
            this.url.replace(/shops\.json$/, 'fronts.json'),
          )
          if (fd && fd.fronts.length === shops.length) fronts = fd.fronts
        } catch {
          // なくても店は出す
        }
      }
      // 営業時間も近傍タイルだけ読む形（openingHours.ts）なら、
      // scheduleFor の前にこのタイルの範囲を確保する
      if (this.hours) {
        if (key === LEGACY_TILE_KEY) {
          await this.hours.ensure(0, 0, 0)
        } else {
          const [tx, tz] = key.split('_').map(Number)
          // データタイルは1km四方。店の位置±営業時間の照合範囲（40m）を覆う
          await this.hours.ensure((tx + 0.5) * 1000, (tz + 0.5) * 1000, 1000 * 0.71 + 50)
        }
      }
      // 取得待ちの間に保持半径の外へ出て破棄されていたら配置しない
      if (!this.resident.has(key)) return
      const candidates: Candidate[] = []
      let suppressedOnRoad = 0
      shops.forEach((shop, si) => {
        const f = fronts[si]
        const style = SHOP_STYLE[shop.k] ?? SHOP_STYLE[3]
        let x: number, z: number, ox: number, oz: number, w: number
        if (f) {
          // 建物の道路側の壁（壁からわずかに外）
          ;[x, z, ox, oz, w] = f
          x += ox * 0.04
          z += oz * 0.04
        } else {
          // 合う壁がない: 店の点で、一番近い道路の方を向ける
          const road = this.nearestRoad(shop.x, shop.z)
          if (!road) return
          const dist = Math.hypot(road.x - shop.x, road.z - shop.z)
          if (dist > 70 || dist < 0.5) return
          x = shop.x
          z = shop.z
          ox = (road.x - x) / dist
          oz = (road.z - z) / dist
          w = style.w
        }
        const y = this.terrain?.sample(x, z) ?? 0
        // 道路と被る店先は描画しない（線路下の店などが車道をふさぐ形になるため）。
        // 壁面（中心と左右）が車道に 1m 以上食い込むものと、中心が 0.5m 以上
        // 食い込み日よけの先端（壁から 1.6m）が 2.2m 以上入るものを除く。
        // 歩道の狭い正常な店（壁面が車道の縁付近）まで消えないよう余裕を持たせる
        const txv = -oz
        const tzv = ox
        let baseMin = Infinity
        for (const s of [-0.35, 0, 0.35]) {
          baseMin = Math.min(baseMin, this.roadClearance(x + txv * w * s, y, z + tzv * w * s))
        }
        const centerClear = this.roadClearance(x, y, z)
        const tipClear = this.roadClearance(x + ox * 1.6, y, z + oz * 1.6)
        if (baseMin < -1 || (centerClear < -0.5 && tipClear < -2.2)) {
          suppressedOnRoad++
          return
        }
        const chain = chainOf(shop.name, shop.k, [shop.t, shop.c].filter(Boolean).join(' '))
        // 営業時間（不明なら住宅以外の既定10:00-20:00）
        const schedule = this.hours?.scheduleFor(shop.x, shop.z, shop.name) ?? DEFAULT_NON_RESIDENTIAL
        const name = (shop.name ?? '').trim()
        candidates.push({
          shop,
          x, y, z, ox, oz, w, chain, schedule,
          src: key,
          idx: si,
          named: !!name && !GENERIC_NAMES.has(name.replace(/[\s　]/g, '')),
          accepted: false,
          dupKey: chain ? `${chain}|${shop.name}|${Math.round(x / 2.5)}_${Math.round(z / 2.5)}` : null,
        })
      })
      this.candidatesBySrc.set(key, candidates)
      this.suppressedOnRoadBySrc.set(key, suppressedOnRoad)
      this.suppressedOnRoad += suppressedOnRoad
      // 重複整理の相手（常駐分）も含めて、採否を決め直す候補を集める
      const affected = new Set<Candidate>(candidates)
      for (const c of candidates) this.registerCandidate(c, affected)
      const dirty = new Set<string>()
      for (const c of affected) this.refreshAcceptance(c, dirty)
      for (const tileKey of dirty) this.rebuildTilePlan(tileKey)
    } finally {
      this.planningTiles--
    }
  }

  /** データタイル1枚分を捨てる（境界の相手の採否も決め直す） */
  private removeDataTile(key: string): void {
    const candidates = this.candidatesBySrc.get(key)
    if (!candidates) return
    this.candidatesBySrc.delete(key)
    this.suppressedOnRoad -= this.suppressedOnRoadBySrc.get(key) ?? 0
    this.suppressedOnRoadBySrc.delete(key)
    const removed = new Set(candidates)
    const affected = new Set<Candidate>()
    const dirty = new Set<string>()
    for (const c of candidates) {
      // カスタム看板が消えれば、近くの汎用看板が復活しうる
      if (c.chain) {
        for (const o of this.neighborsOf(c)) {
          if (!o.chain && !removed.has(o)) affected.add(o)
        }
      }
      // 同名・同チェーンの先頭が消えれば、次の1件が復活しうる
      if (c.dupKey) {
        for (const o of this.dupGroups.get(c.dupKey) ?? []) {
          if (!removed.has(o)) affected.add(o)
        }
      }
      if (c.accepted) {
        c.accepted = false
        if (c.named) this.namedShops--
        dirty.add(tileKeyOf(c.x, c.z))
      } else {
        this.suppressedOverlap--
      }
      this.unregisterCandidate(c)
    }
    for (const c of affected) this.refreshAcceptance(c, dirty)
    for (const tileKey of dirty) this.rebuildTilePlan(tileKey)
  }

  private registerCandidate(c: Candidate, affected: Set<Candidate>): void {
    this.suppressedOverlap++ // 採否が決まるまでは「落とした」側で数える
    const gk = `${Math.floor(c.x / 5)}_${Math.floor(c.z / 5)}`
    let list = this.candidateGrid.get(gk)
    if (!list) this.candidateGrid.set(gk, (list = []))
    list.push(c)
    const tk = tileKeyOf(c.x, c.z)
    let set = this.candidatesByTile.get(tk)
    if (!set) this.candidatesByTile.set(tk, (set = new Set()))
    set.add(c)
    if (c.chain) {
      // 近くの汎用看板（常駐分含む）はこのカスタム看板に重なって落ちうる
      for (const o of this.neighborsOf(c)) {
        if (!o.chain && o.src !== c.src) affected.add(o)
      }
    }
    if (c.dupKey) {
      let group = this.dupGroups.get(c.dupKey)
      if (!group) this.dupGroups.set(c.dupKey, (group = []))
      group.push(c)
      // 到着順に依らない決定的な順序（座標・向き・由来）で先頭を決める
      group.sort(compareCandidates)
      for (const o of group) affected.add(o)
    }
  }

  private unregisterCandidate(c: Candidate): void {
    const gk = `${Math.floor(c.x / 5)}_${Math.floor(c.z / 5)}`
    const list = this.candidateGrid.get(gk)
    if (list) {
      const i = list.indexOf(c)
      if (i >= 0) list.splice(i, 1)
      if (!list.length) this.candidateGrid.delete(gk)
    }
    const tk = tileKeyOf(c.x, c.z)
    const set = this.candidatesByTile.get(tk)
    if (set) {
      set.delete(c)
      if (!set.size) this.candidatesByTile.delete(tk)
    }
    if (c.dupKey) {
      const group = this.dupGroups.get(c.dupKey)
      if (group) {
        const i = group.indexOf(c)
        if (i >= 0) group.splice(i, 1)
        if (!group.length) this.dupGroups.delete(c.dupKey)
      }
    }
  }

  /** 5m格子の近傍（3×3セル）の候補 */
  private neighborsOf(c: Candidate): Candidate[] {
    const out: Candidate[] = []
    const gx = Math.floor(c.x / 5)
    const gz = Math.floor(c.z / 5)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const o of this.candidateGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          if (o !== c) out.push(o)
        }
      }
    }
    return out
  }

  /**
   * 重複整理の採否を決め直す。
   * チェーン専用／業種別（カスタム）看板の2.5m以内・同じ向きにある
   * 汎用看板は出さない（看板幅が5m以上あるため中心が2.5m以内だと
   * 必ず重なって、どちらも読めなくなる）。
   * 同名・同チェーンの重複（同じ店の二重登録）はグループの先頭だけ出す。
   */
  private refreshAcceptance(c: Candidate, dirty: Set<string>): void {
    let accepted: boolean
    if (c.chain) {
      accepted = this.dupGroups.get(c.dupKey!)?.[0] === c
    } else {
      accepted = !this.neighborsOf(c).some(
        (o) => o.chain && Math.hypot(o.x - c.x, o.z - c.z) < 2.5 && o.ox * c.ox + o.oz * c.oz > 0.9,
      )
    }
    if (accepted === c.accepted) return
    c.accepted = accepted
    this.suppressedOverlap += accepted ? -1 : 1
    if (c.named) this.namedShops += accepted ? 1 : -1
    dirty.add(tileKeyOf(c.x, c.z))
  }

  /**
   * 内部400mタイルの配置計画（kinds・名前プレート）を作り直す。
   * built ならジオメトリ・層を捨てて再構築対象に戻す（update が作り直す）。
   * 配置が空になったタイルは取り除く。
   */
  private rebuildTilePlan(key: string): void {
    const accepted = [...(this.candidatesByTile.get(key) ?? [])]
      .filter((c) => c.accepted)
      .sort((a, b) => (a.src < b.src ? -1 : a.src > b.src ? 1 : a.idx - b.idx))
    let tile = this.tileMap.get(key)
    if (!accepted.length) {
      if (tile) {
        if (tile.attached) this.group.remove(tile.group)
        this.disposeTile(tile)
        this.tileMap.delete(key)
        const i = this.tiles.indexOf(tile)
        if (i >= 0) this.tiles.splice(i, 1)
      }
      return
    }
    if (!tile) {
      const [tx, tz] = key.split('_').map(Number)
      const group = new THREE.Group()
      group.matrixAutoUpdate = false
      tile = {
        key,
        cx: (tx + 0.5) * TILE,
        cz: (tz + 0.5) * TILE,
        group,
        kinds: [],
        built: false,
        attached: false,
        chunks: [],
        signKeys: [],
        awningKeys: [],
        litGroups: [],
        litBucket: -1,
      }
      this.tileMap.set(key, tile)
      this.tiles.push(tile)
    } else if (tile.built || tile.chunks.some((chunk) => chunk.mesh)) {
      // 影響分だけ捨てる。名前プレートのアトラスも作り直しになる
      this.disposeTile(tile)
    }
    const byKind = new Map<string, KindList>()
    const names: NamePlace[] = []
    for (const c of accepted) {
      const kindKey = `${c.chain ?? c.shop.k}`
      let entry = byKind.get(kindKey)
      if (!entry) byKind.set(kindKey, (entry = { k: c.shop.k, chain: c.chain, list: [] }))
      entry.list.push(c)
      if (c.named) {
        names.push({
          x: c.x, y: c.y, z: c.z, ox: c.ox, oz: c.oz, w: c.w,
          name: (c.shop.name ?? '').trim(),
          schedule: c.schedule,
          src: c.src,
        })
      }
    }
    tile.kinds = [...byKind.values()]
    tile.chunks = []
    for (let i = 0; i < names.length; i += NAME_PER_ATLAS) {
      tile.chunks.push({
        places: names.slice(i, i + NAME_PER_ATLAS),
        mesh: null, texture: null, material: null, litAttr: null, litBucket: -1,
      })
    }
    tile.litBucket = -1
  }

  /**
   * タイルの看板・日よけ・ガラス・袖看板・段差のメッシュを作る（近づいたときだけ）。
   * 看板・日よけの絵は種類ごとにテクスチャ配列の層に入れてあるので（textureLayers.ts）、
   * 種類ごとではなく「タイル×テクスチャ配列」ごとに1つの InstancedMesh で描く
   */
  private buildTile(tile: ShopTile): void {
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const ax = new THREE.Vector3(), ay = new THREE.Vector3(0, 1, 0), az = new THREE.Vector3()
    const basis = new THREE.Matrix4()
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.42)
    const qTilt = new THREE.Quaternion()
    // 店ごとに、看板と日よけの層を決める（無ければ絵を作って層に足す）
    type Item = { s: Place; sign: LayerRef; awn: LayerRef }
    const items: Item[] = []
    for (const { k, chain, list } of tile.kinds) {
      const key = chain ?? String(k)
      // 層はタイル単位で借りて、タイルを捨てるときに返す（近傍の種類だけ保持する）
      const sign = this.signLayers.acquire(key, () => (chain ? chainSignTexture(chain) : shopSignTexture(k, '')))
      const awn = this.awningLayers.acquire(key, () => (chain ? chainAwningTexture(chain) : awningTexture(k)))
      tile.signKeys.push(key)
      tile.awningKeys.push(key)
      for (const s of list) items.push({ s, sign, awn })
    }
    const byChunk = <T,>(key: (it: Item) => number): Map<number, Item[]> => {
      const out = new Map<number, Item[]>()
      for (const it of items) {
        const c = key(it)
        let l = out.get(c)
        if (!l) out.set(c, (l = []))
        l.push(it)
      }
      return out
    }
    /** 形状を複製して、インスタンスごとの層番号（と営業時間の明るさ）を付ける */
    const instGeo = (base: THREE.BufferGeometry, list: Item[], layer: ((it: Item) => number) | null, lit: boolean) => {
      const geo = base.clone()
      if (layer) geo.setAttribute('aLayer', new THREE.InstancedBufferAttribute(Float32Array.from(list, layer), 1))
      let litAttr: THREE.InstancedBufferAttribute | null = null
      if (lit) {
        litAttr = new THREE.InstancedBufferAttribute(new Float32Array(list.length).fill(1), 1)
        geo.setAttribute('aLit', litAttr)
      }
      return { geo, litAttr }
    }
    const orient = (s: Place) => {
      // 向き: ローカル z = 壁の外向き（道路の方）、x = 壁に沿う向き
      az.set(s.ox, 0, s.oz)
      ax.set(s.oz, 0, -s.ox)
      basis.makeBasis(ax, ay, az)
      q.setFromRotationMatrix(basis)
    }
    const at = (s: Place, out: number, up: number, along = 0) =>
      pos.set(s.x + s.ox * out + ax.x * along, s.y + up, s.z + s.oz * out + ax.z * along)
    const add = (mesh: THREE.InstancedMesh, dist: number) => {
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.userData.viewDist = dist
      // 動かない物なので毎フレームの行列計算を省く（位置は原点のまま、各店はインスタンス行列）
      mesh.matrixAutoUpdate = false
      tile.group.add(mesh)
    }
    // 看板と袖看板（同じ絵。テクスチャ配列ごと）
    for (const [chunk, list] of byChunk((it) => it.sign.chunk)) {
      const mat = this.signLayers.material(chunk)
      const sg = instGeo(this.signGeo, list, (it) => it.sign.layer, true)
      const bg = instGeo(this.bladeGeo, list, (it) => it.sign.layer, true)
      const signs = new THREE.InstancedMesh(sg.geo, mat, list.length)
      const blades = new THREE.InstancedMesh(bg.geo, mat, list.length)
      list.forEach((it, i) => {
        const s = it.s
        orient(s)
        // 看板（高さ3.1m、壁から 0.08m）
        at(s, 0.08, 3.1)
        scl.set(s.w, 1.15, 1)
        m.compose(pos, q, scl)
        signs.setMatrixAt(i, m)
        // 袖看板（店先の端で、壁から直角に突き出す。道路を走る車から見える）
        at(s, 0.55, 3.3, s.w / 2 + 0.1)
        scl.set(0.16, 1.7, 0.85)
        m.compose(pos, q, scl)
        blades.setMatrixAt(i, m)
      })
      tile.litGroups.push({ attrs: [sg.litAttr!, bg.litAttr!], schedules: list.map((it) => it.s.schedule) })
      add(signs, VIEW_DIST.sign)
      add(blades, VIEW_DIST.blade)
    }
    // 日よけ（看板の下。壁から外へ 1.5m、先が下がるように傾ける）
    for (const [chunk, list] of byChunk((it) => it.awn.chunk)) {
      const ag = instGeo(this.awningGeo, list, (it) => it.awn.layer, true)
      const awnings = new THREE.InstancedMesh(ag.geo, this.awningLayers.material(chunk), list.length)
      list.forEach((it, i) => {
        const s = it.s
        orient(s)
        qTilt.copy(q).multiply(tilt)
        at(s, 0.72, 2.3)
        scl.set(s.w * 0.96, 1, 1.5)
        m.compose(pos, qTilt, scl)
        awnings.setMatrixAt(i, m)
      })
      tile.litGroups.push({ attrs: [ag.litAttr!], schedules: list.map((it) => it.s.schedule) })
      add(awnings, VIEW_DIST.awning)
    }
    // ガラスの店先と入口の段差（種類によらず同じ見た目なのでタイルに1つずつ）
    const gg = instGeo(this.glassGeo, items, null, true)
    const glasses = new THREE.InstancedMesh(gg.geo, this.glassMat!, items.length)
    const steps = new THREE.InstancedMesh(this.stepGeo, this.stepMat, items.length)
    items.forEach((it, i) => {
      const s = it.s
      orient(s)
      // ガラスの店先（壁にほぼ密着）
      at(s, 0.03, 1.15)
      scl.set(s.w * 0.94, 2.3, 1)
      m.compose(pos, q, scl)
      glasses.setMatrixAt(i, m)
      // 入口の段差・マット（壁の前）
      at(s, 0.55, 0.06)
      scl.set(s.w * 0.7, 0.12, 1.1)
      m.compose(pos, q, scl)
      steps.setMatrixAt(i, m)
    })
    tile.litGroups.push({ attrs: [gg.litAttr!], schedules: items.map((it) => it.s.schedule) })
    if (items.length) {
      add(glasses, VIEW_DIST.glass)
      add(steps, VIEW_DIST.step)
    }
    tile.built = true
    // 明かりは次の update で今の時間帯に合わせて書き直す
    tile.litBucket = -1
  }

  /** タイルのメッシュを捨てる（共有の形状・マテリアルは残す） */
  private disposeTile(tile: ShopTile): void {
    for (const chunk of tile.chunks) this.disposeNameChunk(tile, chunk)
    for (const child of [...tile.group.children]) {
      const mesh = child as THREE.InstancedMesh
      if (!mesh.isInstancedMesh) continue
      tile.group.remove(mesh)
      // 層番号・aLit 付きで複製した形状だけ捨てる（段差は共有の形状）
      if (mesh.geometry !== this.stepGeo) mesh.geometry.dispose()
      mesh.dispose()
    }
    tile.litGroups.length = 0
    // 借りていた層を返す（全層が空いたチャンクは TextureLayers が解放する）
    for (const key of tile.signKeys) this.signLayers.release(key)
    for (const key of tile.awningKeys) this.awningLayers.release(key)
    tile.signKeys.length = 0
    tile.awningKeys.length = 0
    tile.built = false
  }

  /**
   * 店看板の仕組みを用意する。店データ自体はここでは読まず、
   * update で近傍の1kmタイルだけ取得して配置する（pointTiles.ts）。
   * タイル形式では店が1件も無くてもインスタンスを返す。
   * manifest が無い旧形式だけ、全域JSON（疑似タイル）の有無をここで確かめ、
   * 読めなければ null（従来どおり）。
   */
  static async load(url: string, net: RoadNetwork, terrain: Terrain | null): Promise<Shops | null> {
    try {
      const source = PointTileSource.for(url)
      if (source.gated) return null
      const [manifest, hours] = await Promise.all([
        source.init(),
        // 営業時間（extras/opening-hours.json。読めなければ全店が既定の営業時間）
        OpeningHoursIndex.load(url.replace(/shops\/shops\.json$/, 'extras/opening-hours.json')),
      ])
      if (!manifest) {
        // 旧形式フォールバック: 全域JSONが読めるかだけ確かめる
        // （本体は取得源にキャッシュされ、最初の update で配置される）
        const legacy = await source.ensure<ShopTileData>(0, 0, 0)
        if (!legacy.length || !legacy[0].data?.shops) return null
      }
      return new Shops(url, source, net, terrain, hours)
    } catch {
      return null
    }
  }
}
