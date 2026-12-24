"""Mode-switching verification renderer for the Palette SW v2 body.

Opens an existing .blend (build output) and renders it under 13 surface
modes x 36 camera presets (cameras_v2.py) in a fixed studio, without
modifying or saving the source file.  Material overrides are applied
through object-linked material slots and restored after every shot.

Usage:
  blender --background output/PaletteSW_Body_Master_v2.blend \
      --python src/render_v2.py -- \
      --mode neutral_clay --out output/renders_v2 \
      [--views all|overall|photo|closeup|detail|name,...] \
      [--res 1920x1080] [--engine EEVEE|CYCLES] [--samples N] [--gpu] \
      [--camera-json cameras.json] [--exposure EV] [--fit preset|auto]

Modes (13):
  neutral_clay  uniform mid grey (linear ~0.22, metallic 0, rough 0.35),
                glass included -- shape/shading check
  dark_clay     uniform dark grey -- highlight-flow check
  semi_clay     body mid grey; glass / openings / lamps dark grey
  white_paint / black_paint / silver_paint
                paint-class slots recoloured, other materials kept
                (class fallbacks fill in missing materials)
  zebra         mirror-like paint reflecting a black/white stripe
                environment (emissive stripe panels + striped world),
                so stripes on the body are real reflections
  matcap        camera-space normal pseudo-matcap (procedural gradient)
  wireframe     dark faces + light wire overlay (shader node)
  normal        world-space normal RGB (emission, Standard transform)
  ao            ambient-occlusion shader, greyscale
  panel_id      flat per-object colour + legend in the JSON report
  silhouette    white mask on transparent background

Studio: dark grey world/floor, large key area light, vertical side strip
lights, long roof light, rear rim light, real contact shadows, depth of
field and motion blur off.  AgX (when available) + exposure guard against
blown whites / crushed blacks; data modes (normal/panel_id/silhouette/
matcap) use the Standard transform so colours stay literal.

Compatibility: Blender 4.2 LTS (local) and 5.3 (ENOMAIN).  The EEVEE
engine enum is probed (BLENDER_EEVEE_NEXT vs BLENDER_EEVEE), AgX and
look names are probed, and every version-sensitive property is guarded.

Each run writes {mode}__{view}.png plus render_report_{mode}.json with
settings, resolved cameras, per-image luminance statistics (approximate
subject-mask highlight-clip / shadow-crush rates) and the panel legend.

Pure-logic parts (mode table, name classification, panel colours,
luminance stats, CLI parsing) import without bpy for unit tests.
"""
from __future__ import annotations

import argparse
import colorsys
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cameras_v2

try:
    import bpy
    from mathutils import Vector
except Exception:  # pragma: no cover - plain-python test import
    bpy = None
    Vector = None

# --- modes ------------------------------------------------------------------
# kind: uniform | semi | paint | zebra | shader | panel | silhouette
MODES = {
    "neutral_clay": {"kind": "uniform", "note": "中間グレー統一（ガラス含む）"},
    "dark_clay": {"kind": "uniform", "note": "濃グレー統一"},
    "semi_clay": {"kind": "semi", "note": "ボディ中間グレー/ガラス・開口・ランプ濃グレー"},
    "white_paint": {"kind": "paint", "paint": "paint_white", "note": "白塗装"},
    "black_paint": {"kind": "paint", "paint": "paint_black", "note": "黒塗装"},
    "silver_paint": {"kind": "paint", "paint": "paint_silver", "note": "銀塗装"},
    "zebra": {"kind": "zebra", "note": "ゼブラ反射（環境ストライプの実反射）"},
    "matcap": {"kind": "shader", "shader": "matcap", "note": "法線ベース疑似マットキャップ"},
    "wireframe": {"kind": "shader", "shader": "wireframe", "note": "ワイヤーフレーム重畳"},
    "normal": {"kind": "shader", "shader": "normal", "note": "ワールド法線RGB"},
    "ao": {"kind": "shader", "shader": "ao", "note": "アンビエントオクルージョン"},
    "panel_id": {"kind": "panel", "note": "オブジェクト別色分け＋凡例JSON"},
    "silhouette": {"kind": "silhouette", "note": "白マスク/透明背景"},
}
MODE_NAMES = tuple(MODES)
# modes whose colours must stay literal (no AgX filmic curve)
DATA_MODES = {"normal", "panel_id", "silhouette", "matcap"}

# linear-RGB base colours / roughness / metallic for the clay family
CLAY_NEUTRAL = {"base": (0.22, 0.22, 0.22), "roughness": 0.35, "metallic": 0.0}
CLAY_DARK = {"base": (0.045, 0.045, 0.048), "roughness": 0.35, "metallic": 0.0}
CLAY_SEMI_DARK = {"base": (0.03, 0.03, 0.033), "roughness": 0.22, "metallic": 0.0}
CLAY_SEMI_MID = {"base": (0.10, 0.10, 0.105), "roughness": 0.45, "metallic": 0.0}

PAINTS = {
    "paint_white": {"base": (0.85, 0.85, 0.86), "roughness": 0.30,
                    "metallic": 0.0, "coat": 0.6},
    "paint_black": {"base": (0.012, 0.012, 0.014), "roughness": 0.26,
                     "metallic": 0.0, "coat": 0.8},
    "paint_silver": {"base": (0.42, 0.44, 0.47), "roughness": 0.34,
                     "metallic": 0.55, "coat": 0.4},
}

