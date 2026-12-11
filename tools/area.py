"""データ生成範囲の共通定義（tools/area.json）を読む。

既定は現在の範囲。23区全域で生成するときだけ、実行前に
SHUTOKO_AREA=tokyo23 を付ける（PowerShell では $env:SHUTOKO_AREA='tokyo23'）。
各スクリプトの引数は従来どおりで、範囲だけがこの環境変数で切り替わる。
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
ORIGIN_LAT = _CONFIG["origin"]["lat"]
ORIGIN_LON = _CONFIG["origin"]["lon"]


def bbox(layer):
    """(南, 西, 北, 東) を返す。layer は road / context。"""
    return tuple(PROFILE[layer])
