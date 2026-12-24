"""Pure-logic tests for render_v2 / cameras_v2: no Blender required.

Run:  python3 tests/test_render_v2_logic.py
  or: python3 -m pytest tests/test_render_v2_logic.py -q
Covers preset counts, the 13 modes, camera distance/framing math,
name classification, panel colours, luminance stats and CLI parsing.
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import cameras_v2 as cam
import render_v2 as rv


def test_preset_counts_and_names():
    presets = cam.all_presets()
    assert len(presets) == 36
    counts = {c: sum(1 for p in presets if p.category == c)
              for c in cam.CATEGORIES}
    assert counts == {"overall": 10, "photo": 4, "closeup": 14, "detail": 8}
    names = [p.name for p in presets]
    assert len(set(names)) == 36
    for required in ("front", "rear", "side_right", "side_left", "top",
                     "front_right", "front_left", "rear_right", "rear_left",
                     "chase", "photo1_front_diag", "photo2_rear_diag_side",
                     "photo3_front", "photo4_silver_rear_diag",
                     "close_front_bumper", "close_fog",
                     "close_headlight_mount", "close_a_pillar_lower",
                     "close_a_pillar_upper", "close_bc_pillar",
                     "close_front_fender", "close_rear_fender",
                     "close_side_step", "close_sliding_rail",
                     "close_tailgate", "close_taillight_mount",
                     "close_rear_bumper", "close_spoiler"):
        assert required in names, required
    for preset in presets:
        assert preset.focal_mm > 0
        assert preset.resolved_distance() > 0.3
        assert preset.note  # every view documents what it checks


def test_vehicle_envelope_constants():
    assert cam.VEHICLE_LENGTH == 3.395
    assert cam.VEHICLE_WIDTH == 1.475
    assert cam.VEHICLE_HEIGHT == 1.735
    assert abs(cam.REAR_AXLE_Y - cam.FRONT_AXLE_Y - cam.WHEELBASE) < 1e-9
    assert cam.FRONT_AXLE_Y == -1.1775 and cam.REAR_AXLE_Y == 1.2225


def test_azimuth_convention():
    target = (0.0, 0.0, 0.85)
    front = cam.camera_position(target, 0, 0, 5.0)
    assert front[1] < -4.9 and abs(front[0]) < 1e-9     # ahead = -Y
    right = cam.camera_position(target, 90, 0, 5.0)
    assert right[0] > 4.9 and abs(right[1]) < 1e-9      # right = +X
    rear = cam.camera_position(target, 180, 0, 5.0)
    assert rear[1] > 4.9
    left = cam.camera_position(target, -90, 0, 5.0)
    assert left[0] < -4.9
    top = cam.camera_position(target, 0, 88, 6.0)
    assert top[2] > 6.5


def test_overall_framing_fill_and_containment():
    for preset in cam.all_presets():
        if preset.category not in ("overall", "photo"):
            continue
        for aspect in (16 / 9, 4 / 3, 1.0, 9 / 16):
            fx, fy = cam.estimate_frame_fill(preset, aspect)
            assert max(fx, fy) <= 0.90 + 1e-6, (preset.name, aspect, fx, fy)
            assert fx <= 1.0 and fy <= 1.0    # fully contained
        fx, fy = cam.estimate_frame_fill(preset, 16 / 9)
        assert 0.75 <= max(fx, fy) <= 0.90, (preset.name, fx, fy)


def test_fit_distance_monotonic():
    args = (cam.SUBJECT_CENTER, cam.SUBJECT_SIZE, cam.BODY_CENTER, 38, 14)
    d50 = cam.fit_distance(*args, 50, 16 / 9, 0.84)
    d85 = cam.fit_distance(*args, 85, 16 / 9, 0.84)
    assert d85 > d50                      # longer lens -> farther away
    d_tight = cam.fit_distance(*args, 50, 16 / 9, 0.90)
    d_loose = cam.fit_distance(*args, 50, 16 / 9, 0.60)
    assert d_tight < d50 < d_loose        # larger fill -> closer
    d_portrait = cam.fit_distance(*args, 50, 9 / 16, 0.84)
    assert d_portrait > d50               # narrower frame -> farther
    try:
        cam.fit_distance(*args, 50, 16 / 9, 1.5)
        raise AssertionError("fill > 1 must raise")
    except ValueError:
        pass


def test_select_presets():
    assert len(cam.select_presets("all")) == 36
    assert len(cam.select_presets(None)) == 10          # default overall
    assert len(cam.select_presets("photo")) == 4
    assert len(cam.select_presets("closeup")) == 14
    picked = cam.select_presets("front,side_right,photo")
    assert [p.name for p in picked][:2] == ["front", "side_right"]
    assert len(picked) == 6
    deduped = cam.select_presets("overall,front")
    assert len(deduped) == 10
    try:
        cam.select_presets("no_such_view")
        raise AssertionError("unknown view must raise")
    except ValueError:
        pass


def test_camera_overrides():
    patched = cam.apply_overrides(
        {"views": {"photo1_front_diag": {"azimuth_deg": 31.5,
                                         "distance_m": 6.2}}})
    photo1 = {p.name: p for p in patched}["photo1_front_diag"]
    assert photo1.azimuth_deg == 31.5
    assert photo1.resolved_distance() == 6.2     # explicit distance wins
    assert len(patched) == 36

    # position+target form derives the spherical definition
    by_pos = cam.apply_overrides({"views": {"front": {
        "position": [0.0, -7.0, 0.85], "target": [0.0, 0.0, 0.85]}}})
    front = {p.name: p for p in by_pos}["front"]
    assert abs(front.resolved_distance() - 7.0) < 1e-9
    assert abs(front.azimuth_deg) < 1e-9
    assert abs(front.elevation_deg) < 1e-9

    # unknown name with full fields is appended as a custom camera
    extended = cam.apply_overrides({"views": {"my_cam": {
        "target": [0, 0, 0.9], "azimuth_deg": 45, "elevation_deg": 20,
        "focal_mm": 35, "distance_m": 5.0}}})
    assert len(extended) == 37
    assert extended[-1].category == "custom"

    # bare list replaces the preset set (estimated-camera handoff)
    replaced = cam.apply_overrides([{
        "name": "est1", "target": [0, 0, 0.85], "position": [3, -6, 2],
        "focal_mm": 55}])
    assert len(replaced) == 1 and replaced[0].name == "est1"
    pos = replaced[0].position()
    assert all(abs(a - b) < 1e-6 for a, b in zip(pos, (3, -6, 2)))

    try:
        cam.apply_overrides({"views": {"bad": {"azimuth_deg": 10}}})
        raise AssertionError("incomplete custom camera must raise")
    except ValueError:
        pass


def test_modes_table():
    assert len(rv.MODE_NAMES) == 13
    assert set(rv.MODE_NAMES) == {
        "neutral_clay", "dark_clay", "semi_clay", "white_paint",
        "black_paint", "silver_paint", "zebra", "matcap", "wireframe",
        "normal", "ao", "panel_id", "silhouette"}
    assert rv.CLAY_NEUTRAL["base"] == (0.22, 0.22, 0.22)
    assert rv.CLAY_NEUTRAL["metallic"] == 0.0
    assert rv.CLAY_NEUTRAL["roughness"] == 0.35
    assert rv.DATA_MODES <= set(rv.MODE_NAMES)
    assert rv.parse_modes("neutral_clay,zebra") == ["neutral_clay", "zebra"]
    try:
        rv.parse_modes("clay")
        raise AssertionError("unknown mode must raise")
    except ValueError:
        pass


def test_classification():
    cases = [
        # (material, object, expected)
        ("Paint", "Body_Main", "paint"),
        ("Paint_PaletteSilver", "Door_FL", "paint"),
        (None, "Roof", "paint"),
        (None, "Bumper_Front", "paint"),
        (None, "Tailgate", "paint"),
        (None, "Mirror_L", "paint"),
        ("Glass", "Windshield", "glass"),
        ("GlassDark", "Glass_RL", "glass"),
        (None, "RearGlass", "glass"),
        ("LampLens", "Headlight_L", "lamp"),
        (None, "Fog_R", "lamp"),
        ("TailLens", "Taillight_R", "tail_lamp"),
        ("GrilleDark", "Grille_Lower", "opening"),
        (None, "Grille_Upper", "opening"),
        ("BlackPlastic", "SideSkirt_L", "trim"),
        ("Tyre", "Wheel_FL", "tyre"),
        (None, "Wheel_FR", "tyre"),
        ("RimSilver", "Wheel_RL", "rim"),
        ("RimBlack", "Wheel_RR", "rim"),
        ("Chrome", "Grille_Upper", "chrome"),   # material beats object
        ("PlateWhite", "Plate_Front", "plate"),
        ("Paint.001", "Hood", "paint"),          # duplicate suffix stripped
        (None, "SomethingElse", "other"),
    ]
    for material, obj, expected in cases:
        got = rv.classify(material, obj)
        assert got == expected, (material, obj, got, expected)
    # semi-clay mapping: body neutral, glass/opening/lamp dark
    assert rv.semi_clay_material_key("paint") == "clay_neutral"
    for cls in ("glass", "opening", "lamp", "tail_lamp"):
        assert rv.semi_clay_material_key(cls) == "clay_semi_dark"


def test_panel_colors():
    colors = [rv.panel_color(i) for i in range(60)]
    assert len({tuple(round(v, 4) for v in c) for c in colors}) == 60
    assert rv.panel_color(7) == rv.panel_color(7)     # deterministic
    for color in colors:
        assert all(0.0 <= v <= 1.0 for v in color)
    assert rv.panel_color_hex(0).startswith("#")
    assert len(rv.panel_color_hex(0)) == 7


def test_luminance_stats():
    width, height = 10, 10
    # dark background, bright 4x4 subject in the middle, one clipped pixel
    pixels = []
    for y in range(height):
        for x in range(width):
            if 3 <= x < 7 and 3 <= y < 7:
                pixels.extend([0.5, 0.5, 0.5, 1.0])
            else:
                pixels.extend([0.05, 0.05, 0.05, 1.0])
    pixels[0:4] = [0.05, 0.05, 0.05, 1.0]
    stats = rv.luminance_stats(pixels, width, height)
    assert stats["pixels"] == 100
    assert stats["approx_subject"]["count"] == 16
    assert abs(stats["approx_subject"]["mean"] - 0.5) < 0.01
    assert stats["approx_subject"]["highlight_clip_rate"] == 0.0
    assert abs(stats["approx_subject_fraction"] - 0.16) < 1e-9

    # transparent render: alpha defines the mask (silhouette mode)
    pixels = [1.0, 1.0, 1.0, 1.0] * 25 + [0.0, 0.0, 0.0, 0.0] * 75
    stats = rv.luminance_stats(pixels, 10, 10)
    assert stats["approx_subject"]["count"] == 25
    assert stats["approx_subject"]["highlight_clip_rate"] == 1.0


def test_cli_helpers():
    assert rv.parse_resolution("1920x1080") == (1920, 1080)
    assert rv.parse_resolution("1280X720") == (1280, 720)
    for bad in ("1920", "x1080", "0x0", "abc"):
        try:
            rv.parse_resolution(bad)
            raise AssertionError(f"{bad} must raise")
        except ValueError:
            pass
    # both EEVEE enum spellings are probed (4.2 NEXT / 5.3 plain)
    assert rv.EEVEE_ENUM_CANDIDATES == ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE")
    assert rv.VIEW_TRANSFORM_CANDIDATES[0] == "AgX"
    args = rv.build_parser().parse_args(
        ["--mode", "zebra", "--out", "x", "--views", "all",
         "--engine", "CYCLES", "--samples", "32", "--gpu"])
    assert args.mode == "zebra" and args.gpu and args.samples == 32


def test_preset_dict_roundtrip_shape():
    data = cam.presets_by_name()["front_right"].to_dict()
    for key in ("name", "category", "target", "azimuth_deg",
                "elevation_deg", "focal_mm", "distance_m", "position"):
        assert key in data
    dist = math.dist(data["position"], data["target"])
    assert abs(dist - data["distance_m"]) < 0.01


if __name__ == "__main__":
    failures = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except AssertionError as exc:
                failures += 1
                print(f"FAIL {name}: {exc}")
    print(f"{'ALL PASS' if failures == 0 else f'{failures} FAILURES'}")
    sys.exit(1 if failures else 0)
