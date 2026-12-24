"""Front / rear wings (fenders): swell band over each wheel arch.

A lofted band following the arch curve, standing ~7 mm proud of the door
surface at its crest and blending back into the shell at both ends
(フェンダー膨らみ). The arch lip itself lives in wheel_arch.py.
"""
from __future__ import annotations

import dimensions as dim
from mesh_utils import create_mesh_object, loft
from surface_utils import arch_curve, clamp, lerp


def fender_sections(which: str, side: float):
    """Sections across the band: inner blend -> crest -> outer blend.
    Each section is one station along the arch curve."""
    a = dim.ARCH[which]
    curve = arch_curve(a["centre_y"], a["centre_z"], a["radius_y"] + 0.038,
                       a["radius_z"] + 0.038, a["top_flat"], segments=15)
    sections = []
    n = len(curve)
    for i, (y, z) in enumerate(curve):
        end_fade = clamp(min(i, n - 1 - i) / 3.0, 0.0, 1.0)
        base_x = dim.side_half_width(y, max(z, 0.30))
        # solidify grows outward: cap crest so evaluated width stays in spec
        crest = min(base_x + 0.003 * end_fade, dim.HALF_WIDTH - 0.006)
        # band runs from above the arch (blend into wing) down to the lip
        sections.append([
            (side * (crest - 0.009), y, z + 0.095),
            (side * (crest + 0.001), y, z + 0.048),
            (side * crest, y, z + 0.014),
            (side * (crest - 0.006), y, z - 0.012),
        ])
    return sections


def build(collection, parent, mats):
    objs = []
    for which, axle in (("front", "F"), ("rear", "R")):
        for side, suffix in ((-1.0, "L"), (1.0, "R")):
            verts, faces = loft(fender_sections(which, side))
            if side < 0:  # keep outward normals on the mirrored-by-hand side
                faces = [tuple(reversed(f)) for f in faces]
            objs.append(create_mesh_object(
                f"Fender_{axle}{suffix}", verts, faces, collection, parent,
                material=mats["paint"], subdiv=True, solidify=0.004,
                bevel=0.002))
    return objs
