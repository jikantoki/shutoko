#!/usr/bin/env python3
"""
国土地理院の標高タイル（DEM5A）から、地形の標高グリッドを作るスクリプト。

使い方:
  python3 tools/terrain/extract_terrain.py \
      apps/client/public/data/terrain/heightmap.json \
      apps/client/public/data/water

出力:
  heightmap.json … グリッドの原点・間隔・大きさと、標高データ（data）
                   data は標高（cm 単位の int16）が2面分を base64 にしたもの
                   1面目: 地形メッシュ用（水域の中は水面より低くしてある）
                   2面目: 地面の標高そのまま（道路・線路・建物の高さ合わせ用）
  water/         … 各水面タイルのポリゴンに水面の高さ y を書き足す（タイル分割形式）

ポイント:
  - DEM5A は航空レーザ測量の5mメッシュで、建物や高架は除去された地面の高さ。
    ズームレベル15の PNG タイル（256×256）から読み取る。
  - グリッド間隔は20m。細かい凹凸は平滑化して、なだらかな地形にする。
  - 海や川の中は DEM に値がない／水面の高さが入っているので、
    水面ポリゴンの中は水面より1.2m低くして、水底にする。
  - 水面の高さは、ポリゴンの縁の標高の中央値から少し下げて決める。
    海と大きな川は海抜0.1mになる。皇居のお堀のような高い場所の水も合う。
"""
import argparse
import base64
import io
import json
import math
import os
import statistics
import sys
import tempfile
import time
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

# 取り出す範囲（南, 西, 北, 東）。水面・鉄道と同じ範囲
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from progress import log, source_url, wrote  # noqa: E402
BBOX = _area_bbox("context")
# グリッド間隔（m）
SPACING = 20.0
# 標高タイルのズームレベル（DEM5A は最大15）
ZOOM = 15
# 標高タイルの取得元URL（{z}/{x}/{y} はズーム・タイル座標）
TILE_URL = "https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/{z}/{x}/{y}.png"

# geo.ts と同じ原点・換算
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def unproj(x, z):
    return (ORIGIN_LON + x / M_PER_DEG_LON, ORIGIN_LAT - z / M_PER_DEG_LAT)


def tile_xy(lon, lat, z=ZOOM):
    n = 2**z
    x = (lon + 180) / 360 * n
    rad = np.radians(lat)
    y = (1 - np.log(np.tan(rad) + 1 / np.cos(rad)) / np.pi) / 2 * n
    return x, y


def fetch_tile(tx, ty):
    cache = os.path.join(tempfile.gettempdir(), "shutoko-dem-cache", f"{ZOOM}_{tx}_{ty}.png")
    if os.path.exists(cache):
        with open(cache, "rb") as f:
            data = f.read()
    else:
        url = TILE_URL.format(z=ZOOM, x=tx, y=ty)
        req = urllib.request.Request(url, headers={"User-Agent": "shutoko-terrain-extract/1.0 (github.com/jikantoki/shutoko)"})
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                data = res.read()
        except Exception as e:
            log(f"  標高タイル {tx}/{ty} が取れませんでした（{e}）。値なしとして扱います")
            source_url(url, "このタイルをブラウザで開いてダウンロードできるか試せます")
            return None
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        with open(cache, "wb") as f:
            f.write(data)
    img = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(np.int32)
    v = img[:, :, 0] * 65536 + img[:, :, 1] * 256 + img[:, :, 2]
    elev = np.where(v == 8388608, np.nan, np.where(v > 8388608, v - 16777216, v) * 0.01)
    return elev


