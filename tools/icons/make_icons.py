#!/usr/bin/env python3
"""
アプリのアイコン（PWA・ファビコン用）を作るスクリプト。画像ソフトは使わず、図形だけで描く。

使い方:
  pip install pillow
  python tools/icons/make_icons.py apps/client/public/icons

デザイン: 夜空の色の背景に、オレンジの環状線（C1）と白い車線、中央に赤いテールランプ
"""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

S = 1024  # 大きく描いてから縮小する（ふちがきれいになる）


def draw(maskable: bool) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bg = Image.new("RGBA", (S, S))
    d = ImageDraw.Draw(bg)
    # 縦のグラデーション（上が紺、下がほぼ黒）
    for y in range(S):
        t = y / S
        c = (int(18 * (1 - t) + 5 * t), int(26 * (1 - t) + 7 * t), int(58 * (1 - t) + 15 * t), 255)
        d.line([(0, y), (S, y)], fill=c)
    if maskable:
        img.paste(bg, (0, 0))
        scale = 0.78  # マスクで切られても大丈夫な範囲に収める
    else:
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
        img.paste(bg, (0, 0), mask)
        scale = 0.92

    cx, cy = S / 2, S / 2
    r = S * 0.30 * scale
    w = S * 0.11 * scale

    # 環状線のにじみ（光）
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(glow).arc([cx - r, cy - r, cx + r, cy + r], start=-30, end=290, fill=(255, 150, 40, 160), width=int(w * 1.6))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.03))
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
    car_w = S * 0.26 * scale
    car_h = S * 0.12 * scale
    top = cy + S * 0.02 * scale
    d.rounded_rectangle([cx - car_w / 2, top, cx + car_w / 2, top + car_h], radius=int(car_h * 0.3), fill=(28, 30, 40, 255))
    lamp_w = car_w * 0.3
    lamp_h = car_h * 0.28
    ly = top + car_h * 0.25
    for sx in (-1, 1):
        x0 = cx + sx * (car_w / 2 - lamp_w * 0.6) - lamp_w / 2
        d.rounded_rectangle([x0, ly, x0 + lamp_w, ly + lamp_h], radius=int(lamp_h * 0.4), fill=(255, 40, 40, 255))
    # 屋根
    d.rounded_rectangle([cx - car_w * 0.36, top - car_h * 0.55, cx + car_w * 0.36, top + 4], radius=int(car_h * 0.25), fill=(20, 22, 30, 255))
    return img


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


if __name__ == "__main__":
    main()
