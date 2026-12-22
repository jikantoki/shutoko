/**
 * 料金所の場所・向き・幅（tools/osm/extract_toll.py が生成。手で編集しない）。
 *
 * OSM の barrier=toll_booth / highway=toll_gantry のうち、道路ネットワークの
 * motorway エッジから5m以内にあるものだけを採用し、近いノードは1箇所に
 * まとめたもの。est=true はノードのない入口ランプへの推定配置
 * （ランプ開始から約45m先。実位置とは数十mずれることがある）。
 * 高さ y は地形の足し方で変わるため入れていない。実行時に道路ネットワーク
 * から取る（TollBooths.ts）。建物の除外判定（buildingGeometry）もこの表を使う。
 */
export interface TollBoothSpot {
  x: number
  z: number
  /** 進行方向の単位ベクトル */
  dx: number
  dz: number
  /** 道路の幅（路肩込み、m） */
  width: number
  lanes: number
  /** 料金所名（OSM の name。なければ空） */
  name: string
  /** 入口ランプ名など（看板の補助表示用。なければ空） */
  edgeName: string
  /** 推定配置か */
  est: boolean
  /**
   * 役割。entry = 入口、main = 本線料金所・首都高以外。この2つだけ描く。
   * exit = 首都高の出口、gantry = 首都高の本線の ETC 設備（どちらも料金所はない。
   * PLATEAU の建物を車線から消す範囲としてだけ使う）
   */
  role: 'entry' | 'main' | 'exit' | 'gantry'
}

