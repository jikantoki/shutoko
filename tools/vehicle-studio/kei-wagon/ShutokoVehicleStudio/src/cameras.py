"""Studio / photo-match / close-up cameras.

Shot definitions are pure data (position, target, focal length, purpose).
Distance for the four photo-match shots is derived from the required
75-90 % frame fill instead of eyeballing, using the vehicle diagonal.
Blender axes: front of car is -Y.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from config import CFG

try:
    import bpy
    from mathutils import Vector
except Exception:  # pragma: no cover
    bpy = None
    Vector = None


@dataclass(frozen=True)
class Shot:
    name: str
    position: tuple[float, float, float]
    target: tuple[float, float, float]
    focal_mm: float
    kind: str          # "photo_match" | "closeup" | "studio"
    note: str = ""


def _distance_for_fill(focal_mm: float, fill: float | None = None) -> float:
    """Distance so the car's length fills `fill` of a 36 mm-wide sensor."""
    fill = CFG.render.frame_fill if fill is None else fill
    half_angle = math.atan(18.0 / focal_mm)
    return (CFG.length / 2.0) / (fill * math.tan(half_angle))


def photo_match_shots() -> list[Shot]:
    """Four canonical angles for overlaying on reference photos."""
    d_side = _distance_for_fill(50.0)
    d_34 = _distance_for_fill(55.0) * 0.92
    return [
        Shot("PhotoMatch_Front34", (d_34 * 0.62, -d_34 * 0.78, 1.45),
             (0.0, -0.15, 0.82), 55.0, "photo_match",
             "front 3/4: grille opening, lamp wrap, bonnet length"),
        Shot("PhotoMatch_Side", (d_side, 0.02, 0.92),
             (0.0, 0.02, 0.88), 50.0, "photo_match",
             "pure side: silhouette, WB, arch shapes, sliding rail"),
        Shot("PhotoMatch_Rear34", (d_34 * 0.62, d_34 * 0.78, 1.50),
             (0.0, 0.18, 0.88), 55.0, "photo_match",
             "rear 3/4: tailgate rake, vertical lamps, D pillar"),
        Shot("PhotoMatch_Front", (0.0, -_distance_for_fill(60.0), 0.95),
             (0.0, 0.0, 0.88), 60.0, "photo_match",
             "dead front: width/height ratio, lamp + grille alignment"),
    ]


def closeup_shots() -> list[Shot]:
    """Nine detail checks, one per engineering stage C-H."""
    return [
        Shot("Closeup_GrilleLower", (0.75, -3.05, 0.62), (0.0, -1.66, 0.39),
             70.0, "closeup", "工程C trapezoid opening depth + fins"),
        Shot("Closeup_FogRecess", (1.45, -2.60, 0.55), (0.575, -1.66, 0.34),
             70.0, "closeup", "工程C fog bowl, not a sticker"),
        Shot("Closeup_Headlight", (1.65, -2.75, 1.10), (0.50, -1.62, 0.79),
             70.0, "closeup", "工程D lamp outline + chrome bar"),
        Shot("Closeup_ArchFront", (2.30, -2.10, 0.70), (0.70, -1.18, 0.42),
             60.0, "closeup", "工程E front arch lip fold + tub"),
        Shot("Closeup_ArchRear", (2.30, 2.20, 0.70), (0.70, 1.22, 0.42),
             60.0, "closeup", "工程E rear arch, differs from front"),
        Shot("Closeup_SlidingRail", (2.55, 0.65, 1.05), (0.72, 1.10, 0.90),
             65.0, "closeup", "工程F rail groove depth"),
        Shot("Closeup_DoorGaps", (2.05, -0.55, 0.85), (0.73, 0.05, 0.72),
             60.0, "closeup", "工程F 4 mm shut lines, no thick black line"),
        Shot("Closeup_Taillight", (1.85, 3.05, 1.35), (0.62, 1.62, 1.10),
             70.0, "closeup", "工程G vertical lamp + reflector recess"),
        Shot("Closeup_GlassPillars", (2.60, -1.45, 1.60), (0.55, -0.35, 1.28),
             60.0, "closeup", "工程H screen rake, A/B pillars, tumblehome"),
    ]


def studio_shots() -> list[Shot]:
    d = _distance_for_fill(50.0)
    return [
        Shot("Studio_Hero", (d * 0.66, -d * 0.75, 1.60), (0.0, 0.0, 0.82),
             50.0, "studio", "hero 3/4 for clay/paint/zebra/wire passes"),
        Shot("Studio_Top", (0.0, -0.35, 7.2), (0.0, 0.02, 0.0),
             50.0, "studio", "plan view: taper, roof pinch"),
    ]


def all_shots() -> list[Shot]:
    return photo_match_shots() + closeup_shots() + studio_shots()


def create_cameras(collection, parent=None) -> dict:
    if bpy is None:
        raise RuntimeError("bpy required")
    cameras = {}
    for shot in all_shots():
        data = bpy.data.cameras.new(shot.name)
        data.lens = shot.focal_mm
        data.sensor_width = 36.0
        data.clip_start = 0.05
        data.clip_end = 60.0
        obj = bpy.data.objects.new(shot.name, data)
        obj.location = shot.position
        direction = Vector(shot.target) - Vector(shot.position)
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
        if parent is not None:
            obj.parent = parent
        cameras[shot.name] = obj
    return cameras
