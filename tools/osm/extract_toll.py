#!/usr/bin/env python3
"""
OpenStreetMap の料金所（barrier=toll_booth / highway=toll_gantry）を取り出し、
道路ネットワークと照合して料金所の場所・向き・幅を決めるスクリプト
（標準ライブラリのみ）。

背景: 高速道路入口では PLATEAU が料金所のキャノピーを建物として拾っており、
車が通る場所に建物が被って見える。料金所の場所と向きが分かれば、
専用の見た目（屋根・ブース・バー、車線部分は空洞）に置き換え、
被っている建物は描かないようにできる。

やり方:
  1. Overpass で barrier=toll_booth / highway=toll_gantry を取得する
     （駅の改札も barrier=toll_booth で入っているので、そのままでは使えない）
  2. 道路ネットワーク（network.bin。なければ network.json）の motorway エッジから 5m 以内にある
     ノードだけを本物の料金所として採用する（実測: 114件中49件。
     改札・一般道脇・道路範囲外はこれで落ちる）
  3. 近いノード（30m以内・向きが近い）は1箇所にまとめる
     （レーンごとにノードが分かれている本線料金所・汐留入口など）
  4. ノードのない入口ランプ（一般道→motorway link の遷移）には、
     ランプ開始から約45m先に推定で置く（est=true。首都高は入口課金なので
     出口には置かない）。実位置とは数十mずれることがあるが、
     建物の被りを消す範囲も同じ場所に置くため、被り自体は解消する。
     同じランプの先に別の料金所（実ノード・別の推定）がある入口には置かない
  5. ランプのつながりをたどって役割（role）を決める
       entry = 入口 / main = 本線料金所 / exit = 出口
     首都高の出口には料金所がないので exit は描かない（建物を消す範囲としてだけ残す）。
     OSM の出口のノードは ETC の通信アンテナ（toll_gantry）などで、料金所の建屋ではない。
     首都高の本線上にあって名前のない toll_gantry だけの地点も同じ扱い（role=gantry）。
     ネクスコの路線・東京高速道路（KK線）・八重洲線は出口にも料金所がありうるので、
     この規則を当てず、OSM にあるものをそのまま描く

出力:
  - apps/client/src/game/world/tollBoothsData.ts
    静的データ。建物の除外判定（buildingGeometry、Worker 内）でも使うため
    JSON ではなく TS に焼く。高さ y は地形の足し方で変わるので入れず、
    実行時に道路ネットワークから取る
  - apps/client/public/data/extras/toll.json（extras 形式の控え）

使い方:
  python3 tools/osm/extract_toll.py
  python3 tools/osm/extract_toll.py --input overpass.json   # 取得済みJSONを使う
"""
import argparse
import json
import math
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
NETWORK_BIN = ROOT / "apps/client/public/data/road/network.bin"
NETWORK_JSON = ROOT / "apps/client/public/data/road/network.json"
OUT_TS = ROOT / "apps/client/src/game/world/tollBoothsData.ts"
OUT_JSON = ROOT / "apps/client/public/data/extras/toll.json"
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

# motorway エッジからこの距離以内のノードだけ料金所とみなす（改札等の除外）
MATCH_DIST = 5.0
# この距離以内で向きが近いノードは同じ料金所にまとめる
CLUSTER_DIST = 30.0
# 推定配置: 入口ランプ開始からこの距離先に置く
EST_DIST = 45.0
# 「料金所は入口だけ」の規則を当てない道路（名前に含まれていれば対象外）
EXEMPT = re.compile(r"東京高速道路|八重洲線")
# 描かない役割（建物を消す範囲としてだけ使う）
HIDDEN = ("exit", "gantry")
# 入口の近く（直線距離）に実ノードの料金所があれば推定配置しない
EST_SKIP_DIST = 150.0


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, (ORIGIN_LAT - lat) * M_PER_DEG_LAT)


# network.bin のエッジ種別（packages/shared/src/networkCodec.ts の KINDS と同じ順）
KINDS = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "service"]
# エッジ1件の固定部: id, from, to, pts長, lanes, width, limit, kind, flags,
# ls, np, bus, nu, npt[2], bust[2], name, ref, dest, next長（すべてリトルエンディアン）
_EDGE_HEAD = struct.Struct("<IQQIBfHBBBBBBHHHHIIIH")


