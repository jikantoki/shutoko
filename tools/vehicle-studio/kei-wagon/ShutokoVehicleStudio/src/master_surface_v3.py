"""Palette SW v3 master surface (round-3 emergency rebuild).

Root-cause fix vs v2: v2 lifted whole section-ring rows to form the wheel
arch, which domed the front fender and caved the rear quarter.  Here the
outer skin is a smooth parametric surface FIRST; the arch is cut out of it
(face discard in build_v3) and only a local lip/tub is added.  Arch shape
therefore cannot deform hood, doors or quarter panel.

Axes: +X right, -Y forward, +Z up, origin ground/body centre, metres.
Real dimensions: 3395 x 1475 x 1735 mm, WB 2400, tyre 165/55R14.
"""
from __future__ import annotations
import math

LENGTH = 3.395
WIDTH = 1.475
HEIGHT = 1.735
HALF_W = WIDTH / 2.0
Y_FRONT = -LENGTH / 2.0
Y_REAR = LENGTH / 2.0
FRONT_AXLE_Y = -1.1775
REAR_AXLE_Y = 1.2225
WHEELBASE = 2.40
TYRE_R = 0.2685
TYRE_W = 0.165
TRACK_F = 1.290
TRACK_R = 1.280
BELTLINE_Z = 1.08
WINDOW_BOT_Z = 1.105
WINDOW_TOP_Z = 1.605
ARCH_RY = 0.348          # arch opening half-length
ARCH_RZ = 0.348          # arch opening height radius (apex z = 0.617)
ARCH_CZ = TYRE_R


def clamp(v, a, b):
    return a if v < a else b if v > b else v


