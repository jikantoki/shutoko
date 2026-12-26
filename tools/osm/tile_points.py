#!/usr/bin/env python3
"""点データ（店・施設・看板・駐車場・バス停など）を1kmタイルに分割する。

エリアは今後も拡大していくため、全域の地図データを一括で読む処理は
基本的に避ける（2026-12-23 ユーザー方針、docs/development.md L2）。
クライアントは近くのタイルだけを遅延読み込みし、離れたら捨てる。
元のJSONは生成の入力としてそのまま残す。

出力先（同じフォルダ内）:
  shops.json          → tiles/            （fronts.json も同じ並びで同梱。
                                            あわせて bustle.json＝にぎやかさ格子を焼く）
  facilities.json     → tiles/
  building-names.json → tiles/
  それ以外            → <ファイル名>-tiles/  （signs.json → signs-tiles/ 等。
                                            以前は signs と building-names が
                                            同じ buildings/tiles/ へ書いて
                                            後勝ちで上書き衝突していた）
  bus-01.json 等の複数 → bus-tiles/       （k=bus_stop だけの軽量版に絞る。
                                            路線等の使わない分は落とす）
  barrier*.json        → barrier-tiles/   （hedge/fence/gate/bollard だけに絞る。G8/K8）
  power*.json          → power-tiles/     （tower/line/minor_line だけに絞る。K9。
                                            線はタイル境界で切って各タイルへ入れる）

各タイルフォルダに manifest.json（tileSize / key / total / tiles{キー:件数}）と
<tx>_<tz>.json（tx=floor(x/1000), tz=floor(z/1000)）を書く。
古いタイルファイルは書き直し前に消す（範囲が縮んだときの残骸防止）。

対応形式:
  shops.json          {"shops": [{"x":..,"z":..}, ...]}（+ fronts.json）
  facilities/auto.json {"facilities": [{"x":..,"z":..}, ...]}
  parking.json        {"lots": [{"x":..,"z":..}, ...]}
  large.json          {"buildings": [{"poly":[x,z,...]}, ...]}（代表点はポリゴン重心）
  building-names.json {"buildings": [[x, z, ...], ...]}
  signs.json          {"signs": [[x, z, ...], ...]}
  poi.json            {"poi": [[x, z, ...], ...]}
  billboards.json     {"billboards": [{"x":..,"z":..}, ...]}
  street-lamps.json   {"lamps": [[x, z], ...]}（実在の街灯。P6）
  opening-hours.json  {"hours": [[x, z, ...], ...]}
  bus-*.json          {"items": [{"k":"bus_stop","x":..,"z":..}, ...]}
  barrier*.json       {"items": [{"k":"hedge"|"fence"|"gate"|"bollard","x":..,"z":..,
                                  "pts":[x,z,...]}, ...]}（G8/K8。他の barrier 種は落とす）
  power*.json         {"items": [{"k":"tower"|"line"|"minor_line","x":..,"z":..,
                                  "pts":[x,z,...]}, ...]}（K9。他の power 種は落とす）

使い方: python3 tools/osm/tile_points.py apps/client/public/data/shops/shops.json [...]
        （bus-*.json は複数まとめて渡すと1つの bus-tiles/ に統合する）
"""
import base64
import json
import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from progress import log  # noqa: E402

TILE = 1000
KEYS = ('shops', 'facilities', 'signs', 'buildings', 'lots', 'poi', 'billboards', 'hours', 'items', 'lamps')
# 既存の出力先を維持するもの（生成済みタイルの作り直し・git差分を避ける）
LEGACY_TILE_DIR = {'shops': 'tiles', 'facilities': 'tiles', 'building-names': 'tiles'}


def tile_dir_name(stem: str) -> str:
    return LEGACY_TILE_DIR.get(stem, f'{stem}-tiles')


def item_xz(item):
    """要素の代表点 (x, z)。取れなければ None。"""
    if isinstance(item, dict):
        if 'x' in item and 'z' in item:
            return item['x'], item['z']
        poly = item.get('poly')
        if poly and len(poly) >= 2:
            xs = poly[0::2]
            zs = poly[1::2]
            return sum(xs) / len(xs), sum(zs) / len(zs)
        return None
    if isinstance(item, list) and len(item) >= 2:
        return item[0], item[1]
    return None


