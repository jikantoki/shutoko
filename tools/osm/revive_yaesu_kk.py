#!/usr/bin/env python3
"""
首都高八重洲線・東京高速道路（KK線）を、少し古い OSM データから復活させる。

現行の道路 GeoJSON（extract_osm.py の出力）を正のまま、神田〜東京駅〜
銀座〜新橋の範囲で、2025-01-01 時点（KK線廃止 2025-04-05 より前で、
環状二号線トンネル開通 2022-12-18 より後）の八重洲線・KK線と接続
ランプだけを差分追加する。虎ノ門の環二トンネルは一般道なので触らず、
件数が変わっていないことを最後に確かめる。

使い方:
  # Overpass の attic（過去データ）から取得して混ぜる
  python3 tools/osm/revive_yaesu_kk.py work/osm/c1_area.geojson work/osm/c1_area_revived.geojson

  # 古い関東 PBF から extract_osm.py で作った GeoJSON を使う場合
  python3 tools/osm/extract_osm.py work/kanto-250101.osm.pbf work/osm/c1_area_2025.geojson
  python3 tools/osm/revive_yaesu_kk.py work/osm/c1_area.geojson work/osm/c1_area_revived.geojson \
      --old-geojson work/osm/c1_area_2025.geojson

  # 混ぜずに件数だけ見る
  python3 tools/osm/revive_yaesu_kk.py work/osm/c1_area.geojson work/osm/c1_area_revived.geojson --dry-run

その後は混ぜた GeoJSON で道路ネットワークを作り直す:
  node tools/road/build-network.ts work/osm/c1_area_revived.geojson \
      apps/client/public/data/road work/jartic/regs_c1.csv \
      --terrain apps/client/public/data/terrain/heightmap.json \
      --decks work/plateau/bridge_decks.bin

方針（2026-12-16 調査の案A）:
  - 現行ネットワークを正とし、古いデータからは八重洲線・KK線の本線と、
    それにつながる無名のランプ（motorway_link）だけを足す
  - 他の本線（都心環状線など名前のある motorway）は古い形に置き換えない
    （範囲の外との接続や現行の分岐・合流の形を壊さないため）
  - 現行に断片が残っている way（KK線の東銀座出口付近など）は、古い形の
    方が十分に長ければ古い形へ置き換える
  - エッジは OSM ノードIDでつながるため、接続ノードが現行と一致する所は
    そのままつながる。一致しない所は build-network の高さソルバーと
    RoadLayout の重なり整理に任せ、実画面で段差・壁の刺さりを確認する
"""
import argparse
import copy
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from progress import log, source_url, wrote  # noqa: E402

# 神田橋JCT〜西銀座JCT（八重洲線）と京橋JCT〜汐留JCT（KK線）を含む範囲
# (南, 西, 北, 東)
BBOX = (35.655, 139.750, 35.695, 139.790)
# 復活させる路線の見分け方（名前か路線番号）
SEED_NAMES = ("八重洲", "東京高速")
SEED_REFS = {"D8"}  # KK線の路線番号（現行に残る断片の ref）
# attic（過去データ）を持つのは本家インスタンスだけ。他のミラーは
# date 指定を無視して現在データを返す恐れがあるため使わない
ATTIC_ENDPOINT = "https://overpass-api.de/api/interpreter"
DEFAULT_DATE = "2025-01-01T00:00:00Z"
KEEP_TAGS = {
    "highway", "name", "ref", "oneway", "lanes", "maxspeed", "layer",
    "bridge", "tunnel", "junction", "lanes:forward", "lanes:backward",
    "service", "width", "destination", "destination:ref",
}


def in_bbox(lon, lat, bbox=BBOX):
    s, w, n, e = bbox
    return s <= lat <= n and w <= lon <= e


def feature_length_m(f):
    coords = f["geometry"]["coordinates"]
    total = 0.0
    for (lon0, lat0), (lon1, lat1) in zip(coords, coords[1:]):
        total += math.hypot((lon1 - lon0) * 90000, (lat1 - lat0) * 111000)
    return total


