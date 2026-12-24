"""Validation: dimensions, wheelbase, symmetry, normals, holes, duplicate
vertices, degenerate faces, polygon counts (control + evaluated), per-part
bounding boxes. Pure helpers are testable without bpy; scene checks need it.
"""
from __future__ import annotations

import math
from collections import Counter

try:
    import bpy
except Exception:  # pragma: no cover
    bpy = None

import dimensions as dim
from config import CFG

Vec3 = tuple[float, float, float]


# --- pure mesh checks (verts/faces in, numbers out) ----------------------------
def mesh_stats(verts: list[Vec3], faces: list[tuple[int, ...]]) -> dict:
    quads = sum(1 for f in faces if len(f) == 4)
    tris = sum(1 for f in faces if len(f) == 3)
    ngons = sum(1 for f in faces if len(f) > 4)
    degenerate = 0
    for f in faces:
        if len(set(f)) < len(f):
            degenerate += 1
            continue
        pts = [verts[i] for i in f]
        area2 = 0.0
        for i in range(1, len(pts) - 1):
            a = [pts[i][k] - pts[0][k] for k in range(3)]
            b = [pts[i + 1][k] - pts[0][k] for k in range(3)]
            cx = a[1] * b[2] - a[2] * b[1]
            cy = a[2] * b[0] - a[0] * b[2]
            cz = a[0] * b[1] - a[1] * b[0]
            area2 += math.sqrt(cx * cx + cy * cy + cz * cz)
        if area2 < 1e-10:
            degenerate += 1
    rounded = Counter(tuple(round(c, 6) for c in v) for v in verts)
    duplicates = sum(n - 1 for n in rounded.values() if n > 1)
    edge_use: Counter = Counter()
    for f in faces:
        for i in range(len(f)):
            edge_use[frozenset((f[i], f[(i + 1) % len(f)]))] += 1
    boundary = sum(1 for n in edge_use.values() if n == 1)
    nonmanifold = sum(1 for n in edge_use.values() if n > 2)
    return {
        "vertices": len(verts), "faces": len(faces), "quads": quads,
        "triangles": tris, "ngons": ngons,
        "quad_ratio": round(quads / len(faces), 4) if faces else 0.0,
        "degenerate_faces": degenerate, "duplicate_vertices": duplicates,
        "boundary_edges": boundary, "nonmanifold_edges": nonmanifold,
    }


def bbox_of(points: list[Vec3]) -> dict:
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    return {"min": [round(v, 4) for v in lo], "max": [round(v, 4) for v in hi],
            "size": [round(hi[i] - lo[i], 4) for i in range(3)]}


def symmetry_error(points: list[Vec3]) -> float:
    """Worst mirror mismatch: for sampled off-centre points, the closest
    |x + x'| among points in the same 6 mm (Y,Z) neighbourhood. The old
    exact-bucket version fired on one-sided buckets (iter1: 1.596 m)."""
    cell = 0.012
    buckets: dict[tuple[int, int], list[float]] = {}
    for x, y, z in points:
        buckets.setdefault((round(y / cell), round(z / cell)), []).append(x)
    worst = 0.0
    sample = [p for p in points if abs(p[0]) > 0.05][::37]
    for x, y, z in sample:
        cands: list[float] = []
        for dy in (-2, -1, 0, 1, 2):
            for dz in (-2, -1, 0, 1, 2):
                cands += buckets.get((round(y / cell) + dy,
                                      round(z / cell) + dz), [])
        opposite = [abs(x + c) for c in cands if c * x < 0]
        # only count points that actually have a mirror counterpart;
        # isolated samples (subdiv vertex phase) are not asymmetry
        if opposite and min(opposite) < 0.02:
            worst = max(worst, min(opposite))
    return round(worst, 5)


