/**
 * ランドマーク登録簿。
 *
 * 新しいランドマークは、この配列に1行足すだけで追加できる。
 * 形は型（type）ごとの手続き生成器（Landmarks.ts）が作り、色・高さ・向きなどの
 * パラメータで調整する。建物の形は PLATEAU の実形状が既にあるもの
 * （東京タワー・都庁は LOD2 に形が入っている）も、通常の建物描画と二重に
 * ならないよう hide の楕円内にある PLATEAU の三角形・建物を描かない
 * （buildingGeometry.ts がこの登録簿を見て除外する）。
 *
 * 場所は緯度経度で登録する（ゲーム内座標への変換は geo.ts と同じ式）。
 * hide は中心からの楕円半径（m）。省略すると PLATEAU 側はそのまま残る
 * （レインボーブリッジのように道路の上に付属物だけ足す場合）。
 *
 * 座標は概ねでよい。実際に置く場所・向き・形は、tools/plateau/landmark-fit.ts が
 * 建物の足元と道路に合わせて決めた landmarkFit.ts を使う（道路にはみ出さないように）。
 * 行を足したり変えたりしたら `npm run data:landmarks` で作り直すこと
 * （載っていない名前は、登録した座標と hide のまま置かれる）。
 */
import { lonLatToLocal } from '@shutoko/shared'
import { LANDMARK_FIT, LARGE_FIT, type LandmarkFit } from './landmarkFit.ts'
import type { HeroJctParams, HeroJctSite } from './heroJct.ts'

export type LandmarkType =
  | 'tower' // 鉄骨格子の塔（東京タワー）
  | 'skytree' // 白い格子の塔＋展望台（東京スカイツリー）
  | 'station' // 赤レンガ駅舎＋ドーム屋根（東京駅）
  | 'bridge' // 吊り橋の主塔・ケーブル（レインボーブリッジ。橋桁は道路データのまま）
  | 'diet' // 石造りの官公庁＋中央塔（国会議事堂）
  | 'dome' // 白い膜屋根のドーム（東京ドーム）
  | 'twin-tower' // 双子の高層庁舎（都庁）
  | 'castle' // 石垣＋白壁の櫓（皇居・二重橋付近）
  | 'generic' // 汎用（色・高さ・看板文字だけ差し替え。駅舎・ビル・美術館・大学・区役所・商業施設）
  | 'stadium' // 競技場・ドーム球場（楕円のすり鉢＋屋根リング）
  | 'shrine' // 神社仏閣（鳥居＋本殿）
  | 'jct' // ヒーローJCT（K3。専用形状は作らず、道路側の生成パラメータを半径内で上書きする。heroJct.ts）

export interface Landmark {
  /** 表示名（README・確認用） */
  name: string
  type: LandmarkType
  lat: number
  lon: number
  /** 高さ（m）。型ごとの既定値がある場合は省略可 */
  height?: number
  /** 向き（度。北を0として時計回り。建物の長辺の向きなど） */
  rotation?: number
  /** 主な色（型ごとに意味が違う。省略時は実物の色） */
  color?: string
  /** 夜間照明の色 */
  nightColor?: string
  /** PLATEAU の建物を隠す楕円半径 [東西, 南北]（m） */
  hide?: [number, number]
  /** 橋型: 反対側の端の緯度経度と橋桁の高さ */
  bridge?: { lat2: number; lon2: number; deckY: number }
  /** JCT型: 半径内の橋脚・桁・遮音壁・案内標識の上書きパラメータ（heroJct.ts） */
  jct?: HeroJctParams
}

