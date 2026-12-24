"""A/B/C/D pillars: slim flush strips following the glasshouse edges.

Iter1 lesson: tubes placed at side_half_width stood OUTSIDE the glass
(windscreen edge is ~70 mm inboard of the door skin) and read as an
external roll cage. A/D pillar X therefore follows the windscreen /
rear-glass edge width, B/C sit just inboard of the side glass, and all
sections are thin (24-40 mm) so they read as pillar trim, not pipes.
A/D are painted, B/C blacked out (floating-roof read) as on the SW.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, tube_along_path
from surface_utils import lerp


def _path(side: float, points):
    """points: (y, z, |x|) triples, beltline -> roof."""
    return [(side * x, y, z) for (y, z, x) in points]


# (points (y,z,|x|), half_w, half_h, material key)
PILLARS = {
    # A: along windscreen edge (half width 0.64 at cowl -> 0.56 at header)
    # iter7: A path ON the windscreen edge (was 55-140 mm ahead of it,
    # leaving a triangular gap); x = glass edge + ~12 mm
    "A": ([(-0.878, 0.972, 0.664), (-0.728, 1.162, 0.640),
           (-0.578, 1.342, 0.614), (-0.448, 1.508, 0.592),
           (-0.352, 1.622, 0.580)],
          0.015, 0.026, "paint"),
    "B": ([(-0.012, 1.020, 0.694), (-0.008, 1.320, 0.656),
           (-0.004, 1.600, 0.622)],
          0.012, 0.038, "trim_black"),
    "C": ([(0.872, 1.035, 0.692), (0.878, 1.330, 0.654),
           (0.886, 1.600, 0.620)],
          0.013, 0.042, "trim_black"),
    # D: quarter glass rear edge sweeping to the tailgate top corner;
    # the painted D panel of the SW is broad but flush with the glass.
    # iter7: D path along the quarter-glass rear edge / D-panel front
    # edge (was a thin diagonal tube across a black triangular void)
    "D": ([(1.405, 1.050, 0.700), (1.385, 1.320, 0.660),
           (1.425, 1.540, 0.608), (1.510, 1.625, 0.568)],
          0.016, 0.030, "paint"),
}


def _d_panel(side: float):
    """Painted D-pillar panel: quarter glass -> tailgate corner, backing
    the taillamp so it does not stand as a fin (iter2)."""
    from mesh_utils import grid_panel
    rows = []
    # iter7: front edge moved forward to overlap the quarter glass rear
    # edge at every height; rear edge wraps further around the corner
    for z, y_front, y_rear in ((1.045, 1.365, 1.675), (1.300, 1.355, 1.660),
                               (1.500, 1.395, 1.620), (1.620, 1.475, 1.595)):
        row = []
        for i in range(5):
            y = lerp(y_front, y_rear, i / 4.0)
            x = side * (dim.side_half_width(y, z) - 0.002
                        - 0.058 * (i / 4.0) ** 2)
            row.append((x, y, z))
        rows.append(row)
    return grid_panel(rows, flip=(side < 0))


def _cowl_filler(side: float):
    """Painted filler closing the triangle between windscreen edge,
    A-pillar and front side-glass front edge (iter7). Columns run
    glass edge -> mid -> side skin; rows climb the pillar."""
    from mesh_utils import grid_panel
    rows_spec = [
        [(0.648, -0.862, 0.952), (0.688, -0.888, 0.972),
         (0.716, -0.898, 0.998)],
        [(0.632, -0.722, 1.148), (0.668, -0.758, 1.158),
         (0.694, -0.792, 1.168)],
        [(0.606, -0.580, 1.332), (0.640, -0.622, 1.340),
         (0.666, -0.672, 1.346)],
        [(0.584, -0.452, 1.500), (0.612, -0.492, 1.506),
         (0.636, -0.532, 1.512)],
    ]
    rows = [[(side * x, y, z) for (x, y, z) in row] for row in rows_spec]
    return grid_panel(rows, flip=(side < 0))


def _d_upper_filler(side: float):
    """Painted filler between quarter-glass rear edge (top) and the
    D-panel front edge: closes the last black triangle (iter7b)."""
    from mesh_utils import grid_panel
    rows = []
    for z, y_glass, y_d in ((1.340, 1.372, 1.362), (1.480, 1.344, 1.392),
                            (1.598, 1.322, 1.458)):
        row = []
        for y in (y_glass, (y_glass + y_d) / 2.0, y_d):
            x = dim.side_half_width(y, z) - 0.004
            row.append((side * x, y, z))
        rows.append(row)
    return grid_panel(rows, flip=(side < 0))


def build(collection, parent, mats):
    objs = []
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        verts, faces = _d_upper_filler(side)
        objs.append(create_mesh_object(
            f"DUpperFiller_{suffix}", verts, faces, collection, parent,
            material=mats["paint"], subdiv=True, solidify=0.008,
            bevel=0.002))
        verts, faces = _cowl_filler(side)
        objs.append(create_mesh_object(
            f"CowlFiller_{suffix}", verts, faces, collection, parent,
            material=mats["paint"], subdiv=True, solidify=0.008,
            bevel=0.002))
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        verts, faces = _d_panel(side)
        objs.append(create_mesh_object(
            f"DPanel_{suffix}", verts, faces, collection, parent,
            material=mats["paint"], subdiv=True, solidify=0.010,
            bevel=0.002))
    for name, (points, hw, hh, mat_key) in PILLARS.items():
        for side, suffix in ((-1.0, "L"), (1.0, "R")):
            verts, faces = tube_along_path(
                _path(side, points), hw, hh, up_hint=(side, 0.0, 0.0))
            objs.append(create_mesh_object(
                f"Pillar_{name}_{suffix}", verts, faces, collection, parent,
                material=mats[mat_key], subdiv=True, bevel=0.002))
    return objs
