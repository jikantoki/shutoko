"""Palette SW body prototype v3 (round-3 emergency rebuild).

Method change vs v2: the outer skin is built first as smooth parametric
panels (side / top / front / rear) sharing boundary curves; wheel arches
are CUT from the side skin (face discard) with a local lip + tub, so arch
shape cannot dome the fender or cave the quarter panel.

Usage:
  blender --background --factory-startup --python-exit-code 1 \
          --python src/build_v3.py -- [--output-dir DIR]
Outputs v3 names only; v1/v2 files are never overwritten.
"""
from __future__ import annotations
import argparse, json, math, os, shutil, sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import master_surface_v3 as ms
from master_surface_v3 import clamp, lerp, ss

import bpy
from mathutils import Vector

COLLECTIONS = {}
ROOT = None
MATS = {}


def make_materials():
    def mat(name, color, metallic=0.0, rough=0.4):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (*color, 1.0)
        b.inputs["Metallic"].default_value = metallic
        b.inputs["Roughness"].default_value = rough
        return m
    return {
        "Paint": mat("Paint", (0.90, 0.90, 0.91), 0.1, 0.30),
        "Glass": mat("Glass", (0.040, 0.060, 0.080), 0.0, 0.12),
        "GlassDark": mat("GlassDark", (0.025, 0.035, 0.045), 0.0, 0.10),
        "BlackTrim": mat("BlackTrim", (0.014, 0.014, 0.016), 0.0, 0.50),
        "BlackPlastic": mat("BlackPlastic", (0.028, 0.028, 0.031), 0.0, 0.70),
        "Chrome": mat("Chrome", (0.85, 0.87, 0.89), 1.0, 0.16),
        "GrilleDark": mat("GrilleDark", (0.010, 0.010, 0.012), 0.0, 0.85),
        "LampLens": mat("LampLens", (0.22, 0.27, 0.31), 0.2, 0.10),
        "LampInner": mat("LampInner", (0.75, 0.78, 0.80), 0.9, 0.22),
        "TailLens": mat("TailLens", (0.16, 0.045, 0.050), 0.1, 0.18),
        "Reflector": mat("Reflector", (0.45, 0.03, 0.03), 0.0, 0.30),
        "PlateWhite": mat("PlateWhite", (0.95, 0.83, 0.25), 0.0, 0.50),
        "Tyre": mat("Tyre", (0.012, 0.012, 0.013), 0.0, 0.92),
        "RimSilver": mat("RimSilver", (0.72, 0.74, 0.76), 0.9, 0.30),
        "RimBlack": mat("RimBlack", (0.04, 0.04, 0.045), 0.4, 0.50),
        "GapDark": mat("GapDark", (0.008, 0.008, 0.009), 0.0, 0.90),
        "InnerDark": mat("InnerDark", (0.018, 0.018, 0.020), 0.0, 0.95),
    }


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
               smooth=True, solidify=0.0, bevel=0.0, flip=False):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(v) for v in verts], [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    COLLECTIONS[collection].objects.link(obj)
    obj.parent = ROOT
    if material and material in MATS:
        mesh.materials.append(MATS[material])
    if flip:
        for p in mesh.polygons:
            p.flip()
    if smooth:
        for p in mesh.polygons:
            p.use_smooth = True
        try:
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.shade_auto_smooth(angle=math.radians(40))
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


def grid_patch(name, nu, nv, fn, discard=None, **kw):
    verts = []
    for j in range(nv + 1):
        for i in range(nu + 1):
            verts.append(fn(i / nu, j / nv))
    faces = []
    for j in range(nv):
        for i in range(nu):
            a = j * (nu + 1) + i
            if discard:
                cx = sum(verts[k][0] for k in (a, a + 1, a + nu + 2, a + nu + 1)) / 4
                cy = sum(verts[k][1] for k in (a, a + 1, a + nu + 2, a + nu + 1)) / 4
                cz = sum(verts[k][2] for k in (a, a + 1, a + nu + 2, a + nu + 1)) / 4
                if discard(cx, cy, cz):
                    continue
            faces.append((a, a + 1, a + nu + 2, a + nu + 1))
    return add_object(name, verts, faces, **kw)


def strip(name, rows, **kw):
    """rows: list of vertex rows (each a list of points, same length)."""
    verts, faces = [], []
    for row in rows:
        verts.extend(row)
    n = len(rows[0])
    for j in range(len(rows) - 1):
        for i in range(n - 1):
            a = j * n + i
            faces.append((a, a + 1, a + n + 1, a + n))
    return add_object(name, verts, faces, **kw)


def ribbon(name, path, width, offset_fn, **kw):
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
        vertices=40, radius=radius, depth=depth, location=centre, rotation=rot)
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


