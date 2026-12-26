#!/usr/bin/env python3
"""航空写真タイル（JPEG）を生の RGB バイト列へ展開する補助（P5、2026-12-26）。

tools/plateau/aerial-tint.ts から呼ばれる。引数に並べた JPEG を順に
256x256 の RGB（各1バイト）として標準出力へ連結して書く。
Node 標準には JPEG 展開が無いため、データ生成で使っている
python3 + Pillow に任せる。無い場合はその旨を出して終了する。
"""
import sys

try:
    from PIL import Image
except ImportError:
    print("Pillow がありません: python3 -m pip install Pillow", file=sys.stderr)
    sys.exit(2)

out = sys.stdout.buffer
for path in sys.argv[1:]:
    with Image.open(path) as im:
        rgb = im.convert("RGB")
        if rgb.size != (256, 256):
            rgb = rgb.resize((256, 256))
        out.write(rgb.tobytes())
