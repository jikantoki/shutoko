#!/usr/bin/env python3
"""土地利用・鉄道の既存 JSON をタイル形式へ切り分ける（L3、docs/r4-muse41.md）。

使い方:
  python3 tools/osm/split_landuse_rail_tiles.py
  python3 tools/osm/split_landuse_rail_tiles.py --landuse apps/client/public/data/landuse/landuse.json --rail apps/client/public/data/rail/rail.json --cell 2000

入力は従来形式（landuse.json / rail.json）で、同じフォルダへ
  manifest.json / tiles/{tx}_{tz}.json / coarse.json
を書く。従来ファイルは消さない（旧クライアント・生成用に残す。
manifest が無い環境ではクライアントが従来形式へフォールバックする）。

切り分け規則:
  土地利用: 面の重心のセルへ1回だけ入れる。セルより大きい面は
    交わる全タイルへ id 付きで入れ、描画側が id で重複を除く。
    coarse は面積 30,000m² 以上を 50m 簡略化・座標は1m丸めした粗全体版（地図用）。
  鉄道: 区間の折れ線をセル境界で切り分け、各小片を自分のセルへ
    入れる（合計長は元と一致）。coarse は側線（f&16）を除き
    50m 簡略化した [x, z] 列（地図用の将来接続分。現行の
    railLayer.ts は未接続で従来 rail.json を読む）。

検証: 土地利用の id が全件ちょうど1回以上現れること、鉄道の
小片合計長が元の長さと 0.1% 以内で一致すること、タイル最大
サイズをコンソールへ出す。失敗したら終了コード1で止める。
"""
import argparse
import json
import math
import sys
from pathlib import Path

CELL_DEFAULT = 2000
COARSE_MIN_AREA = 30000.0
COARSE_SIMPLIFY_M = 50.0
RAIL_COARSE_SIMPLIFY_M = 50.0


def tile_key(x, z, cell):
    return f"{math.floor(x / cell)}_{math.floor(z / cell)}"


def simplify(pts, dim, min_dist):
    """点列（dim 次元）を min_dist 未満の点間隔で間引く。両端は残す。"""
    n = len(pts) // dim
    if n <= 2:
        return list(pts)
    out = list(pts[:dim])
    last = pts[:dim]
    for i in range(1, n - 1):
        p = pts[i * dim:(i + 1) * dim]
        # x/z 平面距離で判定（鉄道は y を含む3次元列）
        dx = p[0] - last[0]
        dz = p[dim - 1] - last[dim - 1]
        if dx * dx + dz * dz >= min_dist * min_dist:
            out.extend(p)
            last = p
    out.extend(pts[(n - 1) * dim:])
    return out


def polygon_area(pts):
    area2 = 0.0
    n = len(pts) // 2
    for i in range(n):
        j = (i + 1) % n
        area2 += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1]
    return abs(area2) / 2


def split_landuse(data, cell):
    tiles = {}
    coarse = []
    seen_ids = set()
    assignments = 0
    for idx, poly in enumerate(data["polygons"]):
        pts = poly["pts"]
        if len(pts) < 6:
            continue
        xs = pts[0::2]
        zs = pts[1::2]
        min_x, max_x = min(xs), max(xs)
        min_z, max_z = min(zs), max(zs)
        entry = {"k": poly["k"], "id": idx, "pts": pts}
        if max_x - min_x > cell or max_z - min_z > cell:
            keys = [
                f"{tx}_{tz}"
                for tx in range(math.floor(min_x / cell), math.floor(max_x / cell) + 1)
                for tz in range(math.floor(min_z / cell), math.floor(max_z / cell) + 1)
            ]
        else:
            keys = [tile_key((min_x + max_x) / 2, (min_z + max_z) / 2, cell)]
        for key in keys:
            tiles.setdefault(key, []).append(entry)
            assignments += 1
        seen_ids.add(idx)
        if polygon_area(pts) >= COARSE_MIN_AREA:
            coarse.append({"k": poly["k"], "id": idx, "pts": [round(v) for v in simplify(pts, 2, COARSE_SIMPLIFY_M)]})
    return tiles, coarse, seen_ids, assignments


def split_segment_by_cell(pts, cell):
    """折れ線 [x,y,z,...] をセル境界で切り分ける。{key: [pts, ...]}"""
    out = {}

    def push(key, piece):
        if len(piece) >= 6:
            out.setdefault(key, []).append(piece)

    for i in range(0, len(pts) - 5, 3):
        ax, ay, az = pts[i], pts[i + 1], pts[i + 2]
        bx, by, bz = pts[i + 3], pts[i + 4], pts[i + 5]
        for _ in range(10000):
            key_a = tile_key(ax, az, cell)
            if key_a == tile_key(bx, bz, cell):
                push(key_a, [ax, ay, az, bx, by, bz])
                break
            dx, dz = bx - ax, bz - az
            t = 1.0
            if dx > 0:
                t = min(t, ((math.floor(ax / cell) + 1) * cell - ax) / dx)
            elif dx < 0:
                t = min(t, (math.floor(ax / cell) * cell - ax) / dx)
            if dz > 0:
                t = min(t, ((math.floor(az / cell) + 1) * cell - az) / dz)
            elif dz < 0:
                t = min(t, (math.floor(az / cell) * cell - az) / dz)
            if not t > 0:
                t = 1e-12
            if t >= 1:
                push(key_a, [ax, ay, az, bx, by, bz])
                break
            mx, my, mz = ax + dx * t, ay + (by - ay) * t, az + dz * t
            push(key_a, [ax, ay, az, mx, my, mz])
            ax, ay, az = mx + dx * 1e-12, my, mz + dz * 1e-12
    # 連続する小片（同じセル・端点一致）を1本につなぎ直す
    for key, pieces in out.items():
        merged = []
        for piece in pieces:
            if merged and abs(merged[-1][-3] - piece[0]) < 1e-6 and abs(merged[-1][-1] - piece[2]) < 1e-6:
                merged[-1].extend(piece[3:])
            else:
                merged.append(list(piece))
        out[key] = merged
    return out


