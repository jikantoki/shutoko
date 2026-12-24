"""Palette SW v2 master surface: single source of truth for body geometry.

All panels, glass, lamps and trim are derived from the functions here so
adjacent parts share boundary curves by construction (round-2 redesign).

Axes: +X right, -Y forward, +Z up, origin ground/body centre, metres.
Real dimensions: 3395 x 1475 x 1735 mm, WB 2400, tyre 165/55R14.
"""
from __future__ import annotations
import math

LENGTH = 3.395
WIDTH = 1.475
HEIGHT = 1.735
HALF_W = WIDTH / 2.0            # 0.7375
Y_FRONT = -LENGTH / 2.0         # -1.6975
Y_REAR = LENGTH / 2.0
FRONT_AXLE_Y = -1.1775          # front overhang 0.520
REAR_AXLE_Y = 1.2225            # rear overhang 0.475
WHEELBASE = 2.40
TYRE_R = 0.2685
TYRE_W = 0.165
TRACK_F = 1.290
TRACK_R = 1.280
BELTLINE_Z = 1.08
WINDOW_BOT_Z = 1.105
WINDOW_TOP_Z = 1.608
ROOF_Z = HEIGHT


def clamp(v, a, b):
    return a if v < a else b if v > b else v


def ss(t):
    """smoothstep 0..1"""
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
    """Smooth (Catmull-Rom) interpolation over sorted (x, y) points."""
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


# --- longitudinal top profile: (y, top z) hood -> windshield -> roof -> rear
TOP_PROFILE = [
    (-1.58, 0.905), (-1.45, 0.930), (-1.30, 0.932), (-1.18, 0.952),
    (-1.05, 0.988), (-0.98, 1.022), (-0.88, 1.170), (-0.76, 1.320),
    (-0.64, 1.470), (-0.54, 1.600), (-0.46, 1.685), (-0.36, 1.718),
    (-0.15, 1.732), (0.30, 1.735), (0.80, 1.735), (1.20, 1.732),
    (1.42, 1.724), (1.53, 1.708), (1.60, 1.690),
]

# --- width scale along length (front/rear taper of the loft ends)
WIDTH_SCALE = [
    (-1.58, 0.985), (-1.45, 1.0), (-1.18, 1.0), (-0.60, 0.998),
    (0.0, 1.0), (0.80, 1.0), (1.22, 1.0), (1.45, 0.995), (1.60, 0.975),
]

# --- half-section template, cabin station: (z, half width)
SECTION_CABIN = [
    (0.150, 0.000), (0.150, 0.380), (0.175, 0.600), (0.210, 0.688),
    (0.350, 0.719), (0.500, 0.730), (0.620, 0.731), (0.780, 0.717),
    (0.920, 0.710), (1.020, 0.704), (1.080, 0.702), (1.180, 0.692),
    (1.320, 0.672), (1.450, 0.652), (1.560, 0.632), (1.630, 0.612),
    (1.685, 0.572), (1.720, 0.470), (1.733, 0.290), (1.735, 0.000),
]
# --- half-section template, hood station (top ~0.93): same row count
SECTION_HOOD = [
    (0.150, 0.000), (0.150, 0.380), (0.175, 0.600), (0.210, 0.688),
    (0.350, 0.719), (0.500, 0.730), (0.620, 0.731), (0.740, 0.717),
    (0.830, 0.706), (0.862, 0.686), (0.882, 0.660), (0.892, 0.605),
    (0.898, 0.535), (0.901, 0.450), (0.903, 0.355), (0.904, 0.265),
    (0.905, 0.185), (0.905, 0.110), (0.906, 0.050), (0.906, 0.000),
]
N_ROWS = len(SECTION_CABIN)


def top_z(y):
    return interp_pts(TOP_PROFILE, y)


def width_scale(y):
    return interp_pts(WIDTH_SCALE, y)


def arch_bottom_z(y):
    """Side lower edge height: skirt line, rising over the wheel arches."""
    z = 0.195
    for axle, apex in ((FRONT_AXLE_Y, 0.590), (REAR_AXLE_Y, 0.635)):
        d = abs(y - axle)
        half = 0.355
        if d < half:
            # ellipse-ish arch, flattened apex
            t = d / half
            z = max(z, 0.195 + (apex - 0.195) * (1.0 - t ** 2.6) ** 0.62)
    return z


def _flare(y, z):
    """Fender flare: extra width near axles, mid-height rows only."""
    if z < 0.30 or z > 1.02:
        return 0.0
    band = ss((z - 0.30) / 0.18) * ss((1.02 - z) / 0.18)
    f = 0.0
    for axle in (FRONT_AXLE_Y, REAR_AXLE_Y):
        f += 0.0020 * math.exp(-((y - axle) / 0.34) ** 2)
    return f * band


def _press(z):
    """Press-line ridge / sculpt dip on the door side."""
    return (0.0045 * math.exp(-((z - 0.615) / 0.035) ** 2)
            - 0.0035 * math.exp(-((z - 0.44) / 0.07) ** 2)
            + 0.003 * math.exp(-((z - 1.045) / 0.03) ** 2))


