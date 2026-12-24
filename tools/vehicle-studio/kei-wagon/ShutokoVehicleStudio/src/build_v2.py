"""Palette SW body prototype v2 (round-2 rebuild on a master surface).

Usage:
  blender --background --factory-startup --python-exit-code 1 \
          --python src/build_v2.py -- [--output-dir DIR]

Outputs (v2 names; v1 files are never overwritten):
  PaletteSW_Body_Master_v2.blend / _Evaluated_v2.blend / _Preview_v2.glb
  PaletteSW_Mounts_v2.json / PaletteSW_Validation_v2.json
"""
from __future__ import annotations
import argparse, json, math, os, shutil, sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import master_surface as ms
from master_surface import clamp, lerp, ss

import bpy
from mathutils import Vector

# ---------------------------------------------------------------- materials
def make_materials():
    def mat(name, color, metallic=0.0, rough=0.4, alpha=1.0):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = rough
        if alpha < 1.0:
            bsdf.inputs["Alpha"].default_value = alpha
            try:
                m.surface_render_method = 'DITHERED'
            except Exception:
                pass
        return m
    return {
        "Paint":      mat("Paint", (0.92, 0.92, 0.93), 0.1, 0.32),
        "Glass":      mat("Glass", (0.045, 0.065, 0.085), 0.0, 0.14),
        "GlassDark":  mat("GlassDark", (0.03, 0.04, 0.05), 0.0, 0.10),
        "BlackTrim":  mat("BlackTrim", (0.015, 0.015, 0.017), 0.0, 0.55),
        "BlackPlastic": mat("BlackPlastic", (0.03, 0.03, 0.033), 0.0, 0.7),
        "Chrome":     mat("Chrome", (0.85, 0.87, 0.89), 1.0, 0.18),
        "GrilleDark": mat("GrilleDark", (0.012, 0.012, 0.014), 0.0, 0.85),
        "LampLens":   mat("LampLens", (0.20, 0.25, 0.29), 0.2, 0.12),
        "LampInner":  mat("LampInner", (0.75, 0.78, 0.80), 0.9, 0.25),
        "TailLens":   mat("TailLens", (0.09, 0.028, 0.035), 0.1, 0.20),
        "Reflector":  mat("Reflector", (0.45, 0.03, 0.03), 0.0, 0.3),
        "PlateWhite": mat("PlateWhite", (0.95, 0.83, 0.25), 0.0, 0.5),
        "Tyre":       mat("Tyre", (0.012, 0.012, 0.013), 0.0, 0.92),
        "RimSilver":  mat("RimSilver", (0.72, 0.74, 0.76), 0.9, 0.3),
        "RimBlack":   mat("RimBlack", (0.04, 0.04, 0.045), 0.4, 0.5),
        "GapDark":    mat("GapDark", (0.008, 0.008, 0.009), 0.0, 0.9),
        "InnerDark":  mat("InnerDark", (0.02, 0.02, 0.022), 0.0, 0.95),
    }

COLLECTIONS = {}
ROOT = None
MATS = {}


def setup_scene():
    global ROOT, MATS
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for coll in list(bpy.data.collections):
        bpy.data.collections.remove(coll)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0
    ROOT = bpy.data.objects.new("PALETTE_SW_ROOT", None)
    scene.collection.objects.link(ROOT)
    for name in ("BODY", "GLASS", "MOUNTS", "WHEEL_ANCHORS", "REFERENCE"):
        c = bpy.data.collections.new(name)
        scene.collection.children.link(c)
        COLLECTIONS[name] = c
    MATS = make_materials()


