"""Sliding-door rail: a REAL groove in the rear quarter, not a dark line.

Construction per side: an upper lip and lower lip (painted) with a recessed
channel floor 22 mm inboard between them and a metal rail bar inside the
channel. The groove runs from behind the sliding door, curving slightly
down/forward at its front end where the door roller enters.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, grid_panel, tube_along_path
from surface_utils import lerp, smoothstep

RAIL_Z = 0.905            # rail height on the rear quarter (below beltline)
RAIL_Y_FRONT = 0.845      # just behind the sliding door shut line
RAIL_Y_REAR = 1.470       # ends ahead of the tailgate corner
# iter7: one thin shallow groove (was two thick black lines:
# the whole strip incl. lips was trim_black and 50 mm tall)
GROOVE_DEPTH = 0.0045
GROOVE_HALF_HEIGHT = 0.006


def rail_centre_z(y: float) -> float:
    """Slight dip at the front entry, level run, tiny rise at the rear stop."""
    dip = -0.030 * (1.0 - smoothstep((y - RAIL_Y_FRONT) / 0.16))
    rise = 0.008 * smoothstep((y - 1.34) / 0.13)
    return RAIL_Z + dip + rise


def _rail_ys():
    return [lerp(RAIL_Y_FRONT, RAIL_Y_REAR, i / 9.0) for i in range(10)]


def groove_grid(side: float):
    """Channel cross-section rows: upper lip -> upper wall -> floor ->
    lower wall -> lower lip. X is inboard at the floor: a true recess."""
    rows = []
    # shell behind is uncut, so the channel floor must stay at/above the
    # shell surface or it is swallowed and only the lips show as lines
    profile = [  # (z offset from centre, depth inboard from skin)
        (GROOVE_HALF_HEIGHT + 0.008, -0.0012),
        (GROOVE_HALF_HEIGHT, -0.0008),
        (GROOVE_HALF_HEIGHT - 0.003, GROOVE_DEPTH - 0.0025),
        (-GROOVE_HALF_HEIGHT + 0.003, GROOVE_DEPTH - 0.0025),
        (-GROOVE_HALF_HEIGHT, -0.0008),
        (-GROOVE_HALF_HEIGHT - 0.008, -0.0012),
    ]
    for dz, depth in profile:
        row = []
        for y in _rail_ys():
            z = rail_centre_z(y) + dz
            x = side * (dim.side_half_width(y, z) + 0.0025 - depth)
            row.append((x, y, z))
        rows.append(row)
    return rows


def build(collection, parent, mats):
    objs = []
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        grid = groove_grid(side)
        # iter7: body-colour lips above/below, only the narrow channel
        # floor+walls dark -> reads as one thin groove, not two bars
        for name, rows, mat_key in (
                (f"SlidingRailLipUpper_{suffix}", grid[0:3], "paint"),
                (f"SlidingRailGroove_{suffix}", grid[2:5], "trim_black"),
                (f"SlidingRailLipLower_{suffix}", grid[3:6], "paint")):
            verts, faces = grid_panel(rows, flip=(side < 0))
            objs.append(create_mesh_object(
                name, verts, faces, collection, parent,
                material=mats[mat_key], subdiv=True, solidify=0.003,
                bevel=0.001))
        # metal rail bar sitting recessed on the channel floor
        path = []
        for y in _rail_ys():
            z = rail_centre_z(y)
            x = side * (dim.side_half_width(y, z) + 0.0025
                        - GROOVE_DEPTH + 0.0022)
            path.append((x, y, z))
        verts, faces = tube_along_path(path, 0.0028, 0.0032,
                                       up_hint=(side, 0.0, 0.0))
        objs.append(create_mesh_object(
            f"SlidingRail_{suffix}", verts, faces, collection, parent,
            material=mats["rail_metal"], subdiv=True, bevel=0.001))
    return objs
