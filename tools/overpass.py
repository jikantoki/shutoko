"""Overpass API の区画分割取得（土地利用・鉄道・水面・駅などで共通）。

範囲を区画に分けて取得し、失敗した区画は4分割して再試行する。
区画の境目をまたぐ way / relation は複数区画から返るため、
(type, id) で重複を除いてから返す。out geom / out center の要素は
区画外の部分も含めて返るので、分割しても形は欠けない。
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ENDPOINTS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)


def _fetch_cell(query_builder, cell, user_agent, depth):
    s, w, n, e = cell
    query = query_builder(f"({s},{w},{n},{e})")
    attempts = int(os.environ.get("SHUTOKO_OVERPASS_ATTEMPTS", "6"))
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(
                ENDPOINTS[attempt % len(ENDPOINTS)],
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": user_agent},
            )
            with urllib.request.urlopen(req, timeout=180) as res:
                elements = json.load(res).get("elements", [])
            print(f"区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}): {len(elements)} 件", file=sys.stderr)
            time.sleep(1)
            return elements
        except Exception as err:
            print(f"Overpass 失敗（{attempt + 1}回目）: {err}", file=sys.stderr)
            if attempt + 1 < attempts:
                time.sleep(5 * (attempt + 1))
    if depth >= 3:
        raise SystemExit("Overpass API から取得できませんでした")
    print("区画を4分割して再取得します", file=sys.stderr)
    elements = []
    for i in range(2):
        for j in range(2):
            elements += _fetch_cell(
                query_builder,
                (
                    s + (n - s) * i / 2,
                    w + (e - w) * j / 2,
                    s + (n - s) * (i + 1) / 2,
                    w + (e - w) * (j + 1) / 2,
                ),
                user_agent,
                depth + 1,
            )
    return elements


def fetch_elements(query_builder, bbox, user_agent, rows=4, cols=4, workers=2):
    """bbox=(南,西,北,東) を rows×cols 区画に分けて取得し、重複を除いて返す。

    query_builder は "(南,西,北,東)" 文字列を受け取り Overpass QL を返す関数。
    23区全域では呼び出し側が区画数を増やす（各スクリプトで範囲の広さから決める）。
    """
    s, w, n, e = bbox
    cells = [
        (
            s + (n - s) * i / rows,
            w + (e - w) * j / cols,
            s + (n - s) * (i + 1) / rows,
            w + (e - w) * (j + 1) / cols,
        )
        for i in range(rows)
        for j in range(cols)
    ]
    elements = []
    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            for els in pool.map(lambda c: _fetch_cell(query_builder, c, user_agent, 0), cells):
                elements += els
    else:
        for cell in cells:
            elements += _fetch_cell(query_builder, cell, user_agent, 0)
    seen = set()
    unique = []
    for el in elements:
        key = (el.get("type"), el.get("id"))
        if key in seen:
            continue
        seen.add(key)
        unique.append(el)
    print(f"Overpass 合計 {len(elements)} 件 → 重複を除いて {len(unique)} 件", file=sys.stderr)
    return unique


def divisions_for(bbox, cell_degrees=0.04):
    """範囲の広さから区画数を決める（現在の範囲で4×4、23区で8×8程度）。"""
    s, w, n, e = bbox
    rows = max(1, round((n - s) / cell_degrees))
    cols = max(1, round((e - w) / (cell_degrees * 1.125)))
    return rows, cols
