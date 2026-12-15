/**
 * 首都高の JCT の標識（予告標識・本標識）の中身と絵。
 *
 * 見た目は実写に合わせてある:
 *   予告標識（分岐の 1km・500m・200m 手前）… 東海JCT 500m 手前の標識。横長の緑の板1枚で、
 *     真ん中に「上向きの矢印から斜めに分かれる矢印」、左右に行き先と路線番号の盾、下に「東海JCT500m」
 *   本標識（分岐の地点）… 竹橋JCT の標識。行き先ごとの緑の板2枚の間に、白地に緑の文字の JCT 名。
 *     矢印は2枚とも内側（分岐の側）に寄せる
 * どちらの板も、内側の白い縁取り線はない。
 *
 * 行き先は OSM にほとんど入っていないため、分岐点の位置ごとに JCT_SIGNS へ書いてある
 * （載っていない分岐は、分岐の先の路線名から作る）。
 */

/** 行き先1段ぶん */
export interface SignRow {
  /** 路線番号。E17 などの高速道路ナンバリングは角丸の枠、それ以外は首都高の盾で描く */
  refs: string[]
  ja: string
  en?: string
}

export interface JctSign {
  left: SignRow[]
  right: SignRow[]
}

/** 板の範囲（px） */
interface Rect {
  x0: number
  x1: number
  y0: number
  y1: number
}

export type SignArrow = 'up' | 'left' | 'right'

const GREEN = '#0a7a45'
const PLATE = '#f4f6f1'
const PLATE_INK = '#1d5c3a'

/** 行き先の英語 */
const EN: Record<string, string> = {
  羽田: 'Haneda', 銀座: 'Ginza', 箱崎: 'Hakozaki', 台場: 'Daiba', 有明: 'Ariake', 葛西: 'Kasai', 霞が関: 'Kasumigaseki',
  新宿: 'Shinjuku', 渋谷: 'Shibuya', 目黒: 'Meguro', 戸越: 'Togoshi', 上野: 'Ueno', 入谷: 'Iriya', 豊洲: 'Toyosu',
  晴海: 'Harumi', 神田橋: 'Kandabashi', 北池袋: 'Kita-ikebukuro', 東池袋: 'Higashi-ikebukuro', 高島平: 'Takashimadaira',
  大宮: 'Omiya', 王子南: 'Oji-minami', 四つ木: 'Yotsugi', 大井: 'Oi', 高井戸: 'Takaido', 川口: 'Kawaguchi', 江北: 'Kohoku',
  八潮: 'Yashio', 向島: 'Mukojima', 木場: 'Kiba', 一之江: 'Ichinoe', 千葉: 'Chiba', 練馬: 'Nerima', 和光: 'Wako', 三郷: 'Misato',
  空港中央: 'Haneda Airport', 大黒ふ頭: 'Daikoku futo', 横浜公園: 'Yokohama koen', 川崎浮島: 'Kawasaki-ukishima',
  東関東道: 'HIGASHI-KANTO EXP', 関越道: 'KAN-ETSU EXP', 東北道: 'TOHOKU EXP', 常磐道: 'JOBAN EXP', 中央道: 'CHUO EXP',
  東名: 'TOMEI EXP', 外環道: 'GAIKAN EXP', 京葉道路: 'KEIYO ROAD',
}

/** JCT 名の英語 */
const JCT_EN: Record<string, string> = {
  芝浦: 'Shibaura', 有明: 'Ariake', 浜崎橋: 'Hamazakibashi', 一ノ橋: 'Ichinohashi', 大井: 'Oi', 辰巳: 'Tatsumi', 葛西: 'Kasai',
  東海: 'Tokai', 板橋: 'Itabashi', 東雲: 'Shinonome', 熊野町: 'Kumanocho', 竹橋: 'Takebashi', 三宅坂: 'Miyakezaka',
  西新宿: 'Nishi-shinjuku', 江北: 'Kohoku', 小菅: 'Kosuge', 堀切: 'Horikiri', 大師: 'Daishi', 江戸橋: 'Edobashi', 大泉: 'Oizumi',
  箱崎: 'Hakozaki', 谷町: 'Tanimachi', 小松川: 'Komatsugawa', 大橋: 'Ohashi', 京葉: 'Keiyo', 両国: 'Ryogoku',
}

/**
 * 分岐点ごとの行き先 [x, z, 左の行き先, 右の行き先]。
 * 1段は「路線番号:地名」（番号は , 区切りで2つまで、なくてもよい）、段は ; 区切りで2段まで
 */
