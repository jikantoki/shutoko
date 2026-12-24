"""工程H: curved glasshouse. Windscreen (upright, crowned), front door glass,
sliding-door glass, rear quarter glass, rear glass. Each pane is a curved
grid with solidify thickness, inset from the door frames / pillars.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, grid_panel
from surface_utils import lerp, smoothstep

GLASS_OFFSET = 0.0015


def windshield_grid():
    """Rows cowl -> header. Centre bulges forward, corners wrap back."""
    rows = []
    for t in (0.0, 0.30, 0.58, 0.82, 1.0):
        y_c = lerp(dim.Y["cowl"] + 0.008, dim.Y["roof_front"] + 0.010, t)
        z_c = lerp(dim.Z["cowl"] + 0.010, dim.Z["windscreen_top"] + 0.012, t)
        # iter7: wider glass so its edge sits under the A-pillar (the old
        # 0.640/0.560 left a triangular void beside each pillar)
        half = lerp(0.655, 0.575, t)
        row = []
        for i in range(9):
            u = i / 8.0 * 2.0 - 1.0
            x = u * half
            wrap = 0.055 * smoothstep((abs(u) - 0.62) / 0.38) ** 2
            bulge = -0.018 * (1.0 - u * u) * (1.0 - t * 0.4)
            row.append((x, y_c + wrap + bulge, z_c - 0.020 * abs(u) ** 3))
        rows.append(row)
    return rows


def side_glass_grid(side: float, y_front: float, y_rear: float,
                    front_rake: float, rear_rake: float = 0.0,
                    top_z: float = 1.598):
    """Side pane following tumblehome: X from side_half_width at each Z."""
    rows = []
    for t in (0.0, 0.45, 0.78, 1.0):
        row = []
        for i in range(7):
            u = i / 6.0
            y_low = lerp(y_front, y_rear, u)
            y_top = lerp(y_front + front_rake, y_rear - rear_rake, u)
            y = lerp(y_low, y_top, t)
            z = lerp(dim.belt_z(y_low) + 0.012, top_z, t)
            x = side * (dim.side_half_width(y, z) + GLASS_OFFSET)
            row.append((x, y, z))
        rows.append(row)
    return rows


def rear_glass_grid():
    rows = []
    for t in (0.0, 0.45, 0.80, 1.0):
        z = lerp(1.150, 1.600, t)
        half = lerp(0.592, 0.538, t)
        y_c = lerp(1.640, 1.575, t)
        row = []
        for i in range(9):
            u = i / 8.0 * 2.0 - 1.0
            wrap = -0.070 * smoothstep((abs(u) - 0.60) / 0.40) ** 2
            bulge = 0.014 * (1.0 - u * u)
            row.append((u * half, y_c + wrap + bulge, z - 0.015 * abs(u) ** 3))
        rows.append(row)
    return rows


def build(collection, parent, mats):
    objs = []
    verts, faces = grid_panel(windshield_grid())
    objs.append(create_mesh_object(
        "Windshield", verts, faces, collection, parent,
        material=mats["glass"], subdiv=True, solidify=0.005, bevel=0.002))
    verts, faces = grid_panel(rear_glass_grid(), flip=True)
    objs.append(create_mesh_object(
        "RearGlass", verts, faces, collection, parent,
        material=mats["glass_dark"], subdiv=True, solidify=0.005, bevel=0.002))
    for side, s in ((-1.0, "L"), (1.0, "R")):
        panes = [
            # iter7: panes extended toward B/C/D pillars so the black
            # slots between panes shrink to pillar width (no void gaps);
            # quarter glass now reaches the D panel instead of stopping
            # 200+ mm short of it at the top (the big black triangle).
            (f"Glass_F{s}", dim.Y["front_door_front"] + 0.022,
             dim.Y["front_door_rear"] + 0.008, 0.315, 0.006, mats["glass"]),
            (f"Glass_R{s}", dim.Y["sliding_door_front"] - 0.008,
             dim.Y["sliding_door_rear"] + 0.006, 0.045, 0.008, mats["glass_dark"]),
            (f"QuarterGlass_{s}", 0.868, 1.425,
             0.008, 0.105, mats["glass_dark"]),
        ]
        for name, yf, yr, rake_f, rake_r, mat in panes:
            verts, faces = grid_panel(
                side_glass_grid(side, yf, yr, rake_f, rake_r),
                flip=(side < 0))
            objs.append(create_mesh_object(
                name, verts, faces, collection, parent, material=mat,
                subdiv=True, solidify=0.005, bevel=0.002))
    return objs
