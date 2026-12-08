#!/usr/bin/env python3
"""
道路ネットワーク（network.json）の各点の高さに、地形の標高を焼き込むスクリプト。

通常は不要（ゲームが読み込み時に標高を足す）。サーバー側で高さが必要なとき用。

使い方:
  python3 tools/terrain/apply_terrain.py \
      apps/client/public/data/terrain/heightmap.json \
      apps/client/public/data/road/network.json

道路ネットワークを作り直したら（npm run data:road）、そのあとでこれを実行する。
二重に足さないよう、適用済みの標高データのハッシュを network.json に記録し、
同じデータでは再実行しても何もしない。

高さの決め方:
  - 一般道は地面の標高に沿わせる（80mの範囲で平均して、細かい凹凸を消す）
  - 高架・トンネル・掘割は、構造物の高さに地形を足す。
    橋の下の川や谷で路面が沈まないよう、400mの範囲で平均した標高を使う
"""
import argparse
import base64
import hashlib
import json
import os
import sys

import numpy as np


def load_ground(meta_path):
    with open(meta_path, encoding="utf-8") as f:
        meta = json.load(f)
    data = base64.b64decode(meta["data"])
    cm = np.frombuffer(data, dtype="<i2")
    n = meta["cols"] * meta["rows"]
    ground = cm[n:2 * n].reshape(meta["rows"], meta["cols"]).astype(np.float64) / 100
    return meta, ground, hashlib.sha256(data).hexdigest()[:16]


def sample(meta, ground, xs, zs):
    gx = np.clip((xs - meta["originX"]) / meta["spacing"], 0, meta["cols"] - 1.001)
    gz = np.clip((zs - meta["originZ"]) / meta["spacing"], 0, meta["rows"] - 1.001)
    ix = gx.astype(int)
    iz = gz.astype(int)
    fx = gx - ix
    fz = gz - iz
    return (
        ground[iz, ix] * (1 - fx) * (1 - fz)
        + ground[iz, ix + 1] * fx * (1 - fz)
        + ground[iz + 1, ix] * (1 - fx) * fz
        + ground[iz + 1, ix + 1] * fx * fz
    )


def smooth_along(values, dists, window):
    """距離 dists に沿って、window（m）の範囲で平均する"""
    if len(values) < 3 or window <= 0:
        return values
    # 台形近似の累積
    seg = np.diff(dists)
    cum = np.concatenate([[0], np.cumsum((values[:-1] + values[1:]) / 2 * seg)])
    lo = np.searchsorted(dists, dists - window / 2)
    hi = np.searchsorted(dists, dists + window / 2)
    hi = np.maximum(hi, lo + 1)
    hi = np.minimum(hi, len(values) - 1)
    span = np.maximum(dists[hi] - dists[lo], 1e-6)
    return (cum[hi] - cum[lo]) / span


def main():
    ap = argparse.ArgumentParser(description="道路ネットワークに標高を足す")
    ap.add_argument("heightmap", help="標高グリッド（heightmap.json）")
    ap.add_argument("network", help="道路ネットワーク（network.json）")
    args = ap.parse_args()

    meta, ground, digest = load_ground(args.heightmap)
    with open(args.network, encoding="utf-8") as f:
        net = json.load(f)
    applied = net.get("terrain")
    if applied:
        if applied.get("hash") == digest:
            print("すでに同じ標高が適用済みです。何もしません")
            return
        print(
            "別の標高が適用済みです。道路ネットワークを作り直してから実行してください"
            "（npm run data:road）",
            file=sys.stderr,
        )
        sys.exit(1)

    for edge in net["edges"]:
        pts = np.asarray(edge["pts"], dtype=np.float64).reshape(-1, 3)
        if len(pts) == 0:
            continue
        heights = sample(meta, ground, pts[:, 0], pts[:, 2])
        dists = np.concatenate(
            [[0], np.cumsum(np.hypot(np.diff(pts[:, 0]), np.diff(pts[:, 2])))]
        )
        structure = edge.get("bridge") or edge.get("tunnel") or np.abs(pts[:, 1]).max() > 1.5
        heights = smooth_along(heights, dists, 400 if structure else 80)
        pts[:, 1] = np.round(pts[:, 1] + heights, 2)
        edge["pts"] = pts.reshape(-1).tolist()
    net["terrain"] = {"source": meta.get("source", ""), "hash": digest}
    with open(args.network, "w", encoding="utf-8") as f:
        json.dump(net, f, ensure_ascii=False, separators=(",", ":"))
    print(f"道路 {len(net['edges'])} 区間に標高を適用しました")


if __name__ == "__main__":
    main()