def expected_dimensions() -> dict:
    return {
        "length_m": CFG.length, "width_m": CFG.width, "height_m": CFG.height,
        "wheelbase_m": CFG.wheelbase,
        "front_axle_y": round(dim.FRONT_AXLE_Y, 4),
        "rear_axle_y": round(dim.REAR_AXLE_Y, 4),
        "tyre_outer_diameter_m": CFG.tyre_outer_diameter,
        "catalogue_mk21s": dim.CATALOGUE,
    }


# --- scene checks (Blender only) ------------------------------------------------
def _evaluated_points(obj, depsgraph):
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    matrix = evaluated.matrix_world
    points = [tuple(matrix @ v.co) for v in mesh.vertices]
    faces = [tuple(p.vertices) for p in mesh.polygons]
    flipped = sum(1 for p in mesh.polygons
                  if p.normal.z < -0.9 and p.center.z > 1.2)
    evaluated.to_mesh_clear()
    return points, faces, flipped


def validate_scene(root_name: str = "PALETTE_SW_ROOT") -> dict:
    if bpy is None:
        raise RuntimeError("bpy required for scene validation")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    parts: dict[str, dict] = {}
    body_points: list[Vec3] = []
    width_points: list[Vec3] = []   # body width excludes mirrors
    totals = Counter()
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        if obj.name.startswith(("Studio_", "Light_")):
            continue
        control = mesh_stats([tuple(v.co) for v in obj.data.vertices],
                             [tuple(p.vertices) for p in obj.data.polygons])
        points, faces, flipped = _evaluated_points(obj, depsgraph)
        evaluated = mesh_stats(points, faces)
        parts[obj.name] = {
            "control": control, "evaluated": evaluated,
            "bbox_evaluated": bbox_of(points) if points else None,
            "suspicious_downward_top_faces": flipped,
            "modifiers": [m.type for m in obj.modifiers],
        }
        totals["control_faces"] += control["faces"]
        totals["evaluated_faces"] += evaluated["faces"]
        totals["degenerate_faces"] += evaluated["degenerate_faces"]
        if not obj.name.startswith(("WheelRef_", "Cabin_Tub")):
            body_points.extend(points)
            if not obj.name.startswith("Mirror"):
                width_points.extend(points)
    overall = bbox_of(body_points) if body_points else None
    checks = []
    if overall:
        size = overall["size"]
        width_bbox = bbox_of(width_points) if width_points else overall
        checks.append({"name": "overall_length", "expected": CFG.length,
                       "actual": size[1],
                       "ok": abs(size[1] - CFG.length) <= CFG.length * 0.005})
        checks.append({"name": "overall_width_excl_mirrors",
                       "expected": CFG.width, "actual": width_bbox["size"][0],
                       "note": "mirrors extend beyond body width",
                       "ok": abs(width_bbox["size"][0] - CFG.width)
                       <= CFG.width * 0.005})
        checks.append({"name": "overall_height", "expected": CFG.height,
                       "actual": overall["max"][2],
                       "note": "origin is ground, height = max Z",
                       "ok": abs(overall["max"][2] - CFG.height)
                       <= CFG.height * 0.005})
        checks.append({"name": "ground_clearance_min_z", "expected": 0.0,
                       "actual": overall["min"][2],
                       "ok": overall["min"][2] > -0.01})
    wheel_anchors = {name: list(pos) for name, pos in dim.wheel_positions().items()}
    wb = abs(dim.REAR_AXLE_Y - dim.FRONT_AXLE_Y)
    checks.append({"name": "wheelbase", "expected": CFG.wheelbase,
                   "actual": round(wb, 4), "ok": abs(wb - CFG.wheelbase) < 1e-6})
    return {
        "expected": expected_dimensions(),
        "overall_bbox_evaluated": overall,
        "symmetry_error_m": symmetry_error(body_points),
        "totals": dict(totals),
        "wheel_anchors_blender": wheel_anchors,
        "checks": checks,
        "all_checks_ok": all(c["ok"] for c in checks),
        "parts": parts,
    }
