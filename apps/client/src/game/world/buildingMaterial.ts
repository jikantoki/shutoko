/**
 * ビルの見た目（シェーダー）。
 *
 * 画像は使わず、壁の「横の位置」と「高さ」（m）から窓の格子を計算して描く。
 * 面の向きと位置から窓の位置を求めるので、LOD1（箱）にも LOD2（屋根の形あり）にも同じように使える。
 * 外壁のパターンは15種類あり、建物分類（seed2 上位3bit。一軒家／アパート寄り／
 * マンション寄り／その他）と用途クラス（seed の下位4bit）で選ぶ（2026-12-23）。
 * 分類は変換側で用途・構造・階数・高さ・足元面積から確度3段階で判定したもの
 * （packages/shared/src/buildingClass.ts）。規模（seed2 の次の2bit）も窓間隔等に反映する。
 * 用途が不明な建物は高さと乱数で選ぶ（高い建物ほどオフィス・ガラス張りが多い）。
 *   分類: 一軒家→13・5・12 / アパート寄り→14・5 / マンション寄り→3・7・11
 *   用途: 3 店舗→4 / 4 業務→0・1・2 / 5 宿泊→0・1 / 9 運輸倉庫・10 工場→6
 * 公共施設（R4 Muse52）: seed2 の5bit詳細分類（publicFacilityKind）で
 *   17〜19 校舎3系統 / 20 体育館 / 21 消防署 / 22 警察署 / 23 交番 /
 *   24 庁舎 / 25 病院 / 26 図書館・公民館 / 27 公営住宅 / 28 学校付属棟
 * の専用外壁に切り替える（publicFacilities/facade.glsl.ts）。詳細分類が無い
 * 旧データは用途6/7/8から汎用公共施設として同じ系統に入る。公共施設では
 * 1階店舗・バルコニー・住宅カーテン・繁華街広告（busy）を出さない。
 *
 *   0 オフィス     … 格子状の窓
 *   1 連続窓       … 横一列につながった窓（白いパネル）
 *   2 ガラス張り   … カーテンウォール（ほぼ全面ガラス）
 *   3 マンション   … 縦長の窓＋ベランダの手すり
 *   4 雑居ビル     … カラフルな外壁、夜はネオン色の窓も
 *   5 低層タイル   … 茶色いタイルと小さな窓
 *   6 工場・倉庫   … 窓の少ない大きな壁
 *   7 タイル張り   … 小口タイルの目地（マンション・中層ビル）
 *   8 石張り       … 石の目地と面取り（銀行・ホテル・官公庁）
 *   9 金属パネル   … 縦リブのサイディング（店舗・倉庫）
 *  10 フィン付きガラス … 縦フィンのカーテンウォール
 *  11 打ちっぱなし … 型枠の目地とPコン跡
 *  12 レンガ       … レンガ積みの目地（低層）
 *  13 一軒家       … 横張りサイディングと小さめの窓（店舗なし）
 *  14 アパート     … 薄いサイディング／ALC、ベランダと外廊下っぽい横帯
 *  15 立体駐車場   … 開放デッキ・スラブ・柱・ガードレール・停車中の車
 *  16 大型倉庫・商業施設 … 大きな壁面・高窓・搬入口シャッター・上部の帯
 *
 * 地域差（2026-12-24、cityDistrict.ts）: 実在の地区中心からの距離で
 * 丸の内・大手町・新宿副都心はガラス/フィン/石張り、銀座は石張り・ガラス
 * （看板の派手さは抑える）、下町は低層タイル/レンガ、湾岸は大型倉庫、
 * 郊外住宅は暖色で深夜に早く寝静まる分布に寄せる。建物の増設・移動はせず
 * 外壁と窓明かりだけを変える。低画質（LITE）では地区判定を計算しない。
 * 非常階段・窓下室外機・換気口・伸縮目地・巾木・高層の入口・頂部
 * ライトアップ・屋上の設備パッド/歩廊/排水口もシェーダーで描く。
 *
 * 汚れ（雨だれ・排気の黒ずみ・色むら・足元の跳ね返り・窓台の下の筋）、窓ごとの
 * カーテン／ブラインド／開いた窓／窓際の物の影、バルコニーの手すりと洗濯物、
 * 1階の店の種類（コンビニ・飲食・小売・ロビー・シャッター）と文字っぽい看板、
 * 窓明かりの色温度と階ごとの点灯の偏りもシェーダー内で生成する。
 * 角は面の端の位置が分からないため、シルエット際のフレネルで面取りらしく見せる。
 * 夜はランダムに窓の明かりを点け、遠くでは窓が細かくなりすぎてチラつくので平均の色に溶かす。
 * 窓明かりと1階店舗の明かりは営業時間で点け消しする（2026-12-13）。
 * 建物ごとの営業時間は持たないため、用途クラスで既定を使う:
 * 住宅・共同住宅は8:00-23:00、宿泊は24時間、それ以外（業務・店舗・教育・不明等）は
 * 10:00-20:00。時間外も残業・警備・夜更かしの残り明かりとして点灯率を
 * 住宅18%・住宅以外10%まで落とすだけにし、真っ暗にはしない。
 * 1階店舗の店内・看板帯は住宅以外と同じ10:00-20:00で、時間外は発光がほぼ消え、
 * 店内はシャッター（横の筋のある灰色の板）に替わる（ロビーだけ暗いガラス）。
 * 店内・看板帯・壁看板・窓明かりの発光は、広い面積でブルーム閾値を超えて
 * 白飛びしないよう上限0.7〜0.85程度に抑えてある（2026-12-19、glare.ts）。
 * 店看板そのものは実営業時間（openingHours.ts）で個別に点け消しする。
 * 明かりの窓はインテリアマッピングで部屋の奥行き（天井・床・奥の壁・ブラインド）を描くので、
 * 低画質（LITE定義）ではインテリア・汚れ・素材感・屋上の細部を計算自体から外し、窓格子と点灯だけにする。
 * 視点が動くと窓の向こうに立体感が出る。1階は店舗・看板帯・シャッターを描き分ける。
 *
 * 近づくとチープに見える問題への第一弾（2026-12-16。監査 B1・B3・B7・B4）:
 *   B1 影を受ける … three の shadowmap チャンクで影マップをサンプリングし、隣の建物・
 *      街路樹・高架の影が壁に落ちるようにした（影が有効な高・最高画質だけ。太陽の
 *      直接光だけを弱め、空からの光と窓明かりは弱めない）。足元の接地暗部も補強。
 *   B3 素材の法線・粗さ・映り込み … 目地・リブ・面取りの高さ場から疑似法線を作って
 *      光の当たり方を変え、素材ごとに鏡面反射の鋭さを変える。ガラスには空の
 *      グラデーションと向かいの建物のシルエットっぽい映り込みを入れた。
 *   B7 色とコントラスト … 壁色の彩度と明暗差を上げ、近距離だけ cm 単位の粒状感を足す。
 *   B4 建物ごとの乱数 … seed2（16bit）で壁色の色相、階高・窓間隔の±10%、
 *      窓格子と店舗区画の横位置オフセットを建物ごとに変える（従来は16通りの繰り返し）。
 * いずれもジオメトリは増やさず、低画質（LITE）では計算自体を外して従来どおりにする。
 *
 * 航空写真の平均色（P5、2026-12-26）: データ生成時に国土地理院の地理院タイル
 * 「全国最新写真（シームレス）」から建物ごとの平均色を求め、タイル末尾の
 * trailer に壁・屋根の RGB565 として焼き込んだもの（aerialTint.ts）を、
 * 手続き壁色へ混ぜる。屋根は写真で直接見えている色なので強く（0.8）、
 * 壁は色相の気配として弱めに混ぜ、ガラス張り・立体駐車場・公共施設は
 * 分類の見た目を壊さないようさらに弱める。窓・看板・夜の明かりは従来どおり
 * 手続き生成で、色なし（0）の建物・旧データ・ランドマークは従来色のまま。
 * 混色は LITE でも行う（頂点属性を読むだけで追加の取得・計算はほぼ無い）。
 * 出典は CreditsPage.vue。
 *
 * 屋根材質（G6、2026-12-26。roofMaterial.ts）: 屋上面を陸屋根防水／瓦／
 * 化粧スレート／金属に分け、分類（建物分類・用途・高さ・規模・公共施設・
 * 外壁・勾配・決定的ハッシュ）と実寸の手続き模様（瓦の段、スレートの段、
 * 立平・折板の縦ハゼ、防水シート継ぎ目と砂利）を中画質以上で描く。
 * 航空写真色がある建物は地色を写真色のままにし、模様の明暗（平均≒1）と
 * 粗さ・鏡面だけを掛ける。模様は距離フェードでモアレを避け、低画質（LITE）
 * では従来の単色屋根のまま。設備パッド・歩廊・排水口・水たまりは陸屋根
 * 防水の面だけに出す。濡れは sky.rain、積雪は setBuildingRoofSnow
 * （既定0。季節側の接続待ち）。
 */
import * as THREE from 'three'
import type { SkyState } from './DayNight.ts'
import { TERRAIN_GLSL } from './Terrain.ts'
import { CITY_DISTRICT_GLSL } from './cityDistrict.ts'
import {
  buildingLitRatio,
  buildingWindowGlow,
  setNightEmissionFromSky,
} from './nightEmission.ts'
import { AD_CELL_COUNT, adAtlasUniforms, getSharedAdAtlas } from '../advertising/adAtlasTexture.ts'
import { advertisingGlsl } from '../advertising/wallAdGlsl.ts'
import { PUBLIC_FACADE_GLSL } from './publicFacilities/facade.glsl.ts'
import { ROOF_GLSL } from './roofMaterial.ts'

export const FACADE_NAMES = [
  'オフィス', '連続窓', 'ガラス張り', 'マンション', '雑居ビル', '低層タイル', '工場・倉庫',
  'タイル張り', '石張り', '金属パネル', 'フィン付きガラス', '打ちっぱなし', 'レンガ',
  '一軒家', 'アパート', '立体駐車場', '大型倉庫・商業施設',
  '校舎A（旧）', '校舎B（改修済み）', '校舎C（新RC）', '体育館', '消防署', '警察署',
  '交番', '庁舎', '病院', '図書館・公民館', '公営住宅', '学校付属棟',
]

const vertexShader = /* glsl */ `
  attribute float seed;
  attribute float seed2;
  // 航空写真の平均色（P5）: (壁 RGB565, 屋根 RGB565)。0 は色なし
  attribute vec2 aerialTint;
  ${TERRAIN_GLSL}
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec2 vUv;
  varying float vSeed;
  varying float vSeed2;
  varying vec2 vAerial;
  varying float vHeight;
  varying float vUsage;
  // タイル原点からの相対位置（屋根模様の座標用。ワールド座標のままでは
  // 遠方で fract の精度が落ちるため）
  varying vec3 vLocal;
  #include <common>
  #include <fog_pars_vertex>
  #include <shadowmap_pars_vertex>
  void main() {
    // seed = 高さ(m) × 256 + 乱数上位4bit × 16 + 用途クラス。頂点シェーダーで分けて渡す
    vHeight = floor(seed / 256.0);
    float low = seed - vHeight * 256.0;
    vUsage = mod(low, 16.0);
    vSeed = floor(low / 16.0) / 16.0;
    vSeed2 = seed2;
    vAerial = aerialTint;
    vec4 world = modelMatrix * vec4(position, 1.0);
    // 地形の標高ぶん持ち上げる（足元が少し埋まるよう 0.3m 下げる）
    world.y += terrainHeight(world.xz) - 0.3;
    vWorld = world.xyz;
    // ランドマークのように回転して置く建物でも光の向きが合うよう、法線もワールド向きに直す
    // （通常の建物タイルは回転していないので結果は同じ）
    vNormal = normalize(mat3(modelMatrix) * normal);
    // 窓の位置: 横 = 壁に沿った距離、縦 = 高さ（タイルの原点からの距離で計算して誤差を小さく）
    vec3 lp = (modelMatrix * vec4(position, 1.0)).xyz - modelMatrix[3].xyz;
    vec2 th = normalize(vec2(-normal.z, normal.x) + vec2(1e-4, 0.0));
    vTangent = vec3(th.x, 0.0, th.y);
    vUv = vec2(dot(lp.xz, th), lp.y);
    vLocal = lp;
    vec4 mvPosition = viewMatrix * world;
    // 影を受けるための座標（shadowmap_vertex が transformedNormal と worldPosition を読む。
    // 地形の持ち上げ済みの world を渡すので、影を落とす側（customDepthMaterial）とそろう）
    vec3 transformedNormal = normalize(normalMatrix * normal);
    vec4 worldPosition = world;
    #include <shadowmap_vertex>
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`