export const LANDMARKS: Landmark[] = [
  // 東京タワー（333m。PLATEAU LOD2 に形はあるが単色なので格子で作り直す）
  { name: '東京タワー', type: 'tower', lat: 35.6586, lon: 139.7454, height: 333, hide: [55, 55], nightColor: '#ff9a3c' },
  // 東京スカイツリー（634m。PLATEAU には塔自体が入っていない）
  { name: '東京スカイツリー', type: 'skytree', lat: 35.7101, lon: 139.8107, height: 634, hide: [45, 45], nightColor: '#bcd8ff' },
  // 東京駅丸の内駅舎（長辺約335mが南北。ドームは中央と両端）
  { name: '東京駅', type: 'station', lat: 35.6812, lon: 139.766, height: 30, hide: [55, 185] },
  // レインボーブリッジ（橋桁は首都高11号台場線の道路データ。主塔とケーブルだけ足す）
  {
    name: 'レインボーブリッジ',
    type: 'bridge',
    lat: 35.6379,
    lon: 139.7592,
    height: 126,
    bridge: { lat2: 35.6349, lon2: 139.7687, deckY: 52 },
    nightColor: '#ffd9a0',
  },
  // 国会議事堂（中央塔65m）
  { name: '国会議事堂', type: 'diet', lat: 35.6759, lon: 139.7446, height: 65, hide: [105, 70] },
  // 東京ドーム（PLATEAU の豆腐を膜屋根に差し替える）
  { name: '東京ドーム', type: 'dome', lat: 35.7056, lon: 139.7519, height: 56, hide: [105, 105] },
  // 東京都庁第一本庁舎（243m。PLATEAU LOD2 の形を双子塔で作り直す）
  { name: '東京都庁', type: 'twin-tower', lat: 35.6896, lon: 139.6922, height: 243, hide: [75, 75], nightColor: '#cfe4ff' },
  // 皇居（二重橋付近の石垣と櫓。敷地全体ではなく代表部だけ）
  { name: '皇居（伏見櫓）', type: 'castle', lat: 35.6805, lon: 139.7565, height: 22, rotation: 20 },
  // 横浜港北JCT（K3 ヒーローJCT第1号。第三京浜・港北ICと同位置で、
  // 首都高神奈川7号横浜北線・横浜北西線との接続部。多層ランプ・太い橋脚・
  // 緑看板という性格を、形状の分岐ではなく生成パラメータで寄せる。
  // 座標は K13 固定点の概算 35.5174, 139.5924（±300m級・未照合）のため
  // 半径は誤差を飲み込む450m。hide は付けない（PLATEAU の建物は残し、
  // 構造物の建物化除外は roadStructuresData.ts の既存仕組みに任せる）。
  // 収録範囲 metro-expanded（横浜市を含む）の内側だが、この付近の
  // 道路・建物タイルの生成・配信は未確認）
  {
    name: '横浜港北JCT', type: 'jct', lat: 35.5174, lon: 139.5924, height: 28,
    jct: {
      radius: 450, coreRadius: 260,
      pierStep: 18, pierKinds: ['twin', 't'], pierScale: 1.3,
      girderKind: 'box', girderDepthScale: 1.22,
      barrier: { sectionLength: 48, coverage: 0.9, kind: 'metal' },
      guideSignUpstreamM: 8,
    },
  },
  // ---- 都区内全域のランドマーク（将来の23区全域データ取得に備えて先行登録。
  // 現在のデータ範囲外のものは、データが来たら効く。座標は既存データ
  // （建物名・施設・店・駅）との照合、範囲外は概ねの位置） ----
  { name: '新宿駅', type: 'generic', lat: 35.699, lon: 139.708, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '渋谷駅', type: 'generic', lat: 35.6554, lon: 139.7039, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '池袋駅', type: 'generic', lat: 35.7412, lon: 139.7168, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '上野駅', type: 'generic', lat: 35.7112, lon: 139.7775, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '品川駅', type: 'generic', lat: 35.6223, lon: 139.7393, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '秋葉原駅', type: 'generic', lat: 35.6985, lon: 139.7735, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '有楽町駅', type: 'generic', lat: 35.6748, lon: 139.7631, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '浜松町駅', type: 'generic', lat: 35.6556, lon: 139.7572, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '神田駅', type: 'generic', lat: 35.6919, lon: 139.7714, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '御茶ノ水駅', type: 'generic', lat: 35.6997, lon: 139.7647, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '四ツ谷駅', type: 'generic', lat: 35.686, lon: 139.7306, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '飯田橋駅', type: 'generic', lat: 35.7006, lon: 139.7439, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '両国駅', type: 'generic', lat: 35.696, lon: 139.7931, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '錦糸町駅', type: 'generic', lat: 35.6983, lon: 139.8151, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '北千住駅', type: 'generic', lat: 35.7492, lon: 139.8049, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '日暮里駅', type: 'generic', lat: 35.7284, lon: 139.7714, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '田端駅', type: 'generic', lat: 35.738, lon: 139.761, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '巣鴨駅', type: 'generic', lat: 35.7328, lon: 139.739, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '高田馬場駅', type: 'generic', lat: 35.7127, lon: 139.7039, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '代々木駅', type: 'generic', lat: 35.684, lon: 139.7021, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '原宿駅', type: 'generic', lat: 35.6705, lon: 139.7025, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '恵比寿駅', type: 'generic', lat: 35.6466, lon: 139.7101, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '目黒駅', type: 'generic', lat: 35.6443, lon: 139.6991, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '五反田駅', type: 'generic', lat: 35.6258, lon: 139.7239, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '大崎駅', type: 'generic', lat: 35.6195, lon: 139.7294, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '大井町駅', type: 'generic', lat: 35.6063, lon: 139.7348, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '大森駅', type: 'generic', lat: 35.588, lon: 139.728, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '蒲田駅', type: 'generic', lat: 35.562, lon: 139.716, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '中野駅', type: 'generic', lat: 35.7053, lon: 139.6649, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '荻窪駅', type: 'generic', lat: 35.704, lon: 139.62, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '吉祥寺駅', type: 'generic', lat: 35.7031, lon: 139.5797, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '三鷹駅', type: 'generic', lat: 35.7024, lon: 139.5607, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '自由が丘駅', type: 'generic', lat: 35.6075, lon: 139.6688, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '二子玉川駅', type: 'generic', lat: 35.612, lon: 139.627, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '下北沢駅', type: 'generic', lat: 35.6613, lon: 139.667, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '赤羽駅', type: 'generic', lat: 35.778, lon: 139.721, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '王子駅', type: 'generic', lat: 35.7527, lon: 139.7383, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '亀有駅', type: 'generic', lat: 35.764, lon: 139.848, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '金町駅', type: 'generic', lat: 35.764, lon: 139.871, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '小岩駅', type: 'generic', lat: 35.734, lon: 139.879, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '新小岩駅', type: 'generic', lat: 35.722, lon: 139.858, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '亀戸駅', type: 'generic', lat: 35.6973, lon: 139.8297, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '押上駅', type: 'generic', lat: 35.7108, lon: 139.8131, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '浅草駅', type: 'generic', lat: 35.711, lon: 139.798, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '門前仲町駅', type: 'generic', lat: 35.672, lon: 139.796, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '豊洲駅', type: 'generic', lat: 35.6547, lon: 139.7972, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '新木場駅', type: 'generic', lat: 35.6461, lon: 139.8273, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '葛西駅', type: 'generic', lat: 35.663, lon: 139.874, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '羽田空港第1ターミナル', type: 'generic', lat: 35.5494, lon: 139.7798, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '羽田空港第2ターミナル', type: 'generic', lat: 35.5508, lon: 139.786, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: '羽田空港第3ターミナル', type: 'generic', lat: 35.5449, lon: 139.768, height: 25, hide: [70, 40], color: '#8a7f70' },
  { name: 'サンシャイン60', type: 'generic', lat: 35.7297, lon: 139.7158, height: 240, hide: [45, 45], color: '#9db4c6' },
  { name: '六本木ヒルズ森タワー', type: 'generic', lat: 35.6605, lon: 139.7293, height: 238, hide: [45, 45], color: '#9db4c6' },
  { name: '東京ミッドタウン', type: 'generic', lat: 35.6793, lon: 139.7691, height: 248, hide: [45, 45], color: '#9db4c6' },
  { name: '麻布台ヒルズ森JPタワー', type: 'generic', lat: 35.6609, lon: 139.7407, height: 330, hide: [45, 45], color: '#9db4c6' },
  { name: '虎ノ門ヒルズ森タワー', type: 'generic', lat: 35.6668, lon: 139.7491, height: 247, hide: [45, 45], color: '#9db4c6' },
  { name: '渋谷スクランブルスクエア', type: 'generic', lat: 35.6584, lon: 139.7022, height: 230, hide: [45, 45], color: '#9db4c6' },
  { name: '渋谷ヒカリエ', type: 'generic', lat: 35.6591, lon: 139.7038, height: 183, hide: [45, 45], color: '#9db4c6' },
  { name: '丸ビル', type: 'generic', lat: 35.6503, lon: 139.7586, height: 177, hide: [45, 45], color: '#9db4c6' },
  { name: '新丸ビル', type: 'generic', lat: 35.6825, lon: 139.7646, height: 198, hide: [45, 45], color: '#9db4c6' },
  { name: 'JPタワー', type: 'generic', lat: 35.6798, lon: 139.7648, height: 200, hide: [45, 45], color: '#9db4c6' },
  { name: '東京国際フォーラム', type: 'generic', lat: 35.6768, lon: 139.7636, height: 60, hide: [45, 45], color: '#9db4c6' },
  { name: '恵比寿ガーデンプレイスタワー', type: 'generic', lat: 35.6466, lon: 139.7101, height: 167, hide: [45, 45], color: '#9db4c6' },
  { name: '晴海トリトンスクエア', type: 'generic', lat: 35.6568, lon: 139.783, height: 195, hide: [45, 45], color: '#9db4c6' },
  { name: 'フジテレビ本社', type: 'generic', lat: 35.6659, lon: 139.6713, height: 123, hide: [45, 45], color: '#9db4c6' },
  { name: '東京ビッグサイト', type: 'generic', lat: 35.6302, lon: 139.7914, height: 58, hide: [45, 45], color: '#9db4c6' },
  { name: '大手町プレイス', type: 'generic', lat: 35.6868, lon: 139.7672, height: 200, hide: [45, 45], color: '#9db4c6' },
  { name: '日本橋三井タワー', type: 'generic', lat: 35.6869, lon: 139.7731, height: 194, hide: [45, 45], color: '#9db4c6' },
  { name: '銀座シックス', type: 'generic', lat: 35.669, lon: 139.764, height: 56, hide: [45, 45], color: '#9db4c6' },
  { name: '歌舞伎座', type: 'generic', lat: 35.6697, lon: 139.768, height: 43, hide: [45, 45], color: '#9db4c6' },
  { name: '帝国ホテル', type: 'generic', lat: 35.6723, lon: 139.7583, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: 'パレスホテル東京', type: 'generic', lat: 35.6522, lon: 139.7189, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: 'ホテルオークラ', type: 'generic', lat: 35.6809, lon: 139.7659, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '品川プリンスホテル', type: 'generic', lat: 35.6917, lon: 139.7297, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '高輪プリンスホテル', type: 'generic', lat: 35.6917, lon: 139.7297, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: 'ザ・プリンスパークタワー東京', type: 'generic', lat: 35.6917, lon: 139.7297, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '東京芸術劇場', type: 'generic', lat: 35.7297, lon: 139.708, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '新宿東宝ビル', type: 'generic', lat: 35.6954, lon: 139.702, height: 130, hide: [45, 45], color: '#9db4c6' },
  { name: 'バスタ新宿', type: 'generic', lat: 35.688, lon: 139.7, height: 40, hide: [45, 45], color: '#9db4c6' },
  { name: '渋谷109', type: 'generic', lat: 35.659, lon: 139.698, height: 40, hide: [45, 45], color: '#9db4c6' },
  { name: '表参道ヒルズ', type: 'generic', lat: 35.6673, lon: 139.7087, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: 'ラフォーレ原宿', type: 'generic', lat: 35.6691, lon: 139.7054, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '代官山蔦屋書店', type: 'generic', lat: 35.6694, lon: 139.7642, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: 'ダイバーシティ東京プラザ', type: 'generic', lat: 35.6252, lon: 139.7754, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: 'ららぽーと豊洲', type: 'generic', lat: 35.6546, lon: 139.7939, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '有明ガーデン', type: 'generic', lat: 35.6384, lon: 139.7929, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '東京ソラマチ', type: 'generic', lat: 35.7102, lon: 139.8114, height: 160, hide: [45, 45], color: '#9db4c6' },
  { name: '浅草ビューホテル', type: 'generic', lat: 35.712, lon: 139.79, height: 90, hide: [45, 45], color: '#9db4c6' },
  { name: '中野サンプラザ', type: 'generic', lat: 35.7076, lon: 139.6647, height: 92, hide: [45, 45], color: '#9db4c6' },
  { name: '中野ブロードウェイ', type: 'generic', lat: 35.7092, lon: 139.6657, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '玉川高島屋', type: 'generic', lat: 35.6879, lon: 139.7021, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '二子玉川ライズ', type: 'generic', lat: 35.686, lon: 139.8055, height: 80, hide: [45, 45], color: '#9db4c6' },
  { name: '東京国立博物館', type: 'generic', lat: 35.719, lon: 139.776, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '国立西洋美術館', type: 'generic', lat: 35.715, lon: 139.776, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '東京都美術館', type: 'generic', lat: 35.7173, lon: 139.7732, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '国立科学博物館', type: 'generic', lat: 35.6361, lon: 139.7215, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '東京文化会館', type: 'generic', lat: 35.714, lon: 139.776, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '上野動物園', type: 'generic', lat: 35.7159, lon: 139.7729, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '江戸東京博物館', type: 'generic', lat: 35.6964, lon: 139.7961, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'すみだ水族館', type: 'generic', lat: 35.71, lon: 139.81, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'すみだ北斎美術館', type: 'generic', lat: 35.6963, lon: 139.8005, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '国立新美術館', type: 'generic', lat: 35.6652, lon: 139.7264, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'サントリー美術館', type: 'generic', lat: 35.666, lon: 139.73, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '森美術館', type: 'generic', lat: 35.66, lon: 139.729, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '根津美術館', type: 'generic', lat: 35.6622, lon: 139.7174, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '山種美術館', type: 'generic', lat: 35.65, lon: 139.716, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '東京都庭園美術館', type: 'generic', lat: 35.6369, lon: 139.719, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '東京都写真美術館', type: 'generic', lat: 35.642, lon: 139.713, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '東京都現代美術館', type: 'generic', lat: 35.68, lon: 139.808, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '世田谷美術館', type: 'generic', lat: 35.63, lon: 139.633, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '目黒区美術館', type: 'generic', lat: 35.636, lon: 139.705, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '渋谷区立松濤美術館', type: 'generic', lat: 35.6587, lon: 139.6918, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '三井記念美術館', type: 'generic', lat: 35.687, lon: 139.772, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '出光美術館', type: 'generic', lat: 35.675, lon: 139.763, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '静嘉堂文庫美術館', type: 'generic', lat: 35.627, lon: 139.613, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '五島美術館', type: 'generic', lat: 35.608, lon: 139.63, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '練馬区立美術館', type: 'generic', lat: 35.741, lon: 139.638, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'ちひろ美術館・東京', type: 'generic', lat: 35.722, lon: 139.626, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '日本科学未来館', type: 'generic', lat: 35.6192, lon: 139.7767, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '科学技術館', type: 'generic', lat: 35.6916, lon: 139.7531, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '東京国立近代美術館', type: 'generic', lat: 35.6905, lon: 139.7546, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '国立国会図書館', type: 'generic', lat: 35.6786, lon: 139.7443, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '印刷博物館', type: 'generic', lat: 35.713, lon: 139.752, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '紙の博物館', type: 'generic', lat: 35.7499, lon: 139.7387, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'たばこと塩の博物館', type: 'generic', lat: 35.7058, lon: 139.8085, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '江戸東京たてもの園', type: 'generic', lat: 35.7159, lon: 139.513, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '葛西臨海水族園', type: 'generic', lat: 35.641, lon: 139.861, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'しながわ水族館', type: 'generic', lat: 35.588, lon: 139.738, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '旧岩崎邸庭園', type: 'generic', lat: 35.709, lon: 139.771, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '聖徳記念絵画館', type: 'generic', lat: 35.6788, lon: 139.7176, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '迎賓館赤坂離宮', type: 'generic', lat: 35.683, lon: 139.7288, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '赤坂サカス', type: 'generic', lat: 35.672, lon: 139.736, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'TBS放送センター', type: 'generic', lat: 35.672, lon: 139.737, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: 'NHKホール', type: 'generic', lat: 35.6666, lon: 139.697, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '渋谷公会堂', type: 'generic', lat: 35.6641, lon: 139.6985, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '浅草公会堂', type: 'generic', lat: 35.7126, lon: 139.7953, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '新橋演舞場', type: 'generic', lat: 35.6669, lon: 139.767, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '国立劇場', type: 'generic', lat: 35.6815, lon: 139.7433, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '日本武道館', type: 'generic', lat: 35.6934, lon: 139.7499, height: 42, hide: [45, 35], color: '#d9d2c0' },
  { name: '両国国技館', type: 'generic', lat: 35.6969, lon: 139.7935, height: 47, hide: [45, 35], color: '#d9d2c0' },
  { name: '後楽園ホール', type: 'generic', lat: 35.7043, lon: 139.7521, height: 25, hide: [45, 35], color: '#d9d2c0' },
  { name: '浅草寺', type: 'shrine', lat: 35.7158, lon: 139.7966, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '浅草神社', type: 'shrine', lat: 35.715, lon: 139.797, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '築地本願寺', type: 'shrine', lat: 35.666, lon: 139.772, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '上野東照宮', type: 'shrine', lat: 35.7154, lon: 139.7706, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '湯島天満宮', type: 'shrine', lat: 35.708, lon: 139.768, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '神田明神', type: 'shrine', lat: 35.7023, lon: 139.7678, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '湯島聖堂', type: 'shrine', lat: 35.7, lon: 139.766, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '根津神社', type: 'shrine', lat: 35.7191, lon: 139.7613, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '王子神社', type: 'shrine', lat: 35.7532, lon: 139.7359, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '雑司が谷鬼子母神', type: 'shrine', lat: 35.722, lon: 139.72, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '花園神社', type: 'shrine', lat: 35.6938, lon: 139.7052, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '明治神宮', type: 'shrine', lat: 35.676, lon: 139.7032, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '代々木八幡宮', type: 'shrine', lat: 35.684, lon: 139.7021, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '日枝神社', type: 'shrine', lat: 35.675, lon: 139.739, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '豊川稲荷東京別院', type: 'shrine', lat: 35.6765, lon: 139.7328, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '靖国神社', type: 'shrine', lat: 35.694, lon: 139.743, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '愛宕神社', type: 'shrine', lat: 35.665, lon: 139.748, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '増上寺', type: 'shrine', lat: 35.6567, lon: 139.7486, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '泉岳寺', type: 'shrine', lat: 35.6399, lon: 139.7403, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '品川神社', type: 'shrine', lat: 35.619, lon: 139.741, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '荏原神社', type: 'shrine', lat: 35.618, lon: 139.74, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '池上本門寺', type: 'shrine', lat: 35.578, lon: 139.705, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '柴又帝釈天', type: 'shrine', lat: 35.7596, lon: 139.877, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '西新井大師', type: 'shrine', lat: 35.781, lon: 139.782, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '深川不動堂', type: 'shrine', lat: 35.7054, lon: 139.8196, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '富岡八幡宮', type: 'shrine', lat: 35.672, lon: 139.8, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '佃島住吉神社', type: 'shrine', lat: 35.664, lon: 139.784, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '神楽坂毘沙門天善國寺', type: 'shrine', lat: 35.701, lon: 139.738, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '大宮八幡宮', type: 'shrine', lat: 35.675, lon: 139.641, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '新井薬師', type: 'shrine', lat: 35.7157, lon: 139.6726, height: 18, hide: [28, 28], color: '#c8402a' },
  { name: '国立競技場', type: 'stadium', lat: 35.6806, lon: 139.712, height: 47, hide: [110, 90], color: '#e8ecf2' },
  { name: '明治神宮野球場', type: 'stadium', lat: 35.674, lon: 139.717, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '秩父宮ラグビー場', type: 'stadium', lat: 35.672, lon: 139.718, height: 25, hide: [110, 90], color: '#e8ecf2' },
  { name: '東京体育館', type: 'stadium', lat: 35.6798, lon: 139.7125, height: 40, hide: [110, 90], color: '#e8ecf2' },
  { name: '味の素スタジアム', type: 'stadium', lat: 35.6643, lon: 139.5272, height: 52, hide: [110, 90], color: '#e8ecf2' },
  { name: '武蔵野の森総合スポーツプラザ', type: 'stadium', lat: 35.669, lon: 139.5297, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '有明アリーナ', type: 'stadium', lat: 35.6434, lon: 139.7944, height: 36, hide: [110, 90], color: '#e8ecf2' },
  { name: '東京ガーデンシアター', type: 'stadium', lat: 35.6377, lon: 139.792, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '駒沢オリンピック公園', type: 'stadium', lat: 35.7173, lon: 139.7639, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '大井競馬場', type: 'stadium', lat: 35.5951, lon: 139.747, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '東京アクアティクスセンター', type: 'stadium', lat: 35.6514, lon: 139.8151, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '海の森水上競技場', type: 'stadium', lat: 35.618, lon: 139.823, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '葛西臨海公園', type: 'stadium', lat: 35.6404, lon: 139.8622, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '水元公園', type: 'stadium', lat: 35.783, lon: 139.868, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '石神井公園', type: 'stadium', lat: 35.741, lon: 139.604, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '光が丘公園', type: 'stadium', lat: 35.762, lon: 139.624, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '舎人公園', type: 'stadium', lat: 35.808, lon: 139.756, height: 35, hide: [110, 90], color: '#e8ecf2' },
  { name: '東京大学本郷キャンパス', type: 'generic', lat: 35.7117, lon: 139.7634, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京大学駒場キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '早稲田大学早稲田キャンパス', type: 'generic', lat: 35.7097, lon: 139.719, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '慶應義塾大学三田キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '明治大学駿河台キャンパス', type: 'generic', lat: 35.6982, lon: 139.7611, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '明治大学和泉キャンパス', type: 'generic', lat: 35.6982, lon: 139.7611, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '青山学院大学青山キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '上智大学四ツ谷キャンパス', type: 'generic', lat: 35.686, lon: 139.7306, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '法政大学市ヶ谷キャンパス', type: 'generic', lat: 35.6951, lon: 139.738, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '中央大学後楽園キャンパス', type: 'generic', lat: 35.7073, lon: 139.7512, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '日本大学理工学部', type: 'generic', lat: 35.6675, lon: 139.7189, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '立教大学池袋キャンパス', type: 'generic', lat: 35.7305, lon: 139.7029, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '学習院大学目白キャンパス', type: 'generic', lat: 35.7188, lon: 139.7096, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東洋大学白山キャンパス', type: 'generic', lat: 35.7234, lon: 139.7506, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '駒澤大学駒沢キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '国士舘大学世田谷キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京農業大学世田谷キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '成城大学', type: 'generic', lat: 35.641, lon: 139.599, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京都市大学世田谷キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '武蔵大学江古田キャンパス', type: 'generic', lat: 35.7376, lon: 139.6728, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '大東文化大学板橋キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '帝京大学板橋キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '順天堂大学本郷キャンパス', type: 'generic', lat: 35.7031, lon: 139.7623, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京科学大学大岡山キャンパス', type: 'generic', lat: 35.6074, lon: 139.6857, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '一橋大学国立キャンパス', type: 'generic', lat: 35.693, lon: 139.443, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京外国語大学府中キャンパス', type: 'generic', lat: 35.677, lon: 139.521, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '電気通信大学調布キャンパス', type: 'generic', lat: 35.656, lon: 139.543, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京都立大学南大沢キャンパス', type: 'generic', lat: 35.617, lon: 139.378, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '東京芸術大学上野キャンパス', type: 'generic', lat: 35.6965, lon: 139.756, height: 30, hide: [80, 60], color: '#b09a7a' },
  { name: '千代田区役所', type: 'generic', lat: 35.6942, lon: 139.7536, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '中央区役所', type: 'generic', lat: 35.6706, lon: 139.772, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '港区役所', type: 'generic', lat: 35.658, lon: 139.7516, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '新宿区役所', type: 'generic', lat: 35.6939, lon: 139.7034, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '文京区役所', type: 'generic', lat: 35.708, lon: 139.7523, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '台東区役所', type: 'generic', lat: 35.7126, lon: 139.7798, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '墨田区役所', type: 'generic', lat: 35.7107, lon: 139.8014, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '江東区役所', type: 'generic', lat: 35.6727, lon: 139.8171, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '品川区役所', type: 'generic', lat: 35.6092, lon: 139.7302, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '目黒区役所', type: 'generic', lat: 35.6414, lon: 139.6983, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '大田区役所', type: 'generic', lat: 35.605, lon: 139.6894, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '世田谷区役所', type: 'generic', lat: 35.6622, lon: 139.6698, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '渋谷区役所', type: 'generic', lat: 35.6637, lon: 139.6977, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '中野区役所', type: 'generic', lat: 35.7089, lon: 139.6629, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '杉並区役所', type: 'generic', lat: 35.699, lon: 139.636, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '豊島区役所', type: 'generic', lat: 35.7261, lon: 139.7167, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '北区役所', type: 'generic', lat: 35.7529, lon: 139.7342, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '荒川区役所', type: 'generic', lat: 35.7361, lon: 139.7834, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '板橋区役所', type: 'generic', lat: 35.751, lon: 139.7093, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '練馬区役所', type: 'generic', lat: 35.736, lon: 139.652, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '足立区役所', type: 'generic', lat: 35.775, lon: 139.805, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '葛飾区役所', type: 'generic', lat: 35.743, lon: 139.847, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '江戸川区役所', type: 'generic', lat: 35.706, lon: 139.868, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '文京シビックセンター', type: 'generic', lat: 35.708, lon: 139.7522, height: 45, hide: [40, 35], color: '#a8b8c4' },
  { name: '三越日本橋本店', type: 'generic', lat: 35.687, lon: 139.774, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '高島屋日本橋店', type: 'generic', lat: 35.6879, lon: 139.7021, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: 'コレド室町', type: 'generic', lat: 35.6865, lon: 139.7741, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '銀座三越', type: 'generic', lat: 35.671, lon: 139.765, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '松屋銀座', type: 'generic', lat: 35.6723, lon: 139.7667, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '和光', type: 'generic', lat: 35.7072, lon: 139.7475, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '東急プラザ銀座', type: 'generic', lat: 35.6722, lon: 139.7624, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '新宿伊勢丹', type: 'generic', lat: 35.691, lon: 139.704, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '新宿高島屋', type: 'generic', lat: 35.6879, lon: 139.7021, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '小田急百貨店新宿店', type: 'generic', lat: 35.6925, lon: 139.6989, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '京王百貨店新宿店', type: 'generic', lat: 35.6902, lon: 139.6992, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: 'ルミネエスト新宿', type: 'generic', lat: 35.6912, lon: 139.7011, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: 'NEWoMan新宿', type: 'generic', lat: 35.6885, lon: 139.7004, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '紀伊國屋書店新宿本店', type: 'generic', lat: 35.6891, lon: 139.7031, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '渋谷パルコ', type: 'generic', lat: 35.662, lon: 139.6988, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '東急百貨店渋谷本店', type: 'generic', lat: 35.66, lon: 139.697, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '渋谷マークシティ', type: 'generic', lat: 35.6585, lon: 139.6995, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '渋谷ストリーム', type: 'generic', lat: 35.6572, lon: 139.7032, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '渋谷フクラス', type: 'generic', lat: 35.6576, lon: 139.7002, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '西武池袋本店', type: 'generic', lat: 35.7286, lon: 139.7117, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '東武百貨店池袋店', type: 'generic', lat: 35.731, lon: 139.711, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '池袋パルコ', type: 'generic', lat: 35.73, lon: 139.714, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: 'ビックカメラ池袋本店', type: 'generic', lat: 35.6914, lon: 139.7089, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: 'ジュンク堂書店池袋本店', type: 'generic', lat: 35.699, lon: 139.7332, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '東京証券取引所', type: 'generic', lat: 35.6827, lon: 139.7788, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '日本銀行本店', type: 'generic', lat: 35.686, lon: 139.771, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '朝日新聞東京本社', type: 'generic', lat: 35.6206, lon: 139.6926, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '読売新聞ビル', type: 'generic', lat: 35.6871, lon: 139.7645, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '最高裁判所', type: 'generic', lat: 35.6804, lon: 139.7437, height: 45, hide: [55, 45], color: '#c4a8b8' },
  { name: '憲政記念館', type: 'generic', lat: 35.6783, lon: 139.747, height: 45, hide: [55, 45], color: '#c4a8b8' },
  // ---- 霞が関・永田町の官公庁（PLATEAU 建物タイルにこの一帯の棟がほぼ入って
  // いないため補完する。2026-12-16 調査: タイル -3_0 は0棟、-2_0 は9棟・
  // 足元面積468m²で、警視庁・法務省・中央合同庁舎等がデータ自体にない。
  // 座標は建物名データ（building-names.json）の位置、高さ・大きさは概ね） ----
  { name: '警察総合庁舎', type: 'generic', lat: 35.67681, lon: 139.75118, height: 60, hide: [55, 45], color: '#a8b4c0' },
  { name: '警視庁本部庁舎', type: 'generic', lat: 35.67673, lon: 139.75208, height: 75, hide: [55, 45], color: '#a8b4c0' },
  { name: '参議院議員会館', type: 'generic', lat: 35.67671, lon: 139.74227, height: 45, hide: [55, 45], color: '#b8bcc2' },
  { name: '法務省旧本館', type: 'generic', lat: 35.67635, lon: 139.75351, height: 30, hide: [55, 40], color: '#c8a888' },
  { name: '中央合同庁舎第3号館', type: 'generic', lat: 35.67598, lon: 139.75016, height: 55, hide: [60, 45], color: '#a8b4c0' },
  { name: '中央合同庁舎第6号館', type: 'generic', lat: 35.67584, lon: 139.75467, height: 80, hide: [55, 45], color: '#a8b4c0' },
  { name: '衆議院第二議員会館', type: 'generic', lat: 35.67558, lon: 139.74265, height: 45, hide: [55, 45], color: '#b8bcc2' },
  { name: '中央合同庁舎第2号館', type: 'generic', lat: 35.67552, lon: 139.75128, height: 85, hide: [60, 45], color: '#a8b4c0' },
  { name: '東京高等地方簡易裁判所合同庁舎', type: 'generic', lat: 35.67512, lon: 139.75276, height: 60, hide: [55, 45], color: '#a8b4c0' },
  { name: '衆議院第一議員会館', type: 'generic', lat: 35.67449, lon: 139.74276, height: 45, hide: [55, 45], color: '#b8bcc2' },
  { name: '外務省', type: 'generic', lat: 35.67415, lon: 139.75009, height: 60, hide: [60, 45], color: '#a8b4c0' },
  { name: '中央合同庁舎第1号館', type: 'generic', lat: 35.67379, lon: 139.75173, height: 60, hide: [60, 45], color: '#a8b4c0' },
  { name: '中央合同庁舎第5号館', type: 'generic', lat: 35.67334, lon: 139.75279, height: 60, hide: [55, 45], color: '#a8b4c0' },
  { name: '中央合同庁舎第4号館', type: 'generic', lat: 35.67312, lon: 139.74805, height: 40, hide: [55, 45], color: '#a8b4c0' },
  { name: '内閣府庁舎', type: 'generic', lat: 35.67299, lon: 139.74531, height: 30, hide: [55, 40], color: '#b8bcc2' },
  { name: '中央合同庁舎第8号館', type: 'generic', lat: 35.67259, lon: 139.74542, height: 45, hide: [50, 40], color: '#a8b4c0' },
]