def add_object(name, verts, faces, collection="BODY", material="Paint",
               smooth=True, solidify=0.0, bevel=0.0):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(v) for v in verts], [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    COLLECTIONS[collection].objects.link(obj)
    obj.parent = ROOT
    if material and material in MATS:
        mesh.materials.append(MATS[material])
    if smooth:
        for p in mesh.polygons:
            p.use_smooth = True
        try:
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.shade_auto_smooth(angle=math.radians(38))
        except Exception:
            pass
    if solidify:
        mod = obj.modifiers.new("Solidify", 'SOLIDIFY')
        mod.thickness = solidify
        mod.offset = -0.5
    if bevel:
        mod = obj.modifiers.new("Bevel", 'BEVEL')
        mod.width = bevel
        mod.segments = 2
        mod.limit_method = 'ANGLE'
    return obj


def grid_patch(name, nu, nv, fn, **kw):
    """Parametric patch: fn(u, v) -> (x, y, z), u,v in 0..1."""
    verts = []
    for j in range(nv + 1):
        for i in range(nu + 1):
            verts.append(fn(i / nu, j / nv))
    faces = []
    for j in range(nv):
        for i in range(nu):
            a = j * (nu + 1) + i
            faces.append((a, a + 1, a + nu + 2, a + nu + 1))
    return add_object(name, verts, faces, **kw)


def ribbon(name, path, width, offset_fn, **kw):
    """Flat ribbon along a 3D path; offset_fn(p, tangent) -> side vector."""
    path = [p for i, p in enumerate(path)
            if i == 0 or (Vector(p) - Vector(path[i - 1])).length > 1e-5]
    verts, faces = [], []
    n = len(path)
    for i, p in enumerate(path):
        q = path[min(i + 1, n - 1)]
        r = path[max(i - 1, 0)]
        tang = Vector(q) - Vector(r)
        if tang.length == 0:
            tang = Vector((0, 1, 0))
        tang.normalize()
        side = offset_fn(Vector(p), tang)
        side = side.normalized() * (width / 2.0)
        verts.append(tuple(Vector(p) - side))
        verts.append(tuple(Vector(p) + side))
    for i in range(n - 1):
        a = 2 * i
        faces.append((a, a + 1, a + 3, a + 2))
    return add_object(name, verts, faces, **kw)


def box(name, centre, size, rot=(0, 0, 0), **kw):
    bpy.ops.mesh.primitive_cube_add(location=centre, rotation=rot)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    COLLECTIONS[kw.pop("collection", "BODY")].objects.link(obj)
    obj.parent = ROOT
    material = kw.pop("material", "Paint")
    if material in MATS:
        obj.data.materials.append(MATS[material])
    bevel = kw.pop("bevel", 0.004)
    if bevel:
        mod = obj.modifiers.new("Bevel", 'BEVEL')
        mod.width = min(bevel, min(size) * 0.45)
        mod.segments = 3
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def disc(name, centre, radius, normal_axis='Y', depth=0.01, **kw):
    rot = {'Y': (math.pi / 2, 0, 0), 'X': (0, math.pi / 2, 0),
           'Z': (0, 0, 0)}[normal_axis]
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=36, radius=radius, depth=depth, location=centre, rotation=rot)
    obj = bpy.context.object
    obj.name = name
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    COLLECTIONS[kw.pop("collection", "MOUNTS")].objects.link(obj)
    obj.parent = ROOT
    material = kw.pop("material", "LampInner")
    if material in MATS:
        obj.data.materials.append(MATS[material])
    return obj

# ---------------------------------------------------------------- main shell
def build_shell():
    """Lofted master shell + front/rear caps sharing the section outline."""
    ys = ms.stations()
    rings = []
    for y in ys:
        rows = ms.section_rows(y)          # (halfw, z) bottom->top, right half
        ring = [(w, y, z) for (w, z) in rows]       # centre bottom -> top
        ring += [(-w, y, z) for (w, z) in reversed(rows[1:-1])]
        rings.append(ring)
    verts, faces = [], []
    for ring in rings:
        verts.extend(ring)
    n = len(rings[0])
    for j in range(len(rings) - 1):
        for i in range(n):
            a = j * n + i
            b = j * n + (i + 1) % n
            faces.append((a, a + n, b + n, b))
    # underside closing strip between first/last ring bottom points is the
    # ring itself (centre bottom row); add floor quad strip along centre
    add_object("Body_Main", verts, faces, material="Paint")

    # caps: concentric rings from the end outline toward centroid
    def cap(name, ring, yfun, front=True):
        cx = 0.0
        cz = sum(p[2] for p in ring) / len(ring)
        scales = [1.0, 0.94, 0.86, 0.76, 0.64, 0.50, 0.35, 0.20, 0.0]
        vs, fs = [], []
        outline = ring + [ring[0]]
        for s in scales:
            for (x, y0, z) in outline:
                px, pz = cx + (x - cx) * s, cz + (z - cz) * s
                py = yfun(px, pz)
                # blend to the loft end plane at the outline
                py = lerp(y0, py, ss((1.0 - s) / 0.14)) if s > 0.85 else py
                vs.append((px, py, pz))
        m = len(outline)
        for j in range(len(scales) - 1):
            for i in range(m - 1):
                a = j * m + i
                if front:
                    fs.append((a, a + 1, a + m + 1, a + m))
                else:
                    fs.append((a, a + m, a + m + 1, a + 1))
        return add_object(name, vs, fs, material="Paint")

    cap("Bumper_Front", rings[0], ms.y_front, front=True)
    cap("Tailgate", rings[-1], ms.y_rear, front=False)


def side_patch(name, side, y0, y1, z0, z1, offset=0.004, material="Paint",
               collection="BODY", nu=16, nv=8, y_front_fn=None, y_rear_fn=None):
    def fn(u, v):
        z = lerp(z0, z1, v)
        ya = y_front_fn(z) if y_front_fn else y0
        yb = y_rear_fn(z) if y_rear_fn else y1
        y = lerp(ya, yb, u)
        return ms.side_point(y, z, side, offset)
    obj = grid_patch(name, nu, nv, fn, material=material,
                     collection=collection)
    if side < 0:  # flip winding so normals face outward
        for p in obj.data.polygons:
            p.flip()
    return obj


