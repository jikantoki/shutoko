"""Pure-Python curve / surface helpers (no bpy).

Everything geometric that can be decided without Blender lives here or in
dimensions.py so it can be unit-tested on Linux with plain python3.
Points are plain (x, y, z) tuples in Blender axes unless stated otherwise.
"""
from __future__ import annotations

import math

Vec3 = tuple[float, float, float]
Vec2 = tuple[float, float]


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def smoothstep(t: float) -> float:
    t = clamp(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def smootherstep(t: float) -> float:
    t = clamp(t, 0.0, 1.0)
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def catmull_rom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: float) -> Vec3:
    t2, t3 = t * t, t * t * t
    out = []
    for i in range(3):
        out.append(0.5 * ((2.0 * p1[i])
                          + (-p0[i] + p2[i]) * t
                          + (2.0 * p0[i] - 5.0 * p1[i] + 4.0 * p2[i] - p3[i]) * t2
                          + (-p0[i] + 3.0 * p1[i] - 3.0 * p2[i] + p3[i]) * t3))
    return (out[0], out[1], out[2])


def resample_polyline(points: list[Vec3], samples_per_segment: int = 4) -> list[Vec3]:
    """Catmull-Rom resampling with duplicated end points. Keeps endpoints."""
    if len(points) < 2:
        return list(points)
    ext = [points[0]] + list(points) + [points[-1]]
    out: list[Vec3] = []
    for i in range(len(ext) - 3):
        for s in range(samples_per_segment):
            out.append(catmull_rom(ext[i], ext[i + 1], ext[i + 2], ext[i + 3],
                                   s / samples_per_segment))
    out.append(points[-1])
    return out


def bezier(points: list[Vec3], t: float) -> Vec3:
    pts = list(points)
    while len(pts) > 1:
        pts = [tuple(lerp(pts[i][k], pts[i + 1][k], t) for k in range(3))  # type: ignore[misc]
               for i in range(len(pts) - 1)]
    return pts[0]  # type: ignore[return-value]


def rounded_rect_2d(width: float, height: float, radius: float,
                    corner_segments: int = 4) -> list[Vec2]:
    """CCW rounded-rectangle outline centred on origin, in (u, v)."""
    r = min(radius, width / 2.0, height / 2.0)
    hw, hh = width / 2.0 - r, height / 2.0 - r
    pts: list[Vec2] = []
    for cx, cy, start in ((hw, hh, 0.0), (-hw, hh, 90.0),
                          (-hw, -hh, 180.0), (hw, -hh, 270.0)):
        for s in range(corner_segments + 1):
            a = math.radians(start + 90.0 * s / corner_segments)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    # drop consecutive duplicates where corners meet straight runs
    dedup = [pts[0]]
    for p in pts[1:]:
        if math.hypot(p[0] - dedup[-1][0], p[1] - dedup[-1][1]) > 1e-9:
            dedup.append(p)
    if math.hypot(dedup[-1][0] - dedup[0][0], dedup[-1][1] - dedup[0][1]) < 1e-9:
        dedup.pop()
    return dedup


def superellipse_2d(a: float, b: float, exponent: float, segments: int = 24) -> list[Vec2]:
    """Squarish oval (|x/a|^n+|y/b|^n=1). n=2 ellipse, n>2 boxier corners.
    Used for lamp / grille outlines: car parts are never plain ellipses."""
    pts = []
    for i in range(segments):
        t = 2.0 * math.pi * i / segments
        c, s = math.cos(t), math.sin(t)
        x = a * math.copysign(abs(c) ** (2.0 / exponent), c)
        y = b * math.copysign(abs(s) ** (2.0 / exponent), s)
        pts.append((x, y))
    return pts


def trapezoid_outline(top_width: float, bottom_width: float, height: float,
                      radius: float, corner_segments: int = 3) -> list[Vec2]:
    """Rounded trapezoid (wide top, narrow bottom) centred on origin.
    This is the Palette SW lower-grille opening shape: 上広下狭・丸角."""
    ht, hb, hh = top_width / 2.0, bottom_width / 2.0, height / 2.0
    # Perimeter order (CCW from top-left). Iter7 root cause: the old order
    # (TR, TL, BL, BR) made each corner arc jump across the shape, so the
    # resampled outline self-intersected and the grille read as a pointed
    # shield/heart instead of a trapezoid with a flat bottom edge.
    corners = [(-ht, hh), (-hb, -hh), (hb, -hh), (ht, hh)]
    pts: list[Vec2] = []
    n = len(corners)
    for i in range(n):
        prev, cur, nxt = corners[i - 1], corners[i], corners[(i + 1) % n]
        for target in (prev, nxt):
            pass
        # inset points along both edges meeting at cur, then arc between them
        def inset(towards: Vec2) -> Vec2:
            dx, dy = towards[0] - cur[0], towards[1] - cur[1]
            d = math.hypot(dx, dy)
            return (cur[0] + dx / d * radius, cur[1] + dy / d * radius)
        p_in, p_out = inset(prev), inset(nxt)
        for s in range(corner_segments + 1):
            t = s / corner_segments
            # quadratic bezier through the sharp corner
            u = 1.0 - t
            pts.append((u * u * p_in[0] + 2 * u * t * cur[0] + t * t * p_out[0],
                        u * u * p_in[1] + 2 * u * t * cur[1] + t * t * p_out[1]))
    return pts


