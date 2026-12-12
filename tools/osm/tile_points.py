#!/usr/bin/env python3
"""点データ（店・施設・建物名看板など）を1kmタイルに分割する。

都区内全域化で件数が約3倍になっても、クライアントが近くのタイルだけ
読めるようにするための準備。元のJSONはそのまま残し、同じフォルダに
tiles/manifest.json と tiles/<tx>_<tz>.json を作る。

対応形式:
  shops.json         {"shops": [{"x":..,"z":..}, ...]}（fronts.json も同じ並びで分割）
  facilities.json    {"facilities": [{"x":..,"z":..}, ...]}
  auto.json          同上
  signs.json         {"signs": [[x, z, ...], ...]}
  building-names.json {"buildings": [[x, z, ...], ...]}

使い方: python3 tools/osm/tile_points.py apps/client/public/data/shops/shops.json [...]
"""
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from progress import log, wrote  # noqa: E402

TILE = 1000
KEYS = {'shops': 'shops', 'facilities': 'facilities', 'signs': 'signs', 'buildings': 'buildings'}


def split(path: Path) -> None:
    data = json.loads(path.read_text(encoding='utf-8'))
    key = next((k for k in KEYS if k in data), None)
    if key is None:
        log(f'{path}: 対応形式ではないため飛ばします')
        return
    items = data[key]
    fronts = None
    if key == 'shops':
        fp = path.with_name('fronts.json')
        if fp.exists():
            fronts = json.loads(fp.read_text(encoding='utf-8')).get('fronts')
            if fronts is not None and len(fronts) != len(items):
                fronts = None
    tiles: dict[str, dict] = {}
    for i, item in enumerate(items):
        x, z = (item['x'], item['z']) if isinstance(item, dict) else (item[0], item[1])
        tkey = f'{math.floor(x / TILE)}_{math.floor(z / TILE)}'
        tile = tiles.setdefault(tkey, {key: []} | ({'fronts': []} if fronts is not None else {}))
        tile[key].append(item)
        if fronts is not None:
            tile['fronts'].append(fronts[i])
    out = path.parent / 'tiles'
    out.mkdir(exist_ok=True)
    manifest = {'tileSize': TILE, 'key': key, 'total': len(items), 'tiles': {}}
    for tkey, tile in sorted(tiles.items()):
        (out / f'{tkey}.json').write_text(json.dumps(tile, ensure_ascii=False), encoding='utf-8')
        manifest['tiles'][tkey] = len(tile[key])
    (out / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
    log(f'{path}: {len(items)}件 → {len(tiles)}タイル（{out}）')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit('使い方: python3 tools/osm/tile_points.py <shops.json> [facilities.json ...]')
    log(f'点データを1kmタイルに分割します（{len(sys.argv) - 1} ファイル）')
    for index, arg in enumerate(sys.argv[1:], 1):
        log(f'{index}/{len(sys.argv) - 1} ファイル目: {arg}')
        split(Path(arg))