def build_glass_and_pillars():
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        # side windows (shared beltline / window-top lines)
        side_patch(f"Glass_F{sname}", side, -0.875, 0.155,
                   ms.WINDOW_BOT_Z, ms.WINDOW_TOP_Z, 0.009, "Glass", "GLASS",
                   nu=20, nv=10,
                   y_front_fn=lambda z: ms.front_window_front_y(z))
        side_patch(f"Glass_R{sname}", side, 0.265, 0.975,
                   ms.WINDOW_BOT_Z, ms.WINDOW_TOP_Z, 0.009, "GlassDark",
                   "GLASS", nu=18, nv=10)
        side_patch(f"QuarterGlass_{sname}", side, 1.065, 1.470,
                   ms.WINDOW_BOT_Z, ms.WINDOW_TOP_Z, 0.009, "GlassDark",
                   "GLASS", nu=14, nv=10,
                   y_rear_fn=lambda z: lerp(1.470, 1.430,
                                            ss((z - ms.WINDOW_BOT_Z) / 0.48)))
        # black B/C pillars + body-colour D pillar, same side surface
        for pname, (py0, py1) in ms.PILLARS.items():
            side_patch(f"Pillar_{pname}{sname}", side, py0, py1,
                       ms.WINDOW_BOT_Z - 0.01, ms.WINDOW_TOP_Z + 0.03,
                       0.010, "BlackTrim" if pname in "BC" else "Paint",
                       "BODY", nu=4, nv=10)
        # A-pillar: black band along windshield edge on the side surface
        side_patch(f"Pillar_A{sname}", side, -0.95, -0.40,
                   ms.WINDOW_BOT_Z - 0.03, ms.WINDOW_TOP_Z + 0.04,
                   0.010, "BlackTrim", "BODY", nu=4, nv=12,
                   y_front_fn=lambda z: ms.front_window_front_y(z) - 0.062,
                   y_rear_fn=lambda z: ms.front_window_front_y(z) + 0.004)
        # window frame top rail (black) continuous over all side glass
        path = [ms.side_point(y, ms.WINDOW_TOP_Z + 0.018, side, 0.006)
                for y in [lerp(-0.46, 1.47, i / 24) for i in range(25)]]
        ribbon(f"WindowRail_{sname}", path, 0.035,
               lambda p, t: Vector((0, 0, 1)), material="BlackTrim")
    # windshield: patch following the master top profile
    def ws_patch(name, dw, dy0, dy1, dz, material):
        def fn(u, v):
            y = lerp(-0.965 + dy0, -0.475 + dy1, v)
            z = ms.top_z(y) - 0.012 + dz
            halfw = lerp(0.638, 0.575, v) + dw
            x = lerp(-halfw, halfw, u)
            bulge = (1 - (2 * u - 1) ** 2)
            return (x, y - 0.010 * bulge - 0.004, z + 0.006 * bulge
                    - 0.035 * (abs(x) / max(halfw, 0.01)) ** 3)
        return grid_patch(name, 24, 18, fn, material=material,
                          collection="GLASS")
    ws_patch("WindshieldBorder", 0.012, -0.018, 0.014, 0.038, "BlackTrim")
    ws_patch("Windshield", 0.0, 0.0, 0.0, 0.048, "Glass")
    # rear glass: large, bottom edge dips toward centre
    def rg(u, v):
        x = lerp(-0.585, 0.585, u)
        zbot = 1.095 - 0.062 * (1 - (x / 0.585) ** 2)
        z = lerp(zbot, 1.598, v)
        return ms.rear_point(x, z, 0.008)
    grid_patch("RearGlass", 24, 14, rg, material="GlassDark",
               collection="GLASS")
    def rgb(u, v):
        x = lerp(-0.615, 0.615, u)
        zbot = 1.078 - 0.062 * (1 - (x / 0.615) ** 2)
        z = lerp(zbot, 1.618, v)
        return ms.rear_point(x, z, 0.005)
    grid_patch("RearGlassBorder", 24, 14, rgb, material="BlackTrim",
               collection="GLASS")


def build_roof_hood():
    def roof(u, v):
        y = lerp(-0.470, 1.545, v)
        x = lerp(-0.615, 0.615, u)
        return (x, y, ms.roof_z(y, x) + 0.001)
    grid_patch("Roof", 20, 28, roof, material="Paint")
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        path = [(side * 0.618, y, ms.roof_z(y, side * 0.618) + 0.002)
                for y in [lerp(-0.44, 1.50, i / 20) for i in range(21)]]
        ribbon(f"RoofMoulding_{sname}", path, 0.022,
               lambda p, t: Vector((1, 0, 0)), material="BlackPlastic")
    def hood(u, v):
        y = lerp(-1.575, -0.975, v)
        halfw = lerp(0.640, 0.672, v)
        x = lerp(-halfw, halfw, u)
        return (x, y, ms.roof_z(y, x) + 0.004)
    grid_patch("Hood", 20, 14, hood, material="Paint")
    # hood press lines
    for side in (1.0, -1.0):
        path = []
        for i in range(13):
            y = lerp(-1.55, -1.00, i / 12)
            x = side * lerp(0.50, 0.545, i / 12)
            path.append((x, y, ms.roof_z(y, x) + 0.006))
        ribbon(f"HoodPress_{'R' if side>0 else 'L'}", path, 0.014,
               lambda p, t: Vector((1, 0, 0)), material="Paint")
    # cowl panel between hood and windshield
    def cowl(u, v):
        y = lerp(-1.005, -0.945, v)
        x = lerp(-0.66, 0.66, u)
        return (x, y, lerp(1.035, 1.062, v) - 0.02 * (abs(x) / 0.66) ** 2)
    grid_patch("Cowl", 16, 3, cowl, material="BlackPlastic")

