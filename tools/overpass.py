"""Overpass API の区画分割取得（土地利用・鉄道・水面・駅などで共通）。

範囲を区画に分けて取得し、失敗した区画は4分割して再試行する。
区画の境目をまたぐ way / relation は複数区画から返るため、
(type, id) で重複を除いてから返す。out geom / out center の要素は
区画外の部分も含めて返るので、分割しても形は欠けない。

進捗は区画の完了数（n/m）・リトライ（何回目／どのエンドポイントで
失敗し、次にどのエンドポイントを試すか）・取得件数をその都度出す
（tools/progress.py）。混雑時は1区画に数分かかることがあるため、
無言で待たせない。

エンドポイントは3つとも全世界カバーの公開インスタンスで、同じ
OpenStreetMap データを返す（OSM Wiki の Public Overpass API instances
参照）。ただし各インスタンスの更新の遅れは数分〜数時間単位で
ずれることがあるため、区画ごとに別エンドポイントから取ると、
境目の要素がわずかに新旧混ざる場合がある。ゲーム用データ生成では
問題にならない差なので、失敗したら待たずに次のエンドポイントへ
すぐ切り替え、3つ全てで失敗したときだけ待ってから再試行する。

取得元は開始時にエンドポイントのURLをそのまま表示する。実際の取得は
クエリをPOSTするが、同じクエリは ?data= 付きGETでも開けるため、
ブラウザでダウンロードできるか試せるGET URL（最初のクエリの例と、
最終的に失敗したクエリ）も表示する。
"""
import hashlib
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import urlparse

from progress import log, source_url

ENDPOINTS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)


class OverpassUnavailable(RuntimeError):
    """429 等で今はどのエンドポイントにも投げられない状態。

    区画を細分化しても解決せず、かえってリクエストを増やすだけなので、
    呼び出し側は取得を打ち切って時間をおいて再実行する。成功済みの
    区画はキャッシュに残るため、再実行では続きから取得できる。
    """


# 429 を返したエンドポイントは、Retry-After（無ければ既定10分）の間使わない。
_cooldown_until = {}
_cooldown_lock = threading.Lock()
# リクエスト開始間隔の下限（秒）。並行取得でも全体でこの間隔を空ける。
_last_request_at = 0.0
_request_lock = threading.Lock()
# クエリごとに開始エンドポイントを回し、特定の1台に集中させない。
_query_counter = 0
_query_counter_lock = threading.Lock()


def endpoint_host(endpoint):
    return urlparse(endpoint).netloc


def browser_test_url(query, endpoint=None):
    """同じクエリをブラウザで開いて試せるGET URL。

    実際の取得はクエリをPOSTするが、Overpass は ?data= 付きGETでも
    同じJSONを返すため、ブラウザに貼ればダウンロードできるか試せる。
    """
    return f"{endpoint or ENDPOINTS[0]}?data={urllib.parse.quote(query)}"


_sources_logged = False


def log_sources(label, sample_query=None):
    """取得元エンドポイントのURLを表示する（1プロセスで1回だけ）。

    店・建物名・建物種類のように独自ループで取得するスクリプトからも
    最初のクエリで呼ぶ。sample_query があれば、ブラウザで試せる
    GET URLの例も出す。
    """
    global _sources_logged
    if _sources_logged:
        return
    _sources_logged = True
    log(f"{label}: 取得元は Overpass API（クエリをPOST。失敗時は次のURLへ切り替え）")
    for endpoint in ENDPOINTS:
        source_url(endpoint)
    if sample_query:
        source_url(
            browser_test_url(sample_query),
            "最初のクエリの例。ブラウザで開くとJSONが返るか試せます",
        )


def log_browser_test_url(label, query):
    """最終的に失敗したクエリを、ブラウザで試せるGET URLで表示する。"""
    source_url(
        browser_test_url(query),
        f"{label}: このクエリをブラウザで開いてダウンロードできるか試せます",
    )


