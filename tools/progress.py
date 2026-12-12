"""データ生成スクリプト共通の進捗表示。

npm run data:* は tools/run-data.mjs が開始・完了・失敗を出すが、
スクリプトを直接実行したときや、取得の途中で止まっているように
見えないよう、こちらでも経過時間つきで1行ずつ出す。

Windows の cmd（cp932）でも落ちないよう、標準出力・標準エラーは
コンソールのエンコーディングのまま errors="replace" にし、
出せない文字は置き換える。日本語自体は cp932 でも UTF-8 でも出る。
バッファに溜めず、その都度 flush する（取得中に何も出ない状態を防ぐ）。
"""
import sys
import time
from pathlib import Path

_T0 = time.monotonic()

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(line_buffering=True, errors="replace")
    except (AttributeError, ValueError):
        pass


def elapsed() -> str:
    sec = time.monotonic() - _T0
    if sec < 60:
        return f"{sec:.1f}秒"
    return f"{int(sec // 60)}分{sec % 60:04.1f}秒"


def log(message: str) -> None:
    print(f"[{elapsed()}] {message}", file=sys.stderr, flush=True)


def size_text(path) -> str:
    try:
        size = Path(path).stat().st_size
    except OSError:
        return "サイズ不明"
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KB"
    return f"{size / 1024 / 1024:.2f} MB"


def wrote(path, count_text: str = "") -> None:
    """生成ファイルと件数・サイズを1行で出す。"""
    suffix = f"（{count_text}、{size_text(path)}）" if count_text else f"（{size_text(path)}）"
    log(f"書き出しました: {path}{suffix}")


def source_url(url: str, note: str = "") -> None:
    """取得元URLを、ブラウザへそのままコピーできる形で1行で出す。"""
    suffix = f"（{note}）" if note else ""
    log(f"取得元URL{suffix}:")
    print(f"  {url}", file=sys.stderr, flush=True)


def source_file(path, note: str = "") -> None:
    """取得元がローカルファイルの場合に、そのパスを1行で出す。"""
    suffix = f"（{note}）" if note else ""
    log(f"取得元ファイル{suffix}:")
    print(f"  {path}", file=sys.stderr, flush=True)
