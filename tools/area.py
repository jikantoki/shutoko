"""データ生成範囲の共通定義（tools/area.json）を読む。

既定（defaultProfile）は旧範囲 current のままだが、本番の現行範囲は
metro-expanded（2026-12-23投入済み）。本番データを再生成するときは必ず
SHUTOKO_AREA=metro-expanded を付けること（付け忘れると範囲が縮む）。
PowerShell では $env:SHUTOKO_AREA='metro-expanded'。
各スクリプトの引数は従来どおりで、範囲だけがこの環境変数で切り替わる。

metro12（川崎・横浜・大宮・千葉等の12都市圏）と kanto1to3（一都三県）は
将来の範囲拡大に向けた準備用の定義で、まだ全データ取得・生成はしていない
（住所データだけ先行対応済み）。
SHUTOKO_AREA=kanto1to3 で通常の生成手順を回すと、Overpass取得が
23区全域の数倍〜十数倍（実績20時間の何倍か）かかり、生成物も
現在の読み込み方式では収まらない。手順と見積もりは
docs/development.md の「一都三県化の準備」を見ること。
"""
import json
import os
from pathlib import Path

_CONFIG = json.loads((Path(__file__).with_name("area.json")).read_text(encoding="utf-8"))
PROFILE_NAME = os.environ.get("SHUTOKO_AREA") or _CONFIG["defaultProfile"]
if PROFILE_NAME not in _CONFIG["profiles"]:
    raise SystemExit(
        f"SHUTOKO_AREA={PROFILE_NAME!r} は未定義です（使えるのは {', '.join(_CONFIG['profiles'])}）"
    )
PROFILE = _CONFIG["profiles"][PROFILE_NAME]
# 準備用プロファイル（tokyo-all / metro12 / kanto1to3）は status="preparation"、
# 本番の現行範囲 metro-expanded は status="production"。生成スクリプト側で
# 「まだ全域生成はしない」警告を出したいときに見る
PROFILE_STATUS = PROFILE.get("status", "ready")
PROFILE_PREFECTURES = PROFILE.get("prefectures", [])
PROFILE_CITIES = PROFILE.get("cities", [])
ORIGIN_LAT = _CONFIG["origin"]["lat"]
ORIGIN_LON = _CONFIG["origin"]["lon"]


def bbox(layer):
    """(南, 西, 北, 東) を返す。layer は road / context。"""
    return tuple(PROFILE[layer])