# ------------------------------------------------------------------- skin
def build_side_skin():
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        def fn(u, v, side=side):
            y = lerp(-1.600, 1.600, u)
            top = ms.side_top_z(y)
            z = lerp(0.168, top, v)
            return ms.side_point(y, z, side, 0.0)
        grid_patch(f"Body_Side_{sname}", 400, 128, fn,
                   discard=lambda x, y, z: ms.in_arch(y, z),
                   material="Paint", flip=(side < 0))
        # arch lip: outer edge on skin, rolled inward; covers the cut edge
        for axle, aname in ((ms.FRONT_AXLE_Y, "F"), (ms.REAR_AXLE_Y, "R")):
            rows = []
            for grow, inset in ((0.046, -0.0015), (0.004, 0.004),
                                (-0.010, 0.030), (-0.016, 0.062)):
                row = []
                for i in range(49):
                    ang = lerp(-0.06, math.pi + 0.06, i / 48)
                    row.append(ms.arch_edge_point(axle, ang, side,
                                                  inset=inset, grow=grow))
                rows.append(row)
            strip(f"ArchLip_{aname}{sname}", rows, material="Paint",
                  flip=(side < 0))
            # inner tub
            def tub(u, v, axle=axle, side=side):
                ang = lerp(-0.12, math.pi + 0.12, u)
                r = 0.352
                y = axle + r * math.cos(ang)
                z = ms.TYRE_R + r * math.sin(ang)
                x = side * lerp(0.455, 0.688, v)
                return (x, y, max(z, 0.155))
            grid_patch(f"WheelTub_{aname}{sname}", 36, 3, tub,
                       material="InnerDark", flip=True)
    # floor / underside closing panel
    grid_patch("Body_Floor", 10, 24,
               lambda u, v: (lerp(-0.66, 0.66, u), lerp(-1.55, 1.55, v), 0.165),
               material="InnerDark", flip=True)


def build_top():
    # hood
    grid_patch("Hood", 44, 64,
               lambda u, v: ms.top_point(lerp(-1.600, -0.955, v), lerp(-1, 1, u)),
               material="Paint")
    # roof
    grid_patch("Roof", 44, 110,
               lambda u, v: ms.top_point(lerp(-0.475, 1.555, v), lerp(-1, 1, u)),
               material="Paint")
    # hood press lines (subtle raised ribbons following the surface)
    for side in (1.0, -1.0):
        path = []
        for i in range(25):
            y = lerp(-1.52, -1.00, i / 24)
            x, yy, z = ms.top_point(y, side * 0.74)
            path.append((x, yy, z + 0.0012))
        ribbon(f"HoodPress_{'R' if side > 0 else 'L'}", path, 0.016,
               lambda p, t: Vector((1, 0, 0)), material="Paint")
    # cowl strip at windshield base
    grid_patch("Cowl", 36, 6,
               lambda u, v: (lerp(-0.645, 0.645, u),
                             lerp(-0.985, -0.925, v),
                             lerp(0.995, 1.030, v)
                             - 0.030 * abs(lerp(-1, 1, u)) ** 2.6),
               material="BlackPlastic")


