"""Camera presets for render_v2 (Shutoko Muse26 round 2).

Pure data + pure math: this module must stay importable without bpy so the
quantitative-comparison work (and tests/test_render_v2_logic.py) can reuse
the exact same definitions outside Blender.

Coordinate convention (same as the body build):
    +X = vehicle right, -Y = vehicle forward, +Z = up, metres.
    Origin = ground below the body centre.
    Palette SW envelope: L 3.395 / W 1.475 / H 1.735, wheelbase 2.40,
    front axle y=-1.1775, rear axle y=+1.2225.

A preset is defined by target + azimuth + elevation + focal length, plus
either an explicit distance (close-ups) or a frame-fill fraction
(overall / photo-match views).  For fill-based presets the distance is
derived from the projected vehicle bounding box so the whole car stays in
frame with margin at any aspect ratio; the largest projected dimension
lands on `fill` (0.75-0.90 for overall views).

Azimuth convention: 0 deg = camera dead ahead of the car (at -Y),
+90 = right side (+X), 180 = dead astern (+Y), -90 = left side.
Elevation: degrees above the target's horizontal plane (88 ~= top view).

External override (render_v2 --camera-json): see apply_overrides().
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field, replace

# --- vehicle envelope (metres) ---------------------------------------------
VEHICLE_LENGTH = 3.395
VEHICLE_WIDTH = 1.475
VEHICLE_HEIGHT = 1.735
WHEELBASE = 2.40
FRONT_AXLE_Y = -1.1775
REAR_AXLE_Y = 1.2225
# (x, y, z) size and centre of the envelope box used for fill fitting.
SUBJECT_SIZE = (VEHICLE_WIDTH, VEHICLE_LENGTH, VEHICLE_HEIGHT)
SUBJECT_CENTER = (0.0, 0.0, VEHICLE_HEIGHT / 2.0)
BODY_CENTER = (0.0, 0.0, 0.85)

SENSOR_WIDTH_MM = 36.0
SENSOR_HEIGHT_MM = 24.0

CATEGORIES = ("overall", "photo", "closeup", "detail")


@dataclass(frozen=True)
class CameraPreset:
    """One named viewpoint. Exactly one of distance_m / fill is used;
    if both are set, fill wins (distance_m is then only a fallback note)."""

    name: str
    category: str                      # overall | photo | closeup | detail
    target: tuple[float, float, float]
    azimuth_deg: float
    elevation_deg: float
    focal_mm: float = 50.0
    distance_m: float | None = None    # explicit camera-target distance
    fill: float | None = None          # largest projected dim / frame dim
    subject_size: tuple[float, float, float] = SUBJECT_SIZE
    subject_center: tuple[float, float, float] = SUBJECT_CENTER
    roll_deg: float = 0.0
    note: str = ""

    def resolved_distance(self, aspect: float = 16.0 / 9.0) -> float:
        if self.fill is not None:
            return fit_distance(self.subject_center, self.subject_size,
                                self.target, self.azimuth_deg,
                                self.elevation_deg, self.focal_mm,
                                aspect, self.fill)
        if self.distance_m is None:
            raise ValueError(f"{self.name}: neither fill nor distance_m set")
        return self.distance_m

    def position(self, aspect: float = 16.0 / 9.0) -> tuple[float, float, float]:
        return camera_position(self.target, self.azimuth_deg,
                               self.elevation_deg,
                               self.resolved_distance(aspect))

    def to_dict(self, aspect: float = 16.0 / 9.0) -> dict:
        return {
            "name": self.name,
            "category": self.category,
            "target": list(self.target),
            "azimuth_deg": self.azimuth_deg,
            "elevation_deg": self.elevation_deg,
            "focal_mm": self.focal_mm,
            "distance_m": round(self.resolved_distance(aspect), 4),
            "fill": self.fill,
            "roll_deg": self.roll_deg,
            "position": [round(v, 4) for v in self.position(aspect)],
            "note": self.note,
        }


# --- pure geometry ----------------------------------------------------------

def camera_direction(azimuth_deg: float, elevation_deg: float):
    """Unit vector from target toward the camera."""
    az = math.radians(azimuth_deg)
    el = math.radians(elevation_deg)
    return (math.sin(az) * math.cos(el),
            -math.cos(az) * math.cos(el),
            math.sin(el))


def camera_position(target, azimuth_deg, elevation_deg, distance):
    d = camera_direction(azimuth_deg, elevation_deg)
    return (target[0] + d[0] * distance,
            target[1] + d[1] * distance,
            target[2] + d[2] * distance)


def camera_basis(azimuth_deg: float, elevation_deg: float, roll_deg: float = 0.0):
    """(right, up, backward) unit vectors of the camera frame.

    backward points from target toward camera; the camera looks along
    -backward.  At azimuth 0 the camera sits ahead of the nose (-Y side)
    looking toward +Y, so +X falls on the right of frame.
    """
    back = camera_direction(azimuth_deg, elevation_deg)
    # world-up reference, unless looking almost straight down/up
    ref = (0.0, 0.0, 1.0)
    if abs(back[2]) > 0.999:
        # top view: keep the nose (-Y) toward the top of frame
        ref = (0.0, -1.0, 0.0)
    right = _norm(_cross(ref, back)) if abs(back[2]) <= 0.999 else _norm(_cross(back, ref))
    # For the top view the branch above yields right = +X when the camera is
    # slightly ahead of the car; verify sign via the general formula below.
    up = _cross(back, right)
    if roll_deg:
        r = math.radians(roll_deg)
        cos_r, sin_r = math.cos(r), math.sin(r)
        right, up = (_add(_scale(right, cos_r), _scale(up, sin_r)),
                     _add(_scale(up, cos_r), _scale(right, -sin_r)))
    return right, up, back


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0])


def _add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _scale(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _norm(a):
    n = math.sqrt(_dot(a, a)) or 1.0
    return (a[0] / n, a[1] / n, a[2] / n)


def sensor_extents_mm(aspect: float):
    """Effective (width, height) of the sensor for a render aspect.

    Mirrors Blender sensor_fit=AUTO with a 36x24 mm sensor: landscape
    frames use the full 36 mm width, portrait frames the full 24 mm height.
    """
    if aspect >= 1.0:
        return SENSOR_WIDTH_MM, SENSOR_WIDTH_MM / aspect
    return SENSOR_HEIGHT_MM * aspect, SENSOR_HEIGHT_MM


def half_fov_tangents(focal_mm: float, aspect: float):
    """(tan(hfov/2), tan(vfov/2)) for the given lens and aspect."""
    sw, sh = sensor_extents_mm(aspect)
    return (sw / 2.0) / focal_mm, (sh / 2.0) / focal_mm


def box_corners(center, size):
    hx, hy, hz = (s / 2.0 for s in size)
    return [(center[0] + dx, center[1] + dy, center[2] + dz)
            for dx in (-hx, hx) for dy in (-hy, hy) for dz in (-hz, hz)]


def projected_extents(center, size, target, azimuth_deg, elevation_deg,
                      roll_deg: float = 0.0):
    """(extent_right, extent_up, max_toward_camera) of the subject box
    projected onto the camera frame, relative to the target point.
    max_toward_camera is how far the nearest box corner reaches toward
    the camera from the target plane (perspective safety margin)."""
    right, up, back = camera_basis(azimuth_deg, elevation_deg, roll_deg)
    xs, ys, ds = [], [], []
    for corner in box_corners(center, size):
        rel = (corner[0] - target[0], corner[1] - target[1],
               corner[2] - target[2])
        xs.append(_dot(rel, right))
        ys.append(_dot(rel, up))
        ds.append(_dot(rel, back))
    return (max(xs) - min(xs), max(ys) - min(ys), max(ds))


def _projected_fill(center, size, target, azimuth_deg, elevation_deg,
                    focal_mm, aspect, distance, roll_deg=0.0):
    """Exact perspective (x_fill, y_fill) of the subject box corners."""
    right, up, back = camera_basis(azimuth_deg, elevation_deg, roll_deg)
    cam = camera_position(target, azimuth_deg, elevation_deg, distance)
    tan_h, tan_v = half_fov_tangents(focal_mm, aspect)
    xs, ys = [], []
    for corner in box_corners(center, size):
        rel = (corner[0] - cam[0], corner[1] - cam[1], corner[2] - cam[2])
        depth = -_dot(rel, back)
        if depth <= 1e-6:
            return (math.inf, math.inf)
        xs.append(_dot(rel, right) / (depth * tan_h))
        ys.append(_dot(rel, up) / (depth * tan_v))
    return ((max(xs) - min(xs)) / 2.0, (max(ys) - min(ys)) / 2.0)


def fit_distance(center, size, target, azimuth_deg, elevation_deg,
                 focal_mm, aspect, fill) -> float:
    """Distance so the subject box's largest projected dimension occupies
    `fill` of the frame, fully contained.  Solved by bisection on the
    exact perspective projection of the box corners (monotonic in
    distance), so tall/narrow views (front, top) are not pushed farther
    away than the framing requires."""
    if not 0.0 < fill <= 1.0:
        raise ValueError(f"fill must be in (0, 1], got {fill}")
    _, _, toward = projected_extents(center, size, target,
                                     azimuth_deg, elevation_deg)
    lo = toward + 0.05          # nearest corner just in front of camera
    hi = lo + 1.0
    while max(_projected_fill(center, size, target, azimuth_deg,
                              elevation_deg, focal_mm, aspect, hi)) > fill:
        hi = lo + (hi - lo) * 2.0
        if hi > 500.0:  # pragma: no cover
            break
    for _ in range(60):
        mid = (lo + hi) / 2.0
        if max(_projected_fill(center, size, target, azimuth_deg,
                               elevation_deg, focal_mm, aspect, mid)) > fill:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def estimate_frame_fill(preset: CameraPreset, aspect: float = 16.0 / 9.0):
    """(x_fill, y_fill) the subject box would occupy, perspective included.
    Values <= 1 mean fully inside the frame (before lens shift)."""
    return _projected_fill(preset.subject_center, preset.subject_size,
                           preset.target, preset.azimuth_deg,
                           preset.elevation_deg, preset.focal_mm, aspect,
                           preset.resolved_distance(aspect), preset.roll_deg)


# --- presets ----------------------------------------------------------------
# Overall 10 + photo-match 4 + close-up 14 + detail 8 = 36 views.
# Close-up targets are approximate surface points on the envelope; refine
# per-model through --camera-json once the v2 body exists.

def _overall() -> list[CameraPreset]:
    c = BODY_CENTER
    return [
        CameraPreset("front", "overall", c, 0, 6, 50, fill=0.82,
                     note="真正面: 幅/高さ比・ランプとグリルの高さ"),
        CameraPreset("rear", "overall", c, 180, 6, 50, fill=0.82,
                     note="真背面: ゲート傾斜・縦長テール・幅/高さ比"),
        CameraPreset("side_right", "overall", c, 90, 4, 50, fill=0.85,
                     note="右側面: シルエット・WB・アーチ・スライドレール"),
        CameraPreset("side_left", "overall", c, -90, 4, 50, fill=0.85,
                     note="左側面: 左右対称性・給油口側の造形"),
        CameraPreset("top", "overall", (0.0, 0.0, 0.0), 0, 88, 50, fill=0.82,
                     note="上面: ルーフ絞り込み・前後テーパー"),
        CameraPreset("front_right", "overall", c, 38, 14, 50, fill=0.84,
                     note="前斜め右: ヒーロー画角"),
        CameraPreset("front_left", "overall", c, -38, 14, 50, fill=0.84,
                     note="前斜め左"),
        CameraPreset("rear_right", "overall", c, 142, 14, 50, fill=0.84,
                     note="後斜め右: ゲート・テール・Dピラー"),
        CameraPreset("rear_left", "overall", c, -142, 14, 50, fill=0.84,
                     note="後斜め左"),
        CameraPreset("chase", "overall", (0.0, -0.35, 0.80), 158, 18, 35,
                     fill=0.78,
                     note="追従相当: ゲームのチェイスカメラ想定の広角・後上方"),
    ]


def _photo() -> list[CameraPreset]:
    """Approximations of the four reference photos.  The quantitative
    comparison pass can replace these with estimated cameras via
    --camera-json (same names) without touching this file."""
    return [
        CameraPreset("photo1_front_diag", "photo", (0.0, -0.10, 0.85),
                     34, 10, 55, fill=0.84,
                     note="写真1 フロント斜め相当"),
        CameraPreset("photo2_rear_diag_side", "photo", (0.0, 0.15, 0.88),
                     112, 8, 55, fill=0.85,
                     note="写真2 リア斜め側面相当"),
        CameraPreset("photo3_front", "photo", (0.0, 0.0, 0.88),
                     0, 3, 60, fill=0.80,
                     note="写真3 真正面相当"),
        CameraPreset("photo4_silver_rear_diag", "photo", (0.0, 0.15, 0.88),
                     -140, 12, 55, fill=0.84,
                     note="写真4 銀リア斜め相当"),
    ]


def _closeup() -> list[CameraPreset]:
    return [
        CameraPreset("close_front_bumper", "closeup", (0.0, -1.62, 0.45),
                     18, 10, 65, distance_m=2.0,
                     note="前バンパー: 下部グリル開口・奥行き"),
        CameraPreset("close_fog", "closeup", (0.55, -1.64, 0.35),
                     28, 8, 70, distance_m=1.5,
                     note="フォグくぼみ（貼り付けでないこと）"),
        CameraPreset("close_headlight_mount", "closeup", (0.48, -1.58, 0.82),
                     30, 12, 70, distance_m=1.6,
                     note="ヘッドライト取付輪郭・ハウジング"),
        CameraPreset("close_a_pillar_lower", "closeup", (0.66, -0.95, 1.02),
                     55, 10, 65, distance_m=1.7,
                     note="Aピラー下: カウル・フェンダーとの継ぎ目"),
        CameraPreset("close_a_pillar_upper", "closeup", (0.58, -0.55, 1.58),
                     50, 15, 65, distance_m=1.7,
                     note="Aピラー上: ルーフレールへの接続"),
        CameraPreset("close_bc_pillar", "closeup", (0.70, 0.25, 1.30),
                     85, 8, 65, distance_m=1.9,
                     note="B/Cピラー: ガラス分割・ピラー幅"),
        CameraPreset("close_front_fender", "closeup",
                     (0.72, FRONT_AXLE_Y, 0.55), 70, 12, 60, distance_m=2.0,
                     note="前フェンダー: アーチ形状・リップ折り返し"),
        CameraPreset("close_rear_fender", "closeup",
                     (0.72, REAR_AXLE_Y, 0.55), 110, 12, 60, distance_m=2.0,
                     note="後フェンダー: アーチ形状・前後差"),
        CameraPreset("close_side_step", "closeup", (0.72, 0.0, 0.22),
                     90, 18, 60, distance_m=2.0,
                     note="ステップ/サイドシル: 下部回り込み"),
        CameraPreset("close_sliding_rail", "closeup", (0.72, 1.05, 0.95),
                     95, 6, 65, distance_m=1.9,
                     note="スライドレール実溝・レール端処理"),
        CameraPreset("close_tailgate", "closeup", (0.0, 1.66, 1.05),
                     168, 10, 60, distance_m=2.2,
                     note="テールゲート: 微傾斜・ガラス・取っ手周り"),
        CameraPreset("close_taillight_mount", "closeup", (0.62, 1.62, 1.15),
                     140, 10, 70, distance_m=1.7,
                     note="テールランプ取付: 縦長形状・Dピラー継ぎ目"),
        CameraPreset("close_rear_bumper", "closeup", (0.0, 1.64, 0.45),
                     162, 10, 65, distance_m=2.0,
                     note="リアバンパー: リフレクター凹部・下端処理"),
        CameraPreset("close_spoiler", "closeup", (0.0, 1.45, 1.72),
                     150, 25, 65, distance_m=2.0,
                     note="スポイラー/ルーフ後端"),
    ]


def _detail() -> list[CameraPreset]:
    return [
        CameraPreset("detail_wheel_front", "detail",
                     (0.72, FRONT_AXLE_Y, 0.27), 80, 10, 60, distance_m=1.8,
                     note="前輪: アーチクリアランス・タイヤ幅"),
        CameraPreset("detail_wheel_rear", "detail",
                     (0.72, REAR_AXLE_Y, 0.27), 100, 10, 60, distance_m=1.8,
                     note="後輪: アーチクリアランス"),
        CameraPreset("detail_mirror", "detail", (0.82, -0.82, 1.08),
                     45, 10, 70, distance_m=1.3,
                     note="ドアミラー: 取付部・ハウジング"),
        CameraPreset("detail_grille_upper", "detail", (0.0, -1.66, 0.72),
                     8, 8, 65, distance_m=1.8,
                     note="上部グリル・クロームバー"),
        CameraPreset("detail_door_handle", "detail", (0.73, -0.05, 0.95),
                     88, 6, 70, distance_m=1.4,
                     note="ドアハンドル・パネルギャップ"),
        CameraPreset("detail_roof_edge", "detail", (0.55, 0.20, 1.70),
                     70, 35, 60, distance_m=2.0,
                     note="ルーフ端・雨樋・クラウン"),
        CameraPreset("detail_low_front", "detail", (0.0, -0.60, 0.55),
                     20, 2, 40, fill=0.85,
                     note="低位置フロント: バンパー下端・地上高の見え方"),
        CameraPreset("detail_low_rear", "detail", (0.0, 0.60, 0.60),
                     160, 3, 40, fill=0.85,
                     note="低位置リア: バンパー下端・マフラー周り想定"),
    ]


def all_presets() -> list[CameraPreset]:
    return _overall() + _photo() + _closeup() + _detail()


def presets_by_name() -> dict[str, CameraPreset]:
    return {p.name: p for p in all_presets()}


def select_presets(spec: str | None,
                   presets: list[CameraPreset] | None = None
                   ) -> list[CameraPreset]:
    """Resolve a --views spec: 'all', a category name ('overall', 'photo',
    'closeup', 'detail'), or a comma list mixing categories and view names.
    None/'' defaults to the overall category."""
    presets = all_presets() if presets is None else presets
    if not spec:
        return [p for p in presets if p.category == "overall"]
    by_name = {p.name: p for p in presets}
    chosen: list[CameraPreset] = []
    seen: set[str] = set()
    for token in (t.strip() for t in spec.split(",")):
        if not token:
            continue
        if token == "all":
            group = presets
        elif token in CATEGORIES:
            group = [p for p in presets if p.category == token]
        elif token in by_name:
            group = [by_name[token]]
        else:
            raise ValueError(
                f"unknown view {token!r}; choose from "
                f"{sorted(by_name)} or categories {CATEGORIES} / 'all'")
        for preset in group:
            if preset.name not in seen:
                seen.add(preset.name)
                chosen.append(preset)
    if not chosen:
        raise ValueError(f"no views selected by {spec!r}")
    return chosen


# --- external override ------------------------------------------------------
# JSON shapes accepted by apply_overrides():
#   {"views": {"photo1_front_diag": {"azimuth_deg": 31.5, "distance_m": 6.2,
#                                     "target": [0, -0.1, 0.85], ...}}}
#       -> patch named presets; unknown names must carry every required
#          field (target/azimuth_deg/elevation_deg + distance_m or fill)
#          and are appended as category "custom".
#   {"cameras": [ {full preset dict}, ... ]}   or a bare [ ... ] list
#       -> replace the preset list entirely (estimated-camera handoff).
# A preset dict may also give "position" + "target" instead of
# azimuth/elevation/distance; the spherical form is derived from them.

_PATCHABLE = ("category", "target", "azimuth_deg", "elevation_deg",
              "focal_mm", "distance_m", "fill", "subject_size",
              "subject_center", "roll_deg", "note")


def _preset_from_dict(data: dict, base: CameraPreset | None = None
                      ) -> CameraPreset:
    data = dict(data)
    if "position" in data:
        target = tuple(data.get("target",
                                base.target if base else BODY_CENTER))
        pos = tuple(data.pop("position"))
        rel = (pos[0] - target[0], pos[1] - target[1], pos[2] - target[2])
        dist = math.sqrt(sum(v * v for v in rel))
        if dist <= 0:
            raise ValueError("camera position equals target")
        data.setdefault("target", target)
        data.setdefault("distance_m", dist)
        data.pop("fill", None)
        data.setdefault("elevation_deg",
                        math.degrees(math.asin(rel[2] / dist)))
        data.setdefault("azimuth_deg",
                        math.degrees(math.atan2(rel[0], -rel[1])))
    kwargs = {}
    for key in _PATCHABLE:
        if key in data and data[key] is not None:
            value = data[key]
            if key in ("target", "subject_size", "subject_center"):
                value = tuple(float(v) for v in value)
            kwargs[key] = value
    if base is not None:
        # an explicit distance in an override beats the preset's fill fit
        if "distance_m" in kwargs and "fill" not in kwargs:
            kwargs["fill"] = None
        return replace(base, **kwargs)
    missing = [k for k in ("name", "target", "azimuth_deg", "elevation_deg")
               if k not in data and k not in kwargs]
    if missing:
        raise ValueError(f"custom camera missing fields {missing}: {data!r}")
    if "distance_m" not in kwargs and "fill" not in kwargs:
        raise ValueError(f"custom camera {data.get('name')!r} needs "
                         "distance_m, fill, or position")
    return CameraPreset(name=data["name"],
                        category=kwargs.pop("category", "custom"),
                        **{k: kwargs[k] for k in kwargs})


def apply_overrides(data, presets: list[CameraPreset] | None = None
                    ) -> list[CameraPreset]:
    presets = all_presets() if presets is None else list(presets)
    if isinstance(data, list):
        return [_preset_from_dict(item) for item in data]
    if not isinstance(data, dict):
        raise ValueError("camera JSON must be an object or a list")
    if "cameras" in data:
        return [_preset_from_dict(item) for item in data["cameras"]]
    views = data.get("views", data)
    if not isinstance(views, dict):
        raise ValueError("camera JSON 'views' must be an object")
    by_name = {p.name: i for i, p in enumerate(presets)}
    for name, patch in views.items():
        if not isinstance(patch, dict):
            raise ValueError(f"override for {name!r} must be an object")
        if name in by_name:
            presets[by_name[name]] = _preset_from_dict(
                patch, base=presets[by_name[name]])
        else:
            presets.append(_preset_from_dict({"name": name, **patch}))
    return presets


def load_overrides(path: str,
                   presets: list[CameraPreset] | None = None
                   ) -> list[CameraPreset]:
    with open(path, encoding="utf-8") as fh:
        return apply_overrides(json.load(fh), presets)