def load_network_edges(path):
    """道路ネットワークのエッジ一覧を読む。network.bin（SHNT形式）を直接読み、
    従来の network.json も読める。照合に要る項目だけを dict にする
    （id / from / to / pts / lanes / width / kind / link / name / next）。"""
    data = path.read_bytes()
    if data[:4] != b"SHNT":
        return json.loads(data.decode("utf-8"))["edges"]
    version, header_len = struct.unpack_from("<HI", data, 4)
    if version != 1:
        raise SystemExit(f"{path} の版 {version} は未対応です（networkCodec.ts の VERSION 参照）")
    header = json.loads(data[10:10 + header_len].decode("utf-8"))
    strings = header["strings"]
    edges = []
    o = 10 + header_len
    for _ in range(header["edges"]):
        (eid, frm, to, pts_len, lanes, width, _limit, kind, flags,
         _ls, _np, _bus, _nu, _npt0, _npt1, _bust0, _bust1,
         name_id, _ref_id, _dest_id, next_len) = _EDGE_HEAD.unpack_from(data, o)
        o += _EDGE_HEAD.size
        nxt = struct.unpack_from(f"<{next_len}I", data, o) if next_len else ()
        o += 4 * next_len
        pts = struct.unpack_from(f"<{pts_len}f", data, o)
        o += 4 * pts_len
        edges.append({
            "id": eid, "from": frm, "to": to, "pts": pts,
            "lanes": lanes, "width": round(width, 3),
            "kind": KINDS[kind], "link": bool(flags & 1),
            "name": strings[name_id] if name_id else "",
            "next": nxt,
        })
    return edges


