"""Google Play 掲載用画像を作る。

使い方: python3 make_assets.py（Pillow と Noto Sans CJK が必要）
入力: tablet/*.png（文字なしのゲーム画面 1920x1080。そのままタブレット用に使う）、icon-source.png（512x512）
出力: 下の OUT 一覧。文言を変えるときは SHOTS と FEATURE を書き換えて実行し直す
"""
import os
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

os.chdir(os.path.dirname(os.path.abspath(__file__)))
BLACK = '/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc'
BOLD = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
YELLOW = (255, 200, 0)  # 軽自動車のナンバープレートの黄色

# (元画像, 日本語の見出し, 補足, 英語の見出し, 補足)
SHOTS = [
    ('tower', '東京タワーへ、夜のドライブ', '本物の地図から作った東京と首都圏', 'Night drive to Tokyo Tower', 'A city built from actual map data'),
    ('touch', '街をまるごと、ドライブコースに', 'タッチ操作でかんたんに走れる', 'The whole city is your course', 'Simple touch controls'),
    ('c1', '高速も、下道も', '本物の道路網がそのままつながる', 'Expressways and back streets', 'One connected, real road network'),
    ('bike', '雨の銀座を、バイクで', '天気と時刻で街の表情が変わる', 'Ride through a rainy Ginza', 'Weather and time change the city'),
    ('sky', '夕暮れのスカイツリー', 'ランドマークも実際の場所に', 'Tokyo Skytree at sunset', 'Landmarks where they really are'),
    ('akiba', '軽自動車で、秋葉原へ', '車種も色もナンバーも選べる', 'Take a kei car to Akihabara', 'Choose your car, color and plate'),
    ('rainbow', '海沿いの道へ、足をのばす', 'レインボーブリッジも走れる', 'Head for the waterfront', 'Rainbow Bridge is on the way'),
]
FEATURE = {'ja-JP': '実在の街を、みんなで走る。', 'en-US': 'Drive the real streets of Tokyo'}


def font(path, size):
    return ImageFont.truetype(path, size, index=0)


def text(img, xy, s, f, fill, blur=8):
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).text((xy[0], xy[1] + 3), s, font=f, fill=(0, 0, 0, 230))
    img.alpha_composite(layer.filter(ImageFilter.GaussianBlur(blur)))
    ImageDraw.Draw(img).text(xy, s, font=f, fill=fill)


def shade(size, w, h, strength):
    """左上から w・h に向かって消えていく暗幕"""
    x = Image.new('L', (w, 1))
    x.putdata([int(255 * min(1, 1.6 * (1 - i / w))) for i in range(w)])
    y = Image.new('L', (1, h))
    y.putdata([int(255 * min(1, 1.6 * (1 - i / h))) for i in range(h)])
    m = ImageChops.multiply(x.resize((w, h)), y.resize((w, h))).point(lambda v: v * strength // 255)
    full = Image.new('L', size, 0)
    full.paste(m, (0, 0))
    layer = Image.new('RGBA', size, (6, 9, 22, 255))
    layer.putalpha(full)
    return layer


for lang in ('ja-JP', 'en-US'):
    os.makedirs(f'{lang}/phone', exist_ok=True)

for i, (name, ja, ja2, en, en2) in enumerate(SHOTS, 1):
    im = Image.open(f'tablet/{i:02d}_{name}.png').convert('RGB')
    for lang, cap, sub in (('ja-JP', ja, ja2), ('en-US', en, en2)):
        c = im.convert('RGBA')
        c.alpha_composite(shade(c.size, 1500, 330, 205))
        ImageDraw.Draw(c).rounded_rectangle((72, 62, 84, 206), 6, fill=YELLOW)
        text(c, (112, 42), cap, font(BLACK, 78), (255, 255, 255))
        text(c, (115, 155), sub, font(BOLD, 40), YELLOW, 5)
        c.convert('RGB').save(f'{lang}/phone/{i:02d}_{name}.png')

W, H = 1024, 500
base = Image.open('tablet/01_tower.png').convert('RGB').crop((0, 20, 1660, 830)).resize((W, H), Image.LANCZOS).convert('RGBA')
base.alpha_composite(shade((W, H), 560, 1400, 238))
for lang, tag in FEATURE.items():
    f = base.copy()
    text(f, (64, 140), 'Kei Drive', font(BLACK, 88), (255, 255, 255))
    ImageDraw.Draw(f).rounded_rectangle((68, 272, 148, 280), 4, fill=YELLOW)
    text(f, (66, 296), tag, font(BOLD, 28 if lang == 'ja-JP' else 24), (255, 255, 255), 5)
    f.convert('RGB').save(f'{lang}/feature-graphic.png')

Image.open('icon-source.png').convert('RGBA').save('icon-512.png')
print('done')
