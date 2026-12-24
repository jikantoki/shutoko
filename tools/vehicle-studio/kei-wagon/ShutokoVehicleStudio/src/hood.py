"""Bonnet (hood): short, gently crowned panel between the front wings.

Half-model + Mirror. The rear edge meets the cowl at the windscreen base;
side edges drop toward the wing tops so the panel gap reads as a shut line,
not a step. Centre has the Palette SW's soft power bulge.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, loft, longitudinal_creases
from surface_utils import smooth_profile_value


def hood_half_width(y: float) -> float:
    return smooth_profile_value([
        (-1.685, 0.520),
        (-1.640, 0.540),
        (-1.40, 0.565),
        (-1.15, 0.600),
        (dim.Y["cowl"], 0.625),
    ], y)


def hood_sections() -> list[list[tuple[float, float, float]]]:
    ys = [-1.685, -1.600, -1.500, -1.400, -1.250, -1.120, -1.020,
          dim.Y["cowl"] + 0.012]
    sections = []
    for y in ys:
        zc = dim.hood_z(y) + 0.012          # sit proud of the shell hand-over
        hw = hood_half_width(y)
        sections.append([
            (0.0, y, zc + 0.010),            # centre bulge
            (0.30, y, zc + 0.006),
            (0.52, y, zc - 0.006),
            (hw, y, zc - 0.030),             # edge roll toward wing
            (hw + 0.016, y, zc - 0.058),     # shut-line drop
        ])
    return sections


def build(collection, parent, mats):
    sections = hood_sections()
    verts, faces = loft(sections)
    creases = longitudinal_creases(len(sections), 5, {3: 0.40, 4: 0.50})
    return create_mesh_object(
        "Hood", verts, faces, collection, parent, material=mats["paint"],
        mirror=True, subdiv=True, solidify=0.012, bevel=0.003, creases=creases)