# fallback materials by part class, used in paint modes when an object has
# no material of its own (or a slot is empty)
CLASS_FALLBACK = {
    "glass": {"base": (0.020, 0.030, 0.040), "roughness": 0.08, "metallic": 0.0},
    "lamp": {"base": (0.55, 0.60, 0.66), "roughness": 0.12, "metallic": 0.1},
    "tail_lamp": {"base": (0.35, 0.015, 0.020), "roughness": 0.12, "metallic": 0.0},
    "opening": {"base": (0.008, 0.008, 0.009), "roughness": 0.85, "metallic": 0.0},
    "trim": {"base": (0.018, 0.018, 0.020), "roughness": 0.60, "metallic": 0.0},
    "tyre": {"base": (0.012, 0.012, 0.013), "roughness": 0.94, "metallic": 0.0},
    "rim": {"base": (0.45, 0.47, 0.50), "roughness": 0.35, "metallic": 0.85},
    "chrome": {"base": (0.85, 0.87, 0.90), "roughness": 0.08, "metallic": 1.0},
    "plate": {"base": (0.90, 0.90, 0.89), "roughness": 0.45, "metallic": 0.0},
    "other": {"base": (0.22, 0.22, 0.22), "roughness": 0.50, "metallic": 0.0},
}

# --- part classification (pure logic) ---------------------------------------
# Material name wins over object name; both are matched case-insensitively
# against ordered patterns.  Expected v2 names: Paint / Glass / GlassDark /
# Chrome / BlackPlastic / Tyre / RimSilver / RimBlack / LampLens / TailLens /
# GrilleDark / PlateWhite, objects Body_Main / Roof / Hood / Door_* /
# Bumper_* / Tailgate / Windshield / Glass_* / RearGlass / Headlight_* /
# Taillight_* / Grille_* / Fog_* / Mirror_* / Wheel_* ...

_MATERIAL_PATTERNS = [
    ("tail_lamp", r"tail.*lens|taillight|tail_lamp|reflector"),
    ("lamp", r"lamp.*lens|headlight|headlamp|fog.*lens|lamp"),
    ("glass", r"glass|windshield|windscreen"),
    ("opening", r"grille|intake|vent|mesh_dark|honeycomb|interior|gap|arch_inner|tub"),
    ("tyre", r"tyre|tire|rubber"),
    ("rim", r"rim|wheel.*metal|alloy"),
    ("chrome", r"chrome|stainless"),
    ("plate", r"plate"),
    ("trim", r"blackplastic|black_plastic|trim|plastic|matte_black"),
    ("paint", r"paint|bodycolou?r|clearcoat"),
]

_OBJECT_PATTERNS = [
    ("tail_lamp", r"taillight|tail_lamp|reflector"),
    ("lamp", r"headlight|headlamp|fog|indicator|turnsignal"),
    ("glass", r"windshield|rearglass|glass|quarterglass"),
    ("opening", r"grille|intake|vent|interior|gap_|wheelarch|arch_|tub"),
    ("tyre", r"tyre|tire"),
    ("rim", r"rim"),
    ("chrome", r"chrome"),
    ("plate", r"plate"),
    ("trim", r"trim|skirt|step|rail|handle|wiper|antenna|moulding|molding"),
    ("paint", r"body|roof|hood|door|bumper|tailgate|fender|pillar|spoiler|"
              r"mirror|panel|quarter|bonnet|hatch"),
    ("tyre", r"wheel"),   # whole-wheel object with no finer split
]


def classify(material_name: str | None, object_name: str = "") -> str:
    """Part class for a material slot: paint/glass/lamp/tail_lamp/opening/
    trim/tyre/rim/chrome/plate/other."""
    for name, patterns in ((material_name, _MATERIAL_PATTERNS),
                           (object_name, _OBJECT_PATTERNS)):
        if not name:
            continue
        lowered = name.lower()
        # strip Blender's .001 duplicate suffix before matching
        lowered = re.sub(r"\.\d{3}$", "", lowered)
        for cls, pattern in patterns:
            if re.search(pattern, lowered):
                return cls
    return "other"


def semi_clay_material_key(cls: str) -> str:
    if cls == "paint":
        return "clay_neutral"
    if cls in ("glass", "opening", "lamp", "tail_lamp", "tyre", "trim"):
        return "clay_semi_dark"
    return "clay_semi_mid"     # chrome / rim / plate / other


def panel_color(index: int) -> tuple[float, float, float]:
    """Deterministic, well-separated flat colour for panel_id mode.
    Golden-ratio hue walk with alternating value bands; sRGB values used
    as emission colour under the Standard transform."""
    hue = (index * 0.6180339887498949) % 1.0
    sat = 0.72 if index % 3 else 0.95
    val = (0.95, 0.72, 0.55)[index % 3]
    return colorsys.hsv_to_rgb(hue, sat, val)


def srgb_to_linear(color):
    """sRGB -> linear so an emission colour renders back to the same
    sRGB value in the PNG (panel legend hex matches the image)."""
    return tuple(c / 12.92 if c <= 0.04045
                 else ((c + 0.055) / 1.055) ** 2.4 for c in color)