def build_glasshouse():
    # windshield following top profile, narrower than body, black border
    def ws(name, widen, dz, material):
        def fn(u, v):
            y = lerp(-0.940, -0.462, v)
            uu = lerp(-1, 1, u)
            x, yy, z = ms.top_point(y, uu * 0.985)
            x *= (0.672 + widen) / 0.655 if abs(uu) > 0.01 else 1.0
            x = clamp(x, -(0.672 + widen), 0.672 + widen)
            # taper width toward roof
            x *= lerp(1.0, 0.905, v)
            return (x, yy - 0.002, z + dz)
        grid_patch(name, 44, 40, fn, material=material, collection="GLASS")
    ws("WindshieldBorder", 0.016, 0.0015, "BlackTrim")
    ws("Windshield", 0.0, 0.0040, "Glass")
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        # side glass + pillars on the tumblehome surface
        def glass_patch(name, y0, y1, material, yf=None, yr=None):
            def fn(u, v):
                z = lerp(ms.WINDOW_BOT_Z, ms.WINDOW_TOP_Z, v)
                ya = yf(z) if yf else y0
                yb = yr(z) if yr else y1
                y = lerp(ya, yb, u)
                x = ms.half_width(y, z) + 0.004
                return (side * x, y, z)
            grid_patch(name, 36, 24, fn, material=material,
                       collection="GLASS", flip=(side < 0))
        glass_patch(f"Glass_F{sname}", -0.870, 0.150, "Glass",
                    yf=lambda z: ms.front_window_front_y(z))
        glass_patch(f"Glass_R{sname}", 0.262, 0.970, "GlassDark")
        glass_patch(f"QuarterGlass_{sname}", 1.062, 1.462, "GlassDark",
                    yr=lambda z: lerp(1.462, 1.425,
                                      ss((z - ms.WINDOW_BOT_Z) / 0.5)))
        for pname, (py0, py1) in ms.PILLARS.items():
            glass_patch(f"Pillar_{pname}{sname}", py0, py1,
                        "BlackTrim" if pname in "BC" else "Paint")
        # A-pillar bridge: windshield edge curve -> side glass front edge
        rows = []
        for k in range(5):
            t = k / 4
            row = []
            for i in range(33):
                v = i / 32
                z = lerp(1.020, 1.662, v)
                # windshield edge point at this height (approx by profile)
                y_ws = lerp(-0.925, -0.470, ss((z - 1.020) / 0.620))
                x_ws = lerp(0.612, 0.545, ss((z - 1.020) / 0.620))
                y_sd = ms.front_window_front_y(clamp(z, ms.WINDOW_BOT_Z,
                                                     ms.WINDOW_TOP_Z)) - 0.004
                if z < ms.WINDOW_BOT_Z:
                    y_sd = lerp(-0.930, -0.874, ss((z - 1.020) / 0.085))
                x_sd = ms.half_width(y_sd, clamp(z, 0.9, 1.66)) + 0.003
                x = lerp(x_ws, x_sd, t)
                y = lerp(y_ws, y_sd, t)
                # slight crown so the pillar reads as a rounded post
                x += 0.006 * math.sin(math.pi * t)
                row.append((side * x, y, z))
            rows.append(row)
        strip(f"Pillar_A{sname}", rows, material="Paint", flip=(side < 0))
        # roof rail bridge: window top -> roof edge
        rows = []
        for k in range(4):
            t = k / 3
            row = []
            for i in range(61):
                y = lerp(-0.470, 1.580, i / 60)
                x0 = ms.half_width(y, ms.WINDOW_TOP_Z) + 0.003
                z0 = ms.WINDOW_TOP_Z + 0.004
                x1, _, z1 = ms.top_point(y, side * 0.995)
                x = lerp(x0, abs(x1), t) + 0.004 * math.sin(math.pi * t)
                z = lerp(z0, z1, t)
                row.append((side * x, y, z))
            rows.append(row)
        strip(f"RoofRail_{sname}", rows, material="Paint", flip=(side < 0))
        # beltline chrome/black strip under side glass
        path = []
        for i in range(49):
            y = lerp(-0.860, 1.470, i / 48)
            path.append((side * (ms.half_width(y, 1.092) + 0.004), y, 1.092))
        ribbon(f"BeltlineTrim_{sname}", path, 0.020,
               lambda p, t: Vector((0, 0, 1)), material="BlackTrim")
    # dark interior block so glass never shows a hollow shell
    box("InteriorBlock", (0, 0.38, 0.92), (1.12, 1.86, 1.10),
        material="InnerDark", bevel=0.05, collection="REFERENCE")


# ------------------------------------------------------------------- front
def front_patch(name, x0, x1, zbot, ztop, offset, material, nu=36, nv=16,
                collection="MOUNTS"):
    def fn(u, v):
        x = lerp(x0, x1, u)
        z = lerp(zbot(x) if callable(zbot) else zbot,
                 ztop(x) if callable(ztop) else ztop, v)
        return ms.front_point(x, z, offset)
    grid_patch(name, nu, nv, fn, material=material, collection=collection)