def retry_wait(attempt, base_wait=5):
    """attempt 回目（0始まり）の試行が失敗したあとの待ち秒数。

    次がまだ試していないエンドポイントなら0（待たずに切り替える）。
    全エンドポイントで1周失敗したときだけ base_wait 秒待つ。
    2周目も全滅したら base_wait の2倍、というように増える。
    """
    if (attempt + 1) % len(ENDPOINTS):
        return 0
    return base_wait * ((attempt + 1) // len(ENDPOINTS))


def log_failure(prefix, attempt, attempts, endpoint, err, base_wait=5):
    """失敗を表示し、次に試すまでの待ち秒数を返す（店・建物名等の共通表示）。"""
    head = f"{prefix}: Overpass 失敗（{attempt + 1}/{attempts}回目、{endpoint_host(endpoint)}）: {err}"
    if attempt + 1 >= attempts:
        log(head)
        return 0
    wait = retry_wait(attempt, base_wait)
    if wait:
        log(f"{head}。全エンドポイントで失敗したため、{wait}秒待って再試行します")
    else:
        log(f"{head}。待たずに次のエンドポイントを試します")
    return wait



def _cache_dir():
    if os.environ.get("SHUTOKO_OVERPASS_CACHE", "").lower() in ("0", "off", "no"):
        return None
    custom = os.environ.get("SHUTOKO_OVERPASS_CACHE_DIR")
    if custom:
        return Path(custom)
    return Path(__file__).resolve().parent.parent / "work" / "overpass-cache"


def _cache_path(query):
    directory = _cache_dir()
    if directory is None:
        return None
    digest = hashlib.sha256(query.encode("utf-8")).hexdigest()
    return directory / f"{digest}.json"


def _read_cache(query):
    path = _cache_path(query)
    if path is None or not path.exists():
        return None
    ttl_hours = float(os.environ.get("SHUTOKO_OVERPASS_CACHE_TTL_HOURS", "168"))
    if ttl_hours > 0 and time.time() - path.stat().st_mtime > ttl_hours * 3600:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        elements = data.get("elements")
        return elements if isinstance(elements, list) else None
    except Exception:
        return None


def _write_cache(query, endpoint, elements):
    path = _cache_path(query)
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
        tmp.write_text(
            json.dumps(
                {
                    "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    "endpoint": endpoint,
                    "query_sha256": hashlib.sha256(query.encode("utf-8")).hexdigest(),
                    "elements": elements,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
            encoding="utf-8",
        )
        tmp.replace(path)
    except Exception as err:  # キャッシュ失敗で取得自体は失敗させない
        log(f"Overpass キャッシュを書けませんでした（取得は続行）: {err}")


def _retry_after_seconds(err):
    headers = getattr(err, "headers", None) or getattr(err, "hdrs", None)
    value = headers.get("Retry-After") if headers else None
    try:
        return max(60, min(int(value), 3600))
    except (TypeError, ValueError):
        return int(os.environ.get("SHUTOKO_OVERPASS_429_COOLDOWN", "600"))


def _available_endpoint(start):
    now = time.time()
    with _cooldown_lock:
        for offset in range(len(ENDPOINTS)):
            endpoint = ENDPOINTS[(start + offset) % len(ENDPOINTS)]
            if _cooldown_until.get(endpoint, 0) <= now:
                return endpoint
        waits = [max(0, _cooldown_until.get(e, 0) - now) for e in ENDPOINTS]
    raise OverpassUnavailable(
        "全エンドポイントが429のクールダウン中です"
        f"（最短でも約{int(min(waits) + 59) // 60}分）。"
        "成功済み区画はキャッシュ済みなので、時間をおいて再実行してください"
    )


def _pace_request():
    global _last_request_at
    interval = float(os.environ.get("SHUTOKO_OVERPASS_MIN_INTERVAL", "1.0"))
    if interval <= 0:
        return
    with _request_lock:
        wait = _last_request_at + interval - time.time()
        if wait > 0:
            time.sleep(wait)
        _last_request_at = time.time()


def fetch_query(query, user_agent, label="Overpass", attempts=None, base_wait=5):
    """1クエリを取得する。成功済みクエリはキャッシュから返す。

    429 を返したエンドポイントはクールダウンに入れて使わず、残りの
    エンドポイントで試す。全てクールダウン中なら OverpassUnavailable。
    429 以外の失敗で試行を使い切ったら None（呼び出し側が細分化する）。
    """
    cached = _read_cache(query)
    if cached is not None:
        return cached
    if attempts is None:
        attempts = int(os.environ.get("SHUTOKO_OVERPASS_ATTEMPTS", "6"))
    saw_non_rate_limit = False
    global _query_counter
    with _query_counter_lock:
        start = _query_counter
        _query_counter += 1
    for attempt in range(attempts):
        endpoint = _available_endpoint(start + attempt)
        try:
            _pace_request()
            req = urllib.request.Request(
                endpoint,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": user_agent},
            )
            with urllib.request.urlopen(req, timeout=180) as res:
                elements = json.load(res).get("elements", [])
            _write_cache(query, endpoint, elements)
            return elements
        except urllib.error.HTTPError as err:
            if err.code == 429:
                cooldown = _retry_after_seconds(err)
                with _cooldown_lock:
                    _cooldown_until[endpoint] = time.time() + cooldown
                log(
                    f"{label}: Overpass 429（{endpoint_host(endpoint)}）。"
                    f"このエンドポイントは{cooldown}秒使わず、他を試します"
                )
                continue
            saw_non_rate_limit = True
            wait = log_failure(label, attempt, attempts, endpoint, err, base_wait=base_wait)
            if wait:
                time.sleep(wait)
        except Exception as err:
            saw_non_rate_limit = True
            wait = log_failure(label, attempt, attempts, endpoint, err, base_wait=base_wait)
            if wait:
                time.sleep(wait)
    if not saw_non_rate_limit:
        raise OverpassUnavailable(
            f"{label}: 全試行が429でした。成功済み区画はキャッシュ済みなので、"
            "時間をおいて再実行してください"
        )
    log_browser_test_url(label, query)
    return None


def _fetch_cell(query_builder, cell, user_agent, depth, label):
    s, w, n, e = cell
    query = query_builder(f"({s},{w},{n},{e})")
    indent = "  " * depth
    elements = fetch_query(query, user_agent, label=f"{indent}{label}")
    if elements is not None:
        if depth:
            log(f"{indent}{label}: 細分化した区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}): {len(elements)} 件")
        return elements
    if depth >= 3:
        log_browser_test_url(label, query)
        raise SystemExit(
            f"{label}: Overpass API から取得できませんでした"
            f"（区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f})、試行＋細分化3段）。"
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
    workers = max(1, int(os.environ.get("SHUTOKO_OVERPASS_WORKERS", workers)))
    log(
        f"{label}: Overpass 取得開始（{rows}×{cols}={len(cells)}区画、並行{min(workers, len(cells))}、"
        f"1区画あたり最大{attempts}回試行、失敗時は4分割）"
    )
    log(
        f"{label}: エンドポイントは {' → '.join(endpoint_host(e) for e in ENDPOINTS)} の順に試し、"
        "失敗したら待たずに次へ切り替えます（全滅時のみ待機）"
    )
    cs, cw, cn, ce = cells[0]
    log_sources(label, query_builder(f"({cs},{cw},{cn},{ce})"))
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
