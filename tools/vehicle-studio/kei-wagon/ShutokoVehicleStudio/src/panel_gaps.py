"""Panel gaps: 3-5 mm recessed shadow strips following shut lines.

Each gap is a narrow ribbon sunk 3 mm below the skin with a dark matte
material — at render distance it reads as a shut line, never as a thick
black painted stripe (太黒線禁止). Width comes from config.panel_gap.
"""
from __future__ import annotations

import dimensions as dim
from config import CFG
from mesh_utils import create_mesh_object, grid_panel
from surface_utils import lerp

GAP_DEPTH = 0.003


def _vertical_gap(side: float, y: float, z_low: float, z_high: float):
    """Ribbon of width panel_gap running vertically at station Y."""
    half = CFG.panel_gap / 2.0
    rows = []
    for z in (z_low, lerp(z_low, z_high, 0.5), z_high):
        row = []
        for dy in (-half, half):
            x = side * (dim.side_half_width(y + dy, z) + 0.0025 - GAP_DEPTH)
            row.append((x, y + dy, z))
        rows.append(row)
    return rows


def _horizontal_gap(side: float, y_front: float, y_rear: float, z_of_y):
    half = CFG.panel_gap / 2.0
    rows = []
    for dz in (-half, half):
        row = []
        for i in range(9):
            y = lerp(y_front, y_rear, i / 8.0)
            z = z_of_y(y) + dz
            x = side * (dim.side_half_width(y, z) + 0.0025 - GAP_DEPTH)
            row.append((x, y, z))
        rows.append(row)
    return rows


def gap_definitions():
    """(name, kind, args) — pure data, also used by validation/report."""
    belt = lambda y: dim.belt_z(y) - 0.004  # noqa: E731
    return [
        ("Gap_FrontDoorFront", "v", (dim.Y["front_door_front"], 0.30, 1.00)),
        ("Gap_FrontDoorRear", "v", (dim.Y["front_door_rear"], 0.27, 1.015)),
        ("Gap_SlidingDoorFront", "v", (dim.Y["sliding_door_front"], 0.27, 1.02)),
        ("Gap_SlidingDoorRear", "v", (dim.Y["sliding_door_rear"], 0.30, 1.03)),
        ("Gap_DoorBeltline", "h",
         (dim.Y["front_door_front"], dim.Y["sliding_door_rear"], belt)),
        ("Gap_DoorSill", "h",
         (dim.Y["front_door_front"] + 0.05, dim.Y["sliding_door_rear"] - 0.05,
          lambda y: 0.242)),
    ]


def build(collection, parent, mats):
    objs = []
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        for name, kind, args in gap_definitions():
            rows = (_vertical_gap(side, *args) if kind == "v"
                    else _horizontal_gap(side, *args))
            verts, faces = grid_panel(rows, flip=(side < 0))
            objs.append(create_mesh_object(
                f"{name}_{suffix}", verts, faces, collection, parent,
                material=mats["gap"], subdiv=1, solidify=0.002, bevel=None,
                weighted_normal=False))
    return objs