def ss(t):
    t = clamp(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def catmull(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return 0.5 * ((2 * p1) + (-p0 + p2) * t +
                  (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
                  (-p0 + 3 * p1 - 3 * p2 + p3) * t3)


def interp_pts(pts, x):
    if x <= pts[0][0]:
        return pts[0][1]
    if x >= pts[-1][0]:
        return pts[-1][1]
    for i in range(len(pts) - 1):
        if pts[i][0] <= x <= pts[i + 1][0]:
            t = (x - pts[i][0]) / (pts[i + 1][0] - pts[i][0])
            p0 = pts[max(i - 1, 0)][1]
            p3 = pts[min(i + 2, len(pts) - 1)][1]
            return catmull(p0, pts[i][1], pts[i + 1][1], p3, t)
    return pts[-1][1]


# --- side half-width section shape S(z): smooth, no arch influence at all
SECTION_W = [
    (0.150, 0.655), (0.200, 0.700), (0.300, 0.726), (0.450, 0.7330),
    (0.600, 0.7340), (0.750, 0.734), (0.900, 0.724), (1.000, 0.715),
    (1.080, 0.708), (1.200, 0.692), (1.350, 0.672), (1.500, 0.648),
    (1.605, 0.626), (1.660, 0.600),
]


def _long_taper(y):
    """Corner rounding of the side skin toward nose / tail."""
    f = 1.0
    if y < -1.40:
        f -= 0.085 * ss((-1.40 - y) / 0.20)
    if y > 1.42:
        f -= 0.075 * ss((y - 1.42) / 0.18)
    return f


def _press(y, z):
    """Subtle door press-line / sculpt, windowed to the door region."""
    win = ss((y + 0.95) / 0.25) * ss((1.30 - y) / 0.25)
    return win * (0.0022 * math.exp(-((z - 0.620) / 0.030) ** 2)
                  - 0.0022 * math.exp(-((z - 0.450) / 0.065) ** 2)
                  + 0.0020 * math.exp(-((z - 1.030) / 0.028) ** 2))


def half_width(y, z):
    return interp_pts(SECTION_W, clamp(z, 0.150, 1.660)) * _long_taper(y) \
        + _press(y, z)


# --- longitudinal top profile (hood -> windshield -> roof)
TOP_PROFILE = [
    (-1.600, 0.868), (-1.500, 0.892), (-1.380, 0.910), (-1.220, 0.928),
    (-1.080, 0.950), (-0.990, 0.982), (-0.930, 1.025), (-0.840, 1.185),
    (-0.740, 1.335), (-0.640, 1.475), (-0.550, 1.595), (-0.475, 1.680),
    (-0.380, 1.718), (-0.150, 1.732), (0.300, 1.735), (0.800, 1.735),
    (1.200, 1.732), (1.420, 1.724), (1.530, 1.710), (1.600, 1.692),
]


def top_z(y):
    return interp_pts(TOP_PROFILE, y)


def top_halfw(y):
    """Half width of the top panel (hood / roof) edge."""
    return interp_pts([
        (-1.600, 0.585), (-1.480, 0.650), (-1.300, 0.678), (-1.100, 0.685),
        (-0.970, 0.660), (-0.800, 0.632), (-0.550, 0.600), (-0.400, 0.598),
        (0.300, 0.602), (1.200, 0.600), (1.530, 0.585), (1.600, 0.565),
    ], y)


def top_crown(y):
    """Centre-to-edge drop of the top panel."""
    return interp_pts([(-1.60, 0.030), (-1.20, 0.038), (-0.95, 0.042),
                       (-0.50, 0.045), (0.30, 0.046), (1.60, 0.040)], y)


def top_point(y, u):
    """u in -1..1 across the top panel."""
    x = u * top_halfw(y)
    z = top_z(y) - top_crown(y) * abs(u) ** 2.6
    return (x, y, z)


def side_top_z(y):
    """Upper boundary of the side skin: fender shoulder -> beltline."""
    if y >= -0.880:
        return BELTLINE_Z + 0.012
    # fender shoulder follows the hood edge height
    return top_z(y) - top_crown(y) - 0.004


def side_top_x(y):
    """Half width where the side skin meets hood / beltline."""
    if y >= -0.880:
        return half_width(y, BELTLINE_Z)
    return top_halfw(y)


def side_point(y, z, side=1.0, offset=0.0):
    """Point on the side skin.  Shoulder rolls inward near the top edge
    (fender -> hood) over the last 0.14 m; elsewhere pure section width."""
    x = half_width(y, z)
    top = side_top_z(y)
    if y < -0.80 and z > top - 0.15:
        k = ss((z - (top - 0.15)) / 0.15)
        x = lerp(x, side_top_x(y), k * 0.92)
    return (side * (x + offset), y, z)


def in_arch(y, z, pad=0.0):
    for axle in (FRONT_AXLE_Y, REAR_AXLE_Y):
        if ((y - axle) / (ARCH_RY + pad)) ** 2 + \
           ((z - ARCH_CZ) / (ARCH_RZ + pad)) ** 2 < 1.0 and z > 0.185:
            return True
    return False


def arch_edge_point(axle, ang, side, inset=0.0, grow=0.0):
    """Point on the arch opening boundary (ang 0=rear, pi=front)."""
    y = axle + (ARCH_RY + grow) * math.cos(ang)
    z = ARCH_CZ + (ARCH_RZ + grow) * math.sin(ang)
    x = half_width(y, z) - inset
    return (side * x, y, max(z, 0.185))


# --- front / rear face surfaces
def y_front(x, z):
    return (Y_FRONT + 0.004
            + 0.150 * (abs(x) / HALF_W) ** 4.0
            + 0.105 * ss((z - 0.760) / 0.115)
            + 0.055 * ss((0.300 - z) / 0.130))


def y_rear(x, z):
    return (Y_REAR - 0.004
            - 0.135 * (abs(x) / HALF_W) ** 4.0
            - 0.062 * ss((z - 1.480) / 0.180)
            - 0.048 * ss((0.320 - z) / 0.150))


def front_point(x, z, offset=0.0):
    return (x, y_front(x, z) - offset, z)


def rear_point(x, z, offset=0.0):
    return (x, y_rear(x, z) + offset, z)


# --- window / door layout (photo 2)
def front_window_front_y(z):
    return lerp(-0.870, -0.505, ss((z - WINDOW_BOT_Z) /
                                     (WINDOW_TOP_Z - WINDOW_BOT_Z)))


WINDOWS = {"front": (0.150, None), "sliding": (0.970, 0.262),
           "quarter": (1.462, 1.062)}
PILLARS = {"B": (0.150, 0.262), "C": (0.970, 1.062), "D": (1.462, 1.592)}
DOORS = {"front": (-0.845, 0.190, 0.250, 1.068),
         "sliding": (0.232, 1.008, 0.250, 1.068)}
RAIL = (0.985, 1.448, 0.688)
HANDLES = {"front": -0.020, "sliding": 0.348}