export interface LandmarkLocal extends Landmark {
  x: number
  z: number
  x2?: number
  z2?: number
  /** 建物の足元と道路に合わせた結果（landmarkFit.ts。なければ登録どおり） */
  fit?: LandmarkFit
}

// 合わせた結果が null のもの（場所が不明・道路をまたぐ建物など）は出さず、PLATEAU の建物を残す
export const LANDMARKS_LOCAL: LandmarkLocal[] = LANDMARKS.filter((lm) => LANDMARK_FIT[lm.name] !== null).map((lm) => {
  const fit = LANDMARK_FIT[lm.name] ?? undefined
  const [x, z] = fit ? [fit.x, fit.z] : lonLatToLocal(lm.lon, lm.lat)
  const out: LandmarkLocal = { ...lm, x, z, fit }
  if (fit) {
    out.rotation = fit.rotation ?? 0
    if (fit.height) out.height = fit.height
  }
  if (lm.bridge) {
    const [x2, z2] = lonLatToLocal(lm.bridge.lon2, lm.bridge.lat2)
    out.x2 = x2
    out.z2 = z2
  }
  return out
})

/** ヒーローJCT（type:'jct'）の解決済み一覧。RoadBuilder / GuideSigns が使う */
export const HERO_JCT_SITES: HeroJctSite[] = LANDMARKS_LOCAL
  .filter((lm) => lm.type === 'jct' && lm.jct)
  .map((lm) => ({ name: lm.name, x: lm.x, z: lm.z, params: lm.jct! }))