def write_tiles(out: Path, key: str, tiles: dict, total: int) -> None:
    out.mkdir(exist_ok=True)
    # 古いタイルの残骸を消してから書く（manifest と実ファイルの食い違い防止）
    for old in out.glob('*.json'):
        old.unlink()
    manifest = {'version': 2, 'tileSize': TILE, 'key': key, 'total': total, 'tiles': {}}
    for tkey in sorted(tiles):
        tile = tiles[tkey]
        (out / f'{tkey}.json').write_text(json.dumps(tile, ensure_ascii=False), encoding='utf-8')
        manifest['tiles'][tkey] = len(tile[key])
    (out / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
    log(f'{out}: {total}件 → {len(tiles)}タイル')


def split_items(items, key, fronts=None):
    tiles: dict[str, dict] = {}
    kept = 0
    for i, item in enumerate(items):
        xz = item_xz(item)
        if xz is None:
            continue
        x, z = xz
        tkey = f'{math.floor(x / TILE)}_{math.floor(z / TILE)}'
        tile = tiles.setdefault(tkey, {key: []} | ({'fronts': []} if fronts is not None else {}))
        tile[key].append(item)
        if fronts is not None:
            tile['fronts'].append(fronts[i])
        kept += 1
    return tiles, kept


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
    tiles, kept = split_items(items, key, fronts)
    write_tiles(path.parent / tile_dir_name(path.stem), key, tiles, kept)
    if key == 'shops':
        write_bustle(path.parent / 'bustle.json', items)


def split_bus(paths: list[Path]) -> None:
    """extras/bus-*.json 群からバス停だけを抜いて bus-tiles/ に統合する。"""
    items = []
    for path in paths:
        data = json.loads(path.read_text(encoding='utf-8'))
        for item in data.get('items', []):
            if item.get('k') == 'bus_stop' and 'x' in item and 'z' in item:
                items.append(item)
    tiles, kept = split_items(items, 'items')
    write_tiles(paths[0].parent / 'bus-tiles', 'items', tiles, kept)


BARRIER_KINDS = {'hedge', 'fence', 'gate', 'bollard'}  # bollard は K8（2026-12-26）で追加
BARRIER_KEEP_TAGS = {'height', 'width', 'direction', 'fence_type', 'material', 'colour', 'color', 'bollard'}


def split_barrier(paths: list[Path]) -> None:
    """extras/barrier*.json 群から hedge/fence/gate/bollard だけを抜いて barrier-tiles/ に統合する。

    wall/retaining_wall/guard_rail は描画対象外（barrierPlan.ts 参照）。
    bollard は K8 で描画対象になったため残す（旧タイルには入っていないので、
    bollard を出すにはこのタイル化の再実行が要る。barrier*.json 側の再抽出は不要）
    なのでタイルには入れない。タグも描画に使う分だけ残して軽くする。
    代表点 (x, z) でタイルを決めるため、タイル境界をまたぐ長い線は
    代表点側のタイルに丸ごと入る（クライアントは表示半径+400m で取得する）。
    """
    items = []
    for path in paths:
        data = json.loads(path.read_text(encoding='utf-8'))
        for item in data.get('items', []):
            if item.get('k') not in BARRIER_KINDS:
                continue
            if 'x' not in item or 'z' not in item:
                continue
            kept = {k: item[k] for k in ('id', 't', 'k', 'x', 'z', 'pts', 'lines', 'stops') if k in item}
            tags = {k: v for k, v in (item.get('tags') or {}).items() if k in BARRIER_KEEP_TAGS}
            if tags:
                kept['tags'] = tags
            items.append(kept)
    tiles, kept_n = split_items(items, 'items')
    write_tiles(paths[0].parent / 'barrier-tiles', 'items', tiles, kept_n)


POWER_KINDS = {'tower', 'line', 'minor_line'}  # K9（2026-12-26）
POWER_KEEP_TAGS = {'height', 'voltage', 'cables'}


def _clip_line_to_tiles(pts):
    """折れ線 [(x,z),...] を1kmタイル境界で切り、{タイルキー: [(x,z),...]} を返す。

    長い送電線を代表点（頂点平均）のタイルへ丸ごと入れると、線の端の
    近くではタイルが取得されず導体が欠けるため、区間ごとに境界で割る。
    """
    chunks: dict[str, list] = {}

    def add(tkey, p):
        chunk = chunks.setdefault(tkey, [])
        if not chunk or math.hypot(p[0] - chunk[-1][0], p[1] - chunk[-1][1]) > 0.05:
            chunk.append(p)

    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        # 区間が跨ぐタイル境界のパラメータ t を集める
        cuts = [0.0, 1.0]
        for a, b in ((ax, bx), (az, bz)):
            if a == b:
                continue
            lo, hi = min(a, b), max(a, b)
            g = math.floor(lo / TILE) * TILE + TILE
            while g < hi:
                cuts.append((g - a) / (b - a))
                g += TILE
        cuts = sorted(set(cuts))
        for t0, t1 in zip(cuts, cuts[1:]):
            if t1 - t0 < 1e-9:
                continue
            tm = (t0 + t1) / 2
            mx, mz = ax + (bx - ax) * tm, az + (bz - az) * tm
            tkey = f'{math.floor(mx / TILE)}_{math.floor(mz / TILE)}'
            add(tkey, (ax + (bx - ax) * t0, az + (bz - az) * t0))
            add(tkey, (ax + (bx - ax) * t1, az + (bz - az) * t1))
    return {k: v for k, v in chunks.items() if len(v) >= 2}


def split_power(paths: list[Path]) -> None:
    """extras/power*.json 群から tower/line/minor_line だけを抜いて power-tiles/ に統合する。

    substation/plant/generator/mast 等は建物・施設側と二重になるため落とす。
    tower は代表点のタイルへ、line/minor_line はタイル境界で切った
    チャンクごとに各タイルへ入れる（チャンクの x,z は頂点平均）。
    旧タイル（power-tiles/ 無し）のままではクライアントは何も描かず
    エラーにもならない。出すにはこのタイル化の再実行が要る
    （power*.json 自体には抽出済みのため extract_extras.py の再実行は不要）。
    """
    tiles: dict[str, dict] = {}
    total = 0
    for path in paths:
        data = json.loads(path.read_text(encoding='utf-8'))
        for item in data.get('items', []):
            if item.get('k') not in POWER_KINDS:
                continue
            tags = {k: v for k, v in (item.get('tags') or {}).items() if k in POWER_KEEP_TAGS}
            base = {k: item[k] for k in ('id', 't', 'k') if k in item}
            if tags:
                base['tags'] = tags
            if item['k'] == 'tower':
                if 'x' not in item or 'z' not in item:
                    continue
                kept = {**base, 'x': item['x'], 'z': item['z']}
                tkey = f'{math.floor(item["x"] / TILE)}_{math.floor(item["z"] / TILE)}'
                tiles.setdefault(tkey, {'items': []})['items'].append(kept)
                total += 1
                continue
            polylines = []
            if item.get('pts'):
                polylines.append(item['pts'])
            polylines.extend(item.get('lines') or [])
            for flat in polylines:
                pts = [(flat[i], flat[i + 1]) for i in range(0, len(flat) - 1, 2)]
                if len(pts) < 2:
                    continue
                for tkey, chunk in _clip_line_to_tiles(pts).items():
                    kept = {
                        **base,
                        'x': round(sum(p[0] for p in chunk) / len(chunk), 1),
                        'z': round(sum(p[1] for p in chunk) / len(chunk), 1),
                        'pts': [round(v, 1) for p in chunk for v in p],
                    }
                    tiles.setdefault(tkey, {'items': []})['items'].append(kept)
                    total += 1
    write_tiles(paths[0].parent / 'power-tiles', 'items', tiles, total)


# ---- にぎやかさ格子の焼き込み（apps/client/src/game/world/bustleGrid.ts と同じ計算） ----

def _bustle_weight(s) -> float:
    t = s.get('t') or ''
    if re.match(r'^(electronics|computer|video_games|games|anime|hobby|model|mobile_phone|camera|music|video|toys|trading_cards)$', t):
        return 2.2
    if re.match(r'^(karaoke|amusement_arcade|gambling|nightclub|adult_gaming_centre|casino)$', t):
        return 2.6
    if re.match(r'^(bar|pub|izakaya|nightclub)$', t):
        return 1.6
    return {6: 3.0, 7: 2.6, 2: 1.2, 3: 1.3, 0: 0.7, 4: 0.8, 1: 0.6, 5: 0.3}.get(s.get('k'), 0.8)


def compute_bustle(shops, cell=40):
    """bustleGrid.ts computeBustle の移植。戻り値は dict か None。"""
    if not shops:
        return None
    min_x = min(s['x'] for s in shops)
    max_x = max(s['x'] for s in shops)
    min_z = min(s['z'] for s in shops)
    max_z = max(s['z'] for s in shops)
    pad = cell * 6
    origin_x = math.floor((min_x - pad) / cell) * cell
    origin_z = math.floor((min_z - pad) / cell) * cell
    w = math.ceil((max_x + pad - origin_x) / cell)
    h = math.ceil((max_z + pad - origin_z) / cell)
    if w * h > 4_000_000:
        return compute_bustle(shops, cell * 2) if cell < 160 else None
    raw = [0.0] * (w * h)
    for s in shops:
        ix = math.floor((s['x'] - origin_x) / cell)
        iz = math.floor((s['z'] - origin_z) / cell)
        if 0 <= ix < w and 0 <= iz < h:
            raw[iz * w + ix] += _bustle_weight(s)
    r, sigma = 3, 1.6
    kern = [math.exp(-(k * k) / (2 * sigma * sigma)) for k in range(-r, r + 1)]
    tmp = [0.0] * (w * h)
    for z in range(h):
        base = z * w
        for x in range(w):
            acc = 0.0
            for k in range(-r, r + 1):
                xx = x + k
                if 0 <= xx < w:
                    acc += raw[base + xx] * kern[k + r]
            tmp[base + x] = acc
    blur = [0.0] * (w * h)
    for z in range(h):
        for x in range(w):
            acc = 0.0
            for k in range(-r, r + 1):
                zz = z + k
                if 0 <= zz < h:
                    acc += tmp[zz * w + x] * kern[k + r]
            blur[z * w + x] = acc
    nonzero = sorted(v for v in blur if v > 0.05)
    if len(nonzero) < 10:
        return None
    q = lambda p: nonzero[min(len(nonzero) - 1, math.floor(len(nonzero) * p))]  # noqa: E731
    lo, hi = q(0.9), q(0.995)
    data = bytearray(w * h)
    for i, v in enumerate(blur):
        t = min(1.0, max(0.0, (v - lo) / max(hi - lo, 1e-6)))
        data[i] = round(t * t * (3 - 2 * t) * 255)
    return {'w': w, 'h': h, 'originX': origin_x, 'originZ': origin_z, 'cell': cell, 'data': bytes(data)}


def write_bustle(path: Path, shops) -> None:
    grid = compute_bustle(shops)
    if grid is None:
        log(f'{path}: にぎやかさ格子を作れませんでした')
        return
    out = {k: grid[k] for k in ('w', 'h', 'originX', 'originZ', 'cell')}
    out['data'] = base64.b64encode(grid['data']).decode('ascii')
    path.write_text(json.dumps(out), encoding='utf-8')
    log(f'{path}: {grid["w"]}x{grid["h"]} cell={grid["cell"]}m')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit('使い方: python3 tools/osm/tile_points.py <shops.json> [facilities.json ...]')
    paths = []
    for a in sys.argv[1:]:
        path = Path(a)
        if path.is_dir():
            # フォルダを渡したら中の bus-*.json / barrier*.json / power*.json を拾う
            # （Windows の cmd は glob 展開しないため）
            paths.extend(sorted(path.glob('bus-*.json')))
            paths.extend(sorted(path.glob('barrier*.json')))
            paths.extend(sorted(path.glob('power*.json')))
        else:
            paths.append(path)
    bus = [p for p in paths if re.fullmatch(r'bus-\d+', p.stem)]
    barrier = [p for p in paths if re.fullmatch(r'barrier(-\d+)?', p.stem)]
    power = [p for p in paths if re.fullmatch(r'power(-\d+)?', p.stem)]
    rest = [p for p in paths if p not in bus and p not in barrier and p not in power]
    log(f'点データを1kmタイルに分割します（{len(paths)} ファイル）')
    for index, path in enumerate(rest, 1):
        log(f'{index}/{len(rest)} ファイル目: {path}')
        split(path)
    if bus:
        log(f'バス停 {len(bus)} ファイルを bus-tiles/ に統合します')
        split_bus(bus)
    if barrier:
        log(f'生垣・フェンス・門 {len(barrier)} ファイルを barrier-tiles/ に統合します')
        split_barrier(barrier)
    if power:
        log(f'送電鉄塔・送電線 {len(power)} ファイルを power-tiles/ に統合します')
        split_power(power)
