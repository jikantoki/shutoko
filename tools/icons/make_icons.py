#!/usr/bin/env python3
"""
アプリのアイコン（PWA・ファビコン用と Android / Windows アプリ用）を作るスクリプト。
画像ソフトは使わず、図形だけで描く。

使い方:
  pip install pillow
  python tools/icons/make_icons.py apps/client/public/icons

PWA・ファビコン用アイコンを出力先へ作る。出力先が apps/client/public/icons の
場合は、あわせて Android アプリ用の元画像を apps/client/assets/ へ作る
（icon.png / icon-foreground.png / icon-background.png は 1024x1024、
splash.png / splash-dark.png は 2732x2732）。Android のランチャーアイコンと
スプラッシュは、その元画像から `npx capacitor-assets generate --android`
（apps/client で実行）で生成する。手順は docs/development.md の
「Android 版（Capacitor）」参照。

同じく Windows 版（Electron）用のアイコンを apps/client/build/icon.png
（1024x1024、角丸・透明背景）と icon.ico（16〜256px の複数サイズ入り）へ作る。
apps/client/package.json の build.win.icon は icon.png（electron-builder が
実行ファイル用に .ico へ変換する）、build.nsis.*Icon は icon.ico を読む。
NSIS（makensis）は PNG を受け付けず「invalid icon file」で失敗するため、
インストーラー用は最初から .ico で用意する。無いと既定の Electron
アイコンになるため、electron:build の前にこのスクリプトを実行しておくこと。
手順は docs/development.md の「Windows 版（Electron）」参照。

デザイン: 夜空の色の背景に、オレンジの環状線（C1）と白い車線、中央に赤いテールランプ
"""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

S = 1024  # 大きく描いてから縮小する（ふちがきれいになる）


def draw_background(size: int = S) -> Image.Image:
    """夜空の縦グラデーション（上が紺、下がほぼ黒）だけの背景。"""
    bg = Image.new("RGBA", (size, size))
    d = ImageDraw.Draw(bg)
    for y in range(size):
        t = y / size
        c = (int(18 * (1 - t) + 5 * t), int(26 * (1 - t) + 7 * t), int(58 * (1 - t) + 15 * t), 255)
        d.line([(0, y), (size, y)], fill=c)
    return bg


def draw_motif(img: Image.Image, scale: float) -> None:
    """環状線とテールランプのモチーフを、画像中央に scale 倍で描く。"""
    size = img.width
    cx, cy = size / 2, size / 2
    r = size * 0.30 * scale
    w = size * 0.11 * scale

    # 環状線のにじみ（光）
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(glow).arc([cx - r, cy - r, cx + r, cy + r], start=-30, end=290, fill=(255, 150, 40, 160), width=int(w * 1.6))
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.03))
    img.alpha_composite(glow)

    d = ImageDraw.Draw(img)
    # 環状線（右下を少し切って、車が走り出す感じに）
    d.arc([cx - r, cy - r, cx + r, cy + r], start=-30, end=290, fill=(240, 162, 58, 255), width=int(w))
    # 白い車線（破線）
    rr = r - w / 2 + 2
    for k in range(18):
        a0 = math.radians(-30 + k * 18)
        a1 = a0 + math.radians(8)
        if math.degrees(a1) > 290:
            break
        d.arc([cx - rr + w / 2 - 2, cy - rr + w / 2 - 2, cx + rr - w / 2 + 2, cy + rr - w / 2 + 2],
              start=math.degrees(a0), end=math.degrees(a1), fill=(255, 255, 255, 230), width=max(2, int(w * 0.12)))
    # テールランプ（車の後ろ姿）
    car_w = size * 0.26 * scale
    car_h = size * 0.12 * scale
    top = cy + size * 0.02 * scale
    d.rounded_rectangle([cx - car_w / 2, top, cx + car_w / 2, top + car_h], radius=int(car_h * 0.3), fill=(28, 30, 40, 255))
    lamp_w = car_w * 0.3
    lamp_h = car_h * 0.28
    ly = top + car_h * 0.25
    for sx in (-1, 1):
        x0 = cx + sx * (car_w / 2 - lamp_w * 0.6) - lamp_w / 2
        d.rounded_rectangle([x0, ly, x0 + lamp_w, ly + lamp_h], radius=int(lamp_h * 0.4), fill=(255, 40, 40, 255))
    # 屋根
    d.rounded_rectangle([cx - car_w * 0.36, top - car_h * 0.55, cx + car_w * 0.36, top + 4], radius=int(car_h * 0.25), fill=(20, 22, 30, 255))


