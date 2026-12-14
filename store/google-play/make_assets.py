"""Google Play 掲載用画像を作る。

使い方: python3 make_assets.py
タイトルが決まったら下の TITLE を書き換えて実行し直す（None にすると文字なし）。
入力: screenshots/raw/*.png（ゲーム画面 1920x1080）
出力: screenshots/plain/ … 文字なし（24bit PNG）
      screenshots/caption/ … キャプション付き（24bit PNG）
      feature-graphic.png / feature-graphic-notitle.png（1024x500, 24bit PNG）
"""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os

TITLE = 'Shutoko Drive'          # 仮タイトル。決まったらここを変える
TAGLINE = '東京の街を、自由に走れ。'

BOLD = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
REG = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
JP = 0  # ttc 内の Noto Sans CJK JP

# 使うスクショと順番・キャプション
SHOTS = [
    ('01_night_expressway', '夜の都市高速を、どこまでも', '本物の地図データで再現した東京の道'),
    ('03_tokyo_tower', '東京タワーを目指して', 'ランドマークも実際の場所に'),
    ('02_night_shinjuku', 'ネオンが灯る新宿の街', '店や看板が実際の位置に並ぶ'),
    ('04_sunset_skytree', '夕暮れのスカイツリー', '朝・昼・夕方・夜と時間が流れる'),
    ('05_rainbow_bridge', 'レインボーブリッジを渡って', '湾岸エリアまで走れる'),
    ('06_day_expressway', '街を流れる、たくさんの車', '信号・合流・渋滞まで再現した交通'),
    ('07_bike_ginza', 'バイクでも走れる', '車種・色・ナンバーを自由にカスタマイズ'),
]

def font(path, size):
    return ImageFont.truetype(path, size, index=JP)

def load(name):
    return Image.open(f'screenshots/raw/screenshot_{name}.png').convert('RGB')

def shadow_text(img, xy, text, f, fill=(255, 255, 255), blur=6, alpha=200):
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).text((xy[0] + 2, xy[1] + 3), text, font=f, fill=(0, 0, 0, alpha))
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    img.alpha_composite(layer)
    ImageDraw.Draw(img).text(xy, text, font=f, fill=fill)

def top_gradient(size, h, a0=190):
    w, H = size
    g = Image.new('L', (1, h))
    for y in range(h):
        g.putpixel((0, y), int(a0 * (1 - y / h) ** 1.6))
    mask = g.resize((w, h))
    layer = Image.new('RGBA', size, (0, 0, 0, 0))
    black = Image.new('RGBA', (w, h), (6, 10, 28, 255))
    layer.paste(black, (0, 0), mask)
    return layer

os.makedirs('screenshots/plain', exist_ok=True)
os.makedirs('screenshots/caption', exist_ok=True)

for i, (name, cap, sub) in enumerate(SHOTS, 1):
    im = load(name)
    short = name.split('_', 1)[1]
    im.save(f'screenshots/plain/{i:02d}_{short}.png')
    c = im.convert('RGBA')
    c.alpha_composite(top_gradient(c.size, 380, 225))
    shadow_text(c, (96, 64), cap, font(BOLD, 88))
    shadow_text(c, (100, 182), sub, font(BOLD, 42), fill=(255, 214, 150), blur=4, alpha=255)
    c.convert('RGB').save(f'screenshots/caption/{i:02d}_{short}.png')

# フィーチャーグラフィック（1024x500）。主役は中央、端には文字を置かない
def feature(title):
    src = load('03_tokyo_tower')            # 東京タワーの夜景
    W, H = 1024, 500
    s = W / src.width
    big = src.resize((W, round(src.height * s)), Image.LANCZOS)
    top = big.height - H - 8
    fg = big.crop((0, top, W, top + H)).convert('RGBA')
    # 左側を少し暗くして文字を読みやすく
    shade = Image.new('L', (W, 1))
    for x in range(W):
        shade.putpixel((x, 0), int(200 * max(0, 1 - x / 560) ** 1.2))
    layer = Image.new('RGBA', (W, H), (8, 12, 36, 255))
    layer.putalpha(shade.resize((W, H)))
    fg.alpha_composite(layer)
    if title:
        shadow_text(fg, (72, 150), title, font(BOLD, 58))
        shadow_text(fg, (75, 232), TAGLINE, font(BOLD, 30), fill=(255, 190, 90))
    return fg.convert('RGB')

feature(TITLE).save('feature-graphic.png')
feature(None).save('feature-graphic-notitle.png')
print('done')