const JCT_SIGNS: [number, number, string, string][] = [
  // 都心環状線と、そこへ入る路線
  [-877, -1196, '5:北池袋;E17:関越道', 'C1:神田橋;6:箱崎'],
  [-873, -1780, 'C1:神田橋;6:箱崎', 'C1:霞が関;4:新宿'],
  [-123, -1273, 'C1:霞が関;E20:中央道', '5:北池袋;E17:関越道'],
  [-1648, -447, 'C1:霞が関;3:渋谷', '4:新宿;E20:中央道'],
  [-2000, 80, 'C1:神田橋;5:北池袋', 'C1:霞が関;1:羽田'],
  [-1275, 195, '4:新宿;E20:中央道', 'C1:神田橋;5:北池袋'],
  [-2026, 1266, 'C1:銀座;1:羽田', '3:渋谷;E1:東名'],
  [-2269, 2865, 'C1:霞が関;4:新宿', 'C1:銀座;1:羽田'],
  [-2023, 2670, '2:目黒;:戸越', 'C1:霞が関;4:新宿'],
  [-2354, 2379, 'C1:銀座;1:羽田', '2:目黒;:戸越'],
  [-461, 2953, 'C1:銀座;6:箱崎', '1:羽田;11:台場'],
  [-205, 2714, '1:羽田;11:台場', 'C1:霞が関;3:渋谷'],
  [-324, 3276, '11:台場;B:有明', '1:羽田;K1:横浜公園'],
  [1155, -513, '6:箱崎;1:上野', 'C1:銀座;1:羽田'],
  [1346, -310, 'C1:神田橋;5:北池袋', '6:箱崎;E6:常磐道'],
  [1383, -378, 'C1:神田橋;5:北池袋', '1:上野;:入谷'],
  [1650, -176, 'C1:銀座;1:羽田', 'C1:神田橋;5:北池袋'],
  // 箱崎・向島・小松川・深川
  [2241, -95, 'C1:銀座;5:北池袋', '6:向島;E6:常磐道'],
  [2374, -356, '9:木場;E51:東関東道', 'C1:銀座;1:羽田'],
  [2661, -630, ':箱崎', '9:木場;C1:銀座'],
  [2361, -365, '6:向島;E6:常磐道', 'C1:銀座'],
  [9260, -2176, 'C2:四つ木;E4:東北道', '7:箱崎;C1:銀座'],
  [8755, -2481, '7:一之江;E14:京葉道路', 'C2:葛西;E51:東関東道'],
  // 湾岸線・羽田線・台場線・晴海線
  [-398, 3440, '11:台場;B:有明', '1:羽田;K1:横浜公園'],
  [1320, 5779, '11:台場;C1:銀座', 'B:葛西;E51:東関東道'],
  [1723, 5095, 'B:葛西;E51:東関東道', 'B:空港中央;:大黒ふ頭'],
  [2451, 5048, '11:台場;C1:銀座', 'B:空港中央;:大黒ふ頭'],
  [-609, 7645, 'C2:渋谷;:新宿', 'B:空港中央;:大黒ふ頭'],
  [-870, 7811, 'B:葛西;E51:東関東道', 'B:空港中央;:大黒ふ頭'],
  [-645, 10398, '1,K1:横浜公園', 'B:空港中央;:大黒ふ頭'],
  [3786, 4198, '9:箱崎;C1:銀座', 'B:葛西;E51:東関東道'],
  [5343, 3713, '9:箱崎;C1:銀座', 'B:有明;:空港中央'],
  [8490, 3671, 'C2:四つ木;E4:東北道', 'B:有明;:空港中央'],
  [2673, 4878, '10:豊洲;:晴海', 'B:葛西;E51:東関東道'],
  [3650, 4274, '10:豊洲;:晴海', 'B:空港中央;:大黒ふ頭'],
  [2972, 4334, 'B:葛西;E51:東関東道', 'B:空港中央;:大黒ふ頭'],
  [-1912, 15864, 'K6:川崎浮島', '1:羽田;C1:銀座'],
  // 中央環状線・川口線・三郷線・池袋線・新宿線・渋谷線
  [-4904, -7535, '5:高島平;S5:大宮', 'C2:王子南;E4:東北道'],
  [-4368, -7760, 'C2:新宿;5:東池袋', 'S5:大宮;E17:関越道'],
  [-4906, -8328, 'C2:王子南;E4:東北道', '5:東池袋;C2:新宿'],
  [-4937, -7006, '5:東池袋;C1:銀座', 'C2:新宿;:渋谷'],
  [-60, -9906, 'C2:銀座;E51:東関東道', 'C2:東池袋;E20:中央道'],
  [-231, -9505, 'S1:川口;E4:東北道', 'C2:葛西;E6:常磐道'],
  [212, -9242, 'C2:東池袋;E20:中央道', 'S1:川口;E4:東北道'],
  [5015, -8275, '6:八潮;E6:常磐道', 'C2:葛西;6:箱崎'],
  [5284, -8014, 'C2:江北;E4:東北道', '6:八潮;E6:常磐道'],
  [5247, -8605, '6:箱崎;C2:葛西', 'C2:東池袋;E1:東名'],
  [5424, -7461, 'C2:葛西;E51:東関東道', '6:箱崎;C1:銀座'],
  [5247, -7067, 'C2:江北;E6:常磐道', 'C2:葛西;E51:東関東道'],
  [5693, -6847, '6:箱崎;C1:銀座', 'C2:江北;E6:常磐道'],
  [-6958, -140, 'C2:渋谷;:大井', '4:新宿;C1:霞が関'],
  [-7245, -1048, 'C2:渋谷;:大井', '4:高井戸;E20:中央道'],
  [-6761, 355, 'C2:東池袋;E17:関越道', '4:高井戸;E20:中央道'],
  [-7051, 3192, '3:渋谷;C1:霞が関', 'C2:新宿;:大井'],
  [-6576, 2827, 'C2:大井;B:空港中央', '3:渋谷;C1:霞が関'],
  [-6504, 3269, '3:渋谷;C1:霞が関', 'C2:新宿;5:東池袋'],
  // 首都高の外
  [-15307, -9191, 'C3:外環道;:和光', 'E17:練馬'],
  [14190, -3479, 'C3:外環道;:三郷', 'E14:千葉'],
]

