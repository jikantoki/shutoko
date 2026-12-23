#!/usr/bin/env python3
"""heightmap（json / bin）をタイル形式（tiles/）へ分割する。

一都三県（metro-expanded、6511×4217セル・20m間隔）では従来形式が
heightmap.bin約110MB・heightmap.json約146MBになり、GitHubの単一ファイル
100MB制限を超える。クライアント常駐も int16×2面で約110MB＋標高
テクスチャ約27MBになる。そこで道路ネットワークのタイル方式
（粗い全体グラフ＋近傍タイル、manifestがなければ従来形式）と同じ形で、

  tiles/manifest.json     全域のメタ＋分割定義
  tiles/coarse.bin        地面の標高だけを間引いた全体グリッド（常駐用）
  tiles/tile_{tx}_{tz}.bin 20m間隔の詳細2面をタイル単位に切ったもの

へ分ける。クライアントは manifest があれば粗グリッド＋近傍の詳細タイル
だけを読み、なければ従来どおり heightmap.bin / .json を読む
（23区の既存データはそのまま読める。詳細は docs/development.md）。

詳細タイルは隣と1セル分重ねる（+x / +z 側の縁を含む）。sample() の
双線形補間と地形メッシュの縁がタイル内だけで閉じるためで、容量増は約1%。

使い方:
  python3 tools/terrain/split_heightmap_tiles.py [heightmap.bin|heightmap.json] [出力先tiles/]
      [--tile-cells 250] [--coarse-factor 4]
  npm run data:terrain-tiles   （既定の入出力で実行）

入力の heightmap 自体は道路・鉄道の生成（build-network --terrain 等）が
使うため手元に残す。gitへ入れるのは tiles/ の方で、一都三県の
heightmap.bin / .json 本体は100MB制限を超えるので入れない。
"""
import argparse
import array
import base64
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from progress import log, source_file, wrote  # noqa: E402

# GitHubがpushを拒否する単一ファイルの上限（100MiB）
GITHUB_FILE_LIMIT = 100 * 1024 * 1024


def header_bytes(meta):
    """メタJSON1行。int16の開始位置が偶数バイトになるよう空白で詰める
    （convert_heightmap.py と同じ。クライアントも slice で吸収する）"""
    head = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(head) % 2 == 0:
        head += b" "
    return head + b"\n"


def load_heightmap(src):
    """heightmap.json（base64入り）か heightmap.bin（メタJSON1行＋int16）を読む。
    戻り値は (meta, surface, ground)。どちらも cm 単位の int16 配列"""
    raw = src.read_bytes()
    if src.suffix == ".json":
        meta = json.loads(raw.decode("utf-8"))
        payload = base64.b64decode(meta.pop("data"))
    else:
        nl = raw.index(b"\n")
        meta = json.loads(raw[:nl].decode("utf-8"))
        payload = raw[nl + 1:]
    cols, rows = int(meta["cols"]), int(meta["rows"])
    n = cols * rows
    if len(payload) < n * 4:
        raise SystemExit(
            f"標高データが不足しています: {src} は {len(payload):,} bytes、"
            f"{cols}×{rows}セル×2面には {n * 4:,} bytes 必要です"
        )
    cm = array.array("h")
    cm.frombytes(payload[: n * 4])
    if sys.byteorder == "big":  # 形式はリトルエンディアン固定
        cm.byteswap()
    return meta, cm[:n], cm[n:]


def tile_range(cols, rows, tile_cells, tx, tz):
    ix0, iz0 = tx * tile_cells, tz * tile_cells
    return ix0, iz0, min(tile_cells + 1, cols - ix0), min(tile_cells + 1, rows - iz0)


def slice_face(face, cols, ix0, iz0, w, h):
    out = array.array("h", bytes(2 * w * h))
    for r in range(h):
        src = (iz0 + r) * cols + ix0
        out[r * w:(r + 1) * w] = face[src:src + w]
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