def polyline_length(pts, dim=3):
    total = 0.0
    for i in range(0, len(pts) - dim, dim):
        total += math.hypot(pts[i + dim] - pts[i], pts[i + dim + dim - 1] - pts[i + dim - 1])
    return total


def split_rail(data, cell):
    tiles = {}
    coarse = []
    total_len = 0.0
    piece_len = 0.0
    for seg in data["segments"]:
        pts = seg["pts"]
        total_len += polyline_length(pts)
        for key, polys in split_segment_by_cell(pts, cell).items():
            for piece in polys:
                piece_len += polyline_length(piece)
                tiles.setdefault(key, []).append(
                    {"k": seg["k"], "g": seg["g"], "f": seg["f"], "pts": piece}
                )
        if not seg["f"] & 16:
            xz = []
            for i in range(0, len(pts) - 2, 3):
                xz.extend([pts[i], pts[i + 2]])
            coarse.append({"f": seg["f"], "pts": [round(v) for v in simplify(xz, 2, RAIL_COARSE_SIMPLIFY_M)]})
    return tiles, coarse, total_len, piece_len


def write_tiles(out_dir, tiles, coarse, cell, source_name, source_bytes, extra):
    out_dir = Path(out_dir)
    tiles_dir = out_dir / "tiles"
    tiles_dir.mkdir(parents=True, exist_ok=True)
    # 自分が管理する古いタイルだけ消す（範囲が縮んだときの残骸防止）
    for old in tiles_dir.glob("*.json"):
        old.unlink()
    total_bytes = 0
    max_bytes = 0
    for key in sorted(tiles):
        payload = json.dumps({"polygons": tiles[key]} if "polygons" in extra else {"segments": tiles[key]},
                             separators=(",", ":"))
        path = tiles_dir / f"{key}.json"
        path.write_text(payload)
        total_bytes += len(payload)
        max_bytes = max(max_bytes, len(payload))
    coarse_payload = json.dumps(
        {"polygons": coarse} if "polygons" in extra else {"segments": coarse},
        separators=(",", ":"),
    )
    (out_dir / "coarse.json").write_text(coarse_payload)
    manifest = {
        "version": 1,
        "cell": cell,
        "tiles": sorted(tiles.keys()),
        "source": source_name,
        "sourceBytes": source_bytes,
        "tileBytesTotal": total_bytes,
        "tileBytesMax": max_bytes,
        "coarseBytes": len(coarse_payload),
        **{k: v for k, v in extra.items() if k != "polygons"},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")))
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--landuse", default="apps/client/public/data/landuse/landuse.json")
    parser.add_argument("--rail", default="apps/client/public/data/rail/rail.json")
    parser.add_argument("--cell", type=int, default=CELL_DEFAULT)
    parser.add_argument("--skip-landuse", action="store_true")
    parser.add_argument("--skip-rail", action="store_true")
    args = parser.parse_args()
    cell = args.cell
    failed = False

    if not args.skip_landuse:
        path = Path(args.landuse)
        raw = path.read_bytes()
        data = json.loads(raw)
        tiles, coarse, seen_ids, assignments = split_landuse(data, cell)
        expected = {i for i, p in enumerate(data["polygons"]) if len(p["pts"]) >= 6}
        if seen_ids != expected:
            print(f"[landuse] NG: id 欠落 {len(expected - seen_ids)} 件", file=sys.stderr)
            failed = True
        manifest = write_tiles(
            path.parent, tiles, coarse, cell, path.name, len(raw),
            {"polygons": True, "polygonCount": len(expected),
             "assignments": assignments, "coarseCount": len(coarse)},
        )
        print(
            f"[landuse] {len(expected)}面 -> タイル{len(tiles)}枚 "
            f"(割当{assignments}件・重複{assignments - len(expected)}件) "
            f"合計{manifest['tileBytesTotal']}B 最大{manifest['tileBytesMax']}B "
            f"coarse{len(coarse)}面 {manifest['coarseBytes']}B (元{len(raw)}B)"
        )

    if not args.skip_rail:
        path = Path(args.rail)
        raw = path.read_bytes()
        data = json.loads(raw)
        tiles, coarse, total_len, piece_len = split_rail(data, cell)
        if total_len > 0 and abs(piece_len - total_len) / total_len > 0.001:
            print(
                f"[rail] NG: 小片合計長 {piece_len:.1f}m が元 {total_len:.1f}m と不一致",
                file=sys.stderr,
            )
            failed = True
        piece_count = sum(len(v) for v in tiles.values())
        manifest = write_tiles(
            path.parent, tiles, coarse, cell, path.name, len(raw),
            {"segmentCount": len(data["segments"]), "pieceCount": piece_count,
             "coarseCount": len(coarse)},
        )
        print(
            f"[rail] {len(data['segments'])}区間 -> 小片{piece_count}本 タイル{len(tiles)}枚 "
            f"合計{manifest['tileBytesTotal']}B 最大{manifest['tileBytesMax']}B "
            f"coarse{len(coarse)}本 {manifest['coarseBytes']}B (元{len(raw)}B) "
            f"長さ 元{total_len:.0f}m 小片{piece_len:.0f}m"
        )

    if failed:
        sys.exit(1)
    print("完了: manifest.json / tiles/ / coarse.json を書きました（従来JSONは残しています）")


if __name__ == "__main__":
    main()