const parse = (s: string): SignRow[] =>
  s.split(';').map((row) => {
    const i = row.indexOf(':')
    const ja = row.slice(i + 1)
    return { refs: row.slice(0, i).split(',').filter(Boolean), ja, en: EN[ja] }
  })

/** 分岐点 (x, z) の標識の中身（表になければ null） */
export function jctSignAt(x: number, z: number): JctSign | null {
  let best: (typeof JCT_SIGNS)[number] | null = null
  let bestD = 45
  for (const r of JCT_SIGNS) {
    const d = Math.hypot(r[0] - x, r[1] - z)
    if (d < bestD) {
      bestD = d
      best = r
    }
  }
  return best && { left: parse(best[2]), right: parse(best[3]) }
}

/** 「竹橋ジャンクション」→ { ja: 竹橋, en: Takebashi } */
export function jctName(name: string): { ja: string; en?: string } {
  const ja = name.replace(/(IC\/JCT|ジャンクション|JCT)$/, '').trim()
  return { ja, en: JCT_EN[ja] }
}

// ---------------------------------------------------------------
// 絵
// ---------------------------------------------------------------
type Ctx = CanvasRenderingContext2D

const fontJa = (px: number) => `600 ${px}px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", "Noto Sans CJK JP", system-ui, sans-serif`
/** 英字・数字。実写の、少し幅の狭いヒューマニスト系の書体に寄せる */
const fontLa = (px: number) => `bold ${px}px "Noto Sans", "Segoe UI", "Roboto Condensed", "Roboto", "Helvetica Neue", Arial, sans-serif`
/** 英字の横幅の倍率（実写は長体） */
const LA = 0.86

/** 左端 x・縦の中心 y に、幅 maxW に収めて文字を書く。戻り値は書いた幅 */
function put(ctx: Ctx, text: string, x: number, y: number, font: string, sx: number, maxW: number): number {
  ctx.font = font
  const w = ctx.measureText(text).width * sx
  const k = w > maxW ? maxW / w : 1
  ctx.save()
  ctx.translate(x, y)
  // まず横だけ縮め、0.78 倍より狭くなるなら縦も縮める
  ctx.scale(sx * k, k < 0.78 ? k / 0.78 : 1)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, 0)
  ctx.restore()
  return w * k
}

const isNumbering = (ref: string) => /^(E\d|C[3-9]|CA)/.test(ref)