# ---------------------------------------------------------------- front face
def front_patch(name, x0, x1, zbot_fn, ztop_fn, offset, material,
                nu=20, nv=10, collection="MOUNTS"):
    def fn(u, v):
        x = lerp(x0, x1, u)
        z = lerp(zbot_fn(x), ztop_fn(x), v)
        return ms.front_point(x, z, offset)
    return grid_patch(name, nu, nv, fn, material=material,
                      collection=collection)


def build_front():
    # lower grille: trapezoid opening, frame lip, dark recess, honeycomb bars
    def gx_top(z):  # half width at height z
        return lerp(0.385, 0.465, ss((z - 0.275) / 0.325))
    front_patch("Grille_Lower", -0.465, 0.465,
                lambda x: 0.275 + 0.05 * ss((abs(x) - 0.30) / 0.16),
                lambda x: 0.600 - 0.035 * ss((abs(x) - 0.34) / 0.12),
                0.003, "GrilleDark", nu=28, nv=14)
    # frame lip ring (paint) around the opening
    ring = []
    for i in range(17):
        x = lerp(-0.475, 0.475, i / 16)
        ring.append(ms.front_point(x, 0.612 - 0.035 * ss((abs(x) - 0.34) / 0.12), 0.011))
    for i in range(1, 9):
        z = lerp(0.60, 0.30, i / 8)
        ring.append(ms.front_point(gx_top(z) + 0.012, z, 0.011))
    for i in range(17):
        x = lerp(0.405, -0.405, i / 16)
        ring.append(ms.front_point(x, 0.262 + 0.04 * ss((abs(x) - 0.28) / 0.12), 0.011))
    for i in range(1, 9):
        z = lerp(0.30, 0.60, i / 8)
        ring.append(ms.front_point(-gx_top(z) - 0.012, z, 0.011))
    ribbon("Grille_Lower_Frame", ring + [ring[0]], 0.022,
           lambda p, t: Vector((-t.z, 0, t.x)), material="Paint",
           collection="MOUNTS")
    # honeycomb: merged thin bars following the cap surface
    verts, faces = [], []
    def bar(p0, p1, w=0.0035):
        d = Vector(p1) - Vector(p0)
        side = Vector((-d.z, 0, d.x))
        if side.length < 1e-6:
            side = Vector((0, 0, 1))
        side = side.normalized() * w
        base = len(verts)
        for p in (p0, p1):
            verts.append(tuple(Vector(p) - side))
            verts.append(tuple(Vector(p) + side))
        faces.append((base, base + 1, base + 3, base + 2))
    z = 0.305
    while z < 0.585:
        hw = gx_top(z) - 0.015
        steps = 14
        for i in range(steps):
            x0 = lerp(-hw, hw, i / steps)
            x1 = lerp(-hw, hw, (i + 1) / steps)
            bar(ms.front_point(x0, z, 0.007), ms.front_point(x1, z, 0.007))
        z += 0.028
    x = -0.44
    while x < 0.445:
        for i in range(8):
            z0 = lerp(0.295, 0.585, i / 8)
            z1 = lerp(0.295, 0.585, (i + 1) / 8)
            if abs(x) < gx_top(z0) - 0.02:
                bar(ms.front_point(x, z0, 0.007), ms.front_point(x, z1, 0.007))
        x += 0.032
    add_object("Grille_Honeycomb", verts, faces, collection="MOUNTS",
               material="BlackPlastic")
    # front plate on the grille, offset left like the real car
    front_patch("Plate_Front", -0.315, 0.015,
                lambda x: 0.300, lambda x: 0.465, 0.010, "PlateWhite",
                nu=8, nv=4)
    # upper grille band + chrome bars + emblem
    front_patch("Grille_Upper", -0.315, 0.315,
                lambda x: 0.655, lambda x: 0.805, 0.003, "GrilleDark",
                nu=20, nv=8)
    for i, z in enumerate((0.695, 0.735, 0.775)):
        path = [ms.front_point(lerp(-0.305, 0.305, k / 14), z, 0.010)
                for k in range(15)]
        ribbon(f"Grille_Chrome_{i}", path, 0.020,
               lambda p, t: Vector((0, 0, 1)), material="Chrome",
               collection="MOUNTS")
    disc("Emblem", ms.front_point(0.0, 0.732, 0.006), 0.032, 'Y', 0.008,
         material="Chrome")
    # headlights: wedge band from grille to fender, rising outward
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        def zb(x, side=side):
            return 0.655 + 0.045 * ss((abs(x) - 0.42) / 0.28)
        def zt(x, side=side):
            return 0.800 + 0.055 * ss((abs(x) - 0.40) / 0.30)
        x0, x1 = (0.305, 0.715) if side > 0 else (-0.715, -0.305)
        front_patch(f"Headlight_{sname}", x0, x1, zb, zt, 0.006,
                    "LampLens", nu=20, nv=8)
        # projector + indicator discs inside the lens band
        px = side * 0.545
        disc(f"Projector_{sname}", ms.front_point(px, 0.745, 0.012),
             0.052, 'Y', 0.020, material="LampInner")
        disc(f"ProjectorLens_{sname}", ms.front_point(px, 0.745, 0.018),
             0.040, 'Y', 0.012, material="Glass")
        disc(f"Indicator_{sname}", ms.front_point(side * 0.375, 0.730, 0.010),
             0.034, 'Y', 0.014, material="LampInner")
        # fog lamp: recess ring + lens on the bumper corner
        fx, fz = side * 0.565, 0.345
        disc(f"FogRecess_{sname}", ms.front_point(fx, fz, 0.012),
             0.055, 'Y', 0.008, material="BlackPlastic")
        disc(f"Fog_{sname}", ms.front_point(fx, fz, 0.012),
             0.041, 'Y', 0.010, material="LampLens")
    # bumper separation line + lower lip line across the front
    for name, zc, wdt in (("BumperFront_Line", 0.632, 0.007),
                          ("BumperFront_Lip", 0.215, 0.010)):
        path = [ms.front_point(lerp(-0.70, 0.70, k / 28),
                               zc + 0.02 * (abs(lerp(-0.70, 0.70, k / 28)) / 0.70) ** 2,
                               0.002) for k in range(29)]
        ribbon(name, path, wdt, lambda p, t: Vector((0, 0, 1)),
               material="GapDark", collection="BODY")


