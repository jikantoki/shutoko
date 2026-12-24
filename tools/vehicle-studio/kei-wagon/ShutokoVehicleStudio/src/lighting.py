"""Studio lighting: big soft key/fill/rim area lights + neutral world.
Tuned with AgX + Medium Contrast so white paint keeps detail and black
paint does not crush (白飛び/黒潰れ抑制). No HDRI dependency."""
from __future__ import annotations

try:
    import bpy
    from mathutils import Vector
except Exception:  # pragma: no cover
    bpy = None
    Vector = None


def _area_light(name, location, target, energy, size_x, size_y, color):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.shape = "RECTANGLE"
    data.size = size_x
    data.size_y = size_y
    data.color = color
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    direction = Vector(target) - Vector(location)
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return obj


def create_lighting(collection, parent=None, ground_material=None):
    if bpy is None:
        raise RuntimeError("bpy required")
    scene = bpy.context.scene
    world = bpy.data.worlds.get("StudioWorld") or bpy.data.worlds.new("StudioWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.32, 0.33, 0.35, 1.0)
    bg.inputs["Strength"].default_value = 0.55
    scene.world = world

    lights = [
        # overhead softbox: the long highlight that reveals roof/hood crown
        _area_light("Light_TopSoftbox", (0.0, -0.2, 5.2), (0.0, 0.0, 0.8),
                    900.0, 5.5, 2.2, (1.0, 1.0, 1.0)),
        _area_light("Light_Key", (4.2, -3.4, 2.6), (0.0, -0.2, 0.8),
                    650.0, 3.2, 2.0, (1.0, 0.98, 0.95)),
        _area_light("Light_Fill", (-4.4, -1.2, 1.8), (0.0, 0.2, 0.8),
                    300.0, 3.2, 2.0, (0.94, 0.97, 1.0)),
        _area_light("Light_RimRear", (-2.6, 4.4, 2.8), (0.0, 0.6, 0.95),
                    520.0, 3.0, 1.4, (1.0, 1.0, 1.0)),
        # low front strip so the grille opening interior is readable
        _area_light("Light_GrilleStrip", (0.0, -3.6, 0.45), (0.0, -1.6, 0.45),
                    180.0, 2.6, 0.5, (1.0, 1.0, 1.0)),
    ]
    for obj in lights:
        collection.objects.link(obj)
        if parent is not None:
            obj.parent = parent

    # seamless studio floor (huge disc, matte) — excluded from GLB export
    bpy.ops.mesh.primitive_circle_add(vertices=48, radius=14.0,
                                      fill_type="NGON", location=(0, 0, 0))
    ground = bpy.context.active_object
    ground.name = "Studio_Ground"
    if ground_material is not None:
        ground.data.materials.append(ground_material)
    for coll in list(ground.users_collection):
        coll.objects.unlink(ground)
    collection.objects.link(ground)
    if parent is not None:
        ground.parent = parent
    return lights + [ground]