const fragmentShader = /* glsl */ `
  #include <common>
  uniform vec3 lightDir;
  uniform vec3 lightColor;
  uniform vec3 hemiSky;
  uniform vec3 hemiGround;
  uniform float litRatio;
  uniform float windowGlow;
  uniform float hour;
  uniform float day;
  uniform vec3 skyColor;
  // 影カメラの半径（m）。影の縁を薄める距離に使う（setBuildingShadowRadius で画質に合わせる）
  uniform float shadowRadiusM;
  // 描画半径の縁で霧色へ溶かす距離範囲（m。x=開始 y=終了。
  // setBuildingEdgeFade で半径に合わせる。既定は無効＝遠く）
  uniform vec2 edgeFade;
  // 壁色の色味（既定は白＝無効。ランドマークが登録色の色味だけを残すために使う）
  uniform vec3 tint;
  // 街のにぎやかさ（Bustle.ts。0〜1、40m 格子を線形補間）
  uniform sampler2D bustleMap;
  uniform vec2 bustleOrigin;
  uniform vec2 bustleSize;
  // 屋外広告の共有アトラス（advertising/。屋上広告と共通の1枚）
  uniform sampler2D adAtlas;
  uniform vec4 adCells[${AD_CELL_COUNT}];
  uniform vec2 adGlow[${AD_CELL_COUNT}];
  // __ADVERTISING_GLSL__
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec2 vUv;
  varying float vSeed;
  varying float vSeed2;
  varying vec2 vAerial;
  varying float vHeight;
  varying float vUsage;
  varying vec3 vLocal;
  #include <fog_pars_fragment>
  #include <bsdfs>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // なめらかなまだら（色むら・汚れ用）。格子の角を補間するだけの安いノイズ
  float vnoise(vec2 p, float s) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 o = vec2(s, s * 1.7);
    float a = hash21(i + o);
    float b = hash21(i + vec2(1.0, 0.0) + o);
    float c = hash21(i + vec2(0.0, 1.0) + o);
    float d = hash21(i + vec2(1.0, 1.0) + o);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  // 航空写真の平均色 RGB565 を 0〜1 の色へ（P5。0 は色なしで呼ばない）
  vec3 aerialRgb(float v) {
    float r = floor(v / 2048.0);
    float g = floor(mod(v, 2048.0) / 32.0);
    float b = mod(v, 32.0);
    return vec3(r / 31.0, g / 63.0, b / 31.0);
  }

  // 格子の目地（p は格子単位の座標、w は目地の半分の太さ）
  float gridLine(vec2 p, float w) {
    vec2 d = min(fract(p), 1.0 - fract(p));
    return 1.0 - smoothstep(w, w * 2.4 + 0.001, min(d.x, d.y));
  }

  float rectMask(vec2 p, vec4 r) {
    return step(r.x, p.x) * step(p.x, r.y) * step(r.z, p.y) * step(p.y, r.w);
  }
${ROOF_GLSL}

  // 文字っぽい模様（升目 lp は 0〜1。横棒・縦棒・斜めの画を乱数 gh で組み合わせる）
  float glyphMask(vec2 lp, float gh) {
    float inside = step(0.1, lp.x) * step(lp.x, 0.9) * step(0.06, lp.y) * step(lp.y, 0.94);
    float st = 0.0;
    st = max(st, step(0.74, lp.y) * step(lp.y, 0.9) * step(0.45, fract(gh * 3.7)));
    st = max(st, step(0.44, lp.y) * step(lp.y, 0.58) * step(0.4, fract(gh * 7.3)));
    st = max(st, step(0.1, lp.y) * step(lp.y, 0.26) * step(0.5, fract(gh * 11.9)));
    st = max(st, step(0.12, lp.x) * step(lp.x, 0.28) * step(0.45, fract(gh * 5.1)));
    st = max(st, step(0.72, lp.x) * step(lp.x, 0.88) * step(0.5, fract(gh * 13.7)));
    st = max(st, step(0.44, lp.x) * step(lp.x, 0.56) * step(0.55, fract(gh * 19.1)));
    st = max(st, (1.0 - smoothstep(0.06, 0.12, abs(lp.x - lp.y))) * step(0.7, fract(gh * 17.3)));
    return inside * st * step(0.12, gh);
  }

  // 広告・看板の地色（派手め。signPalette より彩度の高い色を多めに）
  vec3 adPalette(float h) {
    if (h < 0.14) return vec3(0.95, 0.18, 0.42);
    if (h < 0.28) return vec3(0.15, 0.55, 0.98);
    if (h < 0.4) return vec3(0.98, 0.84, 0.18);
    if (h < 0.52) return vec3(0.55, 0.25, 0.85);
    if (h < 0.64) return vec3(0.1, 0.78, 0.72);
    if (h < 0.76) return vec3(0.98, 0.45, 0.12);
    if (h < 0.88) return vec3(0.08, 0.08, 0.1);
    return vec3(0.96, 0.95, 0.93);
  }

  vec3 signPalette(float h) {
    if (h < 0.16) return vec3(0.92, 0.22, 0.16);
    if (h < 0.32) return vec3(0.12, 0.42, 0.92);
    if (h < 0.46) return vec3(0.97, 0.78, 0.20);
    if (h < 0.58) return vec3(0.10, 0.62, 0.38);
    if (h < 0.70) return vec3(0.95, 0.50, 0.12);
    if (h < 0.82) return vec3(0.16, 0.16, 0.20);
    return vec3(0.93, 0.92, 0.89);
  }

  vec3 pastel(float h) {
    if (h < 0.25) return vec3(0.88, 0.84, 0.74);
    if (h < 0.5) return vec3(0.70, 0.80, 0.88);
    if (h < 0.75) return vec3(0.90, 0.76, 0.76);
    return vec3(0.74, 0.84, 0.72);
  }

  ${CITY_DISTRICT_GLSL}
  ${PUBLIC_FACADE_GLSL}
  // 分類と用途クラスで外壁パターンを選ぶ（不明なときは高さと乱数）。r / r2 は建物ごとの乱数
  //   0 オフィス / 1 連続窓 / 2 ガラス張り / 3 マンション / 4 雑居ビル / 5 低層タイル / 6 工場・倉庫
  //   7 タイル張り / 8 石張り / 9 金属パネル / 10 フィン付きガラス / 11 打ちっぱなし / 12 レンガ
  //   13 一軒家 / 14 アパート
  //   分類 cls: 0 不明 / 1 一軒家 / 2 アパート寄り / 3 マンション寄り / 4 その他
  int pickStyle(float h, float r, float r2, float usage, int cls, int scaleTier) {
    int u = int(usage + 0.5);
    if (cls == 1) return r < 0.55 ? 13 : (r < 0.75 ? 5 : (r < 0.9 ? 12 : 7));     // 一軒家
    if (cls == 2) return r < 0.6 ? 14 : (r < 0.8 ? 5 : (r < 0.92 ? 13 : 12));      // アパート寄り
    if (cls == 3) {                                                                // マンション寄り
      if (h >= 45.0 || scaleTier >= 3) return r < 0.5 ? 3 : (r < 0.78 ? 7 : 11);
      return r < 0.55 ? 3 : (r < 0.78 ? 7 : (r < 0.92 ? 11 : 12));
    }
    if (u == 1) return r < 0.5 ? 13 : (r < 0.68 ? 5 : (r < 0.86 ? 12 : 7));        // 住宅（分類不明）
    if (u == 2) return r < 0.55 ? 3 : (r < 0.75 ? 7 : (r < 0.9 ? 11 : 12));        // 共同住宅（分類不明）
    if (u == 3) return r < 0.6 ? 4 : (r < 0.8 ? 9 : 7);                            // 店舗
    if (u == 4) {                                                                   // 業務
      if (h >= 40.0) return r < 0.4 ? 2 : (r < 0.62 ? 10 : (r < 0.85 ? 0 : 8));
      return r < 0.42 ? 0 : (r < 0.62 ? 1 : (r < 0.78 ? 8 : (r < 0.9 ? 9 : 7)));
    }
    if (u == 5) return r < 0.45 ? 1 : (r < 0.68 ? 0 : (r < 0.86 ? 8 : 7));         // 宿泊
    if (u == 7) return r < 0.38 ? 17 : (r < 0.74 ? 18 : 19);                       // 教育→校舎
    if (u == 8) return 24;                                                          // 官公庁→庁舎
    if (u == 6) return 26;                                                          // 文化厚生→汎用公共
    if (u == 9 || u == 10) return r < 0.68 ? 6 : 9;                                 // 運輸倉庫・工場
    if (h >= 60.0) return r < 0.38 ? 2 : (r < 0.58 ? 10 : (r < 0.84 ? 0 : 1));
    if (h >= 20.0) return r < 0.24 ? 0 : (r < 0.4 ? 1 : (r < 0.5 ? 2 : (r < 0.66 ? 3 : (r < 0.8 ? 7 : (r < 0.9 ? 8 : 9)))));
    if (h >= 9.0) return r < 0.3 ? 3 : (r < 0.55 ? 4 : (r < 0.68 ? 5 : (r < 0.8 ? 7 : (r < 0.9 ? 12 : 11))));
    return r < 0.34 ? 5 : (r < 0.6 ? 4 : (r < 0.72 ? 3 : (r < 0.84 ? 12 : (r < 0.93 ? 7 : 11))));
  }

  #ifndef LITE
  // 外壁の凹凸の高さ場（m 単位の相対値。目地・継ぎ目は窪み、リブ・面取りは出っ張り）。
  // 有限差分で勾配を取り、疑似法線を作るために使う。uv は壁面の m 座標。
  float reliefHeight(vec2 uv, int style, float floorH, float bayW, float sd) {
    if (style == 5 || style == 7 || style == 4) {
      // 小口タイルの目地
      return -0.6 * gridLine(uv / vec2(0.3, 0.15), 0.045);
    }
    if (style == 8) {
      // 石張り: 目地の窪み＋石の面の傾き（上端が光り下端が沈む面取り）
      float row = floor(uv.y / 0.78);
      vec2 bp = vec2(uv.x / 1.56 + mod(row, 2.0) * 0.5, uv.y / 0.78);
      return fract(bp.y) * 0.35 - 0.8 * gridLine(bp, 0.016);
    }
    if (style == 9 || style == 6) {
      // 金属リブ（縦の波）＋パネルの継ぎ目
      float ribW = style == 9 ? 0.45 : 0.34;
      float rib = fract(uv.x / ribW);
      float wave = 1.0 - abs(rib - 0.5) * 2.0;
      return wave * 0.9 - 0.7 * gridLine(vec2(uv.x / 3.6, uv.y / 1.35), 0.008);
    }
    if (style == 11) {
      // 打ちっぱなし: 型枠の目地と Pコン跡
      vec2 pc = fract(uv / 0.9) - 0.5;
      float tie = 1.0 - smoothstep(0.028, 0.05, length(pc) * 0.9);
      return -0.7 * gridLine(uv / vec2(1.8, 0.9), 0.006) - 0.6 * tie;
    }
    if (style == 13 || style == 14) {
      // 横張りサイディングの段差（横の影線）と縦の継ぎ目
      float course = fract(uv.y / 0.18);
      return (1.0 - course) * 0.35 - 0.6 * gridLine(vec2(uv.x / 3.0, uv.y / 0.18), 0.02);
    }
    if (style == 12) {
      // レンガの目地
      float row = floor(uv.y / 0.15);
      vec2 bp = vec2(uv.x / 0.45 + mod(row, 2.0) * 0.5, uv.y / 0.15);
      return -0.7 * gridLine(bp, 0.05);
    }
    if (style == 2 || style == 10) {
      // ガラス張りの方立（窓の格子の桟）
      return -0.8 * gridLine(vec2(uv.x / bayW, uv.y / floorH), 0.03);
    }
    if (style == 16) {
      // 大型施設のパネル目地
      return -0.7 * gridLine(vec2(uv.x / 6.0, uv.y / 2.6), 0.008);
    }
    if (style == 15) {
      // 立体駐車場のスラブ縁
      return -0.8 * gridLine(vec2(uv.x / 7.5, uv.y / floorH), 0.02);
    }
    if (style >= 17) {
      // 公共施設: 吹付/タイルの細かい目地＋階ごとの梁・柱の凹凸
      float joint = style == 19 || style == 25
        ? gridLine(vec2(uv.x / 1.8, uv.y / 0.9), 0.008)
        : gridLine(uv / vec2(0.3, 0.15), 0.04);
      float frame = gridLine(vec2(uv.x / bayW, uv.y / floorH), 0.02);
      return -0.45 * joint - 0.7 * frame;
    }
    // その他（オフィス・連続窓・マンション・雑居ビル）: 階ごとのスラブと縦の目地
    return -0.8 * gridLine(vec2(uv.x / 3.6, uv.y / floorH), 0.012);
  }
  #endif

  #ifndef LITE
  // 色相を少しだけ回す（建物ごとの壁色の色味のばらつき用）
  vec3 hueShift(vec3 c, float a) {
    float ca = cos(a), sa = sin(a);
    mat3 m = mat3(
      0.299 + 0.701 * ca + 0.168 * sa, 0.587 - 0.587 * ca + 0.330 * sa, 0.114 - 0.114 * ca - 0.5 * sa,
      0.299 - 0.299 * ca - 0.328 * sa, 0.587 + 0.413 * ca + 0.035 * sa, 0.114 - 0.114 * ca + 0.292 * sa,
      0.299 - 0.3 * ca + 1.25 * sa, 0.587 - 0.588 * ca - 1.05 * sa, 0.114 + 0.886 * ca - 0.203 * sa);
    return c * m;
  }
  #endif

  void main() {
    vec3 n = normalize(vNormal);
    // LOD2 は面の表裏がそろっていないことがあるので、カメラ側を向くようにそろえる
    if (dot(n, cameraPosition - vWorld) < 0.0) n = -n;
    // 補間でわずかにずれた値が乱数（hash）で大きく増幅されて、窓がザラつくのを防ぐため丸める
    float bh = floor(vHeight + 0.5);                 // 建物の高さ（m）
    float sd = floor(vSeed * 4096.0 + 0.5) / 4096.0; // 建物ごとの乱数（4bit。パターン選択用）
    // seed2（16bit）から建物ごとに独立した乱数を4つ作る（B4。低画質では使わない）
    float sd2 = floor(vSeed2 + 0.5);
    // seed2 上位3bit=建物分類、次の2bit=規模、次の5bit=公共施設詳細分類、残り6bit=乱数
    int bcls = int(floor(sd2 / 8192.0) + 0.5);
    int bscale = int(floor(mod(sd2, 8192.0) / 2048.0) + 0.5);
    int pubKind = int(floor(mod(sd2, 2048.0) / 64.0) + 0.5);
    float sd2r = mod(sd2, 64.0);
    // 詳細分類が無い経路（ランドマーク等）でも用途6/7/8は汎用公共施設にする
    if (pubKind == 0) {
      int u0 = int(vUsage + 0.5);
      pubKind = u0 == 7 ? 23 : (u0 == 8 ? 13 : (u0 == 6 ? 22 : 0));
    }
    #ifndef LITE
    float rA = hash(vec3(sd2r * 0.25, 11.0, 3.0));
    float rB = hash(vec3(sd2r * 0.25, 23.0, 7.0));
    float rC = hash(vec3(sd2r * 0.25, 37.0, 13.0));
    float rD = hash(vec3(sd2r * 0.25, 53.0, 19.0));
    #endif
    float phaseX = 0.0; // 窓格子・店舗区画の横位置オフセット（m）
    int usage = int(vUsage + 0.5);
  // 営業時間の活動度（開店30分前から点き始め、閉店後30分で消える）。
  // 用途ごとに時間帯を分ける（cityDistrict.nightActivity と対応）:
  // 住宅8-23時 / オフィス8-22時＋残業の尾 / 店舗・官公庁10-20時 /
  // 教育・文化厚生8-18時 / 倉庫・工場は夜勤で薄く点き続ける / 宿泊24時間。
  // 深夜（23時〜5時）に向けて住宅・オフィスの残り明かりも段階的に消える。
  // 0時跨ぎで跳ばないよう12時起点の24〜36時へ写す（nightEmission.ts と同じ式。
  // 従来は23:59→0:00で約0.74→1.0へ跳び、残り明かりが一段落ちていた）
  float hourT = hour < 12.0 ? hour + 24.0 : hour;
  float deepNight = smoothstep(23.0, 24.5, hourT) * (1.0 - smoothstep(26.0, 29.0, hourT));
  float actHome = smoothstep(7.5, 8.0, hour) * (1.0 - smoothstep(23.0, 23.5, hour));
  float actWork = smoothstep(9.5, 10.0, hour) * (1.0 - smoothstep(20.0, 20.5, hour));
  float actOffice = smoothstep(7.5, 8.0, hour) * (1.0 - smoothstep(22.0, 22.5, hour));
  float actSchool = smoothstep(7.5, 8.0, hour) * (1.0 - smoothstep(18.0, 18.5, hour));
  float actShift = max(smoothstep(5.5, 6.0, hour) * (1.0 - smoothstep(22.0, 22.5, hour)), 0.35);
  bool homeUse = usage == 1 || usage == 2 || (bcls >= 1 && bcls <= 3);
  bool factoryUse = usage == 9 || usage == 10;
  float act = usage == 5 ? 1.0
    : homeUse ? actHome
    : usage == 4 ? actOffice
    : factoryUse ? actShift
    : (usage == 6 || usage == 7) ? actSchool
    : actWork;
  float residual = usage == 5 ? 0.85
    : homeUse ? 0.18 * (1.0 - deepNight * 0.65)
    : usage == 4 ? 0.12 * (1.0 - deepNight * 0.55)
    : (usage == 9 || usage == 10) ? 0.30
    : (usage == 6 || usage == 7) ? 0.05
    : 0.10 * (1.0 - deepNight * 0.5);
  float litScale = mix(residual, 1.0, act);
  // 1階店舗の発光（看板帯・袖看板・入口）は住宅以外の既定10:00-20:00
  float shopLit = mix(0.04, 1.0, actWork);
  // 公共施設の夜間（R4 Muse52）: 学校・庁舎は大半消灯＋職員室の偏り、
  // 消防・警察・病院は一部点灯、交番は室内灯。act は smoothstep で徐々に
  // 変わるため一斉点滅はしない。店舗発光は出さない。
  if (pubKind > 0) {
    float pubAct = (pubKind == 9 || pubKind == 10 || pubKind == 11 || pubKind == 12 ||
        pubKind == 16 || pubKind == 24)
      ? max(actWork, 0.55)
      : publicIsSchool(pubKind) ? actSchool
      : (pubKind == 13 || pubKind == 14 || pubKind == 15) ? actOffice
      : actWork;
    litScale = mix(publicNightResidual(pubKind), 1.0, pubAct);
    shopLit = 0.0;
  }
    int style = pickStyle(bh, hash(vec3(sd * 57.0, 2.0, 8.0)), hash(vec3(sd * 23.0, 6.0, 1.0)), vUsage, bcls, bscale);
    // ---- 街のにぎやかさ（秋葉原・新宿などの繁華街ほど 1）。住宅・倉庫・低い建物は控えめ ----
    float busy = texture2D(bustleMap, (vWorld.xz - bustleOrigin) / bustleSize).r;
    busy *= (homeUse || usage == 9 || usage == 10) ? 0.2 : 1.0;
    busy *= smoothstep(6.0, 9.0, bh) * (1.0 - smoothstep(80.0, 120.0, bh));
    // ---- 地域差（cityDistrict.ts。実在の地区中心からの距離で決定的に決まる） ----
    // 低画質（LITE）では地区判定の計算自体を外し、用途・高さだけの従来分布にする
    #ifdef LITE
    vec4 district = vec4(0.0);
    float ginzaW = 0.0;
    float suburbanW = 0.0;
    #else
    vec4 district = cityDistrict(vWorld.xz); // x:オフィス街 y:商業 z:下町 w:湾岸
    float ginzaW = cityGinzaW(vWorld.xz);
    float suburbanW = citySuburbanW(vWorld.xz, district);
    #endif
    // 銀座は看板の派手さより外壁（石張り・ガラス）で見せる。湾岸は看板をほぼ出さない
    busy *= (1.0 - ginzaW * 0.55) * (1.0 - district.w * 0.8);
    float districtR = hash(vec3(sd * 131.0, 7.0, 3.0));
    float towerMansion = (bcls == 3 && bh >= 45.0) ? 1.0 : 0.0;
    // 丸の内・大手町・新宿副都心: 高層はガラスカーテンウォール/フィン/石張りへ寄せる
    if (district.x > 0.35 && !homeUse && bh >= 25.0 && districtR < district.x * 0.75) {
      style = districtR < district.x * 0.3 ? 2 : (districtR < district.x * 0.55 ? 10 : 8);
    }
    // 銀座: 商業ビルでも石張り・ガラス・金属パネルの上品な外装が多い
    if (ginzaW > 0.35 && !homeUse && bh >= 12.0 && districtR < ginzaW * 0.7) {
      style = districtR < ginzaW * 0.28 ? 8 : (districtR < ginzaW * 0.52 ? 2 : 9);
    }
    // 下町: 低層はタイル・レンガ・低層タイルの密集した街並みへ寄せる
    if (district.z > 0.35 && bh < 16.0 && bcls != 3 && districtR < district.z * 0.55) {
      style = districtR < district.z * 0.22 ? 7 : (districtR < district.z * 0.4 ? 12 : 5);
    }
    // 湾岸: 大きな足元の建物は物流倉庫・大型施設の外装へ寄せる
    if (district.w > 0.3 && bh < 40.0 && (usage == 9 || usage == 10 || bscale >= 2)
        && districtR < district.w * 0.85) {
      style = bscale >= 2 ? 16 : 6;
    }
    // 立体駐車場（用途「その他」で中層・大きな足元）と大型倉庫・商業施設
    if (usage == 11 && !homeUse && bh >= 8.0 && bh <= 36.0 && bscale >= 1) {
      style = 15;
    } else if (((usage == 9 || usage == 3) && bscale >= 3 && bh <= 28.0)
        || (usage == 3 && bscale >= 2 && bh <= 22.0 && districtR < 0.45)) {
      style = 16;
    }
    // 繁華街の中低層ビルは、雑居ビル・金属パネル（色付きの外装材）が多くなる
    float rBusy = hash(vec3(sd * 41.0, 4.0, 7.0));
    if (busy > 0.25 && rBusy < busy * 0.7 && !homeUse && bh < 70.0 && style != 15 && style != 16) {
      style = rBusy < busy * 0.4 ? 4 : 9;
    }
    // 地域性: 原点（東京駅付近）からの距離と湾岸方向（南東）で景観を分ける。
    // 湾岸寄りの低層・用途不明は工場・倉庫／金属パネルへ寄せ、都心はガラス寄り
    float distC = length(vWorld.xz);
    float baySide = smoothstep(2500.0, 9000.0, dot(normalize(vWorld.xz + vec2(1.0)), normalize(vec2(0.55, 0.84))))
      * smoothstep(3000.0, 8000.0, distC);
    if (baySide > 0.35 && usage == 0 && bcls == 0 && bh < 22.0
        && hash(vec3(sd * 97.0, 8.0, 4.0)) < baySide * 0.55) {
      style = hash(vec3(sd * 101.0, 3.0, 6.0)) < 0.6 ? 6 : 9;
    }
    // 公共施設は地区・繁華街の上書きより優先する（R4 Muse52）。
    // 商業広告・店舗・バルコニーは出さない（busy=0 で看板系統も止まる）。
    if (pubKind > 0) {
      int pubStyle = publicStyleForKind(pubKind, hash(vec3(sd * 16.0, 1.0, 4.0)));
      if (pubStyle >= 17) style = pubStyle;
      busy = 0.0;
    }
    float v1 = hash(vec3(sd * 91.0, 1.0, 2.0));
    float v2 = hash(vec3(sd * 17.0, 3.0, 1.0));
    #ifndef LITE
    // 壁色などのばらつきは seed2 由来にして、16通りの繰り返しを消す
    v1 = rA;
    v2 = rD;
    #endif
    vec3 viewDir = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
    // 1ピクセルが壁の何m分かを先に測る（遠くの細部は平均色に溶かし、計算も省く）
    vec2 fwUv = fwidth(vUv);
    float texFade = 1.0 - smoothstep(0.018, 0.085, max(fwUv.x, fwUv.y));

    // ---- パターンごとの寸法と色 ----
    float floorH = 3.6;           // 1フロアの高さ
    float bayW = 2.4;             // 窓の間隔
    vec4 win = vec4(0.16, 0.84, 0.24, 0.80);  // 窓の範囲（横の始まり・終わり、縦の始まり・終わり）
    vec3 wallCol = mix(vec3(0.3, 0.31, 0.34), vec3(0.42, 0.38, 0.32), v2) * (0.85 + 0.3 * v1);
    vec3 glassCol = vec3(0.015, 0.03, 0.055);
    float shops = 1.0;            // 1階を店舗にするか
    float balcony = 0.0;          // バルコニーを描くか
    float metal = 0.0;            // 金属の映り込みの強さ
    float homeLike = 0.0;         // 住まいらしい窓（カーテン・洗濯物・開いた窓が多い）
    if (style == 1) {
      floorH = 3.8; bayW = 1.6; win = vec4(0.03, 0.97, 0.30, 0.78);
      wallCol = mix(vec3(0.48, 0.48, 0.47), vec3(0.5, 0.45, 0.38), v2);
    } else if (style == 2) {
      floorH = 4.0; bayW = 1.5; win = vec4(0.05, 0.95, 0.10, 0.97);
      wallCol = vec3(0.12, 0.13, 0.15);
      glassCol = mix(vec3(0.02, 0.045, 0.085), vec3(0.025, 0.06, 0.07), v2);
      metal = 0.5;
    } else if (style == 3) {
      floorH = 2.9; bayW = 3.4; win = vec4(0.12, 0.58, 0.38, 0.9);
      wallCol = mix(vec3(0.46, 0.39, 0.31), vec3(0.5, 0.47, 0.42), v2) * (0.85 + 0.2 * v1);
      shops = 0.0; balcony = 1.0; homeLike = 1.0;
    } else if (style == 4) {
      floorH = 3.2; bayW = 3.0; win = vec4(0.18, 0.82, 0.30, 0.78);
      vec3 a = vec3(0.5, 0.34, 0.36), b = vec3(0.34, 0.46, 0.4), c = vec3(0.5, 0.45, 0.33), d = vec3(0.35, 0.38, 0.44);
      wallCol = v2 < 0.25 ? a : (v2 < 0.5 ? b : (v2 < 0.75 ? c : d));
    } else if (style == 5) {
      floorH = 3.0; bayW = 2.2; win = vec4(0.28, 0.72, 0.32, 0.74);
      wallCol = mix(vec3(0.4, 0.25, 0.17), vec3(0.5, 0.38, 0.28), v2);
      shops = 0.0; homeLike = 1.0;
    } else if (style == 6) {
      // 工場・倉庫: 大きな壁に小さな窓がまばらに付く
      floorH = 4.6; bayW = 4.2; win = vec4(0.3, 0.7, 0.55, 0.85);
      wallCol = mix(vec3(0.42, 0.4, 0.36), vec3(0.36, 0.38, 0.4), v2);
      shops = 0.0; metal = 0.35;
    } else if (style == 7) {
      // タイル張り（マンション・中層ビルに多い小口タイル）
      floorH = 2.95; bayW = 3.1; win = vec4(0.16, 0.66, 0.36, 0.9);
      wallCol = v2 < 0.4 ? mix(vec3(0.52, 0.44, 0.34), vec3(0.46, 0.36, 0.27), v1)
        : (v2 < 0.75 ? mix(vec3(0.5, 0.48, 0.45), vec3(0.42, 0.42, 0.44), v1)
                     : mix(vec3(0.44, 0.34, 0.3), vec3(0.36, 0.3, 0.28), v1));
      balcony = usage == 2 ? 1.0 : 0.0;
      homeLike = usage == 1 || usage == 2 ? 1.0 : 0.35;
      shops = usage == 1 || usage == 2 ? 0.0 : 1.0;
    } else if (style == 8) {
      // 石張り（銀行・ホテル・官公庁の重厚な外壁）
      floorH = 3.9; bayW = 2.7; win = vec4(0.25, 0.75, 0.27, 0.79);
      wallCol = mix(vec3(0.5, 0.46, 0.4), vec3(0.44, 0.42, 0.4), v2) * (0.9 + 0.18 * v1);
    } else if (style == 9) {
      // 金属パネル（縦リブのサイディング。店舗・倉庫・中層オフィス）
      floorH = 3.4; bayW = 3.2; win = vec4(0.16, 0.84, 0.33, 0.8);
      wallCol = v2 < 0.4 ? vec3(0.46, 0.48, 0.5) : (v2 < 0.72 ? vec3(0.38, 0.44, 0.5) : vec3(0.5, 0.46, 0.4));
      wallCol *= 0.88 + 0.22 * v1;
      metal = 1.0;
      shops = usage == 9 || usage == 10 ? 0.0 : 1.0;
    } else if (style == 10) {
      // フィン付きガラスカーテンウォール（縦フィンと濃いスパンドレル）
      floorH = 4.0; bayW = 1.8; win = vec4(0.07, 0.93, 0.14, 0.96);
      wallCol = mix(vec3(0.16, 0.15, 0.14), vec3(0.2, 0.19, 0.18), v2);
      glassCol = mix(vec3(0.015, 0.05, 0.07), vec3(0.03, 0.055, 0.045), v2);
      metal = 0.8;
    } else if (style == 11) {
      // 打ちっぱなしコンクリート（型枠の目地とPコン跡）
      floorH = 3.0; bayW = 3.2; win = vec4(0.15, 0.65, 0.35, 0.89);
      wallCol = mix(vec3(0.44, 0.44, 0.43), vec3(0.5, 0.49, 0.46), v2) * (0.88 + 0.2 * v1);
      balcony = usage == 2 ? 1.0 : 0.0;
      homeLike = usage == 1 || usage == 2 ? 1.0 : 0.3;
      shops = usage == 1 || usage == 2 ? 0.0 : 1.0;
    } else if (style == 12) {
      // レンガ（低層の住宅・店舗ビル）
      floorH = 3.1; bayW = 2.6; win = vec4(0.27, 0.73, 0.3, 0.81);
      wallCol = mix(vec3(0.46, 0.24, 0.16), vec3(0.5, 0.32, 0.2), v2);
      homeLike = usage == 3 ? 0.25 : 1.0;
      shops = usage == 3 ? 1.0 : 0.0;
    } else if (style == 13) {
      // 一軒家（横張りサイディング。窓は小さめ・まばら、1階店舗なし）
      floorH = 2.9; bayW = 2.9; win = vec4(0.3, 0.7, 0.34, 0.78);
      wallCol = v2 < 0.35 ? mix(vec3(0.52, 0.5, 0.46), vec3(0.48, 0.44, 0.38), v1)
        : (v2 < 0.6 ? mix(vec3(0.44, 0.4, 0.36), vec3(0.38, 0.34, 0.3), v1)
        : (v2 < 0.82 ? mix(vec3(0.42, 0.46, 0.5), vec3(0.36, 0.4, 0.44), v1)
                     : mix(vec3(0.5, 0.42, 0.34), vec3(0.44, 0.36, 0.28), v1)));
      shops = 0.0; balcony = 0.0; homeLike = 1.0;
    } else if (style == 14) {
      // アパート（薄いサイディング／ALC。ベランダと住戸ごとの窓の繰り返し）
      floorH = 2.85; bayW = 3.1; win = vec4(0.18, 0.62, 0.36, 0.88);
      wallCol = v2 < 0.4 ? mix(vec3(0.5, 0.48, 0.44), vec3(0.46, 0.44, 0.4), v1)
        : (v2 < 0.7 ? mix(vec3(0.46, 0.48, 0.5), vec3(0.42, 0.44, 0.46), v1)
                    : mix(vec3(0.5, 0.44, 0.36), vec3(0.46, 0.4, 0.32), v1));
      shops = 0.0; balcony = 1.0; homeLike = 1.0;
    } else if (style == 15) {
      // 立体駐車場（開放デッキ・スラブ・柱・ガードレールは後段で描く）
      floorH = 3.1; bayW = 7.5; win = vec4(0.0, 1.0, 0.22, 0.92);
      wallCol = mix(vec3(0.46, 0.46, 0.45), vec3(0.4, 0.41, 0.42), v2);
      shops = 0.0; balcony = 0.0; homeLike = 0.0; metal = 0.25;
    } else if (style == 16) {
      // 大型倉庫・商業施設（大きな壁面・高窓・搬入口シャッターは後段で描く）
      floorH = 5.2; bayW = 6.0; win = vec4(0.08, 0.92, 0.62, 0.88);
      wallCol = v2 < 0.5 ? mix(vec3(0.52, 0.52, 0.5), vec3(0.46, 0.48, 0.5), v1)
                         : mix(vec3(0.5, 0.47, 0.42), vec3(0.44, 0.45, 0.47), v1);
      shops = 0.0; balcony = 0.0; homeLike = 0.0; metal = 0.55;
    } else if (style >= 17) {
      // 公共施設専用（R4 Muse52。寸法・素材は publicFacilities/materials.ts と対応）
      shops = 0.0; balcony = 0.0; homeLike = 0.0;
      if (style == 17) {        // 校舎A: 吹付タイル・黄ばみ
        floorH = 3.6; bayW = 3.6; win = vec4(0.06, 0.94, 0.34, 0.86);
        wallCol = mix(vec3(0.56, 0.52, 0.44), vec3(0.52, 0.5, 0.43), v2);
      } else if (style == 18) { // 校舎B: 改修済み淡ベージュ
        floorH = 3.6; bayW = 3.6; win = vec4(0.06, 0.94, 0.34, 0.86);
        wallCol = mix(vec3(0.61, 0.58, 0.51), vec3(0.58, 0.56, 0.5), v2);
      } else if (style == 19) { // 校舎C: 新RC灰白パネル
        floorH = 3.7; bayW = 3.6; win = vec4(0.07, 0.93, 0.32, 0.87);
        wallCol = mix(vec3(0.59, 0.6, 0.59), vec3(0.55, 0.57, 0.57), v2);
      } else if (style == 20) { // 体育館: 無窓壁＋上部採光窓（1層として扱う）
        floorH = max(bh, 6.0); bayW = 3.6; win = vec4(0.08, 0.92, 0.64, 0.88);
        wallCol = mix(vec3(0.59, 0.56, 0.48), vec3(0.55, 0.53, 0.47), v2);
        metal = 0.25;
      } else if (style == 21) { // 消防署: 白灰
        floorH = 3.8; bayW = 3.7; win = vec4(0.18, 0.82, 0.32, 0.82);
        wallCol = mix(vec3(0.6, 0.61, 0.61), vec3(0.56, 0.58, 0.59), v2);
      } else if (style == 22) { // 警察署: ベージュ/茶タイル
        floorH = 3.8; bayW = 3.0; win = vec4(0.2, 0.8, 0.3, 0.8);
        wallCol = v2 < 0.55 ? mix(vec3(0.55, 0.5, 0.43), vec3(0.51, 0.46, 0.4), v1)
                             : mix(vec3(0.5, 0.44, 0.38), vec3(0.46, 0.41, 0.36), v1);
      } else if (style == 23) { // 交番: 白/グレー・正面ガラス寄り
        floorH = 3.1; bayW = 2.6; win = vec4(0.12, 0.88, 0.3, 0.84);
        wallCol = mix(vec3(0.61, 0.62, 0.61), vec3(0.57, 0.59, 0.59), v2);
      } else if (style == 24) { // 庁舎: 水平連続窓
        floorH = 3.9; bayW = 3.2; win = vec4(0.08, 0.92, 0.3, 0.82);
        wallCol = v2 < 0.5 ? mix(vec3(0.57, 0.54, 0.48), vec3(0.53, 0.51, 0.46), v1)
                           : mix(vec3(0.55, 0.55, 0.53), vec3(0.51, 0.52, 0.51), v1);
      } else if (style == 25) { // 病院: 白/クリーム
        floorH = 3.7; bayW = 3.0; win = vec4(0.16, 0.84, 0.32, 0.84);
        wallCol = mix(vec3(0.63, 0.62, 0.58), vec3(0.6, 0.6, 0.56), v2);
      } else if (style == 26) { // 図書館・公民館
        floorH = 3.8; bayW = 3.4; win = vec4(0.1, 0.9, 0.28, 0.84);
        wallCol = mix(vec3(0.56, 0.52, 0.46), vec3(0.52, 0.5, 0.45), v2);
      } else if (style == 27) { // 公営住宅
        floorH = 2.9; bayW = 3.4; win = vec4(0.14, 0.66, 0.34, 0.88);
        wallCol = mix(vec3(0.57, 0.55, 0.5), vec3(0.53, 0.52, 0.48), v2);
        homeLike = 0.55;
      } else {                  // 28 学校付属棟
        floorH = 3.2; bayW = 3.0; win = vec4(0.24, 0.76, 0.48, 0.86);
        wallCol = mix(vec3(0.53, 0.51, 0.46), vec3(0.49, 0.48, 0.44), v2);
        metal = 0.3;
      }
      // 幼稚園・保育園は低層で窓を低く大きく、大学は階高を少し高く
      if (pubKind == 5 || pubKind == 6) { floorH = 3.2; win = vec4(0.08, 0.92, 0.26, 0.84); }
      if (pubKind == 4) { floorH = 4.0; }
      if (pubKind == 17) { floorH = 3.4; bayW = 3.2; }
    }

    // 分類による上書き（パターンが他用途寄りでも住まいらしく寄せる）
    if (pubKind == 0) {
      if (bcls == 1) { shops = 0.0; balcony = 0.0; homeLike = 1.0; }
      if (bcls == 2) { shops = 0.0; balcony = 1.0; homeLike = 1.0; }
      if (bcls == 3 && style != 15 && style != 16) { balcony = 1.0; homeLike = 1.0; if (usage != 3) shops = 0.0; }
    } else {
      // 公共施設: 店舗・バルコニーを戻さない（公営住宅の homeLike だけ残す）
      shops = 0.0; balcony = 0.0;
      if (style != 27) homeLike = 0.0;
    }
    // 規模: 大きい建物は窓間隔を少し広げて住戸・区画の単位を大きく見せ、
    // 小さい建物は窓をまばらにして一軒家らしくする
    if (bscale >= 2) bayW *= 1.12;
    if (bscale == 0 && (bcls == 1 || bcls == 2)) bayW *= 1.08;

    // 地域ティント（控えめ。都心は冷たく明るく、湾岸・工業は青灰に沈め、
    // 住宅は僅かに暖色へ。実データの用途を上書きしない範囲）
    float core = 1.0 - smoothstep(1500.0, 6500.0, distC);
    wallCol *= mix(vec3(1.0), vec3(0.96, 1.0, 1.07), core * 0.55);
    wallCol = mix(wallCol, wallCol * vec3(0.9, 0.96, 1.05), baySide * 0.5);
    if (homeLike > 0.5) wallCol *= vec3(1.03, 1.0, 0.96);

    // 繁華街の外装: 青・白・赤・黒などはっきりした色の外装材（実写の秋葉原の青いビルなど）
    if (busy > 0.25 && (style == 4 || style == 9) && hash(vec3(sd * 53.0, 1.0, 1.0)) < busy * 0.8) {
      float hc = hash(vec3(sd * 71.0, 2.0, 5.0));
      wallCol = hc < 0.3 ? vec3(0.1, 0.22, 0.55)
        : (hc < 0.52 ? vec3(0.6, 0.61, 0.6)
        : (hc < 0.64 ? vec3(0.48, 0.1, 0.1)
        : (hc < 0.78 ? vec3(0.09, 0.09, 0.1)
        : (hc < 0.9 ? vec3(0.62, 0.54, 0.38) : vec3(0.2, 0.45, 0.42)))));
    }

    #ifndef LITE
    // B4: 階高・窓間隔を建物ごとに±8%ずらし、格子の横位置もずらして
    // 隣同士で階のラインや窓の位相がそろわないようにする
    floorH *= 0.92 + 0.16 * rC;
    bayW *= 0.92 + 0.16 * rB;
    phaseX = rB * 6.0;
    // 壁色の色相を建物ごとに少しだけ回す（±約6度）
    wallCol = hueShift(wallCol, (rA - 0.5) * 0.22);
    // B7: 彩度と明暗差を上げて、淡いパステル調を締める
    float lumW = dot(wallCol, vec3(0.35, 0.5, 0.15));
    wallCol = clamp(mix(vec3(lumW), wallCol, 1.2), 0.0, 0.9);
    wallCol = clamp((wallCol - 0.3) * 1.16 + 0.3, 0.015, 0.9);
    #endif

    // 地域の色味: 下町・郊外は暖かく、オフィス街・湾岸は少し冷たい色へ
    wallCol = mix(wallCol, wallCol * vec3(1.06, 1.0, 0.9), district.z * 0.45 + suburbanW * 0.35);
    wallCol = mix(wallCol, wallCol * vec3(0.94, 0.99, 1.07), district.x * 0.4 + district.w * 0.3);
    wallCol *= tint;

    // 航空写真の平均色（P5）。壁は手続き色の明暗の関係を残したまま色相を
    // 寄せ、屋根は写真で見えている色へ強く寄せる。窓・看板・明かりは
    // この後の手続き生成のままなので、分類と夜景は壊れない
    if (vAerial.x > 0.5) {
      vec3 aerialWall = aerialRgb(vAerial.x);
      float aerialLum = max(dot(aerialWall, vec3(0.2126, 0.7152, 0.0722)), 0.05);
      float wallLum = dot(wallCol, vec3(0.2126, 0.7152, 0.0722));
      aerialWall *= clamp(pow(wallLum / aerialLum, 0.35), 0.8, 1.2);
      float aerialAmt = (style == 2 || style == 10) ? 0.25
        : style == 15 ? 0.3
        : style >= 17 ? 0.45
        : 0.65;
      wallCol = mix(wallCol, aerialWall, aerialAmt);
    }
    vec3 roofCol = wallCol * (style == 2 || style == 10 ? 0.6 : 0.75);
    if (vAerial.y > 0.5) {
      roofCol = mix(roofCol, aerialRgb(vAerial.y), 0.8);
    }

    // 太陽（月）の光＋空からの光。B1: 影マップで直接光だけを弱める
    // （影が無効な画質では getShadowMask() が常に 1 を返す）
    vec3 ambient = mix(hemiGround, hemiSky, 0.5 + 0.5 * n.y);
    #ifndef LITE
    // B7: 空の色が壁に乗るよう、環境光へ空色の色味を少し混ぜる（夕景・夜景で効く）
    float skyLum = max(dot(skyColor, vec3(0.35, 0.5, 0.15)), 0.05);
    ambient = mix(ambient, ambient * (0.72 + 0.55 * skyColor / skyLum), 0.1 + 0.14 * day);
    #endif
    float shadowMask = getShadowMask();
    #ifndef LITE
    // 影カメラの範囲（shadowRadiusM）の縁で影が急に切れないよう、遠くでは薄める
    float camDist = length(cameraPosition - vWorld);
    shadowMask = mix(1.0, shadowMask, 1.0 - smoothstep(shadowRadiusM * 0.8, shadowRadiusM * 0.98, camDist));
    #endif
    vec3 light = (lightColor * max(dot(n, lightDir), 0.0) * shadowMask + ambient) * 0.34;
    vec3 wall = wallCol * light;
    vec3 col = wall;

    if (n.y < 0.55) {
      #ifndef LITE
      // ---- B3: 素材の疑似法線と粗さ（目地・リブ・面取りが斜光で陰影を持つ） ----
      if (texFade > 0.01) {
        vec3 tanB = normalize(vTangent - n * dot(vTangent, n) + vec3(1e-4, 0.0, 0.0));
        vec3 upB = normalize(cross(tanB, n));
        float e = 0.035;
        float h0 = reliefHeight(vUv, style, floorH, bayW, sd);
        vec2 grad = vec2(
          reliefHeight(vUv + vec2(e, 0.0), style, floorH, bayW, sd) - h0,
          reliefHeight(vUv + vec2(0.0, e), style, floorH, bayW, sd) - h0) / e;
        float bumpAmt = style == 9 || style == 6 ? 0.5
          : (style == 8 ? 0.42 : (style == 2 || style == 10 ? 0.3 : 0.36));
        vec3 nB = normalize(n - (tanB * grad.x + upB * grad.y) * bumpAmt * 0.12 * texFade);
        // 凹凸で傾けた法線で壁の光を計算し直す（影も同じく受ける）
        wall = wallCol * ((lightColor * max(dot(nB, lightDir), 0.0) * shadowMask + ambient) * 0.34);
        // 粗さ: 金属は鋭く、石・タイルは鈍く、コンクリートはほぼ無し
        float rough = style == 9 ? 0.32
          : (style == 6 ? 0.45 : (style == 8 ? 0.55 : (style == 7 || style == 5 ? 0.7
          : (style == 17 ? 0.92 : (style == 19 || style == 25 ? 0.68
          : (style >= 21 ? 0.78 : 0.85))))));
        float shin = mix(90.0, 8.0, rough);
        float specAmt = mix(0.5, 0.06, rough) * (0.35 + 0.65 * metal + (style == 8 ? 0.3 : 0.0));
        vec3 hv = normalize(lightDir + viewDir);
        wall += lightColor * pow(max(dot(nB, hv), 0.0), shin) * specAmt * shadowMask * 0.34;
      }
      // B1: 足元の接地暗部（壁際のコンタクトシャドウ）
      wall *= 0.8 + 0.2 * smoothstep(0.0, 2.4, vUv.y);
      // B7: 近距離だけ cm 単位の粒状感（ざらつき）を足す
      float grainFade = 1.0 - smoothstep(0.0025, 0.014, max(fwUv.x, fwUv.y));
      if (grainFade > 0.01) {
        wall *= 1.0 + (hash21(floor(vUv * 110.0) + sd2 * 0.01) - 0.5) * 0.09 * grainFade;
      }
      // ---- 外壁の素材感（タイル・石・金属・コンクリート・レンガ・波板） ----
      if (texFade > 0.01) {
        if (style == 5 || style == 7) {
          vec2 tp = vUv / vec2(0.3, 0.15);
          float tileVar = 0.9 + 0.2 * hash(vec3(floor(tp), sd * 3.0));
          wall *= mix(1.0, tileVar * (1.0 - 0.3 * gridLine(tp, 0.045)), texFade);
        } else if (style == 8) {
          float row = floor(vUv.y / 0.78);
          vec2 bp = vec2(vUv.x / 1.56 + mod(row, 2.0) * 0.5, vUv.y / 0.78);
          float blockVar = 0.92 + 0.16 * hash(vec3(floor(bp), sd * 5.0));
          // 石の面の上端が光り、下端に影が落ちる面取りっぽさ
          float bevel = 0.94 + 0.1 * smoothstep(0.82, 1.0, fract(bp.y)) - 0.08 * (1.0 - smoothstep(0.0, 0.14, fract(bp.y)));
          wall *= mix(1.0, blockVar * bevel * (1.0 - 0.34 * gridLine(bp, 0.016)), texFade);
        } else if (style == 9 || style == 6) {
          float ribW = style == 9 ? 0.45 : 0.34;
          float rib = fract(vUv.x / ribW);
          float ribShade = 0.8 + 0.38 * smoothstep(0.0, 0.5, rib) * (1.0 - smoothstep(0.5, 1.0, rib));
          float panel = gridLine(vec2(vUv.x / 3.6, vUv.y / 1.35), 0.008);
          float brush = 0.97 + 0.06 * hash(vec3(floor(vUv.x * 36.0), sd * 7.0, 2.0));
          wall *= mix(1.0, ribShade * brush * (1.0 - 0.3 * panel), texFade);
        } else if (style == 11) {
          vec2 fp = vUv / vec2(1.8, 0.9);
          float form = gridLine(fp, 0.006);
          // Pコン（型枠の丸い跡）を 0.9m 格子に打つ
          vec2 pc = fract(vUv / 0.9) - 0.5;
          float tie = 1.0 - smoothstep(0.028, 0.05, length(pc) * 0.9);
          float pore = 0.96 + 0.08 * vnoise(vUv * 6.0, sd * 11.0);
          wall *= mix(1.0, pore * (1.0 - 0.26 * form) * (1.0 - 0.3 * tie), texFade);
        } else if (style == 12) {
          float row = floor(vUv.y / 0.15);
          vec2 bp = vec2(vUv.x / 0.45 + mod(row, 2.0) * 0.5, vUv.y / 0.15);
          float bh2 = hash(vec3(floor(bp), sd * 9.0));
          vec3 brick = mix(vec3(0.42, 0.2, 0.13), vec3(0.56, 0.34, 0.2), bh2);
          brick = mix(brick, vec3(0.36, 0.2, 0.18), step(0.86, bh2));
          float mortar = gridLine(bp, 0.05);
          // 凹凸・影込みの壁の光（wall / wallCol）をレンガ色にも掛ける
          vec3 brickWall = mix(brick, vec3(0.55, 0.52, 0.47), mortar * 0.85)
            * (wall / max(wallCol, vec3(0.04)));
          wall = mix(wall, brickWall, texFade * 0.92);
        } else if (style == 13 || style == 14) {
          // 横張りサイディング: 段ごとの陰影と縦継ぎ目。アパートは階ごとの
          // 外廊下・ベランダ帯を思わせる横帯を少し強める
          float course = fract(vUv.y / 0.18);
          float siding = 0.9 + 0.14 * smoothstep(0.0, 0.25, course) - 0.1 * (1.0 - smoothstep(0.75, 1.0, course));
          float joint = gridLine(vec2(vUv.x / 3.0, vUv.y / 0.18), 0.02);
          float band = style == 14 ? 1.0 - 0.16 * (1.0 - smoothstep(0.0, 0.12, fract(vUv.y / floorH))) : 1.0;
          wall *= mix(1.0, siding * band * (1.0 - 0.22 * joint), texFade);
        } else if (style >= 17) {
          // 公共施設の素材感: 吹付/リシンの粒状、タイル・パネル目地、波板
          float speckle = 0.94 + 0.12 * hash21(floor(vUv * 90.0) + sd * 13.0);
          float joint = style == 19 || style == 25 || style == 24
            ? gridLine(vec2(vUv.x / 1.8, vUv.y / 0.9), 0.008)
            : gridLine(vUv / vec2(0.3, 0.15), 0.04);
          float tileVar = 0.95 + 0.1 * hash(vec3(floor(vUv / vec2(0.3, 0.15)), sd * 3.0));
          float ribShade = (style == 20 || style == 28)
            ? 0.88 + 0.2 * smoothstep(0.0, 0.5, fract(vUv.x / 0.34)) * (1.0 - smoothstep(0.5, 1.0, fract(vUv.x / 0.34)))
            : 1.0;
          wall *= mix(1.0, speckle * tileVar * ribShade * (1.0 - 0.24 * joint), texFade);
        } else if (style == 4 && v1 > 0.55) {
          vec2 tp = vUv / vec2(0.3, 0.15);
          wall *= mix(1.0, (0.92 + 0.16 * hash(vec3(floor(tp), sd * 3.0))) * (1.0 - 0.26 * gridLine(tp, 0.045)), texFade);
        }
      }
      // 金属・ガラス系は斜めから見ると空を映して光る
      wall += skyColor * fres * metal * (0.05 + 0.16 * day);

      // ---- 汚れ: 色むら、雨だれ、排気の黒ずみ、足元の跳ね返り ----
      float mottle = vnoise(vUv * vec2(0.07, 0.11), sd * 13.0);
      float mottle2 = vnoise(vUv * vec2(0.5, 0.35) + 7.0, sd * 17.0);
      wall *= 0.9 + 0.14 * mottle + 0.08 * mottle2;
      // 雨だれ: 屋上・スラブの下から垂れる縦の筋（筋ごとに長さと濃さが違う）
      float colId = floor(vUv.x * 1.35);
      float streakH = hash(vec3(colId, sd * 13.0, 4.0));
      float streakLen = 0.35 + 0.65 * hash(vec3(colId, sd * 29.0, 6.0));
      float fromTop = exp(-max(bh - vUv.y, 0.0) * 0.06 / streakLen);
      float underSlab = smoothstep(0.45, 0.98, fract(vUv.y / floorH));
      float streak = smoothstep(0.62, 0.97, streakH) * max(fromTop, underSlab * 0.55);
      wall *= 1.0 - 0.2 * streak * (0.45 + 0.55 * mottle2);
      // パネルの目地と階ごとのスラブの影
      float seam = 1.0 - smoothstep(0.0, 0.015, abs(fract(vUv.x / 3.6) - 0.5) - 0.485);
      wall *= 1.0 - 0.14 * seam * texFade;
      float slab = 1.0 - smoothstep(0.0, 0.10, fract(vUv.y / floorH));
      wall *= 1.0 - 0.2 * slab;
      // 排気の黒ずみ（地面に近いほど濃く、まだら）
      float soot = (1.0 - smoothstep(0.0, 5.0, vUv.y)) * (0.35 + 0.65 * mottle2);
      wall = mix(wall, wall * vec3(0.62, 0.6, 0.58), soot * 0.42);
      // 足元の跳ね返り汚れ（上端がノイズで波打つ）
      float splashTop = 0.45 + 0.75 * vnoise(vec2(vUv.x * 0.8, sd * 20.0), 3.0);
      float splash = 1.0 - smoothstep(0.12, splashTop, vUv.y);
      wall = mix(wall, wall * vec3(0.55, 0.5, 0.44), splash * 0.55);
      #endif
      col = wall;

      vec2 cell = vec2((vUv.x + phaseX) / bayW, vUv.y / floorH);
      vec2 id = floor(cell);
      vec2 f = fract(cell);
      float inWin = step(win.x, f.x) * step(f.x, win.y) * step(win.z, f.y) * step(f.y, win.w);
      // 点灯パターン: 建物全体の稼働率 × 階ごとの偏り（オフィスは階単位で明暗が分かれる）
      float density = litRatio * litScale * mix(0.4, 1.35, hash(vec3(sd * 7.0, 5.0, 9.0)));
      // にぎやかさで夜の点灯率に地域差を付ける（繁華街は窓が多く、郊外・住宅地は静か。
      // busy は住宅・倉庫で既に0.2倍済み。点灯上限0.92と窓色の上限は従来どおり。
      // Muse35: 繁華街1.35→1.50倍で発光密度を上げ、住宅地は0.85→0.82で静かに。
      // nightEmission.ts windowBusyFactor と同じ式）
      density *= 0.82 + 0.68 * busy;
      if (homeLike < 0.5) density *= 0.3 + 1.25 * hash(vec3(id.y, sd * 47.0, 2.0));
      else density *= 0.75 + 0.5 * hash(vec3(id.y, sd * 47.0, 2.0));
      if (style == 6) density *= 0.55; // 工場・倉庫は窓が少なく、点く窓は下で明るくする
      if (style == 3) density *= 1.3; // マンションは夜に明かりが多い
      if (style == 14) density *= 1.15; // アパートも住戸の明かりが並ぶ
      if (style == 13) density *= 0.8; // 一軒家は窓が少なく明かりも控えめ
      if (pubKind > 0) {
        // 職員室・事務室・病棟など「一部の階だけ」点く偏り（均等に光らせない）
        float staffBias = publicIsSchool(pubKind) || pubKind == 13 || pubKind == 14 || pubKind == 15
          ? 0.9 : 0.5;
        density *= mix(1.0, 0.18 + 1.7 * hash(vec3(id.y, sd * 47.0, 2.0)), staffBias * (1.0 - day));
        if (style == 20 || style == 28) density *= 0.3; // 体育館・付属棟は夜ほぼ消灯
        if (pubKind == 12) density = max(density, 0.75); // 交番は室内灯
      }
      if (style == 15) density *= 0.22; // 立体駐車場はデッキの常夜灯だけ
      if (style == 16) density *= 0.5; // 大型倉庫・商業施設は高窓がまばら
      density *= 1.0 - district.w * 0.25; // 湾岸は夜も静かめ
      density *= 1.0 - suburbanW * homeLike * deepNight * 0.35; // 郊外住宅は深夜に早く寝静まる
      // 高層オフィス・タワマンの最上階付近は点灯が残りやすい
      if (bh >= 45.0 && vUv.y > bh - floorH * 2.0) density *= 1.35;
      // マンションは住戸単位（窓2つ分）で点灯をそろえ、部屋の明かりらしくする
      vec2 litId = (style == 3 || towerMansion > 0.5) ? vec2(floor(id.x / 2.0), id.y) : id;
      float hWin = hash(vec3(litId, sd * 113.0));
      float lit = step(1.0 - clamp(density, 0.0, 0.92), hWin);
      // 窓明かりの色温度: 電球色 / 温白色 / 昼白色（用途で比率が変わる）
      float warmP = homeLike > 0.5 ? 0.42 : (style == 0 || style == 2 || style == 10 ? 0.18 : 0.3);
      float tempH = hash(vec3(id, sd * 31.0));
      vec3 wc = tempH < warmP ? vec3(1.0, 0.66, 0.36)
        : (tempH < warmP + 0.34 ? vec3(1.0, 0.86, 0.66) : vec3(0.74, 0.87, 1.0));
      // 雑居ビルは、ときどきネオン色。住宅はまれにテレビの青い光
      if (style == 4) {
        float neon = hash(vec3(id, sd * 3.0));
        if (neon > 0.82) wc = neon > 0.91 ? vec3(1.0, 0.35, 0.65) : vec3(0.35, 0.9, 1.0);
      } else if (homeLike > 0.5 && hash(vec3(id, sd * 53.0)) > 0.94) {
        wc = vec3(0.55, 0.75, 1.25);
      }
      // 工場夜景: ナトリウム色と冷白色が混ざる（上限は従来の窓色の範囲内）
      if (factoryUse || style == 6) {
        wc = tempH < 0.45 ? vec3(1.0, 0.62, 0.28) : vec3(0.78, 0.9, 1.0);
      }
      // 明るさも窓ごとに大きくばらつく（暗い部屋・まぶしい部屋）
      wc *= (0.28 + 0.72 * pow(hash(vec3(id, 3.0)), 1.6)) * windowGlow;
      if (style == 6) wc *= 1.25;
      // 昼のガラスは空を映して明るく見える（ガラス張りは特に）
      float mirror = style == 2 || style == 10 ? 0.3 : 0.15;
      vec3 glass = mix(glassCol + wallCol * 0.06, skyColor * mirror + light * 0.1, day);
      // 公共施設の窓は空の映り込みで白く飛ばさず、青灰色のガラスにする
      if (pubKind > 0 && style != 27) glass = mix(glass, vec3(0.045, 0.07, 0.1), 0.78 * day);
      glass *= 0.72 + 0.55 * hash(vec3(id, sd * 61.0));
      glass += skyColor * fres * (0.15 + 0.35 * day);
      #ifndef LITE
      // B3: ガラスの映り込み（空のグラデーション＋向かいの建物のシルエットと窓明かり）
      {
        vec3 reflDir = reflect(-viewDir, n);
        float skyMix = smoothstep(-0.05, 0.45, reflDir.y);
        vec3 reflCol = mix(vec3(0.05, 0.055, 0.065) * (0.4 + 0.6 * day),
                           skyColor * (0.35 + 0.65 * day), skyMix);
        float ang = atan(reflDir.z, reflDir.x);
        float bStripe = hash21(vec2(floor(ang * 14.0), sd * 91.0));
        reflCol = mix(reflCol, reflCol * 0.5, (1.0 - skyMix) * step(0.4, bStripe) * 0.6);
        float winSpeck = step(0.93, hash21(vec2(floor(ang * 90.0), floor(vWorld.y / 2.8) + sd * 57.0)));
        reflCol += vec3(1.0, 0.8, 0.55) * winSpeck * (1.0 - skyMix) * windowGlow * 0.35;
        glass = mix(glass, reflCol, (0.18 + 0.5 * fres) * (0.35 + 0.65 * day) * (pubKind > 0 && style != 27 ? 0.45 : 1.0));
        // 太陽の映り込みのきらめき（影の中では出ない）
        float glint = pow(max(dot(reflect(-lightDir, n), viewDir), 0.0), 60.0);
        glass += lightColor * glint * shadowMask * (0.1 + 0.3 * day);
      }
      #endif

      // 遠くは平均の色に（チラつき防止＋細部の計算を省く）
      vec2 fwCell = fwUv / vec2(bayW, floorH);
      float fade = 1.0 - smoothstep(0.12, 0.38, max(fwCell.x, fwCell.y));
      float area = (win.y - win.x) * (win.w - win.z);
      vec3 avg = mix(wall, mix(glass, wc, clamp(density, 0.0, 1.0)), area);
      // 遠景のフェイクグロー（Muse35）: 点灯窓のにじみを平均色へ薄く足し、
      // 遠くの繁華街が点の集合ではなく明かりの面として読めるようにする。
      // 加算は wc（上限1.0）×点灯率（上限0.92）×面積×0.35 で最大約0.08。
      // ブルーム閾値1.35には触れず、低・中画質でも同じく効く
      avg += wc * clamp(density, 0.0, 0.92) * area * 0.35 * windowGlow;
      col = avg;

      if (fade > 0.02) {
        #ifdef LITE
        // 軽量版: インテリアマッピング・カーテン・バルコニー・店内の細部は描かず、
        // 窓の格子と点灯、1階の店明かりと看板帯の色だけにする。
        // ただし壁が完全な平面色だと貼り絵になるため、接地影・階スラブ影・
        // 窓の上下グラデーションと枠・看板の文字模様だけ安く足す（数ALUのみ。
        // 発光の上限は上げない）
        vec3 liteWall = wall * (0.82 + 0.18 * smoothstep(0.0, 2.4, vUv.y));
        liteWall *= 1.0 - 0.12 * (1.0 - smoothstep(0.0, 0.1, fract(vUv.y / floorH)));
        vec2 liteRoomUv = vec2((f.x - win.x) / max(win.y - win.x, 0.01),
                               (f.y - win.z) / max(win.w - win.z, 0.01));
        vec3 liteWc = wc * (0.72 + 0.28 * clamp(liteRoomUv.y, 0.0, 1.0));
        float liteFrame = smoothstep(0.0, 0.07, liteRoomUv.x) * (1.0 - smoothstep(0.93, 1.0, liteRoomUv.x))
          * smoothstep(0.0, 0.09, liteRoomUv.y) * (1.0 - smoothstep(0.91, 1.0, liteRoomUv.y));
        vec3 w = mix(glass, liteWc, lit) * mix(0.55, 1.0, liteFrame);
        float inW = inWin;
        if (shops > 0.5 && bh > 8.0 && vUv.y < 4.2) {
          float unitW = 5.0 + 2.5 * v1;
          float unit = floor((vUv.x + phaseX) / unitW);
          float uf = fract((vUv.x + phaseX) / unitW);
          float uH2 = hash(vec3(unit, sd * 11.0, 3.0));
          float shopWin = step(0.45, vUv.y) * step(vUv.y, 3.1) * step(0.06, uf) * step(uf, 0.94);
          vec3 interior = vec3(1.0, 0.85, 0.62) * (0.28 + 0.25 * day + 0.42 * windowGlow);
          // 閉店中はシャッター（横の筋のある灰色の板）。開店30分前から開く
          float slat = 0.78 + 0.22 * step(0.5, fract(vUv.y * 7.0));
          vec3 shutter = vec3(0.46, 0.48, 0.5) * (0.16 + 0.6 * day + 0.12 * windowGlow) * slat;
          w = mix(w, mix(shutter, interior, actWork), shopWin);
          inW = max(inW, shopWin);
          float signBand = step(3.32, vUv.y) * step(vUv.y, 4.08) * step(0.04, uf) * step(uf, 0.96);
          float signCoeff = 0.32 * day + 0.16 + 0.62 * windowGlow * shopLit;
          vec3 signCol = signPalette(uH2) * signCoeff;
          // 看板帯に文字っぽい模様（既存 glyphMask。地色と対照的な色で、上限は据え置き）
          float charIdx = floor(uf * 5.0);
          vec2 glyphLp = vec2(fract(uf * 5.0), (vUv.y - 3.32) / 0.76);
          float glyph = glyphMask(glyphLp, hash(vec3(unit * 7.0 + charIdx, sd * 29.0, 4.0)));
          float signLum = dot(signPalette(uH2), vec3(0.299, 0.587, 0.114));
          vec3 glyphCol = (signLum > 0.6 ? vec3(0.12, 0.12, 0.14) : vec3(0.96, 0.95, 0.92)) * signCoeff;
          signCol = mix(signCol, glyphCol, glyph * 0.85);
          w = mix(w, signCol, signBand);
          inW = max(inW, signBand);
        }
        col = mix(avg, mix(liteWall, w, inW), fade);
        #else
        // インテリアマッピング: 明かりの窓の向こうに部屋の奥行きを描く
        vec2 roomUv = vec2((f.x - win.x) / max(win.y - win.x, 0.01), (f.y - win.z) / max(win.w - win.z, 0.01));
        vec3 tan3 = normalize(vTangent - n * dot(vTangent, n) + vec3(1e-4, 0.0, 0.0));
        float vz = max(dot(viewDir, n), 0.18);
        vec2 par = vec2(dot(viewDir, tan3), viewDir.y) / vz;
        float depth = 0.55 + 0.45 * hash(vec3(id, sd * 41.0));
        vec2 ruv = roomUv - par * 0.16 * depth;
        vec3 room = wc * (0.82 + 0.3 * hash(vec3(id, 6.0)));
        // 天井（明るい）と床（暗い）と左右の壁
        room = mix(room, wc * 1.35, smoothstep(0.80, 0.97, ruv.y));
        room = mix(room, wc * 0.38, 1.0 - smoothstep(0.02, 0.20, ruv.y));
        room *= 0.72 + 0.28 * smoothstep(0.0, 0.22, ruv.x) * (1.0 - smoothstep(0.78, 1.0, ruv.x));
        // 奥の壁の家具・間仕切りの影
        float furn = step(0.55, hash(vec3(id, sd * 23.0))) *
          step(0.25, ruv.x) * step(ruv.x, 0.72) * step(ruv.y, 0.42);
        room = mix(room, wc * 0.45, furn * 0.8);
        // 窓の外側に出た分は壁の暗がりに
        float insideRoom = step(0.0, ruv.x) * step(ruv.x, 1.0) * step(0.0, ruv.y) * step(ruv.y, 1.0);
        room = mix(wc * 0.30, room, insideRoom);
        vec3 w = mix(glass, room, lit);

        // ---- 窓ごとの個性: カーテン / ブラインド / 開いた窓 / 窓際の物 ----
        float hDeco = hash(vec3(id.yx, sd * 71.0));
        float hDeco2 = hash(vec3(id + 19.0, sd * 43.0));
        float curtainP = pubKind > 0 && style != 27 ? 0.02 : mix(0.16, 0.58, homeLike);
        if (hDeco < curtainP) {
          vec3 cCol = pastel(hDeco2) * (0.08 + 0.5 * day + 0.35 * lit * windowGlow) + wc * lit * 0.22;
          float folds = 0.8 + 0.2 * abs(fract(roomUv.x * 9.0) - 0.5) * 2.0;
          if (hDeco2 > 0.78) {
            // レースカーテン（全面が薄く白む）
            w = mix(w, cCol * 1.25, 0.42 * folds);
          } else {
            // 左右に寄せた厚手カーテン（閉め具合は窓ごと）
            float cover = 0.16 + 0.34 * fract(hDeco2 * 5.7);
            float cMask = max(1.0 - smoothstep(cover - 0.05, cover + 0.05, roomUv.x),
                              smoothstep(1.0 - cover - 0.05, 1.0 - cover + 0.05, roomUv.x));
            w = mix(w, cCol * folds, cMask * 0.92);
          }
        } else if (hDeco < curtainP + (pubKind > 0 && style != 27 ? 0.10 : 0.34)) {
          // ブラインド（下ろし具合と羽根の縞。昼も夜も見える）
          float blindY = 0.25 + 0.7 * hDeco2;
          float slat = 0.78 + 0.22 * step(0.5, fract(roomUv.y * 20.0));
          vec3 bCol = vec3(0.72, 0.71, 0.68) * (0.1 + 0.55 * day + 0.4 * lit * windowGlow) * slat
            + wc * lit * 0.3;
          if (pubKind > 0 && style != 27) bCol *= 0.5; // 公共施設のブラインドは白く飛ばさない
          w = mix(w, bCol, step(blindY, roomUv.y) * 0.9);
        }
        // 窓際の物の影（植木・段ボール・人の頭）
        float objH = hash(vec3(id, sd * 67.0));
        if (objH > 0.55) {
          float ox = 0.2 + 0.55 * fract(objH * 9.3);
          float obj = 0.0;
          if (objH > 0.965) {
            // 人の頭と肩
            obj = max(1.0 - smoothstep(0.1, 0.13, length((roomUv - vec2(ox, 0.34)) * vec2(1.4, 1.0))),
                      rectMask(roomUv, vec4(ox - 0.16, ox + 0.16, 0.0, 0.26)));
          } else if (objH > 0.74) {
            // 植木鉢（鉢＋葉の丸み）
            obj = max(rectMask(roomUv, vec4(ox - 0.07, ox + 0.07, 0.0, 0.14)),
                      1.0 - smoothstep(0.13, 0.17, length((roomUv - vec2(ox, 0.3)) * vec2(1.3, 1.0))));
          } else {
            // 積んだ箱・本棚
            obj = rectMask(roomUv, vec4(ox - 0.14, ox + 0.14, 0.0, 0.2 + 0.22 * fract(objH * 4.1)));
            obj *= 0.75 + 0.25 * step(0.5, fract(roomUv.y * 6.0));
          }
          vec3 objCol = mix(vec3(0.03, 0.035, 0.04), wc * 0.32, lit * 0.7) + skyColor * 0.05 * day;
          w = mix(w, objCol, obj * 0.85);
        }
        // 開いた窓（片側が暗い開口になり、ずれたサッシの縁が光る）
        if (homeLike > 0.5 && hDeco2 > 0.84) {
          float side = step(0.5, fract(hDeco * 7.9));
          float openMask = mix(step(roomUv.x, 0.48), step(0.52, roomUv.x), side)
            * step(0.04, roomUv.y) * step(roomUv.y, 0.96);
          w = mix(w, vec3(0.012, 0.014, 0.018) + wc * lit * 0.22, openMask * 0.88);
          float sashEdge = (1.0 - smoothstep(0.0, 0.025, abs(roomUv.x - 0.5))) * step(0.04, roomUv.y) * step(roomUv.y, 0.96);
          w = mix(w, vec3(0.5, 0.52, 0.54) * (0.15 + 0.7 * day), sashEdge);
        }
        // 窓の内側の影（上辺の落影で奥行きを出す）
        w *= 1.0 - 0.3 * smoothstep(0.86, 1.0, roomUv.y);
        // サッシ（窓枠）と中桟
        vec2 edgeD = min(roomUv, 1.0 - roomUv);
        float frame = 1.0 - smoothstep(0.015, 0.045, min(edgeD.x, edgeD.y));
        float mullion = (1.0 - smoothstep(0.008, 0.03, abs(roomUv.x - 0.5))) * step(0.5, hash(vec3(id, sd * 37.0)));
        float transom = (1.0 - smoothstep(0.006, 0.025, abs(roomUv.y - 0.78))) * step(0.72, hash(vec3(id, sd * 39.0)));
        w = mix(w, wallCol * 0.35 * light + vec3(0.015), max(frame, max(mullion * 0.8, transom * 0.7)));

        // ---- バルコニー（手すり・隔板・洗濯物・室外機） ----
        if (balcony > 0.5 && id.y > 0.5) {
          float balc = step(0.03, f.x) * step(f.x, 0.97) * step(0.04, f.y) * step(f.y, 0.37);
          if (balc > 0.5) {
            // 奥まったバルコニーの陰
            vec3 bw = wallCol * 0.34 * light + glass * 0.25;
            // 腰壁（下部はコンクリート、上端が光る）
            float parapet = step(f.y, 0.15);
            bw = mix(bw, wallCol * 1.18 * light, parapet);
            bw = mix(bw, wallCol * 1.45 * light, step(0.135, f.y) * step(f.y, 0.155));
            // 手すり: 縦格子かガラス（建物ごとに決まる）
            float railZone = step(0.15, f.y) * step(f.y, 0.345);
            if (v1 > 0.62) {
              bw = mix(bw, mix(bw, skyColor * (0.12 + 0.3 * day) + vec3(0.04), 0.55), railZone);
            } else {
              float bars = step(fract(vUv.x / 0.14), 0.24);
              bw = mix(bw, vec3(0.42, 0.44, 0.46) * (0.2 + 0.8 * day) * (0.6 + light), railZone * bars);
            }
            // 笠木（手すりの上端）
            bw = mix(bw, vec3(0.5, 0.52, 0.54) * (0.18 + 0.75 * day), step(0.345, f.y) * step(f.y, 0.37));
            // 隣戸との隔板
            float divider = max(step(f.x, 0.065), step(0.935, f.x));
            bw = mix(bw, wallCol * 1.05 * light, divider);
            // 洗濯物（色とりどりの布が手すりに掛かる）
            float laundryH = hash(vec3(id, sd * 83.0));
            if (laundryH > 0.58) {
              float seg = floor((f.x - 0.08) / 0.2);
              float segH = hash(vec3(seg, id.y, sd * 89.0));
              float cloth = step(0.35, segH) * step(0.1, f.x) * step(f.x, 0.9)
                * step(0.17, f.y) * step(f.y, 0.17 + 0.1 + 0.08 * fract(segH * 6.3))
                * step(0.12, fract((f.x - 0.08) / 0.2)) * step(fract((f.x - 0.08) / 0.2), 0.88);
              bw = mix(bw, pastel(segH) * (0.16 + 0.75 * day + 0.2 * windowGlow), cloth * 0.95);
            }
            // バルコニーの室外機
            float acH = hash(vec3(id, sd * 97.0));
            float ac = step(0.45, acH) * rectMask(f, vec4(0.74, 0.92, 0.05, 0.2));
            bw = mix(bw, vec3(0.55, 0.56, 0.55) * (0.15 + 0.8 * day), ac);
            w = bw;
            inWin = max(inWin, balc);
          }
        }
        // ガラス張りは、各階の床の位置に暗い帯
        if (style == 2) {
          inWin *= step(0.1, f.y);
        }

        // ---- 1階: 店舗・看板帯・シャッター・入口（目線の高さの情報量） ----
        if (shops > 0.5 && bh > 8.0 && vUv.y < 4.2) {
          float unitW = 5.0 + 2.5 * v1;
          float unit = floor((vUv.x + phaseX) / unitW);
          float uf = fract((vUv.x + phaseX) / unitW);
          float uH = hash(vec3(unit, sd * 5.0, 1.0));
          float uH2 = hash(vec3(unit, sd * 11.0, 3.0));
          // 店の種類: シャッター / コンビニ / 飲食 / 小売 / ロビー
          int shopType = uH < 0.22 ? 0 : (uH < 0.4 ? 1 : (uH < 0.6 ? 2 : (uH < 0.85 ? 3 : 4)));
          float shopWin = step(0.45, vUv.y) * step(vUv.y, 3.1) * step(0.06, uf) * step(uf, 0.94);
          vec3 gw = wall;
          // シャッター（横の筋・縦の継ぎ目・足元の錆・小さな貼り紙）。
          // 常時シャッターの区画と、閉店中の店（店内と差し替える）で共通に使う
          vec3 shutter = wallCol * 0.85 * light * (0.8 + 0.2 * step(0.5, fract(vUv.y * 7.0)));
          shutter *= 1.0 - 0.3 * gridLine(vec2(uf * 3.0, 0.5), 0.01);
          float rust = (1.0 - smoothstep(0.0, 0.7, vUv.y)) * vnoise(vec2(vUv.x * 2.0, 1.0), sd * 7.0);
          shutter = mix(shutter, vec3(0.3, 0.16, 0.09) * (0.2 + 0.8 * day), rust * 0.55);
          float shutterPoster = rectMask(vec2(uf, vUv.y), vec4(0.62, 0.78, 1.3, 2.0));
          shutter = mix(shutter, pastel(uH2) * (0.15 + 0.75 * day), shutterPoster * step(0.4, uH2));
          if (shopType == 0) {
            gw = shutter;
          } else {
            // 店内: 種類ごとに照明色が違い、棚・商品・カウンター・天井照明が見える
            vec3 base = shopType == 1 ? vec3(0.92, 0.96, 1.0)
              : shopType == 2 ? vec3(1.0, 0.72, 0.42)
              : shopType == 3 ? mix(vec3(1.0, 0.88, 0.7), pastel(uH2) * 1.3, 0.35)
              : vec3(0.85, 0.78, 0.66);
            vec3 interior = base * (0.3 + 0.3 * day + 0.38 * windowGlow);
            if (shopType == 4) {
              // ロビー: 奥の壁と受付カウンター、天井のダウンライト
              interior *= 0.55 + 0.45 * smoothstep(0.45, 3.1, vUv.y);
              float desk = rectMask(vec2(uf, vUv.y), vec4(0.3, 0.7, 0.45, 1.25));
              interior = mix(interior, vec3(0.16, 0.12, 0.09) * (0.3 + 0.7 * windowGlow), desk);
              float dots = step(0.86, fract(uf * 9.0)) * step(2.75, vUv.y) * step(vUv.y, 2.95);
              interior += vec3(1.0, 0.9, 0.7) * dots * (0.25 + 0.45 * windowGlow);
            } else {
              // 棚の段と商品の色の粒
              float shelfRow = floor((vUv.y - 0.6) / 0.55);
              float shelfLine = (1.0 - smoothstep(0.0, 0.05, abs(fract((vUv.y - 0.6) / 0.55) - 0.06)))
                * step(0.6, vUv.y) * step(vUv.y, 2.4);
              vec2 goodsCell = vec2(floor(uf * 26.0), shelfRow);
              float goodsH = hash(vec3(goodsCell, unit + sd * 19.0));
              vec3 goods = signPalette(goodsH) * (0.28 + 0.3 * windowGlow + 0.2 * day);
              float goodsMask = step(0.6, vUv.y) * step(vUv.y, 2.4) * step(0.25, goodsH);
              interior = mix(interior, goods, goodsMask * 0.38);
              interior *= 1.0 - 0.45 * shelfLine;
              // カウンター／レジの影と、客のシルエット
              float counter = rectMask(vec2(uf, vUv.y), vec4(0.08, 0.42, 0.45, 1.15));
              interior = mix(interior, base * 0.32, counter * 0.8);
              float personX = 0.55 + 0.3 * fract(uH2 * 7.1);
              float person = step(0.45, uH2) * max(
                1.0 - smoothstep(0.035, 0.05, length(vec2((uf - personX) * unitW, vUv.y - 1.62))),
                rectMask(vec2(uf, vUv.y), vec4(personX - 0.035, personX + 0.035, 0.45, 1.5)));
              interior = mix(interior, vec3(0.05, 0.045, 0.05), person * 0.85);
              // 天井照明の帯
              float ceilLight = step(2.68, vUv.y) * step(vUv.y, 2.92) * step(0.35, fract(uf * 5.0));
              interior += base * ceilLight * (0.18 + 0.38 * windowGlow);
              // ガラス面のポスター
              float poster = rectMask(vec2(uf, vUv.y), vec4(0.8, 0.92, 1.2, 2.1)) * step(0.5, fract(uH2 * 3.3));
              interior = mix(interior, signPalette(fract(uH2 * 5.9)) * (0.25 + 0.6 * day + 0.28 * windowGlow), poster * 0.9);
            }
            // ガラスの斜めの映り込み
            float refl = smoothstep(0.75, 1.0, fract(uf * 1.4 + vUv.y * 0.22)) * day;
            interior += skyColor * refl * 0.16;
            // 閉店中はシャッターが下りる（店内・棚・客は見えない）。
            // ロビーだけはシャッターでなく暗いガラスにする。
            // actWork は開店30分前〜閉店後30分でなめらかに変わる
            gw = shopType == 4
              ? interior * mix(0.12, 1.0, actWork)
              : mix(shutter, interior, actWork);
          }
          w = gw;
          inWin = shopType == 0
            ? step(0.02, vUv.y) * step(vUv.y, 3.1) * step(0.06, uf) * step(uf, 0.94)
            : shopWin;
          // 日よけ（飲食・小売の一部。縞模様で、下に影が落ちる）
          float awning = step(0.55, fract(uH * 6.7)) * (shopType == 2 || shopType == 3 ? 1.0 : 0.0)
            * step(3.02, vUv.y) * step(vUv.y, 3.3) * step(0.05, uf) * step(uf, 0.95);
          vec3 awnCol = mix(signPalette(uH2), vec3(0.92), step(0.5, fract(uf * 14.0)));
          w = mix(w, awnCol * (0.14 + 0.72 * day + 0.25 * windowGlow), awning);
          inWin = max(inWin, awning);
          // 看板帯（店ごとに色が違い、文字っぽい模様が並ぶ。夜は光る）
          float signBand = step(3.32, vUv.y) * step(vUv.y, 4.08) * step(0.04, uf) * step(uf, 0.96);
          if (signBand > 0.5 && shopType != 0) {
            vec3 signCol = signPalette(uH2);
            float lum = dot(signCol, vec3(0.35, 0.5, 0.15));
            vec3 textCol = lum > 0.45 ? vec3(0.1, 0.1, 0.12) : vec3(0.96, 0.95, 0.92);
            // 文字っぽい模様: 升目ごとに横棒・縦棒・斜めの画を乱数で組み合わせる
            float gx = floor((uf - 0.1) / 0.062);
            vec2 lp = vec2(fract((uf - 0.1) / 0.062), (vUv.y - 3.44) / 0.52);
            float gh = hash(vec3(gx, unit, sd * 23.0));
            float glyphOn = step(0.18, gh) * step(0.0, gx) * step(gx, 12.0)
              * step(0.08, lp.x) * step(lp.x, 0.92) * step(0.0, lp.y) * step(lp.y, 1.0);
            float stroke = 0.0;
            stroke = max(stroke, step(0.72, lp.y) * step(lp.y, 0.92) * step(0.5, fract(gh * 3.7)));
            stroke = max(stroke, step(0.42, lp.y) * step(lp.y, 0.6) * step(0.5, fract(gh * 7.3)));
            stroke = max(stroke, step(0.12, lp.y) * step(lp.y, 0.3) * step(0.5, fract(gh * 11.9)));
            stroke = max(stroke, step(lp.x, 0.3) * step(0.5, fract(gh * 5.1)));
            stroke = max(stroke, step(0.7, lp.x) * step(0.5, fract(gh * 13.7)));
            stroke = max(stroke, (1.0 - smoothstep(0.08, 0.16, abs(lp.x - lp.y))) * step(0.72, fract(gh * 17.3)));
            vec3 signFace = mix(signCol, textCol, glyphOn * stroke);
            // 看板の縁取りと下部の照明ライン
            float signEdge = max(step(vUv.y, 3.38), step(4.02, vUv.y));
            signFace = mix(signFace, signCol * 0.55, signEdge);
            w = mix(w, signFace * (0.32 * day + 0.16 + 0.62 * windowGlow * shopLit), signBand);
            inWin = max(inWin, signBand);
          }
          // 袖看板（壁に張り付いた縦長の看板。文字が縦に並ぶ）
          float vertSign = step(uf, 0.055) * step(1.1, vUv.y) * step(vUv.y, 4.08) * (shopType == 0 ? 0.0 : 1.0);
          if (vertSign > 0.5) {
            vec3 vsCol = signPalette(fract(uH2 * 3.1));
            float gy = floor((vUv.y - 1.25) / 0.42);
            vec2 lp2 = vec2(uf / 0.055, fract((vUv.y - 1.25) / 0.42));
            float gh2 = hash(vec3(gy, unit, sd * 31.0));
            float stroke2 = max(step(0.4, lp2.y) * step(lp2.y, 0.62),
                                step(0.38, lp2.x) * step(lp2.x, 0.62) * step(0.4, fract(gh2 * 7.7)));
            float lum2 = dot(vsCol, vec3(0.35, 0.5, 0.15));
            vec3 vs = mix(vsCol, lum2 > 0.45 ? vec3(0.1) : vec3(0.96), stroke2 * step(0.15, gh2)
              * step(0.15, lp2.x) * step(lp2.x, 0.85) * step(0.12, lp2.y) * step(lp2.y, 0.88));
            w = mix(w, vs * (0.3 * day + 0.16 + 0.66 * windowGlow * shopLit), vertSign);
            inWin = max(inWin, vertSign);
          }
          // 入口（両開きガラス戸＋欄間。シャッターとロビーは中央、店は脇）
          float doorX = shopType == 0 || shopType == 4 ? 0.5 : 0.16;
          float door = step(doorX - 0.07, uf) * step(uf, doorX + 0.07) * step(0.05, vUv.y) * step(vUv.y, 2.55);
          if (door > 0.5) {
            vec3 doorCol = vec3(0.03, 0.04, 0.05) + skyColor * 0.1 * day
              + vec3(1.0, 0.85, 0.6) * 0.22 * windowGlow * shopLit * (shopType == 0 ? 0.0 : 1.0);
            float doorFrame = max(1.0 - smoothstep(0.0, 0.012, abs(uf - doorX)),
                                  step(2.3, vUv.y));
            doorCol = mix(doorCol, vec3(0.45, 0.47, 0.49) * (0.15 + 0.7 * day), doorFrame * 0.8);
            // 閉店中の店は入口もシャッターで塞がる（ロビー・常時シャッターはそのまま）
            if (shopType != 0 && shopType != 4) doorCol = mix(shutter, doorCol, actWork);
            w = mix(w, doorCol, door);
            inWin = max(inWin, door);
          }
          // 店と店の間の柱は壁のまま残す
          float pillar = max(step(uf, 0.028) * (shopType == 0 ? 1.0 : 0.0), step(0.972, uf)) * step(vUv.y, 4.08);
          w = mix(w, wall, pillar);
          inWin = max(inWin, pillar);
        }

        vec3 pattern = mix(wall, w, inWin);
        // 窓台の下の雨だれと、窓台そのものの明るい線
        float sillZone = step(win.x - 0.03, f.x) * step(f.x, win.y + 0.03)
          * step(win.z - 0.17, f.y) * step(f.y, win.z - 0.015);
        float sillStreak = sillZone * smoothstep(0.45, 0.9, hash(vec3(id, sd * 59.0)))
          * smoothstep(win.z - 0.17, win.z - 0.02, f.y);
        pattern *= 1.0 - 0.26 * sillStreak * (1.0 - inWin);
        float sillLine = step(win.x - 0.04, f.x) * step(f.x, win.y + 0.04)
          * (1.0 - smoothstep(0.0, 0.02, abs(f.y - win.z + 0.012)));
        pattern = mix(pattern, wallCol * 1.3 * light, sillLine * (1.0 - inWin) * 0.7);
        // フィンの影（縦フィンがガラスに落とす帯）
        if (style == 10) {
          float fin = 1.0 - smoothstep(0.0, 0.09, min(f.x, 1.0 - f.x));
          pattern = mix(pattern, vec3(0.32, 0.33, 0.35) * (0.16 + 0.8 * day) * (0.55 + light), fin * step(0.12, f.y));
        }
        // ---- 外壁の付属物: 非常階段・室外機・換気口・伸縮目地・巾木 ----
        if (texFade > 0.02) {
          // 伸縮目地（約24mごとの縦の深い継ぎ目）
          float expJoint = 1.0 - smoothstep(0.0, 0.05, abs(fract((vUv.x + phaseX) / 24.0) - 0.5) * 24.0 - 11.94);
          pattern *= 1.0 - 0.32 * expJoint * step(4.2, vUv.y);
          // 巾木（足元の石貼り帯）とその上の水切り線
          float plinth = 1.0 - smoothstep(0.55, 0.68, vUv.y);
          pattern = mix(pattern, wallCol * 0.55 * light, plinth * 0.8);
          pattern *= 1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.05, abs(vUv.y - 0.72)));
          // 非常階段（雑居ビル・オフィス・タイル張りの中層。約18mごとに1基）
          if ((style == 4 || style == 0 || style == 7 || style == 11) && bh >= 12.0 && bh <= 48.0
              && hash(vec3(sd * 149.0, 2.0, 6.0)) < 0.42) {
            float fePeriod = 18.0;
            float feX = fract((vUv.x + phaseX) / fePeriod) * fePeriod;
            if (feX < 2.3 && vUv.y > 3.4 && vUv.y < bh - 0.7) {
              float feFloor = fract(vUv.y / floorH);
              float stair = 1.0 - smoothstep(0.05, 0.13, abs(feX / 2.3 - feFloor));
              float landing = step(feFloor, 0.07);
              float rails = max(step(feX, 0.09), step(2.21, feX))
                * step(0.45, fract(vUv.y / 0.42));
              float feMask = max(max(stair, landing * 0.9), rails * 0.8);
              vec3 feCol = vec3(0.16, 0.17, 0.18) * (0.25 + 0.75 * day) * (0.6 + light);
              pattern = mix(pattern, feCol, feMask * 0.92 * texFade);
              // 踊り場の影
              pattern *= 1.0 - 0.18 * step(feFloor, 0.16) * step(0.07, feFloor);
            }
          }
          // 窓下の室外機（ベランダの無い住まい・中低層オフィス）
          if (balcony < 0.5 && (homeLike > 0.5 || style == 0 || style == 4 || pubKind > 0) && id.y > 0.5
              && hash(vec3(id, sd * 157.0)) < 0.34) {
            float acBox = rectMask(f, vec4(0.66, 0.92, 0.06, 0.24));
            if (acBox > 0.5) {
              vec3 acCol = vec3(0.52, 0.53, 0.52) * (0.16 + 0.8 * day);
              vec2 acUv = vec2((f.x - 0.66) / 0.26, (f.y - 0.06) / 0.18);
              float fan = 1.0 - smoothstep(0.3, 0.38, length((acUv - vec2(0.42, 0.52)) * vec2(1.5, 1.0)));
              acCol = mix(acCol, acCol * 0.45, fan * 0.8);
              acCol *= 0.85 + 0.3 * step(0.5, fract(acUv.y * 6.0));
              pattern = mix(pattern, acCol, 0.95 * texFade);
            }
          }
          // 換気口（ガラリ。倉庫・オフィス・大型施設の壁面に規則的に）
          if ((style == 6 || style == 16 || style == 0 || pubKind > 0) && hash(vec3(id, sd * 163.0)) < 0.55) {
            float vent = rectMask(f, vec4(0.05, 0.2, 0.8, 0.95));
            if (vent > 0.5) {
              float louver = 0.55 + 0.45 * step(0.5, fract(f.y * 34.0));
              pattern = mix(pattern, vec3(0.2, 0.21, 0.22) * (0.2 + 0.8 * day) * louver, 0.9 * texFade);
            }
          }
          // 高層の入口（ロビーのガラス＋庇＋暖色のライン照明。看板は付けない）
          if ((style == 2 || style == 10 || style == 8) && bh >= 30.0 && vUv.y < 4.4) {
            float entUnit = floor((vUv.x + phaseX) / 14.0);
            float entX = fract((vUv.x + phaseX) / 14.0) * 14.0;
            if (hash(vec3(entUnit, sd * 167.0, 1.0)) < 0.75 && entX > 4.6 && entX < 9.4) {
              vec3 lobby = vec3(0.05, 0.06, 0.07) + skyColor * 0.12 * day
                + vec3(1.0, 0.8, 0.55) * windowGlow * 0.34 * smoothstep(0.4, 3.4, vUv.y);
              float mull = step(fract(entX / 1.2), 0.08);
              lobby = mix(lobby, vec3(0.4, 0.42, 0.44) * (0.2 + 0.8 * day), mull);
              pattern = mix(pattern, lobby, step(vUv.y, 3.7) * texFade);
              float canopy = step(3.7, vUv.y) * step(vUv.y, 3.95);
              pattern = mix(pattern, wallCol * 0.7 * light
                + vec3(1.0, 0.82, 0.55) * windowGlow * 0.3, canopy * texFade);
            }
          }
        }
        // ---- 立体駐車場: 開放デッキ・スラブ・柱・ガードレール・停車中の車 ----
        if (style == 15) {
          float deck = fract(vUv.y / floorH);
          float deckId = floor(vUv.y / floorH);
          // デッキ内部の暗がり＋夜の蛍光灯の帯
          vec3 park = vec3(0.035, 0.04, 0.045) * (0.35 + 0.85 * day)
            + vec3(0.75, 0.85, 1.0) * windowGlow * 0.1;
          // 停車中の車（色と屋根の明るさだけ。区画ごとに決定的）
          float carCell = floor((vUv.x + phaseX) / 2.7);
          float carH = hash(vec3(carCell, deckId, sd * 173.0));
          float carX = fract((vUv.x + phaseX) / 2.7);
          if (deckId > 0.5 && carH < 0.48 && carX > 0.1 && carX < 0.9 && deck > 0.2 && deck < 0.6) {
            vec3 carCol = mix(signPalette(fract(carH * 7.7)), vec3(0.55), 0.55)
              * (0.14 + 0.62 * day + 0.12 * windowGlow);
            float carRoof = smoothstep(0.46, 0.6, deck);
            park = mix(park, carCol * (0.75 + 0.5 * carRoof), 0.95);
          }
          // ガードレール（横桟3本）
          float railBand = step(0.24, deck) * step(deck, 0.66);
          float rails = railBand * step(fract(deck * 7.0), 0.32);
          park = mix(park, vec3(0.42, 0.44, 0.46) * (0.2 + 0.8 * day), rails * 0.9);
          // 柱（約7.5mごと）とスラブの縁（明るい帯＋下の影）
          float column = step(fract((vUv.x + phaseX) / 7.5), 0.075);
          park = mix(park, wallCol * 1.25 * light, column);
          float slabEdge = step(deck, 0.17);
          park = mix(park, wallCol * 1.35 * light, slabEdge);
          park *= 1.0 - 0.35 * step(0.17, deck) * step(deck, 0.26);
          // 天井の蛍光灯ライン（夜だけ細く光る）
          float fluor = step(0.88, deck) * step(deck, 0.94) * step(0.15, fract((vUv.x + phaseX) / 3.6));
          park += vec3(0.8, 0.9, 1.0) * fluor * windowGlow * 0.45;
          // 1階の出入口（暗い開口）
          if (vUv.y < 3.0) {
            float gateX = fract((vUv.x + phaseX) / 16.0) * 16.0;
            if (gateX > 5.0 && gateX < 11.0) {
              park = mix(park, vec3(0.02, 0.025, 0.03) + vec3(1.0, 0.85, 0.6) * windowGlow * 0.12,
                step(0.25, vUv.y));
            }
          }
          pattern = park;
        }
        // ---- 大型倉庫・商業施設: パネル目地・上部の帯・搬入口シャッター ----
        if (style == 16) {
          float panelJoint = max(
            1.0 - smoothstep(0.0, 0.04, abs(fract((vUv.x + phaseX) / 6.0) - 0.5) * 6.0 - 2.96),
            1.0 - smoothstep(0.0, 0.04, abs(fract(vUv.y / 2.6) - 0.5) * 2.6 - 1.26));
          pattern *= 1.0 - 0.22 * panelJoint * texFade;
          // 上部のアクセント帯（企業カラー風だが架空の色。文字は入れない）
          float topBand = step(bh - 1.5, vUv.y) * step(vUv.y, bh - 0.45);
          vec3 bandCol = mix(signPalette(hash(vec3(sd * 179.0, 1.0, 1.0))), vec3(0.5), 0.35);
          pattern = mix(pattern, bandCol * (0.2 + 0.65 * day + 0.25 * windowGlow), topBand * 0.9);
          // 搬入口（約9mごとの大きなシャッター＋ドックの段差と黄色いライン）
          if (vUv.y < 5.2) {
            float dockX = fract((vUv.x + phaseX) / 9.0) * 9.0;
            if (dockX > 2.2 && dockX < 6.8 && vUv.y > 0.9 && vUv.y < 5.0) {
              float slat = 0.78 + 0.22 * step(0.5, fract(vUv.y * 5.0));
              vec3 dock = vec3(0.42, 0.44, 0.46) * (0.18 + 0.72 * day) * slat;
              dock *= 1.0 - 0.3 * step(abs(dockX - 4.5), 0.06);
              pattern = mix(pattern, dock, 0.96);
            }
            float dockBase = step(vUv.y, 0.9);
            pattern = mix(pattern, wallCol * 0.62 * light, dockBase * 0.85);
            pattern = mix(pattern, vec3(0.72, 0.58, 0.14) * (0.2 + 0.7 * day),
              step(0.86, vUv.y) * step(vUv.y, 0.98) * 0.8);
          }
        }
        // 屋上の笠木（最上部の帯と、その下の影の線）
        float coping = step(bh - 0.34, vUv.y);
        pattern = mix(pattern, mix(wallCol, vec3(0.5), 0.4) * 1.15 * light, coping * (1.0 - inWin));
        float copingShadow = (1.0 - smoothstep(0.0, 0.07, abs(vUv.y - bh + 0.42))) * step(6.0, bh);
        pattern *= 1.0 - 0.28 * copingShadow;
        // 高層ビルの頂部ライトアップ（夜だけ。色は建物ごとに決定的、
        // 繁華街では色付きも混ざる。発光は白飛びしない上限に抑える）
        if ((bh >= 55.0 || towerMansion > 0.5) && pubKind == 0) {
          float crownBand = smoothstep(bh - 2.6, bh - 1.7, vUv.y) * step(vUv.y, bh - 0.3);
          float crownH = hash(vec3(sd * 181.0, 4.0, 8.0));
          vec3 crownCol = crownH < 0.45 ? vec3(1.0, 0.82, 0.58)
            : (crownH < 0.8 ? vec3(0.78, 0.88, 1.0)
            : (busy > 0.3 ? signPalette(crownH) : vec3(0.9, 0.92, 0.95)));
          pattern = mix(pattern, crownCol * 0.72, crownBand * windowGlow * 0.62);
          pattern += crownCol * crownBand * windowGlow * 0.16;
        }
        // 角の面取り疑似表現: シルエット際で空の光を拾って角が丸く見えるようにする
        pattern += skyColor * pow(fres, 1.6) * (0.035 + 0.09 * day) * (1.0 - inWin * 0.55);
        col = mix(avg, pattern, fade);
        #endif
        // 公共施設の上描き（腰壁・梁柱・欄間・階段室・玄関・車庫等）。
        // 低画質（LITE）でも同じ上描きを使い、用途を住宅に戻さない。
        if (pubKind > 0 && style >= 17) {
          col = publicFacadeOverlay(
            col, vUv, f, id, win, pubKind, style, bh, floorH, bayW, sd,
            day, windowGlow, wallCol, light, n, max(texFade, 0.55));
        }
      }

      // 近景のフェイクグロー（Muse35）: 点灯窓の周囲の壁へ明かりを薄くにじませる。
      // 窓矩形をセル単位で0.09広げた帯だけに加算し、上限は wc×0.10（EMISSIVE_CAPS.windowHalo）。
      // 追加ジオメトリ・追加テクスチャなしで、低・中画質（LITE含む）でも効く
      {
        float halo = step(win.x - 0.09, f.x) * step(f.x, win.y + 0.09)
          * step(win.z - 0.09, f.y) * step(f.y, win.w + 0.09) * (1.0 - inWin);
        col += wc * lit * halo * fade * windowGlow * 0.10;
      }

      // ---- 繁華街の看板（にぎやかさ busy に比例して増える。窓の細部より遠くまで見える） ----
      // 公共施設（用途 6 文化厚生・7 教育・8 官公庁）には商業広告を出さない
      // （登録広告・架空広告とも。施設名看板は別系統で従来どおり）
      if (busy > 0.04 && bh > 7.0 && usage != 6 && usage != 7 && usage != 8) {
        float signFade = 1.0 - smoothstep(0.06, 0.45, max(fwUv.x, fwUv.y));
        // 夜の店の明かり（遅くまで営業する店が多いので 10〜24時）
        // 0時跨ぎで跳ばない（従来は23:57→0:00で0→0.6へ跳んでいた。
        // nightEmission.ts lateActivityFactor と同じ式）
        float hourL = hour < 9.5 ? hour + 24.0 : hour;
        float actLate = smoothstep(9.5, 10.0, hourL) * (1.0 - smoothstep(23.6, 24.4, hourL));
        float glow = 0.3 * day + 0.14 + 0.68 * windowGlow * mix(0.05, 1.0, actLate);
        vec3 over = col;
        float overA = 0.0;
        float fl = floor(vUv.y / floorH);

        // (1) 上の階のテナントの窓文字: 階ごとにテナントが入り、窓に社名・店名の大きな文字
        //     （色付きのフィルムに白抜き文字、または暗いガラスに白・黄の文字）
        float tenantH = hash(vec3(fl, sd * 7.7, 13.0));
        if (fl >= 1.0 && vUv.y < bh - 1.2 && tenantH < busy * 0.55) {
          vec2 fc = fract(vec2(vUv.x / bayW, vUv.y / floorH));
          float inW = step(win.x, fc.x) * step(fc.x, win.y) * step(win.z, fc.y) * step(fc.y, win.w);
          if (inW > 0.5) {
            vec3 tc = adPalette(hash(vec3(fl, sd * 3.3, 2.0)));
            float film = step(0.4, fract(tenantH * 13.1));
            float winH = (win.w - win.z) * floorH;
            float charW = winH * 0.5;
            float ly = (fc.y - win.z) / max(win.w - win.z, 0.01);
            float gx = floor(vUv.x / charW);
            vec2 lp = vec2(fract(vUv.x / charW), (ly - 0.26) / 0.48);
            float gh = hash(vec3(gx, fl, sd * 17.0));
            float txt = glyphMask(lp, gh) * step(0.0, lp.y) * step(lp.y, 1.0);
            vec3 txtCol = film > 0.5 ? vec3(0.97, 0.96, 0.93) : (fract(tenantH * 5.3) < 0.5 ? vec3(0.98, 0.86, 0.2) : vec3(0.97, 0.96, 0.93));
            vec3 base = film > 0.5 ? tc : col;
            vec3 face = mix(base, txtCol, txt);
            float a = film > 0.5 ? 1.0 : txt;
            over = mix(over, face * (film > 0.5 || txt > 0.5 ? glow : 1.0), a * signFade);
            overA = max(overA, a);
          }
        }

        // (2) 縦長の壁看板（各階の店の看板を縦に積んだもの。2階から上へ数階分）
        float period = 7.0 + 7.0 * hash(vec3(sd * 29.0, 3.0, 3.0));
        float colId = floor((vUv.x + sd * 53.0) / period);
        float lx = fract((vUv.x + sd * 53.0) / period) * period;
        float colH = hash(vec3(colId, sd * 9.0, 5.0));
        float sw = 0.95 + 0.55 * fract(colH * 7.3);
        float y0 = 4.3;
        float nF = 2.0 + floor(fract(colH * 3.9) * 6.0);
        float y1 = min(bh - 0.8, y0 + nF * floorH);
        // 登録広告の縦長枠（初期値4%。advertising/config.ts）。
        // 列の上部に縦長クリエイティブを1枚置き、下の階は従来の看板のまま
        float adVertH = min(y1 - y0, sw * 4.0);
        int adVertIdx = -1;
        if (colH < busy * 0.7 && adHash(vec2(colId * 17.31, sd * 719.0)) < AD_RATE_VERTICAL) {
          adVertIdx = adPickVertical(adHash(vec2(colId * 29.17, sd * 733.0)));
        }
        if (adVertIdx >= 0 && lx < sw && vUv.y > y1 - adVertH && vUv.y < y1) {
          // vUv.x は壁の外から見て左向きに増えるため、文字が鏡にならないよう反転する
          vec2 vp = vec2(1.0 - lx / sw, (vUv.y - (y1 - adVertH)) / max(adVertH, 0.01));
          vec3 face = adSample(adVertIdx, vp) * adBrightness(adVertIdx, windowGlow);
          float edge = max(max(step(lx, 0.05), step(sw - 0.05, lx)), max(step(vp.y, 0.012), step(0.988, vp.y)));
          face = mix(face, vec3(0.16, 0.17, 0.18), edge);
          over = mix(over, face * glow, signFade * 0.98 + (1.0 - signFade) * 0.6);
          overA = 1.0;
        } else if (colH < busy * 0.7 && lx < sw && vUv.y > y0 && vUv.y < y1) {
          float pi = floor((vUv.y - y0) / floorH);
          float py = fract((vUv.y - y0) / floorH);
          vec3 pc = adPalette(hash(vec3(pi, colId, sd * 21.0)));
          float lum = dot(pc, vec3(0.35, 0.5, 0.15));
          vec3 tcol = lum > 0.5 ? vec3(0.08) : vec3(0.97, 0.96, 0.93);
          // 1枚に縦2〜3文字
          float nC = 2.0 + step(0.5, fract(colH * pi * 1.7 + 0.3));
          float cy = (py - 0.08) / 0.84 * nC;
          vec2 lp = vec2(lx / sw, fract(cy));
          float gh = hash(vec3(floor(cy), pi + colId * 7.0, sd * 13.0));
          float txt = glyphMask(lp, gh) * step(0.0, cy) * step(cy, nC);
          vec3 face = mix(pc, tcol, txt);
          // 枠と、板の間のすき間
          float edge = max(max(step(lx, 0.05), step(sw - 0.05, lx)), max(step(py, 0.03), step(0.97, py)));
          face = mix(face, vec3(0.2, 0.2, 0.22), edge);
          over = mix(over, face * glow * (edge > 0.5 ? 0.5 : 1.0), signFade * 0.98 + (1.0 - signFade) * 0.6);
          overA = 1.0;
        }

        // (3) 壁一面の大型広告（ビル数階分。実在の作品・ロゴは使わず、色面と人物っぽい形と題字の架空の絵柄）
        if (bh > 14.0 && busy > 0.45) {
          float aU = floor((vUv.x + sd * 131.0) / 22.0);
          float ah = hash(vec3(aU, sd * 61.0, 7.0));
          if (ah < (busy - 0.42) * 1.1) {
            float ax = fract((vUv.x + sd * 131.0) / 22.0) * 22.0;
            float aw = 9.0 + 9.0 * fract(ah * 17.3);
            float ay0 = max(5.0, floorH * 2.0);
            float ay1 = min(bh - 1.2, ay0 + 9.0 + 12.0 * fract(ah * 9.1));
            if (ax > 1.5 && ax < 1.5 + aw && vUv.y > ay0 && vUv.y < ay1) {
              vec2 ap = vec2((ax - 1.5) / aw, (vUv.y - ay0) / (ay1 - ay0));
              // 登録広告の大型壁面枠（初期値5%。advertising/config.ts）。
              // 枠の縦横比で横長／正方形クリエイティブを使い分ける
              int adWallIdx = -1;
              if (adHash(vec2(aU * 13.73, sd * 811.0)) < AD_RATE_WALL) {
                float adRoll = adHash(vec2(aU * 23.41, sd * 823.0));
                adWallIdx = (aw / max(ay1 - ay0, 0.01) > 1.35) ? adPickWallLandscape(adRoll) : adPickWallSquare(adRoll);
              }
              if (adWallIdx >= 0) {
                vec3 adCol = adSample(adWallIdx, vec2(1.0 - ap.x, ap.y)) * adBrightness(adWallIdx, windowGlow);
                float frameA = max(max(step(ap.x, 0.012), step(0.988, ap.x)), max(step(ap.y, 0.012), step(0.988, ap.y)));
                adCol = mix(adCol, vec3(0.92), frameA);
                over = mix(over, adCol * glow, max(signFade, 0.7));
                overA = 1.0;
              } else {
              vec3 c1 = adPalette(fract(ah * 31.7));
              vec3 c2 = adPalette(fract(ah * 47.3));
              vec3 adCol = mix(c1, c2, smoothstep(0.1, 0.95, ap.y + 0.25 * sin(ap.x * 3.0 + ah * 9.0)));
              // 光の筋・水玉の飾り
              adCol += vec3(0.25) * (1.0 - smoothstep(0.0, 0.03, abs(fract(ap.x * 3.0 + ap.y * 1.5 + ah) - 0.5) - 0.44));
              // 人物っぽい形（頭と肩・髪のシルエット）
              float px = 0.3 + 0.4 * fract(ah * 5.9);
              vec2 hp = (ap - vec2(px, 0.62)) * vec2((ay1 - ay0) / aw, 1.0);
              float head = 1.0 - smoothstep(0.13, 0.145, length(hp * vec2(1.0, 0.85)));
              float hair = 1.0 - smoothstep(0.17, 0.185, length((hp - vec2(0.0, 0.03)) * vec2(0.9, 0.8)));
              float body = (1.0 - smoothstep(0.26, 0.28, length((ap - vec2(px, 0.2)) * vec2((ay1 - ay0) / aw * 0.9, 1.6)))) * step(ap.y, 0.42);
              vec3 hairCol = adPalette(fract(ah * 71.1)) * 0.6;
              vec3 skin = vec3(0.98, 0.86, 0.76);
              adCol = mix(adCol, hairCol, max(hair, body) * 0.95);
              adCol = mix(adCol, skin, head);
              // 目（2つの暗い点）
              float eyes = (1.0 - smoothstep(0.012, 0.02, length(hp - vec2(-0.045, 0.0)))) + (1.0 - smoothstep(0.012, 0.02, length(hp - vec2(0.045, 0.0))));
              adCol = mix(adCol, vec3(0.1, 0.15, 0.35), eyes * head);
              // 題字の帯（下部）
              float band = step(0.04, ap.y) * step(ap.y, 0.2);
              float gx = floor(ap.x * aw / 1.4);
              vec2 lp = vec2(fract(ap.x * aw / 1.4), (ap.y - 0.05) / 0.14);
              float txt = glyphMask(lp, hash(vec3(gx, aU, sd * 3.0))) * band * step(0.08, ap.x) * step(ap.x, 0.92);
              adCol = mix(adCol, vec3(0.06, 0.06, 0.08), band * 0.85);
              adCol = mix(adCol, vec3(0.98, 0.95, 0.4), txt);
              // 白い縁
              float frameA = max(max(step(ap.x, 0.012), step(0.988, ap.x)), max(step(ap.y, 0.012), step(0.988, ap.y)));
              adCol = mix(adCol, vec3(0.92), frameA);
              over = mix(over, adCol * glow, max(signFade, 0.7));
              overA = 1.0;
              }
            }
          }
        }
        col = mix(col, over, min(overA, 1.0));
      }
    } else {
      // 屋根（G6）: 材質を陸屋根防水／瓦／化粧スレート／金属に分け、
      // 実寸の手続き模様と粗さ・鏡面を出す（roofMaterial.ts）。
      // 地色は roofCol（航空写真の平均色があれば写真色へ寄せてある）。
      // 写真色がある建物は地色を上書きせず模様の明暗だけを掛けるので、
      // 色相は写真のまま模様が残る。低画質（LITE）は単色のまま
      col = roofCol * light;
      #ifndef LITE
      {
        float rRoof = hash(vec3(sd * 251.0 + sd2r, 71.0, 29.0));
        int roofKind = classifyRoof(bh, usage, bcls, bscale, pubKind, style, n.y, rRoof);
        // 模様の向き: 勾配面は軒方向と勾配を下る方向、水平面（LOD1 の箱の
        // 上面含む）は建物ごとの決定的な向き（棟の向きはデータに無いため
        // 90度単位＋僅かな揺らぎ。全棟が同じ向きにそろわないようにする）
        float slopeSin = sqrt(max(1.0 - n.y * n.y, 0.0));
        vec2 downH;
        vec2 eaveH;
        if (slopeSin > 0.08) {
          downH = normalize(n.xz);
          eaveH = vec2(-downH.y, downH.x);
        } else {
          float rAng = hash(vec3(sd * 263.0 + sd2r, 83.0, 31.0));
          float ang = floor(rAng * 4.0) * 1.5708 + (fract(rAng * 7.0) - 0.5) * 0.12;
          eaveH = vec2(cos(ang), sin(ang));
          downH = vec2(-sin(ang), cos(ang));
        }
        // 軒方向 u・勾配を下る方向 v の m 座標。v は斜面上の実距離
        // （水平距離 / cos勾配）にして、段の間隔が勾配で伸びないようにする。
        // 位相は建物ごとにずらす
        vec2 rp = vec2(dot(vLocal.xz, eaveH), dot(vLocal.xz, downH) / max(n.y, 0.55));
        rp += vec2(hash(vec3(sd * 271.0 + sd2r, 89.0, 37.0)) * 7.3,
                   hash(vec3(sd * 281.0 + sd2r, 97.0, 41.0)) * 5.1);
        float seamW = (bscale >= 2 || usage == 9 || usage == 10) ? 0.6 : 0.4;
        float periodFine;
        float periodCoarse;
        roofPeriods(roofKind, seamW, periodFine, periodCoarse);
        vec2 fwRp = fwidth(rp);
        float metersPerPixel = max(fwRp.x, fwRp.y);
        float fadeFine = roofFade(periodFine, metersPerPixel);
        float fadeCoarse = roofFade(periodCoarse, metersPerPixel);
        float roofShadeV;
        vec2 roofGrad;
        float roofRough;
        float roofSpec;
        roofPattern(roofKind, rp, fadeFine, fadeCoarse, seamW,
          sd * 23.0 + sd2r, roofShadeV, roofGrad, roofRough, roofSpec);
        float rVariant = hash(vec3(sd * 293.0 + sd2r, 101.0, 43.0));
        vec3 roofBase = vAerial.y > 0.5
          ? roofCol
          : mix(roofCol, roofPalette(roofKind, rVariant), 0.78);
        // 濡れ（雨）: 暗く沈み、粗さが下がって鏡面が強くなる
        float wet = clamp(roofWet, 0.0, 1.0);
        roofBase *= 1.0 - 0.22 * wet * (roofKind == 0 ? 0.7 : 1.0);
        roofRough *= 1.0 - 0.45 * wet;
        roofSpec *= 1.0 + 1.6 * wet;
        // 模様の高さ勾配で法線を傾け直して光を計算する（段・ハゼの陰影）
        vec3 down3 = normalize(vec3(downH.x * n.y, -slopeSin, downH.y * n.y));
        vec3 nR = normalize(n - (vec3(eaveH.x, 0.0, eaveH.y) * roofGrad.x + down3 * roofGrad.y));
        vec3 lightR = (lightColor * max(dot(nR, lightDir), 0.0) * shadowMask + ambient) * 0.34;
        col = roofBase * roofShadeV * lightR;
        vec3 hvR = normalize(lightDir + viewDir);
        float shinR = mix(90.0, 8.0, roofRough);
        col += lightColor * pow(max(dot(nR, hvR), 0.0), shinR) * roofSpec * shadowMask * 0.34;
        // 積雪（既定0。setBuildingRoofSnow で季節側が入れる）: 陸屋根に厚く、
        // 急勾配・金属では滑って薄い。模様は雪の下に沈める
        if (roofSnow > 0.001) {
          float hold = roofKind == 0 ? 1.0 : (roofKind == 1 ? 0.55 : (roofKind == 2 ? 0.7 : 0.45));
          float snowAmt = clamp(roofSnow, 0.0, 1.0) * hold
            * smoothstep(0.55, 0.95, n.y);
          col = mix(col, vec3(0.92, 0.94, 0.98) * lightR, snowAmt * 0.9);
        }
        // 陸屋根防水の面だけ: 水たまり・設備パッド・点検歩廊・排水口
        // （勾配屋根と立体駐車場デッキには出さない。実ジオメトリの屋上設備は
        // LOD1 タイル側で別途付く）
        if (roofKind == 0 && style != 15) {
          vec2 wp = vWorld.xz;
          float pond = vnoise(wp * 0.09, sd * 19.0);
          col *= 0.82 + 0.3 * pond;
          col = mix(col, col * vec3(0.7, 0.78, 0.9),
            smoothstep(0.68, 0.85, pond) * (0.35 + 0.4 * wet) * day);
          vec2 roofCell = floor(wp / 9.0);
          float roofH = hash(vec3(roofCell, sd * 191.0));
          float pad = step(0.7, roofH) * rectMask(fract(wp / 9.0), vec4(0.22, 0.78, 0.28, 0.72));
          col = mix(col, col * 1.3 + vec3(0.015), pad * texFade * 0.8);
          float walkway = max(
            1.0 - smoothstep(0.0, 0.35, abs(fract(wp.x / 18.0) - 0.5) * 18.0 - 8.4),
            1.0 - smoothstep(0.0, 0.35, abs(fract(wp.y / 18.0) - 0.5) * 18.0 - 8.4));
          col *= 1.0 - 0.16 * walkway * texFade;
          vec2 drainC = fract(wp / 13.0) - 0.5;
          float drain = (1.0 - smoothstep(0.02, 0.045, length(drainC) * 13.0))
            * step(0.55, hash(vec3(floor(wp / 13.0), sd * 193.0)));
          col *= 1.0 - 0.4 * drain * texFade;
          // 公共施設の屋上: 学校はフェンス/塔屋の影、警察・庁舎はアンテナ基部の影
          // （実ジオメトリはプレビュー props 側。ここは屋上面の情報量として描く）
          if (pubKind > 0) {
            float fenceLine = max(
              1.0 - smoothstep(0.0, 0.12, abs(fract(wp.x / 2.4) - 0.5) * 2.4 - 1.14),
              1.0 - smoothstep(0.0, 0.12, abs(fract(wp.y / 2.4) - 0.5) * 2.4 - 1.14));
            if (publicIsSchool(pubKind)) col *= 1.0 - 0.16 * fenceLine * texFade;
            if (pubKind == 11 || pubKind == 13 || pubKind == 14 || pubKind == 15) {
              float antBase = 1.0 - smoothstep(0.4, 0.7, length(fract(wp / 17.0) - 0.5) * 17.0);
              col = mix(col, col * 0.55, antBase * texFade);
            }
          }
        }
      }
      #endif
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #ifdef USE_FOG
    // 描画半径の縁: タイルの出現・消失が跳ばないよう、霧そのものより
    // 手前から霧色へ溶かす。昼の低〜中画質では半径の縁でも霧が
    // 5〜37%しかかからず、そのままでは建物が突然現れて見えるため。
    // 終端では霧色そのものになるので、後段の fog_fragment とも連続する
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor,
      smoothstep(edgeFade.x, edgeFade.y, vFogDepth));
    #endif
    #include <fog_fragment>
  }
`