def panel_color_hex(index: int) -> str:
    r, g, b = panel_color(index)
    return "#{:02X}{:02X}{:02X}".format(round(r * 255), round(g * 255),
                                        round(b * 255))


# --- luminance statistics (pure logic) --------------------------------------

def luminance_stats(pixels, width: int, height: int) -> dict:
    """Stats over an RGBA float pixel sequence (Blender image.pixels order,
    bottom row first).  The subject mask is approximated as pixels that
    differ from the corner background colour (or alpha > 0.5 when the
    render has transparency); floor pixels inside the mask are a known
    approximation, hence 'approx' in the key names."""
    n = width * height
    if n == 0 or len(pixels) < n * 4:
        return {"pixels": 0}
    corners = []
    for cx, cy in ((2, 2), (width - 3, 2), (2, height - 3),
                   (width - 3, height - 3)):
        i = (max(cy, 0) * width + max(cx, 0)) * 4
        corners.append(tuple(pixels[i:i + 4]))
    bg = tuple(sorted(c[ch] for c in corners)[len(corners) // 2]
               for ch in range(3))
    has_alpha = any(pixels[i + 3] < 0.999 for i in range(0, n * 4, 4 * 997))
    lums: list[float] = []
    mask_lums: list[float] = []
    for i in range(0, n * 4, 4):
        r, g, b, a = pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]
        lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
        lums.append(lum)
        if has_alpha:
            inside = a > 0.5
        else:
            inside = (abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])) > 0.09
        if inside:
            mask_lums.append(lum)

    def summarise(values):
        if not values:
            return {"count": 0}
        ordered = sorted(values)
        m = len(ordered)
        return {
            "count": m,
            "mean": round(sum(ordered) / m, 4),
            "p05": round(ordered[int(0.05 * (m - 1))], 4),
            "p50": round(ordered[int(0.50 * (m - 1))], 4),
            "p95": round(ordered[int(0.95 * (m - 1))], 4),
            "highlight_clip_rate": round(
                sum(1 for v in ordered if v >= 0.98) / m, 5),
            "shadow_crush_rate": round(
                sum(1 for v in ordered if v <= 0.02) / m, 5),
        }

    return {
        "pixels": n,
        "background_rgb": [round(v, 4) for v in bg],
        "frame": summarise(lums),
        "approx_subject": summarise(mask_lums),
        "approx_subject_fraction": round(len(mask_lums) / n, 4),
    }


# --- CLI helpers (pure logic) -----------------------------------------------

def parse_resolution(text: str) -> tuple[int, int]:
    match = re.fullmatch(r"(\d+)\s*[xX]\s*(\d+)", text.strip())
    if not match:
        raise ValueError(f"--res must look like 1920x1080, got {text!r}")
    w, h = int(match.group(1)), int(match.group(2))
    if w < 16 or h < 16:
        raise ValueError(f"--res too small: {text!r}")
    return w, h


def parse_modes(text: str) -> list[str]:
    modes = [m.strip() for m in text.split(",") if m.strip()]
    unknown = [m for m in modes if m not in MODES]
    if unknown or not modes:
        raise ValueError(f"unknown mode(s) {unknown}; choose from "
                         f"{', '.join(MODE_NAMES)}")
    return modes


# EEVEE enum was BLENDER_EEVEE_NEXT in 4.x and renamed back to
# BLENDER_EEVEE in 5.x; probe in this order, first accepted wins.
EEVEE_ENUM_CANDIDATES = ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE")
VIEW_TRANSFORM_CANDIDATES = ("AgX", "Filmic", "Standard")
LOOK_CANDIDATES = ("AgX - Medium High Contrast", "AgX - Base Contrast",
                   "Medium Contrast", "None")

STUDIO_PREFIX = "RV2_"
# pre-existing studio/reference objects from the build are hidden so the
# verification studio is identical regardless of the source file
HIDE_PREFIXES = ("Studio_", "Light_", "WheelRef_", "Camera", STUDIO_PREFIX)

# --- Blender side -----------------------------------------------------------
# Everything below requires bpy and is only called from main() inside
# Blender.  The source .blend is never saved.

def _principled_material(name, spec):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    base = spec["base"]
    bsdf.inputs["Base Color"].default_value = (*base, 1.0)
    bsdf.inputs["Roughness"].default_value = spec.get("roughness", 0.4)
    bsdf.inputs["Metallic"].default_value = spec.get("metallic", 0.0)
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.5
    coat = spec.get("coat", 0.0)
    if coat and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        if "Coat Roughness" in bsdf.inputs:
            bsdf.inputs["Coat Roughness"].default_value = 0.08
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def _emission_material(name, color, strength=1.0):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    emit.inputs["Color"].default_value = (*color, 1.0)
    emit.inputs["Strength"].default_value = strength
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def _shader_material(name, build_fn):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    build_fn(nt, out)
    return mat


def _build_normal(nt, out):
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    scale = nt.nodes.new("ShaderNodeVectorMath")
    scale.operation = "SCALE"
    scale.inputs["Scale"].default_value = 0.5
    add = nt.nodes.new("ShaderNodeVectorMath")
    add.operation = "ADD"
    add.inputs[1].default_value = (0.5, 0.5, 0.5)
    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(geo.outputs["Normal"], scale.inputs[0])
    nt.links.new(scale.outputs["Vector"], add.inputs[0])
    nt.links.new(add.outputs["Vector"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])


