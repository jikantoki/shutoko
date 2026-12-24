"""Pure-Python tests: no Blender required.

Run on Linux or Windows:
  python3 -m pytest tests/ -q        (if pytest exists)
  python3 tests/test_pure_logic.py   (plain runner, no dependencies)
Covers coordinates, dimensions/stations, outlines, loft/grid topology,
mount JSON shape and validation helpers.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import cameras
import config
import coordinates
import dimensions as dim
import doors
import front_bumper as fb
import rear_bumper as rb
import sliding_rails
import validation
from mesh_utils import grid_panel, lathe_x, loft, tube_along_path
from surface_utils import arch_curve, resample_closed_2d, trapezoid_outline


def test_coordinate_conversion():
    # game axes (+X fwd,+Y up,+Z right) are left-handed vs Blender: det=-1
    assert abs(coordinates.determinant(config.BLENDER_TO_THREE_MATRIX) + 1) < 1e-9
    assert coordinates.blender_to_three((0, -1.7, 0)) == (1.7, 0, 0)   # nose
    assert coordinates.blender_to_three((0.74, 0, 1.1)) == (0, 1.1, 0.74)
    for p in [(0.3, -0.8, 1.2), (-0.7, 1.6, 0.2), (0, 0, 0)]:
        assert coordinates.three_to_blender(coordinates.blender_to_three(p)) == p


def test_config_and_dimensions():
    assert config.CFG.validate() == []
    assert abs(dim.REAR_AXLE_Y - dim.FRONT_AXLE_Y - 2.40) < 1e-9
    assert dim.FRONT_Y == -1.70 and dim.REAR_Y == 1.70
    pos = dim.wheel_positions()
    assert pos["Wheel_FL"][0] < 0 < pos["Wheel_FR"][0]      # left = -X
    assert pos["Wheel_FL"][1] < 0 < pos["Wheel_RL"][1]      # front = -Y
    assert abs(pos["Wheel_FL"][2] - 0.2685) < 1e-9  # 165/55R14
    assert 0.003 <= config.CFG.panel_gap <= 0.005


def test_stations_and_sections():
    ys = [st.y for st in dim.STATIONS]
    assert ys == sorted(ys) and len(ys) >= 24
    for st in dim.STATIONS:
        pts = dim.section_points(st)
        assert len(pts) == dim.SECTION_POINT_COUNT
        zs = [z for _, z in pts]
        assert zs == sorted(zs), f"section Z not monotone at y={st.y}"
        assert max(x for x, _ in pts) <= st.half_width + 1e-9
    # arch opening: side lower edge rises over both axles, sill between them
    assert dim.arch_z_at(dim.FRONT_AXLE_Y) > 0.55
    assert dim.arch_z_at(dim.REAR_AXLE_Y) > 0.53
    assert dim.arch_z_at(0.0) == dim.Z["sill"]
    # front arch taller than rear (steering lock), neither a semicircle
    assert dim.arch_top_z("front") > dim.arch_top_z("rear")
    curve = arch_curve(0, 0.2685, 0.345, 0.328, 0.20, segments=19)
    assert max(z for _, z in curve) < 0.2685 + 0.328      # flattened crown
    assert min(z for _, z in curve) < 0.2685              # swept past horizontal


def test_side_surface_proportions():
    # tall-narrow kei wagon: beltline width near max, roof much narrower
    assert dim.side_half_width(0.0, 0.62) > 0.73
    assert dim.side_half_width(0.0, 1.60) < 0.64
    assert abs(dim.roof_crown_z(0.5) - (config.CFG.height + 0.003)) < 1e-9
    assert dim.hood_z(dim.Y["cowl"]) > dim.hood_z(dim.Y["hood_front"])


def test_grille_opening_shape():
    outline = fb.grille_lower_outline()
    assert len(outline) == fb.RING_POINTS
    xs = [p[0] for p in outline]
    zs = [p[2] for p in outline]
    assert 0.84 < max(xs) - min(xs) < 0.94                # big lower opening
    top = [abs(p[0]) for p in outline if p[2] > dim.Z["grille_lower_centre"] + 0.12]
    bottom = [abs(p[0]) for p in outline if p[2] < dim.Z["grille_lower_centre"] - 0.12]
    assert max(top) > max(bottom)                         # 上広下狭
    # bottom edge ~75% of top edge and flat (iter7 shield-shape fix)
    assert 0.68 < max(bottom) / max(top) < 0.82
    z_min = min(zs)
    flat = [p[0] for p in outline if p[2] < z_min + 0.004]
    assert max(flat) - min(flat) > 0.45                   # straight bottom run
    deep = fb.grille_lower_outline(depth=0.09)
    assert all(d[1] > o[1] for d, o in zip(deep, outline))  # reveal goes inward
    trap = resample_closed_2d(trapezoid_outline(0.94, 0.76, 0.30, 0.055), 56)
    assert len(trap) == 56
    # outline must be a simple (non-self-intersecting) perimeter: signed
    # area close to the trapezoid area, not the bowtie of iter<=6
    area = abs(sum(trap[i][0] * trap[(i + 1) % 56][1]
                   - trap[(i + 1) % 56][0] * trap[i][1]
                   for i in range(56))) / 2.0
    assert area > 0.80 * (0.94 + 0.76) / 2.0 * 0.30


def test_lamp_outlines():
    for side in (-1.0, 1.0):
        head = fb.headlight_outline(side)
        width = max(p[0] for p in head) - min(p[0] for p in head)
        height = max(p[2] for p in head) - min(p[2] for p in head)
        assert width > height * 2.2                       # horizontal lamp
        tail = rb.taillight_outline(side)
        tw = max(p[0] for p in tail) - min(p[0] for p in tail)
        th = max(p[2] for p in tail) - min(p[2] for p in tail)
        assert th > tw * 3.0                              # vertical lamp
        assert all(p[1] < -1.50 for p in head)            # at the nose
        assert all(p[1] > 1.50 for p in tail)             # at the tail


def test_loft_grid_tube_topology():
    sections = [[(0, y, 0), (1, y, 0), (1, y, 1)] for y in (0.0, 1.0, 2.0)]
    verts, faces = loft(sections, cap_start=True, cap_end=True)
    stats = validation.mesh_stats(verts, faces)
    assert stats["quads"] == 4 and stats["degenerate_faces"] == 0
    rows = [[(i * 0.1, j * 0.1, 0.0) for i in range(4)] for j in range(3)]
    verts, faces = grid_panel(rows)
    assert validation.mesh_stats(verts, faces)["quad_ratio"] == 1.0
    verts, faces = tube_along_path([(0, 0, 0), (0, 1, 0.2), (0, 2, 0.2)],
                                   0.02, 0.03)
    assert validation.mesh_stats(verts, faces)["degenerate_faces"] == 0
    verts, faces = lathe_x([(-0.05, 0.19), (0.0, 0.285), (0.05, 0.19)], 24)
    assert validation.mesh_stats(verts, faces)["boundary_edges"] == 48


def test_doors_and_rail():
    grid = doors.door_skin_grid(1.0, -0.90, -0.04)
    assert len(grid) == 7 and all(len(r) == 7 for r in grid)  # +support loops
    assert all(p[0] > 0.65 for row in grid for p in row)
    groove = sliding_rails.groove_grid(1.0)
    xs = [p[0] for row in groove for p in row]
    # channel floor is inboard of the lips: a real groove, depth ~15 mm
    lip_x = max(p[0] for p in groove[0])
    floor_x = min(p[0] for p in groove[2])
    assert 0.003 < lip_x - floor_x < 0.015
    assert max(xs) < 0.76


def test_cameras_frame_fill():
    assert len(cameras.photo_match_shots()) == 4
    assert len(cameras.closeup_shots()) == 9
    assert 0.75 <= config.CFG.render.frame_fill <= 0.90
    assert config.CFG.render.resolution_x >= 1920
    assert config.CFG.render.resolution_y >= 1080
    side = [s for s in cameras.photo_match_shots()
            if s.name == "PhotoMatch_Side"][0]
    assert side.position[0] > 4.0 and abs(side.position[1]) < 0.1


def test_mounts_json_shape():
    import build
    data = build.mounts_data()
    names = {m["name"] for m in data["mounts"]}
    for expected in ("Grille_Lower", "Grille_Upper", "Headlight_L",
                     "Headlight_R", "Fog_L", "Taillight_R", "Reflector_L",
                     "Mirror_R", "Plate_Front", "Plate_Rear"):
        assert expected in names
    for mount in data["mounts"]:
        if mount["outline_blender"]:
            assert len(mount["outline_blender"]) == len(mount["outline_three"])
        assert mount["depth_m"] > 0
    assert set(data["wheel_anchors"]) == {
        "Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"}


def test_validation_helpers():
    verts = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 0)]
    stats = validation.mesh_stats(verts, [(0, 1, 2, 3), (0, 0, 1)])
    assert stats["duplicate_vertices"] == 1
    assert stats["degenerate_faces"] == 1
    assert validation.symmetry_error([(0.7, 0, 1), (-0.7, 0, 1)]) == 0.0
    assert validation.bbox_of([(0, -1.7, 0), (0.7, 1.7, 1.735)])["size"] == \
        [0.7, 3.4, 1.735]


if __name__ == "__main__":
    failures = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as exc:  # noqa: BLE001
                failures += 1
                print(f"FAIL {name}: {exc!r}")
    print(f"{'ALL PASS' if failures == 0 else f'{failures} FAILURES'}")
    sys.exit(1 if failures else 0)