/** 時刻に合わせて、光と窓の明かりを変える */
export function applySkyToBuildings(mat: THREE.ShaderMaterial, sky: SkyState): void {
  const u = mat.uniforms
  u.lightDir.value.copy(sky.lightDir)
  u.lightColor.value.copy(sky.lightColor).multiplyScalar(sky.lightIntensity)
  u.hemiSky.value.copy(sky.hemiSky).multiplyScalar(sky.hemiIntensity)
  u.hemiGround.value.copy(sky.hemiGround).multiplyScalar(sky.hemiIntensity)
  // 夜は3割ほどの窓に明かり、昼はまばらで暗め。
  // Muse35: 駆動を night（太陽高度-1〜-9度）から cityLights（+2〜-4度）へ
  // 前倒しし、街灯が点く頃から窓も点き始めて夕暮れの段差をなくす。
  // 昼の窓明かりは0.25→0.18へ沈め、夜の上限（litRatio0.34/windowGlow1.0）は
  // 従来とほぼ同じに保つ。曇天の上乗せは Game 側がこの後に足す（従来どおり）。
  // あわせて店看板・建物名看板と共有する発光度（nightEmission.ts）を更新する
  u.litRatio.value = buildingLitRatio(sky.cityLights)
  u.windowGlow.value = buildingWindowGlow(sky.cityLights)
  setNightEmissionFromSky(sky)
  u.hour.value = sky.hour
  u.day.value = sky.day
  u.skyColor.value.copy(sky.horizon)
  // 屋根の濡れ（G6。雨で暗く・鏡面が強くなる）
  if (u.roofWet) u.roofWet.value = sky.rain
}