# ---------------------------------------------------------------- rear face
def rear_patch(name, x0, x1, zbot_fn, ztop_fn, offset, material,
               nu=20, nv=10, collection="MOUNTS"):
    def fn(u, v):
        x = lerp(x0, x1, u)
        z = lerp(zbot_fn(x), ztop_fn(x), v)
        return ms.rear_point(x, z, offset)
    obj = grid_patch(name, nu, nv, fn, material=material,
                     collection=collection)
    for p in obj.data.polygons:
        p.flip()
    return obj


def build_rear():
    # tailgate outline gap
    outline = []
    for i in range(15):
        x = lerp(-0.625, 0.625, i / 14)
        outline.append(ms.rear_point(x, 1.045 - 0.055 * (1 - (x / 0.625) ** 2), 0.002))
    for i in range(1, 9):
        outline.append(ms.rear_point(0.635, lerp(1.02, 0.55, i / 8), 0.002))
    for i in range(15):
        x = lerp(0.60, -0.60, i / 14)
        outline.append(ms.rear_point(x, 0.520 + 0.03 * (abs(x) / 0.60) ** 2, 0.002))
    for i in range(1, 9):
        outline.append(ms.rear_point(-0.635, lerp(0.55, 1.02, i / 8), 0.002))
    ribbon("Tailgate_Gap", outline + [outline[0]], 0.008,
           lambda p, t: Vector((-t.z, 0, t.x)), material="GapDark",
           collection="BODY")
    # plate recess + plate (offset left), handle recess, plate lamp strip
    rear_patch("PlateRecess_Rear", -0.375, -0.015,
               lambda x: 0.790, lambda x: 0.985, 0.003, "BlackPlastic",
               nu=10, nv=6)
    rear_patch("Plate_Rear", -0.360, -0.030,
               lambda x: 0.805, lambda x: 0.970, 0.010, "PlateWhite",
               nu=8, nv=4)
    rear_patch("TailgateHandle", -0.260, -0.130,
               lambda x: 0.700, lambda x: 0.760, 0.004, "BlackPlastic",
               nu=8, nv=4)
    path = [ms.rear_point(lerp(-0.34, -0.05, k / 8), 0.995, 0.004)
            for k in range(9)]
    ribbon("PlateLamp", path, 0.018, lambda p, t: Vector((0, 0, 1)),
           material="Chrome", collection="MOUNTS")
    disc("Emblem_Rear", ms.rear_point(0.0, 1.005, 0.006), 0.028, 'Y', 0.008,
         material="Chrome")
    # tail lamps: tall smoked patches on the rear corners + side wrap
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        x0, x1 = (0.615, 0.720) if side > 0 else (-0.720, -0.615)
        rear_patch(f"Taillight_{sname}", x0, x1,
                   lambda x: 0.965, lambda x: 1.585, 0.006, "TailLens",
                   nu=6, nv=16)
        side_patch(f"TaillightWrap_{sname}", side, 1.505, 1.600,
                   0.985, 1.565, 0.004, "TailLens", "MOUNTS", nu=6, nv=14)
        # reflector in rear bumper recess
        rx = side * 0.545
        rear_patch(f"ReflectorRecess_{sname}", rx - 0.085, rx + 0.085,
                   lambda x: 0.320, lambda x: 0.385, 0.003, "BlackPlastic",
                   nu=8, nv=3)
        rear_patch(f"Reflector_{sname}", rx - 0.070, rx + 0.070,
                   lambda x: 0.332, lambda x: 0.373, 0.009, "Reflector",
                   nu=8, nv=3)
    # rear bumper separation + centre lower lift line
    for name, zc in (("BumperRear_Line", 0.505), ("BumperRear_Lift", 0.265)):
        path = [ms.rear_point(lerp(-0.69, 0.69, k / 28),
                              zc + 0.025 * (abs(lerp(-0.69, 0.69, k / 28)) / 0.69) ** 2,
                              0.008) for k in range(29)]
        ribbon(name, path, 0.008, lambda p, t: Vector((0, 0, 1)),
               material="GapDark", collection="BODY")
    # rear wiper
    box("RearWiper", (0.10, ms.y_rear(0.10, 1.10) + 0.02, 1.16),
        (0.012, 0.012, 0.34), rot=(0, math.radians(18), 0),
        material="BlackTrim", bevel=0.003)
    # roof spoiler: wing extending the roof line
    def spoiler(u, v):
        x = lerp(-0.60, 0.60, u)
        taper = 1.0 - 0.25 * (abs(x) / 0.60) ** 3
        y = lerp(1.470, 1.470 + 0.205 * taper, v)
        z = lerp(1.712, 1.688, v) - 0.028 * (abs(x) / 0.60) ** 2
        return (x, y, z)
    grid_patch("Spoiler", 20, 6, spoiler, material="Paint", solidify=0.016)
    rear_patch("HighMountStop", -0.14, 0.14,
               lambda x: 1.645, lambda x: 1.675, 0.004, "Reflector",
               nu=8, nv=2)

