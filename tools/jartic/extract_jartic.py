#!/usr/bin/env python3
"""
JARTIC の交通規制情報（拡張版標準フォーマット、例: typeD_tokyo.zip）から、
ゲームの範囲内の規制だけを取り出して UTF-8 の CSV に書き出す。

使い方:
  python tools/jartic/extract_jartic.py work/typeD_tokyo.zip work/jartic/regs_c1.csv

- zip のままでも、展開した CSV（Shift_JIS）でも読める
- 範囲（BBOX）は tools/osm/extract_osm.py と同じ
- 書き出した CSV は tools/road/build-network.ts の3つ目の引数に渡す
"""
import collections
import csv
import io
import os
import sys
import zipfile

# 取り出す範囲（南, 西, 北, 東）。tools/osm/extract_osm.py と同じにする
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from progress import log, source_file, wrote  # noqa: E402
BBOX = _area_bbox("road")


def inside(row, ix):
    s, w, n, e = BBOX
    for col in ("規制場所の経度緯度", "規制場所始点", "規制場所終点"):
        for pt in row[ix[col]].split(";"):
            p = pt.split()
            if len(p) < 2:
                continue
            try:
                lon, lat = float(p[0]), float(p[1])
            except ValueError:
                continue
            if s <= lat <= n and w <= lon <= e:
                return True
    return False


def open_source(path):
    if path.lower().endswith(".zip"):
        z = zipfile.ZipFile(path)
        name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        return io.TextIOWrapper(z.open(name), encoding="cp932", errors="replace", newline="")
    return open(path, encoding="cp932", errors="replace", newline="")


def main():
    if len(sys.argv) < 3:
        raise SystemExit("使い方: python3 tools/jartic/extract_jartic.py <typeD_tokyo.zip> <出力.csv>")
    src, dst = sys.argv[1], sys.argv[2]
    log(f"JARTIC 交通規制を取り出します: {src} → {dst}")
    source_file(src, "JARTIC 交通規制情報の zip。外部URLからは取得しません")
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    reader = csv.reader(open_source(src))
    head = next(reader)
    ix = {k: i for i, k in enumerate(head)}
    count = collections.Counter()
    with open(dst, "w", encoding="utf-8", newline="") as f:
        out = csv.writer(f)
        out.writerow(head)
        for row in reader:
            if len(row) < len(head) or not inside(row, ix):
                continue
            out.writerow(row)
            count[row[ix["県別規制種別名称"]]] += 1
    wrote(dst, f"範囲内の規制 {sum(count.values())} 件")
    for name, n in count.most_common(12):
        print(f"  {name} {n}")


if __name__ == "__main__":
    main()
