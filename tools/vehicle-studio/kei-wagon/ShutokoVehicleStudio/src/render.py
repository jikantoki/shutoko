"""Render passes: clay / studio white / black / silver / zebra / wireframe,
photo-match 4 angles, close-ups 9, hero + top. One PNG per pass x shot.

Usage:
  blender --background output/PaletteSW_Body_Master.blend \
          --python src/render.py -- [--output-dir DIR] [--passes a,b]
          [--shots PhotoMatch_Side,...] [--engine CYCLES|EEVEE] [--quick]
If no vehicle is in the loaded file, the scene is built first (build.py).
1920x1080 minimum; vehicle fills 75-90 % via cameras._distance_for_fill.
"""
from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from config import CFG, PROJECT_DIR

try:
    import bpy
except Exception:  # pragma: no cover
    bpy = None

# pass name -> (material key for paint parts, material key for everything else
# or None to keep originals)
PASSES = {
    "clay": ("clay", "clay"),
    "studio_white": ("paint_white", None),
    "studio_black": ("paint_black", None),
    "studio_silver": ("paint_silver", None),
    "zebra": ("zebra", "zebra"),
    "wireframe": ("wireframe", "wireframe"),
}
PAINT_MATERIALS = {"Paint_PaletteSilver"}


def _apply_pass(mats, pass_name: str):
    paint_key, other_key = PASSES[pass_name]
    originals = {}
    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.name.startswith(("Studio_", "WheelRef_")):
            continue
        originals[obj.name] = list(obj.data.materials)
        current = obj.data.materials[0].name if obj.data.materials else ""
        if current in PAINT_MATERIALS:
            replacement = mats[paint_key]
        elif other_key is not None:
            replacement = mats[other_key]
        else:
            continue
        if obj.data.materials:
            obj.data.materials[0] = replacement
        else:
            obj.data.materials.append(replacement)
    return originals


def _restore(originals):
    for name, materials in originals.items():
        obj = bpy.data.objects.get(name)
        if obj is None:
            continue
        obj.data.materials.clear()
        for mat in materials:
            obj.data.materials.append(mat)


def _setup_render(engine: str, quick: bool, device: str = "CPU",
                  fmt: str = "PNG"):
    scene = bpy.context.scene
    r = CFG.render
    scene.render.resolution_x = max(r.resolution_x, 1920)
    scene.render.resolution_y = max(r.resolution_y, 1080)
    scene.render.resolution_percentage = 50 if quick else 100
    scene.render.image_settings.file_format = fmt
    if fmt == "JPEG":
        scene.render.image_settings.quality = 88
    scene.render.film_transparent = r.film_transparent
    scene.view_settings.view_transform = r.view_transform
    try:
        scene.view_settings.look = r.look
    except Exception:
        pass
    scene.view_settings.exposure = 0.0
    if engine.upper().startswith("EEVEE") or engine.upper() == "BLENDER_EEVEE_NEXT":
        # Blender 5.3 renamed the enum back to BLENDER_EEVEE (4.x: _NEXT).
        for enum_name in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
            try:
                scene.render.engine = enum_name
                break
            except TypeError:
                continue
        if hasattr(scene, "eevee"):
            if hasattr(scene.eevee, "taa_render_samples"):
                scene.eevee.taa_render_samples = 32 if quick else 128
            if hasattr(scene.eevee, "use_raytracing"):
                scene.eevee.use_raytracing = True
    else:
        scene.render.engine = "CYCLES"
        if device.upper() == "GPU":
            # script-local only: --factory-startup, user prefs untouched
            prefs = bpy.context.preferences.addons["cycles"].preferences
            for dev_type in ("OPTIX", "CUDA"):
                try:
                    prefs.compute_device_type = dev_type
                    prefs.get_devices()
                    gpus = [d for d in prefs.devices
                            if d.type in ("OPTIX", "CUDA")]
                    if gpus:
                        for d in prefs.devices:
                            d.use = d in gpus
                        scene.cycles.device = "GPU"
                        print(f"[render] Cycles GPU {dev_type}: "
                              f"{[d.name for d in gpus]}")
                        break
                except Exception as exc:
                    print(f"[render] GPU {dev_type} unavailable: {exc}")
            else:
                scene.cycles.device = "CPU"
        else:
            scene.cycles.device = "CPU"
        scene.cycles.samples = 16 if quick else r.cycles_samples
        scene.cycles.use_denoising = r.cycles_denoise
        scene.cycles.max_bounces = 6