def build_front():
    # front face skin (bumper + mask area), one smooth panel
    def _front_cut(x, y, z):
        # lower grille trapezoid opening
        if 0.278 < z < 0.598:
            hw = lerp(0.372, 0.455, ss((z - 0.285) / 0.300))
            if abs(x) < hw:
                return True
        # fog lamp circular openings
        for fx in (0.560, -0.560):
            if (x - fx) ** 2 + (z - 0.348) ** 2 < 0.078 ** 2:
                return True
        return False
    grid_patch("Bumper_Front", 150, 88,
               lambda u, v: ms.front_point(lerp(-0.735, 0.735, u),
                                           lerp(0.168, 0.878, v), 0.0),
               discard=_front_cut, material="Paint")
    # lower grille: recessed dark trapezoid + frame + honeycomb
    def hw(z):
        return lerp(0.375, 0.458, ss((z - 0.285) / 0.300))
    front_patch("Grille_Lower_Recess", -0.462, 0.462,
                lambda x: 0.285 + 0.055 * ss((abs(x) - 0.29) / 0.17),
                lambda x: 0.592 - 0.038 * ss((abs(x) - 0.33) / 0.13),
                -0.018, "GrilleDark", nu=44, nv=20)
    # recess walls: outline ring from skin to recess depth
    outline = []
    for i in range(25):
        x = lerp(-0.462, 0.462, i / 24)
        outline.append((x, 0.600 - 0.038 * ss((abs(x) - 0.33) / 0.13)))
    for i in range(1, 13):
        z = lerp(0.585, 0.305, i / 12)
        outline.append((hw(z) + 0.006, z))
    for i in range(25):
        x = lerp(0.398, -0.398, i / 24)
        outline.append((x, 0.272 + 0.045 * ss((abs(x) - 0.27) / 0.13)))
    for i in range(1, 13):
        z = lerp(0.305, 0.585, i / 12)
        outline.append((-hw(z) - 0.006, z))
    rows = [[ms.front_point(x, z, off) for (x, z) in outline]
            for off in (0.004, -0.008, -0.018)]
    strip("Grille_Lower_Walls", rows, material="BlackPlastic")
    ribbon("Grille_Lower_Frame",
           [ms.front_point(x, z, 0.005) for (x, z) in outline] +
           [ms.front_point(outline[0][0], outline[0][1], 0.005)],
           0.020, lambda p, t: Vector((-t.z, 0, t.x)), material="Paint",
           collection="MOUNTS")
    # honeycomb bars inside the recess
    verts, faces = [], []

    def bar(p0, p1, w=0.0032):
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
    z = 0.310
    while z < 0.575:
        h = hw(z) - 0.012
        for i in range(20):
            bar(ms.front_point(lerp(-h, h, i / 20), z, -0.012),
                ms.front_point(lerp(-h, h, (i + 1) / 20), z, -0.012))
        z += 0.026
    x = -0.43
    while x < 0.435:
        for i in range(10):
            z0 = lerp(0.300, 0.580, i / 10)
            z1 = lerp(0.300, 0.580, (i + 1) / 10)
            if abs(x) < hw(z0) - 0.015:
                bar(ms.front_point(x, z0, -0.012),
                    ms.front_point(x, z1, -0.012))
        x += 0.030
    add_object("Grille_Honeycomb", verts, faces, collection="MOUNTS",
               material="BlackPlastic")
    front_patch("Plate_Front", -0.310, 0.020, 0.305, 0.468, -0.006,
                "PlateWhite", nu=10, nv=5)
    # upper grille band + chrome bars + emblem
    front_patch("Grille_Upper", -0.312, 0.312, 0.660, 0.798, 0.002,
                "GrilleDark", nu=36, nv=12)
    for i, z in enumerate((0.692, 0.730, 0.768)):
        path = [ms.front_point(lerp(-0.300, 0.300, k / 20), z, 0.008)
                for k in range(21)]
        ribbon(f"Grille_Chrome_{i}", path, 0.019,
               lambda p, t: Vector((0, 0, 1)), material="Chrome",
               collection="MOUNTS")
    disc("Emblem", ms.front_point(0.0, 0.730, 0.004), 0.031, 'Y', 0.008,
         material="Chrome")
    # headlights: wedge lens band continuous with grille, rising outward
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        x0, x1 = (0.300, 0.712) if side > 0 else (-0.712, -0.300)
        front_patch(f"Headlight_{sname}", x0, x1,
                    lambda x: 0.652 + 0.052 * ss((abs(x) - 0.42) / 0.29),
                    lambda x: 0.796 + 0.058 * ss((abs(x) - 0.40) / 0.31),
                    0.004, "LampLens", nu=36, nv=12)
        px = side * 0.540
        disc(f"Projector_{sname}", ms.front_point(px, 0.748, 0.001),
             0.051, 'Y', 0.008, material="LampInner")
        disc(f"ProjectorLens_{sname}", ms.front_point(px, 0.748, 0.004),
             0.039, 'Y', 0.006, material="Glass")
        disc(f"Indicator_{sname}",
             ms.front_point(side * 0.372, 0.728, 0.001),
             0.033, 'Y', 0.007, material="LampInner")
        # fog lamp: real recess bowl (lathe rings into the bumper) + lens
        fx, fz = side * 0.560, 0.348
        centre = Vector(ms.front_point(fx, fz, 0.0))
        rows = []
        for r, depth in ((0.082, -0.002), (0.070, 0.018), (0.055, 0.034),
                         (0.046, 0.042)):
            row = []
            for i in range(33):
                a = 2 * math.pi * i / 32
                px_ = fx + r * math.cos(a)
                pz_ = fz + r * math.sin(a)
                p = Vector(ms.front_point(px_, pz_, 0.0))
                p.y += depth
                row.append(tuple(p))
            rows.append(row)
        strip(f"FogRecess_{sname}", rows, material="BlackPlastic",
              collection="MOUNTS")
        disc(f"Fog_{sname}", (centre.x, centre.y + 0.040, centre.z),
             0.042, 'Y', 0.010, material="LampLens")
    # bumper split line + lower lip
    for name, zc, wdt in (("BumperFront_Line", 0.628, 0.006),
                          ("BumperFront_Lip", 0.212, 0.012)):
        path = []
        for k in range(45):
            x = lerp(-0.70, 0.70, k / 44)
            path.append(ms.front_point(
                x, zc + 0.018 * (abs(x) / 0.70) ** 2, 0.0015))
        ribbon(name, path, wdt, lambda p, t: Vector((0, 0, 1)),
               material="GapDark")