export const TOLL_BOOTHS: TollBoothSpot[] = [
  { x: -10614.3, z: -15432.8, dx: -0.579, dz: -0.815, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -11503.8, z: -15317.2, dx: -0.683, dz: 0.730, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -262.2, z: -14969.6, dx: -0.139, dz: 0.990, width: 5, lanes: 1, name: "新郷 (Shingo)", edgeName: "", est: false, role: 'entry' },
  { x: 7488.9, z: -14858.1, dx: -0.600, dz: 0.800, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: true, role: 'entry' },
  { x: 7225.4, z: -14530.3, dx: -0.676, dz: 0.736, width: 6, lanes: 1, name: "八潮", edgeName: "首都高速6号三郷線", est: false, role: 'main' },
  { x: -343.9, z: -14349.8, dx: -0.009, dz: -1.000, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 6561.0, z: -14037.3, dx: 0.861, dz: -0.509, width: 5, lanes: 1, name: "八潮南", edgeName: "", est: false, role: 'entry' },
  { x: -10251.3, z: -13913.9, dx: -0.291, dz: 0.957, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: 6360.7, z: -13872.8, dx: -0.833, dz: 0.554, width: 5, lanes: 1, name: "八潮南", edgeName: "", est: false, role: 'exit' },
  { x: 10370.9, z: -13774.9, dx: -0.194, dz: -0.981, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -12797.7, z: -13723.3, dx: 0.597, dz: -0.802, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -12860.4, z: -13538.8, dx: -0.470, dz: 0.883, width: 5, lanes: 1, name: "", edgeName: "和光北IC", est: true, role: 'entry' },
  { x: 5931.3, z: -13370.2, dx: -0.368, dz: 0.930, width: 5, lanes: 1, name: "八潮南", edgeName: "", est: false, role: 'entry' },
  { x: -13014.3, z: -13318.2, dx: -0.599, dz: 0.800, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -513.4, z: -12432.5, dx: -0.622, dz: 0.783, width: 5, lanes: 1, name: "加賀 (Kaga)", edgeName: "", est: false, role: 'entry' },
  { x: -13308.4, z: -12248.9, dx: 0.011, dz: -1.000, width: 5, lanes: 1, name: "和光IC", edgeName: "", est: false, role: 'entry' },
  { x: -10323.2, z: -11786.9, dx: 0.915, dz: 0.402, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -13789.6, z: -11265.3, dx: -0.406, dz: 0.914, width: 5, lanes: 1, name: "和光IC", edgeName: "和光IC", est: false, role: 'entry' },
  { x: -1548.6, z: -11246.1, dx: -0.031, dz: -1.000, width: 8.5, lanes: 2, name: "", edgeName: "鹿浜橋", est: false, role: 'entry' },
  { x: 5553.8, z: -10939.9, dx: -0.828, dz: 0.560, width: 8.5, lanes: 2, name: "加平", edgeName: "", est: false, role: 'entry' },
  { x: 5674.8, z: -10886.6, dx: 1.000, dz: 0.027, width: 8.5, lanes: 2, name: "加平", edgeName: "", est: false, role: 'entry' },
  { x: -7476.4, z: -10687.7, dx: 0.938, dz: 0.348, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -1005.4, z: -10630.9, dx: 0.790, dz: 0.613, width: 5, lanes: 1, name: "鹿浜橋 (Shikahamabashi)", edgeName: "", est: false, role: 'entry' },
  { x: -17540.1, z: -10546.9, dx: 0.440, dz: 0.898, width: 13, lanes: 3, name: "新座料金所", edgeName: "関越自動車道", est: false, role: 'main' },
  { x: -17580.3, z: -10527.2, dx: -0.455, dz: -0.890, width: 13, lanes: 3, name: "新座料金所", edgeName: "関越自動車道", est: false, role: 'main' },
  { x: -6957.6, z: -10515.0, dx: 0.896, dz: 0.444, width: 9.5, lanes: 2, name: "志村料金所", edgeName: "首都高速5号池袋線", est: false, role: 'main' },
  { x: 12546.4, z: -9184.7, dx: 0.749, dz: 0.663, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -14792.2, z: -9180.6, dx: 0.289, dz: -0.957, width: 8.5, lanes: 2, name: "大泉 IC", edgeName: "東京外環自動車道", est: false, role: 'main' },
  { x: 3248.7, z: -9160.7, dx: -1.000, dz: 0.007, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -5185.2, z: -9157.8, dx: -0.353, dz: -0.936, width: 5, lanes: 1, name: "", edgeName: "中山道", est: true, role: 'entry' },
  { x: 344.9, z: -9138.2, dx: -0.833, dz: -0.554, width: 5, lanes: 1, name: "扇大橋", edgeName: "", est: false, role: 'entry' },
  { x: 4163.4, z: -8947.4, dx: 0.880, dz: 0.475, width: 5, lanes: 1, name: "千住新橋", edgeName: "", est: false, role: 'entry' },
  { x: 1233.7, z: -8892.6, dx: 1.000, dz: 0.007, width: 5, lanes: 1, name: "扇大橋 (Ougiohashi)", edgeName: "首都高速道路", est: false, role: 'entry' },
  { x: -14859.7, z: -8664.8, dx: 0.180, dz: -0.984, width: 5, lanes: 1, name: "", edgeName: "東京外環自動車道", est: true, role: 'entry' },
  { x: -5008.2, z: -8626.2, dx: 0.343, dz: 0.939, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1939.0, z: -8526.1, dx: 0.723, dz: 0.691, width: 5, lanes: 1, name: "王子北", edgeName: "首都高速中央環状線", est: false, role: 'entry' },
  { x: -1809.6, z: -8352.2, dx: -0.168, dz: 0.986, width: 5, lanes: 1, name: "王子南", edgeName: "首都高速道路", est: false, role: 'entry' },
  { x: -13964.9, z: -8294.8, dx: 0.789, dz: 0.615, width: 8.5, lanes: 2, name: "", edgeName: "関越自動車道", est: true, role: 'entry' },
  { x: 5407.0, z: -8044.4, dx: -0.997, dz: 0.072, width: 5, lanes: 1, name: "小菅", edgeName: "", est: false, role: 'entry' },
  { x: -4029.5, z: -7716.5, dx: -0.991, dz: -0.137, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 14174.5, z: -7398.2, dx: -0.120, dz: -0.993, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -4952.6, z: -6774.2, dx: 0.732, dz: 0.681, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -5272.9, z: -6532.9, dx: 0.685, dz: -0.729, width: 9.5, lanes: 2, name: "", edgeName: "首都高速中央環状線", est: false, role: 'main' },
  { x: 4795.5, z: -6360.9, dx: 0.278, dz: -0.961, width: 5, lanes: 1, name: "堤通", edgeName: "", est: false, role: 'entry' },
  { x: 6092.5, z: -6212.8, dx: -0.633, dz: -0.774, width: 5, lanes: 1, name: "四つ木", edgeName: "", est: false, role: 'entry' },
  { x: 4681.3, z: -6093.2, dx: -0.687, dz: 0.727, width: 5, lanes: 1, name: "堤通", edgeName: "", est: false, role: 'entry' },
  { x: 6577.5, z: -5675.8, dx: 0.684, dz: 0.730, width: 5, lanes: 1, name: "四ツ木", edgeName: "", est: false, role: 'entry' },
  { x: -3781.5, z: -5486.8, dx: -0.565, dz: 0.825, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -6033.3, z: -5215.3, dx: -0.460, dz: 0.888, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 13904.1, z: -4722.6, dx: -0.025, dz: 1.000, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 4382.5, z: -4656.6, dx: -0.893, dz: -0.451, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: true, role: 'entry' },
  { x: 1896.7, z: -4414.5, dx: -0.607, dz: 0.795, width: 5, lanes: 1, name: "", edgeName: "首都高速1号上野線", est: true, role: 'entry' },
  { x: -3299.4, z: -4387.4, dx: -0.868, dz: -0.496, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'exit' },
  { x: 4191.0, z: -4356.5, dx: 0.312, dz: -0.950, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -3209.1, z: -4337.4, dx: 0.394, dz: 0.919, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 1605.1, z: -3948.7, dx: -0.494, dz: 0.870, width: 9.5, lanes: 2, name: "北上野TB", edgeName: "首都高速1号上野線", est: false, role: 'main' },
  { x: 14244.9, z: -3932.8, dx: -0.530, dz: -0.848, width: 5, lanes: 1, name: "京葉", edgeName: "", est: false, role: 'entry' },
  { x: 7920.1, z: -3917.8, dx: -0.613, dz: -0.790, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: true, role: 'entry' },
  { x: 1261.4, z: -3258.0, dx: -0.158, dz: 0.987, width: 5, lanes: 1, name: "", edgeName: "上野入口", est: true, role: 'entry' },
  { x: -1743.6, z: -3097.0, dx: -0.450, dz: -0.893, width: 5, lanes: 1, name: "", edgeName: "飯田橋入口", est: false, role: 'entry' },
  { x: 13220.2, z: -2866.6, dx: 0.857, dz: -0.516, width: 8.5, lanes: 2, name: "", edgeName: "京葉道路", est: true, role: 'entry' },
  { x: 3021.1, z: -2720.7, dx: -0.579, dz: 0.816, width: 8.5, lanes: 2, name: "", edgeName: "首都高速道路6号向島線", est: true, role: 'entry' },
  { x: 8757.7, z: -2357.6, dx: -0.170, dz: -0.985, width: 5, lanes: 1, name: "中環小松川料金所", edgeName: "", est: false, role: 'entry' },
  { x: 9351.8, z: -2176.0, dx: -0.987, dz: -0.158, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: 10733.1, z: -1986.5, dx: -0.987, dz: -0.162, width: 5, lanes: 1, name: "", edgeName: "首都高速7号小松川線", est: true, role: 'entry' },
  { x: -883.0, z: -1887.5, dx: 0.125, dz: 0.992, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 5016.7, z: -1537.5, dx: 0.998, dz: -0.059, width: 5, lanes: 1, name: "錦糸町", edgeName: "", est: false, role: 'entry' },
  { x: 4826.7, z: -1507.8, dx: -0.996, dz: -0.087, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'main' },
  { x: 4827.4, z: -1499.0, dx: -0.998, dz: 0.061, width: 8.5, lanes: 2, name: "", edgeName: "", est: false, role: 'exit' },
  { x: 4246.8, z: -1467.0, dx: -0.997, dz: 0.075, width: 9.5, lanes: 2, name: "錦糸町", edgeName: "", est: false, role: 'main' },
  { x: 1119.8, z: -1446.7, dx: 0.169, dz: -0.986, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -7288.6, z: -1395.2, dx: 0.210, dz: -0.978, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -423.8, z: -1320.5, dx: -0.697, dz: -0.717, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -996.1, z: -1103.5, dx: -0.968, dz: 0.249, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: false, role: 'entry' },
  { x: 190.3, z: -1101.0, dx: 0.506, dz: 0.862, width: 5, lanes: 1, name: "", edgeName: "神田橋入口", est: false, role: 'entry' },
  { x: 118.8, z: -1091.4, dx: -0.727, dz: -0.687, width: 8.5, lanes: 2, name: "神田橋", edgeName: "神田橋入口", est: false, role: 'entry' },
  { x: 8593.7, z: -895.1, dx: -0.404, dz: 0.915, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 1289.0, z: -761.7, dx: 0.029, dz: 1.000, width: 5, lanes: 1, name: "本町", edgeName: "首都高速道路", est: false, role: 'entry' },
  { x: -6443.0, z: -528.7, dx: -0.532, dz: 0.847, width: 8.5, lanes: 2, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 2369.7, z: -309.2, dx: -0.849, dz: 0.529, width: 5, lanes: 1, name: "浜町", edgeName: "首都高速道路", est: false, role: 'entry' },
  { x: -5734.0, z: -152.4, dx: 0.818, dz: 0.575, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -4451.1, z: -109.6, dx: -0.937, dz: -0.349, width: 8.5, lanes: 2, name: "", edgeName: "外苑入口", est: false, role: 'entry' },
  { x: 1909.3, z: -92.1, dx: 0.866, dz: -0.500, width: 5, lanes: 1, name: "箱崎", edgeName: "", est: false, role: 'entry' },
  { x: -4127.7, z: -52.8, dx: 0.225, dz: -0.974, width: 5, lanes: 1, name: "", edgeName: "外苑入口", est: true, role: 'entry' },
  { x: 1129.7, z: 119.9, dx: 0.448, dz: -0.894, width: 5, lanes: 1, name: "", edgeName: "宝町入口", est: false, role: 'entry' },
  { x: -7411.0, z: 126.0, dx: -0.881, dz: 0.473, width: 5, lanes: 1, name: "初台", edgeName: "初台入口", est: false, role: 'entry' },
  { x: -7611.2, z: 199.8, dx: 0.940, dz: -0.340, width: 5, lanes: 1, name: "幡ヶ谷", edgeName: "", est: false, role: 'entry' },
  { x: 2808.1, z: 269.9, dx: -0.887, dz: -0.462, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'exit' },
  { x: -6264.8, z: 287.9, dx: 0.508, dz: -0.862, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -6751.2, z: 390.4, dx: -0.001, dz: 1.000, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -13022.7, z: 428.8, dx: 0.830, dz: 0.557, width: 9.5, lanes: 2, name: "", edgeName: "首都高速4号新宿線", est: false, role: 'gantry' },
  { x: -13046.5, z: 437.8, dx: -0.855, dz: -0.519, width: 9.5, lanes: 2, name: "", edgeName: "首都高速4号新宿線", est: false, role: 'gantry' },
  { x: -12906.5, z: 522.5, dx: 0.754, dz: 0.657, width: 5, lanes: 1, name: "", edgeName: "高井戸入口", est: false, role: 'entry' },
  { x: -12909.8, z: 526.5, dx: -0.774, dz: -0.633, width: 5, lanes: 1, name: "", edgeName: "高井戸出口", est: false, role: 'exit' },
  { x: -1287.6, z: 538.1, dx: 0.479, dz: -0.878, width: 5, lanes: 1, name: "", edgeName: "霞が関入口", est: false, role: 'entry' },
  { x: 2997.6, z: 580.3, dx: 0.541, dz: 0.841, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1373.3, z: 692.1, dx: -0.654, dz: 0.757, width: 5, lanes: 1, name: "", edgeName: "霞が関入口", est: false, role: 'entry' },
  { x: 902.8, z: 713.0, dx: -0.238, dz: 0.971, width: 5, lanes: 1, name: "京橋", edgeName: "", est: false, role: 'entry' },
  { x: 3808.6, z: 814.1, dx: -0.964, dz: -0.265, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -17159.0, z: 817.8, dx: -0.903, dz: 0.429, width: 6, lanes: 1, name: "三鷹料金所", edgeName: "中央自動車道", est: false, role: 'main' },
  { x: -10483.9, z: 1242.0, dx: -0.932, dz: 0.362, width: 5, lanes: 1, name: "永福料金所", edgeName: "", est: false, role: 'entry' },
  { x: -10698.7, z: 1269.5, dx: 0.987, dz: -0.161, width: 9.5, lanes: 2, name: "永福料金所", edgeName: "首都高速4号新宿線", est: false, role: 'main' },
  { x: 479.2, z: 1413.7, dx: -0.647, dz: 0.762, width: 5, lanes: 1, name: "", edgeName: "銀座入口", est: false, role: 'entry' },
  { x: 7988.2, z: 1557.8, dx: -0.997, dz: -0.077, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: false, role: 'entry' },
  { x: 3874.6, z: 1745.1, dx: 0.107, dz: 0.994, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -6761.2, z: 1792.6, dx: 0.063, dz: -0.998, width: 5, lanes: 1, name: "", edgeName: "富ヶ谷入口", est: false, role: 'entry' },
  { x: -2177.4, z: 1803.7, dx: -0.198, dz: 0.980, width: 5, lanes: 1, name: "飯倉料金所", edgeName: "飯倉入口", est: false, role: 'entry' },
  { x: -86.1, z: 1970.2, dx: -0.461, dz: 0.888, width: 5, lanes: 1, name: "", edgeName: "汐留入口", est: false, role: 'entry' },
  { x: -3839.4, z: 2212.4, dx: 0.996, dz: -0.095, width: 5, lanes: 1, name: "", edgeName: "高樹町入口", est: true, role: 'entry' },
  { x: -4946.2, z: 2357.8, dx: -0.999, dz: 0.032, width: 5, lanes: 1, name: "", edgeName: "渋谷入口", est: false, role: 'entry' },
  { x: -6123.0, z: 2645.2, dx: 0.824, dz: -0.567, width: 5, lanes: 1, name: "", edgeName: "渋谷入口", est: false, role: 'entry' },
  { x: -1679.8, z: 2737.3, dx: -0.994, dz: -0.109, width: 5, lanes: 1, name: "", edgeName: "芝公園入口", est: true, role: 'entry' },
  { x: 1841.7, z: 2797.1, dx: 0.587, dz: 0.810, width: 5, lanes: 1, name: "", edgeName: "首都高速10号晴海線", est: true, role: 'entry' },
  { x: -1105.7, z: 2879.9, dx: 0.837, dz: -0.547, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 13006.8, z: 2900.1, dx: 0.727, dz: -0.687, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -7226.2, z: 3316.7, dx: -0.839, dz: 0.545, width: 8.5, lanes: 2, name: "", edgeName: "池尻入口", est: false, role: 'entry' },
  { x: 2462.4, z: 3549.7, dx: 0.527, dz: 0.850, width: 5, lanes: 1, name: "", edgeName: "首都高速10号晴海線;豊洲入口", est: true, role: 'entry' },
  { x: 6356.9, z: 3561.8, dx: 0.998, dz: -0.060, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -3138.0, z: 3632.3, dx: 1.000, dz: -0.014, width: 5, lanes: 1, name: "", edgeName: "天現寺入口", est: false, role: 'entry' },
  { x: -7739.3, z: 3648.9, dx: 0.832, dz: -0.554, width: 5, lanes: 1, name: "", edgeName: "三軒茶屋入口", est: false, role: 'entry' },
  { x: 6002.8, z: 3650.5, dx: -0.997, dz: 0.083, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 4814.2, z: 3815.6, dx: -0.889, dz: 0.457, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: 2649.8, z: 3848.1, dx: 0.561, dz: 0.828, width: 6, lanes: 1, name: "晴海", edgeName: "首都高速10号晴海線", est: false, role: 'main' },
  { x: 8997.4, z: 3864.4, dx: -0.906, dz: -0.423, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -440.8, z: 3912.9, dx: 0.001, dz: -1.000, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: 4411.3, z: 3937.1, dx: 0.929, dz: -0.371, width: 8.5, lanes: 2, name: "", edgeName: "首都高速9号深川線", est: true, role: 'entry' },
  { x: -3800.7, z: 4077.5, dx: 0.539, dz: -0.842, width: 9.5, lanes: 2, name: "白金TB", edgeName: "首都高速2号目黒線", est: false, role: 'main' },
  { x: 9623.3, z: 4100.8, dx: 0.904, dz: 0.428, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -735.0, z: 4242.0, dx: 0.554, dz: -0.832, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: 3197.6, z: 4515.8, dx: 0.838, dz: -0.546, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 11374.1, z: 4584.4, dx: -0.878, dz: 0.478, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -916.4, z: 4692.1, dx: -0.594, dz: 0.805, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: true, role: 'entry' },
  { x: 10907.1, z: 4711.4, dx: -0.981, dz: -0.193, width: 8.5, lanes: 2, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -4010.2, z: 4829.2, dx: -0.745, dz: -0.667, width: 5, lanes: 1, name: "", edgeName: "目黒入口", est: true, role: 'entry' },
  { x: 1334.2, z: 4953.4, dx: -0.587, dz: -0.809, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -4419.3, z: 5757.1, dx: -0.831, dz: -0.556, width: 5, lanes: 1, name: "", edgeName: "五反田入口", est: false, role: 'entry' },
  { x: -12389.6, z: 5791.2, dx: -0.989, dz: -0.148, width: 8.5, lanes: 2, name: "", edgeName: "東京インター", est: true, role: 'entry' },
  { x: -11808.8, z: 5942.4, dx: 0.875, dz: 0.484, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: 923.2, z: 6114.0, dx: -0.775, dz: 0.632, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -639.6, z: 7616.8, dx: 0.415, dz: -0.910, width: 8.5, lanes: 2, name: "", edgeName: "東京湾岸道路", est: false, role: 'entry' },
  { x: -11004.8, z: 8062.2, dx: -0.997, dz: 0.077, width: 8.5, lanes: 2, name: "", edgeName: "第三京浜道路", est: true, role: 'entry' },
  { x: -675.4, z: 8797.0, dx: 0.015, dz: -1.000, width: 5, lanes: 1, name: "中環大井南", edgeName: "", est: false, role: 'entry' },
  { x: -11708.2, z: 8812.1, dx: 0.605, dz: -0.796, width: 5, lanes: 1, name: "玉川料金所", edgeName: "", est: false, role: 'main' },
  { x: -1615.8, z: 8813.9, dx: -0.812, dz: 0.584, width: 5, lanes: 1, name: "", edgeName: "", est: true, role: 'entry' },
  { x: -11679.9, z: 8835.0, dx: 0.641, dz: -0.768, width: 13, lanes: 3, name: "玉川料金所", edgeName: "第三京浜道路", est: false, role: 'main' },
  { x: -17146.4, z: 9413.8, dx: 0.677, dz: -0.736, width: 5, lanes: 1, name: "", edgeName: "東名高速道路", est: false, role: 'main' },
  { x: -17117.4, z: 9439.8, dx: 0.689, dz: -0.725, width: 13, lanes: 3, name: "東京料金所", edgeName: "東名高速道路", est: false, role: 'main' },
  { x: -17078.0, z: 9473.3, dx: -0.690, dz: 0.724, width: 12, lanes: 3, name: "東京料金所", edgeName: "東名高速道路", est: false, role: 'main' },
  { x: -12356.6, z: 9566.4, dx: 0.584, dz: -0.812, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -12329.5, z: 9590.0, dx: -0.599, dz: 0.801, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'main' },
  { x: -12508.9, z: 9779.6, dx: 0.581, dz: -0.814, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'main' },
  { x: -12480.9, z: 9802.2, dx: -0.579, dz: 0.815, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -633.0, z: 9967.4, dx: -0.034, dz: 0.999, width: 5, lanes: 1, name: "大井南", edgeName: "", est: false, role: 'entry' },
  { x: -2407.4, z: 10082.5, dx: 0.049, dz: -0.999, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -17432.1, z: 10215.5, dx: 0.840, dz: -0.542, width: 8.5, lanes: 2, name: "", edgeName: "", est: false, role: 'main' },
  { x: -17421.9, z: 10232.0, dx: -0.817, dz: 0.576, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1749.9, z: 10512.4, dx: -0.378, dz: -0.926, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1381.0, z: 11298.2, dx: 0.422, dz: 0.907, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1404.3, z: 11318.2, dx: -0.393, dz: -0.920, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'exit' },
  { x: -794.7, z: 13473.3, dx: 0.316, dz: -0.949, width: 5, lanes: 1, name: "空港西", edgeName: "", est: false, role: 'entry' },
  { x: 1686.9, z: 13619.6, dx: -0.602, dz: -0.799, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1519.2, z: 14115.1, dx: 0.293, dz: -0.956, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: 2121.2, z: 14264.2, dx: 0.502, dz: 0.865, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -14363.2, z: 15022.8, dx: 0.007, dz: -1.000, width: 5, lanes: 1, name: "都筑料金所", edgeName: "", est: false, role: 'entry' },
  { x: -14331.8, z: 15025.1, dx: -0.027, dz: 1.000, width: 22.5, lanes: 6, name: "都筑料金所", edgeName: "", est: false, role: 'main' },
  { x: -1928.2, z: 15485.4, dx: 0.004, dz: -1.000, width: 5, lanes: 1, name: "", edgeName: "首都高速神奈川1号横羽線", est: false, role: 'entry' },
  { x: 2827.9, z: 15491.8, dx: 0.453, dz: 0.891, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -1902.8, z: 15564.1, dx: 0.013, dz: 1.000, width: 9.5, lanes: 2, name: "", edgeName: "首都高速神奈川1号横羽線", est: false, role: 'main' },
  { x: 2820.9, z: 15570.5, dx: -0.436, dz: -0.900, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'exit' },
  { x: -1890.6, z: 15586.4, dx: 0.000, dz: 1.000, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'exit' },
  { x: -2240.1, z: 15671.1, dx: 0.016, dz: -1.000, width: 8.5, lanes: 2, name: "", edgeName: "", est: false, role: 'entry' },
  { x: -382.6, z: 15711.0, dx: 0.962, dz: 0.275, width: 5, lanes: 1, name: "", edgeName: "", est: false, role: 'entry' },
]