def render_all(output_dir: str, passes: list[str], shot_names: list[str] | None,
               engine: str, quick: bool, device: str = "CPU",
               fmt: str = "PNG") -> list[str]:
    import cameras
    import materials_preview

    if bpy.data.objects.get("PALETTE_SW_ROOT") is None:
        print("[render] no vehicle in file; building scene first")
        import build
        build.build_scene()
    mats = materials_preview.create_materials()
    _setup_render(engine, quick, device, fmt)
    os.makedirs(output_dir, exist_ok=True)

    shots = cameras.all_shots()
    if shot_names:
        shots = [s for s in shots if s.name in shot_names]
    # Default matrix keeps runtime sane: every pass on the hero shot,
    # studio_silver on photo-match/close-ups/top. Explicit --shots renders
    # those shots in every requested pass.
    jobs: list[tuple[str, str]] = []
    for pass_name in passes:
        for shot in shots:
            if shot_names or shot.name == "Studio_Hero" or pass_name == "studio_silver":
                jobs.append((pass_name, shot.name))

    written = []
    for pass_name, shot_name in jobs:
        camera = bpy.data.objects.get(shot_name)
        if camera is None:
            print(f"[render] WARNING camera {shot_name} missing, skipped")
            continue
        originals = _apply_pass(mats, pass_name)
        try:
            bpy.context.scene.camera = camera
            ext = "jpg" if fmt == "JPEG" else "png"
            path = os.path.join(output_dir, f"{pass_name}__{shot_name}.{ext}")
            bpy.context.scene.render.filepath = path
            bpy.ops.render.render(write_still=True)
            written.append(path)
            print(f"[render] {path}")
        finally:
            _restore(originals)
    return written


def main(argv=None):
    parser = argparse.ArgumentParser(description="Render Palette SW passes")
    parser.add_argument("--output-dir",
                        default=os.path.join(PROJECT_DIR, "output", "renders"))
    parser.add_argument("--passes", default=",".join(PASSES))
    parser.add_argument("--shots", default="",
                        help="comma list; default = hero all passes + "
                             "silver photo-match/close-ups")
    parser.add_argument("--engine", default=CFG.render.engine,
                        choices=["CYCLES", "EEVEE", "BLENDER_EEVEE_NEXT"])
    parser.add_argument("--device", default="CPU", choices=["CPU", "GPU"],
                        help="Cycles device (GPU = OPTIX/CUDA if present)")
    parser.add_argument("--format", default="PNG", choices=["PNG", "JPEG"],
                        help="JPEG for fast review pulls, PNG for final")
    parser.add_argument("--quick", action="store_true",
                        help="50%% resolution, fewer samples (check framing)")
    args = parser.parse_args(argv)
    if bpy is None:
        print("ERROR: run inside Blender", file=sys.stderr)
        return 2
    passes = [p.strip() for p in args.passes.split(",") if p.strip()]
    unknown = [p for p in passes if p not in PASSES]
    if unknown:
        print(f"ERROR: unknown passes {unknown}; choose from {list(PASSES)}",
              file=sys.stderr)
        return 2
    shots = [s.strip() for s in args.shots.split(",") if s.strip()] or None
    written = render_all(os.path.abspath(args.output_dir), passes, shots,
                         args.engine, args.quick, args.device, args.format)
    print(f"[render] wrote {len(written)} images")
    return 0 if written else 1


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    sys.exit(main(argv))
