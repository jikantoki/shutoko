"""メッシュ品質検査 v2 (bpy 用)。blend を開いた状態で全メッシュを検査し JSON 出力。

使い方:
    blender -b output/PaletteSW_Body_Master.blend \
        --python src/validation_v2.py -- --out reports/validation_v2.json
    (Blender 4.2.9 / 5.3.1 両対応を想定。bpy 無しでも純粋関数は import 可能)

検査項目 (評価済み=モディファイア適用後メッシュ、ワールド座標):
    ゼロ/極小面積面、重複頂点、重複面、細長三角形、反転法線疑い
    (巻き方向不整合辺 / 閉メッシュの符号付き体積 / 外向き疑い面)、
    非多様体辺、境界辺、浮遊 (他部品から孤立 / オブジェクト内断片)、
    左右非対称 (全体ミラー不一致率 + _L/_R ペア比較)、BBox/寸法誤差、
    評価済み面数と縮退面数。

意図的開口の除外:
    オブジェクトのカスタムプロパティ allow_boundary (真値) または
    名前が _OPEN / _Open で終わる / Open_ で始まる場合、境界辺を
    必達判定から除外し理由を記録する (allow_boundary_reason があれば併記)。

必達条件 (must_pass): 縮退面 0、ゼロ面積面 0、非多様体辺 0、重複面 0、
    除外理由のない境界辺 0、全長/全幅(ミラー除く)/全高が期待値 ±1% 以内。
    それ以外 (極小面積・細長三角形・浮遊疑い・非対称等) は警告として記録。
    必達不合格時は終了コード 1 (--no-fail-exit で無効化)。
"""
from __future__ import annotations

import json
import math
import os
import sys
from collections import Counter, defaultdict

try:
    import bpy
except Exception:  # bpy 無し環境では純粋関数のみ使える
    bpy = None

# --- 期待寸法 (カタログ値, メートル) -----------------------------------------
EXPECTED = {"length_m": 3.395, "width_m": 1.475, "height_m": 1.735,
            "wheelbase_m": 2.40, "front_axle_y": -1.1775, "rear_axle_y": 1.2225}
DIM_TOLERANCE = 0.01          # ±1%
ZERO_AREA = 1e-10             # m^2
TINY_AREA = 1e-8              # m^2 (=0.01 mm^2)
SKINNY_QUALITY = 0.05         # 三角形品質 q=4√3A/Σ辺² がこれ未満で細長
ISOLATED_GAP_M = 0.05         # 他部品 BBox との最小距離がこれ超で浮遊疑い
# 全体 BBox / 浮遊判定の基準から外す接頭辞 (検査自体は全メッシュに行う)
NON_VEHICLE_PREFIXES = ("Studio_", "Light_", "Camera", "Ground", "Backdrop")
MIRROR_PREFIXES = ("Mirror", "mirror")
WHEEL_REF_PREFIXES = ("WheelRef_",)


# ---------------------------------------------------------------------------
# 純粋関数 (verts/faces in, numbers out)。bpy 不要でテスト可能。
# ---------------------------------------------------------------------------
def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0])


def _norm(a):
    return math.sqrt(a[0] ** 2 + a[1] ** 2 + a[2] ** 2)


def face_area_and_normal(verts, face):
    """Newell 法。戻り値 (面積, 単位法線 or None)。"""
    nx = ny = nz = 0.0
    n = len(face)
    for i in range(n):
        a = verts[face[i]]
        b = verts[face[(i + 1) % n]]
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
    mag = math.sqrt(nx * nx + ny * ny + nz * nz)
    if mag < 1e-15:
        return 0.0, None
    return mag / 2.0, (nx / mag, ny / mag, nz / mag)


