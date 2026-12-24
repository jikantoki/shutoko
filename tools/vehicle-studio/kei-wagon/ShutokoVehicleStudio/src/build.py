"""Build the Palette SW body prototype from scratch.

Usage (Windows / Linux):
  blender --background --factory-startup --python-exit-code 1 \
          --python src/build.py -- [--output-dir DIR] [--keep-existing]

Outputs (default: ../output):
  PaletteSW_Body_Master.blend     modifiers live, half-model mirrors intact
  PaletteSW_Body_Evaluated.blend  modifiers applied (game/export check)
  PaletteSW_Preview.glb           from the evaluated scene
  PaletteSW_Mounts.json           lamp/grille/plate/mirror outlines+depths
  PaletteSW_Validation.json       dimensions/symmetry/mesh health
Existing outputs are copied to output/checkpoints/<timestamp>/ first, so
manual edits in a previous master are never silently destroyed.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import config
from config import CFG

try:
    import bpy
except Exception:  # pragma: no cover
    bpy = None


# --- mount JSON (pure: outlines come from the part modules) -------------------
def _mount_entry(name, outline, depth_m, note):
    from coordinates import blender_to_three
    centre = [sum(p[i] for p in outline) / len(outline) for i in range(3)]
    lo = [min(p[i] for p in outline) for i in range(3)]
    hi = [max(p[i] for p in outline) for i in range(3)]
    return {
        "name": name,
        "centre_blender": [round(v, 4) for v in centre],
        "centre_three": [round(v, 4) for v in blender_to_three(tuple(centre))],
        "size_blender_xyz": [round(hi[i] - lo[i], 4) for i in range(3)],
        "depth_m": depth_m,
        "outline_blender": [[round(v, 4) for v in p] for p in outline],
        "outline_three": [[round(v, 4) for v in blender_to_three(p)]
                          for p in outline],
        "note": note,
    }


def mounts_data() -> dict:
    import dimensions as dim
    import doors
    import front_bumper as fb
    import rear_bumper as rb
    from coordinates import blender_to_three

    mounts = [
        _mount_entry("Grille_Lower", fb.grille_lower_outline(), 0.072,
                     "real trapezoid opening, honeycomb back + fins at depth"),
        _mount_entry("Grille_Upper", fb.grille_upper_outline(), 0.030,
                     "upper grille + chrome bar across"),
        _mount_entry("Plate_Front", fb.plate_front_outline(), 0.006,
                     "330x165 plate"),
        _mount_entry("Plate_Rear", rb.plate_rear_outline(), 0.006,
                     "330x165 plate on tailgate"),
    ]
    for side, s in ((-1.0, "L"), (1.0, "R")):
        mounts.append(_mount_entry(
            f"Headlight_{s}", fb.headlight_outline(side), 0.060,
            "horizontal wedge, outer end wraps rearward"))
        mounts.append(_mount_entry(
            f"Fog_{s}", fb.fog_outline(side), 0.065, "recessed fog bowl"))
        mounts.append(_mount_entry(
            f"Taillight_{s}", rb.taillight_outline(side), 0.045,
            "tall vertical corner lamp"))
        mounts.append(_mount_entry(
            f"Reflector_{s}", rb.reflector_outline(side), 0.045,
            "recessed reflector bowl in rear bumper"))
        info = doors.mirror_outline(side)
        mounts.append({
            "name": f"Mirror_{s}",
            "centre_blender": list(info["centre"]),
            "centre_three": list(blender_to_three(info["centre"])),
            "size_blender_xyz": list(info["size"]),
            "depth_m": 0.045, "outline_blender": [], "outline_three": [],
            "note": "mirror head box extents (stalk from A-pillar base)",
        })
    return {
        "vehicle": "Suzuki Palette SW (MK21S) prototype",
        "units": "metres",
        "blender_axes": "+X right, -Y forward, +Z up; origin ground/body centre",
        "three_axes": "+X forward, +Y up, +Z right",
        "blender_to_three_matrix": config.BLENDER_TO_THREE_MATRIX,
        "blender_to_three_determinant": -1,
        "conversion_warning": "game axes are left-handed vs Blender; "
                              "hand-converted meshes must flip winding. "
                              "Preview GLB is Blender glTF Y-up, not game axes.",
        "dimensions": {
            "length": CFG.length, "width": CFG.width, "height": CFG.height,
            "wheelbase": CFG.wheelbase,
            "front_axle_y_blender": dim.FRONT_AXLE_Y,
            "rear_axle_y_blender": dim.REAR_AXLE_Y,
            "tyre_outer_diameter": CFG.tyre_outer_diameter,
        },
        "wheel_anchors": {
            name: {"blender": list(pos),
                   "three": list(blender_to_three(pos))}
            for name, pos in dim.wheel_positions().items()
        },
        "mounts": mounts,
    }


# --- scene assembly --------------------------------------------------------------
def _clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in list(bpy.data.collections):
        bpy.data.collections.remove(coll)
    for block in (bpy.data.meshes, bpy.data.cameras, bpy.data.lights):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def _reference_wheels(collection, parent, mats):
    """Tyre/rim reference solids at the anchors (arch clearance check).
    In REFERENCE collection; included in preview GLB, excluded from the
    body bounding-box validation."""
    import dimensions as dim
    from mesh_utils import create_mesh_object, lathe_x

    radius = CFG.tyre_outer_diameter / 2.0
    half_w = CFG.tyre_width / 2.0
    rim_r = CFG.rim_diameter / 2.0
    objs = []
    for name, pos in dim.wheel_positions().items():
        side = 1.0 if pos[0] > 0 else -1.0
        tyre_profile = [(-half_w, rim_r), (-half_w, radius - 0.035),
                        (-half_w + 0.022, radius - 0.006), (0.0, radius),
                        (half_w - 0.022, radius - 0.006),
                        (half_w, radius - 0.035), (half_w, rim_r)]
        verts, faces = lathe_x([(side * x, r) for (x, r) in tyre_profile], 40)
        tyre = create_mesh_object(
            f"WheelRef_{name.split('_')[1]}_Tyre", verts, faces,
            collection, parent, material=mats["tyre"], subdiv=1, bevel=None)
        tyre.location = pos
        rim_profile = [(-0.055, rim_r), (0.048, rim_r), (0.062, rim_r - 0.025),
                       (0.062, 0.075), (0.045, 0.055), (-0.040, 0.055)]
        verts, faces = lathe_x([(side * x, r) for (x, r) in rim_profile], 28)
        rim = create_mesh_object(
            f"WheelRef_{name.split('_')[1]}_Rim", verts, faces,
            collection, parent, material=mats["rim"], subdiv=1, bevel=0.002)
        rim.location = pos
        objs += [tyre, rim]
    return objs


def build_scene():
    """Assemble the whole vehicle. Returns (root, collections, mats)."""
    if bpy is None:
        raise RuntimeError("build_scene requires Blender (bpy)")
    import body_shell
    import cameras
    import doors
    import fenders
    import front_bumper
    import hood
    import lighting
    import materials_preview
    import panel_gaps
    import pillars
    import rear_bumper
    import roof
    import sliding_rails
    import tailgate
    import wheel_arch
    import windows
    from mesh_utils import ensure_collection, make_empty

    problems = CFG.validate()
    if problems:
        raise ValueError("config invalid: " + "; ".join(problems))

    _clear_scene()
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.render.engine = CFG.render.engine
    scene.render.resolution_x = CFG.render.resolution_x
    scene.render.resolution_y = CFG.render.resolution_y
    scene.render.resolution_percentage = CFG.render.resolution_percentage
    scene.view_settings.view_transform = CFG.render.view_transform
    try:
        scene.view_settings.look = CFG.render.look
    except Exception:
        pass

    mats = materials_preview.create_materials()
    root = make_empty(config.ROOT_NAME, (0.0, 0.0, 0.0),
                      scene.collection, display="PLAIN_AXES", size=0.35)
    colls = {key: ensure_collection(name)
             for key, name in config.COLLECTIONS.items()}

    body, glass = colls["body"], colls["glass"]
    mounts = colls["mounts"]
    # 工程A/B silhouette + surfaces
    body_shell.build(body, root, mats)
    roof.build(body, root, mats)
    hood.build(body, root, mats)
    fenders.build(body, root, mats)
    # 工程C/D front bumper openings + lamps
    front_bumper.build_bumper(body, root, mats)
    front_bumper.build_mounts(mounts, root, mats)
    # 工程E wheel houses
    wheel_arch.build(body, root, mats)
    # 工程F doors + sliding rails (mirrors go to MOUNTS)
    doors.build(body, root, mats, mount_collection=mounts)
    sliding_rails.build(body, root, mats)
    panel_gaps.build(body, root, mats)
    # 工程G rear bumper + tailgate + tail lamps
    rear_bumper.build_bumper(body, root, mats)
    rear_bumper.build_mounts(mounts, root, mats)
    tailgate.build(body, root, mats)
    # 工程H glass + pillars
    windows.build(glass, root, mats)
    pillars.build(body, root, mats)
    # wheel anchors + reference tyres
    import dimensions as dim
    for name, pos in dim.wheel_positions().items():
        make_empty(name, pos, colls["wheel_anchors"], root,
                   display="CIRCLE", size=CFG.tyre_outer_diameter / 2.0)
    _reference_wheels(colls["reference"], root, mats)
    # studio
    cameras.create_cameras(colls["studio"], root)
    lighting.create_lighting(colls["studio"], root, mats["ground"])
    if "Studio_Hero" in bpy.data.objects:
        scene.camera = bpy.data.objects["Studio_Hero"]
    return root, colls, mats


def _checkpoint(output_dir: str) -> str | None:
    existing = [os.path.join(output_dir, name) for name in
                (config.MASTER_BLEND, config.EVALUATED_BLEND,
                 config.PREVIEW_GLB, config.MOUNTS_JSON,
                 config.VALIDATION_JSON)]
    existing = [p for p in existing if os.path.exists(p)]
    if not existing:
        return None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest = os.path.join(output_dir, "checkpoints", stamp)
    os.makedirs(dest, exist_ok=True)
    for path in existing:
        shutil.copy2(path, os.path.join(dest, os.path.basename(path)))
    print(f"[build] checkpointed {len(existing)} existing outputs -> {dest}")
    return dest


def _apply_modifiers_and_export(glb_path: str):
    """Replace every mesh with its evaluated form, then export GLB of the
    vehicle collections (studio excluded)."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or obj.name.startswith("Studio_"):
            continue
        evaluated = obj.evaluated_get(depsgraph)
        new_mesh = bpy.data.meshes.new_from_object(evaluated, depsgraph=depsgraph)
        old_mesh = obj.data
        obj.data = new_mesh
        obj.modifiers.clear()
        if old_mesh.users == 0:
            bpy.data.meshes.remove(old_mesh)
    bpy.ops.object.select_all(action="DESELECT")
    export_colls = {config.COLLECTIONS[k]
                    for k in ("body", "glass", "mounts", "reference")}
    for obj in bpy.data.objects:
        if obj.type == "MESH" and any(c.name in export_colls
                                      for c in obj.users_collection):
            obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=glb_path, export_format="GLB",
                              use_selection=True, export_apply=True,
                              export_yup=True)
    print(f"[build] exported {glb_path}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build Palette SW prototype")
    parser.add_argument("--output-dir", default=config.DEFAULT_OUTPUT_DIR)
    parser.add_argument("--keep-existing", action="store_true",
                        help="abort instead of checkpoint+overwrite")
    args = parser.parse_args(argv)

    if bpy is None:
        print("ERROR: run inside Blender, e.g. blender --background "
              "--factory-startup --python src/build.py", file=sys.stderr)
        return 2
    output_dir = os.path.abspath(args.output_dir)
    os.makedirs(output_dir, exist_ok=True)
    master_path = os.path.join(output_dir, config.MASTER_BLEND)
    if args.keep_existing and os.path.exists(master_path):
        print(f"ERROR: {master_path} exists and --keep-existing was given",
              file=sys.stderr)
        return 3
    _checkpoint(output_dir)

    build_scene()

    import validation
    report = validation.validate_scene()
    with open(os.path.join(output_dir, config.VALIDATION_JSON),
              "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2, ensure_ascii=False)
    with open(os.path.join(output_dir, config.MOUNTS_JSON),
              "w", encoding="utf-8") as fh:
        json.dump(mounts_data(), fh, indent=2, ensure_ascii=False)
    print(f"[build] validation all_checks_ok={report['all_checks_ok']} "
          f"overall={report['overall_bbox_evaluated']}")

    bpy.ops.wm.save_as_mainfile(filepath=master_path)
    print(f"[build] saved master (modifiers live) -> {master_path}")

    _apply_modifiers_and_export(os.path.join(output_dir, config.PREVIEW_GLB))
    evaluated_path = os.path.join(output_dir, config.EVALUATED_BLEND)
    bpy.ops.wm.save_as_mainfile(filepath=evaluated_path)
    print(f"[build] saved evaluated -> {evaluated_path}")
    return 0


if __name__ == "__main__":
    # Blender passes its own args; ours follow "--".
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    sys.exit(main(argv))