# -------------------------------------------------------------------- rear
def rear_patch(name, x0, x1, zbot, ztop, offset, material, nu=36, nv=16,
               collection="MOUNTS"):
    def fn(u, v):
        x = lerp(x0, x1, u)
        z = lerp(zbot(x) if callable(zbot) else zbot,
                 ztop(x) if callable(ztop) else ztop, v)
        return ms.rear_point(x, z, offset)
    grid_patch(name, nu, nv, fn, material=material, collection=collection,
               flip=True)


def build_rear():
    grid_patch("Tailgate", 110, 90,
               lambda u, v: ms.rear_point(lerp(-0.735, 0.735, u),
                                          lerp(0.168, 1.668, v), 0.0),
               material="Paint", flip=True)
    # rear glass with centre-dipping bottom edge + black border
    for name, hw_, dz, off, material in (
            ("RearGlassBorder", 0.612, -0.016, 0.0025, "BlackTrim"),
            ("RearGlass", 0.585, 0.0, 0.0050, "GlassDark")):
        def fn(u, v, hw_=hw_, dz=dz, off=off):
            x = lerp(-hw_, hw_, u)
            zbot = 1.048 - 0.058 * (1 - (x / hw_) ** 2) + dz
            z = lerp(zbot, 1.600 - dz, v)
            return ms.rear_point(x, z, off)
        grid_patch(name, 44, 30, fn, material=material, collection="GLASS",
                   flip=True)
    # tailgate gap outline
    outline = []
    for i in range(25):
        x = lerp(-0.620, 0.620, i / 24)
        outline.append(ms.rear_point(
            x, 1.020 - 0.052 * (1 - (x / 0.620) ** 2), 0.0015))
    for i in range(1, 13):
        outline.append(ms.rear_point(0.630, lerp(0.995, 0.545, i / 12), 0.0015))
    for i in range(25):
        x = lerp(0.595, -0.595, i / 24)
        outline.append(ms.rear_point(x, 0.525 + 0.028 * (abs(x) / 0.595) ** 2,
                                     0.0015))
    for i in range(1, 13):
        outline.append(ms.rear_point(-0.630, lerp(0.545, 0.995, i / 12), 0.0015))
    ribbon("Tailgate_Gap", outline + [outline[0]], 0.007,
           lambda p, t: Vector((-t.z, 0, t.x)), material="GapDark")
    rear_patch("PlateRecess_Rear", -0.372, -0.018, 0.788, 0.982, 0.0015,
               "BlackPlastic", nu=14, nv=8)
    rear_patch("Plate_Rear", -0.358, -0.032, 0.803, 0.967, 0.007,
               "PlateWhite", nu=10, nv=5)
    rear_patch("TailgateHandle", -0.258, -0.132, 0.698, 0.758, 0.002,
               "BlackPlastic", nu=10, nv=4)
    path = [ms.rear_point(lerp(-0.335, -0.055, k / 10), 0.993, 0.003)
            for k in range(11)]
    ribbon("PlateLamp", path, 0.016, lambda p, t: Vector((0, 0, 1)),
           material="Chrome", collection="MOUNTS")
    disc("Emblem_Rear", ms.rear_point(0.0, 1.000, 0.004), 0.027, 'Y', 0.008,
         material="Chrome")
    # tail lamps hugging rear face + side wrap (no protruding plate)
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        x0, x1 = (0.608, 0.714) if side > 0 else (-0.714, -0.608)
        rear_patch(f"Taillight_{sname}", x0, x1,
                   lambda x: 0.972 + 0.02 * ss((abs(x) - 0.64) / 0.07),
                   lambda x: 1.578 - 0.03 * ss((abs(x) - 0.64) / 0.07),
                   0.0035, "TailLens", nu=12, nv=30)
        # side wrap following the side skin
        def wrap(u, v, side=side):
            y = lerp(1.470, 1.592, u)
            z = lerp(0.995, 1.555, v)
            return (side * (ms.half_width(y, z) + 0.0018), y, z)
        grid_patch(f"TaillightWrap_{sname}", 14, 30, wrap,
                   material="TailLens", collection="MOUNTS",
                   flip=(side < 0))
        rx = side * 0.540
        rear_patch(f"ReflectorRecess_{sname}", rx - 0.088, rx + 0.088,
                   0.318, 0.386, 0.0015, "BlackPlastic", nu=12, nv=4)
        rear_patch(f"Reflector_{sname}", rx - 0.072, rx + 0.072,
                   0.330, 0.374, 0.006, "Reflector", nu=12, nv=4)
    for name, zc in (("BumperRear_Line", 0.500), ("BumperRear_Lift", 0.262)):
        path = []
        for k in range(45):
            x = lerp(-0.69, 0.69, k / 44)
            path.append(ms.rear_point(
                x, zc + 0.022 * (abs(x) / 0.69) ** 2, 0.0015))
        ribbon(name, path, 0.007, lambda p, t: Vector((0, 0, 1)),
               material="GapDark")
    box("RearWiper", (0.10, ms.y_rear(0.10, 1.12) + 0.018, 1.17),
        (0.011, 0.011, 0.33), rot=(0, math.radians(16), 0),
        material="BlackTrim", bevel=0.003)
    # spoiler: roof extension with thickness
    def spoiler(u, v):
        x = lerp(-0.595, 0.595, u)
        taper = 1.0 - 0.22 * (abs(x) / 0.595) ** 3
        y = lerp(1.455, 1.455 + 0.200 * taper, v)
        z = lerp(1.714, 1.690, v) - 0.026 * (abs(x) / 0.595) ** 2
        return (x, y, z)
    grid_patch("Spoiler", 36, 8, spoiler, material="Paint", solidify=0.015)
    rear_patch("HighMountStop", -0.135, 0.135, 1.648, 1.676, 0.003,
               "Reflector", nu=10, nv=3)


