#!/usr/bin/env python3
"""
OpenStreetMap から鉄道の線路（私鉄・メトロの地上・高架・地下区間を含む）を取り出して、線路データ（rail.json）を作るスクリプト。

使い方:
  python3 tools/osm/extract_rail.py apps/client/public/data/rail/rail.json

  # Overpass API の応答を保存済みのファイルから作る場合
  python3 tools/osm/extract_rail.py apps/client/public/data/rail/rail.json --input overpass.json

ポイント:
  - 私鉄や東京メトロ等（railway=subway）も、地上・高架・地下の全区間を出す
    （東西線・日比谷線・丸ノ内線の高架、銀座線の地上区間、地下鉄の地下区間など）。
    地下区間（tunnel / layer が負 / location=underground）は F_TUNNEL フラグを付け、
    地表から見えない深さにトンネルとして置く（クライアント側で箱型に描く）。
    深さの実測は OSM に無いので layer から推定する（下記 target_height）。
    地上区間とつながる所（坑口）は勾配3%でなめらかに上がる。
  - 高さは OSM のタグ（bridge / viaduct / layer / embankment / cutting）から推定する。
    実測の高さは入っていないので、高架は約8m、築堤は約4.5m、掘割は約-3m とし、
    layer が大きいほど高くする（新幹線の高架など）。
  - 高架と地上のつなぎ目は、接続する線路に沿って勾配3%でなめらかに下ろす。
  - --terrain で標高グリッド（heightmap.json）を渡すと、地形の標高を足す。
  - 座標はゲーム内座標（メートル。x = 東、z = 南）に変換して保存する。
    変換式は packages/shared/src/geo.ts と同じ。
"""
import argparse
import array
import heapq
import json
import math
import sys
import time
import urllib.parse
import urllib.request

# 取り出す範囲（南, 西, 北, 東）。水面（extract_water.py）と同じ範囲
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402
BBOX = _area_bbox("context")

# geo.ts と同じ原点・換算
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

# 線路の種類（rail.json の k）
KINDS = {"rail": 0, "subway": 0, "light_rail": 1, "monorail": 2, "tram": 3}

# フラグ（rail.json の f）
F_BRIDGE = 1     # 橋・高架
F_EMBANKMENT = 2  # 築堤
F_CUTTING = 4    # 掘割
F_ELECTRIFIED = 8  # 架線あり
F_SERVICE = 16   # 側線・車両基地内の線路
F_TUNNEL = 32    # 地下区間（トンネル）

# 高架と地上をつなぐ勾配（3%）
SLOPE = 0.03
# 高さの変化をなめらかにするため、長い直線はこの間隔で点を増やす（m）
DENSIFY = 25.0


def proj(lon, lat):
    """緯度経度 → ゲーム内座標（x = 東、z = 南。単位はメートル）"""
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    def query(bbox):
        return f"""[out:json][timeout:180];
(
  way["railway"~"^(rail|subway|light_rail|tram|monorail|narrow_gauge)$"]{bbox};
);
out geom;
"""
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-rail-extract/1.0 (github.com/jikantoki/shutoko)", rows, cols, label="鉄道")}

def is_underground(tags):
    """地下区間か（tunnel / layer が負 / location=underground）"""
    if tags.get("tunnel") not in (None, "no"):
        return True
    if tags.get("location") == "underground":
        return True
    try:
        return int(tags.get("layer", "0")) < 0
    except ValueError:
        return False


def target_height(tags):
    """タグから線路の高さ（地面=0）を推定する"""
    try:
        layer = int(tags.get("layer", "0"))
    except ValueError:
        layer = 0
    if is_underground(tags):
        # 地下区間の深さ（レール面）。実測は無いので layer の段数で推定する。
        # layer -1（または指定なし）は地下1層ぶんとして -12m（天井は約-7mで地表に出ない）、
        # 1段深くなるごとに8mずつ下げ、-36mで頭打ちにする
        return -12.0 - min(3, max(0, -layer - 1)) * 8.0
    bridge = tags.get("bridge") in ("yes", "viaduct", "aqueduct")
    if tags.get("railway") in ("monorail", "light_rail"):
        # ゆりかもめ・東京モノレールはほぼ全線高架
        return max(10.0, 8.0 + max(0, layer - 1) * 6.0)
    if bridge or layer >= 2:
        return 8.0 + max(0, layer - 1) * 6.0
    if layer == 1:
        return 7.0
    if tags.get("embankment") == "yes":
        return 4.5
    if tags.get("cutting") == "yes":
        return -3.0
    return 0.0


def flags_of(tags):
    f = 0
    if tags.get("bridge") in ("yes", "viaduct", "aqueduct"):
        f |= F_BRIDGE
    if tags.get("embankment") == "yes":
        f |= F_EMBANKMENT
    if tags.get("cutting") == "yes":
        f |= F_CUTTING
    if tags.get("electrified") == "contact_line":
        f |= F_ELECTRIFIED
    if tags.get("service"):
        f |= F_SERVICE
    if is_underground(tags):
        f |= F_TUNNEL
    return f


