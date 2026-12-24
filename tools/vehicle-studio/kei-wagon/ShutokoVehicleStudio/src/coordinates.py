"""Blender <-> Three.js coordinate conversion. Pure Python, no bpy.

Blender : +X right, -Y forward, +Z up   (front bumper at Y=-L/2)
Three.js: +X forward, +Y up, +Z right
three = (-blender_y, blender_z, blender_x)
"""
from __future__ import annotations

from config import BLENDER_TO_THREE_MATRIX, THREE_TO_BLENDER_MATRIX

Vec3 = tuple[float, float, float]

LEFT = -1.0    # sign of Blender X for the car's left side
RIGHT = 1.0


def _apply(matrix, v: Vec3) -> Vec3:
    return tuple(sum(matrix[i][j] * v[j] for j in range(3)) for i in range(3))  # type: ignore[return-value]


def blender_to_three(v: Vec3) -> Vec3:
    return _apply(BLENDER_TO_THREE_MATRIX, v)


def three_to_blender(v: Vec3) -> Vec3:
    return _apply(THREE_TO_BLENDER_MATRIX, v)


def blender_dir_to_three(v: Vec3) -> Vec3:
    """Directions use the same rotation (no translation involved)."""
    return blender_to_three(v)


def determinant(matrix) -> float:
    (a, b, c), (d, e, f), (g, h, i) = matrix
    return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)


def side_sign(side: str) -> float:
    s = side.strip().upper()
    if s in ("L", "LEFT", "FL", "RL"):
        return LEFT
    if s in ("R", "RIGHT", "FR", "RR"):
        return RIGHT
    raise ValueError(f"unknown side: {side!r}")


def mirror_x(points: list[Vec3]) -> list[Vec3]:
    return [(-x, y, z) for (x, y, z) in points]


if __name__ == "__main__":  # tiny self-check, also covered by tests/
    assert abs(determinant(BLENDER_TO_THREE_MATRIX) + 1.0) < 1e-9  # reflection, see config
    # front bumper centre, ground: blender (0,-1.7,0) -> three (+1.7,0,0)
    assert blender_to_three((0.0, -1.7, 0.0)) == (1.7, 0.0, 0.0)
    # right mirror: blender (+0.74,0,1.1) -> three (0,1.1,+0.74)
    assert blender_to_three((0.74, 0.0, 1.1)) == (0.0, 1.1, 0.74)
    for p in [(0.3, -0.8, 1.2), (-0.7, 1.6, 0.2)]:
        assert three_to_blender(blender_to_three(p)) == p
    print("coordinates OK")
