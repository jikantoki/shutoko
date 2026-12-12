"""Overpass API の区画分割取得（土地利用・鉄道・水面・駅などで共通）。

範囲を区画に分けて取得し、失敗した区画は4分割して再試行する。
区画の境目をまたぐ way / relation は複数区画から返るため、
(type, id) で重複を除いてから返す。out geom / out center の要素は
区画外の部分も含めて返るので、分割しても形は欠けない。

進捗は区画の完了数（n/m）・リトライ（何回目／どのエンドポイント／
何秒待つか）・取得件数をその都度出す（tools/progress.py）。
混雑時は1区画に数分かかることがあるため、無言で待たせない。
"""
import json
import os
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import urlparse

from progress import log

ENDPOINTS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)


def _fetch_cell(query_builder, cell, user_agent, depth, label):
    s, w, n, e = cell
    query = query_builder(f"({s},{w},{n},{e})")
    attempts = int(os.environ.get("SHUTOKO_OVERPASS_ATTEMPTS", "6"))
    indent = "  " * depth
    for attempt in range(attempts):
        endpoint = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(
                endpoint,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": user_agent},
            )
            with urllib.request.urlopen(req, timeout=180) as res:
                elements = json.load(res).get("elements", [])
            if depth:
                log(f"{indent}{label}: 細分化した区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}): {len(elements)} 件")
            time.sleep(1)
            return elements
        except Exception as err:
            if attempt + 1 < attempts:
                wait = 5 * (attempt + 1)
                log(
                    f"{indent}{label}: Overpass 失敗（{attempt + 1}/{attempts}回目、"
                    f"{urlparse(endpoint).netloc}）: {err}。{wait}秒待って再試行します"
                )
                time.sleep(wait)
            else:
                log(
                    f"{indent}{label}: Overpass 失敗（{attempt + 1}/{attempts}回目、"
                    f"{urlparse(endpoint).netloc}）: {err}"
                )
    if depth >= 3:
        raise SystemExit(
            f"{label}: Overpass API から取得できませんでした"
            f"（区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f})、{attempts}回試行＋細分化3段）。"
            "混雑している可能性があるので、時間をおいて再実行してください"
        )
    log(f"{indent}{label}: 区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}) を4分割して再取得します")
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
                label,
            )
    return elements


def fetch_elements(query_builder, bbox, user_agent, rows=4, cols=4, workers=2, label="Overpass"):
    """bbox=(南,西,北,東) を rows×cols 区画に分けて取得し、重複を除いて返す。

    query_builder は "(南,西,北,東)" 文字列を受け取り Overpass QL を返す関数。
    23区全域では呼び出し側が区画数を増やす（各スクリプトで範囲の広さから決める）。
    label は進捗表示の見出し（施設のキーごと等、複数回呼ぶときに区別する）。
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
    attempts = int(os.environ.get("SHUTOKO_OVERPASS_ATTEMPTS", "6"))
    log(
        f"{label}: Overpass 取得開始（{rows}×{cols}={len(cells)}区画、並行{min(workers, len(cells))}、"
        f"1区画あたり最大{attempts}回試行、失敗時は4分割）"
    )
    results = [None] * len(cells)
    done = 0
    total = 0
    lock = threading.Lock()

    def run(index_cell):
        index, cell = index_cell
        return index, cell, _fetch_cell(query_builder, cell, user_agent, 0, label)

    def record(index, cell, els):
        nonlocal done, total
        with lock:
            results[index] = els
            done += 1
            total += len(els)
            cs, cw, cn, ce = cell
            log(
                f"{label}: {done}/{len(cells)}区画完了 "
                f"({cs:.3f},{cw:.3f})-({cn:.3f},{ce:.3f}): {len(els)} 件（累計 {total} 件）"
            )

    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(run, item) for item in enumerate(cells)]
            for future in as_completed(futures):
                record(*future.result())
    else:
        for item in enumerate(cells):
            record(*run(item))
    elements = [el for els in results for el in els]
    seen = set()
    unique = []
    for el in elements:
        key = (el.get("type"), el.get("id"))
        if key in seen:
            continue
        seen.add(key)
        unique.append(el)
    log(f"{label}: Overpass 合計 {len(elements)} 件 → 重複を除いて {len(unique)} 件")
    return unique


def divisions_for(bbox, cell_degrees=0.04):
    """範囲の広さから区画数を決める（現在の範囲で4×4、23区で8×8程度）。"""
    s, w, n, e = bbox
    rows = max(1, round((n - s) / cell_degrees))
    cols = max(1, round((e - w) / (cell_degrees * 1.125)))
    return rows, cols