export function createBuildingMaterial(
  terrainUniforms?: Record<string, THREE.IUniform>,
  lite = false,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      THREE.UniformsLib.lights,
      {
        lightDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
        lightColor: { value: new THREE.Color(0.3, 0.33, 0.45) },
        hemiSky: { value: new THREE.Color(0.26, 0.31, 0.48) },
        hemiGround: { value: new THREE.Color(0.12, 0.09, 0.06) },
        litRatio: { value: 0.32 },
        windowGlow: { value: 1 },
        hour: { value: 17 },
        day: { value: 0 },
        skyColor: { value: new THREE.Color(0.5, 0.6, 0.75) },
        shadowRadiusM: { value: 240 },
        edgeFade: { value: new THREE.Vector2(1e7, 1e7 + 1) },
        tint: { value: new THREE.Color(1, 1, 1) },
        // 屋根の濡れ・積雪（G6。roofMaterial.ts。積雪は既定0）
        roofWet: { value: 0 },
        roofSnow: { value: 0 },
        // にぎやかさ（setBuildingBustle で差し替える。既定はどこでも 0）
        bustleMap: { value: emptyBustle() },
        bustleOrigin: { value: new THREE.Vector2(0, 0) },
        bustleSize: { value: new THREE.Vector2(1, 1) },
      },
    ]),
    vertexShader,
    fragmentShader: fragmentShader.replace(
      '// __ADVERTISING_GLSL__',
      advertisingGlsl(getSharedAdAtlas().layout),
    ),
    fog: true,
    // 影マップのサンプリング（shadowmap チャンク）にライトのユニフォームが要る
    lights: true,
    defines: lite ? { LITE: 1 } : {},
    // LOD2 の面は向きがそろっていないことがあるので、両面を描く。
    // 低画質はLOD2を使わないので表だけ描いて裏面の描画を省く
    side: lite ? THREE.FrontSide : THREE.DoubleSide,
  })
  Object.assign(mat.uniforms, terrainUniforms ?? dummyTerrainUniforms())
  Object.assign(mat.uniforms, adAtlasUniforms())
  return mat
}

