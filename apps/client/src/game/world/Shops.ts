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
 * 出店形態は都市部テナント型と郊外ロードサイド型を判定軸（shopForm.ts: 建物規模・
 * にぎやかさ・周囲の店の密集・前面道路幅・店先幅・業態）で分け、ロードサイド型は
 * 看板帯を建物幅に合わせて広く高くし、ガラス店先も広げてポール看板を立てる。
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
 * Muse35: 看板・袖看板・名前プレート・ガラス店先・閉店後残光は共有発光度
 * （nightEmission.ts。cityLights＋天候）で昼→夜へ連続的に移す。看板は
 * 昼0.07→夜0.36（従来0.22固定）。基準表と記録は docs/r4-muse35.md。
 * インスタンスごとの明暗は aLit 属性でシェーダーの emissive に掛け、
 * 時刻が2分刻みの区切りを跨いだときだけ近くのタイル分を書き換える。
 *   0 コンビニ / 1 スーパー / 2 飲食 / 3 小売 / 4 薬局 / 5 銀行・郵便
 *   6 ゲームセンター / 7 パチンコ・スロット（leisure / amenity=gambling から）
 *
 * 街並み改善（docs/muse-street.md）: 店先の型と地域の型を
 * shopStreet.ts で判定し、ガラス店先は業態別店内アトラス
 * （shopStreetTexture.ts、全店舗共有1枚）で描く。入口枠・方立・
 * 看板筐体の厚み・のれん・提灯・メニューボード・ポスター・
 * ネオン帯・プランターはタイルごとに1つの InstancedMesh
 * （インスタンス色＋aLit/aGlow）にまとめ、店数で密度を落とす
 * （detailLevel）。ラーメン・居酒屋・ホテル・銀行等は縦書き袖看板。
 * 配置は壁長への看板幅クランプ、車道クリアランスによる
 * 張り出し切り詰め、同名重複（チェーン無し含む）と同一地点の
 * 重複登録の抑制で、浮き・はみ出し・重なりを減らす。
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
import { shopGlassEmissive } from '../glare.ts'
import { nightEmissionUniform, shopSignEmissive } from './nightEmission.ts'
import { loadBustle, sampleBustle, type BustleGrid } from './Bustle.ts'
import { chainRoadsideAffinity, classifyShopForm, type ShopForm } from './shopForm.ts'
import { chainOf } from './shopChains.ts'
import {
  clampBladeAlong,
  clampSignWidth,
  detailLevel,
  isAlwaysOpen,
  namePlateLayout,
  shopStreetProfile,
  type ShopStreetProfile,
} from './shopStreet.ts'
import {
  drawStreetNamePlate,
  storefrontAtlasTexture,
  STOREFRONT_ATLAS_COLS,
  STOREFRONT_ATLAS_ROWS,
  verticalBladeAtlasTexture,
  verticalBladeCell,
  VERTICAL_ATLAS_COLS,
  VERTICAL_ATLAS_ROWS,
} from './shopStreetTexture.ts'

export { chainOf } from './shopChains.ts'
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
        '#include <common>\nattribute float aLit;\nattribute float aCell;\nvarying float vLit;\nvarying vec2 vShopUv;',
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        vShopUv = uv;
        {
          // 業態別店内アトラスのコマへ。端の色にじみ防止に少し内側を使う
          vec2 cellXY = vec2(mod(aCell, ${STOREFRONT_ATLAS_COLS}.0), floor(aCell / ${STOREFRONT_ATLAS_COLS}.0));
          vec2 insetUv = 0.02 + 0.96 * uv;
          vec2 atlasUv = vec2(
            (cellXY.x + insetUv.x) / ${STOREFRONT_ATLAS_COLS}.0,
            1.0 - (cellXY.y + 1.0 - insetUv.y) / ${STOREFRONT_ATLAS_ROWS}.0
          );
          #ifdef USE_MAP
            vMapUv = atlasUv;
          #endif
          #ifdef USE_EMISSIVEMAP
            vEmissiveMapUv = atlasUv;
          #endif
        }`,
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLit = aLit;')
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
        `#include <emissivemap_fragment>
        {
          // 店内の奥行き: 天井帯は明るく、棚の横ラインと方立（縦枠）で陰影を付ける。
          // 係数は1以下だけなので発光上限・ブルーム閾値には触れない。
          // 閉店シャッター側は shopOpen で混ぜて従来どおり
          float interiorPattern = 0.80 + 0.20 * smoothstep(0.78, 0.96, vShopUv.y);
          interiorPattern -= 0.16 * (1.0 - smoothstep(0.0, 0.025, abs(vShopUv.y - 0.34)));
          interiorPattern -= 0.13 * (1.0 - smoothstep(0.0, 0.025, abs(vShopUv.y - 0.57)));
          float mullionDist = abs(fract(vShopUv.x * 4.0) - 0.5);
          interiorPattern -= 0.18 * (1.0 - smoothstep(0.0, 0.03, mullionDist));
          interiorPattern = clamp(interiorPattern, 0.55, 1.0);
          totalEmissiveRadiance *= mix(1.0, interiorPattern, shopOpen) * vLit;
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'shop-shutter'
}

/**
 * 立体ディテール（入口枠・のれん・提灯・ネオン帯等）専用。
 * インスタンス色を拡散色にし、aGlow の分だけ自発光する。
 * 閉店後も ATM・ホテル入口だけ aClosedGlow × 夜の強さで残る。
 * 発光は色×0.85以下に抑え、ブルームで白飛びさせない（glare.ts）。
 */
