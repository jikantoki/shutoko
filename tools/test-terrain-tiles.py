#!/usr/bin/env python3
"""
地形タイル分割（tools/terrain/split_heightmap_tiles.py）の検証。

- 合成グリッド（割り切れない大きさ）: 分割→タイルから全域2面が
  完全に復元できること、粗グリッドが間引きどおりであること
- 23区実データ（apps/client/public/data/terrain/heightmap.bin があれば）:
  同じく完全復元できること
- --metro: 一都三県（metro-expanded）と同じ 6511×4217 セルの合成
  heightmap.bin（約110MB）を作って分割し、全ファイルが GitHub の
  単一ファイル100MB制限未満になることと、抜き取り復元を確かめる
  （実データは Windows 側にあるため、ここでは合成データで代用する）

使い方: python3 tools/test-terrain-tiles.py [--metro]
"""
import array
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPLIT = ROOT / "tools" / "terrain" / "split_heightmap_tiles.py"
GITHUB_FILE_LIMIT = 100 * 1024 * 1024

fail = 0


def check(name, cond, detail=""):
    global fail
    print(f"{'ok' if cond else 'NG'} {name}" + (f"（{detail}）" if detail else ""))
    if not cond:
        fail += 1


def write_heightmap_bin(path, cols, rows, surface, ground, spacing=20.0):
    meta = {"source": "合成", "originX": -1000.0, "originZ": -2000.0,
            "spacing": spacing, "cols": cols, "rows": rows}
    head = json.dumps(meta, ensure_ascii=False).encode("utf-8")
    if len(head) % 2 == 0:
        head += b" "
    body = array.array("h", surface)
    body += array.array("h", ground)
    if sys.byteorder == "big":
        body.byteswap()
    path.write_bytes(head + b"\n" + body.tobytes())


