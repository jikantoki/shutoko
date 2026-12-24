"""工程A/B: main shell loft + cabin tub + side skirts.

The shell is a half-model (right side, +X) lofted through the cross-section
stations in dimensions.STATIONS, mirrored live by modifier. Support rows and
creases hold the beltline / shoulder / sill; the lower edge rides up over the
wheel arches so the arch is a real opening in the side surface.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, grid_panel, loft, longitudinal_creases
from surface_utils import lerp


def shell_sections() -> list[list[tuple[float, float, float]]]:
    """Pure: right-half sections as (x, y, z) rows, front -> rear."""
    return [[(x, st.y, z) for (x, z) in dim.section_points(st)]
            for st in dim.STATIONS]


def build_body_main(collection, parent, mats):
    sections = shell_sections()
    verts, faces = loft(sections, cap_start=True, cap_end=True)
    # creases: sill/arch lip (row 3), beltline shoulder (row 8) hard-ish,
    # door bulge rows soft so subdivision keeps the swell but not a fold.
    creases = longitudinal_creases(len(sections), dim.SECTION_POINT_COUNT,
                                   {3: 0.55, 7: 0.35, 8: 0.65, 9: 0.45})
    return create_mesh_object(
        "Body_Main", verts, faces, collection, parent,
        material=mats["paint"], mirror=True, subdiv=True,
        bevel=0.003, creases=creases)


def build_cabin_tub(collection, parent, mats):
    """Dark interior tub just inside the glasshouse so windows never show a
    hollow shell / backfaces. Simple lofted box section, matte near-black."""
    ys = [-0.76, -0.45, 0.0, 0.60, 1.10, 1.50]
    sections = []
    for y in ys:
        top = min(dim.roof_crown_z(max(y, dim.Y["roof_front"])) - 0.07, 1.63)
        if y < -0.45:  # behind the windscreen slope, kept low/inboard
            top = lerp(0.98, 1.50, (y + 0.76) / 0.31)
        sections.append([
            (0.0, y, 0.42), (0.50, y, 0.42), (0.57, y, 0.72),
            (0.57, y, 1.02), (0.52, y, top - 0.06), (0.0, y, top - 0.02),
        ])
    verts, faces = loft(sections, cap_start=True, cap_end=True)
    return create_mesh_object(
        "Cabin_Tub", verts, faces, collection, parent,
        material=mats["interior"], mirror=True, subdiv=1, bevel=None,
        weighted_normal=False)


def _skirt_points(side: float):
    """Side skirt between the arches, tucked under the sill with a lower lip
    that wraps under the body (下部回り込み)."""
    rows = []
    ys = [-0.72, -0.45, 0.0, 0.45, 0.74]
    profile = [(0.728, 0.265), (0.736, 0.205), (0.722, 0.162), (0.655, 0.150)]
    for y in ys:
        end_tuck = 0.02 if abs(y) > 0.7 else 0.0
        rows.append([(side * (x - end_tuck), y, z) for (x, z) in profile])
    return rows


def build_side_skirts(collection, parent, mats):
    objs = []
    for side, suffix in ((-1.0, "L"), (1.0, "R")):
        verts, faces = grid_panel(_skirt_points(side), flip=(side < 0))
        objs.append(create_mesh_object(
            f"SideSkirt_{suffix}", verts, faces, collection, parent,
            material=mats["paint"], subdiv=True, solidify=0.014,
            bevel=0.003))
    return objs


def build(collection, parent, mats):
    return [build_body_main(collection, parent, mats),
            build_cabin_tub(collection, parent, mats),
            *build_side_skirts(collection, parent, mats)]
