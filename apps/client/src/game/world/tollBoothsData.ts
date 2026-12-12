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
}

export const TOLL_BOOTHS: TollBoothSpot[] = [
  { x: -4029.5, z: -7716.5, dx: -0.991, dz: -0.137, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -3596.8, z: -7598.8, dx: -0.754, dz: -0.657, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -4952.6, z: -6774.2, dx: 0.732, dz: 0.681, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -5272.9, z: -6532.9, dx: 0.685, dz: -0.729, width: 9.5, lanes: 2, name: "", edgeName: "首都高速中央環状線", est: false },
  { x: -3781.5, z: -5486.8, dx: -0.565, dz: 0.825, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -6033.3, z: -5215.3, dx: -0.460, dz: 0.888, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: 1896.7, z: -4414.5, dx: -0.607, dz: 0.795, width: 5, lanes: 1, name: "", edgeName: "首都高速1号上野線", est: true },
  { x: -3299.4, z: -4387.4, dx: -0.868, dz: -0.496, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -3209.1, z: -4337.4, dx: 0.394, dz: 0.919, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: 1605.1, z: -3948.7, dx: -0.494, dz: 0.870, width: 9.5, lanes: 2, name: "北上野TB", edgeName: "首都高速1号上野線", est: false },
  { x: 1261.4, z: -3258.0, dx: -0.158, dz: 0.987, width: 5, lanes: 1, name: "", edgeName: "上野入口", est: true },
  { x: -1743.6, z: -3097.0, dx: -0.450, dz: -0.893, width: 5, lanes: 1, name: "", edgeName: "飯田橋入口", est: false },
  { x: 3148.5, z: -2950.5, dx: -0.365, dz: 0.931, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -1697.0, z: -2892.4, dx: -0.298, dz: -0.954, width: 5, lanes: 1, name: "", edgeName: "飯田橋入口", est: true },
  { x: 3021.1, z: -2720.7, dx: -0.579, dz: 0.816, width: 8.5, lanes: 2, name: "", edgeName: "首都高速道路6号向島線", est: true },
  { x: -883.0, z: -1887.5, dx: 0.125, dz: 0.992, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: 1119.8, z: -1446.7, dx: 0.169, dz: -0.986, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -7288.5, z: -1395.2, dx: 0.210, dz: -0.978, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -423.8, z: -1320.5, dx: -0.697, dz: -0.717, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -996.1, z: -1103.5, dx: -0.968, dz: 0.249, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: false },
  { x: 190.3, z: -1101.0, dx: 0.506, dz: 0.862, width: 5, lanes: 1, name: "", edgeName: "神田橋入口", est: false },
  { x: 118.8, z: -1091.4, dx: -0.727, dz: -0.687, width: 8.5, lanes: 2, name: "神田橋", edgeName: "神田橋入口", est: false },
  { x: -6411.8, z: -822.7, dx: 0.190, dz: 0.982, width: 8.5, lanes: 2, name: "", edgeName: "", est: true },
  { x: 1289.0, z: -761.7, dx: 0.029, dz: 1.000, width: 5, lanes: 1, name: "本町", edgeName: "首都高速道路", est: false },
  { x: -6443.0, z: -528.7, dx: -0.532, dz: 0.847, width: 8.5, lanes: 2, name: "", edgeName: "", est: false },
  { x: 2369.7, z: -309.2, dx: -0.848, dz: 0.529, width: 5, lanes: 1, name: "浜町", edgeName: "首都高速道路", est: false },
  { x: -5734.0, z: -152.4, dx: 0.818, dz: 0.575, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -4451.1, z: -109.6, dx: -0.937, dz: -0.349, width: 8.5, lanes: 2, name: "", edgeName: "外苑入口", est: false },
  { x: 1909.3, z: -92.1, dx: 0.866, dz: -0.500, width: 5, lanes: 1, name: "箱崎", edgeName: "", est: false },
  { x: -7032.2, z: -73.6, dx: -0.897, dz: 0.443, width: 5, lanes: 1, name: "", edgeName: "初台入口", est: true },
  { x: -4127.7, z: -52.8, dx: 0.225, dz: -0.974, width: 5, lanes: 1, name: "", edgeName: "外苑入口", est: true },
  { x: 1129.7, z: 119.9, dx: 0.448, dz: -0.894, width: 5, lanes: 1, name: "", edgeName: "宝町入口", est: false },
  { x: -7411.0, z: 126.0, dx: -0.881, dz: 0.473, width: 5, lanes: 1, name: "初台", edgeName: "初台入口", est: false },
  { x: -7611.2, z: 199.8, dx: 0.940, dz: -0.340, width: 5, lanes: 1, name: "幡ヶ谷", edgeName: "", est: false },
  { x: 2808.1, z: 269.9, dx: -0.887, dz: -0.462, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -6264.8, z: 287.9, dx: 0.508, dz: -0.862, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -7985.7, z: 329.0, dx: 0.956, dz: -0.294, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -6751.2, z: 390.4, dx: -0.001, dz: 1.000, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -1287.6, z: 538.1, dx: 0.479, dz: -0.878, width: 5, lanes: 1, name: "", edgeName: "霞が関入口", est: false },
  { x: 2997.6, z: 580.3, dx: 0.541, dz: 0.841, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -1373.3, z: 692.1, dx: -0.654, dz: 0.757, width: 5, lanes: 1, name: "", edgeName: "霞が関入口", est: false },
  { x: 902.8, z: 713.0, dx: -0.238, dz: 0.971, width: 5, lanes: 1, name: "京橋", edgeName: "", est: false },
  { x: 3808.6, z: 814.1, dx: -0.964, dz: -0.265, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: 479.2, z: 1413.7, dx: -0.647, dz: 0.762, width: 5, lanes: 1, name: "", edgeName: "銀座入口", est: false },
  { x: -6761.2, z: 1792.6, dx: 0.063, dz: -0.998, width: 5, lanes: 1, name: "", edgeName: "富ヶ谷入口", est: false },
  { x: -2177.4, z: 1803.7, dx: -0.198, dz: 0.980, width: 5, lanes: 1, name: "飯倉料金所", edgeName: "飯倉入口", est: false },
  { x: 3.1, z: 1825.4, dx: -0.344, dz: 0.939, width: 5, lanes: 1, name: "", edgeName: "汐留入口", est: true },
  { x: -86.1, z: 1970.2, dx: -0.461, dz: 0.888, width: 5, lanes: 1, name: "", edgeName: "汐留入口", est: false },
  { x: -3839.4, z: 2212.4, dx: 0.996, dz: -0.095, width: 5, lanes: 1, name: "", edgeName: "高樹町入口", est: true },
  { x: -4946.2, z: 2357.8, dx: -0.999, dz: 0.032, width: 5, lanes: 1, name: "", edgeName: "渋谷入口", est: false },
  { x: -6123.0, z: 2645.2, dx: 0.824, dz: -0.567, width: 5, lanes: 1, name: "", edgeName: "渋谷入口", est: false },
  { x: -1679.8, z: 2737.3, dx: -0.994, dz: -0.109, width: 5, lanes: 1, name: "", edgeName: "芝公園入口", est: true },
  { x: -6215.0, z: 2766.7, dx: 0.593, dz: -0.805, width: 5, lanes: 1, name: "", edgeName: "渋谷入口", est: true },
  { x: 1841.7, z: 2797.1, dx: 0.587, dz: 0.810, width: 5, lanes: 1, name: "", edgeName: "首都高速10号晴海線", est: true },
  { x: -1105.7, z: 2879.9, dx: 0.837, dz: -0.547, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -7030.1, z: 3193.0, dx: -0.920, dz: 0.393, width: 5, lanes: 1, name: "", edgeName: "池尻入口", est: true },
  { x: -7226.2, z: 3316.7, dx: -0.839, dz: 0.545, width: 8.5, lanes: 2, name: "", edgeName: "池尻入口", est: false },
  { x: 2462.4, z: 3549.7, dx: 0.527, dz: 0.850, width: 5, lanes: 1, name: "", edgeName: "首都高速10号晴海線;豊洲入口", est: true },
  { x: -3138.0, z: 3632.3, dx: 1.000, dz: -0.014, width: 5, lanes: 1, name: "", edgeName: "天現寺入口", est: false },
  { x: -7739.3, z: 3648.9, dx: 0.832, dz: -0.554, width: 5, lanes: 1, name: "", edgeName: "三軒茶屋入口", est: false },
  { x: -7946.8, z: 3781.6, dx: 0.927, dz: -0.374, width: 5, lanes: 1, name: "", edgeName: "三軒茶屋入口", est: true },
  { x: 2649.8, z: 3848.1, dx: 0.561, dz: 0.828, width: 6, lanes: 1, name: "晴海", edgeName: "首都高速10号晴海線", est: false },
  { x: -440.8, z: 3912.9, dx: 0.001, dz: -1.000, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -3800.7, z: 4077.5, dx: 0.539, dz: -0.842, width: 9.5, lanes: 2, name: "白金TB", edgeName: "首都高速2号目黒線", est: false },
  { x: -735.0, z: 4242.0, dx: 0.554, dz: -0.832, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: 3197.6, z: 4515.8, dx: 0.838, dz: -0.546, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: 2989.7, z: 4633.3, dx: 0.874, dz: -0.485, width: 5, lanes: 1, name: "", edgeName: "", est: true },
  { x: -916.4, z: 4692.1, dx: -0.594, dz: 0.805, width: 5, lanes: 1, name: "", edgeName: "首都高速道路", est: true },
  { x: -4010.2, z: 4829.2, dx: -0.745, dz: -0.667, width: 5, lanes: 1, name: "", edgeName: "目黒入口", est: true },
  { x: 1334.2, z: 4953.4, dx: -0.587, dz: -0.809, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -4419.3, z: 5757.1, dx: -0.831, dz: -0.556, width: 5, lanes: 1, name: "", edgeName: "五反田入口", est: false },
  { x: -4098.4, z: 5969.6, dx: -0.762, dz: -0.648, width: 5, lanes: 1, name: "", edgeName: "五反田入口", est: true },
  { x: 923.2, z: 6114.0, dx: -0.775, dz: 0.632, width: 5, lanes: 1, name: "", edgeName: "", est: false },
  { x: -639.6, z: 7616.8, dx: 0.415, dz: -0.910, width: 8.5, lanes: 2, name: "", edgeName: "東京湾岸道路", est: false },
  { x: -667.7, z: 7764.8, dx: 0.069, dz: -0.998, width: 8.5, lanes: 2, name: "", edgeName: "東京湾岸道路", est: true },
  { x: -675.4, z: 8797.0, dx: 0.015, dz: -1.000, width: 5, lanes: 1, name: "中環大井南", edgeName: "", est: false },
  { x: -1615.8, z: 8813.9, dx: -0.812, dz: 0.584, width: 5, lanes: 1, name: "", edgeName: "", est: true },
]

/**
 * 料金所ゾーン（回転矩形）の中か。PLATEAU が料金所キャノピーを建物として
 * 拾って車線に被る分を、buildingGeometry がこの判定で描かないようにする。
 * 半幅は道路幅の半分＋2.5m、半奥行きは10m（キャノピーの奥行き15mより狭く、
 * 周辺の正当な建物を消しすぎない範囲）。
 */
export function insideTollBoothZone(x: number, z: number): boolean {
  for (const b of TOLL_BOOTHS) {
    const rx = x - b.x
    const rz = z - b.z
    if (rx * rx + rz * rz > 900) continue // 30m より遠ければ対象外
    const along = rx * b.dx + rz * b.dz
    if (along < -10 || along > 10) continue
    const side = -rx * b.dz + rz * b.dx
    if (Math.abs(side) < b.width / 2 + 2.5) return true
  }
  return false
}
