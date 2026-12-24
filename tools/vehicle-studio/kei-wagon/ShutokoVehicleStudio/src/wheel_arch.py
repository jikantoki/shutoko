"""工程E: wheel houses. Arch lip with fold-back (折り返し), inner tub and a
dark closing panel. Front/rear arches differ; neither is a semicircle
(elliptical, flattened crown, ends swept past horizontal into sill/bumper).
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, loft
from surface_utils import arch_curve, lerp


def arch_lip_sections(which: str, side: float):
    """Profile across the lip at each point of the arch curve:
    outer skin -> fold-back edge -> inner reveal -> tub wall."""
    a = dim.ARCH[which]
    curve = arch_curve(a["centre_y"], a["centre_z"], a["radius_y"],
                       a["radius_z"], a["top_flat"], segments=19)
    sections = []
    for y, z in curve:
        outer_x = min(dim.side_half_width(y, max(z, 0.32)) + 0.003,
                      dim.HALF_WIDTH)
        # tub points pull toward the wheel centre so the house closes inward
        y_in = lerp(y, a["centre_y"], 0.16)
        sections.append([
            (side * outer_x, y, z + 0.010),
            (side * (outer_x - 0.016), y, z - 0.006),   # fold-back crest
            (side * (outer_x - 0.042), y_in, z - 0.004),  # inner reveal
            (side * 0.585, y_in, z + 0.030),            # tub wall
            (side * 0.500, lerp(y, a["centre_y"], 0.30), z + 0.055),
        ])
    return sections


def wheelhouse_back(which: str, side: float):
    """Dark elliptical closing panel inboard of the tyre (x=+-0.47), so the
    arch never shows hollow body / backfaces. Fan of quads via two rings."""
    a = dim.ARCH[which]
    curve = arch_curve(a["centre_y"], a["centre_z"], a["radius_y"] + 0.02,
                       a["radius_z"] + 0.02, a["top_flat"], segments=19,
                       sweep_deg=210.0)
    x = side * 0.470
    outer = [(x, y, max(z, 0.10)) for (y, z) in curve]
    inner = [(x, lerp(y, a["centre_y"], 0.55), lerp(max(z, 0.10), a["centre_z"], 0.55))
             for (y, z) in curve]
    verts = outer + inner + [(x, a["centre_y"], a["centre_z"])]
    faces = []
    n = len(curve)
    for i in range(n - 1):
        faces.append((i, i + 1, n + i + 1, n + i))
        faces.append((n + i, n + i + 1, 2 * n))
    if side > 0:
        faces = [tuple(reversed(f)) for f in faces]
    return verts, faces


def build(collection, parent, mats):
    objs = []
    for which, axle in (("front", "F"), ("rear", "R")):
        for side, suffix in ((-1.0, "L"), (1.0, "R")):
            verts, faces = loft(arch_lip_sections(which, side))
            if side < 0:
                faces = [tuple(reversed(f)) for f in faces]
            objs.append(create_mesh_object(
                f"WheelArch_{axle}{suffix}", verts, faces, collection, parent,
                material=mats["paint"], subdiv=True, solidify=0.006,
                bevel=0.002))
            verts, faces = wheelhouse_back(which, side)
            objs.append(create_mesh_object(
                f"Wheelhouse_{axle}{suffix}", verts, faces, collection, parent,
                material=mats["interior"], subdiv=1, solidify=0.006,
                bevel=None, weighted_normal=False))
    return objs