# ---------------------------------------------------------------- side detail
def build_side():
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        # door gap outlines on the master side surface
        for dname, (y0, y1, z0, z1) in ms.DOORS.items():
            pts = []
            for i in range(9):
                pts.append(ms.side_point(lerp(y0, y1, i / 8), z1, side, 0.004))
            for i in range(1, 7):
                pts.append(ms.side_point(y1, lerp(z1, z0, i / 6), side, 0.004))
            for i in range(9):
                pts.append(ms.side_point(lerp(y1, y0, i / 8), z0, side, 0.004))
            for i in range(1, 7):
                pts.append(ms.side_point(y0, lerp(z0, z1, i / 6), side, 0.004))
            ribbon(f"DoorGap_{dname}_{sname}", pts, 0.007,
                   lambda p, t: Vector((0, -t.z, t.y)).normalized()
                   if abs(t.y) + abs(t.z) > 0.1 else Vector((0, 1, 0)),
                   material="GapDark")
            # handle with recess shadow
            hy = ms.HANDLES[dname]
            hx = side * (ms.side_half_width(hy, 0.935) + 0.010)
            box(f"Handle_{dname}_{sname}", (hx, hy, 0.935),
                (0.024, 0.145, 0.030), material="Paint", bevel=0.010)
        path = [ms.side_point(lerp(-0.80, 1.00, i / 24), 0.615, side, 0.0015)
                for i in range(25)]
        ribbon(f"PressLine_{sname}", path, 0.006,
               lambda p, t: Vector((0, 0, 1)), material="GapDark")
        # sliding rail: recessed dark groove + body-colour lips
        ry0, ry1, rz = ms.RAIL
        path = [ms.side_point(lerp(ry0, ry1, i / 16), rz, side, 0.0035)
                for i in range(17)]
        ribbon(f"SlideRailGroove_{sname}", path, 0.017,
               lambda p, t: Vector((0, 0, 1)), material="GapDark")
        for dz, nm in ((0.020, "Top"), (-0.020, "Bot")):
            path = [ms.side_point(lerp(ry0, ry1, i / 16), rz + dz, side, 0.006)
                    for i in range(17)]
            ribbon(f"SlideRailLip{nm}_{sname}", path, 0.012,
                   lambda p, t: Vector((0, 0, 1)), material="Paint")
        disc(f"SlideRailEnd_{sname}",
             ms.side_point(ry1, rz, side, 0.005), 0.016, 'X', 0.008,
             material="GapDark", collection="BODY")
        # side skirt / step panel between the arches
        side_patch(f"SideSkirt_{sname}", side, -0.800, 0.855,
                   0.175, 0.295, 0.010, "Paint", "BODY", nu=24, nv=4)
        path = [ms.side_point(lerp(-0.80, 0.855, i / 20), 0.300, side, 0.011)
                for i in range(21)]
        ribbon(f"SideSkirtLine_{sname}", path, 0.008,
               lambda p, t: Vector((0, 0, 1)), material="GapDark")
        # wheel arch lips + inner tubs
        for axle, aname in ((ms.FRONT_AXLE_Y, "F"), (ms.REAR_AXLE_Y, "R")):
            pts = []
            for i in range(25):
                y = axle + lerp(-0.360, 0.360, i / 24)
                z = ms.arch_bottom_z(y) + 0.012
                pts.append(ms.side_point(y, z, side, 0.003))
            ribbon(f"ArchLip_{aname}{sname}", pts, 0.030,
                   lambda p, t: Vector((0, -t.z, t.y)).normalized()
                   if abs(t.y) + abs(t.z) > 0.1 else Vector((0, 1, 0)),
                   material="Paint")
            # inner tub: dark half-cylinder shell inside the arch
            def tub(u, v, axle=axle, side=side):
                ang = lerp(-0.15, math.pi + 0.15, u)
                r = 0.345
                y = axle + r * math.cos(ang)
                z = ms.TYRE_R + r * math.sin(ang)
                x = side * lerp(0.470, 0.705, v)
                return (x, y, max(z, 0.16))
            obj = grid_patch(f"WheelTub_{aname}{sname}", 24, 3, tub,
                             material="InnerDark")
            for p in obj.data.polygons:
                p.flip()
        # mirror: stalk + head
        mx = side * 0.800
        box(f"MirrorStalk_{sname}", (side * 0.745, -0.800, 1.115),
            (0.090, 0.035, 0.030), material="BlackTrim", bevel=0.008)
        box(f"Mirror_{sname}", (mx, -0.795, 1.165),
            (0.075, 0.150, 0.115), material="Paint", bevel=0.022,
            collection="MOUNTS")
        box(f"MirrorGlass_{sname}", (mx, -0.795 + 0.077, 1.165),
            (0.062, 0.006, 0.098), material="Glass", bevel=0.012,
            collection="MOUNTS")
    # fuel flap (left rear quarter)
    disc("FuelFlap", ms.side_point(1.300, 0.880, -1.0, 0.002), 0.062,
         'X', 0.006, material="Paint", collection="BODY")
    # antenna rod at rear roof
    box("Antenna", (0.0, 1.360, 1.795), (0.008, 0.008, 0.130),
        rot=(math.radians(14), 0, 0), material="BlackTrim", bevel=0.003)
    pass  # front wipers: later detail phase