def gauge_of(tags):
    try:
        return int(str(tags.get("gauge", "")).split(";")[0])
    except ValueError:
        return 1372 if tags.get("railway") == "tram" else 1067


def clip_segment(a, b, rect):
    """線分を範囲（x0, z0, x1, z1）で切り取る。範囲外なら None"""
    x0, z0, x1, z1 = rect
    dx, dz = b[0] - a[0], b[1] - a[1]
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, a[0] - x0), (dx, x1 - a[0]), (-dz, a[1] - z0), (dz, z1 - a[1])):
        if p == 0:
            if q < 0:
                return None
        else:
            t = q / p
            if p < 0:
                t0 = max(t0, t)
            else:
                t1 = min(t1, t)
            if t0 > t1:
                return None
    return (
        (a[0] + dx * t0, a[1] + dz * t0),
        (a[0] + dx * t1, a[1] + dz * t1),
    )


def clip_polyline(pts, rect):
    """折れ線を範囲で切り取り、つながった部分ごとのリストにする"""
    parts, cur = [], []
    for a, b in zip(pts, pts[1:]):
        seg = clip_segment(a, b, rect)
        if seg is None:
            if len(cur) >= 2:
                parts.append(cur)
            cur = []
            continue
        if cur and math.hypot(cur[-1][0] - seg[0][0], cur[-1][1] - seg[0][1]) < 0.01:
            cur.append(seg[1])
        else:
            if len(cur) >= 2:
                parts.append(cur)
            cur = [seg[0], seg[1]]
    if len(cur) >= 2:
        parts.append(cur)
    return parts


def densify(pts):
    """長い直線に点を増やして、高さの坂をなめらかにできるようにする"""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        steps = max(1, math.ceil(length / DENSIFY))
        for i in range(1, steps + 1):
            t = i / steps
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def collect(elements, rect):
    """OSM の要素から線路の区間を取り出す（地下区間を含む）"""
    segs = []
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] != "way" or tags.get("railway") not in KINDS:
            continue
        # 地下区間も出す（F_TUNNEL を付け、深さは target_height で推定する）
        pts = [proj(g["lon"], g["lat"]) for g in el.get("geometry", [])]
        if len(pts) < 2:
            continue
        for part in clip_polyline(pts, rect):
            part = densify(part)
            length = sum(
                math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(part, part[1:])
            )
            if length < 3:
                continue
            segs.append(
                {
                    "pts": part,
                    "length": length,
                    "target": target_height(tags),
                    "kind": KINDS[tags["railway"]],
                    "gauge": gauge_of(tags),
                    "flags": flags_of(tags),
                }
            )
    return segs


def node_key(pt):
    return (round(pt[0], 1), round(pt[1], 1))


def assign_heights(segs):
    """
    各点の高さを決める。
    高架・築堤・掘割の区間はその高さにし、つながっている地上の区間は
    接続点から勾配3%でなめらかに寄せる。
    """
    # 接続点（区間の端点）ごとに、つながる区間を集める
    ends = {}
    for i, seg in enumerate(segs):
        for end in (0, 1):
            key = node_key(seg["pts"][0] if end == 0 else seg["pts"][-1])
            seg.setdefault("nodes", [None, None])[end] = key
            ends.setdefault(key, []).append(i)

    # 接続点の高さの初期値（つながる区間の中で一番高い／低いもの）
    node_h = {}
    for key, idxs in ends.items():
        targets = [segs[i]["target"] for i in idxs]
        # 地上と地下（坑口）がつながる点は地上側の高さにし、地下側が勾配で上がってくる。
        # 地下同士なら一番深い方、地上同士なら一番高い方
        node_h[key] = max(targets) if max(targets) >= 0 else min(targets)

    # 高さを接続に沿って伝える（遠ざかるほど勾配の分だけ地面に近づく）
    heap = [(-abs(h), key) for key, h in node_h.items() if h != 0]
    heapq.heapify(heap)
    while heap:
        _, key = heapq.heappop(heap)
        h = node_h[key]
        for i in ends[key]:
            seg = segs[i]
            other = seg["nodes"][1] if seg["nodes"][0] == key else seg["nodes"][0]
            if other == key:
                continue
            # 高架の高さを地下区間へ、地下の深さを地上区間へは伝えない（坑口で段が付くのを防ぐ）
            if (h < 0 and seg["target"] >= 0) or (h > 0 and seg["target"] < 0):
                continue
            cand = h - math.copysign(SLOPE * seg["length"], h)
            if h > 0 and cand > node_h[other] and cand > seg["target"]:
                node_h[other] = cand
                heapq.heappush(heap, (-abs(cand), other))
            elif h < 0 and cand < node_h[other] and cand < seg["target"]:
                node_h[other] = cand
                heapq.heappush(heap, (-abs(cand), other))

    for seg in segs:
        ha = node_h[seg["nodes"][0]]
        hb = node_h[seg["nodes"][1]]
        target = seg["target"]
        heights = []
        s = 0.0
        for j, pt in enumerate(seg["pts"]):
            if j > 0:
                prev = seg["pts"][j - 1]
                s += math.hypot(pt[0] - prev[0], pt[1] - prev[1])
            if target >= 0:
                h = max(target, ha - SLOPE * s, hb - SLOPE * (seg["length"] - s), 0.0)
            else:
                # 地下・掘割は、接続点（坑口など）から勾配3%で下りて目標の深さに寄せる
                # （近い方の接続点からの下りが効き、目標より深くはならない）
                h = min(0.0, max(target, ha - SLOPE * s, hb - SLOPE * (seg["length"] - s)))
            heights.append(h)
        seg["heights"] = heights