def draw(maskable: bool) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bg = draw_background()
    if maskable:
        img.paste(bg, (0, 0))
        scale = 0.78  # マスクで切られても大丈夫な範囲に収める
    else:
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
        img.paste(bg, (0, 0), mask)
        scale = 0.92
    draw_motif(img, scale)
    return img


def draw_splash(size: int = 2732) -> Image.Image:
    """スプラッシュ用。背景いっぱいに夜空、中央に小さめのモチーフ。"""
    img = draw_background(size)
    # モチーフは中央に収める（端末の縦横比で切られても残る範囲）
    draw_motif(img, 0.5)
    return img


def make_capacitor_assets(assets_dir: str) -> None:
    """@capacitor/assets の元画像（apps/client/assets/）を作る。"""
    os.makedirs(assets_dir, exist_ok=True)
    # icon.png: 角丸なし・全面背景（マスクは Android 側が付ける）
    draw(True).save(os.path.join(assets_dir, "icon.png"))
    # アダプティブアイコン用: 前景は透明背景でセーフゾーン（中央約66%）に収める
    foreground = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw_motif(foreground, 0.62)
    foreground.save(os.path.join(assets_dir, "icon-foreground.png"))
    draw_background().save(os.path.join(assets_dir, "icon-background.png"))
    splash = draw_splash()
    splash.save(os.path.join(assets_dir, "splash.png"))
    splash.save(os.path.join(assets_dir, "splash-dark.png"))
    print(f"Android 用の元画像を作りました → {assets_dir}")
    print("次に apps/client で `npx capacitor-assets generate --android` を実行してください")


def make_electron_icon(client_dir: str) -> None:
    """Windows 版（Electron）用のアイコン（build/icon.png と build/icon.ico）を作る。

    electron-builder の buildResources 既定フォルダ build/ に置く。
    角丸・透明背景の通常版を 1024x1024 の PNG で出し（build.win.icon 用。
    electron-builder が実行ファイル用に .ico へ変換する。512x512 以上が推奨）、
    あわせて複数サイズ入りの .ico も出す（build.nsis.*Icon 用。NSIS は
    PNG を受け付けず「invalid icon file」で失敗するため）。
    """
    build_dir = os.path.join(client_dir, "build")
    os.makedirs(build_dir, exist_ok=True)
    icon = draw(False)
    icon.save(os.path.join(build_dir, "icon.png"))
    icon.save(
        os.path.join(build_dir, "icon.ico"),
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"Windows（Electron）用のアイコンを作りました → {os.path.join(build_dir, 'icon.png')} / icon.ico")
    print("次にリポジトリのルートで `npm run electron:build` を実行してください")


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "apps/client/public/icons"
    os.makedirs(out, exist_ok=True)
    normal = draw(False)
    maskable = draw(True)
    for size, name in [(192, "icon-192.png"), (512, "icon-512.png")]:
        normal.resize((size, size), Image.LANCZOS).save(os.path.join(out, name))
    maskable.resize((512, 512), Image.LANCZOS).save(os.path.join(out, "maskable-512.png"))
    # iPhone のホーム画面用（角丸は iOS が付けるので四角いまま）
    maskable.resize((180, 180), Image.LANCZOS).convert("RGB").save(os.path.join(out, "apple-touch-icon.png"))
    print(f"アイコンを作りました → {out}")

    # apps/client/public/icons へ出したときは、Android 用の元画像と
    # Windows（Electron）用のアイコンも作る
    client_dir = os.path.normpath(os.path.join(out, "..", ".."))
    if os.path.exists(os.path.join(client_dir, "capacitor.config.ts")):
        make_capacitor_assets(os.path.join(client_dir, "assets"))
        make_electron_icon(client_dir)


if __name__ == "__main__":
    main()