def section_rows(y):
    """Half-section rows [(halfw, z), ...] bottom-centre -> top-centre."""
    top = top_z(y)
    # morph hood<->cabin template by top height
    s = ss((top - 0.906) / (1.735 - 0.906))
    ws = width_scale(y)
    bot = arch_bottom_z(y)
    rows = []
    for i in range(N_ROWS):
        zh, wh = SECTION_HOOD[i]
        zc, wc = SECTION_CABIN[i]
        z = lerp(zh, zc, s)
        w = lerp(wh, wc, s)
        # scale cabin template so its crown matches the local top profile
        if s > 0.0 and zc > 1.60:
            z = lerp(z, top - (1.735 - zc) * (0.55 + 0.45 * s), s)
        w *= ws
        if 0.25 < z < 1.10:
            w += _flare(y, z) + _press(z) * (1.0 if -0.95 < y < 1.55 else 0.3)
        rows.append([w, z])
    # cap upper rows by the local top surface (hood / windshield slope)
    for i in range(8, N_ROWS):
        w, z = rows[i]
        zlimit = top - 0.055 * (w / 0.64) ** 2 + 0.002
        if z > zlimit:
            rows[i][1] = zlimit
    for i in range(N_ROWS - 2, 7, -1):
        if rows[i][1] > rows[i + 1][1] - 0.003:
            rows[i][1] = rows[i + 1][1] - 0.003
    # arch: lift lower side rows to the arch curve, tuck width slightly
    if bot > 0.20:
        lift = bot - 0.210
        for i, (w, z) in enumerate(rows):
            if i >= 2 and z < bot + 0.16:
                k = ss((bot + 0.16 - z) / 0.16)
                rows[i][1] = z + lift * k
                rows[i][0] = w * (1.0 - 0.045 * k)
    # enforce monotonic z (no inverted rows -> no degenerate faces)
    for i in range(1, N_ROWS):
        if rows[i][1] < rows[i - 1][1] + 0.004:
            rows[i][1] = rows[i - 1][1] + 0.004
    rows[0][0] = 0.0
    rows[-1][0] = 0.0
    return [(w, z) for w, z in rows]


def side_half_width(y, z):
    """Body side half width at (y, z) from the master section.

    Above the beltline the cabin template governs even at windshield
    stations, where the loft section itself is capped by the slope.
    """
    if z > BELTLINE_Z:
        pts = [(r[0], r[1]) for r in SECTION_CABIN if r[0] >= BELTLINE_Z]
        return interp_pts(pts, clamp(z, pts[0][0], pts[-1][0])) * width_scale(y)
    rows = section_rows(y)
    pts = [(r[1], r[0]) for r in rows[2:-2] if r[1] <= BELTLINE_Z + 0.02]
    return interp_pts(pts, clamp(z, pts[0][0], pts[-1][0]))


def side_point(y, z, side=1.0, offset=0.0):
    return (side * (side_half_width(y, z) + offset), y, z)


def roof_z(y, x):
    """Roof / hood / windshield top surface height at (y, x)."""
    top = top_z(y)
    return top - 0.055 * (abs(x) / 0.64) ** 2


def y_front(x, z):
    """Front cap surface: y of the nose at (x, z)."""
    return (Y_FRONT + 0.007
            + 0.118 * (abs(x) / HALF_W) ** 3.2
            + 0.088 * ss((z - 0.815) / 0.115)
            + 0.058 * ss((0.315 - z) / 0.125))


def y_rear(x, z):
    """Rear cap surface: y of the tail at (x, z)."""
    return (Y_REAR - 0.007
            - 0.105 * (abs(x) / HALF_W) ** 3.0
            - 0.075 * ss((z - 1.545) / 0.145)
            - 0.052 * ss((0.360 - z) / 0.140))


def front_point(x, z, offset=0.0):
    return (x, y_front(x, z) - offset, z)


def rear_point(x, z, offset=0.0):
    return (x, y_rear(x, z) + offset, z)


# --- window / pillar layout along the side (y ranges, from photo 2)
# front window front edge slants with the A-pillar
def front_window_front_y(z):
    return lerp(-0.875, -0.475, ss((z - WINDOW_BOT_Z) /
                                     (WINDOW_TOP_Z - WINDOW_BOT_Z)))


WINDOWS = {  # name: (y_rear_edge, y_front_edge or None for slanted)
    "front": (0.155, None),
    "sliding": (0.975, 0.265),
    "quarter": (1.470, 1.065),
}
PILLARS = {  # black/body strips between windows: (y0, y1)
    "B": (0.155, 0.265),
    "C": (0.975, 1.065),
    "D": (1.470, 1.585),
}
DOORS = {  # (y_front, y_rear, z_bot, z_top)
    "front": (-0.855, 0.195, 0.245, 1.070),
    "sliding": (0.235, 1.015, 0.245, 1.070),
}
RAIL = (0.985, 1.455, 0.685)   # y0, y1, z centre
HANDLES = {"front": -0.015, "sliding": 0.355}  # y, z=0.935


def stations():
    """Loft station y values, dense near ends / arches / pillars."""
    ys = set()
    y = -1.58
    while y <= 1.6001:
        ys.add(round(y, 4))
        y += 0.055
    for c in (FRONT_AXLE_Y, REAR_AXLE_Y):
        for d in (-0.355, -0.30, -0.22, -0.12, 0.0, 0.12, 0.22, 0.30, 0.355):
            ys.add(round(c + d, 4))
    for c in (-0.98, -0.855, -0.46, 0.195, 0.265, 0.975, 1.065, 1.470):
        ys.add(c)
    return sorted(y for y in ys if -1.58 <= y <= 1.60)
