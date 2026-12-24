"""compare_landmarks / validation_v2 純粋ロジックのテスト (bpy 不要)。

実行: python3 tests/test_compare_logic.py   (plain runner)
      python3 -m pytest tests/test_compare_logic.py -q  (pytest があれば)
合成データでカメラ推定が既知カメラを復元できること、誤差統計、IoU、
フォールバック点、メッシュ品質関数の基本動作を検証する。
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import numpy as np

import compare_landmarks as cl
import validation_v2 as vv


def _synthetic_points():
    """車体らしく分布した合成 3D 点群 (寸法内)。"""
    pts = []
    for x in (-0.65, -0.3, 0.0, 0.3, 0.65):
        for y in (-1.6, -1.18, -0.5, 0.4, 1.22, 1.6):
            for z in (0.05, 0.55, 1.08, 1.60):
                pts.append((x, y, z))
    return np.array(pts, dtype=float)


def test_nelder_mead_quadratic():
    x, f, _ = cl.nelder_mead(lambda v: float((v[0] - 1.5) ** 2
                                             + 3.0 * (v[1] + 2.0) ** 2),
                             [0.0, 0.0], [0.5, 0.5])
    assert abs(x[0] - 1.5) < 1e-4 and abs(x[1] + 2.0) < 1e-4 and f < 1e-8


def test_camera_recovery_known_camera():
    """既知カメラで投影した合成点から、カメラを復元できること。"""
    aspect = 1280 / 959
    truth = cl.Camera(az=math.radians(-38), el=math.radians(9), dist=7.5,
                      focal=1.25, cx=0.52, cy=0.47, roll=math.radians(0.8))
    pts = _synthetic_points()
    uv, depth = truth.project(pts, aspect)
    assert np.all(depth > 0)
    fitted, _ = cl.fit_camera(pts, uv, aspect, az_hint_deg=-38)
    assert abs(math.degrees(fitted.az) - (-38)) < 1.0, fitted.describe()
    assert abs(math.degrees(fitted.el) - 9) < 1.0
    assert abs(fitted.dist - 7.5) < 0.4
    assert abs(fitted.focal - 1.25) < 0.05
    uv2, _ = fitted.project(pts, aspect)
    rms = float(np.sqrt(np.mean(np.sum((uv2 - uv) ** 2, axis=1))))
    assert rms < 0.002, rms


def test_camera_recovery_no_hint_rear():
    """ヒント無し多起点でも後方斜めカメラを復元できること。"""
    aspect = 640 / 480
    truth = cl.Camera(az=math.radians(-135), el=math.radians(12), dist=6.0,
                      focal=1.0, cx=0.5, cy=0.5)
    pts = _synthetic_points()
    uv, _ = truth.project(pts, aspect)
    fitted, _ = cl.fit_camera(pts, uv, aspect, az_hint_deg=None)
    uv2, _ = fitted.project(pts, aspect)
    rms = float(np.sqrt(np.mean(np.sum((uv2 - uv) ** 2, axis=1))))
    assert rms < 0.003, (rms, fitted.describe())
    assert abs(math.degrees(fitted.az) - (-135)) < 2.0


def test_error_stats():
    st = cl.error_stats([0.01, 0.02, 0.03, 0.04, 0.10])
    assert st["count"] == 5
    assert abs(st["mean"] - 0.04) < 1e-9
    assert abs(st["median"] - 0.03) < 1e-9
    assert abs(st["max"] - 0.10) < 1e-9
    assert 0.04 < st["p95"] <= 0.10
    assert cl.error_stats([])["mean"] is None


def test_normalized_error_aspect():
    # aspect=2 (横長): dy=0.1 はピクセル換算で dx=0.05 相当
    e = cl.normalized_error((0.5, 0.6), (0.5, 0.5), aspect=2.0,
                            body_width_norm=0.5)
    assert abs(e - 0.1) < 1e-12
    e2 = cl.normalized_error((0.55, 0.5), (0.5, 0.5), aspect=2.0,
                             body_width_norm=0.5)
    assert abs(e2 - 0.1) < 1e-12


def test_silhouette_iou_identical_and_half():
    size = (200, 200)
    square = [(0.25, 0.25), (0.75, 0.25), (0.75, 0.75), (0.25, 0.75)]
    mask = cl.polygon_mask(square, size)
    same = cl.silhouette_iou(mask, square, body_width_px=100)
    assert same["iou"] > 0.99
    assert same["contour_mean_px"] < 1.0
    # 半分だけ重なるマスク: IoU = 0.5 / 1.5 = 1/3
    shifted = [(0.5, 0.25), (1.0, 0.25), (1.0, 0.75), (0.5, 0.75)]
    mask2 = cl.polygon_mask(shifted, size)
    half = cl.silhouette_iou(mask2, square, body_width_px=100)
    assert abs(half["iou"] - 1.0 / 3.0) < 0.02, half
    assert half["contour_mean_norm_by_body_width"] > 0.05
    # 完全に離れたマスク: IoU=0
    far = [(0.0, 0.0), (0.1, 0.0), (0.1, 0.1), (0.0, 0.1)]
    assert cl.silhouette_iou(cl.polygon_mask(far, size), square)["iou"] == 0.0


def test_convex_hull():
    hull = cl.convex_hull([(0, 0), (1, 0), (1, 1), (0, 1), (0.5, 0.5)])
    assert len(hull) == 4


def test_fallback_points_from_dimensions():
    # 前輪中心: 左側面写真では左前輪 (-X, 前軸, タイヤ半径高)
    canon, xyz = cl.fallback_point("white_front_diagonal", "front_tire_center")
    assert canon == "front_left_tire_center"
    assert xyz[0] < 0 and abs(xyz[1] - (-1.1775)) < 1e-9
    assert abs(xyz[2] - 0.2685) < 1e-9
    # 正面写真の left_tire は画像左 = プロジェクト座標の左 (-X)
    canon, xyz = cl.fallback_point("white_front", "left_tire_center")
    assert canon == "front_left_tire_center" and xyz[0] < 0
    # ルーフ最高点は全高
    _, xyz = cl.fallback_point("white_rear_side", "roof_highest_visible")
    assert abs(xyz[2] - 1.735) < 1e-9
    # 細部 (グリル等) はフォールバックに無い = 評価不能として記録される
    assert cl.fallback_point("white_front", "upper_grille_tl") is None
    # 本体 MODEL_LANDMARKS が優先される
    xyz, source, _ = cl.resolve_model_point(
        "white_front_diagonal", "front_tire_center",
        {"front_left_tire_center": (-0.60, -1.18, 0.27)})
    assert source == "model" and xyz == (-0.60, -1.18, 0.27)
    xyz, source, _ = cl.resolve_model_point(
        "white_front_diagonal", "front_tire_center", {})
    assert source == "fallback"


def test_region_classification():
    assert cl.region_of("front_tire_center") == "wheels_arches"
    assert cl.region_of("windshield_tl") == "glass"
    assert cl.region_of("near_headlight_top") == "front_face"
    assert cl.region_of("beltline_mid") == "side_body"


def test_mesh_quality_cube_and_defects():
    # 単位立方体 (外向き)
    v = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
         (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
         (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    q = vv.mesh_quality(v, f)
    assert q["degenerate_faces"] == 0 and q["boundary_edges"] == 0
    assert q["nonmanifold_edges"] == 0 and q["duplicate_faces"] == 0
    assert abs(q["signed_volume_m3"] - 1.0) < 1e-9
    assert not q["inverted_volume_suspect"]
    # 反転した立方体
    q2 = vv.mesh_quality(v, [tuple(reversed(face)) for face in f])
    assert q2["inverted_volume_suspect"]
    # 縮退面 + 重複面 + 境界辺
    q3 = vv.mesh_quality(v, f + [(0, 0, 1), f[0]])
    assert q3["degenerate_faces"] >= 1 and q3["duplicate_faces"] == 1
    # 開いた平面: 境界辺 4
    q4 = vv.mesh_quality([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)],
                         [(0, 1, 2, 3)])
    assert q4["boundary_edges"] == 4
    # 細長三角形
    q5 = vv.mesh_quality([(0, 0, 0), (1, 0, 0), (0.5, 0.001, 0)],
                         [(0, 1, 2)])
    assert q5["skinny_triangles"] == 1
    # 重複頂点
    q6 = vv.mesh_quality(v + [(0, 0, 0)], f)
    assert q6["duplicate_vertices"] == 1


def test_symmetry_and_boundary_allowance():
    pts = [(0.5, 0, 0), (-0.5, 0, 0), (0.6, 1, 0.5), (-0.6, 1, 0.5)]
    st = vv.symmetry_stats(pts)
    assert st["unmatched_vertices"] == 0
    st2 = vv.symmetry_stats(pts + [(0.7, 2, 0)])
    assert st2["unmatched_vertices"] == 1
    assert vv.boundary_allowance("Glass_OPEN", {})[0] is True
    assert vv.boundary_allowance("Door_L", {"allow_boundary": True,
                                             "allow_boundary_reason": "窓開口"}) \
        == (True, "窓開口")
    assert vv.boundary_allowance("Door_L", {})[0] is False


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items())
             if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print(f"PASS {name}")
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print(f"FAIL {name}: {exc!r}")
    print(f"{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)