/** 隠す範囲。poly があれば多角形、なければ楕円（landmarkFit.ts に載っていないもの） */
interface HideShape {
  x0: number
  x1: number
  z0: number
  z1: number
  poly?: number[]
  ellipse?: { x: number; z: number; rx: number; rz: number }
}

/** 多角形の縁からこの距離までは中とみなす（LOD2 の壁の三角形は足元の縁の真上にあるため） */
const HIDE_PAD = 0.7

const HIDES: HideShape[] = []
for (const lm of LANDMARKS_LOCAL) {
  if (lm.fit) {
    const polys = lm.fit.hide ?? (lm.fit.poly ? [lm.fit.poly.map((v, i) => v + (i % 2 ? lm.z : lm.x))] : [])
    for (const poly of polys) addHidePoly(poly)
  } else if (lm.hide) {
    const [rx, rz] = lm.hide
    HIDES.push({ x0: lm.x - rx, x1: lm.x + rx, z0: lm.z - rz, z1: lm.z + rz, ellipse: { x: lm.x, z: lm.z, rx, rz } })
  }
}
// 道路側を切った大型施設は、元の建物を隠して切った形の外装だけにする（LargeFacilities.ts）
for (const l of LARGE_FIT) if (l.poly && l.hide) addHidePoly(l.hide)