# -------------------------------------------------------------------- side
def build_side_detail():
    for side, sname in ((1.0, "R"), (-1.0, "L")):
        for dname, (y0, y1, z0, z1) in ms.DOORS.items():
            pts = []
            for i in range(17):
                pts.append(ms.side_point(lerp(y0, y1, i / 16), z1, side, 0.0025))
            for i in range(1, 13):
                pts.append(ms.side_point(y1, lerp(z1, z0, i / 12), side, 0.0025))
            for i in range(17):
                pts.append(ms.side_point(lerp(y1, y0, i / 16), z0, side, 0.0025))
            for i in range(1, 13):
                pts.append(ms.side_point(y0, lerp(z0, z1, i / 12), side, 0.0025))
            ribbon(f"DoorGap_{dname}_{sname}", pts + [pts[0]], 0.006,
                   lambda p, t: Vector((0, -t.z, t.y)).normalized()
                   if abs(t.y) + abs(t.z) > 0.1 else Vector((0, 1, 0)),
                   material="GapDark")
            hy = ms.HANDLES[dname]
            hx = side * (ms.half_width(hy, 0.938) + 0.008)
            box(f"Handle_{dname}_{sname}", (hx, hy, 0.938),
                (0.022, 0.140, 0.028), material="Paint", bevel=0.009)
        # sliding rail: groove + lips on the quarter skin
        ry0, ry1, rz = ms.RAIL
        for dz, wdt, off, material, nm in (
                (0.0, 0.016, 0.002, "GapDark", "Groove"),
                (0.019, 0.011, 0.004, "Paint", "LipTop"),
                (-0.019, 0.011, 0.004, "Paint", "LipBot")):
            path = []
            for i in range(25):
                y = lerp(ry0, ry1, i / 24)
                path.append((side * (ms.half_width(y, rz + dz) + off),
                             y, rz + dz))
            ribbon(f"SlideRail{nm}_{sname}", path, wdt,
                   lambda p, t: Vector((0, 0, 1)), material=material)
        # side skirt line (continuous, between arches)
        path = []
        for i in range(41):
            y = lerp(-0.815, 0.860, i / 40)
            path.append((side * (ms.half_width(y, 0.298) + 0.002), y, 0.298))
        ribbon(f"SideSkirtLine_{sname}", path, 0.007,
               lambda p, t: Vector((0, 0, 1)), material="GapDark")
        # mirror
        box(f"MirrorStalk_{sname}", (side * 0.740, -0.795, 1.118),
            (0.085, 0.032, 0.028), material="BlackTrim", bevel=0.008)
        box(f"Mirror_{sname}", (side * 0.798, -0.790, 1.168),
            (0.072, 0.145, 0.112), material="Paint", bevel=0.020,
            collection="MOUNTS")
        box(f"MirrorGlass_{sname}", (side * 0.798, -0.790 + 0.074, 1.168),
            (0.060, 0.006, 0.095), material="Glass", bevel=0.010,
            collection="MOUNTS")
    # fuel flap left quarter, flush disc + gap ring
    disc("FuelFlap", (-(ms.half_width(1.315, 0.885) + 0.001), 1.315, 0.885),
         0.060, 'X', 0.005, material="Paint", collection="BODY")
    box("Antenna", (0.0, 1.355, 1.792), (0.007, 0.007, 0.125),
        rot=(math.radians(14), 0, 0), material="BlackTrim", bevel=0.003)


