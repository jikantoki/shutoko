"""Roof panel: crowned loft, tucked into the cant rails (ルーフへ絞り込み).

Half-model + Mirror. Cross-section goes centre crown -> gentle crown fall ->
cant-rail roll -> drip edge, so subdivision keeps a soft crown instead of a
flat slab with sharp corners.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, loft, longitudinal_creases
from surface_utils import smooth_profile_value


def roof_half_width(y: float) -> float:
    """Roof edge |X|: narrower than the body (tumblehome), pinching at the
    windscreen header and the tailgate top corners (丸いコーナー)."""
    return smooth_profile_value([
        (dim.Y["roof_front"] - 0.04, 0.565),
        (dim.Y["roof_front"] + 0.25, 0.622),
        (0.60, 0.632),
        (1.30, 0.625),
        (dim.Y["roof_rear"], 0.595),
        (1.640, 0.540),
    ], y)


def roof_sections() -> list[list[tuple[float, float, float]]]:
    ys = [-0.455, -0.380, -0.200, 0.100, 0.500, 0.900, 1.250, 1.460,
          1.560, 1.625]
    sections = []
    for y in ys:
        crown = dim.roof_crown_z(y)
        hw = roof_half_width(y)
        sections.append([
            (0.0, y, crown),
            (0.38 * hw / 0.61, y, crown - 0.008),
            (0.72 * hw / 0.61 * 0.61, y, crown - 0.028),
            (hw, y, crown - 0.080),          # cant rail roll
            (hw + 0.016, y, crown - 0.122),  # drip edge, slightly outboard
            (hw + 0.006, y, crown - 0.168),  # tuck down to glass top (~1.56)
        ])
    return sections


def _spoiler(collection, parent, mats):
    """SW roof spoiler over the rear glass: covers the roof/rear-glass
    junction gap seen in iter3 rear views."""
    from mesh_utils import grid_panel
    rows = []
    for y, z, hw in ((1.500, 1.694, 0.530), (1.565, 1.700, 0.545),
                     (1.615, 1.690, 0.535), (1.645, 1.662, 0.515)):
        row = []
        for i in range(7):
            u = i / 6.0 * 2.0 - 1.0
            row.append((u * hw, y + 0.018 * abs(u) ** 2,
                        z - 0.022 * abs(u) ** 2))
        rows.append(row)
    verts, faces = grid_panel(rows, flip=True)
    return create_mesh_object(
        "RoofSpoiler", verts, faces, collection, parent,
        material=mats["paint"], subdiv=True, solidify=0.010, bevel=0.002)


def build(collection, parent, mats):
    sections = roof_sections()
    verts, faces = loft(sections)
    # sections run centre->edge, stations front->rear: loft winding faces
    # down, so flip (validation found 1080 downward top faces in iter1)
    faces = [tuple(reversed(f)) for f in faces]
    creases = longitudinal_creases(len(sections), 6, {3: 0.35, 4: 0.55})
    roof = create_mesh_object(
        "Roof", verts, faces, collection, parent, material=mats["paint"],
        mirror=True, subdiv=True, solidify=0.012, bevel=0.003, creases=creases)
    return [roof, _spoiler(collection, parent, mats)]