def main():
    ap = argparse.ArgumentParser(description="OSM から鉄道の線路データを作る（メトロの地上・高架・地下区間を含む）")
    ap.add_argument("dst", help="出力先（rail.json）")
    ap.add_argument("--input", help="Overpass API の応答 JSON（省略時は取得する）")
    ap.add_argument("--terrain", help="標高グリッド（heightmap.json）。地形の標高を足す")
    args = ap.parse_args()
    t0 = time.time()
    log(f"鉄道データを作ります → {args.dst}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))

    if args.input:
        with open(args.input, encoding="utf-8") as f:
            data = json.load(f)
    else:
        data = fetch_overpass()

    s, w, n, e = BBOX
    x0, z_south = proj(w, s)
    x1, z_north = proj(e, n)
    rect = (x0, z_north, x1, z_south)

    segs = collect(data["elements"], rect)
    assign_heights(segs)
    if args.terrain:
        add_terrain(segs, args.terrain)

    out = {
        "source": "OpenStreetMap contributors",
        "license": "ODbL",
        "bbox": list(BBOX),
        "segments": [
            {
                "k": seg["kind"],
                "g": seg["gauge"],
                "f": seg["flags"],
                "pts": [
                    v
                    for (x, z), h in zip(seg["pts"], seg["heights"])
                    for v in (round(x, 1), round(h, 2), round(z, 1))
                ],
            }
            for seg in segs
        ],
    }
    with open(args.dst, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    total_km = sum(seg["length"] for seg in segs) / 1000
    elevated_km = sum(seg["length"] for seg in segs if seg["target"] >= 7) / 1000
    tunnel_km = sum(seg["length"] for seg in segs if seg["flags"] & F_TUNNEL) / 1000
    wrote(args.dst, f"線路 {len(segs)} 区間、合計 {total_km:.0f}km、うち高架 {elevated_km:.0f}km、地下 {tunnel_km:.0f}km")




def add_terrain(segs, meta_path):
    """地形の標高を各点の高さに足す（高架は400m、地上は80mの範囲で平均）"""
    import os

    with open(meta_path, encoding="utf-8") as f:
        meta = json.load(f)
    import base64

    cm = array.array("h")
    cm.frombytes(base64.b64decode(meta["data"]))
    cols, rows, spacing = meta["cols"], meta["rows"], meta["spacing"]
    n = cols * rows
    ground = cm[n:2 * n]

    def sample(x, z):
        gx = min(max((x - meta["originX"]) / spacing, 0), cols - 1.001)
        gz = min(max((z - meta["originZ"]) / spacing, 0), rows - 1.001)
        ix, iz = int(gx), int(gz)
        fx, fz = gx - ix, gz - iz
        return (
            ground[iz * cols + ix] * (1 - fx) * (1 - fz)
            + ground[iz * cols + ix + 1] * fx * (1 - fz)
            + ground[(iz + 1) * cols + ix] * (1 - fx) * fz
            + ground[(iz + 1) * cols + ix + 1] * fx * fz
        ) / 100

    for seg in segs:
        pts = seg["pts"]
        heights = [sample(x, z) for x, z in pts]
        dists = [0.0]
        for a, b in zip(pts, pts[1:]):
            dists.append(dists[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        window = 400 if abs(seg["target"]) > 1.5 else 80
        smoothed = []
        lo = 0
        for i, d in enumerate(dists):
            while dists[lo] < d - window / 2:
                lo += 1
            hi = i
            while hi + 1 < len(dists) and dists[hi + 1] <= d + window / 2:
                hi += 1
            part = heights[lo:hi + 1]
            smoothed.append(sum(part) / len(part))
        seg["heights"] = [h + g for h, g in zip(seg["heights"], smoothed)]


if __name__ == "__main__":
    main()