function addHidePoly(poly: number[]): void {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < poly.length; i += 2) {
    x0 = Math.min(x0, poly[i])
    x1 = Math.max(x1, poly[i])
    z0 = Math.min(z0, poly[i + 1])
    z1 = Math.max(z1, poly[i + 1])
  }
  HIDES.push({ x0: x0 - HIDE_PAD, x1: x1 + HIDE_PAD, z0: z0 - HIDE_PAD, z1: z1 + HIDE_PAD, poly })
}

function insidePoly(x: number, z: number, p: number[]): boolean {
  let c = false
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], bx = p[i], bz = p[i + 1]
    if (bz > z !== az > z && x < ((ax - bx) * (z - bz)) / (az - bz) + bx) c = !c
    const vx = bx - ax, vz = bz - az
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)))
    if (Math.hypot(x - ax - vx * t, z - az - vz * t) < HIDE_PAD) return true
  }
  return c
}

/** PLATEAU の建物（LOD1 は建物の中心、LOD2 は三角形の中心）を隠す所か（buildingGeometry.ts が使う） */
export function insideLandmarkHide(x: number, z: number): boolean {
  for (const h of HIDES) {
    if (x < h.x0 || x > h.x1 || z < h.z0 || z > h.z1) continue
    if (h.poly) {
      if (insidePoly(x, z, h.poly)) return true
    } else if (h.ellipse) {
      const dx = (x - h.ellipse.x) / h.ellipse.rx
      const dz = (z - h.ellipse.z) / h.ellipse.rz
      if (dx * dx + dz * dz < 1) return true
    }
  }
  return false
}