def arch_curve(centre_y: float, centre_z: float, radius_y: float, radius_z: float,
               top_flat: float = 0.18, segments: int = 17,
               sweep_deg: float = 196.0) -> list[tuple[float, float]]:
    """Wheel-arch lip curve in the (Y, Z) plane. Deliberately NOT a semicircle:
    elliptical (radius_y != radius_z), flattened crown, ends swept slightly
    past horizontal so the lip tucks into the sill / bumper."""
    pts = []
    half = math.radians(sweep_deg) / 2.0
    for i in range(segments):
        t = i / (segments - 1)
        ang = math.pi / 2.0 + half - t * 2.0 * half   # rear end -> front end over top
        y = centre_y + radius_y * math.cos(ang)
        z = centre_z + radius_z * math.sin(ang)
        # flatten the crown: pull z down near the top by a smooth bump
        crown = math.exp(-((t - 0.5) / 0.22) ** 2)
        z -= top_flat * radius_z * 0.12 * crown
        pts.append((y, z))
    return pts


def grid_faces(rows: int, cols: int, flip: bool = False) -> list[tuple[int, int, int, int]]:
    """Quad faces for a row-major vertex grid (rows x cols vertices)."""
    faces = []
    for r in range(rows - 1):
        for c in range(cols - 1):
            a = r * cols + c
            b, d = a + 1, a + cols
            e = d + 1
            faces.append((a, d, e, b) if flip else (a, b, e, d))
    return faces


def ring_bridge_faces(outer_count: int, inner_count: int,
                      inner_offset: int) -> list[tuple[int, ...]]:
    """Bridge two closed rings (outer outline -> inner opening) with quads.
    Counts must match; callers resample outlines to a common count first.
    This is how real openings (grille, fog recess) are cut without booleans."""
    if outer_count != inner_count:
        raise ValueError("ring counts must match for a clean quad bridge")
    faces = []
    for i in range(outer_count):
        j = (i + 1) % outer_count
        faces.append((i, j, inner_offset + j, inner_offset + i))
    return faces


def resample_closed_2d(points: list[Vec2], count: int) -> list[Vec2]:
    """Arc-length resample a closed 2D outline to exactly `count` points."""
    if len(points) < 3:
        raise ValueError("outline needs >= 3 points")
    pts = list(points) + [points[0]]
    lengths = [math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
               for i in range(len(pts) - 1)]
    total = sum(lengths)
    out: list[Vec2] = []
    seg, seg_start = 0, 0.0
    for i in range(count):
        target = total * i / count
        while seg < len(lengths) - 1 and seg_start + lengths[seg] < target:
            seg_start += lengths[seg]
            seg += 1
        t = 0.0 if lengths[seg] == 0 else (target - seg_start) / lengths[seg]
        out.append((lerp(pts[seg][0], pts[seg + 1][0], t),
                    lerp(pts[seg][1], pts[seg + 1][1], t)))
    return out


def profile_value(stops: list[tuple[float, float]], x: float) -> float:
    """Piecewise-linear profile through sorted (x, value) stops, clamped ends."""
    if x <= stops[0][0]:
        return stops[0][1]
    if x >= stops[-1][0]:
        return stops[-1][1]
    for (x0, v0), (x1, v1) in zip(stops, stops[1:]):
        if x0 <= x <= x1:
            return lerp(v0, v1, (x - x0) / (x1 - x0))
    return stops[-1][1]


def smooth_profile_value(stops: list[tuple[float, float]], x: float) -> float:
    """Profile with smoothstep easing between stops (no crease at stops)."""
    if x <= stops[0][0]:
        return stops[0][1]
    if x >= stops[-1][0]:
        return stops[-1][1]
    for (x0, v0), (x1, v1) in zip(stops, stops[1:]):
        if x0 <= x <= x1:
            return lerp(v0, v1, smoothstep((x - x0) / (x1 - x0)))
    return stops[-1][1]


def align_ring_start(points: list[Vec2]) -> list[Vec2]:
    """Rotate a closed outline so it starts at top-centre (max v, min |u|).

    Ring bridges (bumper outer -> grille opening) pair points by index;
    if the two outlines start at different phases the bridge twists and
    the opening collapses into a heart shape (iter1). Aligning both to
    top-centre keeps the pairing sane."""
    idx = max(range(len(points)),
              key=lambda i: (points[i][1] - abs(points[i][0]) * 2.0))
    return points[idx:] + points[:idx]
