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
  - ただし、追加した種路線・ランプの端点が行き止まりになっていて、古い
    データでは名前のある本線へ続いていた所は接続を回復する（橋渡し）。
    廃止後に現行の本線が描き直されると接続ノード自体が現行から消え、
    そのままでは復活区間が本線へ戻れないため（2026-12-23、KK線東行き
    東銀座→江戸橋方面で発覚）。橋渡しは旧本線の線形を交通方向にたどり、
    現行の名前付き本線ノードへ十分近づいた所で切り上げて合成ランプ
    （motorway_link）1本として足す。旧本線を現行ノードへ再接続するまで
    全部足すと、描き直された現行本線と数m差で並走する二重路面になる
    ため、近づいた時点で現行側へ合流させる。一般道へ出る入口・出口
    ランプの正当な端点（古いデータでも本線へ続いていない）は触らない
"""
import argparse
import copy
import heapq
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
# 橋渡し（行き止まり端点から旧本線をたどって現行本線へつなぐ）の上限。
# 旧線形をたどる距離がこれを超える所は、現行本線の描き直しではなく
# 別の事情（範囲外・大規模な付け替え等）とみなして触らず、件数だけ報告する
BRIDGE_MAX_M = 1000.0
# 旧線形が現行の名前付き本線ノードへこの距離まで近づいたら、そこで
# 切り上げて現行側へ合流させる（それ以上旧線形を足すと二重路面になる）
BRIDGE_SNAP_M = 20.0
# 合流先ノードの交通方向・切り上げの短い接続線が、橋渡しの進行方向から
# これ以上ずれていたら対向車線への誤接続とみなして候補から外す
BRIDGE_MAX_ANGLE_DEG = 75.0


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


def dist_m(a, b):
    return math.hypot((b[0] - a[0]) * 90000, (b[1] - a[1]) * 111000)


def heading(a, b):
    """a から b への向き（ラジアン）。長さゼロなら None"""
    dx, dy = (b[0] - a[0]) * 90000, (b[1] - a[1]) * 111000
    if dx == 0 and dy == 0:
        return None
    return math.atan2(dy, dx)


def angle_diff_deg(h1, h2):
    if h1 is None or h2 is None:
        return 0.0
    d = abs(math.degrees(h1 - h2)) % 360
    return min(d, 360 - d)


def traffic_dir(f):
    """交通が way の座標順に流れるなら 1、逆順なら -1、両方向なら 0。
    build-network と同じく、高速道路はタグがなくても一方通行とみなす"""
    o = f["properties"].get("oneway")
    if o == "-1":
        return -1
    if o in ("yes", "true", "1"):
        return 1
    if o == "no":
        return 0
    return 1 if is_motorway(f) else 0


def _bridge_candidates(current, old_motorway, by_node, add, merged):
    """
    追加した way の端点のうち、行き止まりになっていて古いデータでは
    名前のある本線へ続いていたものを返す。
    戻り値: [(追加way, 端点ノードID, 端点座標, "exit"|"entry", 進行方向heading)]
    exit は交通がその端点から出ていく（下流側が欠けている）、
    entry は交通がその端点へ入ってくる（上流側が欠けている）。
    一般道へ出るランプの端点は古いデータでも本線へ続いていないので入らない
    """
    degree = {}
    for f in merged:
        if f["geometry"]["type"] != "LineString":
            continue
        for nid in f["properties"].get("node_ids", []):
            degree[nid] = degree.get(nid, 0) + 1
    cur_nodes = set()
    for f in current:
        if f["geometry"]["type"] == "LineString":
            cur_nodes.update(f["properties"].get("node_ids", []))
    out = []
    seen = set()
    for f in add:
        nodes = f["properties"].get("node_ids", [])
        coords = f["geometry"]["coordinates"]
        if len(nodes) < 2:
            continue
        td = traffic_dir(f)
        ends = []
        if td >= 0:
            ends.append(("exit", nodes[-1], coords[-1], heading(coords[-2], coords[-1])))
        if td <= 0:
            ends.append(("exit", nodes[0], coords[0], heading(coords[1], coords[0])))
        if td > 0:
            ends.append(("entry", nodes[0], coords[0], heading(coords[0], coords[1])))
        if td < 0:
            ends.append(("entry", nodes[-1], coords[-1], heading(coords[-1], coords[-2])))
        for kind, nid, coord, head in ends:
            if degree.get(nid, 0) != 1 or nid in cur_nodes or (nid, kind) in seen:
                continue
            old_neighbors = [
                g for g in by_node.get(nid, [])
                if g["properties"].get("osm_id") != f["properties"].get("osm_id")
            ]
            if not any(is_named_mainline(g) for g in old_neighbors):
                continue
            seen.add((nid, kind))
            out.append((f, nid, coord, kind, head))
    return out


def _old_mainline_graph(old_motorway):
    """
    古い本線（種路線以外の motorway）を交通方向の辺にしたグラフ。
    戻り値: (順方向の隣接 dict, 逆方向の隣接 dict, ノードID→座標)
    辺は (相手ノードID, 長さm, way)
    """
    fwd, rev, coord_of = {}, {}, {}
    for f in old_motorway:
        nodes = f["properties"].get("node_ids", [])
        coords = f["geometry"]["coordinates"]
        for nid, c in zip(nodes, coords):
            coord_of.setdefault(nid, c)
        if f["properties"].get("highway") != "motorway" or is_seed(f):
            continue
        td = traffic_dir(f)
        for i in range(len(nodes) - 1):
            a, b = nodes[i], nodes[i + 1]
            length = dist_m(coords[i], coords[i + 1])
            pairs = []
            if td >= 0:
                pairs.append((a, b))
            if td <= 0:
                pairs.append((b, a))
            for x, y in pairs:
                fwd.setdefault(x, []).append((y, length, f))
                rev.setdefault(y, []).append((x, length, f))
    return fwd, rev, coord_of


def _current_mainline_nodes(current):
    """
    現行の名前付き本線（都心環状線など）のノードを、交通の出入りの向き付きで返す。
    戻り値: {ノードID: {"coord": 座標, "out": [heading], "in": [heading]}}
    """
    nodes = {}
    for f in current:
        if not is_named_mainline(f):
            continue
        ids = f["properties"].get("node_ids", [])
        coords = f["geometry"]["coordinates"]
        td = traffic_dir(f)
        for i, (nid, c) in enumerate(zip(ids, coords)):
            e = nodes.setdefault(nid, {"coord": c, "out": [], "in": []})
            if i + 1 < len(ids):
                h = heading(c, coords[i + 1])
                if td >= 0 and h is not None:
                    e["out"].append(h)
                if td <= 0 and h is not None:
                    e["in"].append(h + math.pi)
            if i > 0:
                h = heading(coords[i - 1], c)
                if td >= 0 and h is not None:
                    e["in"].append(h)
                if td <= 0 and h is not None:
                    e["out"].append(h + math.pi)
    return nodes


def _find_bridge(dead_node, dead_coord, kind, dead_heading, graph, coord_of, targets):
    """
    行き止まり端点から旧本線を交通方向（entry の場合は上流方向）にたどり、
    現行の名前付き本線ノードへ近づく所を探す。
    戻り値: (交通方向のノードID列, 座標列, 合流先ノードID, 旧線形の長さm,
             合流先までの短い接続線の長さm, 経路の最初の旧way) か None
    """
    fwd, rev = graph
    adj = fwd if kind == "exit" else rev
    # Dijkstra（上限 BRIDGE_MAX_M）。prev[node] = (手前ノード, 使ったway)
    dist = {dead_node: 0.0}
    prev = {}
    pq = [(0.0, dead_node)]
    while pq:
        d, nid = heapq.heappop(pq)
        if d > dist.get(nid, math.inf):
            continue
        for nxt, length, way in adj.get(nid, []):
            nd = d + length
            if nd <= BRIDGE_MAX_M and nd < dist.get(nxt, math.inf):
                dist[nxt] = nd
                prev[nxt] = (nid, way)
                heapq.heappush(pq, (nd, nxt))

    def path_to(nid):
        """dead_node から nid までの (ノード列, 座標列, 最初のway) を交通方向で返す"""
        nodes = [nid]
        ways = []
        while nodes[-1] != dead_node:
            p, way = prev[nodes[-1]]
            ways.append(way)
            nodes.append(p)
        nodes.reverse()
        ways.reverse()
        if kind == "entry":
            nodes.reverse()
            ways.reverse()
        coords = [coord_of.get(n) for n in nodes]
        coords[nodes.index(dead_node)] = dead_coord
        return nodes, coords, (ways[0] if ways else None)

    # たどった各頂点で、現行本線ノードへの近さと向きの合う候補を集める
    cands = []
    for nid, d in dist.items():
        c = coord_of.get(nid)
        if c is None:
            continue
        if nid == dead_node:
            c = dead_coord
        for tid, t in targets.items():
            stub = dist_m(c, t["coord"])
            if stub > BRIDGE_SNAP_M:
                continue
            # 橋渡しの進行方向（合流点へ向かう向き）。exit は旧線形の末尾、
            # entry は合流点から旧線形へ入る向きで見る
            nodes, coords, first_way = path_to(nid)
            if kind == "exit":
                approach = heading(coords[-2], coords[-1]) if len(coords) > 1 else dead_heading
                stub_head = heading(c, t["coord"])
                ok = (
                    angle_diff_deg(approach, stub_head) <= BRIDGE_MAX_ANGLE_DEG
                    and any(angle_diff_deg(stub_head if stub > 1 else approach, h)
                            <= BRIDGE_MAX_ANGLE_DEG for h in t["out"])
                )
            else:
                approach = heading(coords[0], coords[1]) if len(coords) > 1 else dead_heading
                stub_head = heading(t["coord"], c)
                ok = (
                    angle_diff_deg(stub_head, approach) <= BRIDGE_MAX_ANGLE_DEG
                    and any(angle_diff_deg(h, stub_head if stub > 1 else approach)
                            <= BRIDGE_MAX_ANGLE_DEG for h in t["in"])
                )
            if ok:
                cands.append((stub, d, nid, tid, nodes, coords, first_way))
    if not cands:
        return None
    # 旧線形が現行本線へいちばん近づいた所の近く（+5m以内）で切り上げる。
    # 最初に 20m 以内へ入った所で切ると、まだ離れているのに斜めに刺さる
    # 接続線になる。逆に近さだけを追うと並走区間を長く足して二重路面になる
    min_stub = min(c[0] for c in cands)
    near = [c for c in cands if c[0] <= min(BRIDGE_SNAP_M, min_stub + 5.0)]
    stub, d, nid, tid, nodes, coords, first_way = min(near, key=lambda c: (c[1], c[0]))
    if kind == "exit":
        if nodes[-1] != tid:
            nodes = nodes + [tid]
            coords = coords + [targets[tid]["coord"]]
    else:
        if nodes[0] != tid:
            nodes = [tid] + nodes
            coords = [targets[tid]["coord"]] + coords
    return nodes, coords, tid, d, stub, first_way


def _bridge_dead_ends(current, old_motorway, by_node, add, merged):
    """
    行き止まり端点へ橋渡しの合成ランプを足す。merged は書き換えない。
    戻り値: (橋渡し features, 橋渡しできた件の説明 list, できなかった件の説明 list)
    """
    cands = _bridge_candidates(current, old_motorway, by_node, add, merged)
    if not cands:
        return [], [], []
    fwd, rev, coord_of = _old_mainline_graph(old_motorway)
    targets = _current_mainline_nodes(current)
    bridges, done, failed = [], [], []
    for f, nid, coord, kind, head in cands:
        found = _find_bridge(nid, coord, kind, head, (fwd, rev), coord_of, targets)
        label = (
            f"way {f['properties'].get('osm_id')} "
            f"{f['properties'].get('name') or f['properties'].get('highway')} "
            f"{kind}端点 node {nid}"
        )
        if not found:
            failed.append(label)
            continue
        nodes, coords, tid, old_len, stub, first_way = found
        # 合成ランプのタグは旧本線のものを引き継ぐ（名前・車線・layer・橋など）。
        # 高速道路として扱われつつ本線そのものではないので motorway_link にする
        props = {}
        if first_way is not None:
            for k in ("name", "ref", "lanes", "maxspeed", "layer", "bridge", "tunnel"):
                if first_way["properties"].get(k) is not None:
                    props[k] = first_way["properties"][k]
        props.update({
            "highway": "motorway_link",
            "oneway": "yes",
            # OSM のIDと衝突しない負の合成ID
            "osm_id": -(900_000_000 + len(bridges) + 1),
            "node_ids": nodes,
            "part": 0,
        })
        bridges.append({
            "type": "Feature",
            "geometry": {"type": "LineString", "coordinates": coords},
            "properties": props,
        })
        done.append(
            f"{label} → 現行本線 node {tid}"
            f"（旧線形 {old_len:.0f}m + 接続 {stub:.0f}m）"
        )
    return bridges, done, failed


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
    # 追加区間の端点が現行本線へ戻れず行き止まりになっている所を橋渡しする
    bridges, bridged, unbridged = _bridge_dead_ends(
        current, old_motorway, by_node, add, merged)
    merged = merged + bridges
    stats = {
        "seeds": len(seeds),
        "added": len(add),
        "added_km": sum(feature_length_m(f) for f in add) / 1000,
        "replaced_ids": len(replace_ids),
        "bridges": len(bridges),
        "bridge_km": sum(feature_length_m(f) for f in bridges) / 1000,
        "bridged": bridged,
        "unbridged": unbridged,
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
    for line in stats["bridged"]:
        log(f"接続を橋渡し: {line}")
    for line in stats["unbridged"]:
        log(
            f"警告: {line} は旧本線へ続いていましたが、"
            f"{BRIDGE_MAX_M:.0f}m 以内で現行本線へつなげられず行き止まりのままです"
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