let emptyBustleTex: THREE.DataTexture | null = null
function emptyBustle(): THREE.DataTexture {
  if (!emptyBustleTex) {
    emptyBustleTex = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat)
    emptyBustleTex.needsUpdate = true
  }
  return emptyBustleTex
}

/**
 * 屋根の積雪量 0〜1（G6）。天候側に積雪の既存フックが無いため入口だけ用意し、
 * 既定は 0（見た目は変わらない）。季節システムが接続したらここへ渡す。
 */
export function setBuildingRoofSnow(mat: THREE.ShaderMaterial, snow01: number): void {
  if (mat.uniforms.roofSnow) {
    mat.uniforms.roofSnow.value = Math.min(1, Math.max(0, Number.isFinite(snow01) ? snow01 : 0))
  }
}

/** 影カメラの半径（画質の shadowRadius）を建物シェーダーに渡す（影の縁を薄める距離） */
export function setBuildingShadowRadius(mat: THREE.ShaderMaterial, radius: number): void {
  mat.uniforms.shadowRadiusM.value = radius
}

/**
 * 描画半径 radius に対する遠端フェードの開始・終了距離（m）。
 * 終了は半径ちょうど（タイルは最近点が半径未満で現れるため、現れた
 * 瞬間の建物は霧色そのもので、近づくにつれて姿を現す。保持
 * ヒステリシスで残る分も霧色のまま消える）。幅は半径の3割
 * （120〜700m）で、遠景のスカイラインが霧へ溶ける帯になる。
 * radius が無効（0以下）ならフェード自体を無効化する。
 */