def mesh_quality(verts, faces):
    """1 メッシュ分の品質指標。verts: [(x,y,z)], faces: [tuple[int,...]]。"""
    n_faces = len(faces)
    zero_area = tiny_area = degenerate = 0
    skinny_tris = 0
    worst_quality = 1.0
    duplicate_faces = 0
    seen_faces = Counter()
    edge_use = Counter()          # 無向辺 -> 使用面数
    edge_dir = Counter()          # 有向辺 -> 使用回数 (巻き方向不整合の検出)
    signed_volume6 = 0.0
    areas = []
    for face in faces:
        key = tuple(sorted(face))
        seen_faces[key] += 1
        if len(set(face)) < len(face) or len(face) < 3:
            degenerate += 1
            areas.append(0.0)
            continue
        area, _ = face_area_and_normal(verts, face)
        areas.append(area)
        if area < ZERO_AREA:
            zero_area += 1
            degenerate += 1
        elif area < TINY_AREA:
            tiny_area += 1
        # 細長三角形: ファン分割した各三角形の品質
        p0 = verts[face[0]]
        for i in range(1, len(face) - 1):
            p1, p2 = verts[face[i]], verts[face[i + 1]]
            e = [_norm(_sub(p1, p0)), _norm(_sub(p2, p1)), _norm(_sub(p0, p2))]
            tri_area = _norm(_cross(_sub(p1, p0), _sub(p2, p0))) / 2.0
            denom = sum(v * v for v in e)
            if denom > 0:
                q = 4.0 * math.sqrt(3.0) * tri_area / denom
                worst_quality = min(worst_quality, q)
                if q < SKINNY_QUALITY:
                    skinny_tris += 1
        for i in range(len(face)):
            a, b = face[i], face[(i + 1) % len(face)]
            edge_use[(min(a, b), max(a, b))] += 1
            edge_dir[(a, b)] += 1
        # 符号付き体積 (閉メッシュの法線反転判定用。ファン分割)
        for i in range(1, len(face) - 1):
            a, b, c = verts[face[0]], verts[face[i]], verts[face[i + 1]]
            signed_volume6 += (a[0] * (b[1] * c[2] - b[2] * c[1])
                               - a[1] * (b[0] * c[2] - b[2] * c[0])
                               + a[2] * (b[0] * c[1] - b[1] * c[0]))
    duplicate_faces = sum(n - 1 for n in seen_faces.values() if n > 1)
    boundary = sum(1 for n in edge_use.values() if n == 1)
    nonmanifold = sum(1 for n in edge_use.values() if n > 2)
    # 同方向に2回使われる有向辺 = 隣接面の巻き方向が不整合 (反転疑い)
    winding_inconsistent = sum(1 for (a, b), n in edge_dir.items()
                               if n >= 2 and edge_dir.get((b, a), 0) == 0
                               and edge_use[(min(a, b), max(a, b))] == 2)
    # 重複頂点 (1e-6 m 丸め) と近接頂点 (1e-5 m グリッド)
    rounded = Counter(tuple(round(c, 6) for c in v) for v in verts)
    duplicate_verts = sum(n - 1 for n in rounded.values() if n > 1)
    # 連結成分 (面の隣接)。小さい断片 = 浮遊片の疑い
    parent = list(range(len(verts)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for face in faces:
        for i in range(1, len(face)):
            ra, rb = find(face[0]), find(face[i])
            if ra != rb:
                parent[ra] = rb
    comp_faces = Counter(find(f[0]) for f in faces if len(f) >= 1)
    components = len(comp_faces)
    smallest_component = min(comp_faces.values()) if comp_faces else 0
    # 外向き疑い: BBox 中心から見て法線が内向きの面 (凹形状では誤検出あり)
    outward_suspect = 0
    if verts and faces:
        lo = [min(v[i] for v in verts) for i in range(3)]
        hi = [max(v[i] for v in verts) for i in range(3)]
        center = tuple((lo[i] + hi[i]) / 2.0 for i in range(3))
        for face, area in zip(faces, areas):
            if area < ZERO_AREA or len(set(face)) < len(face):
                continue
            _, normal = face_area_and_normal(verts, face)
            if normal is None:
                continue
            fc = tuple(sum(verts[i][k] for i in face) / len(face)
                       for k in range(3))
            radial = _sub(fc, center)
            rn = _norm(radial)
            if rn > 1e-9 and sum(normal[k] * radial[k] for k in range(3)) / rn < -0.5:
                outward_suspect += 1
    return {
        "vertices": len(verts), "faces": n_faces,
        "quads": sum(1 for f in faces if len(f) == 4),
        "triangles": sum(1 for f in faces if len(f) == 3),
        "ngons": sum(1 for f in faces if len(f) > 4),
        "zero_area_faces": zero_area, "tiny_area_faces": tiny_area,
        "degenerate_faces": degenerate,
        "duplicate_vertices": duplicate_verts,
        "duplicate_faces": duplicate_faces,
        "skinny_triangles": skinny_tris,
        "worst_triangle_quality": round(worst_quality, 5) if faces else None,
        "boundary_edges": boundary, "nonmanifold_edges": nonmanifold,
        "winding_inconsistent_edges": winding_inconsistent,
        "signed_volume_m3": round(signed_volume6 / 6.0, 6),
        "inverted_volume_suspect": bool(boundary == 0 and nonmanifold == 0
                                        and signed_volume6 < 0),
        "outward_normal_suspect_faces": outward_suspect,
        "connected_components": components,
        "smallest_component_faces": smallest_component,
        "total_area_m2": round(sum(areas), 5),
    }


def bbox_of(points):
    if not points:
        return None
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    return {"min": [round(v, 4) for v in lo], "max": [round(v, 4) for v in hi],
            "size": [round(hi[i] - lo[i], 4) for i in range(3)]}


def bbox_gap(a, b):
    """2 つの BBox 間の最小距離 (重なれば 0)。"""
    d2 = 0.0
    for i in range(3):
        gap = max(a["min"][i] - b["max"][i], b["min"][i] - a["max"][i], 0.0)
        d2 += gap * gap
    return math.sqrt(d2)


def symmetry_stats(points, tol=0.005):
    """全体の左右対称性: 各頂点のミラー位置 (x->-x) 近傍に頂点がある割合。
    グリッドハッシュで近傍探索。中心面近傍 (|x|<tol) は除外。"""
    cell = tol
    grid = defaultdict(list)
    for x, y, z in points:
        grid[(round(x / cell), round(y / cell), round(z / cell))].append((x, y, z))
    checked = unmatched = 0
    worst = 0.0
    for x, y, z in points:
        if abs(x) < tol:
            continue
        checked += 1
        mx = -x
        best = None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    key = (round(mx / cell) + dx, round(y / cell) + dy,
                           round(z / cell) + dz)
                    for px, py, pz in grid.get(key, ()):  # noqa: B007
                        d = math.dist((mx, y, z), (px, py, pz))
                        if best is None or d < best:
                            best = d
        if best is None or best > tol:
            unmatched += 1
        else:
            worst = max(worst, best)
    return {"checked_vertices": checked, "unmatched_vertices": unmatched,
            "unmatched_ratio": round(unmatched / checked, 5) if checked else None,
            "worst_matched_distance_m": round(worst, 5),
            "tolerance_m": tol}


def boundary_allowance(obj_name, custom_props):
    """意図的開口の除外判定。戻り値 (除外するか, 理由 or None)。"""
    if custom_props.get("allow_boundary"):
        reason = custom_props.get("allow_boundary_reason") or \
            "custom property allow_boundary"
        return True, str(reason)
    if obj_name.endswith(("_OPEN", "_Open")) or obj_name.startswith("Open_"):
        return True, "object name marks intentional opening (_OPEN/Open_)"
    return False, None



# ---------------------------------------------------------------------------
# シーン検査 (bpy)
# ---------------------------------------------------------------------------
def _evaluated_verts_faces(obj, depsgraph):
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    matrix = evaluated.matrix_world
    verts = [tuple(matrix @ v.co) for v in mesh.vertices]
    faces = [tuple(p.vertices) for p in mesh.polygons]
    evaluated.to_mesh_clear()
    return verts, faces


def _pair_name(name):
    """_L/_R, Left/Right, FL/FR 等の対向名。無ければ None。"""
    swaps = [("_L", "_R"), ("_R", "_L"), ("Left", "Right"), ("Right", "Left"),
             ("_FL", "_FR"), ("_FR", "_FL"), ("_RL", "_RR"), ("_RR", "_RL"),
             (".L", ".R"), (".R", ".L")]
    for a, b in swaps:
        if name.endswith(a):
            return name[:-len(a)] + b
        if a in name and a in ("Left", "Right"):
            return name.replace(a, b, 1)
    return None


def validate_scene(expected=None):
    if bpy is None:
        raise RuntimeError("bpy required (run inside Blender)")
    expected = dict(EXPECTED, **(expected or {}))
    depsgraph = bpy.context.evaluated_depsgraph_get()
    objects = {}
    vehicle_points, width_points = [], []
    totals = Counter()
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        verts, faces = _evaluated_verts_faces(obj, depsgraph)
        quality = mesh_quality(verts, faces)
        control_faces = len(obj.data.polygons)
        props = {k: obj[k] for k in obj.keys()} if hasattr(obj, "keys") else {}
        allow_b, allow_reason = boundary_allowance(obj.name, props)
        is_vehicle = not obj.name.startswith(NON_VEHICLE_PREFIXES)
        entry = {
            "evaluated": quality,
            "control_faces": control_faces,
            "modifiers": [m.type for m in obj.modifiers],
            "bbox_world": bbox_of(verts),
            "allow_boundary": allow_b,
            "allow_boundary_reason": allow_reason,
            "counted_in_vehicle_bbox": bool(
                is_vehicle and not obj.name.startswith(WHEEL_REF_PREFIXES)),
        }
        objects[obj.name] = entry
        if is_vehicle:
            totals["evaluated_faces"] += quality["faces"]
            totals["control_faces"] += control_faces
            totals["degenerate_faces"] += quality["degenerate_faces"]
            totals["zero_area_faces"] += quality["zero_area_faces"]
            totals["tiny_area_faces"] += quality["tiny_area_faces"]
            totals["nonmanifold_edges"] += quality["nonmanifold_edges"]
            totals["duplicate_faces"] += quality["duplicate_faces"]
            totals["duplicate_vertices"] += quality["duplicate_vertices"]
            totals["skinny_triangles"] += quality["skinny_triangles"]
            totals["winding_inconsistent_edges"] += \
                quality["winding_inconsistent_edges"]
            if not allow_b:
                totals["boundary_edges_unexplained"] += quality["boundary_edges"]
            else:
                totals["boundary_edges_allowed"] += quality["boundary_edges"]
            if entry["counted_in_vehicle_bbox"]:
                vehicle_points.extend(verts)
                if not obj.name.startswith(MIRROR_PREFIXES):
                    width_points.extend(verts)

    # 浮遊判定: 車両部品同士の BBox 最小距離
    vehicle_names = [n for n, e in objects.items()
                     if e["counted_in_vehicle_bbox"] and e["bbox_world"]]
    isolated = []
    for name in vehicle_names:
        others = [objects[o]["bbox_world"] for o in vehicle_names if o != name]
        if not others:
            continue
        gap = min(bbox_gap(objects[name]["bbox_world"], b) for b in others)
        objects[name]["nearest_part_bbox_gap_m"] = round(gap, 4)
        if gap > ISOLATED_GAP_M:
            isolated.append({"name": name, "gap_m": round(gap, 4)})

    # 左右ペア比較
    pairs, seen_pairs = [], set()
    for name in vehicle_names:
        other = _pair_name(name)
        if not other or other not in objects or name in seen_pairs:
            continue
        seen_pairs.add(name)
        seen_pairs.add(other)
        a, b = objects[name], objects[other]
        size_a = a["bbox_world"]["size"] if a["bbox_world"] else [0, 0, 0]
        size_b = b["bbox_world"]["size"] if b["bbox_world"] else [0, 0, 0]
        pairs.append({
            "pair": [name, other],
            "bbox_size_diff_m": [round(abs(size_a[i] - size_b[i]), 4)
                                 for i in range(3)],
            "evaluated_faces": [a["evaluated"]["faces"],
                                b["evaluated"]["faces"]],
            "mirror_center_x_sum_m": round(
                (a["bbox_world"]["min"][0] + a["bbox_world"]["max"][0]
                 + b["bbox_world"]["min"][0] + b["bbox_world"]["max"][0]) / 2.0, 4)
            if a["bbox_world"] and b["bbox_world"] else None,
        })

    overall = bbox_of(vehicle_points)
    width_bbox = bbox_of(width_points)
    checks = []

    def dim_check(name, exp, actual):
        ok = actual is not None and abs(actual - exp) <= exp * DIM_TOLERANCE
        checks.append({"name": name, "expected_m": exp,
                       "actual_m": actual,
                       "error_m": round(actual - exp, 4) if actual is not None else None,
                       "error_ratio": round((actual - exp) / exp, 5)
                       if actual is not None else None,
                       "tolerance_ratio": DIM_TOLERANCE, "ok": bool(ok)})

    if overall:
        dim_check("overall_length", expected["length_m"], overall["size"][1])
        dim_check("overall_width_excl_mirrors", expected["width_m"],
                  width_bbox["size"][0] if width_bbox else None)
        dim_check("overall_height_max_z", expected["height_m"],
                  overall["max"][2])
        checks.append({"name": "min_z_not_below_ground", "expected_m": 0.0,
                       "actual_m": overall["min"][2],
                       "ok": overall["min"][2] > -0.01})
    else:
        checks.append({"name": "vehicle_mesh_present", "ok": False,
                       "reason": "no vehicle mesh objects found"})

    # ホイールベース (Wheel_FL 等のオブジェクト/エンプティがあれば)
    wheelbase = {"status": "skipped",
                 "reason": "wheel anchor objects (Wheel_FL/FR/RL/RR) not found"}
    anchors = {}
    for obj in bpy.data.objects:
        if obj.name in ("Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"):
            anchors[obj.name] = tuple(obj.matrix_world.translation)
    if len(anchors) == 4:
        front_y = (anchors["Wheel_FL"][1] + anchors["Wheel_FR"][1]) / 2.0
        rear_y = (anchors["Wheel_RL"][1] + anchors["Wheel_RR"][1]) / 2.0
        wb = abs(rear_y - front_y)
        wheelbase = {"status": "ok", "front_axle_y": round(front_y, 4),
                     "rear_axle_y": round(rear_y, 4),
                     "wheelbase_m": round(wb, 4),
                     "expected_m": expected["wheelbase_m"],
                     "ok": abs(wb - expected["wheelbase_m"]) <= 0.01}
        checks.append({"name": "wheelbase", "expected_m": expected["wheelbase_m"],
                       "actual_m": round(wb, 4), "ok": wheelbase["ok"]})

    must_pass = [
        {"name": "degenerate_faces_zero", "actual": totals["degenerate_faces"],
         "ok": totals["degenerate_faces"] == 0},
        {"name": "zero_area_faces_zero", "actual": totals["zero_area_faces"],
         "ok": totals["zero_area_faces"] == 0},
        {"name": "nonmanifold_edges_zero", "actual": totals["nonmanifold_edges"],
         "ok": totals["nonmanifold_edges"] == 0},
        {"name": "duplicate_faces_zero", "actual": totals["duplicate_faces"],
         "ok": totals["duplicate_faces"] == 0},
        {"name": "boundary_edges_unexplained_zero",
         "actual": totals["boundary_edges_unexplained"],
         "ok": totals["boundary_edges_unexplained"] == 0,
         "note": "allow_boundary / _OPEN objects excluded with reason recorded"},
    ] + [{"name": f"dimension_{c['name']}", "actual": c.get("actual_m"),
          "expected": c.get("expected_m"), "ok": c["ok"]} for c in checks]

    warnings = []
    if totals["tiny_area_faces"]:
        warnings.append(f"tiny-area faces: {totals['tiny_area_faces']}")
    if totals["skinny_triangles"]:
        warnings.append(f"skinny triangles (q<{SKINNY_QUALITY}): "
                        f"{totals['skinny_triangles']}")
    if totals["duplicate_vertices"]:
        warnings.append(f"duplicate vertices: {totals['duplicate_vertices']}")
    if totals["winding_inconsistent_edges"]:
        warnings.append("winding-inconsistent edges (flipped normal suspect): "
                        f"{totals['winding_inconsistent_edges']}")
    if isolated:
        warnings.append(f"isolated/floating suspect parts: "
                        f"{[i['name'] for i in isolated]}")
    fragmented = [n for n in vehicle_names
                  if objects[n]["evaluated"]["connected_components"] > 1]
    if fragmented:
        warnings.append(f"objects with multiple components: {fragmented}")
    inverted = [n for n in vehicle_names
                if objects[n]["evaluated"]["inverted_volume_suspect"]]
    if inverted:
        warnings.append(f"closed meshes with negative signed volume "
                        f"(inverted normals): {inverted}")

    return {
        "tool": "validation_v2.py",
        "blender_version": bpy.app.version_string,
        "blend_file": bpy.data.filepath or "(unsaved)",
        "expected_dimensions": expected,
        "overall_bbox_world": overall,
        "width_bbox_excl_mirrors": width_bbox,
        "dimension_checks": checks,
        "wheelbase": wheelbase,
        "symmetry": symmetry_stats(vehicle_points) if vehicle_points else None,
        "left_right_pairs": pairs,
        "isolated_parts": isolated,
        "totals_vehicle": dict(totals),
        "must_pass": must_pass,
        "must_pass_ok": all(c["ok"] for c in must_pass),
        "warnings": warnings,
        "objects": objects,
    }


def main(argv=None):
    argv = list(sys.argv[sys.argv.index("--") + 1:]) if "--" in sys.argv \
        else list(argv or [])
    out = None
    fail_exit = True
    i = 0
    while i < len(argv):
        if argv[i] == "--out" and i + 1 < len(argv):
            out = argv[i + 1]
            i += 2
        elif argv[i] == "--no-fail-exit":
            fail_exit = False
            i += 1
        else:
            i += 1
    report = validate_scene()
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if out:
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        with open(out, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"[validation_v2] wrote {out}")
    print(f"[validation_v2] must_pass_ok={report['must_pass_ok']} "
          f"totals={report['totals_vehicle']}")
    for c in report["must_pass"]:
        if not c["ok"]:
            print(f"[validation_v2] MUST-PASS FAIL: {c['name']} actual={c.get('actual')}")
    for w in report["warnings"]:
        print(f"[validation_v2] warning: {w}")
    if fail_exit and not report["must_pass_ok"]:
        raise SystemExit(1)
    return report


if __name__ == "__main__":
    main()