def is_motorway(f):
    return f["geometry"]["type"] == "LineString" and f["properties"].get("highway") in (
        "motorway", "motorway_link")


def intersects_bbox(f, bbox=BBOX):
    return any(in_bbox(lon, lat, bbox) for lon, lat in f["geometry"]["coordinates"])


def is_seed(f):
    p = f["properties"]
    name = p.get("name") or ""
    return any(k in name for k in SEED_NAMES) or (p.get("ref") or "") in SEED_REFS


def is_named_mainline(f):
    """八重洲線・KK線以外の、名前のある本線（都心環状線など）。古い形へ置き換えない"""
    p = f["properties"]
    return p.get("highway") == "motorway" and bool(p.get("name")) and not is_seed(f)


def ring_road_tunnel_count(features):
    """虎ノ門の環二トンネル（一般道のトンネル）の件数。復活で消えていないかの確認用"""
    return sum(
        1 for f in features
        if f["geometry"]["type"] == "LineString"
        and f["properties"].get("highway") not in ("motorway", "motorway_link")
        and f["properties"].get("tunnel") not in (None, "no")
        and intersects_bbox(f)
    )


def merge_revived(current, old):
    """
    現行 GeoJSON の features に、古いデータの八重洲線・KK線を差分追加する。
    戻り値: (混ぜた features, 統計 dict)
    """
    cur_by_id = {}
    for f in current:
        if f["geometry"]["type"] == "LineString":
            cur_by_id.setdefault(f["properties"].get("osm_id"), []).append(f)
    old_motorway = [f for f in old if is_motorway(f) and intersects_bbox(f)]
    by_node = {}
    for f in old_motorway:
        for nid in f["properties"].get("node_ids", []):
            by_node.setdefault(nid, []).append(f)

    seeds = [f for f in old_motorway if is_seed(f)]
    visited = set()
    add = []
    replace_ids = set()
    queue = list(seeds)
    while queue:
        f = queue.pop()
        oid = f["properties"].get("osm_id")
        part = f["properties"].get("part", 0)
        if (oid, part) in visited:
            continue
        visited.add((oid, part))
        cur = cur_by_id.get(oid)
        if cur:
            # 現行に断片が残っている種路線は、古い形が十分に長ければ置き換える。
            # それ以外（現行にもあるランプ等）は現行の形を正として足さない
            cur_len = sum(feature_length_m(c) for c in cur)
            if is_seed(f) and feature_length_m(f) > cur_len * 1.3:
                replace_ids.add(oid)
                add.append(f)
        elif not is_named_mainline(f):
            add.append(f)
        # つながる古い way へ広げる（他の本線へは入らない）
        for nid in f["properties"].get("node_ids", []):
            for g in by_node.get(nid, []):
                if (g["properties"].get("osm_id"), g["properties"].get("part", 0)) in visited:
                    continue
                if is_named_mainline(g):
                    continue
                queue.append(g)

    kept = [
        f for f in current
        if not (f["geometry"]["type"] == "LineString"
                and f["properties"].get("osm_id") in replace_ids)
    ]
    merged = kept + [copy.deepcopy(f) for f in add]
    stats = {
        "seeds": len(seeds),
        "added": len(add),
        "added_km": sum(feature_length_m(f) for f in add) / 1000,
        "replaced_ids": len(replace_ids),
        "ring_tunnel_before": ring_road_tunnel_count(current),
        "ring_tunnel_after": ring_road_tunnel_count(merged),
    }
    return merged, stats