def build_wheels():
    for name, axle, track in (("F", ms.FRONT_AXLE_Y, ms.TRACK_F),
                              ("R", ms.REAR_AXLE_Y, ms.TRACK_R)):
        for side, sname in ((1.0, "R"), (-1.0, "L")):
            cx = side * track / 2.0
            prof = [(-0.0825, 0.180), (-0.0825, 0.238), (-0.062, 0.262),
                    (-0.030, 0.2685), (0.030, 0.2685), (0.062, 0.262),
                    (0.0825, 0.238), (0.0825, 0.180)]
            verts, faces = [], []
            seg = 48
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
            disc(f"Wheel_{name}{sname}_Rim",
                 (cx + side * 0.045, axle, ms.TYRE_R),
                 0.178, 'X', 0.070, material="RimBlack",
                 collection="REFERENCE")
            for k in range(5):
                for sgn in (-1, 1):
                    ang = 2 * math.pi * k / 5 + sgn * 0.16
                    sy = axle + 0.098 * math.cos(ang)
                    sz = ms.TYRE_R + 0.098 * math.sin(ang)
                    box(f"Spoke_{name}{sname}_{k}{sgn}",
                        (cx + side * 0.082, sy, sz), (0.022, 0.045, 0.175),
                        rot=(ang + math.pi / 2, 0, 0), material="RimSilver",
                        bevel=0.008, collection="REFERENCE")
            disc(f"Wheel_{name}{sname}_Hub",
                 (cx + side * 0.085, axle, ms.TYRE_R),
                 0.042, 'X', 0.024, material="RimSilver",
                 collection="REFERENCE")
            empty = bpy.data.objects.new(f"Wheel_{name}{sname}", None)
            COLLECTIONS["WHEEL_ANCHORS"].objects.link(empty)
            empty.parent = ROOT
            empty.location = (cx, axle, ms.TYRE_R)
            empty.empty_display_size = 0.1


def validate():
    dg = bpy.context.evaluated_depsgraph_get()
    total = degenerate = 0
    lo = [1e9] * 3
    hi = [-1e9] * 3
    per_object = {}
    skip = ("Spoke", "Wheel_", "Mirror", "Antenna", "Handle_", "RearWiper",
            "Emblem", "Projector", "Fog", "Indicator", "Plate",
            "HighMount", "InteriorBlock")
    for obj in bpy.data.objects:
        if obj.type != 'MESH':
            continue
        ev = obj.evaluated_get(dg)
        mesh = ev.to_mesh()
        faces = len(mesh.polygons)
        degen = sum(1 for p in mesh.polygons if p.area < 1e-10)
        total += faces
        degenerate += degen
        per_object[obj.name] = {"faces": faces, "degenerate": degen}
        if not obj.name.startswith(skip):
            for v in mesh.vertices:
                w = ev.matrix_world @ v.co
                for i in range(3):
                    lo[i] = min(lo[i], w[i])
                    hi[i] = max(hi[i], w[i])
        ev.to_mesh_clear()
    dims = [hi[0] - lo[0], hi[1] - lo[1], hi[2]]
    target = [ms.WIDTH, ms.LENGTH, ms.HEIGHT]
    return {"bbox_min": [round(v, 4) for v in lo],
            "bbox_max": [round(v, 4) for v in hi],
            "dimensions_m": {"width": round(dims[0], 4),
                             "length": round(dims[1], 4),
                             "height": round(dims[2], 4)},
            "dimension_error_pct": {
                k: round(100 * (d - t) / t, 3)
                for k, d, t in zip(("width", "length", "height"),
                                   dims, target)},
            "wheelbase_m": ms.WHEELBASE,
            "evaluated_faces": total, "degenerate_faces": degenerate,
            "per_object": per_object}