def _build_matcap(nt, out):
    """Camera-space normal -> radial procedural matcap gradient.
    Centre (facing camera) is bright warm grey, grazing angles fall to a
    dark blue-grey rim, so curvature reads without any texture file."""
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    xform = nt.nodes.new("ShaderNodeVectorTransform")
    xform.vector_type = "NORMAL"
    xform.convert_from = "WORLD"
    xform.convert_to = "CAMERA"
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    # r2 = nx^2 + ny^2  (0 at centre, 1 at silhouette edge)
    sq_x = nt.nodes.new("ShaderNodeMath"); sq_x.operation = "MULTIPLY"
    sq_y = nt.nodes.new("ShaderNodeMath"); sq_y.operation = "MULTIPLY"
    r2 = nt.nodes.new("ShaderNodeMath"); r2.operation = "ADD"
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.92, 0.90, 0.86, 1.0)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = (0.05, 0.07, 0.11, 1.0)
    mid = ramp.color_ramp.elements.new(0.45)
    mid.color = (0.42, 0.46, 0.52, 1.0)
    # slight directional shading from nx so left/right curvature differs
    shade = nt.nodes.new("ShaderNodeMath")
    shade.operation = "MULTIPLY_ADD"
    shade.inputs[1].default_value = 0.18
    shade.inputs[2].default_value = 1.0
    mix = nt.nodes.new("ShaderNodeVectorMath")
    mix.operation = "SCALE"
    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(geo.outputs["Normal"], xform.inputs["Vector"])
    nt.links.new(xform.outputs["Vector"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["X"], sq_x.inputs[0])
    nt.links.new(sep.outputs["X"], sq_x.inputs[1])
    nt.links.new(sep.outputs["Y"], sq_y.inputs[0])
    nt.links.new(sep.outputs["Y"], sq_y.inputs[1])
    nt.links.new(sq_x.outputs[0], r2.inputs[0])
    nt.links.new(sq_y.outputs[0], r2.inputs[1])
    nt.links.new(r2.outputs[0], ramp.inputs["Fac"])
    nt.links.new(sep.outputs["X"], shade.inputs[0])
    nt.links.new(ramp.outputs["Color"], mix.inputs[0])
    nt.links.new(shade.outputs[0], mix.inputs["Scale"])
    nt.links.new(mix.outputs["Vector"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])


def _build_wireframe(nt, out):
    wire = nt.nodes.new("ShaderNodeWireframe")
    wire.inputs["Size"].default_value = 0.0015
    face = nt.nodes.new("ShaderNodeBsdfPrincipled")
    face.inputs["Base Color"].default_value = (0.10, 0.10, 0.11, 1.0)
    face.inputs["Roughness"].default_value = 0.8
    line = nt.nodes.new("ShaderNodeEmission")
    line.inputs["Color"].default_value = (0.9, 0.95, 1.0, 1.0)
    line.inputs["Strength"].default_value = 1.2
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(wire.outputs["Fac"], mix.inputs["Fac"])
    nt.links.new(face.outputs["BSDF"], mix.inputs[1])
    nt.links.new(line.outputs["Emission"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])


def _build_ao(nt, out):
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    if "Distance" in ao.inputs:
        ao.inputs["Distance"].default_value = 1.2
    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(ao.outputs["Color"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])


def _build_zebra_surface(nt, out):
    """Near-mirror surface: stripes seen on the body come from reflecting
    the stripe environment, not from a painted texture."""
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    bsdf.inputs["Metallic"].default_value = 1.0
    bsdf.inputs["Roughness"].default_value = 0.06
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])


_SHADER_BUILDERS = {
    "normal": _build_normal,
    "matcap": _build_matcap,
    "wireframe": _build_wireframe,
    "ao": _build_ao,
    "zebra": _build_zebra_surface,
}


def create_mode_materials() -> dict:
    mats = {
        "clay_neutral": _principled_material("RV2_ClayNeutral", CLAY_NEUTRAL),
        "clay_dark": _principled_material("RV2_ClayDark", CLAY_DARK),
        "clay_semi_dark": _principled_material("RV2_ClaySemiDark",
                                               CLAY_SEMI_DARK),
        "clay_semi_mid": _principled_material("RV2_ClaySemiMid",
                                              CLAY_SEMI_MID),
        "silhouette": _emission_material("RV2_Silhouette", (1.0, 1.0, 1.0)),
        "floor": _principled_material(
            "RV2_Floor", {"base": (0.055, 0.055, 0.060), "roughness": 0.92}),
    }
    for key, spec in PAINTS.items():
        mats[key] = _principled_material(f"RV2_{key}", spec)
    for cls, spec in CLASS_FALLBACK.items():
        mats[f"fallback_{cls}"] = _principled_material(
            f"RV2_Fallback_{cls}", spec)
    for key, builder in _SHADER_BUILDERS.items():
        mats[key] = _shader_material(f"RV2_{key}", builder)
    return mats


def vehicle_objects() -> list:
    """Mesh objects that belong to the vehicle (not studio/reference)."""
    result = []
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        if obj.name.startswith(HIDE_PREFIXES):
            continue
        result.append(obj)
    return sorted(result, key=lambda o: o.name)