def fetch_attic(date):
    """Overpass attic で date 時点の高速道路を取得し、GeoJSON features にする"""
    s, w, n, e = BBOX
    bbox = f"({s},{w},{n},{e})"
    query = (
        f'[out:json][timeout:180][date:"{date}"];'
        f'(way["highway"="motorway"]{bbox};way["highway"="motorway_link"]{bbox};);'
        "out geom;"
    )
    source_url(
        f"{ATTIC_ENDPOINT}?data={urllib.parse.quote(query)}",
        f"{date} 時点の高速道路（ブラウザで開くとJSONが返るか試せます）",
    )
    last_err = None
    for attempt in range(6):
        try:
            req = urllib.request.Request(
                ATTIC_ENDPOINT,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": "shutoko-game/1.0 (revive yaesu-kk)"},
            )
            with urllib.request.urlopen(req, timeout=240) as res:
                elements = json.load(res).get("elements", [])
            log(f"attic 取得完了: {len(elements)} 件（{date} 時点）")
            break
        except Exception as err:  # 混雑時は待って再試行（attic は本家だけなので切り替えない）
            last_err = err
            wait = min(120, 10 * (2 ** attempt))
            log(f"attic 取得失敗（{attempt + 1}/6回目）: {err}。{wait}秒待って再試行します")
            time.sleep(wait)
    else:
        raise SystemExit(
            f"Overpass attic から取得できませんでした: {last_err}。"
            "混雑している可能性があるので時間をおいて再実行するか、"
            "古い関東PBF（Geofabrik の kanto-250101.osm.pbf 等）から "
            "extract_osm.py で作った GeoJSON を --old-geojson で渡してください"
        )
    features = []
    for el in elements:
        if el.get("type") != "way" or not el.get("geometry"):
            continue
        props = {k: v for k, v in el.get("tags", {}).items() if k in KEEP_TAGS}
        props["osm_id"] = el["id"]
        props["node_ids"] = el.get("nodes", [])
        props["part"] = 0
        features.append({
            "type": "Feature",
            "geometry": {
                "type": "LineString",
                "coordinates": [[round(g["lon"], 7), round(g["lat"], 7)] for g in el["geometry"]],
            },
            "properties": props,
        })
    return features


def main():
    ap = argparse.ArgumentParser(description="八重洲線・KK線を古いOSMデータから復活させる")
    ap.add_argument("current", help="現行の道路 GeoJSON（extract_osm.py の出力）")
    ap.add_argument("output", help="混ぜた GeoJSON の出力先")
    ap.add_argument("--old-geojson", help="古いデータの GeoJSON（省略時は Overpass attic から取得）")
    ap.add_argument("--date", default=DEFAULT_DATE, help=f"attic の時点（既定 {DEFAULT_DATE}）")
    ap.add_argument("--dry-run", action="store_true", help="書き出さず件数だけ出す")
    args = ap.parse_args()

    with open(args.current, encoding="utf-8") as f:
        cur = json.load(f)
    if args.old_geojson:
        with open(args.old_geojson, encoding="utf-8") as f:
            old = json.load(f)["features"]
        log(f"古いデータ: {args.old_geojson}（{len(old)} 件）")
    else:
        old = fetch_attic(args.date)

    merged, stats = merge_revived(cur["features"], old)
    log(
        f"種路線 {stats['seeds']} 本、追加・置き換え {stats['added']} 本"
        f"（約{stats['added_km']:.1f}km、置き換えた断片 {stats['replaced_ids']} 件）"
    )
    log(
        f"環二トンネル（一般道トンネル、範囲内）: "
        f"{stats['ring_tunnel_before']} 件 → {stats['ring_tunnel_after']} 件"
    )
    if stats["seeds"] == 0 or stats["added"] == 0:
        raise SystemExit(
            "八重洲線・KK線が古いデータに見つかりませんでした。"
            "時点（--date）が廃止後になっていないか、古い GeoJSON の範囲を確認してください"
        )
    if stats["ring_tunnel_after"] < stats["ring_tunnel_before"]:
        raise SystemExit("環二トンネルが減っています。混ぜ方を確認してください（書き出しません）")
    if args.dry_run:
        log("dry-run のため書き出しません")
        return
    out = dict(cur)
    out["features"] = merged
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    wrote(args.output, f"道路 {len(merged)} 件（追加 {stats['added']} 本）")


if __name__ == "__main__":
    main()