def read_bin(path):
    raw = path.read_bytes()
    nl = raw.index(b"\n")
    meta = json.loads(raw[:nl].decode("utf-8"))
    cm = array.array("h")
    cm.frombytes(raw[nl + 1:(len(raw) - nl - 1) // 2 * 2 + nl + 1])
    if sys.byteorder == "big":
        cm.byteswap()
    return meta, cm


def run_split(src, dst, tile_cells=250, coarse_factor=4):
    r = subprocess.run(
        [sys.executable, str(SPLIT), str(src), str(dst),
         "--tile-cells", str(tile_cells), "--coarse-factor", str(coarse_factor)],
        capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stderr[-3000:])
    return r.returncode == 0


def verify_tiles(dst, cols, rows, surface, ground, tile_cells, coarse_factor, label):
    manifest = json.loads((dst / "manifest.json").read_text(encoding="utf-8"))
    check(f"{label}: manifestの全域メタ", manifest["cols"] == cols and manifest["rows"] == rows)
    check(f"{label}: minCm/maxCm", manifest["minCm"] == min(ground) and manifest["maxCm"] == max(ground),
          f"{manifest['minCm']}〜{manifest['maxCm']}")
    # タイルから全域を復元（重なり1セルは上書きで一致するはず）
    rec_s = array.array("h", bytes(2 * cols * rows))
    rec_g = array.array("h", bytes(2 * cols * rows))
    sizes = []
    for tz in range(manifest["tileRows"]):
        for tx in range(manifest["tileCols"]):
            p = dst / f"tile_{tx}_{tz}.bin"
            sizes.append(p.stat().st_size)
            m, cm = read_bin(p)
            w, h = m["cols"], m["rows"]
            check_dims = (m["ix0"] == tx * tile_cells and m["iz0"] == tz * tile_cells
                          and w == min(tile_cells + 1, cols - m["ix0"])
                          and h == min(tile_cells + 1, rows - m["iz0"])
                          and len(cm) == w * h * 2)
            if not check_dims:
                check(f"{label}: tile_{tx}_{tz} の寸法", False, str(m))
                return
            for r in range(h):
                dst_i = (m["iz0"] + r) * cols + m["ix0"]
                rec_s[dst_i:dst_i + w] = cm[r * w:(r + 1) * w]
                rec_g[dst_i:dst_i + w] = cm[w * h + r * w:w * h + (r + 1) * w]
    check(f"{label}: 詳細タイルから地表面が完全復元", rec_s == array.array("h", surface))
    check(f"{label}: 詳細タイルから地面が完全復元", rec_g == array.array("h", ground))
    # 粗グリッド
    cm_meta, coarse = read_bin(dst / "coarse.bin")
    f = coarse_factor
    cc, cr = (cols - 1) // f + 1, (rows - 1) // f + 1
    ok = cm_meta["cols"] == cc and cm_meta["rows"] == cr and len(coarse) == cc * cr
    if ok:
        ok = all(coarse[r * cc + c] == ground[r * f * cols + c * f]
                 for r in range(cr) for c in range(cc))
    check(f"{label}: 粗グリッドが間引きどおり", ok, f"{cc}×{cr}")
    sizes.append((dst / "coarse.bin").stat().st_size)
    sizes.append((dst / "manifest.json").stat().st_size)
    check(f"{label}: 全ファイルが100MB未満", max(sizes) < GITHUB_FILE_LIMIT,
          f"{len(sizes)}ファイル、最大{max(sizes):,} bytes、合計{sum(sizes):,} bytes")
    return manifest


def main():
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        # 合成: 割り切れない大きさ＋小さいタイルで縁を踏む
        cols, rows = 613, 407
        surface = [((i * 37) % 5000) - 200 for i in range(cols * rows)]
        ground = [((i * 53) % 8000) - 200 for i in range(cols * rows)]
        src = td / "heightmap.bin"
        write_heightmap_bin(src, cols, rows, surface, ground)
        check("合成: 分割が成功", run_split(src, td / "tiles", tile_cells=100, coarse_factor=4))
        verify_tiles(td / "tiles", cols, rows, surface, ground, 100, 4, "合成")
        # json入力でも同じ結果になること
        import base64
        meta = {"source": "合成", "originX": -1000.0, "originZ": -2000.0,
                "spacing": 20.0, "cols": cols, "rows": rows}
        body = array.array("h", surface + ground)
        if sys.byteorder == "big":
            body.byteswap()
        meta["data"] = base64.b64encode(body.tobytes()).decode()
        (td / "heightmap.json").write_text(json.dumps(meta), encoding="utf-8")
        check("合成json: 分割が成功", run_split(td / "heightmap.json", td / "tiles-json", 100, 4))
        verify_tiles(td / "tiles-json", cols, rows, surface, ground, 100, 4, "合成json")

        # 23区実データ
        real = ROOT / "apps" / "client" / "public" / "data" / "terrain" / "heightmap.bin"
        if real.exists():
            m, cm = read_bin(real)
            n = m["cols"] * m["rows"]
            check("23区実データ: 分割が成功", run_split(real, td / "tiles-real"))
            verify_tiles(td / "tiles-real", m["cols"], m["rows"],
                         cm[:n], cm[n:], 250, 4, "23区実データ")
        else:
            print("skip 23区実データ（heightmap.bin がありません）")

        if "--metro" in sys.argv:
            # 一都三県と同じ大きさの合成データ（実データはWindows側）
            cols, rows = 6511, 4217
            n = cols * rows
            print(f"metro合成: {cols}×{rows}={n:,}セル、heightmap.bin約{n * 4:,} bytes を作ります")
            surface = array.array("h", bytes(2 * n))
            ground = array.array("h", bytes(2 * n))
            for i in range(n):
                ground[i] = ((i * 2654435761) >> 16) % 32000 - 200
                surface[i] = ground[i] - (120 if i % 97 == 0 else 0)
            src = td / "metro-heightmap.bin"
            write_heightmap_bin(src, cols, rows, surface, ground)
            print(f"metro合成: 入力 {src.stat().st_size:,} bytes"
                  f"（100MB制限{'超え' if src.stat().st_size >= GITHUB_FILE_LIMIT else '未満'}）")
            check("metro合成: 分割が成功", run_split(src, td / "tiles-metro"))
            manifest = verify_tiles(td / "tiles-metro", cols, rows,
                                    surface, ground, 250, 4, "metro合成")
            if manifest:
                print(f"metro合成: 詳細タイル{manifest['tileCols'] * manifest['tileRows']}枚、"
                      f"粗グリッド{manifest['coarse']['cols']}×{manifest['coarse']['rows']}")

    print("NGあり" if fail else "すべてok")
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    main()
