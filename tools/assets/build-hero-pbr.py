#!/usr/bin/env python3
"""G14 hero-surface CC0 photo PBR の加工スクリプト。

Poly Haven（CC0。公式ライセンス https://polyhaven.com/license ）の
1k JPG（Diffuse / nor_gl / Rough）を公式 API 経由で取得し、
手続き生成の色へ「変調」として重ねるための WebP へ加工する。

加工内容（ベースカラーの置き換えはしない）:
  - detail: Diffuse の輝度を平均 0.5 へ正規化し、コントラストを圧縮した
    グレースケール。シェーダーが手続き生成の色へ掛ける（heroPbr.ts）。
  - normal: nor_gl（OpenGL 形式。three.js の normalMap と同じ向き）を
    そのまま縮小。法線の強さは登録簿の normalScale で抑える。
  - rough: Rough をそのまま縮小。平均値は heroPbr.ts の roughMean に
    記録し、シェーダーが平均で割って変調にする（元の粗さの平均を保つ）。

予算（G14）: 合計 6MiB 以内・1枚 1024px 以内・高画質以上でのみ遅延読み込み。
KTX2 は現行パイプラインに Basis トランスコーダが無く、導入コストに対して
この規模（実測 1.5MiB 前後）では見合わないため WebP（TextureLoader が
そのまま読める。街路樹 GLB のテクスチャも WebP）を使う。

使い方:
  python3 tools/assets/build-hero-pbr.py [--src work/hero-pbr-src]
  元 JPG が --src に無ければ Poly Haven 公式 API から取得する（md5 照合）。
  出力は apps/client/public/assets/textures/{ground,prop}/hero-*.webp。
  バイナリは Muse 経由 push できないため、Windows 側コピーで git add する
  （apps/client/public/assets/README.md の注意書きどおり）。
"""
import argparse
import hashlib
import io
import json
import os
import sys
import urllib.request

from PIL import Image, ImageFilter

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
OUT_GROUND = os.path.join(ROOT, "apps/client/public/assets/textures/ground")
OUT_PROP = os.path.join(ROOT, "apps/client/public/assets/textures/prop")

# surface: (Poly Haven slug, 実寸 m, detail px, normal px or 0, rough px, 出力先)
SURFACES = {
    "sidewalk": ("brushed_concrete_03", 2.0, 1024, 1024, 512, OUT_GROUND),
    "curb": ("granular_concrete", 2.4, 512, 0, 512, OUT_GROUND),
    "wall": ("concrete_wall_006", 2.0, 1024, 1024, 512, OUT_GROUND),
    "guardrail": ("blue_metal_plate", 2.5, 512, 512, 512, OUT_PROP),
}
# curb は歩道と同一マテリアル（RoadBuilder curbMat）で法線は歩道側を共有する
# ため normal は作らない（detail / rough だけを面の向きで混ぜる。heroPbr.ts）。

API = "https://api.polyhaven.com/files/{slug}"


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "KeiDrive-hero-pbr/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def source_path(src_dir, slug, map_name):
    """元 JPG のパス。無ければ公式 API の URL から取得し md5 を照合する。"""
    path = os.path.join(src_dir, f"{slug}_{map_name}_1k.jpg")
    if os.path.exists(path):
        return path
    info = fetch_json(API.format(slug=slug))[map_name]["1k"]["jpg"]
    req = urllib.request.Request(info["url"], headers={"User-Agent": "KeiDrive-hero-pbr/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    if hashlib.md5(data).hexdigest() != info["md5"]:
        raise SystemExit(f"md5 mismatch: {slug} {map_name}")
    os.makedirs(src_dir, exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    print(f"downloaded {slug} {map_name} {len(data)} bytes (md5 ok)")
    return path


def stats(img):
    px = list(img.getdata())
    mean = sum(px) / len(px) / 255.0
    var = sum((p / 255.0 - mean) ** 2 for p in px) / len(px)
    return mean, var ** 0.5


def make_detail(diffuse, size):
    """輝度を平均 0.5・標準偏差 ~0.09 へ正規化したグレースケール detail。"""
    lum = diffuse.convert("L").resize((size, size), Image.LANCZOS)
    mean, sd = stats(lum)
    # 低周波（大きな汚れ・継ぎ目の濃淡）は弱め、高周波（粒・傷）を残す。
    # 手続き生成側の目地・汚れと二重にならないようにするため。
    blur = lum.filter(ImageFilter.GaussianBlur(radius=size / 32))
    gain = 0.065 / max(sd, 1e-4)  # 実効 sd は約 0.09
    out = Image.new("L", (size, size))
    lp, bp = list(lum.getdata()), list(blur.getdata())
    out.putdata([
        max(0, min(255, round(255 * (0.5 + ((l / 255 - mean) * 0.55 + (l - b) / 255 * 0.9) * gain))))
        for l, b in zip(lp, bp)
    ])
    return out


def save_webp(img, path, quality):
    buf = io.BytesIO()
    img.save(buf, "WEBP", quality=quality, method=6)
    with open(path, "wb") as f:
        f.write(buf.getvalue())
    return buf.tell()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=os.path.join(ROOT, "work/hero-pbr-src"))
    args = ap.parse_args()
    total = 0
    report = {}
    for surface, (slug, tile_m, d_px, n_px, r_px, out_dir) in SURFACES.items():
        os.makedirs(out_dir, exist_ok=True)
        entry = {"slug": slug, "tileM": tile_m, "files": {}}
        diffuse = Image.open(source_path(args.src, slug, "Diffuse"))
        detail = make_detail(diffuse, d_px)
        d_mean, d_sd = stats(detail)
        entry["detailMean"], entry["detailSd"] = round(d_mean, 4), round(d_sd, 4)
        p = os.path.join(out_dir, f"hero-{surface}-detail.webp")
        entry["files"][os.path.basename(p)] = save_webp(detail.convert("RGB"), p, 80)
        if n_px:
            normal = Image.open(source_path(args.src, slug, "nor_gl")).convert("RGB")
            normal = normal.resize((n_px, n_px), Image.LANCZOS)
            p = os.path.join(out_dir, f"hero-{surface}-normal.webp")
            entry["files"][os.path.basename(p)] = save_webp(normal, p, 85)
        rough = Image.open(source_path(args.src, slug, "Rough")).convert("L")
        rough = rough.resize((r_px, r_px), Image.LANCZOS)
        # 写真の粗さは面内でほぼ一様（sd 0.004〜0.05）で、そのままだと変調に
        # ならない。平均を保ったまま偏差だけ広げる（金属は控えめに）。
        r0_mean, _ = stats(rough)
        rough_gain = 2.0 if surface == "guardrail" else 4.0
        rough.putdata([max(0, min(255, round(255 * (r0_mean + (v / 255 - r0_mean) * rough_gain))))
                       for v in rough.getdata()])
        r_mean, r_sd = stats(rough)
        entry["roughMean"], entry["roughSd"] = round(r_mean, 4), round(r_sd, 4)
        p = os.path.join(out_dir, f"hero-{surface}-rough.webp")
        entry["files"][os.path.basename(p)] = save_webp(rough.convert("RGB"), p, 80)
        total += sum(entry["files"].values())
        report[surface] = entry
        print(surface, slug, entry["files"],
              f"detailMean={entry['detailMean']} roughMean={entry['roughMean']}")
    print(f"TOTAL {total} bytes ({total / 1048576:.3f} MiB) / budget 6 MiB")
    print(json.dumps(report, indent=1))
    if total > 6 * 1048576:
        sys.exit("budget exceeded")


if __name__ == "__main__":
    main()