def mounts():
    def entry(name, centre, size, note):
        return {"name": name,
                "centre_blender": [round(v, 4) for v in centre],
                "centre_three": [round(-centre[1], 4), round(centre[2], 4),
                                 round(centre[0], 4)],
                "size_blender_xyz": size, "note": note}
    out = [entry("Grille_Lower", (0, ms.y_front(0, 0.44), 0.44),
                 [0.92, 0.07, 0.33], "trapezoid recess + honeycomb"),
           entry("Grille_Upper", (0, ms.y_front(0, 0.73), 0.73),
                 [0.62, 0.04, 0.14], "chrome 3-bar"),
           entry("Plate_Front", (-0.145, ms.y_front(-0.145, 0.39), 0.39),
                 [0.33, 0.01, 0.165], "offset left"),
           entry("Plate_Rear", (-0.195, ms.y_rear(-0.195, 0.89), 0.89),
                 [0.33, 0.01, 0.165], "offset left")]
    for side, s in ((1.0, "R"), (-1.0, "L")):
        out.append(entry(f"Headlight_{s}",
                         (side * 0.505, ms.y_front(side * 0.505, 0.74), 0.74),
                         [0.41, 0.09, 0.17], "wedge band"))
        out.append(entry(f"Fog_{s}",
                         (side * 0.560, ms.y_front(side * 0.560, 0.348), 0.348),
                         [0.164, 0.06, 0.164], "recess bowl + lens"))
        out.append(entry(f"Taillight_{s}",
                         (side * 0.661, ms.y_rear(side * 0.661, 1.27), 1.27),
                         [0.106, 0.06, 0.61], "corner lamp + side wrap"))
        out.append(entry(f"Mirror_{s}", (side * 0.798, -0.790, 1.168),
                         [0.072, 0.145, 0.112], "mirror head"))
    return {"vehicle": "Suzuki Palette SW v3 skin-first prototype",
            "units": "metres",
            "blender_axes": "+X right, -Y forward, +Z up",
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
    existing = [f for f in os.listdir(out_dir) if "_v3" in f and os.path.isfile(os.path.join(out_dir, f))]
    if existing:
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        ck = os.path.join(out_dir, "checkpoints", "v3_" + stamp)
        os.makedirs(ck, exist_ok=True)
        for f in existing:
            shutil.copy2(os.path.join(out_dir, f), os.path.join(ck, f))
    setup_scene()
    build_side_skin()
    build_top()
    build_glasshouse()
    build_front()
    build_rear()
    build_side_detail()
    build_wheels()
    report = validate()
    print("VALIDATION", json.dumps({k: report[k] for k in
          ("dimensions_m", "dimension_error_pct", "evaluated_faces",
           "degenerate_faces")}))
    with open(os.path.join(out_dir, "PaletteSW_Validation_v3.json"), "w") as f:
        json.dump(report, f, indent=1)
    with open(os.path.join(out_dir, "PaletteSW_Mounts_v3.json"), "w") as f:
        json.dump(mounts(), f, indent=1)
    bpy.ops.wm.save_as_mainfile(
        filepath=os.path.join(out_dir, "PaletteSW_Body_Master_v3.blend"))
    dg = bpy.context.evaluated_depsgraph_get()
    for obj in list(bpy.data.objects):
        if obj.type == 'MESH' and obj.modifiers:
            ev = obj.evaluated_get(dg)
            obj.data = bpy.data.meshes.new_from_object(ev)
            obj.modifiers.clear()
    bpy.ops.wm.save_as_mainfile(
        filepath=os.path.join(out_dir, "PaletteSW_Body_Evaluated_v3.blend"))
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(out_dir, "PaletteSW_Body_Preview_v3.glb"),
        export_format='GLB')
    print("BUILD_V3_OK", out_dir)


if __name__ == "__main__":
    main()
