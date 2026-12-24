"""工程G: rear bumper + reflector recesses + vertical taillamp mounts.

Taillamps are the Palette SW's tall vertical units at the rear corners;
reflectors sit in real recessed bowls low in the bumper, exhaust gets a
shallow cutout pod on the right. Outlines are pure for the mount JSON.
"""
from __future__ import annotations

import dimensions as dim
from front_bumper import _merge, convex_lens, recess_bowl
from mesh_utils import create_mesh_object, grid_panel
from surface_utils import rounded_rect_2d, smoothstep, superellipse_2d


def rear_face_y(x: float, z: float) -> float:
    """Rear bumper surface: flat centre, corners wrap forward, lower tuck."""
    wrap = -0.145 * smoothstep((abs(x) - 0.50) / 0.21) ** 2
    bottom_tuck = -0.34 * max(0.0, 0.26 - z)
    top_tuck = -0.10 * max(0.0, z - 0.68)
    return dim.REAR_Y - 0.001 + wrap + bottom_tuck + top_tuck


def taillight_outline(side: float):
    """Tall vertical lamp at the rear corner, wrapping slightly forward."""
    # iter7: narrower and tucked inboard so the lens lies along the
    # D-panel/rear corner surface instead of standing as a fin
    cx, cz = side * 0.598, dim.Z["taillight_centre"]
    pts = []
    for (u, v) in superellipse_2d(0.043, 0.320, 3.4, segments=40):
        x = cx + side * u
        y = 1.664 - 0.095 * smoothstep((abs(x) - 0.598) / 0.045) ** 2 \
            - 0.038 * max(0.0, v) / 0.320
        pts.append((x, y, cz + v))
    return pts


def _plan_y(x_abs: float) -> float:
    pts = _REAR_PLAN
    if x_abs <= pts[0][0]:
        return pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x_abs <= x1:
            t = (x_abs - x0) / (x1 - x0)
            return y0 + (y1 - y0) * (t * t * (3.0 - 2.0 * t))
    return pts[-1][1]


def reflector_outline(side: float):
    # iter7: rim follows the rear corner-wrap surface
    cx, cz = side * 0.560, 0.335
    return [(cx + u, _plan_y(abs(cx + u)) + 0.002, cz + v)
            for (u, v) in rounded_rect_2d(0.185, 0.055, 0.024, corner_segments=3)]


def plate_rear_outline():
    cz = dim.Z["plate_rear_centre"]
    return [(x, 1.672 - 0.010 * smoothstep((abs(x) - 0.10) / 0.08), cz + v)
            for (x, v) in rounded_rect_2d(0.330, 0.165, 0.012, corner_segments=2)]


# Plan-view stations around the rear corner (x, y), centre -> side front.
# Iter7: one continuous grid (like the front) so the corner has compound
# curvature and wraps into the rear quarter; the old flat rear grid plus
# flat side wraps met at a vertical slab seam.
_REAR_PLAN = [(0.0, 1.699), (0.20, 1.699), (0.40, 1.698),
              (0.54, 1.692), (0.63, 1.675), (0.695, 1.635),
              (0.728, 1.565), (0.736, 1.475), (0.734, 1.395)]


def _bumper_shell():
    cols = [(-x, y) for (x, y) in reversed(_REAR_PLAN[1:])] + _REAR_PLAN
    rows = []
    for z in (0.150, 0.240, 0.360, 0.470, 0.570, 0.660, 0.730, 0.772):
        top_tuck = 0.035 * smoothstep((z - 0.66) / 0.11)
        bottom = 0.30 * max(0.0, 0.24 - z)
        row = []
        for (x, y) in cols:
            inset = 0.0
            if abs(x) > 0.68:
                inset = max(0.0, 0.736 - dim.side_half_width(1.42, z) - 0.002)
            row.append((x - (inset if x > 0 else -inset),
                        y - top_tuck - bottom, z))
        rows.append(row)
    parts = [grid_panel(rows, flip=True)]
    rows = [[(x, rear_face_y(x, z) - back, z)
             for x in (-0.620, -0.400, 0.0, 0.400, 0.620)]
            for z, back in ((0.172, 0.0), (0.132, 0.075))]
    parts.append(grid_panel(rows, flip=True))
    return _merge(parts)


def build_bumper(collection, parent, mats):
    verts, faces = _bumper_shell()
    return [create_mesh_object(
        "Bumper_Rear", verts, faces, collection, parent,
        material=mats["paint"], subdiv=False, solidify=0.016, bevel=0.003)]


def build_mounts(collection, parent, mats):
    objs = []
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        outline = taillight_outline(side)
        centre = (side * 0.598, 1.656, dim.Z["taillight_centre"])
        # recess_bowl sinks toward +Y; at the rear that is outward, so feed
        # it a negative depth to sink into the body (-Y).
        verts, faces, _ = recess_bowl(outline, centre, depth=-0.045)
        objs.append(create_mesh_object(
            f"Taillight_Housing_{suffix}", verts, faces, collection, parent,
            material=mats["trim_black"], subdiv=False, solidify=0.006, bevel=0.002))
        lens_outline = [(x, y + 0.004, z) for (x, y, z) in outline]
        verts, faces = convex_lens(lens_outline, centre, bulge_y=0.008)
        objs.append(create_mesh_object(
            f"Taillight_{suffix}", verts, faces, collection, parent,
            material=mats["taillamp_lens"], subdiv=False, solidify=0.006,
            bevel=0.002))
        # reflector: recessed bowl + red lens at its floor
        outline = reflector_outline(side)
        centre = (side * 0.560, _plan_y(0.560), 0.335)
        verts, faces, back = recess_bowl(outline, centre, depth=-0.045)
        objs.append(create_mesh_object(
            f"Reflector_Housing_{suffix}", verts, faces, collection, parent,
            material=mats["trim_black"], subdiv=True, solidify=0.004, bevel=0.002))
        lens_outline = [(centre[0] + (x - centre[0]) * 0.82,
                         _plan_y(abs(centre[0] + (x - centre[0]) * 0.82)) + 0.001,
                         centre[2] + (z - centre[2]) * 0.82)
                        for (x, y, z) in outline]
        lens_centre = (centre[0], _plan_y(abs(centre[0])) + 0.001, centre[2])
        verts, faces = convex_lens(lens_outline, lens_centre, bulge_y=0.003)
        objs.append(create_mesh_object(
            f"Reflector_{suffix}", verts, faces, collection, parent,
            material=mats["reflector"], subdiv=True, solidify=0.004, bevel=0.002))
    outline = plate_rear_outline()
    centre = (0.0, 1.676, dim.Z["plate_rear_centre"])
    verts, faces = convex_lens(outline, centre, bulge_y=0.002)
    objs.append(create_mesh_object(
        "Plate_Rear", verts, faces, collection, parent,
        material=mats["plate"], subdiv=1, solidify=0.004, bevel=0.002))
    return objs
