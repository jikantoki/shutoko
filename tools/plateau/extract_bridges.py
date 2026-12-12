#!/usr/bin/env python3
"""
PLATEAU の橋梁モデル（udx/brid）から、橋の床版の上面の高さを取り出すスクリプト。
道路の高さ合わせ（tools/road/build-network.ts の --decks）に使う。

使い方:
  python3 tools/plateau/extract_bridges.py work/13100_tokyo23-ku_2022_citygml_1_2_op.zip work/plateau/bridge_decks.bin
  （zip の代わりに、brid の .gml を展開したフォルダ（work/plateau/brid）でもよい）

やっていること:
  - 橋のモデル（LOD2、テクスチャ付きの面の集まり）の面のうち、上を向いた水平に近い面（法線の上向き成分 0.85 以上）
    だけを使う。床版の上面（路面）・歩道・高欄の上面などがこれに当たる。下向きの面（床版の裏）は使わない
    （CityGML の面は外から見て反時計回り＝法線が外向きなので、向きで上面と裏面を分けられる）
  - 2m 四方のマスに塗り、マスごとに面の高さ（標高 T.P.、m）の一覧を持つ。0.6m 以内の高さは同じ段にまとめる。
    上下に重なった道路（レインボーブリッジの上下2層、JCT の立体交差）は、1つのマスに複数の段として入る
  - 座標はゲームと同じ（原点 北緯35.6795度・東経139.7625度、x = 東、z = 南、m）

出力（リトルエンディアン）:
  'DECK'（4バイト）, 版（uint32 = 1）, マスの大きさ（float32, m）, マスの数（uint32）
  マスごとに: ix（int16）, iz（int16）, 段の数 n（uint8）, 高さ n 個（int16, cm）

PLATEAU の東京23区（2022年度）の橋梁モデルは 713 橋で、首都高の高架は中央区・港区・江東区などの
臨海側を中心に約30%の区間に当たる（それ以外の区間は OSM のタグからの推定で高さを決める）。
"""
import glob
import math
import os
import re
import struct
import sys
import zipfile

import numpy as np

from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON  # noqa: E402
from progress import log, source_file, wrote  # noqa: E402
M_PER_DEG_LAT = 110950.0
M_PER_DEG_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))
CELL = 2.0


def gml_sources(src):
    """(名前, 中身) を順に返す"""
    if os.path.isdir(src):
        for f in sorted(glob.glob(os.path.join(src, "*.gml"))):
            with open(f, encoding="utf-8") as fh:
                yield os.path.basename(f), fh.read()
    else:
        with zipfile.ZipFile(src) as z:
            for name in sorted(z.namelist()):
                if "/udx/brid/" in name and name.endswith(".gml"):
                    yield os.path.basename(name), z.read(name).decode("utf-8")


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    src, out = sys.argv[1], sys.argv[2]
    log(f"橋の床版の高さを取り出します: {src} → {out}")
    source_file(src, "PLATEAU CityGML の zip。外部URLからは取得しません")
    cells = {}
    files = polys = used = 0
    for name, text in gml_sources(src):
        files += 1
        if files % 100 == 0:
            log(f"橋梁モデル {files} ファイル処理中（面 {polys} 個、上向き {used} 個）")
        for pl in re.findall(r"<gml:posList>([^<]*)</gml:posList>", text):
            v = np.array(pl.split(), float).reshape(-1, 3)
            polys += 1
            if len(v) < 4:
                continue
            # 緯度・経度・標高 → ゲームの座標（x 東, y 上, z 南）
            x = (v[:, 1] - ORIGIN_LON) * M_PER_DEG_LON
            z = -(v[:, 0] - ORIGIN_LAT) * M_PER_DEG_LAT
            P = np.stack([x, v[:, 2], z], 1)[:-1]
            # 面の法線（ニューウェル法）
            a, b = P, np.roll(P, -1, axis=0)
            n = np.array([
                np.sum((a[:, 1] - b[:, 1]) * (a[:, 2] + b[:, 2])),
                np.sum((a[:, 2] - b[:, 2]) * (a[:, 0] + b[:, 0])),
                np.sum((a[:, 0] - b[:, 0]) * (a[:, 1] + b[:, 1])),
            ])
            L = np.linalg.norm(n)
            if L < 1e-9:
                continue
            n /= L
            if n[1] < 0.85:
                continue
            used += 1
            xs, zs = P[:, 0], P[:, 2]
            ix0, ix1 = int(math.floor(xs.min() / CELL)), int(math.floor(xs.max() / CELL))
            iz0, iz1 = int(math.floor(zs.min() / CELL)), int(math.floor(zs.max() / CELL))
            GX, GZ = np.meshgrid((np.arange(ix0, ix1 + 1) + 0.5) * CELL, (np.arange(iz0, iz1 + 1) + 0.5) * CELL)
            inside = np.zeros(GX.shape, bool)
            j = len(P) - 1
            for i in range(len(P)):
                c = ((zs[i] > GZ) != (zs[j] > GZ)) & (
                    GX < (xs[j] - xs[i]) * (GZ - zs[i]) / (zs[j] - zs[i] + 1e-12) + xs[i]
                )
                inside ^= c
                j = i
            if inside.any():
                rc = np.argwhere(inside)
                pts = [(ix0 + c, iz0 + r, GX[r, c], GZ[r, c]) for r, c in rc]
            else:
                # マスの中心に当たらない細い面は、重心のマスに入れる
                mx, mz = xs.mean(), zs.mean()
                pts = [(int(math.floor(mx / CELL)), int(math.floor(mz / CELL)), mx, mz)]
            d = -np.dot(n, P[0])
            for kx, kz, px, pz in pts:
                h = -(n[0] * px + n[2] * pz + d) / n[1]
                cells.setdefault((kx, kz), []).append(h)
    with open(out, "wb") as f:
        f.write(b"DECK")
        f.write(struct.pack("<IfI", 1, CELL, len(cells)))
        for (kx, kz), hs in cells.items():
            hs.sort()
            lv = []
            for h in hs:
                if lv and h - lv[-1] < 0.6:
                    lv[-1] = h
                else:
                    lv.append(h)
            lv = lv[:255]
            f.write(struct.pack("<hhB", kx, kz, len(lv)))
            f.write(struct.pack("<%dh" % len(lv), *[int(round(h * 100)) for h in lv]))
    wrote(out, f"橋のモデル {files} ファイル、面 {polys} 個（上向き {used} 個）、マス {len(cells)} 個")


if __name__ == "__main__":
    main()