def build_wheels():
    """Reference wheels with twin-5-spoke faces (not the final wheel)."""
    for name, axle, track in (("F", ms.FRONT_AXLE_Y, ms.TRACK_F),
                              ("R", ms.REAR_AXLE_Y, ms.TRACK_R)):
        for side, sname in ((1.0, "R"), (-1.0, "L")):
            cx = side * track / 2.0
            # tyre: lathe profile around X axis
            prof = [(-0.0825, 0.180), (-0.0825, 0.238), (-0.062, 0.262),
                    (-0.030, 0.2685), (0.030, 0.2685), (0.062, 0.262),
                    (0.0825, 0.238), (0.0825, 0.180)]
            verts, faces = [], []
            seg = 44
            for i in range(seg):
                a = 2 * math.pi * i / seg
                for (dx, r) in prof:
                    verts.append((cx + side * dx, axle + r * math.cos(a),
                                  ms.TYRE_R + r * math.sin(a)))
            np_ = len(prof)
            for i in range(seg):
                for j in range(np_ - 1):
                    a = i * np_ + j
                    b = ((i + 1) % seg) * np_ + j
                    faces.append((a, b, b + 1, a + 1))
            add_object(f"Wheel_{name}{sname}_Tyre", verts, faces,
                       collection="REFERENCE", material="Tyre")
            # rim barrel + dark face
            disc(f"Wheel_{name}{sname}_Rim", (cx + side * 0.045, axle, ms.TYRE_R),
                 0.178, 'X', 0.070, material="RimBlack", collection="REFERENCE")
            # twin-5 spokes
            for k in range(5):
                for sgn in (-1, 1):
                    ang = 2 * math.pi * k / 5 + sgn * 0.16
                    sy = axle + 0.098 * math.cos(ang)
                    sz = ms.TYRE_R + 0.098 * math.sin(ang)
                    box(f"Spoke_{name}{sname}_{k}{sgn}",
                        (cx + side * 0.082, sy, sz), (0.022, 0.045, 0.175),
                        rot=(ang + math.pi / 2, 0, 0), material="RimSilver",
                        bevel=0.008, collection="REFERENCE")
            disc(f"Wheel_{name}{sname}_Hub", (cx + side * 0.085, axle, ms.TYRE_R),
                 0.042, 'X', 0.024, material="RimSilver", collection="REFERENCE")
            # anchor empty
            empty = bpy.data.objects.new(f"Wheel_{name}{sname}", None)
            COLLECTIONS["WHEEL_ANCHORS"].objects.link(empty)
            empty.parent = ROOT
            empty.location = (cx, axle, ms.TYRE_R)
            empty.empty_display_size = 0.1


# ---------------------------------------------------------------- validation
def validate():
    dg = bpy.context.evaluated_depsgraph_get()
    total_faces = 0
    degenerate = 0
    nonmanifold = 0
    lo = [1e9] * 3
    hi = [-1e9] * 3
    per_object = {}
    for obj in bpy.data.objects:
        if obj.type != 'MESH':
            continue
        ev = obj.evaluated_get(dg)
        mesh = ev.to_mesh()
        faces = len(mesh.polygons)
        degen = sum(1 for p in mesh.polygons if p.area < 1e-10)
        total_faces += faces
        degenerate += degen
        per_object[obj.name] = {"faces": faces, "degenerate": degen}
        if not obj.name.startswith(("Spoke", "Wheel_", "Mirror", "Antenna",
                                     "Handle_", "Wiper", "RearWiper",
                                     "Emblem", "Projector", "Fog",
                                     "Indicator", "Plate", "HighMount")):
            for v in mesh.vertices:
                w = ev.matrix_world @ v.co
                for i in range(3):
                    lo[i] = min(lo[i], w[i])
                    hi[i] = max(hi[i], w[i])
        ev.to_mesh_clear()
    dims = [hi[0] - lo[0], hi[1] - lo[1], hi[2]]  # height from ground z=0
    target = [ms.WIDTH, ms.LENGTH, ms.HEIGHT]
    return {
        "bbox_min": [round(v, 4) for v in lo],
        "bbox_max": [round(v, 4) for v in hi],
        "dimensions_m": {"width": round(dims[0], 4), "length": round(dims[1], 4),
                         "height": round(dims[2], 4)},
        "dimension_error_pct": {
            k: round(100 * (d - t) / t, 3)
            for k, d, t in zip(("width", "length", "height"), dims, target)},
        "wheelbase_m": ms.WHEELBASE,
        "evaluated_faces": total_faces,
        "degenerate_faces": degenerate,
        "per_object": per_object,
    }