def subject_bbox(objects):
    """World-space (center, size) of the vehicle objects, evaluated
    bound boxes (modifiers approximated by bound_box corners)."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mins = [math.inf] * 3
    maxs = [-math.inf] * 3
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        for corner in evaluated.bound_box:
            world = evaluated.matrix_world @ Vector(corner)
            for i in range(3):
                mins[i] = min(mins[i], world[i])
                maxs[i] = max(maxs[i], world[i])
    if math.inf in mins:
        return cameras_v2.SUBJECT_CENTER, cameras_v2.SUBJECT_SIZE
    center = tuple((mins[i] + maxs[i]) / 2.0 for i in range(3))
    size = tuple(max(maxs[i] - mins[i], 0.01) for i in range(3))
    return center, size


# --- material override apply / restore --------------------------------------

def _snapshot_slots(objects):
    snapshot = {}
    for obj in objects:
        snapshot[obj.name] = {
            "data_materials": list(obj.data.materials),
            "slots": [(slot.link, slot.material)
                      for slot in obj.material_slots],
        }
    return snapshot


def _restore_slots(objects, snapshot):
    for obj in objects:
        saved = snapshot.get(obj.name)
        if saved is None:
            continue
        # restore data-level materials first (slot count follows data)
        obj.data.materials.clear()
        for mat in saved["data_materials"]:
            obj.data.materials.append(mat)
        for slot, (link, mat) in zip(obj.material_slots, saved["slots"]):
            slot.link = link
            if link == "OBJECT":
                slot.material = mat


def _set_object_material(obj, slot_materials):
    """Assign per-slot materials through object-linked slots so shared
    mesh data is never mutated.  Adds a placeholder data slot only when
    the mesh has none at all (restored afterwards)."""
    if not obj.material_slots:
        obj.data.materials.append(None)
    for index, slot in enumerate(obj.material_slots):
        material = slot_materials[min(index, len(slot_materials) - 1)]
        slot.link = "OBJECT"
        slot.material = material


def apply_mode(mode: str, objects, mats) -> dict:
    """Apply a mode's materials; returns the panel legend (panel_id only).
    Caller must snapshot before and restore after."""
    kind = MODES[mode]["kind"]
    legend = {}
    for index, obj in enumerate(objects):
        slot_classes = []
        for slot in obj.material_slots:
            mat_name = slot.material.name if slot.material else None
            slot_classes.append(classify(mat_name, obj.name))
        if not slot_classes:
            slot_classes = [classify(None, obj.name)]

        if kind == "uniform":
            key = "clay_neutral" if mode == "neutral_clay" else "clay_dark"
            chosen = [mats[key]] * len(slot_classes)
        elif kind == "semi":
            chosen = [mats[semi_clay_material_key(cls)]
                      for cls in slot_classes]
        elif kind == "paint":
            paint = mats[MODES[mode]["paint"]]
            chosen = []
            for slot, cls in zip(obj.material_slots, slot_classes):
                if cls == "paint":
                    chosen.append(paint)
                elif slot.material is not None:
                    chosen.append(slot.material)      # keep original
                else:
                    chosen.append(mats[f"fallback_{cls}"])
            if not obj.material_slots:
                cls = slot_classes[0]
                chosen = [paint if cls == "paint"
                          else mats[f"fallback_{cls}"]]
        elif kind == "zebra":
            chosen = [mats["zebra"]] * len(slot_classes)
        elif kind == "shader":
            chosen = [mats[MODES[mode]["shader"]]] * len(slot_classes)
        elif kind == "panel":
            color = srgb_to_linear(panel_color(index))
            mat = _emission_material(f"RV2_Panel_{index:03d}", color)
            chosen = [mat] * len(slot_classes)
            legend[obj.name] = panel_color_hex(index)
        elif kind == "silhouette":
            chosen = [mats["silhouette"]] * len(slot_classes)
        else:  # pragma: no cover
            raise ValueError(mode)
        _set_object_material(obj, chosen)
    return legend


# --- studio -----------------------------------------------------------------

def _area_light(name, location, target, energy, size_x, size_y,
                color=(1.0, 1.0, 1.0)):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.shape = "RECTANGLE"
    data.size = size_x
    data.size_y = size_y
    data.color = color
    if hasattr(data, "use_shadow"):
        data.use_shadow = True
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    direction = Vector(target) - Vector(location)
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _set_world(mode: str):
    world = bpy.data.worlds.get("RV2_World") or bpy.data.worlds.new("RV2_World")
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    if mode == "zebra":
        # striped environment: direction-based bands the mirror paint
        # reflects (plus the emissive stripe panels in the scene)
        coord = nt.nodes.new("ShaderNodeTexCoord")
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = (1.0, 1.0, 6.0)
        wave = nt.nodes.new("ShaderNodeTexWave")
        wave.wave_type = "BANDS"
        wave.bands_direction = "Z"
        wave.wave_profile = "SIN"
        wave.inputs["Scale"].default_value = 3.0
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.interpolation = "CONSTANT"
        ramp.color_ramp.elements[0].position = 0.5
        ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
        ramp.color_ramp.elements[1].position = 0.5
        ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
        bg.inputs["Strength"].default_value = 1.6
        nt.links.new(coord.outputs["Normal"], mapping.inputs["Vector"])
        nt.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])
        nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
        # camera rays see the plain dark studio; only reflection rays
        # see the stripes
        dark = nt.nodes.new("ShaderNodeBackground")
        dark.inputs["Color"].default_value = (0.045, 0.047, 0.052, 1.0)
        dark.inputs["Strength"].default_value = 1.0
        light_path = nt.nodes.new("ShaderNodeLightPath")
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(light_path.outputs["Is Camera Ray"],
                      mix.inputs["Fac"])
        nt.links.new(bg.outputs["Background"], mix.inputs[1])
        nt.links.new(dark.outputs["Background"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
        bpy.context.scene.world = world
        return
    else:
        bg.inputs["Color"].default_value = (0.045, 0.047, 0.052, 1.0)
        bg.inputs["Strength"].default_value = 1.0
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    bpy.context.scene.world = world


def _zebra_panels():
    """Alternating black/white emissive panels around the car.  Invisible
    to the camera, visible to glossy rays, so the body reflects real
    stripes (Cycles; EEVEE raytracing picks them up partially and the
    striped world covers the rest)."""
    panels = []
    white = _emission_material("RV2_ZebraPanelWhite", (1.0, 1.0, 1.0), 6.0)
    black = _emission_material("RV2_ZebraPanelBlack", (0.0, 0.0, 0.0), 0.0)
    count = 24
    radius = 9.0
    for i in range(count):
        angle = 2.0 * math.pi * i / count
        bpy.ops.mesh.primitive_plane_add(
            size=1.0,
            location=(radius * math.sin(angle), -radius * math.cos(angle),
                      3.0))
        panel = bpy.context.active_object
        panel.name = f"{STUDIO_PREFIX}ZebraPanel_{i:02d}"
        panel.scale = (1.25, 3.2, 1.0)
        panel.rotation_euler = (math.radians(90.0), 0.0, -angle)
        panel.data.materials.append(white if i % 2 == 0 else black)
        panel.visible_camera = False
        panel.visible_diffuse = False
        panel.visible_glossy = True
        panel.visible_shadow = False
        panels.append(panel)
    # overhead striped ceiling for roof/hood reflections
    for i in range(9):
        bpy.ops.mesh.primitive_plane_add(
            size=1.0, location=(0.0, -6.4 + i * 1.6, 7.5))
        panel = bpy.context.active_object
        panel.name = f"{STUDIO_PREFIX}ZebraCeiling_{i:02d}"
        panel.scale = (7.0, 0.8, 1.0)
        panel.rotation_euler = (math.radians(180.0), 0.0, 0.0)
        panel.data.materials.append(white if i % 2 == 0 else black)
        panel.visible_camera = False
        panel.visible_diffuse = False
        panel.visible_glossy = True
        panel.visible_shadow = False
        panels.append(panel)
    return panels


def build_studio(mats, mode: str):
    """Create the RV2 studio for one mode; returns created objects.
    Pre-existing studio/camera/light objects are hidden, not deleted."""
    scene = bpy.context.scene
    for obj in bpy.data.objects:
        if obj.name.startswith(STUDIO_PREFIX):
            continue
        if (obj.type in ("CAMERA", "LIGHT")
                or obj.name.startswith(HIDE_PREFIXES)):
            obj.hide_render = True
    _set_world(mode)

    created = []
    # floor: big matte disc, receives the contact shadow
    bpy.ops.mesh.primitive_circle_add(vertices=64, radius=40.0,
                                      fill_type="NGON", location=(0, 0, 0))
    floor = bpy.context.active_object
    floor.name = f"{STUDIO_PREFIX}Floor"
    floor.data.materials.append(mats["floor"])
    created.append(floor)

    target = (0.0, 0.0, 0.85)
    lights = [
        # large key softbox, front-right above
        _area_light(f"{STUDIO_PREFIX}Key", (4.5, -3.5, 3.2), target,
                    240.0, 4.0, 2.5, (1.0, 0.99, 0.97)),
        # vertical strip lights along both flanks (side highlight lines)
        _area_light(f"{STUDIO_PREFIX}StripRight", (4.2, 0.3, 1.5), target,
                    170.0, 0.5, 3.2),
        _area_light(f"{STUDIO_PREFIX}StripLeft", (-4.2, 0.3, 1.5), target,
                    110.0, 0.5, 3.2, (0.96, 0.98, 1.0)),
        # long roof light (horizontal highlight across roof/hood)
        _area_light(f"{STUDIO_PREFIX}RoofLight", (0.0, -0.2, 5.4), target,
                    260.0, 2.0, 5.5),
        # rear rim light for silhouette separation on dark modes
        _area_light(f"{STUDIO_PREFIX}RimRear", (-2.8, 4.6, 3.0),
                    (0.0, 0.6, 0.95), 200.0, 3.0, 1.2),
        # low front fill so grille openings stay readable
        _area_light(f"{STUDIO_PREFIX}FrontFill", (0.0, -4.2, 0.7),
                    (0.0, -1.4, 0.55), 65.0, 3.0, 0.8),
    ]
    created.extend(lights)
    if mode == "zebra":
        created.extend(_zebra_panels())
    if mode == "silhouette":
        floor.hide_render = True
        for light in lights:
            light.hide_render = True
    return created


def remove_studio(created):
    for obj in created:
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if data is not None and getattr(data, "users", 0) == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Light):
                bpy.data.lights.remove(data)


# --- render setup -----------------------------------------------------------

def setup_render(engine: str, samples: int | None, use_gpu: bool,
                 resolution, mode: str, exposure: float,
                 denoise: bool = True) -> dict:
    scene = bpy.context.scene
    info = {"engine_requested": engine}
    scene.render.resolution_x, scene.render.resolution_y = resolution
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = (mode == "silhouette")
    scene.render.use_motion_blur = False
    scene.render.use_compositing = False
    scene.render.use_sequencer = False
    if hasattr(scene.render, "use_simplify"):
        scene.render.use_simplify = False

    # colour management: AgX when present, literal Standard for data modes
    view = scene.view_settings
    if mode in DATA_MODES:
        candidates = ("Standard",) + VIEW_TRANSFORM_CANDIDATES
    else:
        candidates = VIEW_TRANSFORM_CANDIDATES
    for name in candidates:
        try:
            view.view_transform = name
            break
        except TypeError:
            continue
    info["view_transform"] = view.view_transform
    if view.view_transform == "AgX":
        for look in LOOK_CANDIDATES:
            try:
                view.look = look
                break
            except TypeError:
                continue
        info["look"] = view.look
    view.exposure = exposure
    view.gamma = 1.0

    if engine == "EEVEE":
        for enum_name in EEVEE_ENUM_CANDIDATES:
            try:
                scene.render.engine = enum_name
                break
            except TypeError:
                continue
        else:  # pragma: no cover
            raise RuntimeError("no EEVEE engine enum accepted")
        info["engine"] = scene.render.engine
        eevee = getattr(scene, "eevee", None)
        if eevee is not None:
            if hasattr(eevee, "taa_render_samples"):
                eevee.taa_render_samples = samples or 64
            if hasattr(eevee, "use_raytracing"):
                eevee.use_raytracing = True
            if hasattr(eevee, "use_gtao"):
                eevee.use_gtao = True
            if hasattr(eevee, "gtao_distance"):
                eevee.gtao_distance = 1.2
            if hasattr(eevee, "use_shadow"):
                eevee.use_shadow = True
            if hasattr(eevee, "shadow_ray_count"):
                eevee.shadow_ray_count = 4
        info["samples"] = samples or 64
    else:
        scene.render.engine = "CYCLES"
        info["engine"] = "CYCLES"
        cycles = scene.cycles
        cycles.samples = samples or 64
        cycles.use_denoising = denoise
        if hasattr(cycles, "denoiser"):
            try:
                cycles.denoiser = "OPENIMAGEDENOISE"
            except TypeError:
                pass
        cycles.max_bounces = 8
        cycles.transparent_max_bounces = 8
        cycles.device = "CPU"
        info["device"] = "CPU"
        if use_gpu:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            for dev_type in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
                try:
                    prefs.compute_device_type = dev_type
                    prefs.get_devices()
                    gpus = [d for d in prefs.devices if d.type == dev_type]
                    if not gpus:
                        continue
                    for device in prefs.devices:
                        device.use = device in gpus
                    cycles.device = "GPU"
                    info["device"] = f"GPU/{dev_type}"
                    info["gpu_devices"] = [d.name for d in gpus]
                    break
                except Exception as exc:
                    print(f"[render_v2] GPU {dev_type} unavailable: {exc}")
        info["samples"] = cycles.samples
    return info


def make_camera(preset, aspect: float, fit_mode: str, bbox):
    center, size = bbox
    if fit_mode == "auto" and preset.fill is not None:
        from dataclasses import replace
        preset = replace(preset, subject_center=center, subject_size=size,
                         target=(preset.target[0], preset.target[1],
                                 center[2]) if preset.category != "closeup"
                                 else preset.target)
    data = bpy.data.cameras.new(f"{STUDIO_PREFIX}Cam_{preset.name}")
    data.lens = preset.focal_mm
    data.sensor_width = cameras_v2.SENSOR_WIDTH_MM
    data.sensor_height = cameras_v2.SENSOR_HEIGHT_MM
    data.sensor_fit = "AUTO"
    data.clip_start = 0.05
    data.clip_end = 80.0
    if hasattr(data, "dof"):
        data.dof.use_dof = False
    obj = bpy.data.objects.new(data.name, data)
    position = preset.position(aspect)
    obj.location = position
    direction = Vector(preset.target) - Vector(position)
    quat = direction.to_track_quat("-Z", "Y")
    if preset.roll_deg:
        from mathutils import Quaternion
        roll = Quaternion(direction.normalized(),
                          math.radians(preset.roll_deg))
        quat = roll @ quat
    obj.rotation_euler = quat.to_euler()
    bpy.context.scene.collection.objects.link(obj)
    return obj, preset


def image_stats(path: str) -> dict:
    image = bpy.data.images.load(path)
    try:
        width, height = image.size
        pixels = list(image.pixels)
        return luminance_stats(pixels, width, height)
    finally:
        bpy.data.images.remove(image)


def render_modes(modes, presets, out_dir, engine, samples, use_gpu,
                 resolution, exposure, fit_mode, denoise=True) -> dict:
    os.makedirs(out_dir, exist_ok=True)
    aspect = resolution[0] / resolution[1]
    objects = vehicle_objects()
    if not objects:
        raise RuntimeError("no vehicle mesh objects found in this .blend")
    bbox = subject_bbox(objects)
    mats = create_mode_materials()
    snapshot = _snapshot_slots(objects)
    reports = {}
    for mode in modes:
        created = build_studio(mats, mode)
        cameras = []
        try:
            render_info = setup_render(engine, samples, use_gpu, resolution,
                                       mode, exposure, denoise)
            legend = apply_mode(mode, objects, mats)
            entries = []
            for preset in presets:
                camera, resolved = make_camera(preset, aspect, fit_mode, bbox)
                cameras.append(camera)
                bpy.context.scene.camera = camera
                path = os.path.join(out_dir, f"{mode}__{preset.name}.png")
                bpy.context.scene.render.filepath = path
                bpy.ops.render.render(write_still=True)
                entry = {
                    "view": preset.name,
                    "category": preset.category,
                    "file": os.path.basename(path),
                    "camera": resolved.to_dict(aspect),
                    "frame_fill_estimate": [
                        round(v, 4)
                        for v in cameras_v2.estimate_frame_fill(resolved,
                                                                aspect)],
                    "luminance": image_stats(path),
                }
                entries.append(entry)
                print(f"[render_v2] {path}")
            report = {
                "mode": mode,
                "mode_note": MODES[mode]["note"],
                "blender_version": bpy.app.version_string,
                "source_blend": bpy.data.filepath,
                "resolution": list(resolution),
                "render": render_info,
                "exposure": exposure,
                "fit": fit_mode,
                "vehicle_objects": [o.name for o in objects],
                "subject_bbox_center": [round(v, 4) for v in bbox[0]],
                "subject_bbox_size": [round(v, 4) for v in bbox[1]],
                "views": entries,
            }
            if legend:
                report["panel_legend"] = legend
            report_path = os.path.join(out_dir, f"render_report_{mode}.json")
            with open(report_path, "w", encoding="utf-8") as fh:
                json.dump(report, fh, ensure_ascii=False, indent=2)
            print(f"[render_v2] {report_path}")
            reports[mode] = report
        finally:
            _restore_slots(objects, snapshot)
            for camera in cameras:
                data = camera.data
                bpy.data.objects.remove(camera, do_unlink=True)
                if data.users == 0:
                    bpy.data.cameras.remove(data)
            remove_studio(created)
    return reports


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Palette SW v2 verification renderer (13 modes x 36 views)")
    parser.add_argument("--mode", default="neutral_clay",
                        help="comma list of modes: " + ",".join(MODE_NAMES))
    parser.add_argument("--out", default="output/renders_v2",
                        help="output directory")
    parser.add_argument("--views", default=None,
                        help="all | overall | photo | closeup | detail | "
                             "name,... (default: overall)")
    parser.add_argument("--res", default="1920x1080")
    parser.add_argument("--engine", default="EEVEE",
                        choices=["EEVEE", "CYCLES"])
    parser.add_argument("--samples", type=int, default=None,
                        help="Cycles samples / EEVEE TAA samples (default 64)")
    parser.add_argument("--gpu", action="store_true",
                        help="Cycles GPU (OPTIX/CUDA/HIP/METAL/ONEAPI probe)")
    parser.add_argument("--camera-json", default=None,
                        help="camera override JSON (see cameras_v2.py)")
    parser.add_argument("--exposure", type=float, default=0.0)
    parser.add_argument("--fit", default="preset",
                        choices=["preset", "auto"],
                        help="preset: envelope-based framing; auto: fit the "
                             "actual object bbox (dummy/other vehicles)")
    parser.add_argument("--no-denoise", action="store_true",
                        help="disable Cycles denoising (fast checks)")
    parser.add_argument("--list", action="store_true",
                        help="print modes and views, then exit")
    return parser


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        modes = parse_modes(args.mode)
        resolution = parse_resolution(args.res)
        presets_all = cameras_v2.all_presets()
        if args.camera_json:
            presets_all = cameras_v2.load_overrides(args.camera_json,
                                                    presets_all)
        presets = cameras_v2.select_presets(args.views, presets_all)
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    if args.list:
        print("modes:", ", ".join(MODE_NAMES))
        for preset in presets_all:
            print(f"{preset.category:8s} {preset.name:28s} "
                  f"az={preset.azimuth_deg:7.1f} el={preset.elevation_deg:5.1f} "
                  f"f={preset.focal_mm:4.0f}mm "
                  f"d={preset.resolved_distance():.2f}m  {preset.note}")
        print(f"total views: {len(presets_all)}")
        return 0
    if bpy is None:
        print("ERROR: run inside Blender "
              "(blender --background file.blend --python src/render_v2.py -- ...)",
              file=sys.stderr)
        return 2
    reports = render_modes(modes, presets, os.path.abspath(args.out),
                           args.engine, args.samples, args.gpu, resolution,
                           args.exposure, args.fit,
                           denoise=not args.no_denoise)
    total = sum(len(r["views"]) for r in reports.values())
    print(f"[render_v2] wrote {total} images "
          f"({len(modes)} mode(s) x {len(presets)} view(s))")
    return 0 if total else 1


if __name__ == "__main__":
    if "--" in sys.argv:
        argv = sys.argv[sys.argv.index("--") + 1:]
    elif bpy is None:
        argv = sys.argv[1:]          # plain python: --list etc.
    else:
        argv = []
    sys.exit(main(argv))
