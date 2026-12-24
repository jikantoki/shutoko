"""bpy mesh construction helpers: loft, grid panel, ring frame, tube, lathe.

Import-safe without Blender (bpy=None) so pure helpers stay testable; every
function that touches the scene raises a clear error if bpy is missing.
All control meshes are quad-dominant; triangles appear only in end caps that
sit hidden behind bumpers / tailgate.
"""
from __future__ import annotations

import math

try:
    import bpy
    import bmesh
    from mathutils import Vector
except Exception:  # pragma: no cover - exercised on plain Linux python
    bpy = None
    bmesh = None
    Vector = None  # type: ignore

from config import CFG
from surface_utils import grid_faces

Vec3 = tuple[float, float, float]


def require_bpy() -> None:
    if bpy is None:
        raise RuntimeError("bpy is not available: run inside Blender "
                           "(blender --background --python src/build.py)")


# --- scene organisation ------------------------------------------------------
def ensure_collection(name: str, parent=None):
    require_bpy()
    coll = bpy.data.collections.get(name)
    if coll is None:
        coll = bpy.data.collections.new(name)
    parent = parent or bpy.context.scene.collection
    if coll.name not in [c.name for c in parent.children]:
        parent.children.link(coll)
    return coll


def link_object(obj, collection, parent=None):
    for coll in list(obj.users_collection):
        coll.objects.unlink(obj)
    collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def make_empty(name: str, location: Vec3, collection, parent=None,
               display: str = "PLAIN_AXES", size: float = 0.18):
    require_bpy()
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = display
    obj.empty_display_size = size
    obj.location = location
    return link_object(obj, collection, parent)


# --- modifiers (kept live in the master file: non-destructive) ---------------
def add_mirror(obj, axis_x: bool = True):
    mod = obj.modifiers.new("Mirror_X", "MIRROR")
    mod.use_axis[0] = axis_x
    mod.use_axis[1] = mod.use_axis[2] = False
    mod.use_clip = True
    mod.merge_threshold = 0.0005
    return mod


def add_subdiv(obj, levels: int | None = None):
    s = CFG.modifiers
    mod = obj.modifiers.new("Subdivision", "SUBSURF")
    mod.subdivision_type = "CATMULL_CLARK"
    mod.levels = s.subdiv_levels_viewport if levels is None else levels
    mod.render_levels = s.subdiv_levels_render if levels is None else levels
    mod.quality = 3
    mod.use_creases = True
    return mod


def add_bevel(obj, width: float | None = None, angle_deg: float = 32.0):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = CFG.modifiers.bevel_width if width is None else width
    mod.segments = CFG.modifiers.bevel_segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(angle_deg)
    mod.harden_normals = True
    return mod


def add_solidify(obj, thickness: float | None = None, offset: float = -1.0):
    mod = obj.modifiers.new("Solidify", "SOLIDIFY")
    mod.thickness = CFG.modifiers.solidify_panel if thickness is None else thickness
    mod.offset = offset
    mod.use_rim = True
    mod.solidify_mode = "EXTRUDE"
    return mod


def add_weighted_normal(obj):
    mod = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
    mod.mode = "FACE_AREA_WITH_ANGLE"
    mod.weight = 50
    mod.keep_sharp = True
    return mod


def set_edge_creases(mesh, crease_by_edge: dict[tuple[int, int], float]) -> None:
    """Creases via the Blender >=4.0 'crease_edge' attribute, with a bmesh
    layer fallback for older versions. Keys are (v0, v1) index pairs."""
    if not crease_by_edge:
        return
    wanted = {frozenset(k): v for k, v in crease_by_edge.items()}
    attr = mesh.attributes.get("crease_edge")
    if attr is None:
        try:
            attr = mesh.attributes.new(name="crease_edge", type="FLOAT", domain="EDGE")
        except Exception:
            attr = None
    if attr is not None:
        for i, edge in enumerate(mesh.edges):
            value = wanted.get(frozenset(edge.vertices[:]))
            if value is not None:
                attr.data[i].value = value
        return
    bm = bmesh.new()  # pragma: no cover - old Blender only
    bm.from_mesh(mesh)
    layer = bm.edges.layers.float.get("crease_edge") or bm.edges.layers.float.new("crease_edge")
    for edge in bm.edges:
        value = wanted.get(frozenset(v.index for v in edge.verts))
        if value is not None:
            edge[layer] = value
    bm.to_mesh(mesh)
    bm.free()


