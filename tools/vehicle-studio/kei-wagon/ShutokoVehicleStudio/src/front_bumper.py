"""工程C/D: front bumper with REAL openings + headlamp / grille mounts.

- Lower grille: an actual hole bridged ring-to-ring (outer bumper outline ->
  trapezoid opening, 上広下狭・丸角), with a reveal wall going 90 mm deep to a
  dark honeycomb back panel with real fin geometry. No texture, no sticker.
- Fog lamps: recessed bowls (rim ring -> inner ring -> lens) sunk into the
  bumper face, seam covered by a trim ring. Not pasted-on discs.
- Headlamps: mounting outline + convex placeholder lens + chrome bar mount.
Outline functions are pure so build.py can export the mount JSON.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, grid_panel, ring_frame, tube_along_path
from surface_utils import (align_ring_start, clamp, resample_closed_2d,
                           rounded_rect_2d, smoothstep, superellipse_2d,
                           trapezoid_outline)

RING_POINTS = 56


def front_face_y(x: float, z: float) -> float:
    """Bumper front surface depth: flat centre, corners wrap rearward,
    top/bottom tuck under. Y is negative toward the front."""
    wrap = 0.185 * smoothstep((abs(x) - 0.48) / 0.23) ** 2
    top_tuck = 0.22 * max(0.0, z - 0.62)
    bottom_tuck = 0.38 * max(0.0, 0.25 - z)
    return dim.FRONT_Y + 0.001 + wrap + top_tuck + bottom_tuck


# --- pure mount outlines (exported to JSON) ----------------------------------
# Lower-grille opening proportions (iter7, front-photo based): top edge
# 0.90 m, bottom edge 0.675 m = 75% of top, height 0.320 m, corner R~40 mm.
# The bottom edge is flat/straight, not pointed.
GRILLE_TOP_W, GRILLE_BOT_W, GRILLE_H = 0.90, 0.675, 0.320


def grille_half_width_at(z: float) -> float:
    """Opening half-width at height z (linear trapezoid sides)."""
    cz = dim.Z["grille_lower_centre"]
    t = clamp((z - (cz - GRILLE_H / 2.0)) / GRILLE_H, 0.0, 1.0)
    return (GRILLE_BOT_W + (GRILLE_TOP_W - GRILLE_BOT_W) * t) / 2.0


def grille_lower_outline(depth: float = 0.0):
    """Trapezoid opening outline (x, y, z), CCW seen from the front."""
    pts2d = align_ring_start(resample_closed_2d(
        trapezoid_outline(GRILLE_TOP_W, GRILLE_BOT_W, GRILLE_H, 0.040),
        RING_POINTS))
    cz = dim.Z["grille_lower_centre"]
    return [(x, front_face_y(x, cz + v) + depth, cz + v) for (x, v) in pts2d]


def grille_upper_outline():
    pts2d = resample_closed_2d(rounded_rect_2d(0.84, 0.090, 0.038), 40)
    cz = dim.Z["grille_upper_centre"] - 0.015
    return [(x, -1.680 + 0.026 * smoothstep((abs(x) - 0.28) / 0.14), cz + v)
            for (x, v) in pts2d]


def headlight_outline(side: float):
    """Horizontal wedge lamp: wide, low, outer end wrapping rearward."""
    # iter7 (front photo): lamp 0.29 x ~0.12 outboard of the wide upper
    # horizontal lamp flowing into the upper grille, not an eyeball.
    cx, cz = side * 0.565, dim.Z["headlight_centre"] - 0.018
    pts = []
    for (u, v) in superellipse_2d(0.145, 0.058, 3.2, segments=40):
        x = cx + side * u
        # taper the inner end, sweep the outer end back around the corner
        z = cz + v * (0.82 + 0.18 * (u / 0.145 * 0.5 + 0.5)) + 0.010 * (u / 0.145)
        y = -1.684 + 0.150 * smoothstep((abs(x) - 0.60) / 0.11) ** 2 \
            + 0.014 * max(0.0, v) / 0.062
        pts.append((x, y, z))
    return pts


def _plan_y(x_abs: float) -> float:
    """Front bumper surface Y at |X| from the corner plan stations."""
    pts = _FRONT_PLAN
    if x_abs <= pts[0][0]:
        return pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x_abs <= x1:
            t = (x_abs - x0) / (x1 - x0)
            return y0 + (y1 - y0) * (t * t * (3.0 - 2.0 * t))
    return pts[-1][1]


def fog_outline(side: float):
    # iter7: rim follows the corner-wrap surface (was buried behind it)
    cx, cz = side * 0.575, dim.Z["fog_centre"]
    return [(cx + u, _plan_y(abs(cx + u)) - 0.002, cz + v)
            for (u, v) in rounded_rect_2d(0.170, 0.105, 0.038, corner_segments=3)]


def plate_front_outline():
    # iter7: plate sits over the lower-grille lattice centre (real car),
    # not on the painted band above it
    cz = 0.405
    return [(x, -1.662 + 0.006 * (x / 0.165) ** 2, cz + v)
            for (x, v) in rounded_rect_2d(0.330, 0.165, 0.012, corner_segments=2)]


# --- geometry helpers ----------------------------------------------------------
def _merge(parts):
    verts, faces = [], []
    for v, f in parts:
        offset = len(verts)
        verts.extend(v)
        faces.extend(tuple(i + offset for i in face) for face in f)
    return verts, faces


def convex_lens(outline, centre, bulge_y: float):
    """Placeholder lens: outer ring -> mid ring (pushed out) -> centre fan.
    Quads everywhere except the small centre fan."""
    # iter7: many shallow rings following a cosine dome; the old 3-ring
    # fan with centre at 1.25x bulge read as a faceted eyeball.
    rings = []
    for scale, bulge_frac in ((0.90, 0.32), (0.76, 0.58), (0.58, 0.79),
                              (0.38, 0.92), (0.18, 0.99)):
        ring = [tuple(centre[k] + (p[k] - centre[k]) * scale for k in range(3))
                for p in outline]
        rings.append([(x, y + bulge_y * bulge_frac, z) for (x, y, z) in ring])
    verts = list(outline) + [p for ring in rings for p in ring] + \
        [(centre[0], centre[1] + bulge_y * 1.0, centre[2])]
    n = len(outline)
    faces = []
    for r in range(len(rings)):
        base, nxt = r * n, (r + 1) * n
        for i in range(n):
            j = (i + 1) % n
            faces.append((base + i, base + j, nxt + j, nxt + i))
    last = len(rings) * n
    for i in range(n):
        faces.append((last + i, last + (i + 1) % n, last + n))
    return verts, faces


def recess_bowl(outline, centre, depth: float):
    """Rim ring -> sunken inner ring -> back ring. A real depression."""
    inner = [tuple(centre[k] + (p[k] - centre[k]) * 0.78 for k in range(3))
             for p in outline]
    inner = [(x, y + depth * 0.75, z) for (x, y, z) in inner]
    back = [tuple(centre[k] + (p[k] - centre[k]) * 0.62 for k in range(3))
            for p in outline]
    back = [(x, y + depth, z) for (x, y, z) in back]
    verts = list(outline) + inner + back
    n = len(outline)
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
        faces.append((n + i, n + j, 2 * n + j, 2 * n + i))
    return verts, faces, back


# Plan-view stations around the front corner (x, y), centre -> side rear.
# Iter7: the upper band + side wrap are ONE grid through these stations so
# the corner has compound curvature and wraps into the fender, instead of
# a flat side slab meeting the front face at a vertical seam line.
_FRONT_PLAN = [(0.0, -1.699), (0.20, -1.699), (0.40, -1.698),
               (0.54, -1.692), (0.63, -1.675), (0.695, -1.635),
               (0.728, -1.565), (0.736, -1.475), (0.734, -1.395)]


def _front_wrap_grid(z_rows, top_tuck=0.045, side_only=False):
    """Wrap grid; side_only=True returns only the corner/side columns
    (both sides) so the lower grille opening stays open."""
    if side_only:
        cols_r = [(x, y) for (x, y) in _FRONT_PLAN if x >= 0.54]
        grids = []
        for sign in (-1.0, 1.0):
            cols = [(sign * x, y) for (x, y) in
                    (cols_r if sign > 0 else reversed(cols_r))]
            grids.append(_wrap_rows(cols, z_rows, top_tuck))
        return grids
    cols = [(-x, y) for (x, y) in reversed(_FRONT_PLAN[1:])] + _FRONT_PLAN
    return [_wrap_rows(cols, z_rows, top_tuck)]


def _wrap_rows(cols, z_rows, top_tuck):
    rows = []
    for z in z_rows:
        tuck = top_tuck * smoothstep((z - 0.68) / 0.13)
        bottom = 0.30 * max(0.0, 0.24 - z)
        row = []
        for (x, y) in cols:
            # side columns also follow the body's vertical tumblehome
            inset = 0.0
            if abs(x) > 0.68:
                inset = max(0.0, 0.736 - dim.side_half_width(-1.42, z) - 0.002)
            row.append((x - (inset if x > 0 else -inset),
                        y + tuck + bottom, z))
        rows.append(row)
    return grid_panel(rows)


def _bumper_shell():
    parts = []
    # lower frame: outer outline -> grille opening (the real hole).
    # Outer ring is wider than the opening and its wrapped sides sit
    # inboard of the corner-wrap grid, which covers the seam.
    outer2d = align_ring_start(resample_closed_2d(
        rounded_rect_2d(1.450, 0.450, 0.110), RING_POINTS))
    cz = 0.352
    outer = [(x, front_face_y(x, cz + v), cz + v) for (x, v) in outer2d]
    parts.append(ring_frame(outer, grille_lower_outline()))
    # reveal wall: opening -> 90 mm deep back ring
    parts.append(ring_frame(grille_lower_outline(), grille_lower_outline(depth=0.090)))
    # upper band + corner wraps + side returns as one continuous grid,
    # top edge tucked back under the bonnet leading edge (no black slot)
    parts.extend(_front_wrap_grid(
        (0.520, 0.600, 0.680, 0.745, 0.790, 0.812)))
    # lower corner/side returns below the upper band, same plan stations
    # (front-centre columns are hidden behind the lower ring frame)
    parts.extend(_front_wrap_grid(
        (0.150, 0.240, 0.360, 0.470, 0.540), top_tuck=0.0,
        side_only=True))
    # lower valance tuck-under
    rows = [[(x, front_face_y(x, z) + back, z)
             for x in (-0.620, -0.400, 0.0, 0.400, 0.620)]
            for z, back in ((0.165, 0.0), (0.128, 0.070))]
    parts.append(grid_panel(rows))
    return _merge(parts)


def _grille_back_and_fins():
    """Dark recessed back panel + fine lattice (honeycomb stand-in).

    Iter7: the 3 thick horizontal bars are gone. A flat dark panel sits
    95 mm deep; in front of it a fine square lattice (~30 mm pitch,
    4-5 mm bars) clipped to the trapezoid gives the dark honeycomb read
    at render distance. Precise honeycomb cells remain a later step.
    """
    cz = dim.Z["grille_lower_centre"]
    # iter7b: back panel at 72 mm depth, IN FRONT of the Body_Main nose
    # cap (y=-1.615) whose pointed silhouette was the "shield" seen
    # through the opening in iter<=7a; lattice at 48 mm.
    depth_y = front_face_y(0.0, cz) + 0.072
    # flat back panel as a grid clipped by the trapezoid sides
    rows = []
    for z in (cz - 0.145, cz - 0.075, cz, cz + 0.075, cz + 0.145):
        half = grille_half_width_at(z) - 0.004
        rows.append([(half * u, depth_y + 0.010 * abs(u) ** 2, z)
                     for u in (-1.0, -0.6, -0.25, 0.0, 0.25, 0.6, 1.0)])
    parts = [grid_panel(rows)]
    lattice_y = front_face_y(0.0, cz) + 0.048
    # vertical bars
    x = -0.45
    while x <= 0.451:
        # z range where this x is inside the trapezoid (with margin)
        z_lo = cz - GRILLE_H / 2.0 + 0.008
        z_hi = cz + GRILLE_H / 2.0 - 0.008
        # bottom is narrower: raise z_lo until the side clears |x|
        while z_lo < z_hi and grille_half_width_at(z_lo) < abs(x) + 0.010:
            z_lo += 0.01
        if z_hi - z_lo > 0.03:
            path = [(x, lattice_y - 0.005 + 0.012 * (abs(x) / 0.49) ** 2, z_lo),
                    (x, lattice_y - 0.005 + 0.012 * (abs(x) / 0.49) ** 2, z_hi)]
            parts.append(tube_along_path(path, 0.0018, 0.0018))
        x += 0.024
    # horizontal bars
    z = cz - 0.120
    while z <= cz + 0.121:
        half = grille_half_width_at(z) - 0.012
        path = [(-half, lattice_y + 0.012, z), (0.0, lattice_y, z),
                (half, lattice_y + 0.012, z)]
        parts.append(tube_along_path(path, 0.0018, 0.0018))
        z += 0.024
    return _merge(parts)


def build_bumper(collection, parent, mats):
    verts, faces = _bumper_shell()
    # no subdivision: Catmull-Clark tangential shrink collapses the
    # grille opening into a heart shape; the control mesh is already
    # dense (56-pt rings) and smooth-shaded
    bumper = create_mesh_object(
        "Bumper_Front", verts, faces, collection, parent,
        material=mats["paint"], subdiv=False, solidify=0.016, bevel=0.003)
    verts, faces = _grille_back_and_fins()
    grille = create_mesh_object(
        "Grille_Lower", verts, faces, collection, parent,
        material=mats["grille_mesh"], subdiv=False, solidify=0.004, bevel=None)
    return [bumper, grille]


def build_mounts(collection, parent, mats):
    objs = []
    # upper grille + chrome bar (Palette SW signature horizontal bar)
    outline = grille_upper_outline()
    centre = (0.0, -1.680, dim.Z["grille_upper_centre"] - 0.015)
    verts, faces = convex_lens(outline, centre, bulge_y=-0.006)
    objs.append(create_mesh_object(
        "Grille_Upper", verts, faces, collection, parent,
        material=mats["chrome_satin"], subdiv=False, solidify=0.010, bevel=0.002))
    # dark slat lines across the chrome upper grille (real car: chrome
    # horizontal slats, not a black slot under the bonnet)
    for i, dz in enumerate((-0.022, 0.022)):
        slat_z = dim.Z["grille_upper_centre"] - 0.015 + dz
        path = [(-0.40, -1.668, slat_z), (0.0, -1.690, slat_z),
                (0.40, -1.668, slat_z)]
        verts, faces = tube_along_path(path, 0.002, 0.003)
        objs.append(create_mesh_object(
            f"Grille_UpperSlat{i + 1}", verts, faces, collection, parent,
            material=mats["trim_black"], subdiv=False, bevel=None))
    # chrome bar spans only the upper grille between the lamps
    cz = dim.Z["grille_upper_centre"] - 0.015
    # bar ends meet the headlamp inner ends so grille+bar+lamps read as
    # one continuous horizontal band (iter7)
    bar_path = [(-0.425, -1.660, cz - 0.004), (-0.240, -1.682, cz),
                (0.0, -1.688, cz), (0.240, -1.682, cz),
                (0.425, -1.660, cz - 0.004)]
    verts, faces = tube_along_path(bar_path, 0.007, 0.027)
    objs.append(create_mesh_object(
        "Grille_ChromeBar", verts, faces, collection, parent,
        material=mats["chrome"], subdiv=True, bevel=0.002))
    # headlamps: housing recess + placeholder lens
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        outline = headlight_outline(side)
        centre = (side * 0.565, -1.674, dim.Z["headlight_centre"] - 0.018)
        verts, faces, _back = recess_bowl(outline, centre, depth=0.060)
        objs.append(create_mesh_object(
            f"Headlight_Housing_{suffix}", verts, faces, collection, parent,
            material=mats["trim_black"], subdiv=False, solidify=0.006, bevel=0.002))
        lens_outline = [(x, y - 0.004, z) for (x, y, z) in outline]
        verts, faces = convex_lens(lens_outline, centre, bulge_y=-0.009)
        objs.append(create_mesh_object(
            f"Headlight_{suffix}", verts, faces, collection, parent,
            material=mats["headlamp_lens"], subdiv=False, solidify=0.006,
            bevel=0.002))
    # fog lamps: recessed bowl + lens at the bottom of the bowl
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        outline = fog_outline(side)
        centre = (side * 0.575, _plan_y(0.575), dim.Z["fog_centre"])
        verts, faces, back = recess_bowl(outline, centre, depth=0.065)
        objs.append(create_mesh_object(
            f"Fog_Housing_{suffix}", verts, faces, collection, parent,
            material=mats["trim_black"], subdiv=True, solidify=0.005, bevel=0.002))
        # lens sits just proud of the corner-wrap surface inside the
        # rim (the wrap grid has no fog hole to sink a bowl through)
        lens_outline = [(centre[0] + (x - centre[0]) * 0.74,
                         _plan_y(abs(centre[0] + (x - centre[0]) * 0.74)) - 0.004,
                         centre[2] + (z - centre[2]) * 0.74)
                        for (x, y, z) in outline]
        lens_centre = (centre[0], _plan_y(abs(centre[0])) - 0.004, centre[2])
        verts, faces = convex_lens(lens_outline, lens_centre, bulge_y=-0.007)
        objs.append(create_mesh_object(
            f"Fog_{suffix}", verts, faces, collection, parent,
            material=mats["fog_lens"], subdiv=True, solidify=0.005, bevel=0.002))
    # front plate
    outline = plate_front_outline()
    centre = (0.0, -1.662, 0.405)
    verts, faces = convex_lens(outline, centre, bulge_y=-0.002)
    objs.append(create_mesh_object(
        "Plate_Front", verts, faces, collection, parent,
        material=mats["plate"], subdiv=1, solidify=0.004, bevel=0.002))
    return objs