function applyDetailPatch(mat: THREE.MeshStandardMaterial, night: { value: number }): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = night
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aLit;\nattribute float aGlow;\nattribute float aClosedGlow;\nvarying float vLit;\nvarying float vGlow;\nvarying float vClosedGlow;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvLit = aLit;\nvGlow = aGlow;\nvClosedGlow = aClosedGlow;',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uNight;\nvarying float vLit;\nvarying float vGlow;\nvarying float vClosedGlow;',
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vGlow * max(vLit, vClosedGlow * uNight) * 0.85;',
      )
  }
  mat.customProgramCacheKey = () => 'shop-detail'
}

/** 縦書き袖看板（アトラスのコマ選択＋営業時間の明暗） */
function applyVerticalBladePatch(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aLit;\nattribute float aCell;\nvarying float vLit;',
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        {
          vec2 cellXY = vec2(mod(aCell, ${VERTICAL_ATLAS_COLS}.0), floor(aCell / ${VERTICAL_ATLAS_COLS}.0));
          vec2 insetUv = 0.02 + 0.96 * uv;
          vec2 atlasUv = vec2(
            (cellXY.x + insetUv.x) / ${VERTICAL_ATLAS_COLS}.0,
            1.0 - (cellXY.y + 1.0 - insetUv.y) / ${VERTICAL_ATLAS_ROWS}.0
          );
          #ifdef USE_MAP
            vMapUv = atlasUv;
          #endif
          #ifdef USE_EMISSIVEMAP
            vEmissiveMapUv = atlasUv;
          #endif
        }`,
      )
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
  mat.customProgramCacheKey = () => 'shop-vertical-blade'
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

/** 壁に沿わせた店先の位置（x, z）・外向き（ox, oz）・幅（tools/plateau/shop-fronts.ts）。
 * 拡張要素（旧データには無い）: [5] 壁の長さ [6] 建物高さ [7] 足元面積
 * [8][9] 店先中心から壁中心へのずれ（ロードサイド型の看板を建物中央に寄せる用） */
type Front = [number, number, number, number, number, ...number[]]

/**
 * 部品ごとの表示距離の上限（m）。update の radius より小さい方までしか出さない。
 * 入口の段差やガラスは遠くでは見分けがつかず、発光する看板だけ遠くまで残す。
 * radius の具体値には依存しない。
 */
const VIEW_DIST = { sign: 1100, blade: 700, awning: 500, glass: 500, detail: 300, step: 220 }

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
  signW: number
  signY: number
  name: string
  /** 長い名前の2行レイアウト（shopStreet.ts namePlateLayout） */
  main: string
  sub: string
  widthRatio: number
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
type Place = {
  x: number; y: number; z: number; ox: number; oz: number; w: number
  schedule: OpeningSchedule; src: string
  /** 出店形態と、その見た目寸法（shopForm.ts） */
  form: ShopForm; signW: number; signH: number; signY: number
  glassH: number; awningDepth: number; poleSign: boolean
  /** 店先の型・地域の型（shopStreet.ts） */
  profile: ShopStreetProfile
  /** 道路側の壁の長さ（袖看板位置のクランプ用） */
  edgeLen?: number
  /** 24時間営業か（夜間倍率の上乗せ用） */
  alwaysOpen: boolean
}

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
  litGroups: { attrs: THREE.InstancedBufferAttribute[]; schedules: OpeningSchedule[]; multipliers?: number[] }[]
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
  private detailMat: THREE.MeshStandardMaterial | null = null
  private verticalBladeMat: THREE.MeshStandardMaterial | null = null
  private readonly nightUniform = { value: 0 }
  /**
   * 生成済みの看板マテリアル（テクスチャ配列のチャンク＋名前プレート）。
   * setNight で emissiveIntensity を昼夜ランプへ追随させる（Muse35）。
   * チャンクが解放されても参照だけ残るが、数はチャンク生成回数程度で、
   * 解放済みマテリアルへの代入は無害。名前プレートは破棄時に外す
   */
  private signMats = new Set<THREE.MeshStandardMaterial>()
  private litBucket = -1
  /** 一度でもタイルのメッシュを作ったか（初回だけ予算なしで全部作る） */
  private everBuilt = false
  /** 直近 update の中心・半径（pendingWork をその場で数えるため） */
  private lastX = 0
  private lastZ = 0
  private lastRadius = -1
  /** 配置計画中のデータタイル数（営業時間の取得待ち含む） */
  private planningTiles = 0
  private readonly url: string
  private readonly terrain: Terrain | null
  private readonly hours: OpeningHoursIndex | null
  private readonly bustle: BustleGrid | null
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
  private roadGrid = new Map<string, { x: number; z: number; dx: number; dz: number; width: number }[]>()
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
      params: { roughness: 0.6, emissive: 0xffffff, emissiveIntensity: shopSignEmissive(nightEmissionUniform.value), side: THREE.DoubleSide },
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
  private detailGeo = (() => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    // インスタンス色と掛け合わせるため白の頂点色を付ける
    const count = geo.getAttribute('position').count
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3))
    return geo
  })()
  private verticalBladeGeo = new THREE.PlaneGeometry(1, 1)
  private stepMat = new THREE.MeshStandardMaterial({ color: 0x6a675f, roughness: 0.95 })
  private poleGeo = new THREE.CylinderGeometry(0.09, 0.09, 6.4, 8)
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8d90, roughness: 0.6, metalness: 0.4 })

  /**
   * 夜ほど店先・看板を強く光らせる。閉店中は aLit で消える。
   * Muse35: 駆動は共有発光度（nightEmission.ts。applySkyToBuildings が
   * cityLights＋天候で毎フレーム更新し、Game ではこの直前に呼ばれる）を
   * 主にし、引数 night は下限として使う。看板は従来0.22固定だったため
   * 昼も光って見えたが、昼0.07→夜0.36へ連続的に移し、昼の白飛びを
   * 抑えつつ夜の発光密度を上げる（上限はブルーム閾値1.35未満）
   */
  setNight(night: number): void {
    const e = Math.min(1, Math.max(0, night, nightEmissionUniform.value))
    if (this.glassMat) this.glassMat.emissiveIntensity = shopGlassEmissive(e)
    if (this.verticalBladeMat) this.verticalBladeMat.emissiveIntensity = shopSignEmissive(e)
    for (const mat of this.signMats) mat.emissiveIntensity = shopSignEmissive(e)
    this.nightUniform.value = e
  }

  /** 営業時間の区切りが変わったタイルの aLit を書き換える */
  private applyLit(tile: ShopTile, bucket: number): void {
    tile.litBucket = bucket
    for (const group of tile.litGroups) {
      group.schedules.forEach((schedule, i) => {
        // 業態・地域ごとの夜間倍率は開店分だけに掛ける
        // （閉店中の残り CLOSED_LIT は倍率で増やさない）
        const base = litFactor(schedule, bucket)
        const mult = group.multipliers?.[i] ?? 1
        const v = Math.min(1.2, CLOSED_LIT + (base - CLOSED_LIT) * mult)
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
/** 最終処理ダイアログ用: まだ生成できていない件数（タイル＋名前アトラス＋計画中＋取得中） */
  get pendingWork(): number {
    // 直近 update の集計を保持すると、update の間にデータタイルの計画が
    // 終わって未生成タイルが増えた分が数に入らず、生成前なのに残作業0に
    // 見える（合成テストで再現）。タイル数は近傍分だけなのでその場で数える
    let work = this.planningTiles + this.resident.pendingWork
    if (this.lastRadius < 0) return work
    const nameView = Math.min(this.lastRadius, NAME_VIEW_DIST)
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - this.lastX, t.cz - this.lastZ)
      if (d >= this.lastRadius + TILE * 0.71) continue
      if (!t.built) work++
      else if (d - TILE * 0.71 < nameView) {
        for (const chunk of t.chunks) if (!chunk.mesh) work++
      }
    }
    return work
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null, hour = 12): void {
    // 近傍のデータタイルだけ取得・配置し、保持半径の外は捨てる。
    // 取得半径は実効表示半径（看板 VIEW_DIST.sign まで）＋余裕300m、
    // 保持半径はその＋600m（行き来で読み直さないため）
    const fetchRadius = Math.min(radius, VIEW_DIST.sign) + 300
    this.lastX = x
    this.lastZ = z
    this.lastRadius = radius
    this.resident.update(x, z, fetchRadius, fetchRadius + 600)
    const bucket = litBucketOf(hour)
    this.litBucket = bucket
    const nameView = Math.min(radius, NAME_VIEW_DIST)
    let budget = 4
    const sorted = sortByDistance(this.tiles, x, z)
    // 初回（データタイルが届いて最初に作るとき）は範囲内を全部作る
    let buildBudget = this.everBuilt ? BUILD_BUDGET : Infinity
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      const inRange = d < radius + TILE * 0.71
      // 範囲に入ったタイルはメッシュを作る（近い順・1回の更新で BUILD_BUDGET まで。初回は全部）
      if (inRange && !t.built && buildBudget > 0) {
        try {
          this.buildTile(t)
        } catch (e) {
          // 途中まで作ったメッシュ・借りた層を返してから投げ直す。
          // 残すと次の update の再試行でメッシュと層が二重になる
          this.disposeTile(t)
          throw e
        }
        this.everBuilt = true
        buildBudget--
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
      drawStreetNamePlate(ctx, cx, cy, NAME_CELL_W, NAME_CELL_H, p.main, p.sub)
    })
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: shopSignEmissive(nightEmissionUniform.value),
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
    applyLitPatch(material)
    this.signMats.add(material)
    const n = chunk.places.length
    const pos = new Float32Array(n * 4 * 3)
    const uv = new Float32Array(n * 4 * 2)
    const idx = new Uint32Array(n * 6)
    chunk.places.forEach((p, i) => {
      // 看板帯（中心3.1m・高さ1.15m）の下部に重ねるプレート
      const w = p.signW * 0.98 * p.widthRatio
      const h = 0.34
      const px = p.x + p.ox * 0.11
      const pz = p.z + p.oz * 0.11
      const cy = p.y + p.signY - 0.38
      const ax = p.oz
      const az = -p.ox
      // コーナーごとのタプル配列を作らず、符号だけ切り替えて直接書く
      for (let j = 0; j < 4; j++) {
        const along = (j === 0 || j === 3 ? -w : w) / 2
        const up = (j < 2 ? -h : h) / 2
        const o = (i * 4 + j) * 3
        pos[o] = px + ax * along
        pos[o + 1] = cy + up
        pos[o + 2] = pz + az * along
      }
      const col = i % NAME_COLS
      const row = Math.floor(i / NAME_COLS)
      const u0 = col / NAME_COLS
      const u1 = (col + 1) / NAME_COLS
      const v1 = 1 - row / layout.rows
      const v0 = 1 - (row + 1) / layout.rows
      const uo = i * 8
      uv[uo] = u0; uv[uo + 1] = v0
      uv[uo + 2] = u1; uv[uo + 3] = v0
      uv[uo + 4] = u1; uv[uo + 5] = v1
      uv[uo + 6] = u0; uv[uo + 7] = v1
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
    if (chunk.material) this.signMats.delete(chunk.material)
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
    bustle: BustleGrid | null = null,
  ) {
    this.url = url
    this.terrain = terrain
    this.hours = hours
    this.bustle = bustle
    // ガラス店先は業態別店内アトラス（全店舗共有1枚）を貼る。
    // 昼は店内の絵が拡散色として見え、夜は同じ絵が発光する
    const storefrontAtlas = storefrontAtlasTexture()
    const glassMat = new THREE.MeshStandardMaterial({
      map: storefrontAtlas,
      // 映り込みが強すぎるとヘッドライトで白く光るため控えめに（glare.ts）
      roughness: 0.32,
      metalness: 0.08,
      envMapIntensity: 0.5,
      side: THREE.DoubleSide,
      emissive: 0xffffff,
      emissiveMap: storefrontAtlas,
      emissiveIntensity: shopGlassEmissive(0),
    })
    applyShutterPatch(glassMat)
    this.glassMat = glassMat
    const detailMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.05,
    })
    applyDetailPatch(detailMat, this.nightUniform)
    this.detailMat = detailMat
    const verticalAtlas = verticalBladeAtlasTexture()
    const verticalBladeMat = new THREE.MeshStandardMaterial({
      map: verticalAtlas,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: verticalAtlas,
      emissiveIntensity: shopSignEmissive(nightEmissionUniform.value),
      side: THREE.DoubleSide,
    })
    applyVerticalBladePatch(verticalBladeMat)
    this.verticalBladeMat = verticalBladeMat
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
          list.push({ x, z, dx: dx / len, dz: dz / len, width: e.width })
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

  private nearestRoad(x: number, z: number): { x: number; z: number; dx: number; dz: number; width: number } | null {
    const cell = 60
    let best: { x: number; z: number; dx: number; dz: number; width: number } | null = null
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
      if (!this.resident.isRetained(key)) return
      const candidates: Candidate[] = []
      let suppressedOnRoad = 0
      // 出店形態判定（shopForm.ts）の「周囲の店の密集」用に、このタイル内の
      // 店を20m格子へ入れておく（タイル境界の向こうの店は数えないが、
      // にぎやかさ格子が境界側の密集を拾う）
      const shopGrid = new Map<string, number[]>()
      shops.forEach((shop, si) => {
        const gk = `${Math.floor(shop.x / 20)}_${Math.floor(shop.z / 20)}`
        let list = shopGrid.get(gk)
        if (!list) shopGrid.set(gk, (list = []))
        list.push(si)
      })
      const neighborsOf = (shop: Shop, self: number): number => {
        let n = 0
        const gx = Math.floor(shop.x / 20)
        const gz = Math.floor(shop.z / 20)
        for (let i = -1; i <= 1; i++) {
          for (let j = -1; j <= 1; j++) {
            for (const oi of shopGrid.get(`${gx + i}_${gz + j}`) ?? []) {
              if (oi === self) continue
              const o = shops[oi]
              const dx = o.x - shop.x
              const dz = o.z - shop.z
              if (dx * dx + dz * dz < 18 * 18) n++
            }
          }
        }
        return n
      }
      shops.forEach((shop, si) => {
        const f = fronts[si]
        const style = SHOP_STYLE[shop.k] ?? SHOP_STYLE[3]
        let x: number, z: number, ox: number, oz: number, w: number
        let edgeLen: number | undefined
        let buildingH: number | undefined
        let footprint: number | undefined
        let centerDx = 0
        let centerDz = 0
        // 前面道路幅の判定で使い回す（合う壁がない店は向き決めで引いた分）
        let nearRoad: { x: number; z: number; dx: number; dz: number; width: number } | null = null
        if (f) {
          // 建物の道路側の壁（壁からわずかに外）
          ;[x, z, ox, oz, w] = f
          x += ox * 0.04
          z += oz * 0.04
          // fronts 拡張要素（壁の長さ・建物高さ・足元面積・壁中心へのずれ）
          if (f.length >= 8) {
            edgeLen = f[5]
            buildingH = f[6]
            footprint = f[7]
          }
          if (f.length >= 10) {
            centerDx = f[8]
            centerDz = f[9]
          }
        } else {
          // 合う壁がない: 店の点で、一番近い道路の方を向ける
          const road = (nearRoad = this.nearestRoad(shop.x, shop.z))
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
        // 中心のクリアランスは左右の判定と中心判定で共用する（同じ点を2回引かない）
        const centerClear = this.roadClearance(x, y, z)
        let baseMin = centerClear
        for (const s of [-0.35, 0.35]) {
          baseMin = Math.min(baseMin, this.roadClearance(x + txv * w * s, y, z + tzv * w * s))
        }
        const tipClear = this.roadClearance(x + ox * 1.6, y, z + oz * 1.6)
        if (baseMin < -1 || (centerClear < -0.5 && tipClear < -2.2)) {
          suppressedOnRoad++
          return
        }
        const chain = chainOf(shop.name, shop.k, [shop.t, shop.c].filter(Boolean).join(' '))
        const bustleValue = this.bustle ? sampleBustle(this.bustle, shop.x, shop.z) : 0
        const neighborCount = neighborsOf(shop, si)
        const roadWidth = (nearRoad ?? this.nearestRoad(x, z))?.width ?? 0
        // 出店形態（テナント型/ロードサイド型）の判定。ロードサイド型は
        // 看板を建物幅に合わせて広げ、壁中心へ寄せ、ポール看板を立てる
        // （ポールが車道に入る配置ではポールだけ出さない）
        const formResult = classifyShopForm({
          frontW: w,
          styleW: style.w,
          edgeLen,
          buildingH,
          footprint,
          bustle: bustleValue,
          neighbors: neighborCount,
          roadWidth,
          affinity: chainRoadsideAffinity(chain, shop.k),
        })
        // 店先の型・地域の型（業態別店内・小物・夜間・配置ガード）
        const profile = shopStreetProfile(
          {
            k: shop.k,
            chain,
            name: shop.name ?? '',
            tags: [shop.t, shop.c].filter(Boolean).join(' '),
            bustle: bustleValue,
            neighbors: neighborCount,
            roadWidth,
            edgeLen,
            buildingH,
            footprint,
            form: formResult.form,
            x,
            z,
            roadClearance: centerClear,
          },
          formResult.awningDepth,
        )
        if (formResult.form === 'roadside') {
          x += centerDx
          z += centerDz
        }
        let poleSign = formResult.poleSign
        if (poleSign) {
          const px = x + oz * (formResult.signW / 2 + 0.4) + ox * 2.2
          const pz = z - ox * (formResult.signW / 2 + 0.4) + oz * 2.2
          if (this.roadClearance(px, y, pz) < 0.2) poleSign = false
        }
        // 営業時間（不明なら住宅以外の既定10:00-20:00）
        const schedule = this.hours?.scheduleFor(shop.x, shop.z, shop.name) ?? DEFAULT_NON_RESIDENTIAL
        const name = (shop.name ?? '').trim()
        candidates.push({
          shop,
          x, y, z, ox, oz, w, chain, schedule,
          form: formResult.form,
          // 看板は壁の長さに収める（壁からはみ出して浮いて見えるのを防ぐ）
          signW: clampSignWidth(formResult.signW, edgeLen),
          signH: formResult.signH,
          signY: formResult.signY,
          glassH: formResult.glassH,
          // 日よけの出は車道クリアランスで安全側に切り詰め済み
          awningDepth: profile.awningDepth,
          poleSign,
          profile,
          edgeLen,
          alwaysOpen: isAlwaysOpen(schedule),
          src: key,
          idx: si,
          named: !!name && !GENERIC_NAMES.has(name.replace(/[\s　]/g, '')),
          accepted: false,
          // 同名重複はチェーン判定の有無によらず1つにまとめる
          // （同じ店の二重登録が看板を二重に重ねていた）
          dupKey: name
            ? `${chain ?? 'name'}|${name}|${Math.round(x / 2.5)}_${Math.round(z / 2.5)}`
            : null,
        })
      })
      this.candidatesBySrc.set(key, candidates)
      this.suppressedOnRoadBySrc.set(key, suppressedOnRoad)
      this.suppressedOnRoad += suppressedOnRoad
      try {
        // 重複整理の相手（常駐分）も含めて、採否を決め直す候補を集める
        const affected = new Set<Candidate>(candidates)
        for (const c of candidates) this.registerCandidate(c, affected)
        const dirty = new Set<string>()
        for (const c of affected) this.refreshAcceptance(c, dirty)
        for (const tileKey of dirty) this.rebuildTilePlan(tileKey)
      } catch (e) {
        // 部分登録のまま残すと件数がずれ、再計画も candidatesBySrc の
        // ガードで弾かれる。このタイル分を丸ごと戻してから投げ直す
        this.removeDataTile(key)
        throw e
      }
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
      // カスタム看板・同一地点の先頭が消えれば、近くの汎用看板が復活しうる
      for (const o of this.neighborsOf(c)) {
        if (!o.chain && !removed.has(o)) affected.add(o)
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
    {
      // 近くの汎用看板（常駐分含む）はカスタム看板・同一地点の
      // 先頭候補と重なって落ちうる。相手側も決め直す
      for (const o of this.neighborsOf(c)) {
        if (!o.chain && o.src !== c.src) affected.add(o)
      }
    }
    if (c.dupKey) {
      let group = this.dupGroups.get(c.dupKey)
      if (!group) this.dupGroups.set(c.dupKey, (group = []))
      // 到着順に依らない決定的な順序（座標・向き・由来）で先頭を決める。
      // 挿入のたびに全体を sort し直さず、二分探索で位置に入れる
      let lo = 0
      let hi = group.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (compareCandidates(group[mid], c) < 0) lo = mid + 1
        else hi = mid
      }
      group.splice(lo, 0, c)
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
    if (c.dupKey && this.dupGroups.get(c.dupKey)?.[0] !== c) {
      // 同名・同チェーンの重複登録は決定的な先頭だけ
      accepted = false
    } else if (c.chain) {
      accepted = true
    } else {
      accepted = true
      const gx = Math.floor(c.x / 5)
      const gz = Math.floor(c.z / 5)
      outer: for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const o of this.candidateGrid.get(`${gx + i}_${gz + j}`) ?? []) {
            if (o === c) continue
            if (o.ox * c.ox + o.oz * c.oz <= 0.9) continue
            const dx = o.x - c.x
            const dz = o.z - c.z
            const dist2 = dx * dx + dz * dz
            // カスタム看板と重なる汎用看板
            // 名前が違っても同一地点・同じ向きの二重登録は
            // 決定的な先頭だけ残す（店先幅2.5m以上が必ず重なる距離）
            if ((o.chain && dist2 < 2.5 * 2.5) || (dist2 < 1.0 && compareCandidates(o, c) < 0)) {
              accepted = false
              break outer
            }
          }
        }
      }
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
        const name = (c.shop.name ?? '').trim()
        const layout = namePlateLayout(name)
        names.push({
          x: c.x, y: c.y, z: c.z, ox: c.ox, oz: c.oz, w: c.w, signW: c.signW, signY: c.signY,
          name,
          main: layout.main,
          sub: layout.sub,
          widthRatio: layout.widthRatio,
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
      // 生成済み看板マテリアルとして登録し、現在の発光度へ即合わせる
      this.signMats.add(mat)
      mat.emissiveIntensity = shopSignEmissive(nightEmissionUniform.value)
      const sg = instGeo(this.signGeo, list, (it) => it.sign.layer, true)
      const bg = instGeo(this.bladeGeo, list, (it) => it.sign.layer, true)
      const signs = new THREE.InstancedMesh(sg.geo, mat, list.length)
      const blades = new THREE.InstancedMesh(bg.geo, mat, list.length)
      list.forEach((it, i) => {
        const s = it.s
        orient(s)
        // 看板帯（テナント型: 高さ3.1m・幅は店先幅。ロードサイド型: 建物幅に
        // 合わせて広く高く。壁から 0.08m）
        at(s, 0.08, s.signY)
        scl.set(s.signW, s.signH, 1)
        m.compose(pos, q, scl)
        signs.setMatrixAt(i, m)
        // 袖看板（店先の端で、壁から直角に突き出す。道路を走る車から見える。
        // ロードサイド型はポール看板、縦書き型は専用アトラス、
        // 住宅街の汎用小売は間引く。位置は壁の内側に収める）
        if (s.poleSign || !s.profile.blade || s.profile.bladeVertical) {
          scl.set(0, 0, 0)
          m.compose(pos, q, scl)
        } else {
          const along = clampBladeAlong(s.w / 2 + 0.1, s.edgeLen, s.signW)
          at(s, s.profile.bladeOut / 2 + 0.08, 3.3, along)
          scl.set(0.16, 1.7, s.profile.bladeOut)
          m.compose(pos, q, scl)
        }
        blades.setMatrixAt(i, m)
      })
      // ポール看板（ロードサイド型だけ。駐車場側に柱を立て、道路を走る車から
      // 見える向き（壁と直角）にチェーン看板の板を付ける）
      const roadside = list.filter((it) => it.s.poleSign)
      if (roadside.length) {
        const pg = instGeo(this.bladeGeo, roadside, (it) => it.sign.layer, true)
        const boards = new THREE.InstancedMesh(pg.geo, mat, roadside.length)
        const poles = new THREE.InstancedMesh(this.poleGeo, this.poleMat, roadside.length)
        const qPole = new THREE.Quaternion()
        const rotY = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
        roadside.forEach((it, i) => {
          const s = it.s
          orient(s)
          const along = s.signW / 2 + 0.4
          at(s, 2.2, 3.2, along)
          scl.set(1, 1, 1)
          m.compose(pos, q, scl)
          poles.setMatrixAt(i, m)
          qPole.copy(q).multiply(rotY)
          at(s, 3.2, 5.4, along)
          scl.set(2.6, 1.6, 0.18)
          m.compose(pos, qPole, scl)
          boards.setMatrixAt(i, m)
        })
        tile.litGroups.push({ attrs: [pg.litAttr!], schedules: roadside.map((it) => it.s.schedule) })
        add(boards, VIEW_DIST.sign)
        add(poles, VIEW_DIST.blade)
      }
      tile.litGroups.push({
        attrs: [sg.litAttr!, bg.litAttr!],
        schedules: list.map((it) => it.s.schedule),
        multipliers: list.map((it) => it.s.profile.nightBoost * (it.s.alwaysOpen ? 1.04 : 1)),
      })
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
        at(s, s.awningDepth * 0.48, s.glassH)
        // 商店街・繁華街は隣と連続して見えるよう全幅、住宅街は少し狭く
        const awningW = s.profile.region === 'residential' || s.profile.region === 'industrial'
          ? s.signW * 0.88
          : s.signW * 0.98
        scl.set(awningW, 1, s.awningDepth)
        m.compose(pos, qTilt, scl)
        awnings.setMatrixAt(i, m)
      })
      tile.litGroups.push({ attrs: [ag.litAttr!], schedules: list.map((it) => it.s.schedule) })
      add(awnings, VIEW_DIST.awning)
    }
    // ガラスの店先（業態別店内アトラス）と入口の段差
    const gg = instGeo(this.glassGeo, items, null, true)
    gg.geo.setAttribute(
      'aCell',
      new THREE.InstancedBufferAttribute(Float32Array.from(items, (it) => it.s.profile.cell), 1),
    )
    const glasses = new THREE.InstancedMesh(gg.geo, this.glassMat!, items.length)
    const steps = new THREE.InstancedMesh(this.stepGeo, this.stepMat, items.length)
    items.forEach((it, i) => {
      const s = it.s
      orient(s)
      at(s, 0.03, s.glassH / 2)
      scl.set(s.signW * 0.94, s.glassH, 1)
      m.compose(pos, q, scl)
      glasses.setMatrixAt(i, m)
      // 入口の段差・マットは自動ドアの前にだけ置く（店先全幅にしない）
      const doorAlong = (s.profile.doorAt - 0.5) * s.signW * 0.94
      at(s, s.profile.stepDepth / 2, 0.06, doorAlong)
      scl.set(Math.max(1.6, s.profile.doorW + 0.9), 0.12, s.profile.stepDepth)
      m.compose(pos, q, scl)
      steps.setMatrixAt(i, m)
    })
    tile.litGroups.push({
      attrs: [gg.litAttr!],
      schedules: items.map((it) => it.s.schedule),
      multipliers: items.map((it) => it.s.profile.nightBoost * (it.s.alwaysOpen ? 1.05 : 1)),
    })
    if (items.length) {
      add(glasses, VIEW_DIST.glass)
      add(steps, VIEW_DIST.step)
    }
    // 縦書き袖看板（ラーメン・居酒屋・ホテル・銀行等。両面とも
    // 文字が反転しないよう裏面は向きを反転した板を重ねる）
    const vertical = items.filter((it) => it.s.profile.blade && it.s.profile.bladeVertical && !it.s.poleSign)
    if (vertical.length) {
      // 両面分（表・裏）を1つの配列にし、属性・スケジュールで使い回す
      const both = vertical.concat(vertical)
      const vg = instGeo(this.verticalBladeGeo, both, null, true)
      vg.geo.setAttribute(
        'aCell',
        new THREE.InstancedBufferAttribute(
          Float32Array.from(both, (it) => verticalBladeCell(it.s.profile.archetype)),
          1,
        ),
      )
      const vBlades = new THREE.InstancedMesh(vg.geo, this.verticalBladeMat!, vertical.length * 2)
      const qV = new THREE.Quaternion()
      const rotPos = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
      const rotNeg = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2)
      vertical.forEach((it, i) => {
        const s = it.s
        orient(s)
        const along = clampBladeAlong(s.w / 2 + 0.1, s.edgeLen, s.signW)
        const out = s.profile.bladeOut / 2 + 0.08
        qV.copy(q).multiply(rotPos)
        at(s, out, 3.15, along + 0.045)
        scl.set(s.profile.bladeOut, 1.7, 1)
        m.compose(pos, qV, scl)
        vBlades.setMatrixAt(i, m)
        qV.copy(q).multiply(rotNeg)
        at(s, out, 3.15, along - 0.045)
        m.compose(pos, qV, scl)
        vBlades.setMatrixAt(i + vertical.length, m)
      })
      tile.litGroups.push({
        attrs: [vg.litAttr!],
        schedules: both.map((it) => it.s.schedule),
        multipliers: both.map((it) => it.s.profile.nightBoost),
      })
      add(vBlades, VIEW_DIST.blade)
    }
    // 立体ディテール（入口枠・方立・看板筐体・のれん・提灯・
    // メニューボード・ポスター・ネオン帯・プランター等）。
    // タイルごとに1つの InstancedMesh にまとめ、店数が多い
    // タイルでは密度を落とす（detailLevel。描画命令は増えない）
    {
      interface Detail {
        s: Place; along: number; out: number; up: number
        sx: number; sy: number; sz: number; color: number
        glow: number; closedGlow: number
      }
      const details: Detail[] = []
      const level = detailLevel(items.length)
      const push = (
        s: Place, along: number, out: number, up: number,
        sx: number, sy: number, sz: number, color: number,
        glow = 0, closedGlow = 0,
      ) => details.push({ s, along, out, up, sx, sy, sz, color, glow, closedGlow })
      for (const it of items) {
        const s = it.s
        const prof = s.profile
        const glassW = s.signW * 0.94
        const doorAlong = (prof.doorAt - 0.5) * glassW
        // 看板筐体の厚み（平面看板が壁に貼り付いて見えるのを防ぐ）
        push(s, 0, 0.075 - prof.signDepth / 2, s.signY, s.signW + 0.12, s.signH + 0.12, prof.signDepth, prof.frameColor)
        // 入口枠（両脇の柱＋上枠）と自動ドアの中央の継ぎ目
        push(s, doorAlong - prof.doorW / 2, 0.07, s.glassH / 2, 0.09, s.glassH, 0.09, prof.frameColor)
        push(s, doorAlong + prof.doorW / 2, 0.07, s.glassH / 2, 0.09, s.glassH, 0.09, prof.frameColor)
        push(s, doorAlong, 0.07, s.glassH - 0.05, prof.doorW + 0.18, 0.1, 0.09, prof.frameColor)
        push(s, doorAlong, 0.055, s.glassH / 2, 0.035, s.glassH * 0.94, 0.04, prof.frameColor)
        // 窓の方立（縦枠）。入口にかかる位置は除く
        const mullions = level === 0 ? Math.min(2, prof.mullions) : prof.mullions
        for (let i = 1; i <= mullions; i++) {
          const along = -glassW / 2 + (i * glassW) / (mullions + 1)
          if (Math.abs(along - doorAlong) < prof.doorW / 2 + 0.18) continue
          push(s, along, 0.055, s.glassH / 2, 0.06, s.glassH, 0.06, prof.frameColor)
        }
        // 足元の巾木帯
        push(s, 0, 0.05, 0.09, glassW, 0.18, 0.07, prof.frameColor)
        if (level >= 1) {
          // 日よけ前縁の垂れ幕帯
          push(s, 0, s.awningDepth * 0.94, s.glassH - 0.34, s.signW * 0.96, 0.24, 0.04, prof.accentColor, prof.region === 'downtown' ? 0.18 : 0.04)
          if (prof.neonStrip) {
            push(s, 0, 0.13, s.signY - s.signH / 2 - 0.1, s.signW * 0.96, 0.05, 0.05, prof.accentColor, 0.85)
          }
          if (prof.noren) {
            // のれん（入口上部に3枚。竿付き）
            push(s, doorAlong, 0.18, s.glassH - 0.12, prof.doorW + 0.3, 0.04, 0.04, 0x6a563e)
            for (let i = -1; i <= 1; i++) {
              push(s, doorAlong + i * (prof.doorW / 3), 0.18, s.glassH - 0.42, prof.doorW / 3 - 0.04, 0.56, 0.03, prof.accentColor, 0.06)
            }
          }
          // 窓際ポスター板（アトラス内のポスターと重ねて立体感を出す）
          const posterCount = level === 1 ? Math.min(1, prof.posters) : prof.posters
          const posterColors = [prof.accentColor, 0xf4f1ea, 0xe8d8a8]
          for (let i = 0; i < posterCount; i++) {
            const along = (i % 2 === 0 ? -1 : 1) * (glassW / 2 - 0.42 - Math.floor(i / 2) * 0.68)
            if (Math.abs(along - doorAlong) < prof.doorW / 2 + 0.4) continue
            push(s, along, 0.065, 1.3, 0.52, 0.68, 0.03, posterColors[i % posterColors.length], 0.16)
          }
          // 銀行ATM・ホテル入口の閉店後も残る灯り
          if (prof.closedGlow > 0) {
            push(s, doorAlong, 0.12, s.glassH - 0.48, Math.min(1.6, prof.doorW), 0.09, 0.06, prof.interiorColor, 0.7, prof.closedGlow)
          }
        }
        if (level >= 2) {
          if (prof.lantern) {
            for (const side of [-1, 1]) {
              const along = doorAlong + side * (prof.doorW / 2 + 0.42)
              push(s, along, 0.44, 2.42, 0.035, 0.34, 0.035, 0x3a342e)
              push(s, along, 0.44, 2.12, 0.34, 0.42, 0.34, 0xff8a3a, 0.9)
            }
          }
          if (prof.menuBoard) {
            const along = doorAlong > 0 ? doorAlong - prof.doorW / 2 - 0.62 : doorAlong + prof.doorW / 2 + 0.62
            push(s, along, 0.58, 0.56, 0.62, 1.12, 0.06, 0x4a423a, 0.1)
            push(s, along, 0.62, 0.82, 0.5, 0.56, 0.02, 0xf4efe6, 0.22)
            push(s, along, 0.63, 1.04, 0.5, 0.12, 0.02, prof.accentColor, 0.25)
          }
          if (prof.planter) {
            const along = doorAlong > 0 ? doorAlong - prof.doorW / 2 - 0.85 : doorAlong + prof.doorW / 2 + 0.85
            push(s, along, 0.52, 0.22, 1.1, 0.44, 0.42, 0x5a4a38)
            push(s, along, 0.52, 0.52, 1.02, 0.2, 0.36, 0x3a6a34, 0.03)
          }
        }
      }
      if (details.length) {
        const geo = this.detailGeo.clone()
        const litAttr = new THREE.InstancedBufferAttribute(new Float32Array(details.length).fill(1), 1)
        geo.setAttribute('aLit', litAttr)
        geo.setAttribute('aGlow', new THREE.InstancedBufferAttribute(Float32Array.from(details, (d) => d.glow), 1))
        geo.setAttribute(
          'aClosedGlow',
          new THREE.InstancedBufferAttribute(Float32Array.from(details, (d) => d.closedGlow), 1),
        )
        const mesh = new THREE.InstancedMesh(geo, this.detailMat!, details.length)
        const color = new THREE.Color()
        details.forEach((d, i) => {
          orient(d.s)
          at(d.s, d.out, d.up, d.along)
          scl.set(d.sx, d.sy, d.sz)
          m.compose(pos, q, scl)
          mesh.setMatrixAt(i, m)
          mesh.setColorAt(i, color.setHex(d.color))
        })
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
        tile.litGroups.push({
          attrs: [litAttr],
          schedules: details.map((d) => d.s.schedule),
          multipliers: details.map((d) => d.s.profile.nightBoost),
        })
        add(mesh, VIEW_DIST.detail)
      }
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
      if (mesh.geometry !== this.stepGeo && mesh.geometry !== this.poleGeo) mesh.geometry.dispose()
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
      const [manifest, hours, bustle] = await Promise.all([
        source.init(),
        // 営業時間（extras/opening-hours.json。読めなければ全店が既定の営業時間）
        OpeningHoursIndex.load(url.replace(/shops\/shops\.json$/, 'extras/opening-hours.json')),
        // にぎやかさ格子（出店形態判定用。読めなければ0として扱う）
        loadBustle(url).catch(() => null),
      ])
      if (!manifest) {
        // 旧形式フォールバック: 全域JSONが読めるかだけ確かめる
        // （本体は取得源にキャッシュされ、最初の update で配置される）
        const legacy = await source.ensure<ShopTileData>(0, 0, 0)
        if (!legacy.length || !legacy[0].data?.shops) return null
      }
      return new Shops(url, source, net, terrain, hours, bustle)
    } catch {
      return null
    }
  }
}
