#!/usr/bin/env python3
"""heightmap.json（base64入り）を heightmap.bin に変換する。

形式: 1行目にメタ情報のJSON（data以外）、続けて int16（cm単位、2面分）の標高。
クライアントは bin があればそちらを優先して読む。23区全域化で地形が
約3倍になっても、初回読み込みを抑えるための準備。
使い方: python3 tools/terrain/convert_heightmap.py [heightmap.json] [heightmap.bin]
"""
import base64
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from progress import log, wrote  # noqa: E402

src = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('apps/client/public/data/terrain/heightmap.json')
dst = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_suffix('.bin')
log(f'地形データをバイナリに変換します: {src} → {dst}')
meta = json.loads(src.read_text(encoding='utf-8'))
payload = base64.b64decode(meta.pop('data'))
head = json.dumps(meta, ensure_ascii=False).encode('utf-8')
# int16 の開始位置が偶数バイトになるよう、改行の前に空白で詰める。
# 奇数だとクライアント側で Int16Array のアライメント例外になりうる
# （クライアントは slice で吸収するよう直してあるが、形式としても揃える）
if len(head) % 2 == 0:
    head += b' '
head += b'\n'
dst.write_bytes(head + payload)
wrote(dst, f'変換前 {src.stat().st_size:,} bytes')