def weld_duplicates(verts: list[Vec3], faces: list[tuple[int, ...]],
                    precision: int = 6):
    """Merge coincident vertices (merged shells share outline rings; tube
    sections close on their first point). Pure; faces that collapse are
    dropped. Not applied when crease indices reference the raw ordering."""
    index_of: dict[tuple[float, float, float], int] = {}
    remap: list[int] = []
    welded: list[Vec3] = []
    for v in verts:
        key = tuple(round(c, precision) for c in v)
        if key not in index_of:
            index_of[key] = len(welded)
            welded.append(v)
        remap.append(index_of[key])
    out_faces = []
    for face in faces:
        mapped = tuple(remap[i] for i in face)
        if len(set(mapped)) == len(mapped):
            out_faces.append(mapped)
    return welded, out_faces


# --- core constructor ----------------------------------------------------------
def create_mesh_object(name: str, verts: list[Vec3], faces: list[tuple[int, ...]],
                       collection, parent=None, material=None,
                       mirror: bool = False, subdiv: bool | int = True,
                       solidify: float | None = None, bevel: float | None = None,
                       weighted_normal: bool = True,
                       creases: dict[tuple[int, int], float] | None = None,
                       smooth: bool = True):
    require_bpy()
    if not creases:
        verts, faces = weld_duplicates(verts, faces)
    mesh = bpy.data.meshes.new(name + "_Mesh")
    mesh.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    mesh.update(calc_edges=True)
    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True
    if creases:
        set_edge_creases(mesh, creases)
    if material is not None:
        mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    link_object(obj, collection, parent)
    # Modifier order matters: mirror first (half modelling), then thickness,
    # then subdivision smoothing, bevel last so it reads final curvature.
    if mirror:
        add_mirror(obj)
    if solidify:
        add_solidify(obj, solidify)
    if subdiv:
        add_subdiv(obj, None if subdiv is True else int(subdiv))
    if bevel:
        add_bevel(obj, bevel)
    if weighted_normal and CFG.modifiers.weighted_normal:
        add_weighted_normal(obj)
    return obj


# --- shape builders (vertex/face generation is pure and testable) -------------
def loft(sections: list[list[Vec3]], cap_start: bool = False,
         cap_end: bool = False):
    """Quad loft through equal-length sections. Returns (verts, faces, creases)
    where creases marks the first/last longitudinal edge rows if requested by
    the caller via crease_rows."""
    if len(sections) < 2:
        raise ValueError("loft needs >= 2 sections")
    count = len(sections[0])
    if any(len(s) != count for s in sections):
        raise ValueError("all loft sections must have equal point counts")
    verts = [p for section in sections for p in section]
    faces = []
    for r in range(len(sections) - 1):
        for c in range(count - 1):
            a = r * count + c
            faces.append((a, a + count, a + count + 1, a + 1))
    if cap_start:
        centre = tuple(sum(p[i] for p in sections[0]) / count for i in range(3))
        ci = len(verts)
        verts.append(centre)  # type: ignore[arg-type]
        for c in range(count - 1):
            faces.append((ci, c + 1, c))
    if cap_end:
        base = (len(sections) - 1) * count
        centre = tuple(sum(p[i] for p in sections[-1]) / count for i in range(3))
        ci = len(verts)
        verts.append(centre)  # type: ignore[arg-type]
        for c in range(count - 1):
            faces.append((ci, base + c, base + c + 1))
    return verts, faces


