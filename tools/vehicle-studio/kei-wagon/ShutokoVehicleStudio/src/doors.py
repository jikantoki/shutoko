"""工程F: independent door meshes (front hinged + rear sliding) and mirrors.

Each door skin is a curved grid laid on dimensions.side_half_width + 2.5 mm,
with its own solidify thickness and shut-line edges, so doors can be opened /
animated / replaced without touching Body_Main. Upper window frames are part
of the door; glass itself lives in windows.py.
"""
from __future__ import annotations

import dimensions as dim
from config import CFG
from mesh_utils import create_mesh_object, grid_panel, tube_along_path
from surface_utils import lerp, smoothstep

DOOR_OFFSET = 0.0012


def door_skin_grid(side: float, y_front: float, y_rear: float,
                   z_bottom: float = 0.235):
    """Lower door skin rows (bottom -> beltline). Front lower corner of the
    front door and rear lower corner of the sliding door clear the arches."""
    rows = []
    # support rows/cols near the boundary: coarse grids shrink badly
    # under Catmull-Clark and the door read as a stuck-on rounded panel
    for z_frac in (0.0, 0.045, 0.30, 0.55, 0.80, 0.955, 1.0):
        row = []
        for u in (0.0, 0.035, 0.25, 0.50, 0.75, 0.965, 1.0):
            y = lerp(y_front, y_rear, u)
            z = lerp(z_bottom, dim.belt_z(y) - 0.006, z_frac)
            # arch clearance: lift the lower edge where it meets an arch
            if z_frac == 0.0:
                z = max(z, dim.arch_z_at(y) + 0.012)
            x = side * (dim.side_half_width(y, z) + DOOR_OFFSET)
            row.append((x, y, z))
        rows.append(row)
    return rows


def _door_frame_path(side: float, y_front: float, y_rear: float,
                     front_rake: float):
    """Window frame loop above the beltline (tube section, painted)."""
    belt_f, belt_r = dim.belt_z(y_front), dim.belt_z(y_rear)
    top_z = 1.602
    pts = [
        (y_front + 0.010, belt_f),
        (y_front + front_rake, top_z - 0.045),
        (y_front + front_rake + 0.085, top_z),
        (y_rear - 0.075, top_z),
        (y_rear - 0.012, top_z - 0.055),
        (y_rear - 0.006, belt_r),
    ]
    return [(side * (dim.side_half_width(y, z) - 0.004), y, z)
            for (y, z) in pts]


def build_door(collection, parent, mats, side: float, suffix: str,
               y_front: float, y_rear: float, front_rake: float):
    gap = CFG.panel_gap
    verts, faces = grid_panel(
        door_skin_grid(side, y_front + gap, y_rear - gap), flip=(side < 0))
    skin = create_mesh_object(
        f"Door_{suffix}", verts, faces, collection, parent,
        material=mats["paint"], subdiv=True, solidify=0.012, bevel=0.003)
    path = _door_frame_path(side, y_front + gap, y_rear - gap, front_rake)
    verts, faces = tube_along_path(path, 0.009, 0.014,
                                   up_hint=(side, 0.0, 0.0))
    frame = create_mesh_object(
        f"DoorFrame_{suffix}", verts, faces, collection, parent,
        material=mats["trim_black"], subdiv=True, bevel=0.002)
    # pull handle near the rear upper corner of the skin
    hy = y_rear - 0.115
    hz = dim.belt_z(hy) - 0.085
    hx = side * (dim.side_half_width(hy, hz) + DOOR_OFFSET - 0.002)
    verts, faces = tube_along_path(
        [(hx, hy - 0.055, hz), (hx + side * 0.005, hy, hz + 0.004),
         (hx, hy + 0.055, hz)], 0.009, 0.011, up_hint=(side, 0.0, 0.0))
    handle = create_mesh_object(
        f"DoorHandle_{suffix}", verts, faces, collection, parent,
        material=mats["paint"], subdiv=True, bevel=0.002)
    return [skin, frame, handle]


def mirror_outline(side: float):
    """Mirror head centre/extents for the mount JSON."""
    return {"centre": (side * 0.828, -0.845, 1.120),
            "size": (0.100, 0.175, 0.135)}


def build_mirrors(collection, parent, mats):
    objs = []
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        info = mirror_outline(side)
        cx, cy, cz = info["centre"]
        # stalk from the A-pillar base out to the head
        verts, faces = tube_along_path(
            [(side * 0.705, -0.875, 1.045), (side * 0.770, -0.862, 1.085),
             (cx - side * 0.030, cy, cz - 0.020)],
            0.014, 0.016, up_hint=(0.0, 0.0, 1.0))
        objs.append(create_mesh_object(
            f"Mirror_Stalk_{suffix}", verts, faces, collection, parent,
            material=mats["paint"], subdiv=True, bevel=0.003))
        # head: rounded box via a small lofted grid shell (front/back faces)
        rows = []
        for z in (cz - 0.064, cz - 0.024, cz + 0.030, cz + 0.068):
            row = []
            for y in (cy - 0.084, cy - 0.036, cy + 0.036, cy + 0.082):
                bulge = 0.010 * (1.0 - ((y - cy) / 0.075) ** 2)
                row.append((cx + side * (0.030 + bulge), y, z))
            rows.append(row)
        verts, faces = grid_panel(rows, flip=(side < 0))
        objs.append(create_mesh_object(
            f"Mirror_{suffix}", verts, faces, collection, parent,
            material=mats["paint"], subdiv=True, solidify=0.045, bevel=0.006))
    return objs


def build(collection, parent, mats, mount_collection=None):
    objs = []
    for side, s in ((-1.0, "L"), (1.0, "R")):
        objs += build_door(collection, parent, mats, side, f"F{s}",
                           dim.Y["front_door_front"], dim.Y["front_door_rear"],
                           front_rake=0.300)   # A-pillar rake
        objs += build_door(collection, parent, mats, side, f"R{s}",
                           dim.Y["sliding_door_front"],
                           dim.Y["sliding_door_rear"], front_rake=0.045)
    objs += build_mirrors(mount_collection or collection, parent, mats)
    return objs