def main():
    ap = argparse.ArgumentParser(description="heightmapをタイル形式へ分割する")
    ap.add_argument("src", nargs="?", default="apps/client/public/data/terrain/heightmap.bin",
                    help="入力（heightmap.bin か heightmap.json）")
    ap.add_argument("dst", nargs="?", default=None,
                    help="出力先フォルダ（既定は入力と同じ場所の tiles/）")
    ap.add_argument("--tile-cells", type=int, default=250,
                    help="詳細タイル1辺のセル数（既定250。20m間隔なら5km四方、1枚約250KB）")
    ap.add_argument("--coarse-factor", type=int, default=4,
                    help="粗グリッドの間引き率（既定4。20m間隔なら80m間隔で常駐約3.4MB）")
    args = ap.parse_args()
    src = Path(args.src)
    dst = Path(args.dst) if args.dst else src.parent / "tiles"
    if args.tile_cells < 1 or args.coarse_factor < 1:
        raise SystemExit("--tile-cells と --coarse-factor は1以上にしてください")
    log(f"地形データをタイル形式へ分割します: {src} → {dst}/"
        f"（タイル{args.tile_cells}セル四方、粗グリッド間引き{args.coarse_factor}）")
    source_file(src, "分割元のheightmap。道路・鉄道生成でも使うので手元に残してください")

    meta, surface, ground = load_heightmap(src)
    cols, rows = int(meta["cols"]), int(meta["rows"])
    spacing = float(meta["spacing"])
    # クライアントの地形メッシュは1kmタイル単位で作り、その地表面を
    # 詳細タイル1枚から引く。メッシュタイルが詳細タイルをまたがないよう、
    # 詳細タイルのセル数はメッシュタイルのセル数（20m間隔なら50）の倍数にする
    mesh_cells = round(1000 / spacing)
    if args.tile_cells % mesh_cells != 0:
        raise SystemExit(
            f"--tile-cells {args.tile_cells} は地形メッシュタイルのセル数"
            f"（間隔{spacing:g}mで{mesh_cells}セル）の倍数にしてください"
        )
    tile_cols = (cols - 2) // args.tile_cells + 1
    tile_rows = (rows - 2) // args.tile_cells + 1
    log(f"全域 {cols}×{rows}セル（間隔{spacing:g}m、{cols * spacing / 1000:.1f}×{rows * spacing / 1000:.1f}km）"
        f"→ 詳細タイル {tile_cols}×{tile_rows}={tile_cols * tile_rows}枚")

    dst.mkdir(parents=True, exist_ok=True)
    total = 0
    largest = ("", 0)
    written = set()
    for tz in range(tile_rows):
        for tx in range(tile_cols):
            ix0, iz0, w, h = tile_range(cols, rows, args.tile_cells, tx, tz)
            head = header_bytes({"tx": tx, "tz": tz, "ix0": ix0, "iz0": iz0, "cols": w, "rows": h})
            body = (head
                    + slice_face(surface, cols, ix0, iz0, w, h)
                    + slice_face(ground, cols, ix0, iz0, w, h))
            name = f"tile_{tx}_{tz}.bin"
            (dst / name).write_bytes(body)
            written.add(name)
            total += len(body)
            if len(body) > largest[1]:
                largest = (name, len(body))
        if (tz + 1) % 5 == 0 or tz + 1 == tile_rows:
            log(f"詳細タイル {(tz + 1) * tile_cols}/{tile_cols * tile_rows}枚完了")

    # 粗グリッド: 地面の標高だけを間引く（平均ではなく間引き。格子点では
    # 元の値と一致し、sample() の誤差は格子点からの距離だけで決まる）
    f = args.coarse_factor
    coarse_cols = (cols - 1) // f + 1
    coarse_rows = (rows - 1) // f + 1
    coarse = array.array("h", bytes(2 * coarse_cols * coarse_rows))
    for r in range(coarse_rows):
        src_row = r * f * cols
        coarse[r * coarse_cols:(r + 1) * coarse_cols] = \
            ground[src_row:src_row + (coarse_cols - 1) * f + 1:f]
    if sys.byteorder == "big":
        coarse.byteswap()
    coarse_meta = {
        "originX": meta["originX"], "originZ": meta["originZ"],
        "spacing": spacing * f, "cols": coarse_cols, "rows": coarse_rows, "faces": 1,
    }
    coarse_body = header_bytes(coarse_meta) + coarse.tobytes()
    (dst / "coarse.bin").write_bytes(coarse_body)
    written.add("coarse.bin")
    total += len(coarse_body)
    if len(coarse_body) > largest[1]:
        largest = ("coarse.bin", len(coarse_body))
    wrote(dst / "coarse.bin",
          f"粗グリッド {coarse_cols}×{coarse_rows}セル（間隔{spacing * f:g}m、地面の標高のみ）")

    manifest = {
        "version": 1,
        "source": meta.get("source", ""),
        "originX": meta["originX"], "originZ": meta["originZ"],
        "spacing": spacing, "cols": cols, "rows": rows,
        "tileCells": args.tile_cells, "tileCols": tile_cols, "tileRows": tile_rows,
        "coarse": {"file": "coarse.bin", "spacing": spacing * f,
                   "cols": coarse_cols, "rows": coarse_rows},
        "coarseFactor": f,
        "minCm": min(ground), "maxCm": max(ground),
    }
    manifest_body = (json.dumps(manifest, ensure_ascii=False, indent=1) + "\n").encode("utf-8")
    (dst / "manifest.json").write_bytes(manifest_body)
    written.add("manifest.json")
    total += len(manifest_body)
    wrote(dst / "manifest.json",
          f"詳細タイル{tile_cols * tile_rows}枚＋粗グリッド、合計{total:,} bytes、"
          f"最大ファイル {largest[0]} {largest[1]:,} bytes")

    # 前回の分割で残った古いタイルが混ざると、範囲を変えたときに
    # 存在しないはずのタイルを読んでしまう。消さずに知らせるだけにする
    stale = sorted(p.name for p in dst.glob("tile_*.bin") if p.name not in written)
    if stale:
        log(f"注意: 今回の分割に含まれない古いタイルが{len(stale)}枚残っています"
            f"（例: {stale[0]}）。範囲やタイルサイズを変えた場合は手で消してください")
    if largest[1] >= GITHUB_FILE_LIMIT:
        raise SystemExit(
            f"最大ファイル {largest[0]} が {largest[1]:,} bytes で、GitHubの単一ファイル"
            f"100MB制限を超えています。--tile-cells か --coarse-factor を見直してください"
        )
    log(f"分割完了: {len(written)}ファイル、合計{total:,} bytes、"
        f"最大 {largest[0]} {largest[1]:,} bytes（100MB制限未満）")


if __name__ == "__main__":
    main()