/**
 * 料金所ゾーン（回転矩形）の中か。PLATEAU が料金所キャノピーを建物として
 * 拾って車線に被る分を、buildingGeometry がこの判定で描かないようにする。
 * 半幅は道路幅の半分＋2.5m、半奥行きは10m（キャノピーの奥行き15mより狭く、
 * 周辺の正当な建物を消しすぎない範囲）。
 *
 * wide=true は LOD2 の三角形単位の除外用（2026-12-23）。PLATEAU のキャノピー
 * 建物の足元は車線より広く（実測: 宝町 18.4×22.1m・汐留 17.8×16.4m・
 * 京橋 12.7×15.3m。1車線のゾーンは半幅5mしかない）、狭いゾーンでは
 * 側壁・屋根の三角形がゾーンの外に残って「料金所が建物扱い」に見えた
 * （銀座・京橋・宝町・汐留の4箇所で残存72三角形・約739m²）。
 * 三角形単位なら広げても隣の建物は部分的にしか切れないため、
 * 半幅＋6m・半奥行き12mまで広げる（残存は8三角形・約29m²まで減る実測）。
 * LOD1 の建物ごとの除外は、広げると隣の実在の棟（宝町脇の高さ20mの棟など）
 * まで丸ごと消えるため、従来の狭いゾーンのままにする。
 */
export function insideTollBoothZone(x: number, z: number, wide = false): boolean {
  const halfDepth = wide ? 12 : 10
  const sidePad = wide ? 6 : 2.5
  const r2 = wide ? 1600 : 900
  for (const b of TOLL_BOOTHS) {
    const rx = x - b.x
    const rz = z - b.z
    if (rx * rx + rz * rz > r2) continue // 遠ければ対象外
    const along = rx * b.dx + rz * b.dz
    if (along < -halfDepth || along > halfDepth) continue
    const side = -rx * b.dz + rz * b.dx
    if (Math.abs(side) < b.width / 2 + sidePad) return true
  }
  return false
}
