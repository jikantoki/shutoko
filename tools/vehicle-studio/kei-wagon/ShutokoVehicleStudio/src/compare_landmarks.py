"""定量比較: 実車特徴点 (landmarks.json) vs モデル特徴点の透視投影誤差。

bpy 不要。通常 python3 (numpy / PIL) で実行する。scipy / OpenCV 不使用
(Nelder-Mead は自前実装)。

使い方:
    python3 src/compare_landmarks.py \
        --landmarks ../../research/landmarks.json \
        --out reports/compare_v2/ [--photo-dir DIR] [--mask-dir DIR] \
        [--model-landmarks src/landmarks_model.py]

モデル特徴点の受け渡し規約 (本体担当):
    src/landmarks_model.py に MODEL_LANDMARKS: dict[str, (x, y, z)] を置く。
    キーは (a) 写真側特徴点名そのまま (例 "front_tire_center"), または
    (b) 本ファイルの canonical 名 (例 "front_left_tire_center") のどちらでもよい。
    座標は Blender 軸 (+X右 / -Y前方 / +Z上方, 原点=地面・車体中心, メートル)。
    MODEL_LANDMARKS が無い/点が無い場合は、寸法から導出できる主要点のみの
    フォールバック定義 (下記 FALLBACK_*) を使う。フォールバックは暫定値であり、
    結果 JSON/Markdown に点ごとの出所 (model / fallback) を必ず記録する。
    目標画像座標をモデル測定値に使うことはしない (フォールバックは寸法のみ)。

カメラ推定:
    写真ごとに透視投影カメラ (方位/仰角/距離/焦点距離/主点オフセット/ロール)
    を、信頼点 (車輪中心・ルーフ端・アーチ頂点) だけで最適化し、それ以外の
    点を評価用に分離する。評価点はカメラ調整に一切使わない。

出力 (公開安全):
    既定では実車写真を使わず、白背景に点のみの誤差ベクトル図/散布図を出す。
    --photo-dir 指定時のみ写真へ重ねた版を *_LOCAL_ONLY.png として追加生成する。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import sys
from dataclasses import dataclass, field

import numpy as np

# --- 車両寸法 (タスク仕様 = カタログ値。dimensions.py の駅位置も併用) ----------
LENGTH = 3.395            # y: -1.6975 .. +1.6975
WIDTH = 1.475             # x: -0.7375 .. +0.7375
HEIGHT = 1.735            # z: 0 .. 1.735
FRONT_AXLE_Y = -1.1775
REAR_AXLE_Y = 1.2225      # WB 2.40
TYRE_R = 0.537 / 2.0
TYRE_HALF_W = 0.165 / 2.0          # 165/55R14
# タイヤ中心 |x|: 外側面がフェンダー面 (0.7375) より少し内側という仮定。
# 実測トレッドが分かったらここを更新する (フォールバック専用の仮定)。
TYRE_CENTER_X = 0.63
BELT_Z = 1.08
WINDOW_TOP_Z = 1.60
ROOF_Z = HEIGHT
# dimensions.py 由来の縦方向駅 (モデル側寸法。画像からは取っていない)
Y_COWL = -0.95
Y_ROOF_FRONT = -0.42
Y_ROOF_REAR = 1.56
Y_HOOD_FRONT = -1.585
PILLAR_Y = {"a_bottom": -0.88, "a_top": -0.48, "b": -0.01, "c": 0.88,
            "d_bottom": 1.52, "d_top": 1.46}
ARCH = {"front": (0.345, 0.328), "rear": (0.335, 0.318)}  # (radius_y, radius_z)

# 写真ごとの見えている側と初期方位 (度)。az=0: 正面(-Y側), -90: 左側面(-X側),
# +90: 右側面, 180: 後面。初期値に過ぎず、最適化で動く。
# near_side: 写真で手前に見える側面のモデル座標での x 符号。
# 白2枚は -X 側、銀は +X 側が手前 (画像レイアウトから判定。landmarks.json の
# 「左側面」表記とは銀のみ一致する。モデル座標では -X が物理的な右側に当たる)。
PHOTO_HINTS = {
    "white_front_diagonal": {"az_deg": -38.0, "near_side": -1},
    "white_rear_side": {"az_deg": -102.0, "near_side": -1},
    "white_front": {"az_deg": 0.0, "near_side": 0},
    "silver_rear_diagonal": {"az_deg": 138.0, "near_side": +1},
}

# カメラ調整用 (信頼点)。評価点と分離する。前面/後面中心点を含めるのは、
# 左右対称な点だけでは正面/後面の方位が決まらないため。
CALIBRATION_SUBSTRINGS = ("tire_center", "arch_apex", "arch_front_edge",
                          "arch_rear_edge", "roof_highest", "roof_rear_top",
                          "roof_front_top", "roof_tl", "roof_tr",
                          "roof_side_front_corner", "bumper_bottom_center",
                          "gate_bottom_center", "hood_front_center")


def is_calibration(name):
    # *_visible は見かけの輪郭点 (アーチ頂点・ルーフ最高点等) で固定の3D点に
    # 対応しないため、カメラ調整には使わない
    if "visible" in name:
        return False
    if name.endswith("tire_top"):
        return True
    return any(k in name for k in CALIBRATION_SUBSTRINGS)
# シルエット外形から除く点 (車体輪郭ではないもの)
OUTLINE_EXCLUDE_SUBSTRINGS = ("mirror", "antenna", "wiper")


# ---------------------------------------------------------------------------
# Nelder-Mead (自前実装, scipy 不使用)
# ---------------------------------------------------------------------------
def nelder_mead(func, x0, step, max_iter=4000, tol=1e-10):
    """標準 Nelder-Mead。戻り値 (x_best, f_best, n_iter)。"""
    n = len(x0)
    simplex = [np.array(x0, dtype=float)]
    for i in range(n):
        p = np.array(x0, dtype=float)
        p[i] += step[i]
        simplex.append(p)
    vals = [float(func(p)) for p in simplex]
    alpha, gamma, rho, sigma = 1.0, 2.0, 0.5, 0.5
    for it in range(max_iter):
        order = np.argsort(vals)
        simplex = [simplex[i] for i in order]
        vals = [vals[i] for i in order]
        if (max(abs(vals[i] - vals[0]) for i in range(1, n + 1)) < tol
                and max(float(np.max(np.abs(simplex[i] - simplex[0])))
                        for i in range(1, n + 1)) < 1e-7):
            return simplex[0], vals[0], it
        centroid = np.mean(simplex[:-1], axis=0)
        xr = centroid + alpha * (centroid - simplex[-1])
        fr = float(func(xr))
        if fr < vals[0]:
            xe = centroid + gamma * (xr - centroid)
            fe = float(func(xe))
            if fe < fr:
                simplex[-1], vals[-1] = xe, fe
            else:
                simplex[-1], vals[-1] = xr, fr
        elif fr < vals[-2]:
            simplex[-1], vals[-1] = xr, fr
        else:
            if fr < vals[-1]:
                xc = centroid + rho * (xr - centroid)
            else:
                xc = centroid - rho * (centroid - simplex[-1])
            fc = float(func(xc))
            if fc < min(fr, vals[-1]):
                simplex[-1], vals[-1] = xc, fc
            else:
                for i in range(1, n + 1):
                    simplex[i] = simplex[0] + sigma * (simplex[i] - simplex[0])
                    vals[i] = float(func(simplex[i]))
    order = np.argsort(vals)
    return simplex[order[0]], vals[order[0]], max_iter


# ---------------------------------------------------------------------------
# カメラモデル
# ---------------------------------------------------------------------------
@dataclass
class Camera:
    """透視投影カメラ。パラメータベクトル:
    [az_rad, el_rad, log_dist, log_focal, cx, cy, roll_rad]
    focal は画像幅で正規化した焦点距離 (f_px / W)。cx, cy は正規化主点。
    注視点は車体中心 (0, 0, 0.85) 固定で、構図のずれは主点オフセットで吸収。
    """
    az: float = 0.0
    el: float = 0.12
    dist: float = 8.0
    focal: float = 1.2
    cx: float = 0.5
    cy: float = 0.5
    roll: float = 0.0
    target: tuple = (0.0, 0.0, 0.85)

    def to_vec(self):
        return np.array([self.az, self.el, math.log(self.dist),
                         math.log(self.focal), self.cx, self.cy, self.roll])

    @classmethod
    def from_vec(cls, v, target=(0.0, 0.0, 0.85)):
        return cls(az=float(v[0]), el=float(v[1]), dist=float(math.exp(v[2])),
                   focal=float(math.exp(v[3])), cx=float(v[4]), cy=float(v[5]),
                   roll=float(v[6]), target=tuple(target))

    def position(self):
        d = np.array([math.cos(self.el) * math.sin(self.az),
                      -math.cos(self.el) * math.cos(self.az),
                      math.sin(self.el)])
        return np.array(self.target, dtype=float) + self.dist * d

    def basis(self):
        """(right, up, forward) カメラ基底 (ワールド座標)。"""
        pos = self.position()
        fwd = np.array(self.target, dtype=float) - pos
        fwd = fwd / np.linalg.norm(fwd)
        world_up = np.array([0.0, 0.0, 1.0])
        right = np.cross(fwd, world_up)
        n = np.linalg.norm(right)
        if n < 1e-9:  # 真上/真下 (通常起きない)
            right = np.array([1.0, 0.0, 0.0])
        else:
            right = right / n
        up = np.cross(right, fwd)
        if abs(self.roll) > 0:
            c, s = math.cos(self.roll), math.sin(self.roll)
            right, up = c * right + s * up, -s * right + c * up
        return right, up, fwd

    def project(self, points_xyz, aspect):
        """(N,3) -> (uv (N,2) 正規化座標, depth (N,))。aspect = W/H。"""
        pts = np.asarray(points_xyz, dtype=float).reshape(-1, 3)
        right, up, fwd = self.basis()
        rel = pts - self.position()
        xc = rel @ right
        yc = rel @ up
        zc = rel @ fwd
        with np.errstate(divide="ignore", invalid="ignore"):
            u = self.cx + self.focal * xc / zc
            v = self.cy - self.focal * aspect * yc / zc
        return np.stack([u, v], axis=1), zc

    def describe(self):
        return {"azimuth_deg": round(math.degrees(self.az), 2),
                "elevation_deg": round(math.degrees(self.el), 2),
                "distance_m": round(self.dist, 3),
                "focal_norm_width": round(self.focal, 4),
                "principal_point": [round(self.cx, 4), round(self.cy, 4)],
                "roll_deg": round(math.degrees(self.roll), 3),
                "target": list(self.target),
                "position_m": [round(float(v), 3) for v in self.position()]}


def _camera_loss(vec, pts3d, uv_target, aspect, az_hint_deg=None):
    cam = Camera.from_vec(vec)
    # 事前分布/範囲ペナルティ。信頼点が少ないと「遠距離+望遠」の退化解や
    # 方位の取り違えに陥るため、通常の自動車写真の範囲へ弱く引き戻す。
    # 重みは残差項 (1点あたり ~1e-4) と同程度で、データが決める方向は妨げない。
    pen = 0.0
    pen += 0.004 * (math.log(cam.focal / 1.25)) ** 2
    pen += 0.002 * (math.log(cam.dist / 8.0)) ** 2
    pen += 0.002 * ((cam.el - math.radians(8)) / math.radians(15)) ** 2
    if az_hint_deg is not None:
        d_az = (cam.az - math.radians(az_hint_deg) + math.pi) % (2 * math.pi) - math.pi
        pen += 0.0012 * (d_az / math.radians(30)) ** 2
    pen += 0.05 * max(0.0, abs(cam.el) - math.radians(40)) ** 2
    pen += 0.05 * max(0.0, math.radians(-8) - cam.el) ** 2
    pen += 0.01 * max(0.0, 3.0 - cam.dist) ** 2 + 0.001 * max(0.0, cam.dist - 25.0) ** 2
    pen += 0.01 * max(0.0, 0.35 - cam.focal) ** 2 + 0.01 * max(0.0, cam.focal - 2.8) ** 2
    pen += 0.005 * ((cam.cx - 0.5) ** 2 + (cam.cy - 0.5) ** 2)
    pen += 0.008 * (cam.roll / math.radians(2.5)) ** 2
    uv, depth = cam.project(pts3d, aspect)
    if np.any(depth <= 0.1) or not np.all(np.isfinite(uv)):
        return 1e6 + pen
    # アスペクト補正した残差 (画像幅=1 の単位に揃える)
    resid = (uv - uv_target) * np.array([1.0, 1.0 / aspect])
    r2 = np.sum(resid ** 2, axis=1)
    delta = 0.03  # Huber しきい値 (目視推定誤差 ~0.01-0.03 に対応)
    huber = np.where(np.sqrt(r2) <= delta, 0.5 * r2,
                     delta * (np.sqrt(r2) - 0.5 * delta))
    return float(np.sum(huber) + pen)


def fit_camera(pts3d, uv_target, aspect, az_hint_deg=None):
    """信頼点のみでカメラを推定。多起点 Nelder-Mead で局所解を避ける。"""
    pts3d = np.asarray(pts3d, dtype=float)
    uv_target = np.asarray(uv_target, dtype=float)
    if len(pts3d) < 4:
        raise ValueError(f"camera fit needs >=4 calibration points, got {len(pts3d)}")
    if az_hint_deg is not None:
        starts = [(az_hint_deg, 7.0, 1.1), (az_hint_deg, 11.0, 1.7),
                  (az_hint_deg - 30, 8.0, 1.25), (az_hint_deg + 30, 8.0, 1.25),
                  (az_hint_deg, 4.5, 0.75), (az_hint_deg, 14.0, 2.2)]
    else:
        starts = [(az, 8.0, 1.25) for az in range(-180, 180, 30)]
    best = None
    for az_deg, dist, focal in starts:
        if True:
            cam0 = Camera(az=math.radians(az_deg), el=math.radians(8),
                          dist=dist, focal=focal)
            step = [math.radians(6), math.radians(4), 0.25, 0.25, 0.05, 0.05,
                    math.radians(1)]
            x, f, _ = nelder_mead(
                lambda v: _camera_loss(v, pts3d, uv_target, aspect, az_hint_deg),
                cam0.to_vec(), step, max_iter=1800)
            if best is None or f < best[1]:
                best = (x, f)
    # 仕上げの再最適化 (小さいステップ)
    x, f, _ = nelder_mead(lambda v: _camera_loss(v, pts3d, uv_target, aspect, az_hint_deg),
                          best[0], [math.radians(1), math.radians(0.7), 0.05,
                                    0.05, 0.01, 0.01, math.radians(0.3)],
                          max_iter=1800)
    return Camera.from_vec(x), float(f)


# ---------------------------------------------------------------------------
# フォールバック特徴点 (寸法のみから導出。主要構造点に限定)
# ---------------------------------------------------------------------------
def _side_word(sign):
    return "left" if sign < 0 else "right"


def fallback_point(photo_id, name):
    """写真側特徴点名 -> (canonical名, (x,y,z)) or None。

    寸法 (カタログ値 + dimensions.py の駅) から導出できる点だけを返す。
    ランプ/グリル/プレート/ハンドル等の細部は返さない (本体の
    MODEL_LANDMARKS が提供するまで評価不能として記録される)。
    側の解釈: 側面写真は左側面 (-X) が手前。white_front の left_/right_ は
    画像上の左右で、プロジェクト座標では画像左 = -X (左)、画像右 = +X。
    """
    hint = PHOTO_HINTS.get(photo_id, {"near_side": -1})
    near = hint["near_side"] or -1          # 手前側の符号 (正面写真では未使用)
    front_view = (photo_id == "white_front")
    s = near                                 # 手前側面の x 符号
    hw = WIDTH / 2.0

    def tire(axle, side_sign, kind):
        y = FRONT_AXLE_Y if axle == "front" else REAR_AXLE_Y
        x = side_sign * TYRE_CENTER_X
        z = TYRE_R
        canon = f"{axle}_{_side_word(side_sign)}_tire_{kind}"
        if kind == "center":
            return canon, (x, y, z)
        if kind == "top" or kind == "top_visible":
            return canon, (x, y, z + TYRE_R)
        if kind == "bottom":
            return canon, (x, y, 0.0)
        if kind == "left" or kind == "right":
            if front_view:
                # 画像左 = -X 方向。タイヤ幅方向の端
                dx = -TYRE_HALF_W if kind == "left" else TYRE_HALF_W
                return canon, (x + dx, y, z)
            # 側面系: 白写真は画像左=後方(+Y)、銀は画像左=前方(-Y)
            dy = (TYRE_R if kind == "left" else -TYRE_R) * (1 if s < 0 else -1)
            return canon, (x, y + dy, z)
        return None

    # --- タイヤ ---
    for prefix, axle, side_sign in (
            ("front_tire_", "front", s), ("rear_tire_", "rear", s),
            ("near_rear_tire_", "rear", s), ("far_front_tire_", "front", -s),
            ("left_tire_", "front", -1), ("right_tire_", "front", +1)):
        if name.startswith(prefix):
            return tire(axle, side_sign, name[len(prefix):])

    # --- ホイールアーチ ---
    for prefix, axle, side_sign in (
            ("front_arch_", "front", s), ("rear_arch_", "rear", s),
            ("near_rear_arch_", "rear", s), ("far_front_arch_", "front", -s),
            ("left_arch_", "front", -1), ("right_arch_", "front", +1)):
        if name.startswith(prefix):
            kind = name[len(prefix):]
            y = FRONT_AXLE_Y if axle == "front" else REAR_AXLE_Y
            ry, rz = ARCH[axle]
            x = side_sign * (hw - 0.01)
            canon = f"{axle}_{_side_word(side_sign)}_arch_{kind}"
            if kind in ("apex", "apex_visible"):
                return canon, (x, y, TYRE_R + rz)
            # 銀では front/rear_edge が画像向き命名 (front=画像右=後方側)
            edge_sign = 1 if s < 0 else -1
            if kind == "front_edge":
                return canon, (x, y - edge_sign * ry, TYRE_R + 0.12)
            if kind == "rear_edge":
                return canon, (x, y + edge_sign * ry, TYRE_R + 0.12)
            return None

    # --- ルーフ ---
    roof = {
        "roof_highest_visible": ("roof_highest", (0.0, 0.35, ROOF_Z)),
        "roof_highest_center": ("roof_highest", (0.0, 0.35, ROOF_Z)),
        "roof_rear_top": ("roof_rear_top", (s * 0.55, Y_ROOF_REAR, ROOF_Z - 0.035)),
        "roof_rear_top_near": ("roof_rear_top", (s * 0.55, Y_ROOF_REAR, ROOF_Z - 0.035)),
        "roof_front_top": ("roof_front_top", (s * 0.55, Y_ROOF_FRONT, WINDOW_TOP_Z + 0.04)),
        "roof_front_top_windshield": ("roof_front_top_far",
                                      (-s * 0.55, Y_ROOF_FRONT, WINDOW_TOP_Z + 0.04)),
        "roof_front_visible": ("roof_front_top",
                               (s * 0.55, Y_ROOF_FRONT, WINDOW_TOP_Z + 0.04)),
        "roof_side_front_corner": ("roof_front_top",
                                   (s * 0.58, Y_ROOF_FRONT, WINDOW_TOP_Z + 0.03)),
        "roof_side_mid": ("roof_side_mid", (s * 0.60, 0.55, ROOF_Z - 0.05)),
        "roof_tl": ("roof_left_front_corner", (-0.58, Y_ROOF_FRONT, WINDOW_TOP_Z + 0.05)),
        "roof_tr": ("roof_right_front_corner", (0.58, Y_ROOF_FRONT, WINDOW_TOP_Z + 0.05)),
        "roof_left_edge_mid": ("roof_left_edge_mid", (-0.62, 0.35, ROOF_Z - 0.06)),
        "roof_right_edge_mid": ("roof_right_edge_mid", (0.62, 0.35, ROOF_Z - 0.06)),
    }
    if name in roof:
        return roof[name]

    # --- フロントガラス (tl/bl = 画像左側の柱, tr/br = 画像右側) ---
    if name.startswith("windshield_"):
        kind = name[len("windshield_"):]
        # tl/bl は手前側 (正面写真では画像左 = -X)
        left_sign = s
        top = {"y": Y_ROOF_FRONT - 0.03, "z": WINDOW_TOP_Z, "x": 0.57}
        bot = {"y": Y_COWL + 0.03, "z": BELT_Z - 0.06, "x": 0.63}
        table = {
            "tl": (left_sign * top["x"], top["y"], top["z"]),
            "tr": (-left_sign * top["x"], top["y"], top["z"]),
            "bl": (left_sign * bot["x"], bot["y"], bot["z"]),
            "br": (-left_sign * bot["x"], bot["y"], bot["z"]),
            "top_center": (0.0, top["y"], top["z"]),
            "bottom_center": (0.0, bot["y"], bot["z"]),
        }
        if kind in table:
            return f"windshield_{kind}", table[kind]
        return None

    # --- リアガラス ---
    if name.startswith("rear_glass_"):
        kind = name[len("rear_glass_"):]
        # リア斜め: 画像左 = 左側 (-X) 寄り
        top = {"y": Y_ROOF_REAR + 0.02, "z": WINDOW_TOP_Z - 0.02, "x": 0.54}
        bot = {"y": 1.66, "z": BELT_Z + 0.02, "x": 0.60}
        table = {
            "tl": (s * top["x"], top["y"], top["z"]),
            "tr": (-s * top["x"], top["y"], top["z"]),
            "bl": (s * bot["x"], bot["y"], bot["z"]),
            "br": (-s * bot["x"], bot["y"], bot["z"]),
            "top_center": (0.0, top["y"], top["z"]),
            "bottom_center": (0.0, bot["y"], bot["z"]),
        }
        if kind in table:
            return f"rear_glass_{kind}", table[kind]
        return None

    # --- 側面窓 (tl/bl = 後端, tr/br = 前端。側面系写真は後方が画像左) ---
    side_windows = {
        "front_side_window": (-0.86, -0.08), "front_window": (-0.86, -0.08),
        "sliding_window": (0.06, 0.82), "rear_quarter_window": (0.92, 1.14),
    }
    for win, (y_front, y_rear) in side_windows.items():
        if name.startswith(win + "_"):
            kind = name[len(win) + 1:]
            x_top, x_bot = s * 0.63, s * 0.70
            # 白: tl/bl=後端, tr/br=前端。銀は前方が画像左なので逆
            y_l, y_r = (y_rear, y_front) if s < 0 else (y_front, y_rear)
            table = {
                "tl": (x_top, y_l, WINDOW_TOP_Z - 0.02),
                "tr": (x_top, y_r, WINDOW_TOP_Z - 0.02),
                "bl": (x_bot, y_l, BELT_Z),
                "br": (x_bot, y_r, BELT_Z),
            }
            if kind in table:
                return f"{win}_{_side_word(s)}_{kind}", table[kind]
            return None

    # --- ピラー (側面) ---
    for pillar in ("a", "b", "c", "d"):
        if name in (f"{pillar}_pillar_top", f"{pillar}_pillar_bottom"):
            top = name.endswith("_top")
            if pillar == "a":
                y = PILLAR_Y["a_top"] if top else PILLAR_Y["a_bottom"]
            elif pillar == "d":
                y = PILLAR_Y["d_top"] if top else PILLAR_Y["d_bottom"]
            else:
                y = PILLAR_Y[pillar]
            z = WINDOW_TOP_Z if top else BELT_Z
            x = s * (0.63 if top else 0.70)
            return f"{pillar}_pillar_{_side_word(s)}_{'top' if top else 'bottom'}", (x, y, z)
    # ピラー (正面: left = -X)
    for img_side, sign in (("left", -1), ("right", +1)):
        for top in (True, False):
            if name == f"a_pillar_{img_side}_{'top' if top else 'bottom'}":
                y = PILLAR_Y["a_top"] if top else PILLAR_Y["a_bottom"]
                z = WINDOW_TOP_Z if top else BELT_Z
                x = sign * (0.60 if top else 0.66)
                return (f"a_pillar_{_side_word(sign)}_{'top' if top else 'bottom'}",
                        (x, y, z))

    # --- ベルトライン / サイドスカート ---
    belt = {"beltline_front": (s * 0.72, -0.88, BELT_Z),
            "beltline_mid": (s * 0.72, 0.40, BELT_Z),
            "beltline_rear": (s * 0.72, 1.50, BELT_Z),
            "side_skirt_front": (s * 0.70, -0.72, 0.19),
            "side_skirt_rear": (s * 0.70, 0.82, 0.19),
            "side_skirt_bottom_mid": (s * 0.70, 0.05, 0.17)}
    if name in belt:
        return name, belt[name]

    # --- ボンネット ---
    hood = {
        "hood_rear_left": (-0.62, Y_COWL, 0.96), "hood_rear_right": (0.62, Y_COWL, 0.96),
        "hood_front_left": (-0.60, Y_HOOD_FRONT, 0.83),
        "hood_front_right": (0.60, Y_HOOD_FRONT, 0.83),
        "hood_tl_cowl": (-0.62, Y_COWL, 0.96), "hood_tr_cowl": (0.62, Y_COWL, 0.96),
        "hood_front_center": (0.0, Y_HOOD_FRONT, 0.83),
        "hood_rear_cowl": (s * 0.62, Y_COWL, 0.96),
        "hood_front_tip": (s * 0.60, Y_HOOD_FRONT, 0.83),
    }
    if name in hood:
        return name, hood[name]

    # --- バンパー下端 / 最広部 (前面・後面の外形) ---
    fy, ry = -LENGTH / 2.0, LENGTH / 2.0
    bumper = {
        "front_bumper_bottom_near": (s * 0.62, fy, 0.24),
        "front_bumper_bottom_center": (0.0, fy, 0.24),
        "front_bumper_bottom_far": (-s * 0.62, fy, 0.24),
        "front_bumper_corner_far": (-s * (hw - 0.02), fy + 0.06, 0.55),
        "front_bumper_bottom": (s * 0.62, fy, 0.24),
        "front_bumper_corner": (s * (hw - 0.02), fy + 0.06, 0.55),
        "rear_bumper_bottom_near": (s * 0.62, ry, 0.26),
        "rear_bumper_bottom_center": (0.0, ry, 0.26),
        "rear_bumper_bottom_far": (-s * 0.62, ry, 0.26),
        "rear_bumper_bottom": (s * 0.62, ry, 0.26),
        "rear_bumper_corner": (s * (hw - 0.02), ry - 0.06, 0.58),
        "rear_bumper_corner_near": (s * (hw - 0.02), ry - 0.06, 0.58),
        "bumper_left_widest": (-hw, fy + 0.10, 0.55),
        "bumper_right_widest": (hw, fy + 0.10, 0.55),
        "bumper_bottom_left": (-0.62, fy, 0.24),
        "bumper_bottom_center": (0.0, fy, 0.24),
        "bumper_bottom_right": (0.62, fy, 0.24),
        "body_left_shoulder": (-(hw - 0.01), -0.60, BELT_Z),
        "body_right_shoulder": (hw - 0.01, -0.60, BELT_Z),
        "rear_gate_bottom_left": (-0.60, 1.68, 0.55),
        "rear_gate_bottom_right": (0.60, 1.68, 0.55),
        "rear_gate_bottom_near": (s * 0.60, 1.68, 0.55),
        "rear_gate_bottom_center": (0.0, 1.68, 0.55),
        "rear_gate_bottom_far": (-s * 0.60, 1.68, 0.55),
    }
    if name in bumper:
        return name, bumper[name]
    return None


def load_model_landmarks(path):
    """landmarks_model.py から MODEL_LANDMARKS を読む。無ければ {}。"""
    if not path or not os.path.isfile(path):
        return {}, None
    spec = importlib.util.spec_from_file_location("landmarks_model", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    table = getattr(mod, "MODEL_LANDMARKS", None)
    if table is None and hasattr(mod, "get_model_landmarks"):
        table = mod.get_model_landmarks()
    if not isinstance(table, dict):
        return {}, f"{path}: MODEL_LANDMARKS dict not found"
    out = {}
    for k, v in table.items():
        try:
            out[str(k)] = (float(v[0]), float(v[1]), float(v[2]))
        except Exception:
            continue
    return out, None



# ---------------------------------------------------------------------------
# 本体 MODEL_LANDMARKS への alias 解決
# 本体キーは landmarks.json 名に寄せてあるが、意味がずれるものがある:
#   - 側面窓/タイヤ前後端の tl/tr・left/right は本体が車体向き基準、
#     写真が画像向き基準のため左右が入れ替わる
#   - 側面点は本体が -X 側で定義。手前が +X 側の写真では x をミラーする
#   - near_/far_/left_/right_ 接頭辞、プレート/バンパー角等の派生点
# ---------------------------------------------------------------------------
_SIDE_MODEL_PREFIXES = ("front_tire", "rear_tire", "front_arch", "rear_arch",
                        "a_pillar", "b_pillar", "c_pillar", "d_pillar",
                        "front_window", "sliding_window", "quarter_window",
                        "headlight", "fog_center", "mirror_center",
                        "front_door_handle", "sliding_door_handle",
                        "slide_rail", "side_skirt", "beltline", "tail_lamp",
                        "rear_reflector", "front_bumper_corner",
                        "rear_bumper_corner", "antenna_base")


def _swap_lr(suffix):
    return {"tl": "tr", "tr": "tl", "bl": "br", "br": "bl",
            "left": "right", "right": "left"}.get(suffix, suffix)


def model_alias(photo_id, name, model):
    """写真側名前 -> 本体 MODEL_LANDMARKS 由来の xyz or None。
    派生点 (プレート角等) は本体点 + 既知寸法オフセットで作る。"""
    hint = PHOTO_HINTS.get(photo_id, {"near_side": -1})
    near = hint["near_side"] or -1
    mirror_near = near > 0  # 本体側面点 (-X) を +X 側へミラーするか

    def get(key, mirror=False, dx=0.0, dy=0.0, dz=0.0, set_x=None):
        if key not in model:
            return None
        x, y, z = model[key]
        if mirror:
            x = -x
        if set_x is not None:
            x = set_x
        return (x + dx, y + dy, z + dz)

    # 側面窓: 白写真 tl=後上, 本体 tl=前上 -> 左右入れ替え (銀は一致)
    swap = near < 0
    for photo_win, model_win in (("front_side_window", "front_window"),
                                 ("front_window", "front_window"),
                                 ("sliding_window", "sliding_window"),
                                 ("rear_quarter_window", "quarter_window")):
        if name.startswith(photo_win + "_"):
            suffix = name[len(photo_win) + 1:]
            return get(f"{model_win}_{_swap_lr(suffix) if swap else suffix}",
                       mirror=mirror_near)
    # タイヤ前後端: 写真 left=後方(+Y), 本体 left=前方(-Y) -> 入れ替え
    for prefix, axle in (("front_tire_", "front"), ("rear_tire_", "rear"),
                         ("near_rear_tire_", "rear"), ("far_front_tire_", "front")):
        if name.startswith(prefix):
            kind = name[len(prefix):]
            mirror = mirror_near if not prefix.startswith("far_") else not mirror_near
            return get(f"{axle}_tire_{_swap_lr(kind) if swap else kind}",
                       mirror=mirror)
    # 正面写真のタイヤ: left=-X側, right=+X側。left/right 端は幅方向
    for prefix, mirror in (("left_tire_", False), ("right_tire_", True)):
        if name.startswith(prefix):
            kind = name[len(prefix):]
            if kind in ("left", "right"):
                dx = -TYRE_HALF_W if kind == "left" else TYRE_HALF_W
                return get("front_tire_center", mirror=mirror, dx=dx)
            return get(f"front_tire_{kind.replace('_visible', '')}",
                       mirror=mirror)
    # アーチ
    for prefix, axle in (("front_arch_", "front"), ("rear_arch_", "rear"),
                         ("near_rear_arch_", "rear"), ("far_front_arch_", "front"),
                         ("left_arch_", "front"), ("right_arch_", "front")):
        if name.startswith(prefix):
            kind = name[len(prefix):].replace("_visible", "")
            if prefix.startswith("far_"):
                mirror = not mirror_near
            elif prefix == "right_arch_":
                mirror = True
            elif prefix == "left_arch_":
                mirror = False
            else:
                mirror = mirror_near
            if near > 0:  # 銀は front/rear_edge が画像向き命名
                kind = {"front_edge": "rear_edge",
                        "rear_edge": "front_edge"}.get(kind, kind)
            return get(f"{axle}_arch_{kind}", mirror=mirror)
    # ルーフ角: 本体 roof_*_top は中心線。写真は手前/遠側の角
    if name in ("roof_rear_top", "roof_rear_top_near"):
        return get("roof_rear_top", set_x=near * 0.55)
    if name in ("roof_front_top", "roof_front_visible"):
        return get("roof_front_top", set_x=near * 0.55)
    if name == "roof_front_top_windshield":
        return get("windshield_tr" if near < 0 else "windshield_tl")
    if name == "roof_side_front_corner":
        return get("windshield_tl" if near < 0 else "windshield_tr")
    if name in ("roof_highest_visible", "roof_highest_center"):
        return get("roof_highest")
    # ヘッドライト / フォグ / ミラー (near/left = 本体定義側, far/right = ミラー)
    for photo_name, key, mirror in (
            ("near_headlight_outer_tip", "headlight_outer", mirror_near),
            ("near_headlight_inner_tip", "headlight_inner", mirror_near),
            ("near_headlight_top", "headlight_top", mirror_near),
            ("near_headlight_bottom", "headlight_bottom", mirror_near),
            ("far_headlight_outer_tip", "headlight_outer", not mirror_near),
            ("far_headlight_inner_tip", "headlight_inner", not mirror_near),
            ("far_headlight_bottom", "headlight_bottom", not mirror_near),
            ("left_headlight_outer", "headlight_outer", False),
            ("left_headlight_inner", "headlight_inner", False),
            ("left_headlight_top", "headlight_top", False),
            ("left_headlight_bottom", "headlight_bottom", False),
            ("right_headlight_outer", "headlight_outer", True),
            ("right_headlight_inner", "headlight_inner", True),
            ("right_headlight_top", "headlight_top", True),
            ("right_headlight_bottom", "headlight_bottom", True),
            ("headlight_visible_tip", "headlight_outer", mirror_near),
            ("headlight_lower_tip", "headlight_bottom", mirror_near),
            ("near_fog_center", "fog_center", mirror_near),
            ("far_fog_center", "fog_center", not mirror_near),
            ("left_fog_center", "fog_center", False),
            ("right_fog_center", "fog_center", True),
            ("mirror_visible_center", "mirror_center", mirror_near),
            ("left_mirror_center", "mirror_center", False),
            ("right_mirror_center", "mirror_center", True)):
        if name == photo_name:
            return get(key, mirror=mirror)
    for photo_name, mirror, dx in (
            ("mirror_outer", mirror_near, -0.06), ("mirror_inner", mirror_near, 0.06),
            ("left_mirror_outer", False, -0.06), ("left_mirror_inner", False, 0.06),
            ("right_mirror_outer", True, 0.06), ("right_mirror_inner", True, -0.06)):
        if name == photo_name:
            # dx は画像外向き方向。ミラー時は符号も反転させるため get の後に足す
            base = get("mirror_center", mirror=mirror)
            return None if base is None else (base[0] + dx, base[1], base[2])
    # テールランプ / リフレクター
    for photo_name, key, mirror in (
            ("near_tail_top", "tail_lamp_top", mirror_near),
            ("near_tail_bottom", "tail_lamp_bottom", mirror_near),
            ("far_tail_top", "tail_lamp_top", not mirror_near),
            ("far_tail_bottom", "tail_lamp_bottom", not mirror_near),
            ("near_reflector", "rear_reflector", mirror_near),
            ("far_reflector", "rear_reflector", not mirror_near)):
        if name == photo_name:
            return get(key, mirror=mirror)
    if name in ("tail_lamp_outer", "near_tail_outer"):
        base = get("tail_lamp_bottom", mirror=mirror_near)
        if base is None:
            return None
        top = get("tail_lamp_top", mirror=mirror_near)
        return (base[0] + near * 0.04, base[1], (base[2] + top[2]) / 2.0)
    if name == "rear_side_reflector":
        base = get("rear_reflector", mirror=mirror_near)
        return None if base is None else (near * 0.72, 1.50, base[2])
    # スポイラー
    if name in ("rear_spoiler_rear_tip", "rear_spoiler_near_tip"):
        return get("rear_spoiler_tip", set_x=near * 0.55)
    if name == "rear_spoiler_far_tip":
        return get("rear_spoiler_tip", set_x=-near * 0.55)
    if name in ("rear_spoiler_top", "rear_spoiler_top_center"):
        return get("rear_spoiler_tip")
    # プレート: 中心 + 標準プレート半寸法 (330x165mm) の角
    is_rear_photo = photo_id in ("white_rear_side", "silver_rear_diagonal")
    plate_key = "plate_rear_center" if is_rear_photo else "plate_front_center"
    if name == "plate_center":
        return get(plate_key)
    if name in ("plate_tl", "plate_tr", "plate_bl", "plate_br"):
        dx = -0.165 if name.endswith("l") else 0.165
        dz = 0.0825 if name[6] == "t" else -0.0825
        return get(plate_key, dx=dx, dz=dz)
    # バンパー下端 near/center/far・角
    for photo_name, key, set_x in (
            ("front_bumper_bottom_near", "front_bumper_bottom_center", near * 0.62),
            ("front_bumper_bottom_far", "front_bumper_bottom_center", -near * 0.62),
            ("front_bumper_bottom", "front_bumper_bottom_center", near * 0.62),
            ("rear_bumper_bottom_near", "rear_bumper_bottom", near * 0.62),
            ("rear_bumper_bottom_center", "rear_bumper_bottom", 0.0),
            ("rear_bumper_bottom_far", "rear_bumper_bottom", -near * 0.62),
            ("bumper_bottom_left", "front_bumper_bottom_center", -0.62),
            ("bumper_bottom_center", "front_bumper_bottom_center", 0.0),
            ("bumper_bottom_right", "front_bumper_bottom_center", 0.62)):
        if name == photo_name:
            return get(key, set_x=set_x)
    if name == "front_bumper_corner_far":
        return get("front_bumper_corner", mirror=not mirror_near)
    if name == "rear_bumper_corner_near":
        return get("rear_bumper_corner", mirror=mirror_near)
    if name in ("bumper_left_widest", "bumper_right_widest"):
        base = get("front_bumper_corner", mirror=name.startswith("bumper_right"))
        return None if base is None else (math.copysign(WIDTH / 2.0, base[0]),
                                          base[1], 0.55)
    if name in ("body_left_shoulder", "body_right_shoulder"):
        sign = -1 if "left" in name else 1
        return get("beltline_front", set_x=sign * (WIDTH / 2.0 - 0.01), dy=0.20)
    # リアゲート下端
    if name == "rear_gate_bottom_near":
        return get("rear_gate_bottom_left" if near < 0 else "rear_gate_bottom_right")
    if name == "rear_gate_bottom_far":
        return get("rear_gate_bottom_right" if near < 0 else "rear_gate_bottom_left")
    if name == "rear_gate_bottom_center":
        a = get("rear_gate_bottom_left")
        b = get("rear_gate_bottom_right")
        if a is None or b is None:
            return None
        return tuple((a[i] + b[i]) / 2.0 for i in range(3))
    # ボンネット角: 中心線点 +- x
    for photo_name, key, set_x in (
            ("hood_rear_left", "hood_rear_cowl", -0.60),
            ("hood_rear_right", "hood_rear_cowl", 0.60),
            ("hood_tl_cowl", "hood_rear_cowl", -0.60),
            ("hood_tr_cowl", "hood_rear_cowl", 0.60),
            ("hood_front_left", "hood_front_tip", -0.60),
            ("hood_front_right", "hood_front_tip", 0.60),
            ("hood_front_center", "hood_front_tip", 0.0)):
        if name == photo_name:
            return get(key, set_x=set_x)
    # ドアシーム下端: ピラー y + シル高さ
    for photo_name, key in (
            ("front_door_front_seam_bottom", "a_pillar_bottom"),
            ("front_door_rear_seam_bottom", "b_pillar_bottom"),
            ("sliding_door_front_seam_bottom", "b_pillar_bottom"),
            ("sliding_door_rear_seam_bottom", "c_pillar_bottom")):
        if name == photo_name:
            base = get(key, mirror=mirror_near)
            if base is None:
                return None
            dy = 0.03 if name == "sliding_door_front_seam_bottom" else 0.0
            return (near * 0.72, base[1] + dy, 0.20)
    if name == "side_skirt_bottom_mid":
        a = get("side_skirt_front", mirror=mirror_near)
        b = get("side_skirt_rear", mirror=mirror_near)
        if a is None or b is None:
            return None
        return ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, a[2] - 0.02)
    # 正面写真の A ピラー left/right
    for prefix, mirror in (("a_pillar_left_", False), ("a_pillar_right_", True)):
        if name.startswith(prefix):
            return get(f"a_pillar_{name[len(prefix):]}", mirror=mirror)
    for face in ("rear_glass", "windshield"):
        if name.startswith(face + "_"):
            suffix = name[len(face) + 1:]
            if suffix in ("tl", "tr", "bl", "br") and near > 0:
                return get(f"{face}_{_swap_lr(suffix)}")
            return get(name)
    # その他: 本体キーと同名。側面点は手前側に応じてミラー
    if name in model:
        mirror = mirror_near and name.startswith(_SIDE_MODEL_PREFIXES)
        return get(name, mirror=mirror)
    return None


def resolve_model_point(photo_id, name, model_landmarks):
    """-> (xyz, source, canonical) or (None, reason, canonical|None)。
    本体 MODEL_LANDMARKS (alias 解決込み) を優先し、無ければフォールバック。"""
    fb = fallback_point(photo_id, name)
    canonical = fb[0] if fb else name
    if model_landmarks:
        xyz = model_alias(photo_id, name, model_landmarks)
        if xyz is not None:
            return xyz, "model", canonical
        if canonical in model_landmarks:
            return model_landmarks[canonical], "model", canonical
    if fb:
        return fb[1], "fallback", canonical
    return None, "no model landmark and no dimension-derived fallback", canonical


def region_of(name):
    n = name.lower()
    if "tire" in n or "arch" in n:
        return "wheels_arches"
    if "roof" in n or "antenna" in n or "spoiler" in n:
        return "roof"
    if "window" in n or "windshield" in n or "glass" in n:
        return "glass"
    if "pillar" in n:
        return "pillars"
    if "mirror" in n:
        return "mirrors"
    if any(k in n for k in ("headlight", "grille", "fog", "hood")):
        return "front_face"
    if any(k in n for k in ("tail", "gate", "reflector")):
        return "rear_face"
    if "bumper" in n or "plate" in n:
        return "bumpers_plate"
    if any(k in n for k in ("door", "handle", "rail", "skirt", "beltline",
                            "seam", "shoulder")):
        return "side_body"
    return "other"


# ---------------------------------------------------------------------------
# 誤差統計
# ---------------------------------------------------------------------------
def error_stats(errors):
    """誤差配列 -> 平均/中央値/最大/95%ile/RMS/件数。空なら None 群。"""
    e = np.asarray(list(errors), dtype=float)
    if len(e) == 0:
        return {"count": 0, "mean": None, "median": None, "max": None,
                "p95": None, "rms": None}
    return {"count": int(len(e)),
            "mean": round(float(np.mean(e)), 5),
            "median": round(float(np.median(e)), 5),
            "max": round(float(np.max(e)), 5),
            "p95": round(float(np.percentile(e, 95)), 5),
            "rms": round(float(np.sqrt(np.mean(e ** 2))), 5)}


def normalized_error(uv_proj, uv_real, aspect, body_width_norm):
    """画像内車体幅で正規化した誤差。uv は正規化座標 (x:幅, y:高さ)。
    ピクセル等方距離 / 車体幅ピクセル = sqrt(dx^2 + (dy/aspect)^2)/body_w。"""
    dx = uv_proj[0] - uv_real[0]
    dy = (uv_proj[1] - uv_real[1]) / aspect
    return math.hypot(dx, dy) / body_width_norm


# ---------------------------------------------------------------------------
# シルエット IoU / 輪郭距離 (OpenCV 不使用)
# ---------------------------------------------------------------------------
def convex_hull(points):
    """Andrew monotone chain。points: [(x,y),...] -> 凸包 (反時計回り)。"""
    pts = sorted(set((float(x), float(y)) for x, y in points))
    if len(pts) <= 2:
        return pts

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def polygon_mask(points_norm, size_wh):
    """正規化座標ポリゴン -> bool マスク (H,W)。PIL でラスタライズ。"""
    from PIL import Image, ImageDraw
    w, h = size_wh
    img = Image.new("L", (w, h), 0)
    px = [(x * (w - 1), y * (h - 1)) for x, y in points_norm]
    if len(px) >= 3:
        ImageDraw.Draw(img).polygon(px, fill=255)
    return np.asarray(img) > 127


def load_mask_image(path, size_wh=None):
    """silhouette レンダー画像 -> bool マスク。アルファ優先、無ければ輝度。
    前景は「不透明」または「暗い」側とみなす (白背景/透明背景レンダー想定)。"""
    from PIL import Image
    img = Image.open(path)
    if size_wh and img.size != tuple(size_wh):
        img = img.resize(tuple(size_wh), Image.NEAREST)
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        alpha = np.asarray(img.convert("RGBA"))[:, :, 3]
        if alpha.min() < 250:  # 実際に透明部がある場合のみアルファを使う
            return alpha > 127
    gray = np.asarray(img.convert("L"))
    return gray < 200


def _boundary(mask):
    m = mask
    eroded = m.copy()
    eroded[1:, :] &= m[:-1, :]
    eroded[:-1, :] &= m[1:, :]
    eroded[:, 1:] &= m[:, :-1]
    eroded[:, :-1] &= m[:, 1:]
    return m & ~eroded


def _chamfer_distance(target_boundary):
    """2パス chamfer 距離変換 (重み 1 / sqrt2)。scipy/cv2 不要の近似ユークリッド。"""
    inf = 1e9
    d = np.where(target_boundary, 0.0, inf)
    sq2 = math.sqrt(2.0)
    h, w = d.shape
    for y in range(h):
        row = d[y]
        up = d[y - 1] if y > 0 else None
        for x in range(w):
            best = row[x]
            if x > 0:
                best = min(best, row[x - 1] + 1.0)
            if up is not None:
                best = min(best, up[x] + 1.0)
                if x > 0:
                    best = min(best, up[x - 1] + sq2)
                if x < w - 1:
                    best = min(best, up[x + 1] + sq2)
            row[x] = best
    for y in range(h - 1, -1, -1):
        row = d[y]
        down = d[y + 1] if y < h - 1 else None
        for x in range(w - 1, -1, -1):
            best = row[x]
            if x < w - 1:
                best = min(best, row[x + 1] + 1.0)
            if down is not None:
                best = min(best, down[x] + 1.0)
                if x < w - 1:
                    best = min(best, down[x + 1] + sq2)
                if x > 0:
                    best = min(best, down[x - 1] + sq2)
            row[x] = best
    return d


def silhouette_iou(model_mask, outline_points_norm, body_width_px=None):
    """モデルマスク (bool 配列) と実車外形ポリゴンの IoU + 輪郭距離。

    outline_points_norm: 正規化座標の外形点列 (順序不問。凸包を取る)。
    戻り値 dict: iou, contour_mean_px, contour_p95_px,
    contour_mean_norm_by_body_width (body_width_px 指定時), areas。
    制約: 外形は特徴点の凸包なので、ホイールアーチ等の凹部は埋まる。
    """
    model = np.asarray(model_mask, dtype=bool)
    h, w = model.shape
    hull = convex_hull(outline_points_norm)
    real = polygon_mask(hull, (w, h))
    inter = int(np.count_nonzero(model & real))
    union = int(np.count_nonzero(model | real))
    iou = inter / union if union else 0.0
    b_model, b_real = _boundary(model), _boundary(real)
    result = {"iou": round(float(iou), 5),
              "model_area_px": int(np.count_nonzero(model)),
              "real_outline_area_px": int(np.count_nonzero(real)),
              "outline_hull_points": len(hull),
              "note": "real outline = convex hull of landmarks (concavities filled)"}
    if b_model.any() and b_real.any():
        d_to_real = _chamfer_distance(b_real)[b_model]
        d_to_model = _chamfer_distance(b_model)[b_real]
        both = np.concatenate([d_to_real, d_to_model])
        result["contour_mean_px"] = round(float(np.mean(both)), 3)
        result["contour_p95_px"] = round(float(np.percentile(both, 95)), 3)
        result["contour_max_px"] = round(float(np.max(both)), 3)
        if body_width_px:
            result["contour_mean_norm_by_body_width"] = round(
                float(np.mean(both)) / body_width_px, 5)
            result["contour_p95_norm_by_body_width"] = round(
                float(np.percentile(both, 95)) / body_width_px, 5)
    return result


# ---------------------------------------------------------------------------
# 比較画像 (PIL, 白背景・点のみ = 公開安全)
# ---------------------------------------------------------------------------
def _err_color(err_norm):
    """誤差 (車体幅比) -> 緑(0) 黄(0.03) 赤(0.08+) のグラデーション。"""
    t = min(max(err_norm / 0.08, 0.0), 1.0)
    if t < 0.5:
        r, g = int(510 * t), 200
    else:
        r, g = 255, int(400 * (1.0 - t))
    return (r, g, 40)


def draw_comparison(rows, size_wh, out_path, background=None, title=""):
    """誤差ベクトル図: 実車点=青丸, 投影点=赤×, 線=誤差ベクトル。
    background: PIL Image を渡した場合のみ写真重ね (LOCAL_ONLY 用)。"""
    from PIL import Image, ImageDraw
    w, h = size_wh
    if background is not None:
        img = background.convert("RGB").resize((w, h))
    else:
        img = Image.new("RGB", (w, h), (255, 255, 255))
    dr = ImageDraw.Draw(img, "RGBA")
    for row in rows:
        if row.get("projected") is None:
            continue
        rx, ry = row["real"][0] * w, row["real"][1] * h
        px, py = row["projected"][0] * w, row["projected"][1] * h
        col = _err_color(row["error_norm"])
        dr.line([(rx, ry), (px, py)], fill=col + (200,), width=2)
        dr.ellipse([rx - 4, ry - 4, rx + 4, ry + 4],
                   fill=(30, 90, 220), outline=(255, 255, 255))
        dr.line([(px - 5, py - 5), (px + 5, py + 5)], fill=(220, 30, 30), width=2)
        dr.line([(px - 5, py + 5), (px + 5, py - 5)], fill=(220, 30, 30), width=2)
        if row.get("role") == "calibration":
            dr.ellipse([rx - 8, ry - 8, rx + 8, ry + 8],
                       outline=(120, 120, 120), width=1)
    dr.rectangle([0, 0, w, 44], fill=(255, 255, 255, 220))
    dr.text((8, 4), title, fill=(0, 0, 0))
    dr.text((8, 24), "blue dot = real landmark / red x = model projection / "
                     "grey ring = camera-calibration point (excluded from eval)",
            fill=(60, 60, 60))
    img.save(out_path)


def draw_scatter(rows, size_wh, out_path, title=""):
    """部位別ヒートマップ風散布図: 投影点を誤差色で、部位ごとに記号を変える。"""
    from PIL import Image, ImageDraw
    w, h = size_wh
    img = Image.new("RGB", (w, h + 90), (255, 255, 255))
    dr = ImageDraw.Draw(img)
    regions = sorted({r["region"] for r in rows if r.get("projected")})
    for row in rows:
        if row.get("projected") is None:
            continue
        x, y = row["projected"][0] * w, row["projected"][1] * h
        col = _err_color(row["error_norm"])
        idx = regions.index(row["region"]) % 4
        r = 6
        if idx == 0:
            dr.ellipse([x - r, y - r, x + r, y + r], fill=col, outline=(80, 80, 80))
        elif idx == 1:
            dr.rectangle([x - r, y - r, x + r, y + r], fill=col, outline=(80, 80, 80))
        elif idx == 2:
            dr.polygon([(x, y - r), (x - r, y + r), (x + r, y + r)],
                       fill=col, outline=(80, 80, 80))
        else:
            dr.polygon([(x, y - r), (x + r, y), (x, y + r), (x - r, y)],
                       fill=col, outline=(80, 80, 80))
    dr.text((8, 4), title, fill=(0, 0, 0))
    # カラーバー (誤差 0 .. 0.08 車体幅比)
    bx, by, bw = 8, h + 12, 320
    for i in range(bw):
        dr.line([(bx + i, by), (bx + i, by + 12)],
                fill=_err_color(0.08 * i / bw))
    dr.text((bx, by + 16), "error 0", fill=(0, 0, 0))
    dr.text((bx + bw - 90, by + 16), "0.08 x body width", fill=(0, 0, 0))
    dr.text((8, by + 36), "shapes by region: " + ", ".join(regions), fill=(60, 60, 60))
    img.save(out_path)


# ---------------------------------------------------------------------------
# 写真ごとの比較
# ---------------------------------------------------------------------------
@dataclass
class PhotoResult:
    photo_id: str
    data: dict = field(default_factory=dict)
    rows: list = field(default_factory=list)


def compare_photo(photo, model_landmarks):
    pid = photo["id"]
    size = photo.get("size_px") or [1280, 960]
    aspect = size[0] / size[1]
    landmarks = photo["landmarks"]
    if isinstance(landmarks, list):  # 配列形式にも一応対応
        landmarks = {lm["name"]: lm for lm in landmarks}
    real_uv = {name: (float(v["x"]), float(v["y"]))
               for name, v in landmarks.items()}
    xs = [uv[0] for uv in real_uv.values()]
    body_width_norm = max(xs) - min(xs)

    resolved, unevaluable = {}, []
    for name in real_uv:
        xyz, source, canonical = resolve_model_point(pid, name, model_landmarks)
        if xyz is None:
            unevaluable.append({"name": name, "region": region_of(name),
                                "reason": source})
        else:
            resolved[name] = {"xyz": xyz, "source": source,
                              "canonical": canonical}
    calib_names = [n for n in resolved if is_calibration(n)]
    eval_names = [n for n in resolved if n not in calib_names]

    result = {"photo_id": pid, "view": photo.get("view"),
              "size_px": size, "aspect": round(aspect, 4),
              "body_width_norm_in_image": round(body_width_norm, 4),
              "landmarks_total": len(real_uv),
              "resolved": len(resolved),
              "resolved_from_model": sum(1 for v in resolved.values()
                                         if v["source"] == "model"),
              "resolved_from_fallback": sum(1 for v in resolved.values()
                                            if v["source"] == "fallback"),
              "unevaluable": unevaluable}
    if len(calib_names) < 4:
        result["status"] = "cannot_evaluate"
        result["reason"] = (f"only {len(calib_names)} calibration points "
                            f"resolved (need >=4)")
        return PhotoResult(pid, result, [])

    hint = PHOTO_HINTS.get(pid, {})
    cam, loss = fit_camera([resolved[n]["xyz"] for n in calib_names],
                           [real_uv[n] for n in calib_names], aspect,
                           az_hint_deg=hint.get("az_deg"))
    result["camera"] = cam.describe()
    result["camera_fit_loss"] = round(loss, 6)
    result["calibration_points"] = calib_names

    rows = []
    for name in sorted(resolved):
        xyz = resolved[name]["xyz"]
        uv, depth = cam.project([xyz], aspect)
        role = "calibration" if name in calib_names else "evaluation"
        row = {"name": name, "region": region_of(name), "role": role,
               "source": resolved[name]["source"],
               "canonical": resolved[name]["canonical"],
               "model_xyz": [round(float(v), 4) for v in xyz],
               "real": [round(real_uv[name][0], 4), round(real_uv[name][1], 4)]}
        if depth[0] <= 0.1:
            row["projected"] = None
            row["unevaluable_reason"] = "behind camera"
            if role == "evaluation":
                result["unevaluable"].append(
                    {"name": name, "region": row["region"],
                     "reason": "behind camera"})
        else:
            proj = (float(uv[0][0]), float(uv[0][1]))
            row["projected"] = [round(proj[0], 4), round(proj[1], 4)]
            row["error_norm"] = round(normalized_error(
                proj, real_uv[name], aspect, body_width_norm), 5)
            row["error_raw_norm"] = round(math.hypot(
                proj[0] - real_uv[name][0], proj[1] - real_uv[name][1]), 5)
            if not (-0.25 <= proj[0] <= 1.25 and -0.25 <= proj[1] <= 1.25):
                row["note"] = "projection far outside image"
        rows.append(row)

    eval_rows = [r for r in rows if r["role"] == "evaluation"
                 and r.get("projected") is not None]
    calib_rows = [r for r in rows if r["role"] == "calibration"
                  and r.get("projected") is not None]
    result["status"] = "ok"
    result["calibration_error_norm"] = error_stats(
        r["error_norm"] for r in calib_rows)
    result["evaluation_error_norm"] = error_stats(
        r["error_norm"] for r in eval_rows)
    by_region = {}
    for region in sorted({r["region"] for r in eval_rows}):
        by_region[region] = error_stats(
            r["error_norm"] for r in eval_rows if r["region"] == region)
    result["evaluation_by_region"] = by_region
    result["worst_evaluation_points"] = [
        {"name": r["name"], "region": r["region"], "error_norm": r["error_norm"],
         "source": r["source"]}
        for r in sorted(eval_rows, key=lambda r: -r["error_norm"])[:10]]
    result["points"] = rows
    return PhotoResult(pid, result, rows)


def find_mask(mask_dir, photo_id):
    if not mask_dir or not os.path.isdir(mask_dir):
        return None
    for cand in (f"{photo_id}.png", f"{photo_id}_mask.png",
                 f"silhouette_{photo_id}.png", f"{photo_id}_silhouette.png"):
        p = os.path.join(mask_dir, cand)
        if os.path.isfile(p):
            return p
    return None


def markdown_report(report):
    lines = ["# 特徴点定量比較 (compare_landmarks.py)", "",
             f"- モデル特徴点: {report['model_landmarks']['status']}",
             f"- 誤差の単位: 画像内車体幅比 (実車特徴点の x 範囲 = 車体幅として正規化)",
             f"- カメラ調整点 (車輪中心/ルーフ端/アーチ頂点) は評価から除外", ""]
    if report["model_landmarks"]["loaded_points"] == 0:
        lines += ["> **暫定値**: 本体 MODEL_LANDMARKS 未提供のため、寸法由来の"
                  "フォールバック主要点で計算。本体点が入ったら再実行すること。", ""]
    elif report["model_landmarks"]["fallback_used"]:
        lines += ["> 一部の点は本体 MODEL_LANDMARKS に無く、寸法由来フォール"
                  "バックで補完 (点ごとの source を JSON に記録)。", ""]
    lines += ["| 写真 | 状態 | 評価点数 | 平均 | 中央値 | 95%ile | 最大 | "
              "調整点平均 | 評価不能 | IoU |",
              "|---|---|---|---|---|---|---|---|---|---|"]
    for ph in report["photos"]:
        ev = ph.get("evaluation_error_norm") or {}
        ca = ph.get("calibration_error_norm") or {}
        sil = ph.get("silhouette") or {}
        def fmt(v):
            return "-" if v is None else f"{v:.4f}"
        lines.append(
            f"| {ph['photo_id']} | {ph.get('status')} | {ev.get('count', 0)} "
            f"| {fmt(ev.get('mean'))} | {fmt(ev.get('median'))} "
            f"| {fmt(ev.get('p95'))} | {fmt(ev.get('max'))} "
            f"| {fmt(ca.get('mean'))} | {len(ph.get('unevaluable', []))} "
            f"| {fmt(sil.get('iou'))} |")
    for ph in report["photos"]:
        lines += ["", f"## {ph['photo_id']} ({ph.get('view')})", ""]
        if ph.get("camera"):
            c = ph["camera"]
            lines.append(f"- カメラ: 方位 {c['azimuth_deg']}° / 仰角 "
                         f"{c['elevation_deg']}° / 距離 {c['distance_m']} m / "
                         f"焦点 {c['focal_norm_width']} (画像幅比) / "
                         f"主点 {c['principal_point']}")
        lines.append(f"- 点数: 全 {ph['landmarks_total']} / 解決 "
                     f"{ph['resolved']} (model {ph['resolved_from_model']}, "
                     f"fallback {ph['resolved_from_fallback']}) / "
                     f"評価不能 {len(ph.get('unevaluable', []))}")
        if ph.get("evaluation_by_region"):
            lines += ["", "| 部位 | 件数 | 平均 | 中央値 | 最大 |",
                      "|---|---|---|---|---|"]
            for region, st in ph["evaluation_by_region"].items():
                lines.append(f"| {region} | {st['count']} | {st['mean']:.4f} "
                             f"| {st['median']:.4f} | {st['max']:.4f} |")
        if ph.get("worst_evaluation_points"):
            lines += ["", "誤差上位: " + ", ".join(
                f"{w['name']}={w['error_norm']:.4f}"
                for w in ph["worst_evaluation_points"][:5])]
        sil = ph.get("silhouette") or {}
        if sil.get("status") == "skipped":
            lines.append(f"- シルエット IoU: スキップ ({sil.get('reason')})")
        elif sil.get("iou") is not None:
            lines.append(f"- シルエット IoU: {sil['iou']} / 輪郭平均距離 "
                         f"{sil.get('contour_mean_norm_by_body_width')} (車体幅比)")
        if ph.get("unevaluable"):
            reasons = {}
            for u in ph["unevaluable"]:
                reasons[u["reason"]] = reasons.get(u["reason"], 0) + 1
            lines.append("- 評価不能理由: " + "; ".join(
                f"{k} x{v}" for k, v in reasons.items()))
    lines += ["", "注: 実車特徴点は目視推定 (±0.005-0.03 正規化座標) のため、"
              "誤差の下限はその推定誤差に制限される。斜め写真のピクセル比を"
              "実寸に変換しないこと。", ""]
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--landmarks", required=True, help="landmarks.json のパス")
    ap.add_argument("--out", required=True, help="出力ディレクトリ")
    ap.add_argument("--photo-dir", default=None,
                    help="実車写真ディレクトリ (指定時のみ LOCAL_ONLY 重ね画像)")
    ap.add_argument("--mask-dir", default=None,
                    help="モデルシルエットマスク (<photo_id>.png 等) のディレクトリ")
    ap.add_argument("--model-landmarks", default=None,
                    help="landmarks_model.py のパス (既定: 本スクリプト隣)")
    args = ap.parse_args(argv)

    with open(args.landmarks, encoding="utf-8") as f:
        data = json.load(f)
    model_path = args.model_landmarks or os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "landmarks_model.py")
    model_landmarks, model_err = load_model_landmarks(model_path)

    os.makedirs(args.out, exist_ok=True)
    photo_results = []
    fallback_used = False
    for photo in data["photos"]:
        res = compare_photo(photo, model_landmarks)
        ph = res.data
        if ph["resolved_from_fallback"] > 0:
            fallback_used = True
        # シルエット IoU
        mask_path = find_mask(args.mask_dir, ph["photo_id"])
        if mask_path is None:
            ph["silhouette"] = {"status": "skipped",
                                "reason": "no model mask image "
                                          "(--mask-dir / <photo_id>.png)"}
        else:
            w, h = ph["size_px"]
            scale = min(1.0, 640 / w)  # 輪郭距離計算の高速化のため縮小
            mw, mh = max(2, int(w * scale)), max(2, int(h * scale))
            mask = load_mask_image(mask_path, (mw, mh))
            outline = [(r["real"][0], r["real"][1]) for r in res.rows]
            landmarks = photo["landmarks"]
            if isinstance(landmarks, dict):
                outline = [(float(v["x"]), float(v["y"]))
                           for k, v in landmarks.items()
                           if not any(s in k for s in OUTLINE_EXCLUDE_SUBSTRINGS)]
            sil = silhouette_iou(mask, outline,
                                 body_width_px=ph["body_width_norm_in_image"] * mw)
            sil["status"] = "ok"
            sil["mask_file"] = os.path.basename(mask_path)
            sil["mask_size_px"] = [mw, mh]
            ph["silhouette"] = sil
        # 比較画像 (白背景)
        if res.rows:
            w, h = ph["size_px"]
            draw_w = 1100
            draw_h = int(draw_w * h / w)
            ev = ph.get("evaluation_error_norm") or {}
            title = (f"{ph['photo_id']}  eval mean={ev.get('mean')} "
                     f"median={ev.get('median')} max={ev.get('max')} "
                     f"(x body width)")
            draw_comparison(res.rows, (draw_w, draw_h),
                            os.path.join(args.out, f"{ph['photo_id']}_vectors.png"),
                            title=title)
            draw_scatter(res.rows, (draw_w, draw_h),
                         os.path.join(args.out, f"{ph['photo_id']}_scatter.png"),
                         title=title)
            if args.photo_dir:
                photo_file = os.path.join(args.photo_dir, photo.get("file", ""))
                if os.path.isfile(photo_file):
                    from PIL import Image
                    bg = Image.open(photo_file)
                    draw_comparison(
                        res.rows, (draw_w, draw_h),
                        os.path.join(args.out,
                                     f"{ph['photo_id']}_vectors_LOCAL_ONLY.png"),
                        background=bg, title=title + "  [LOCAL ONLY]")
                else:
                    ph["photo_overlay"] = {"status": "skipped",
                                           "reason": f"photo file not found: "
                                                     f"{photo.get('file')}"}
        photo_results.append(ph)
        ev = ph.get("evaluation_error_norm") or {}
        print(f"{ph['photo_id']}: status={ph.get('status')} "
              f"eval_n={ev.get('count')} mean={ev.get('mean')} "
              f"median={ev.get('median')} max={ev.get('max')} "
              f"unevaluable={len(ph.get('unevaluable', []))}")

    report = {
        "tool": "compare_landmarks.py",
        "landmarks_file": os.path.abspath(args.landmarks),
        "vehicle": data.get("vehicle"),
        "landmark_method": data.get("method"),
        "landmark_error_estimate": data.get("error_estimate"),
        "model_landmarks": {
            "path": model_path,
            "loaded_points": len(model_landmarks),
            "error": model_err,
            "fallback_used": fallback_used,
            "status": ("MODEL_LANDMARKS loaded "
                       f"({len(model_landmarks)} points)"
                       if model_landmarks else
                       "MODEL_LANDMARKS not available; dimension-derived "
                       "fallback points only (PROVISIONAL)"),
        },
        "error_unit": "fraction of in-image body width "
                      "(x-extent of real landmarks)",
        "photos": photo_results,
    }
    with open(os.path.join(args.out, "compare_result.json"), "w",
              encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    with open(os.path.join(args.out, "compare_result.md"), "w",
              encoding="utf-8") as f:
        f.write(markdown_report(report))
    print(f"wrote {args.out}/compare_result.json / .md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