def longitudinal_creases(section_count: int, points_per_section: int,
                         rows: dict[int, float]) -> dict[tuple[int, int], float]:
    """Crease dict for loft edges running along Y at given section rows."""
    creases: dict[tuple[int, int], float] = {}
    for row, value in rows.items():
        for s in range(section_count - 1):
            a = s * points_per_section + row
            creases[(a, a + points_per_section)] = value
    return creases


def grid_panel(rows_points: list[list[Vec3]], flip: bool = False):
    rows = len(rows_points)
    cols = len(rows_points[0])
    if any(len(r) != cols for r in rows_points):
        raise ValueError("grid rows must have equal length")
    verts = [p for row in rows_points for p in row]
    return verts, grid_faces(rows, cols, flip=flip)


def ring_frame(outer: list[Vec3], inner: list[Vec3]):
    """Frame between an outer outline and a real inner opening, with a
    mid support ring so subdivision does not shrink the opening shut."""
    if len(outer) != len(inner):
        raise ValueError("outer/inner ring counts must match")
    from surface_utils import ring_bridge_faces
    n = len(outer)
    mid = [tuple(o[k] + (i[k] - o[k]) * 0.5 for k in range(3))
           for o, i in zip(outer, inner)]
    # second support ring close to the opening edge holds its shape
    lip = [tuple(o[k] + (i[k] - o[k]) * 0.88 for k in range(3))
           for o, i in zip(outer, inner)]
    faces = (ring_bridge_faces(n, n, n)
             + [(n + i, n + (i + 1) % n, 2 * n + (i + 1) % n, 2 * n + i)
                for i in range(n)]
             + [(2 * n + i, 2 * n + (i + 1) % n, 3 * n + (i + 1) % n, 3 * n + i)
                for i in range(n)])
    return list(outer) + mid + lip + list(inner), faces


def tube_along_path(path: list[Vec3], half_w: float, half_h: float,
                    up_hint: Vec3 = (0.0, 0.0, 1.0)):
    """Rectangular-section tube (pillars, rails, chrome bars). Pure math."""
    def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
    def cross(a, b): return (a[1] * b[2] - a[2] * b[1],
                              a[2] * b[0] - a[0] * b[2],
                              a[0] * b[1] - a[1] * b[0])
    def norm(a):
        d = math.sqrt(sum(v * v for v in a)) or 1.0
        return tuple(v / d for v in a)
    sections = []
    for i, p in enumerate(path):
        if i == 0:
            tangent = sub(path[1], path[0])
        elif i == len(path) - 1:
            tangent = sub(path[-1], path[-2])
        else:
            tangent = sub(path[i + 1], path[i - 1])
        tangent = norm(tangent)
        side = norm(cross(up_hint, tangent))
        up = norm(cross(tangent, side))
        ring = []
        for sw, sh in ((1, 1), (-1, 1), (-1, -1), (1, -1)):
            ring.append(tuple(p[k] + side[k] * half_w * sw + up[k] * half_h * sh
                              for k in range(3)))
        sections.append(ring + [ring[0]])  # close the section for the loft
    return loft(sections, cap_start=True, cap_end=True)


def lathe_x(profile: list[tuple[float, float]], segments: int = 36):
    """Revolve an (x_offset, radius) profile around the X axis (tyres/rims)."""
    verts: list[Vec3] = []
    for i in range(segments):
        a = 2.0 * math.pi * i / segments
        for x_off, radius in profile:
            verts.append((x_off, radius * math.cos(a), radius * math.sin(a)))
    faces = []
    cols = len(profile)
    for i in range(segments):
        j = (i + 1) % segments
        for c in range(cols - 1):
            faces.append((i * cols + c, j * cols + c,
                          j * cols + c + 1, i * cols + c + 1))
    return verts, faces