/** 首都高の路線番号の盾（中心 x, y、高さ h）。都心環状線・中央環状線は環状の矢印を付ける */
function drawShield(ctx: Ctx, ref: string, x: number, y: number, h: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.strokeStyle = ctx.fillStyle = '#ffffff'
  ctx.lineWidth = h * 0.075
  ctx.lineJoin = 'round'
  if (/^C[12]$/.test(ref)) {
    // 輪の左上が切れていて、時計回りの矢じりが付く
    const r = h * 0.46
    const a0 = Math.PI * 1.17, a1 = Math.PI * 2.83
    ctx.beginPath()
    ctx.arc(0, 0, r, a0, a1)
    ctx.stroke()
    const ex = Math.cos(a0) * r, ey = Math.sin(a0) * r
    ctx.beginPath()
    ctx.moveTo(ex - h * 0.15, ey - h * 0.03)
    ctx.lineTo(ex + h * 0.15, ey + h * 0.03)
    ctx.lineTo(ex - h * 0.03, ey + h * 0.2)
    ctx.closePath()
    ctx.fill()
    text(h * 0.52, h * 0.66)
  } else {
    const w = h * 1.1
    ctx.beginPath()
    ctx.moveTo(-w / 2, -h * 0.42)
    ctx.quadraticCurveTo(0, -h * 0.56, w / 2, -h * 0.42)
    ctx.lineTo(w / 2, h * 0.08)
    ctx.bezierCurveTo(w / 2, h * 0.36, w * 0.2, h * 0.46, 0, h * 0.54)
    ctx.bezierCurveTo(-w * 0.2, h * 0.46, -w / 2, h * 0.36, -w / 2, h * 0.08)
    ctx.closePath()
    ctx.stroke()
    text(ref.length > 1 ? h * 0.6 : h * 0.72, w * 0.78)
  }
  ctx.restore()
  function text(px: number, maxW: number) {
    ctx.font = fontLa(px)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const k = Math.min(0.95, maxW / ctx.measureText(ref).width)
    ctx.scale(k, 1)
    ctx.fillText(ref, 0, h * 0.02)
  }
}

/** 高速道路ナンバリング（E17 など）の角丸の枠。左端 x・縦の中心 y・高さ h。戻り値は幅 */
function drawNumbering(ctx: Ctx, ref: string, x: number, y: number, h: number): number {
  ctx.font = fontLa(h * 0.82)
  const tw = ctx.measureText(ref).width * LA
  const w = tw + h * 0.5
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = h * 0.08
  ctx.beginPath()
  ctx.roundRect(x, y - h / 2, w, h, h * 0.2)
  ctx.stroke()
  put(ctx, ref, x + h * 0.25, y + h * 0.04, fontLa(h * 0.82), LA, tw)
  return w
}

