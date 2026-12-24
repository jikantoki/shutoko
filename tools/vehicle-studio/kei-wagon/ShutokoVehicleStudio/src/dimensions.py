"""Palette SW (MK21S) dimensions, landmarks and loft stations. Pure Python.

Catalogue reference (MK21S): L3395 x W1475 x H1735 mm, WB2400 mm.
Game-provisional length is rounded to 3.40 m (config.VehicleConfig).
Blender axes: +X right, -Y forward, +Z up; origin = ground under body centre.
So Y=-1.70 is the front bumper face and Y=+1.70 the rear bumper face.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from config import CFG
from surface_utils import clamp, lerp, profile_value, smooth_profile_value

# --- catalogue / derived ----------------------------------------------------
CATALOGUE = {"length": 3.395, "width": 1.475, "height": 1.735, "wheelbase": 2.400}

FRONT_Y = -CFG.length / 2.0            # -1.70
REAR_Y = CFG.length / 2.0              # +1.70
FRONT_AXLE_Y = FRONT_Y + CFG.front_overhang    # -1.18
REAR_AXLE_Y = FRONT_AXLE_Y + CFG.wheelbase     # +1.22
WHEEL_CENTRE_Z = CFG.tyre_outer_diameter / 2.0  # 0.285
HALF_WIDTH = CFG.width / 2.0           # 0.739

# Longitudinal landmarks (Y). Short bonnet, upright screen, long cabin,
# near-vertical tail: the tall-narrow kei-wagon proportion of the photos.
Y = {
    "front_bumper_face": FRONT_Y,
    "grille_lower": -1.685,
    "headlight": -1.640,
    "hood_front": -1.585,
    "front_axle": FRONT_AXLE_Y,
    "cowl": -0.950,                    # windscreen base / bonnet rear
    "front_door_front": -0.900,
    "front_door_rear": -0.040,
    "b_pillar": -0.010,
    "sliding_door_front": 0.020,
    "sliding_door_rear": 0.840,
    "c_pillar": 0.880,
    "quarter_glass_rear": 1.160,
    "rear_axle": REAR_AXLE_Y,
    "tailgate": 1.655,
    "rear_bumper_face": REAR_Y,
    "roof_front": -0.420,              # windscreen top
    "roof_rear": 1.560,
}

# Heights (Z)
Z = {
    "sill": 0.175,
    "belt_front": 1.010,
    "belt_rear": 1.045,
    "cowl": 0.958,
    "hood_front": 0.828,
    "windscreen_top": 1.625,
    "roof_edge": 1.675,
    "roof_crown": CFG.height,          # 1.735
    "headlight_centre": 0.775,
    "grille_upper_centre": 0.800,
    "grille_lower_centre": 0.385,
    "fog_centre": 0.340,
    "taillight_centre": 1.180,
    "plate_front_centre": 0.615,
    "plate_rear_centre": 0.790,
}

# Wheel arches: front and rear differ (front taller/wider for steering lock),
# neither is a semicircle (see surface_utils.arch_curve).
ARCH = {
    "front": {"centre_y": FRONT_AXLE_Y, "centre_z": WHEEL_CENTRE_Z,
              "radius_y": 0.345, "radius_z": 0.328, "top_flat": 0.20},
    "rear": {"centre_y": REAR_AXLE_Y, "centre_z": WHEEL_CENTRE_Z,
             "radius_y": 0.335, "radius_z": 0.318, "top_flat": 0.14},
}


def arch_top_z(which: str) -> float:
    a = ARCH[which]
    return a["centre_z"] + a["radius_z"] * (1.0 - a["top_flat"] * 0.12)


def arch_z_at(y: float) -> float:
    """Height of the body-side lower edge at station Y: sill height normally,
    rising over each wheel arch. This is what actually opens the arch in the
    lofted side surface instead of painting a black semicircle on it."""
    z = Z["sill"]
    for a in ARCH.values():
        dy = (y - a["centre_y"]) / a["radius_y"]
        if abs(dy) < 1.0:
            crown = math.exp(-(dy / 0.45) ** 2)
            rise = a["centre_z"] + a["radius_z"] * math.sqrt(1.0 - dy * dy)
            rise -= a["top_flat"] * a["radius_z"] * 0.12 * crown
            z = max(z, rise)
    return z


# --- longitudinal profiles ---------------------------------------------------
def roof_crown_z(y: float) -> float:
    """Roof centreline height: screen top -> flat crown -> slight tail drop."""
    return smooth_profile_value([
        (Y["roof_front"] - 0.10, Z["windscreen_top"]),
        (Y["roof_front"] + 0.18, Z["roof_crown"] + 0.003),
        (1.30, Z["roof_crown"] + 0.003),
        (Y["roof_rear"], 1.715),
        (REAR_Y, 1.660),
    ], y)


def hood_z(y: float) -> float:
    return smooth_profile_value([
        # iter7: bonnet leading edge reaches forward/down to the grille
        # and lamp tops (was a black slot between bonnet and bumper)
        (-1.685, 0.805),
        (Y["hood_front"], Z["hood_front"]),
        (-1.25, 0.888),
        (Y["cowl"], Z["cowl"]),
    ], y)


def belt_z(y: float) -> float:
    return profile_value([
        (Y["front_door_front"], Z["belt_front"]),
        (0.40, 1.030),
        (1.20, Z["belt_rear"]),
        (Y["tailgate"], 1.050),
    ], y)


def side_half_width(y: float, z: float) -> float:
    """Approximate body-side |X| at (Y, Z): door bulge, tumblehome above the
    beltline, tuck-under below the sill, plan-view taper at both ends.
    Panels (doors, glass, rails) are laid on this surface + a small offset."""
    # vertical shape: (z, half-width) stops for the cabin/door region
    hw = smooth_profile_value([
        (0.14, 0.640), (0.20, 0.698), (0.38, 0.729), (0.62, HALF_WIDTH - 0.007),
        (0.85, 0.730), (1.02, 0.718), (1.20, 0.688), (1.45, 0.652),
        (1.62, 0.618), (1.68, 0.585),
    ], z)
    # plan taper: nose and tail corners round away
    taper = smooth_profile_value([
        (FRONT_Y, 0.86), (-1.58, 0.965), (-1.38, 1.0),
        (1.42, 1.0), (1.62, 0.975), (REAR_Y, 0.90),
    ], y)
    # fender swell over the arches
    swell = 0.0
    for a in ARCH.values():
        swell = max(swell, 0.007 * math.exp(-(((y - a["centre_y"]) / 0.30) ** 2))
                    * clamp(1.0 - abs(z - 0.55) / 0.45, 0.0, 1.0))
    # cap so panel offsets (+2.5..6 mm) never push past the 1.478 m width;
    # the shell stations themselves carry the 0.739 fender crest
    return min(hw * taper + swell, HALF_WIDTH - 0.007)


# --- loft stations for the main shell ---------------------------------------
@dataclass(frozen=True)
class Station:
    y: float
    half_width: float        # max |X| of this section
    z_shoulder: float        # beltline / bonnet-shoulder height
    shoulder_ratio: float    # |X|/half_width at the shoulder point
    top_ratio: float         # |X|/half_width where the section hands over
                             # to bonnet / glass / roof / tailgate panels
    top_rise: float          # Z rise from shoulder to that hand-over point
    z_under: float = 0.155   # underbody centre height


def _st(y, hw, z_sh, sh_r=0.955, top_r=0.885, top_rise=0.035, z_under=0.155):
    return Station(y, hw, z_sh, sh_r, top_r, top_rise, z_under)


# Dense around the arches so the rising lower edge traces the arch curve;
# support stations flank every crease (cowl, beltline ends, tailgate).
STATIONS: list[Station] = [
    _st(-1.615, 0.655, 0.600, 0.90, 0.34, 0.150, 0.210),   # nose cap behind bumper/grille (iter3: cap showed through opening)
    _st(-1.600, 0.700, 0.715, 0.92, 0.52, 0.085, 0.185),
    _st(-1.585, 0.722, 0.795, 0.935, 0.66, 0.030, 0.165),  # bonnet leading edge
    _st(-1.500, 0.734, 0.820, 0.945, 0.72, 0.028),
    _st(-1.400, 0.738, 0.845, 0.950, 0.76, 0.026),
    _st(-1.320, 0.738, 0.862, 0.952, 0.78, 0.025),         # front arch leading
    _st(-1.250, 0.739, 0.875, 0.954, 0.80, 0.024),
    _st(-1.180, 0.739, 0.888, 0.955, 0.82, 0.023),         # front axle
    _st(-1.110, 0.738, 0.900, 0.955, 0.84, 0.022),
    _st(-1.030, 0.738, 0.918, 0.956, 0.86, 0.020),
    _st(-0.950, 0.736, 0.945, 0.958, 0.875, 0.012),        # cowl
    _st(-0.900, 0.735, 1.010, 0.965, 0.885, 0.030),        # front door front / A base
    _st(-0.600, 0.737, 1.015, 0.968, 0.888, 0.030),
    _st(-0.300, 0.738, 1.020, 0.970, 0.890, 0.030),
    _st(-0.040, 0.738, 1.025, 0.970, 0.890, 0.030),        # B pillar
    _st(0.300, 0.739, 1.030, 0.970, 0.890, 0.030),
    _st(0.650, 0.739, 1.038, 0.970, 0.890, 0.030),
    _st(0.860, 0.738, 1.042, 0.969, 0.888, 0.030),         # C pillar / arch leading
    _st(0.960, 0.738, 1.045, 0.968, 0.886, 0.030),
    _st(1.060, 0.739, 1.046, 0.967, 0.884, 0.030),
    _st(1.220, 0.739, 1.047, 0.966, 0.882, 0.030),         # rear axle
    _st(1.380, 0.737, 1.048, 0.965, 0.880, 0.030),
    _st(1.500, 0.738, 1.050, 0.962, 0.875, 0.030),
    _st(1.600, 0.728, 1.052, 0.958, 0.865, 0.028),
    _st(1.665, 0.712, 1.055, 0.950, 0.845, 0.022, 0.175),  # tailgate shut face
]

SECTION_POINT_COUNT = 10


def section_points(st: Station) -> list[tuple[float, float]]:
    """Right-half cross-section as (x, z) pairs, underbody centre -> shoulder
    hand-over. Same point count for every station so the loft is clean quads.
    The lower side points ride up over the wheel arches (arch_z_at)."""
    hw, sh = st.half_width, st.z_shoulder
    arch = arch_z_at(st.y)
    # over an arch the side must not dip below the arch curve; elsewhere the
    # lower edge is the sill. Front/rear faces keep their own under height.
    low = max(Z["sill"], arch) if -1.62 < st.y < 1.64 else max(0.20, arch)
    span = max(sh - low, 0.05)
    pts = [
        (0.0, st.z_under),                                   # 0 underbody centre
        (0.52 * hw, st.z_under + 0.004),                     # 1 floor
        (0.845 * hw, max(st.z_under + 0.01, low - 0.048)),   # 2 tuck-under / arch inner
        (0.965 * hw, low),                                   # 3 sill / arch lip root
        (1.000 * hw, low + 0.36 * span),                     # 4 max width, lower
        (0.998 * hw, low + 0.60 * span),                     # 5 door bulge
        (0.984 * hw, low + 0.81 * span),                     # 6 upper door
        (0.962 * hw, sh - 0.042),                            # 7 shoulder roll
        (st.shoulder_ratio * hw, sh),                        # 8 shoulder / beltline
        (st.top_ratio * hw, sh + st.top_rise),               # 9 hand-over to top panels
    ]
    # guarantee monotone Z so subdivision never folds the section
    out = [pts[0]]
    for x, z in pts[1:]:
        out.append((x, max(z, out[-1][1] + 0.004)))
    return out


def wheel_positions() -> dict[str, tuple[float, float, float]]:
    """Wheel centre anchors (Blender axes). FL = front-left (-X, -Y)."""
    return {
        "Wheel_FL": (-CFG.track_front / 2.0, FRONT_AXLE_Y, WHEEL_CENTRE_Z),
        "Wheel_FR": (CFG.track_front / 2.0, FRONT_AXLE_Y, WHEEL_CENTRE_Z),
        "Wheel_RL": (-CFG.track_rear / 2.0, REAR_AXLE_Y, WHEEL_CENTRE_Z),
        "Wheel_RR": (CFG.track_rear / 2.0, REAR_AXLE_Y, WHEEL_CENTRE_Z),
    }
