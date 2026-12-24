# 特徴点定量比較 (compare_landmarks.py)

- モデル特徴点: MODEL_LANDMARKS loaded (93 points)
- 誤差の単位: 画像内車体幅比 (実車特徴点の x 範囲 = 車体幅として正規化)
- カメラ調整点 (車輪中心/ルーフ端/アーチ頂点) は評価から除外

> 一部の点は本体 MODEL_LANDMARKS に無く、寸法由来フォールバックで補完 (点ごとの source を JSON に記録)。

| 写真 | 状態 | 評価点数 | 平均 | 中央値 | 95%ile | 最大 | 調整点平均 | 評価不能 | IoU |
|---|---|---|---|---|---|---|---|---|---|
| white_front_diagonal | ok | 75 | 0.0365 | 0.0298 | 0.0891 | 0.1184 | 0.0387 | 1 | - |
| white_rear_side | ok | 71 | 0.0640 | 0.0378 | 0.2258 | 0.2850 | 0.0419 | 1 | - |
| white_front | ok | 64 | 0.0896 | 0.0829 | 0.1842 | 0.2076 | 0.0372 | 2 | - |
| silver_rear_diagonal | ok | 69 | 0.1476 | 0.1072 | 0.3860 | 0.4182 | 0.0547 | 2 | - |

## white_front_diagonal (白・フロント斜め（左側面+前面、走行中）)

- カメラ: 方位 -30.44° / 仰角 2.44° / 距離 8.289 m / 焦点 2.1658 (画像幅比) / 主点 [0.4325, 0.4609]
- 点数: 全 89 / 解決 88 (model 87, fallback 1) / 評価不能 1

| 部位 | 件数 | 平均 | 中央値 | 最大 |
|---|---|---|---|---|
| bumpers_plate | 8 | 0.0385 | 0.0344 | 0.0909 |
| front_face | 22 | 0.0468 | 0.0422 | 0.1184 |
| glass | 16 | 0.0329 | 0.0282 | 0.0976 |
| mirrors | 3 | 0.0325 | 0.0284 | 0.0565 |
| pillars | 8 | 0.0267 | 0.0225 | 0.0476 |
| roof | 3 | 0.0587 | 0.0497 | 0.1027 |
| side_body | 9 | 0.0233 | 0.0213 | 0.0476 |
| wheels_arches | 6 | 0.0289 | 0.0269 | 0.0450 |

誤差上位: hood_front_left=0.1184, antenna_base=0.1027, windshield_tr=0.0976, front_bumper_bottom_near=0.0909, near_headlight_outer_tip=0.0883
- シルエット IoU: スキップ (no model mask image (--mask-dir / <photo_id>.png))
- 評価不能理由: no model landmark and no dimension-derived fallback x1

## white_rear_side (白・リア斜め側面（右向き、左側面+後面寄り）)

- カメラ: 方位 -119.41° / 仰角 -0.74° / 距離 7.735 m / 焦点 1.4227 (画像幅比) / 主点 [0.5752, 0.5433]
- 点数: 全 84 / 解決 83 (model 83, fallback 0) / 評価不能 1

| 部位 | 件数 | 平均 | 中央値 | 最大 |
|---|---|---|---|---|
| bumpers_plate | 9 | 0.0967 | 0.0618 | 0.2840 |
| front_face | 4 | 0.0582 | 0.0666 | 0.0815 |
| glass | 16 | 0.0668 | 0.0322 | 0.2275 |
| mirrors | 3 | 0.0430 | 0.0434 | 0.0775 |
| pillars | 8 | 0.0251 | 0.0282 | 0.0410 |
| rear_face | 8 | 0.1057 | 0.0627 | 0.2439 |
| roof | 4 | 0.1574 | 0.1437 | 0.2850 |
| side_body | 13 | 0.0275 | 0.0150 | 0.1016 |
| wheels_arches | 6 | 0.0345 | 0.0370 | 0.0488 |

誤差上位: roof_highest_visible=0.2850, rear_bumper_corner=0.2840, rear_gate_bottom_left=0.2439, rear_glass_bl=0.2275, rear_reflector=0.2241
- シルエット IoU: スキップ (no model mask image (--mask-dir / <photo_id>.png))
- 評価不能理由: no model landmark and no dimension-derived fallback x1

## white_front (白・真正面)

- カメラ: 方位 0.0° / 仰角 3.93° / 距離 5.977 m / 焦点 1.8376 (画像幅比) / 主点 [0.5, 0.4662]
- 点数: 全 73 / 解決 71 (model 67, fallback 4) / 評価不能 2

| 部位 | 件数 | 平均 | 中央値 | 最大 |
|---|---|---|---|---|
| bumpers_plate | 9 | 0.1517 | 0.1621 | 0.2076 |
| front_face | 25 | 0.1008 | 0.1003 | 0.1676 |
| glass | 6 | 0.0403 | 0.0428 | 0.0673 |
| mirrors | 6 | 0.0437 | 0.0493 | 0.0522 |
| pillars | 4 | 0.0231 | 0.0231 | 0.0298 |
| roof | 2 | 0.0687 | 0.0687 | 0.0687 |
| side_body | 2 | 0.0628 | 0.0628 | 0.0628 |
| wheels_arches | 10 | 0.0991 | 0.0743 | 0.1828 |

誤差上位: plate_bl=0.2076, plate_tl=0.1884, plate_center=0.1845, plate_br=0.1844, left_arch_apex_visible=0.1828
- シルエット IoU: スキップ (no model mask image (--mask-dir / <photo_id>.png))
- 評価不能理由: no model landmark and no dimension-derived fallback x2

## silver_rear_diagonal (銀・リア斜め（左側面+後面）)

- カメラ: 方位 139.12° / 仰角 3.99° / 距離 5.87 m / 焦点 1.5365 (画像幅比) / 主点 [0.299, 0.4723]
- 点数: 全 82 / 解決 80 (model 80, fallback 0) / 評価不能 2

| 部位 | 件数 | 平均 | 中央値 | 最大 |
|---|---|---|---|---|
| bumpers_plate | 8 | 0.1162 | 0.1210 | 0.1805 |
| glass | 18 | 0.1494 | 0.1032 | 0.4182 |
| mirrors | 1 | 0.3964 | 0.3964 | 0.3964 |
| pillars | 8 | 0.1905 | 0.1717 | 0.4159 |
| rear_face | 10 | 0.0718 | 0.0730 | 0.1682 |
| roof | 6 | 0.1698 | 0.1613 | 0.3704 |
| side_body | 12 | 0.2208 | 0.2555 | 0.4032 |
| wheels_arches | 6 | 0.0435 | 0.0396 | 0.0687 |

誤差上位: front_window_bl=0.4182, a_pillar_bottom=0.4159, beltline_front=0.4032, mirror_visible_center=0.3964, antenna_base=0.3704
- シルエット IoU: スキップ (no model mask image (--mask-dir / <photo_id>.png))
- 評価不能理由: no model landmark and no dimension-derived fallback x2

注: 実車特徴点は目視推定 (±0.005-0.03 正規化座標) のため、誤差の下限はその推定誤差に制限される。斜め写真のピクセル比を実寸に変換しないこと。