/** (x0, y0) から (x1, y1) へ向かう白い矢印（線の太さ t） */
function drawArrow(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, t: number): void {
  const a = Math.atan2(y1 - y0, x1 - x0)
  const len = Math.hypot(x1 - x0, y1 - y0)
  const head = t * 2.5, half = t * 1.45
  ctx.save()
  ctx.translate(x0, y0)
  ctx.rotate(a)
  ctx.beginPath()
  ctx.moveTo(0, -t / 2)
  ctx.lineTo(len - head * 0.8, -t / 2)
  ctx.lineTo(len - head, -half)
  ctx.lineTo(len, 0)
  ctx.lineTo(len - head, half)
  ctx.lineTo(len - head * 0.8, t / 2)
  ctx.lineTo(0, t / 2)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function board(ctx: Ctx, x: number, y: number, w: number, h: number, fill: string, edge?: string): Rect {
  ctx.fillStyle = fill
  ctx.fillRect(x, y, w, h)
  if (edge) {
    ctx.strokeStyle = edge
    ctx.lineWidth = h * 0.022
    ctx.strokeRect(x + h * 0.04, y + h * 0.04, w - h * 0.08, h - h * 0.08)
  }
  return { x0: x, x1: x + w, y0: y, y1: y + h }
}

/** 予告標識。板の高さ u に対して横 3.2 倍の板1枚を、入る大きさで真ん中に描く */
export function drawJctAdvance(
  ctx: Ctx, left: SignRow[], right: SignRow[], arrows: [SignArrow, SignArrow], name: string, dist: string, W: number, H: number,
): Rect[] {
  const M = 4
  const u = Math.min(H - M * 2, (W - M * 2) / 3.2)
  const bw = u * 3.2
  const x = (W - bw) / 2
  const y = (H - u) / 2
  const rect = board(ctx, x, y, bw, u, GREEN)
  // 右へ分かれる矢印があるときは、右の盾と重ならないよう右側を空ける
  const toRight = arrows.includes('right'), toLeft = arrows.includes('left')
  const cx = x + bw * (toRight ? (toLeft ? 0.5 : 0.47) : 0.53)
  const X = (v: number) => x + v * u
  const Y = (v: number) => y + v * u
  ctx.fillStyle = '#ffffff'
  // ---- 矢印（直進の縦線から分かれる。両方とも曲がる分岐は二股） ----
  const t = u * 0.062
  const fork = Y(0.6)
  const branch = (dir: SignArrow) => {
    const d = dir === 'left' ? -1 : 1
    if (dir === 'up') drawArrow(ctx, cx, Y(0.78), cx, Y(0.12), t)
    else drawArrow(ctx, cx + d * t * 0.35, fork - t * 0.35, cx + d * u * 0.33, Y(0.25), t)
  }
  if (arrows.includes('up')) {
    for (const a of arrows) branch(a)
  } else {
    ctx.fillRect(cx - t / 2, fork - t * 0.6, t, Y(0.78) - fork + t * 0.6)
    for (const a of arrows) branch(a)
  }
  // ---- 左右の行き先 ----
  const side = (rows: SignRow[], tx0: number, tx1: number, sx: number) => {
    const shields = rows.flatMap((r) => r.refs.filter((f) => !isNumbering(f))).filter((f, i, a) => a.indexOf(f) === i)
    shields.slice(0, 2).forEach((f, i) => drawShield(ctx, f, sx, Y(i ? 0.63 : 0.25), u * (i ? 0.27 : 0.33)))
    rows.slice(0, 2).forEach((r, i) => {
      ctx.fillStyle = '#ffffff'
      const top = i ? 0.4 : 0
      let tx = tx0
      const num = r.refs.find(isNumbering)
      if (num) tx += drawNumbering(ctx, num, tx, Y(0.17 + top), u * 0.17) + u * 0.04
      ctx.fillStyle = '#ffffff'
      put(ctx, r.ja, tx, Y(0.17 + top), fontJa(u * 0.2), 1, tx1 - tx)
      if (!r.en) return
      // 1段だけの行き先で英語が長いときは、実写のように2行に分ける
      ctx.font = fontLa(u * 0.155)
      const words = r.en.split(' ')
      if (rows.length === 1 && words.length > 1 && ctx.measureText(r.en).width * LA > tx1 - tx0) {
        words.slice(0, 2).forEach((w, k) => put(ctx, w, tx0, Y(0.36 + k * 0.17), fontLa(u * 0.165), LA, tx1 - tx0))
      } else put(ctx, r.en, tx0, Y(0.35 + top), fontLa(u * (/^[^a-z]+$/.test(r.en) ? 0.12 : 0.155)), LA, tx1 - tx0)
    })
  }
  const lg = toLeft ? 0.58 : 0.34, rg = toRight ? 0.58 : 0.34
  side(left, X(0.1), cx - u * (lg + 0.23), cx - u * lg)
  side(right, cx + u * (rg + 0.23), x + bw - u * 0.07, cx + u * rg)
  // ---- 下の「東海JCT500m」（漢字は少し小さい） ----
  const jp = u * 0.16, lp = u * 0.19
  ctx.font = fontJa(jp)
  const jw = ctx.measureText(name).width
  ctx.font = fontLa(lp)
  const tail = `JCT${dist}`
  const lw = ctx.measureText(tail).width * LA
  const bx = cx - (jw + lw) / 2 - u * 0.06
  ctx.fillStyle = '#ffffff'
  put(ctx, name, bx, Y(0.905), fontJa(jp), 1, jw)
  put(ctx, tail, bx + jw + u * 0.01, Y(0.895), fontLa(lp), LA, lw)
  return [rect]
}

/** 本標識。緑の板2枚と、その間の白い JCT 名の板（緑の板より背が低く、上端をそろえる） */
export function drawJctMain(
  ctx: Ctx, left: SignRow[], right: SignRow[], arrows: [SignArrow, SignArrow], name: string, nameEn: string | undefined, W: number, H: number,
): Rect[] {
  const M = 4
  const G = 1.82, P = 0.8, S = 0.07
  const total = G * 2 + P + S * 2
  const u = Math.min(H - M * 2, (W - M * 2) / total)
  const x = (W - u * total) / 2
  const y = (H - u) / 2
  const rects: Rect[] = []
  // ---- 緑の板 ----
  const green = (bx: number, rows: SignRow[], dir: SignArrow, isLeft: boolean) => {
    rects.push(board(ctx, bx, y, u * G, u, GREEN))
    ctx.fillStyle = '#ffffff'
    // 矢印は内側に寄せる（左の板は右端、右の板は左端）
    const ax = bx + u * (isLeft ? G - 0.25 : 0.24)
    const t = u * 0.075
    if (dir === 'up') drawArrow(ctx, ax, y + u * 0.86, ax, y + u * 0.14, t)
    else {
      const d = dir === 'left' ? -1 : 1
      drawArrow(ctx, ax - d * u * 0.15, y + u * 0.84, ax + d * u * 0.16, y + u * 0.16, t)
    }
    const two = rows.length > 1
    rows.slice(0, 2).forEach((r, i) => {
      ctx.fillStyle = '#ffffff'
      const cy = two ? (i ? 0.62 : 0.2) : 0.36
      const jaPx = u * (i ? 0.19 : 0.21)
      const num = r.refs.find(isNumbering)
      const shields = r.refs.filter((f) => !isNumbering(f)).slice(0, 2)
      if (isLeft) {
        // 左の板: 地名 → 盾 → 矢印
        const sx = bx + u * (dir === 'up' ? 1.2 : 1.1)
        let tx = bx + u * 0.09
        const end = shields.length ? sx - u * 0.21 : bx + u * 1.3
        if (num) tx += drawNumbering(ctx, num, tx, y + u * (cy + 0.06), u * 0.24) + u * 0.05
        ctx.fillStyle = '#ffffff'
        put(ctx, r.ja, tx, y + u * cy, fontJa(jaPx), 1, end - tx)
        if (r.en) put(ctx, r.en, tx, y + u * (cy + 0.2), fontLa(u * (num ? 0.115 : 0.15)), LA, end - tx)
        shields.forEach((f, k) =>
          drawShield(ctx, f, sx, y + u * (two ? cy + 0.08 : shields.length > 1 ? 0.28 + k * 0.4 : cy + 0.08), u * (i || k ? 0.28 : 0.34)))
      } else {
        // 右の板: 矢印 → 盾 → 地名
        const shift = dir === 'up' ? 0 : 0.09
        const sx = bx + u * (0.63 + shift)
        let tx = bx + u * (0.87 + shift)
        const end = bx + u * (G - 0.06)
        if (num) {
          tx = bx + u * (0.46 + shift)
          tx += drawNumbering(ctx, num, tx, y + u * (cy + 0.06), u * 0.24) + u * 0.05
        }
        ctx.fillStyle = '#ffffff'
        put(ctx, r.ja, tx, y + u * cy, fontJa(jaPx), 1, end - tx)
        if (r.en) put(ctx, r.en, tx, y + u * (cy + 0.2), fontLa(u * (num ? 0.115 : 0.15)), LA, end - tx)
        shields.forEach((f, k) =>
          drawShield(ctx, f, sx, y + u * (two ? cy + 0.08 : shields.length > 1 ? 0.28 + k * 0.4 : cy + 0.08), u * (i || k ? 0.27 : 0.33)))
      }
    })
  }
  green(x, left, arrows[0], true)
  green(x + u * (G + P + S * 2), right, arrows[1], false)
  // ---- 白い JCT 名の板 ----
  const px = x + u * (G + S), ph = u * 0.66, pw = u * P
  rects.splice(1, 0, board(ctx, px, y, pw, ph, PLATE, PLATE_INK))
  ctx.fillStyle = PLATE_INK
  const lines = [
    { t: name, f: fontJa(u * 0.19), k: 1 },
    ...(nameEn ? [{ t: nameEn, f: fontLa(u * 0.16), k: LA }] : []),
    { t: 'JCT', f: fontLa(u * 0.16), k: LA },
  ]
  lines.forEach((l, i) => {
    ctx.font = l.f
    const max = pw - u * 0.12
    const w = Math.min(max, ctx.measureText(l.t).width * l.k)
    put(ctx, l.t, px + (pw - w) / 2, y + ph * (lines.length === 3 ? [0.23, 0.53, 0.79][i] : [0.33, 0.69][i]), l.f, l.k, max)
  })
  return rects
}