def sample_dem(lons, lats):
    """緯度経度の格子（2次元配列）に対する標高を返す。値なしは nan"""
    fx, fy = tile_xy(lons, lats)
    tx0, ty0 = int(np.floor(fx.min())), int(np.floor(fy.min()))
    tx1, ty1 = int(np.floor(fx.max())), int(np.floor(fy.max()))
    total_tiles = (tx1 - tx0 + 1) * (ty1 - ty0 + 1)
    log(f"国土地理院の標高タイル {total_tiles} 枚を取得します")
    source_url(TILE_URL.format(z=ZOOM, x="{x}", y="{y}"), "タイルURLの形。{x}/{y} はタイル座標")
    source_url(TILE_URL.format(z=ZOOM, x=tx0, y=ty0), "最初の1枚の例。ブラウザで開くとPNGが返るか試せます")
    tiles = {}
    done_tiles = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            tiles[(tx, ty)] = fetch_tile(tx, ty)
            done_tiles += 1
            if done_tiles % 20 == 0 or done_tiles == total_tiles:
                log(f"標高タイル {done_tiles}/{total_tiles} 枚完了")
    # 1枚の大きな配列に貼る
    big = np.full(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), np.nan)
    for (tx, ty), elev in tiles.items():
        if elev is not None:
            big[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = elev
    px = np.clip(((fx - tx0) * 256).astype(int), 0, big.shape[1] - 1)
    py = np.clip(((fy - ty0) * 256).astype(int), 0, big.shape[0] - 1)
    return big[py, px]


def smooth(grid, passes=2):
    """3×3 の平滑化（nan は周りで埋める）"""
    g = grid.copy()
    for _ in range(passes):
        padded = np.pad(g, 1, mode="edge")
        acc = np.zeros_like(g)
        cnt = np.zeros_like(g)
        for dy in range(3):
            for dx in range(3):
                part = padded[dy:dy + g.shape[0], dx:dx + g.shape[1]]
                ok = ~np.isnan(part)
                acc += np.where(ok, part, 0)
                cnt += ok
        g = np.where(cnt > 0, acc / np.maximum(cnt, 1), np.nan)
    return g


def main():
    global SPACING
    ap = argparse.ArgumentParser(description="国土地理院DEMから標高グリッドを作る")
    ap.add_argument("dst", help="出力先（heightmap.json）")
    ap.add_argument("water", help="水面データのディレクトリ（data/water。水面の高さを書き足す。旧 water.json も可）")
    ap.add_argument("--spacing", type=float, default=SPACING,
                    help="グリッド間隔m（既定20。40にすると容量・常駐は約1/4になるが"
                         "地形メッシュと標高の細かさが落ちる。一都三県はタイル形式"
                         "（split_heightmap_tiles.py）が本命で、これは比較・予備用）")
    args = ap.parse_args()
    if args.spacing <= 0:
        raise SystemExit("--spacing は正の値にしてください")
    SPACING = args.spacing
    t0 = time.time()
    log(f"地形の標高グリッドを作ります → {args.dst}（水面 {args.water} に高さを書き足します）")

    s, w, n, e = BBOX
    x0, z_south = proj(w, s)
    x1, z_north = proj(e, n)
    cols = int((x1 - x0) / SPACING) + 1
    rows = int((z_south - z_north) / SPACING) + 1
    xs = x0 + np.arange(cols) * SPACING
    zs = z_north + np.arange(rows) * SPACING
    grid_x, grid_z = np.meshgrid(xs, zs)
    lons = ORIGIN_LON + grid_x / M_PER_DEG_LON
    lats = ORIGIN_LAT - grid_z / M_PER_DEG_LAT

    raw = sample_dem(lons, lats)
    ground = smooth(raw, passes=2)
    # 値なし（海など）は 0m とみなす
    ground = np.where(np.isnan(ground), 0.0, ground)
    # int16（cm単位）の上限327.67mに収まる範囲で頭打ちにする。多摩の山地向け（従来80m）
    ground = np.clip(ground, -2.0, 320.0)

    def sample_ground(x, z):
        gx = np.clip((x - x0) / SPACING, 0, cols - 1.001)
        gz = np.clip((z - z_north) / SPACING, 0, rows - 1.001)
        ix, iz = int(gx), int(gz)
        fx, fz = gx - ix, gz - iz
        return float(
            ground[iz, ix] * (1 - fx) * (1 - fz)
            + ground[iz, ix + 1] * fx * (1 - fz)
            + ground[iz + 1, ix] * (1 - fx) * fz
            + ground[iz + 1, ix + 1] * fx * fz
        )

    # 水面の高さを決めて、水域の中の地形を水底にする
    # 水面はタイル分割形式（data/water/tiles/*.json）。生成側では全タイルを
    # 読んで y を書き戻す（実行時の読み込みは近傍タイルだけ）。旧 water.json も読める
    water_files = []  # (パス, データdict)
    if os.path.isdir(args.water):
        tiles_dir = os.path.join(args.water, "tiles")
        for name in sorted(os.listdir(tiles_dir)):
            if name.endswith(".json"):
                path = os.path.join(tiles_dir, name)
                with open(path, encoding="utf-8") as f:
                    water_files.append((path, json.load(f)))
    else:
        with open(args.water, encoding="utf-8") as f:
            water_files.append((args.water, json.load(f)))
    water = {"polygons": [q for _, d in water_files for q in d["polygons"]]}
    terrain = ground.copy()
    mask_img = Image.new("I", (cols, rows), 0)
    draw = ImageDraw.Draw(mask_img)
    for i, poly in enumerate(water["polygons"], start=1):
        rings = [poly["outer"], *poly["holes"]]
        # 縁の標高の中央値から水面の高さを決める（大きな水面は海抜近くになる）
        edge_h = []
        for ring in rings[:1]:
            pts = [(ring[j], ring[j + 1]) for j in range(0, len(ring), 2)]
            step = max(1, len(pts) // 200)
            edge_h += [sample_ground(x, z) for x, z in pts[::step]]
        y = max(0.1, statistics.median(edge_h) - 0.4) if edge_h else 0.1
        # 海・大きな川・湾は海面にそろえる
        area = 0.0
        ring = rings[0]
        for j in range(0, len(ring), 2):
            k = (j + 2) % len(ring)
            area += ring[j] * ring[k + 1] - ring[k] * ring[j + 1]
        # タイル境界で切られた断片は元の面積（area）で判定する
        if poly.get("area", abs(area) / 2) > 200_000:
            y = 0.1
        poly["y"] = round(y, 2)
        # グリッド上にポリゴンを塗る（穴は消す）
        for ri, ring in enumerate(rings):
            pts = [
                ((ring[j] - x0) / SPACING, (ring[j + 1] - z_north) / SPACING)
                for j in range(0, len(ring), 2)
            ]
            if len(pts) >= 3:
                draw.polygon(pts, fill=i if ri == 0 else 0)
    mask = np.asarray(mask_img)
    for i, poly in enumerate(water["polygons"], start=1):
        inside = mask == i
        if inside.any():
            terrain[inside] = np.minimum(terrain[inside], poly["y"] - 1.2)
    for path, d in water_files:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, separators=(",", ":"))

    meta = {
        "source": "国土地理院 標高タイル（DEM5A）",
        "bbox": list(BBOX),
        "originX": round(float(x0), 2),
        "originZ": round(float(z_north), 2),
        "spacing": SPACING,
        "cols": cols,
        "rows": rows,
    }
    raw = (
        np.round(terrain * 100).astype("<i2").tobytes()
        + np.round(ground * 100).astype("<i2").tobytes()
    )
    meta["data"] = base64.b64encode(raw).decode()
    os.makedirs(os.path.dirname(args.dst) or ".", exist_ok=True)
    with open(args.dst, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))
    wrote(args.dst, f"標高グリッド {cols}×{rows}、間隔{SPACING:.0f}m、標高 {ground.min():.1f}〜{ground.max():.1f}m")
    wrote(args.water, f"水面 {len(water['polygons'])} 面に高さを書き足し")


if __name__ == "__main__":
    main()
