"""Project-wide configuration for the Palette SW (MK21S) body prototype.

Coordinate convention (single source of truth, see coordinates.py)
-------------------------------------------------------------------
Blender scene : +X = vehicle RIGHT, -Y = vehicle FORWARD, +Z = UP.
                (Blender's usual "-Y forward / Z up" character convention.)
                Front bumper therefore sits at Y = -length/2, rear at +length/2.
                Left side of the car is -X, right side is +X.
Three.js game : +X = FORWARD, +Y = UP, +Z = RIGHT.
Conversion    : three = (-blender_y, blender_z, blender_x)
                NOTE det = -1: the game's (+X fwd, +Y up, +Z right) axis set
                is left-handed, Blender is right-handed, so any label-
                preserving map is a reflection. Converting mesh data by
                hand must flip triangle winding (or negate one axis);
                point/outline coordinates in the mount JSON are already
                in game axes. The preview GLB uses Blender's own glTF
                Y-up export and is NOT in game axes.
Origin        : ground directly below the body centre. Z=0 is the road,
                X=0 the centreline, Y=0 the midpoint of the overall length.
Units         : metres everywhere (scene unit scale is set to 1.0 / metric).
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field

# --- paths -----------------------------------------------------------------
SRC_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.dirname(SRC_DIR)
DEFAULT_OUTPUT_DIR = os.path.join(PROJECT_DIR, "output")
REPORTS_DIR = os.path.join(PROJECT_DIR, "reports")

MASTER_BLEND = "PaletteSW_Body_Master.blend"
EVALUATED_BLEND = "PaletteSW_Body_Evaluated.blend"
PREVIEW_GLB = "PaletteSW_Preview.glb"
MOUNTS_JSON = "PaletteSW_Mounts.json"
VALIDATION_JSON = "PaletteSW_Validation.json"

# --- naming (contract with the game side; do not rename casually) ----------
ROOT_NAME = "PALETTE_SW_ROOT"
COLLECTIONS = {
    "body": "BODY",
    "glass": "GLASS",
    "mounts": "MOUNTS",
    "wheel_anchors": "WHEEL_ANCHORS",
    "reference": "REFERENCE",   # tyre reference solids, hidden from export
    "studio": "STUDIO",         # cameras / lights / ground
}

# Blender -> Three.js rotation, row-major 3x3. three_i = sum_j M[i][j]*blender_j
BLENDER_TO_THREE_MATRIX = (
    (0.0, -1.0, 0.0),   # three X (forward) = -blender Y
    (0.0, 0.0, 1.0),    # three Y (up)      =  blender Z
    (1.0, 0.0, 0.0),    # three Z (right)   =  blender X
)
THREE_TO_BLENDER_MATRIX = (
    (0.0, 0.0, 1.0),    # blender X (right)   = three Z
    (-1.0, 0.0, 0.0),   # blender Y (rearward)= -three X
    (0.0, 1.0, 0.0),    # blender Z (up)      = three Y
)


@dataclass(frozen=True)
class ModifierSettings:
    """Non-destructive stack defaults. Master .blend keeps every modifier."""
    subdiv_levels_viewport: int = 2
    subdiv_levels_render: int = 2
    bevel_width: float = 0.004          # 4 mm edge break, panel-gap scale
    bevel_segments: int = 2
    solidify_panel: float = 0.012       # door / tailgate / glass skin thickness
    solidify_bumper: float = 0.018
    weighted_normal: bool = True


@dataclass(frozen=True)
class RenderSettings:
    resolution_x: int = 1920
    resolution_y: int = 1080
    resolution_percentage: int = 100
    engine: str = "CYCLES"              # "CYCLES" (CPU ok) or "BLENDER_EEVEE_NEXT"
    cycles_samples: int = 64
    cycles_denoise: bool = True
    # Vehicle must occupy 75-90 % of frame width; cameras.py derives distance
    # from this fraction instead of hand-tuned distances.
    frame_fill: float = 0.82
    film_transparent: bool = False
    view_transform: str = "AgX"         # keeps whites from blowing out
    look: str = "Medium Contrast"


@dataclass(frozen=True)
class VehicleConfig:
    """Game-provisional dimensions (metres). Real MK21S catalogue values in
    dimensions.py; length is rounded to 3.40 for the game grid."""
    length: float = 3.40
    width: float = 1.478
    height: float = 1.735
    wheelbase: float = 2.40
    front_overhang: float = 0.52
    rear_overhang: float = 0.48        # 0.52 + 2.40 + 0.48 = 3.40
    ground_clearance: float = 0.150
    tyre_outer_diameter: float = 0.537  # real 165/55R14 = 537 mm (research)
    tyre_width: float = 0.165
    rim_diameter: float = 0.356         # 14 inch
    track_front: float = 1.29
    track_rear: float = 1.280
    panel_gap: float = 0.004            # 4 mm, inside the 3-5 mm requirement
    modifiers: ModifierSettings = field(default_factory=ModifierSettings)
    render: RenderSettings = field(default_factory=RenderSettings)

    def validate(self) -> list[str]:
        problems = []
        total = self.front_overhang + self.wheelbase + self.rear_overhang
        if abs(total - self.length) > 1e-6:
            problems.append(
                f"overhangs+wheelbase={total:.3f} != length={self.length:.3f}")
        if not (0.003 <= self.panel_gap <= 0.005):
            problems.append("panel_gap must stay within 3-5 mm")
        if self.width > 1.48:
            problems.append("kei width limit 1.48 m exceeded")
        if self.length > 3.40:
            problems.append("kei length limit 3.40 m exceeded")
        return problems


CFG = VehicleConfig()