class MotorwayIndex:
    """motorway エッジのセグメント索引（最近傍と向き・高さを引く）"""

    CELL = 100

    def __init__(self, edges):
        self.grid = defaultdict(list)
        for e in edges:
            if e["kind"] != "motorway":
                continue
            pts = e["pts"]
            for i in range(0, len(pts) - 3, 3):
                x0, z0, x1, z1 = pts[i], pts[i + 2], pts[i + 3], pts[i + 5]
                for gx in range(int(min(x0, x1) // self.CELL) - 1, int(max(x0, x1) // self.CELL) + 2):
                    for gz in range(int(min(z0, z1) // self.CELL) - 1, int(max(z0, z1) // self.CELL) + 2):
                        self.grid[(gx, gz)].append((e, i))

    def nearest(self, x, z):
        """(距離, エッジ, 投影点x, 投影点z, 高さy, 進行方向dx, dz) か None"""
        best = None
        for e, i in self.grid.get((int(x // self.CELL), int(z // self.CELL)), []):
            pts = e["pts"]
            x0, y0, z0, x1, y1, z1 = pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]
            dx, dz = x1 - x0, z1 - z0
            len2 = dx * dx + dz * dz
            t = 0 if len2 == 0 else max(0.0, min(1.0, ((x - x0) * dx + (z - z0) * dz) / len2))
            px, pz = x0 + dx * t, z0 + dz * t
            d = math.hypot(x - px, z - pz)
            if best is None or d < best[0]:
                ln = math.hypot(dx, dz) or 1
                best = (d, e, px, pz, y0 + (y1 - y0) * t, dx / ln, dz / ln)
        return best


def edge_length(e):
    pts = e["pts"]
    return sum(
        math.hypot(pts[i + 3] - pts[i], pts[i + 5] - pts[i + 2])
        for i in range(0, len(pts) - 3, 3)
    )


def point_along(edges_by_id, start, dist):
    """start エッジの始点から進行方向に dist m 先の点。
    link エッジの間だけ辿り、本線に入る手前で止める。
    戻り値: (x, z, dx, dz, エッジ) か None（辿れなかった場合）"""
    e = start
    rest = dist
    seen = set()
    while e is not None and e["id"] not in seen:
        seen.add(e["id"])
        pts = e["pts"]
        for i in range(0, len(pts) - 3, 3):
            x0, z0, x1, z1 = pts[i], pts[i + 2], pts[i + 3], pts[i + 5]
            seg = math.hypot(x1 - x0, z1 - z0)
            if seg >= rest:
                t = rest / seg if seg else 0
                ln = seg or 1
                return (x0 + (x1 - x0) * t, z0 + (z1 - z0) * t,
                        (x1 - x0) / ln, (z1 - z0) / ln, e)
            rest -= seg
        # 次の link エッジへ（分岐したら一番太い方）
        nxt = [edges_by_id[i] for i in e.get("next", []) if i in edges_by_id]
        nxt = [n for n in nxt if n["kind"] == "motorway" and n["link"]]
        e = max(nxt, key=lambda n: n["width"]) if nxt else None
    return None


class Ramps:
    """ランプ（motorway の link）のつながりをたどる"""

    def __init__(self, edges):
        self.out = defaultdict(list)
        self.inn = defaultdict(list)
        for e in edges:
            if e["kind"] == "motorway":
                self.out[e["from"]].append(e)
                self.inn[e["to"]].append(e)

    def walk(self, start, forward):
        """start から link だけをたどる。(通った link の番号と名前, 着いた本線の名前)"""
        seen = {start["id"]: start["name"]}
        queue = [start]
        mains = set()
        while queue:
            e = queue.pop()
            for n in (self.out[e["to"]] if forward else self.inn[e["from"]]):
                if not n["link"]:
                    mains.add(n["name"])
                elif n["id"] not in seen:
                    seen[n["id"]] = n["name"]
                    queue.append(n)
        return seen, mains

    def role(self, edge, gantry_only):
        """料金所の役割。entry / main / exit / gantry"""
        if not edge["link"]:
            return "gantry" if gantry_only and "首都高" in edge["name"] else "main"
        up_links, up = self.walk(edge, False)
        down_links, down = self.walk(edge, True)
        if up and down and len(up_links) + len(down_links) and not self._from_road(up_links):
            return "main"
        if down:
            return "entry"
        names = list(up_links.values()) + list(down_links.values()) + list(up)
        if any(EXEMPT.search(n) for n in names):
            return "main"
        return "exit" if any("首都高" in n for n in up) else "main"

    def _from_road(self, links):
        return any(i in self.road_starts for i in links)


def fetch_toll_nodes():
    def query(bbox):
        return (
            "[out:json][timeout:180];\n(\n"
            f'  nwr["barrier"="toll_booth"]{bbox};\n'
            f'  nwr["highway"="toll_gantry"]{bbox};\n'
            ");\nout geom;"
        )

    rows, cols = divisions_for(BBOX)
    return fetch_elements(query, BBOX, "shutoko-toll-extract/1.0",
                          rows, cols, label="料金所")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", help="取得済み Overpass JSON（省略時は取得する）")
    ap.add_argument("--network", default=None,
                    help="道路ネットワークのパス（省略時は network.bin、"
                         "なければ network.json）")
    args = ap.parse_args()

    if args.network:
        net_path = Path(args.network)
    else:
        net_path = NETWORK_BIN if NETWORK_BIN.exists() else NETWORK_JSON
    if not net_path.exists():
        raise SystemExit(
            f"{net_path} がありません。料金所の照合には道路ネットワークが必要です"
            "（先に npm run data:road で network.bin を作ってください）"
        )
    edges = load_network_edges(net_path)
    log(f"道路ネットワーク: {net_path.name}（エッジ {len(edges)} 本）")
    edges_by_id = {e["id"]: e for e in edges}
    index = MotorwayIndex(edges)
    ramps = Ramps(edges)
    road_ends = {e["to"] for e in edges if e["kind"] != "motorway"}
    ramps.road_starts = {e["id"] for e in edges if e["kind"] == "motorway" and e["from"] in road_ends}

    if args.input:
        elements = json.loads(Path(args.input).read_text(encoding="utf-8"))["elements"]
    else:
        elements = fetch_toll_nodes()
    log(f"取得 {len(elements)} 件（改札等を含む）")

    # 1. motorway 上のノードだけ採用
    matched = []
    for el in elements:
        if el["type"] != "node" or "lat" not in el:
            continue
        x, z = proj(el["lon"], el["lat"])
        nb = index.nearest(x, z)
        if not nb or nb[0] >= MATCH_DIST:
            continue
        _d, e, px, pz, _y, dx, dz = nb
        tags = el.get("tags") or {}
        # 名前のない toll_gantry は ETC の門型設備
        role = ramps.role(e, tags.get("barrier") != "toll_booth" and not tags.get("name"))
        matched.append({
            "x": px, "z": pz, "dx": dx, "dz": dz,
            "width": e["width"], "lanes": e["lanes"],
            "name": (el.get("tags") or {}).get("name") or "",
            "edge_name": e.get("name") or "",
            "link": bool(e["link"]),
            "edge": e, "role": role,
        })
    log(f"motorway 上 {MATCH_DIST:.0f}m 以内: {len(matched)} 件")

    # 2. 近いノードを1箇所にまとめる
    booths = []
    for m in matched:
        hit = None
        for b in booths:
            if math.hypot(b["x"] - m["x"], b["z"] - m["z"]) < CLUSTER_DIST and \
                    b["dx"] * m["dx"] + b["dz"] * m["dz"] > 0.7 and \
                    (b["role"] in HIDDEN) == (m["role"] in HIDDEN):
                hit = b
                break
        if hit is None:
            booths.append({**m, "count": 1, "est": False})
        else:
            n = hit["count"]
            hit["x"] = (hit["x"] * n + m["x"]) / (n + 1)
            hit["z"] = (hit["z"] * n + m["z"]) / (n + 1)
            hit["width"] = max(hit["width"], m["width"])
            hit["lanes"] = max(hit["lanes"], m["lanes"])
            hit["name"] = hit["name"] or m["name"]
            if m["role"] == "main":
                hit["role"] = "main"
            hit["count"] = n + 1
    log(f"まとめた後: {len(booths)} 箇所")

    # 3. ノードのない入口ランプに推定配置
    by_to = defaultdict(list)
    for e in edges:
        by_to[e["to"]].append(e)
    est = 0
    for e in edges:
        if e["kind"] != "motorway" or not e["link"]:
            continue
        if not any(i["kind"] != "motorway" for i in by_to[e["from"]]):
            continue  # 一般道から入る入口ランプだけ
        p = point_along(edges_by_id, e, EST_DIST)
        if p is None:
            continue
        x, z, dx, dz, at = p
        if any(math.hypot(b["x"] - x, b["z"] - z) < EST_SKIP_DIST for b in booths):
            continue
        booths.append({
            "x": x, "z": z, "dx": dx, "dz": dz,
            "width": at["width"], "lanes": at["lanes"],
            "name": "", "edge_name": e.get("name") or at.get("name") or "",
            "link": True, "count": 0, "est": True, "edge": at, "role": "entry",
        })
        est += 1
    # 同じランプの先に別の料金所がある推定は取り消す（1回の入口で2つくぐることになるため）
    def ahead(b, other):
        if other is b:
            return False
        if other["edge"]["id"] != b["edge"]["id"]:
            return other["edge"]["id"] in b["down"]
        return (other["x"] - b["x"]) * b["dx"] + (other["z"] - b["z"]) * b["dz"] > 0

    for b in booths:
        b["down"] = ramps.walk(b["edge"], True)[0]
    dup = [b for b in booths if b["est"] and any(ahead(b, o) for o in booths if o["role"] not in HIDDEN)]
    booths = [b for b in booths if not any(b is d for d in dup)]
    est -= len(dup)
    log(f"先に別の料金所がある推定を取り消し: {len(dup)} 箇所")
    log(f"推定配置: {est} 箇所（合計 {len(booths)} 箇所）")

    booths.sort(key=lambda b: (round(b["z"]), round(b["x"])))

    # ---- TS 出力 ----
    lines = [
        "/**",
        " * 料金所の場所・向き・幅（tools/osm/extract_toll.py が生成。手で編集しない）。",
        " *",
        " * OSM の barrier=toll_booth / highway=toll_gantry のうち、道路ネットワークの",
        " * motorway エッジから5m以内にあるものだけを採用し、近いノードは1箇所に",
        " * まとめたもの。est=true はノードのない入口ランプへの推定配置",
        " * （ランプ開始から約45m先。実位置とは数十mずれることがある）。",
        " * 高さ y は地形の足し方で変わるため入れていない。実行時に道路ネットワーク",
        " * から取る（TollBooths.ts）。建物の除外判定（buildingGeometry）もこの表を使う。",
        " */",
        "export interface TollBoothSpot {",
        "  x: number",
        "  z: number",
        "  /** 進行方向の単位ベクトル */",
        "  dx: number",
        "  dz: number",
        "  /** 道路の幅（路肩込み、m） */",
        "  width: number",
        "  lanes: number",
        "  /** 料金所名（OSM の name。なければ空） */",
        "  name: string",
        "  /** 入口ランプ名など（看板の補助表示用。なければ空） */",
        "  edgeName: string",
        "  /** 推定配置か */",
        "  est: boolean",
        "  /**",
        "   * 役割。entry = 入口、main = 本線料金所・首都高以外。この2つだけ描く。",
        "   * exit = 首都高の出口、gantry = 首都高の本線の ETC 設備（どちらも料金所はない。",
        "   * PLATEAU の建物を車線から消す範囲としてだけ使う）",
        "   */",
        "  role: 'entry' | 'main' | 'exit' | 'gantry'",
        "}",
        "",
        f"export const TOLL_BOOTHS: TollBoothSpot[] = [",
    ]
    for b in booths:
        name = json.dumps(b["name"], ensure_ascii=False)
        edge_name = json.dumps(b["edge_name"], ensure_ascii=False)
        lines.append(
            f"  {{ x: {b['x']:.1f}, z: {b['z']:.1f}, dx: {b['dx']:.3f}, dz: {b['dz']:.3f}, "
            f"width: {b['width']:g}, lanes: {b['lanes']}, name: {name}, edgeName: {edge_name}, "
            f"est: {str(b['est']).lower()}, role: '{b['role']}' }},"
        )
    lines.append("]")
    lines.append("")
    lines += [
        "/**",
        " * 料金所ゾーン（回転矩形）の中か。PLATEAU が料金所キャノピーを建物として",
        " * 拾って車線に被る分を、buildingGeometry がこの判定で描かないようにする。",
        " * 半幅は道路幅の半分＋2.5m、半奥行きは10m（キャノピーの奥行き15mより狭く、",
        " * 周辺の正当な建物を消しすぎない範囲）。",
        " *",
        " * wide=true は LOD2 の三角形単位の除外用（2026-12-23）。PLATEAU のキャノピー",
        " * 建物の足元は車線より広く（実測: 宝町 18.4×22.1m・汐留 17.8×16.4m・",
        " * 京橋 12.7×15.3m。1車線のゾーンは半幅5mしかない）、狭いゾーンでは",
        " * 側壁・屋根の三角形がゾーンの外に残って「料金所が建物扱い」に見えた",
        " * （銀座・京橋・宝町・汐留の4箇所で残存72三角形・約739m²）。",
        " * 三角形単位なら広げても隣の建物は部分的にしか切れないため、",
        " * 半幅＋6m・半奥行き12mまで広げる（残存は8三角形・約29m²まで減る実測）。",
        " * LOD1 の建物ごとの除外は、広げると隣の実在の棟（宝町脇の高さ20mの棟など）",
        " * まで丸ごと消えるため、従来の狭いゾーンのままにする。",
        " */",
        "export function insideTollBoothZone(x: number, z: number, wide = false): boolean {",
        "  const halfDepth = wide ? 12 : 10",
        "  const sidePad = wide ? 6 : 2.5",
        "  const r2 = wide ? 1600 : 900",
        "  for (const b of TOLL_BOOTHS) {",
        "    const rx = x - b.x",
        "    const rz = z - b.z",
        "    if (rx * rx + rz * rz > r2) continue // 遠ければ対象外",
        "    const along = rx * b.dx + rz * b.dz",
        "    if (along < -halfDepth || along > halfDepth) continue",
        "    const side = -rx * b.dz + rz * b.dx",
        "    if (Math.abs(side) < b.width / 2 + sidePad) return true",
        "  }",
        "  return false",
        "}",
        "",
    ]
    OUT_TS.write_text("\n".join(lines), encoding="utf-8")
    wrote(OUT_TS)

    # ---- extras JSON 出力 ----
    items = []
    for i, b in enumerate(booths):
        tags = {}
        if b["name"]:
            tags["name"] = b["name"]
        if b["edge_name"]:
            tags["edge_name"] = b["edge_name"]
        items.append({
            "id": i, "t": "n", "k": "toll_booth",
            "x": round(b["x"], 1), "z": round(b["z"], 1),
            "tags": tags,
            "dx": round(b["dx"], 3), "dz": round(b["dz"], 3),
            "width": b["width"], "lanes": b["lanes"], "est": b["est"], "role": b["role"],
        })
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(
        json.dumps({"items": items}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    wrote(OUT_JSON)
    named = sum(1 for b in booths if b["name"])
    log(f"完了: {len(booths)} 箇所（名前あり {named}、推定 {est}）")
    log("役割: " + " / ".join(f"{k} {sum(1 for b in booths if b['role'] == k)}" for k in ("entry", "main", "exit", "gantry")))


if __name__ == "__main__":
    main()
