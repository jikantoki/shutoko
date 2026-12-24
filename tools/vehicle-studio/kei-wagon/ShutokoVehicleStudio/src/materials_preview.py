"""Preview materials: clay, studio paint (white/black/silver), zebra,
wireframe, glass, trim, lamp placeholders. Principled BSDF only, no textures,
so the master file is fully self-contained."""
from __future__ import annotations

try:
    import bpy
except Exception:  # pragma: no cover
    bpy = None


def _principled(mat):
    mat.use_nodes = True
    return mat.node_tree.nodes["Principled BSDF"]


def _make(name, base, roughness=0.4, metallic=0.0, alpha=1.0,
          transmission=0.0, ior=1.45, specular=0.5):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    bsdf = _principled(mat)
    bsdf.inputs["Base Color"].default_value = (*base, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.surface_render_method = "DITHERED" if hasattr(mat, "surface_render_method") else mat.blend_method
        if hasattr(mat, "blend_method"):
            try:
                mat.blend_method = "BLEND"
            except Exception:
                pass
    if transmission > 0.0 and "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = transmission
        bsdf.inputs["IOR"].default_value = ior
    return mat


def create_materials() -> dict:
    if bpy is None:
        raise RuntimeError("bpy required")
    mats = {
        # body paint variants for the studio renders
        "paint_white": _make("Paint_StudioWhite", (0.92, 0.92, 0.93), 0.32, 0.0),
        "paint_black": _make("Paint_StudioBlack", (0.012, 0.012, 0.014), 0.28, 0.0),
        "paint_silver": _make("Paint_StudioSilver", (0.42, 0.44, 0.47), 0.34, 0.35),
        "paint": _make("Paint_PaletteSilver", (0.48, 0.51, 0.55), 0.34, 0.30),
        "clay": _make("Clay_Grey", (0.45, 0.45, 0.46), 0.85, 0.0),
        "glass": _make("Glass_Tinted", (0.04, 0.06, 0.08), 0.06, 0.0,
                       alpha=0.94, transmission=0.10),
        "glass_dark": _make("Glass_Privacy", (0.015, 0.02, 0.028), 0.08, 0.0,
                            alpha=0.92, transmission=0.12),
        "trim_black": _make("Trim_Black", (0.018, 0.018, 0.020), 0.62),
        "interior": _make("Interior_Dark", (0.012, 0.012, 0.014), 0.95),
        "gap": _make("PanelGap_Shadow", (0.008, 0.008, 0.009), 0.95),
        "chrome": _make("Chrome_Bar", (0.90, 0.92, 0.95), 0.08, 1.0),
        "chrome_satin": _make("Chrome_Satin", (0.72, 0.74, 0.77), 0.28, 0.85),
        "grille_mesh": _make("Grille_HoneycombDark", (0.010, 0.010, 0.012), 0.80),
        "headlamp_lens": _make("Headlamp_LensPlaceholder", (0.72, 0.79, 0.87), 0.12,
                               alpha=0.92, transmission=0.15),
        "taillamp_lens": _make("Taillamp_LensPlaceholder", (0.45, 0.015, 0.020), 0.12,
                               alpha=0.85),
        "reflector": _make("Reflector_Red", (0.55, 0.02, 0.02), 0.18),
        "fog_lens": _make("Fog_LensPlaceholder", (0.80, 0.84, 0.86), 0.08, alpha=0.8),
        "plate": _make("Plate_White", (0.95, 0.95, 0.94), 0.45),
        "tyre": _make("Tyre_Reference", (0.012, 0.012, 0.013), 0.94),
        "rim": _make("Rim_Reference", (0.60, 0.62, 0.65), 0.35, 0.9),
        "ground": _make("Studio_Ground", (0.50, 0.50, 0.51), 0.95),
        "rail_metal": _make("SlidingRail_Metal", (0.25, 0.26, 0.28), 0.45, 0.8),
    }
    mats["zebra"] = _zebra_material()
    mats["wireframe"] = _wireframe_material()
    return mats


def _zebra_material():
    """Surface-reflection check: stripes from object-space Y through a wave
    texture, so highlight flow / waviness reads like a zebra board."""
    mat = bpy.data.materials.get("Zebra_SurfaceCheck") or bpy.data.materials.new("Zebra_SurfaceCheck")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.12
    bsdf.inputs["Metallic"].default_value = 0.9
    coord = nt.nodes.new("ShaderNodeTexCoord")
    wave = nt.nodes.new("ShaderNodeTexWave")
    wave.wave_type = "BANDS"
    wave.bands_direction = "Y"
    wave.inputs["Scale"].default_value = 6.0
    wave.inputs["Distortion"].default_value = 0.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.48
    ramp.color_ramp.elements[0].color = (0.02, 0.02, 0.02, 1.0)
    ramp.color_ramp.elements[1].position = 0.52
    ramp.color_ramp.elements[1].color = (0.95, 0.95, 0.95, 1.0)
    nt.links.new(coord.outputs["Object"], wave.inputs["Vector"])
    nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def _wireframe_material():
    """Control-mesh check: dark faces with light wire overlay (shader node,
    so it follows the evaluated mesh without a destructive modifier)."""
    mat = bpy.data.materials.get("Wireframe_Check") or bpy.data.materials.new("Wireframe_Check")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    mix = nt.nodes.new("ShaderNodeMixShader")
    wire = nt.nodes.new("ShaderNodeWireframe")
    wire.inputs["Size"].default_value = 0.0015
    face_bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    face_bsdf.inputs["Base Color"].default_value = (0.10, 0.10, 0.11, 1.0)
    face_bsdf.inputs["Roughness"].default_value = 0.8
    line = nt.nodes.new("ShaderNodeEmission")
    line.inputs["Color"].default_value = (0.9, 0.95, 1.0, 1.0)
    line.inputs["Strength"].default_value = 1.2
    nt.links.new(wire.outputs["Fac"], mix.inputs["Fac"])
    nt.links.new(face_bsdf.outputs["BSDF"], mix.inputs[1])
    nt.links.new(line.outputs["Emission"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    return mat