def mounts():
    def entry(name, centre, size, note):
        return {"name": name, "centre_blender": [round(v, 4) for v in centre],
                "centre_three": [round(-centre[1], 4), round(centre[2], 4),
                                 round(centre[0], 4)],
                "size_blender_xyz": size, "note": note}
    out = [
        entry("Grille_Lower", (0, ms.y_front(0, 0.44), 0.44),
              [0.93, 0.07, 0.33], "trapezoid opening, honeycomb bars"),
        entry("Grille_Upper", (0, ms.y_front(0, 0.73), 0.73),
              [0.63, 0.04, 0.15], "chrome 3-bar band"),
        entry("Plate_Front", (-0.15, ms.y_front(-0.15, 0.38), 0.38),
              [0.33, 0.01, 0.165], "offset left on lower grille"),
        entry("Plate_Rear", (-0.195, ms.y_rear(-0.195, 0.89), 0.89),
              [0.33, 0.01, 0.165], "offset left on tailgate"),
    ]
    for side, s in ((1.0, "R"), (-1.0, "L")):
        out.append(entry(f"Headlight_{s}",
                         (side * 0.51, ms.y_front(side * 0.51, 0.74), 0.74),
                         [0.41, 0.09, 0.17], "wedge band, projector at x=+-0.545"))
        out.append(entry(f"Fog_{s}",
                         (side * 0.565, ms.y_front(side * 0.565, 0.345), 0.345),
                         [0.124, 0.05, 0.124], "recess ring + lens"))
        out.append(entry(f"Taillight_{s}",
                         (side * 0.668, ms.y_rear(side * 0.668, 1.27), 1.27),
                         [0.105, 0.06, 0.62], "tall smoked corner lamp + wrap"))
        out.append(entry(f"Mirror_{s}", (side * 0.80, -0.795, 1.165),
                         [0.075, 0.15, 0.115], "mirror head"))
    return {"vehicle": "Suzuki Palette SW (MK21S) v2 master-surface prototype",
            "units": "metres",
            "blender_axes": "+X right, -Y forward, +Z up; origin ground/body centre",
            "three_axes": "+X forward, +Y up, +Z right",
            "conversion": "three=(-y,z,x), determinant -1 (flip winding)",
            "dimensions": {"length": ms.LENGTH, "width": ms.WIDTH,
                           "height": ms.HEIGHT, "wheelbase": ms.WHEELBASE,
                           "front_axle_y": ms.FRONT_AXLE_Y,
                           "rear_axle_y": ms.REAR_AXLE_Y},
            "mounts": out}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--output-dir", default=None)
    args = ap.parse_args(argv)
    here = os.path.dirname(os.path.abspath(__file__))
    out_dir = args.output_dir or os.path.join(os.path.dirname(here), "output")
    os.makedirs(out_dir, exist_ok=True)
    # checkpoint any existing v2 outputs
    existing = [f for f in os.listdir(out_dir) if "_v2" in f]
    if existing:
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        ck = os.path.join(out_dir, "checkpoints", stamp)
        os.makedirs(ck, exist_ok=True)
        for f in existing:
            shutil.copy2(os.path.join(out_dir, f), os.path.join(ck, f))
    setup_scene()
    build_shell()
    build_glass_and_pillars()
    build_roof_hood()
    build_front()
    build_rear()
    build_side()
    build_wheels()
    report = validate()
    print("VALIDATION", json.dumps({k: report[k] for k in
          ("dimensions_m", "dimension_error_pct", "evaluated_faces",
           "degenerate_faces")}))
    with open(os.path.join(out_dir, "PaletteSW_Validation_v2.json"), "w") as f:
        json.dump(report, f, indent=1)
    with open(os.path.join(out_dir, "PaletteSW_Mounts_v2.json"), "w") as f:
        json.dump(mounts(), f, indent=1)
    bpy.ops.wm.save_as_mainfile(
        filepath=os.path.join(out_dir, "PaletteSW_Body_Master_v2.blend"))
    # evaluated: apply modifiers on a copy
    dg = bpy.context.evaluated_depsgraph_get()
    for obj in list(bpy.data.objects):
        if obj.type == 'MESH' and obj.modifiers:
            ev = obj.evaluated_get(dg)
            obj.data = bpy.data.meshes.new_from_object(ev)
            obj.modifiers.clear()
    bpy.ops.wm.save_as_mainfile(
        filepath=os.path.join(out_dir, "PaletteSW_Body_Evaluated_v2.blend"))
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(out_dir, "PaletteSW_Body_Preview_v2.glb"),
        export_format='GLB')
    print("BUILD_V2_OK", out_dir)


if __name__ == "__main__":
    main()
