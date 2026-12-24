"""Tailgate: near-vertical rear door, slight forward rake at the top
(リアゲートわずか傾斜), crowned across its width, handle recess strip."""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, grid_panel, tube_along_path
from surface_utils import smoothstep


def tailgate_y(x: float, z: float) -> float:
    """Rear face depth: corners wrap forward, top rakes forward ~4 degrees,
    lower edge tucks toward the bumper."""
    wrap = -0.105 * smoothstep((abs(x) - 0.46) / 0.17) ** 2
    rake = -0.055 * smoothstep((z - 1.05) / 0.55)
    tuck = -0.030 * smoothstep((0.78 - z) / 0.18)
    crown = 0.012 * (1.0 - (x / 0.63) ** 2)
    return 1.668 + wrap + rake + tuck + crown


def tailgate_grid():
    xs = [-0.630, -0.500, -0.320, -0.140, 0.0, 0.140, 0.320, 0.500, 0.630]
    rows = []
    for z in (0.655, 0.790, 0.940, 1.060, 1.140):
        # above z=1.14 the rear glass takes over (windows.py)
        rows.append([(x, tailgate_y(x, z), z) for x in xs])
    return rows


def build(collection, parent, mats):
    verts, faces = grid_panel(tailgate_grid(), flip=True)
    gate = create_mesh_object(
        "Tailgate", verts, faces, collection, parent, material=mats["paint"],
        subdiv=True, solidify=0.014, bevel=0.003)
    # handle / garnish strip under the rear glass
    path = [(-0.300, tailgate_y(-0.300, 1.105) + 0.006, 1.105),
            (0.0, tailgate_y(0.0, 1.105) + 0.010, 1.105),
            (0.300, tailgate_y(0.300, 1.105) + 0.006, 1.105)]
    verts, faces = tube_along_path(path, 0.008, 0.020)
    garnish = create_mesh_object(
        "Tailgate_Garnish", verts, faces, collection, parent,
        material=mats["chrome"], subdiv=True, bevel=0.002)
    return [gate, garnish]