export function buildingEdgeFadeRange(radius: number): { start: number; end: number } {
  if (!Number.isFinite(radius) || radius <= 0) return { start: 1e7, end: 1e7 + 1 }
  const width = Math.min(700, Math.max(120, radius * 0.3))
  return { start: radius - width, end: radius }
}

/** 建物の描画半径をシェーダーに渡し、遠端を霧色へ溶かす（Buildings.update から） */
export function setBuildingEdgeFade(mat: THREE.ShaderMaterial, radius: number): void {
  const { start, end } = buildingEdgeFadeRange(radius)
  ;(mat.uniforms.edgeFade.value as THREE.Vector2).set(start, end)
}

/** 街のにぎやかさ（Bustle.ts の格子）を建物シェーダーに渡す */
export function setBuildingBustle(
  mat: THREE.ShaderMaterial,
  tex: THREE.Texture,
  originX: number,
  originZ: number,
  sizeX: number,
  sizeZ: number,
): void {
  mat.uniforms.bustleMap.value = tex
  mat.uniforms.bustleOrigin.value.set(originX, originZ)
  mat.uniforms.bustleSize.value.set(sizeX, sizeZ)
}

/** 地形データがないとき用（どこでも標高0） */
export function dummyTerrainUniforms(): Record<string, THREE.IUniform> {
  const tex = new THREE.DataTexture(new Uint8Array([5]), 1, 1, THREE.RedFormat)
  tex.needsUpdate = true
  return {
    terrainMap: { value: tex },
    terrainOrigin: { value: new THREE.Vector2(-1e7, -1e7) },
    terrainSize: { value: new THREE.Vector2(1, 1) },
    terrainBase: { value: -2 },
    terrainScale: { value: 102 },
  }
}

/**
 * 標準マテリアル（単色表示・影用）にも、建物シェーダーと同じ地形の持ち上げを足す。
 */
export function applyTerrainDisplacement(
  mat: THREE.Material,
  terrainUniforms?: Record<string, THREE.IUniform>,
): void {
  const uniforms = terrainUniforms ?? dummyTerrainUniforms()
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_GLSL}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         transformed.y += terrainHeight((modelMatrix * vec4(position, 1.0)).xz) - 0.3;`,
      )
  }
}
