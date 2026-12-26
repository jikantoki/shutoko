/**
 * 画像ファイルを使わず、Canvas に描いてテクスチャを作る。
 * （アスファルト、車線、コンクリート、街灯の光だまり）
 */
import * as THREE from 'three'
import { LANE_WIDTH, sidewalkWidth, type Edge } from '@shutoko/shared'
import { cachedPbrSet } from '../assets/loader.ts'
import { currentTextureScale, setTextureScaleValue } from './textureMemory.ts'
import { OVERPASS_CENTER_LINE, overpassCenterLineOrange } from './overpass.ts'
import { SIDEWALK_UV, type SidewalkPaving } from './sidewalkPaving.ts'

/** テクスチャ1枚が道路の何m分か（長さ方向） */
export const ROAD_TEX_LENGTH = 20

/**
 * 生成テクスチャの解像度倍率（画質プリセットの textureScale）。
 * 親（Game.ts）が起動時に setTextureScale(quality.textureScale) を呼ぶ。
 * 値が変わったら、このモジュールのキャッシュを全部破棄する。以前は
 * キーに倍率が入っていないため、画質を変えて再入場（同一ページで
 * Game を作り直す）しても前画質の解像度の絵が返り続け、CPU 側の
 * Canvas と GPU 側の確保も前画質のまま残っていた。同じ値の再設定
 * （同じ画質での再入場）では破棄しないので、再生成は走らない。
 * 破棄は dispose（GPU 解放）だけで Canvas は消さない。古いマテリアルが
 * まだ参照していれば、three.js が Canvas から再転送して描ける。
 */
export function setTextureScale(scale: number): void {
  const before = currentTextureScale()
  setTextureScaleValue(scale)
  if (currentTextureScale() !== before) resetTextureCaches()
}
const TS = () => currentTextureScale()

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')!]
}

/** 決定的な乱数（同じキーなら毎回同じ絵。起動のたびに路面が変わらない） */
function seededRng(seedText: string): () => number {
  let s = 2166136261
  for (let i = 0; i < seedText.length; i++) s = Math.imul(s ^ seedText.charCodeAt(i), 16777619)
  s = s >>> 0 || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 小さな粒々（アスファルトやコンクリートのざらつき） */
function noise(
  ctx: CanvasRenderingContext2D, w: number, h: number, base: number, amount: number, count: number,
  rnd: () => number = Math.random,
) {
  ctx.fillStyle = `rgb(${base},${base},${base + 2})`
  ctx.fillRect(0, 0, w, h)
  for (let i = 0; i < count; i++) {
    const v = base + (rnd() - 0.5) * amount
    ctx.fillStyle = `rgba(${v},${v},${v},0.6)`
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2)
  }
}

function finish(c: HTMLCanvasElement, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  // 最高画質（textureScale 2）だけ異方性16倍。斜めに見た路面・白線・看板の
  // 解像感が上がる。低・中・高は8倍のままで性能目標に影響しない
  t.anisotropy = TS() >= 2 ? 16 : 8
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}

const roadCache = new Map<string, THREE.CanvasTexture>()

/** 道路の見た目のグループ（m = 首都高、g = 国道・都道、t = 区道の幹線、r = 生活道路、s = 施設内の道） */
function group(e: Edge): string {
  if (e.kind === 'motorway') return 'm'
  if (e.kind === 'tertiary') return 't'
  if (e.kind === 'residential') return 'r'
  if (e.kind === 'service') return 's'
  return 'g'
}

/** 車線の幅（build-network.ts の幅の決め方と合わせる） */
/** 車線の幅（build-network.ts の幅の決め方と合わせる） */
function laneWidth(e: Edge): number {
  const g = group(e)
  return g === 'm' ? LANE_WIDTH : g === 'g' ? 3.25 : 3.0
}

/**
 * 路面の両側に描く歩道の幅（m）。路面ジオメトリもこの分だけ広げる（RoadBuilder）。
 * 首都高・橋・トンネル・施設内の道には歩道を付けない。
 * 幹線は縁石つきの立体歩道も別に作る（RoadBuilder の curb）。
 */
// 歩道の幅は交差点の形（@shutoko/shared の junctions.ts）でも使うので、共通のものを使う
export { sidewalkWidth }

/** 道路の種類ごとのテクスチャのキー */
export function roadTextureKey(e: Edge): string {
  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  const walk = sidewalkWidth(e) > 0 ? 'w' : ''
  // 一般道オーバーパスは中央線がオレンジ色の実線（overpass.ts）なので絵を分ける
  const over = overpassCenterLineOrange(e) ? 'o' : ''
  return `${group(e)}${e.link ? 'l' : ''}${walk}${over}_${perDir}_${e.oneway ? 1 : 2}_${Math.round(e.width * 2)}`
}

/**
 * 路面テクスチャ（横 = 道路の幅＋両側の歩道、縦 = ROAD_TEX_LENGTH m）。
 * 骨材の粒・補修跡（タール継ぎ目つき）・ひび割れ（亀甲含む）・油染み・
 * 白線のかすれ・マンホール・側溝の排水溝・歩道タイルと点字ブロックまで描き込む。
 */
export function roadTexture(e: Edge): THREE.CanvasTexture {
  const key = roadTextureKey(e)
  const cached = roadCache.get(key)
  if (cached) return cached

  const rnd = seededRng(key)
  const W = Math.round(256 * TS())
  const H = Math.round(512 * TS())
  const [c, ctx] = canvas(W, H)
  const g = group(e)
  const walk = sidewalkWidth(e)
  const totalW = e.width + walk * 2
  /** 道路の左端から xm m の位置のピクセル */
  const px = (xm: number) => ((walk + xm) / totalW) * W
  const pxm = W / totalW // 1m あたりのピクセル（横）
  const pym = H / ROAD_TEX_LENGTH // 1m あたりのピクセル（縦）
  // 細い道は少し明るく古いアスファルト
  const base = g === 'r' || g === 's' ? 62 : 54
  noise(ctx, W, H, base, 16, Math.round(6000 * TS() * TS()), rnd)

  // 骨材の粒感（明るい石・茶色い石・暗い石を混ぜる。近づくと粒が見える）
  const stoneCols = ['rgba(150,148,140,', 'rgba(128,116,100,', 'rgba(96,98,104,', 'rgba(34,34,38,']
  for (let i = 0; i < 5200 * TS() * TS(); i++) {
    ctx.fillStyle = `${stoneCols[Math.floor(rnd() * stoneCols.length)]}${0.25 + rnd() * 0.5})`
    const s = (0.8 + rnd() * 1.9) * TS()
    ctx.fillRect(rnd() * W, rnd() * H, s, s * (0.6 + rnd() * 0.7))
  }
  // 舗装の色むら（大きなまだら）。20mタイルの上下端で切り取られて
  // 継ぎ目で途切れないよう、上下にも同じ絵を描く（乱数の消費順は変えない）
  for (let i = 0; i < 22; i++) {
    const x = rnd() * W
    const y = rnd() * H
    const r = (30 + rnd() * 90) * TS()
    const dark = rnd() < 0.6
    for (const dy of [-H, 0, H]) {
      const grad = ctx.createRadialGradient(x, y + dy, 0, x, y + dy, r)
      grad.addColorStop(0, dark ? 'rgba(16,16,18,0.16)' : 'rgba(120,120,118,0.10)')
      grad.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x, y + dy, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  // 補修跡（四角い継ぎはぎ。目立つ要素を20mごとに繰り返さないため基底では2個だけにし、
  // 残りは RoadBuilder が37m周期のデカールで疎に置く。上下端でも切れない）
  for (let i = 0; i < 2; i++) {
    const x = px(rnd() * Math.max(e.width - 2, 1))
    const y = rnd() * H
    const w = (0.8 + rnd() * 2.4) * pxm
    const h = (1.2 + rnd() * 4.5) * pym
    const fill = `rgba(${20 + rnd() * 14},${20 + rnd() * 14},${23 + rnd() * 14},${0.35 + rnd() * 0.3})`
    const drips: [number, number][] = []
    for (let j = 0; j < 4; j++) drips.push([x + rnd() * w, (0.1 + rnd() * 0.35) * pym])
    for (const dy of [-H, 0, H]) {
      ctx.fillStyle = fill
      ctx.fillRect(x, y + dy, w, h)
      ctx.strokeStyle = 'rgba(10,10,12,0.75)'
      ctx.lineWidth = Math.max(1.5, 0.05 * pxm)
      ctx.strokeRect(x, y + dy, w, h)
      // 継ぎ目からはみ出したタールの垂れ
      ctx.fillStyle = 'rgba(12,12,14,0.5)'
      for (const [dx, dh] of drips) ctx.fillRect(dx, y + dy + h, 2 * TS(), dh)
    }
  }
  // 縦方向の掘削跡（埋設管の溝を埋め戻した帯。両側に継ぎ目）
  if (g !== 'm' && rnd() < 0.8) {
    const x = px(0.6 + rnd() * Math.max(e.width - 1.8, 0.5))
    const w = (0.55 + rnd() * 0.5) * pxm
    ctx.fillStyle = 'rgba(24,24,27,0.4)'
    ctx.fillRect(x, 0, w, H)
    ctx.fillStyle = 'rgba(10,10,12,0.8)'
    ctx.fillRect(x - 1, 0, 2.5 * TS(), H)
    ctx.fillRect(x + w - 1, 0, 2.5 * TS(), H)
  }
  // 油染み（車線の真ん中あたりに縦長に。周期が読めないよう基底では3個だけ。上下端でも切れない）
  for (let i = 0; i < 3; i++) {
    const x = px(rnd() * e.width)
    const y = rnd() * H
    const r = (0.35 + rnd() * 0.9) * pxm
    const stretch = 1.8 + rnd() * 1.6
    for (const dy of [-H, 0, H]) {
      ctx.save()
      ctx.translate(x, y + dy)
      ctx.scale(1, stretch)
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r)
      grad.addColorStop(0, 'rgba(10,10,12,0.34)')
      grad.addColorStop(0.65, 'rgba(12,12,14,0.16)')
      grad.addColorStop(1, 'rgba(12,12,14,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }
  }
  // ひび割れ（枝分かれするものと、亀甲状に割れた一画）
  const crack = (x0: number, y0: number, steps: number, drift: number) => {
    let x = x0
    let y = y0
    ctx.beginPath()
    ctx.moveTo(x, y)
    for (let j = 0; j < steps; j++) {
      x += (rnd() - 0.5) * drift
      y += (0.25 + rnd() * 0.6) * pym
      ctx.lineTo(x, y)
      if (rnd() < 0.3) {
        // 枝
        ctx.moveTo(x, y)
        ctx.lineTo(x + (rnd() - 0.5) * 1.4 * pxm, y + (0.3 + rnd() * 0.7) * pym)
        ctx.moveTo(x, y)
      }
    }
    ctx.stroke()
  }
  ctx.strokeStyle = 'rgba(18,18,20,0.55)'
  ctx.lineWidth = Math.max(1, TS())
  for (let i = 0; i < 7; i++) crack(px(rnd() * e.width), rnd() * H * 0.7, 5 + Math.floor(rnd() * 6), 0.7 * pxm)
  if (rnd() < 0.65) {
    const cx = px(0.8 + rnd() * Math.max(e.width - 1.6, 0.5))
    const cy = rnd() * H
    ctx.strokeStyle = 'rgba(20,20,22,0.45)'
    for (let i = 0; i < 16; i++) {
      const a = rnd() * Math.PI * 2
      const r0 = rnd() * 0.5 * pxm
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 1.6)
      ctx.lineTo(cx + Math.cos(a + 0.7) * (r0 + 0.45 * pxm), cy + Math.sin(a + 0.7) * (r0 + 0.45 * pxm) * 1.6)
      ctx.stroke()
    }
  }
  // 舗装の切り替えは、硬い横線を20mごとに繰り返すと周期が読めるため、
  // 基底テクスチャでは色の違いだけを薄く残す（実物の継ぎ目は伸縮継手として
  // RoadBuilder が橋脚周期で立体的に置く）
  if (rnd() < 0.7) {
    const y = rnd() * H
    ctx.fillStyle = `rgba(${rnd() < 0.5 ? '14,14,16' : '110,110,108'},0.07)`
    ctx.fillRect(px(0), y, px(e.width) - px(0), H - y)
  }

  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  const motorway = g === 'm'
  const width = e.width
  const laneW = laneWidth(e)
  const lineW = Math.max(2, 0.15 * pxm)
  /** かすれを入れる白線の位置（ピクセル） */
  const lineXs: number[] = []

  const solid = (xm: number, color = '#e9e9e2') => {
    ctx.fillStyle = color
    ctx.fillRect(px(xm) - lineW / 2, 0, lineW, H)
    lineXs.push(px(xm))
  }
  const dashed = (xm: number, line: number, gap: number) => {
    ctx.fillStyle = '#e4e4dc'
    const period = line + gap
    for (let y = 0; y < ROAD_TEX_LENGTH; y += period) {
      ctx.fillRect(px(xm) - lineW / 2, (y / ROAD_TEX_LENGTH) * H, lineW, (line / ROAD_TEX_LENGTH) * H)
    }
    lineXs.push(px(xm))
  }

  // 生活道路（センターラインなし）: 端に細い白線だけ。施設内の道は線なし
  const narrow = (g === 'r' || g === 's') && e.lanes <= 1
  if (narrow) {
    if (g === 'r' && width >= 4.5) {
      solid(0.45)
      solid(width - 0.45)
    }
  } else if (e.oneway) {
    const lanesTotal = e.lanes * laneW
    const left = (width - lanesTotal) / 2
    solid(left)
    solid(left + lanesTotal)
    for (let i = 1; i < e.lanes; i++) {
      if (motorway) dashed(left + i * laneW, 8, 12)
      else dashed(left + i * laneW, 5, 5)
    }
  } else {
    const lanesTotal = perDir * 2 * laneW
    const left = (width - lanesTotal) / 2
    solid(left)
    solid(left + lanesTotal)
    // 中央線は片側2車線以上で黄色、一般道オーバーパスでは片側1車線でも
    // オレンジ色の実線（実写リファレンス。overpass.ts）
    solid(width / 2, overpassCenterLineOrange(e) ? OVERPASS_CENTER_LINE : perDir >= 2 ? '#e8b23a' : '#e9e9e2')
    for (let i = 1; i < perDir; i++) {
      dashed(left + i * laneW, 5, 5)
      dashed(width - left - i * laneW, 5, 5)
    }
  }
  // タイヤの跡（車輪が通る2本の帯を、縁がぼけるグラデーションで暗く磨く。
  // 四角い帯だと高速で縞に見えるため、中心ほど濃く両側へ薄れる形にする）
  const lanes = e.oneway ? e.lanes : perDir * 2
  const left0 = (width - lanes * laneW) / 2
  for (let i = 0; i < lanes; i++) {
    const cx = left0 + (i + 0.5) * laneW
    for (const off of [-0.75, 0.75]) {
      const x0 = px(cx + off - 0.42)
      const wBand = 0.84 * pxm
      const grad = ctx.createLinearGradient(x0, 0, x0 + wBand, 0)
      grad.addColorStop(0, 'rgba(8,8,10,0)')
      grad.addColorStop(0.5, 'rgba(8,8,10,0.20)')
      grad.addColorStop(1, 'rgba(8,8,10,0)')
      ctx.fillStyle = grad
      ctx.fillRect(x0, 0, wBand, H)
    }
    // 車線中央の油・ゴム粉の薄い汚れ
    const grad = ctx.createLinearGradient(px(cx - 0.5), 0, px(cx + 0.5), 0)
    grad.addColorStop(0, 'rgba(14,14,16,0)')
    grad.addColorStop(0.5, 'rgba(14,14,16,0.10)')
    grad.addColorStop(1, 'rgba(14,14,16,0)')
    ctx.fillStyle = grad
    ctx.fillRect(px(cx - 0.5), 0, pxm, H)
  }
  // 路肩の砂埃・土の吹き溜まり（端ほど明るく茶色い。排水の悪い所の黒ずみも混ぜる）
  for (const side of [0, 1]) {
    const xEdge = side === 0 ? px(0) : px(width)
    const dir = side === 0 ? 1 : -1
    const grad = ctx.createLinearGradient(xEdge, 0, xEdge + dir * 0.9 * pxm, 0)
    grad.addColorStop(0, 'rgba(146,128,98,0.34)')
    grad.addColorStop(0.55, 'rgba(128,112,88,0.14)')
    grad.addColorStop(1, 'rgba(128,112,88,0)')
    ctx.fillStyle = grad
    ctx.fillRect(Math.min(xEdge, xEdge + dir * 0.9 * pxm), 0, 0.9 * pxm, H)
    for (let i = 0; i < 260 * TS(); i++) {
      const v = 118 + rnd() * 52
      ctx.fillStyle = `rgba(${v},${v * 0.88},${v * 0.68},${0.18 + rnd() * 0.3})`
      const gx = xEdge + dir * Math.pow(rnd(), 1.8) * 0.85 * pxm
      ctx.fillRect(gx, rnd() * H, (1 + rnd() * 2.6) * TS(), (1 + rnd() * 2) * TS())
    }
  }
  // 舗装の縦継ぎ目（施工レーンの境。車線境界から少しずらした位置に細い線）
  if (g !== 's') {
    ctx.fillStyle = 'rgba(12,12,14,0.42)'
    for (let i = 1; i < lanes; i++) {
      const x = px(left0 + i * laneW + 0.32)
      ctx.fillRect(x, 0, Math.max(1, 0.025 * pxm), H)
    }
  }
  if (motorway) {
    // 路肩のランブルストリップ（横溝）と反射材の点
    ctx.fillStyle = 'rgba(20,20,22,0.35)'
    for (let y = 0; y < H; y += 0.45 * pym) {
      ctx.fillRect(px(0.12), y, 0.3 * pxm, 0.12 * pym)
      ctx.fillRect(px(width - 0.42), y, 0.3 * pxm, 0.12 * pym)
    }
    // 路面反射材は20mを割り切る5m間隔（旧6m間隔はタイル境界で間隔が崩れた）。
    // 左は白、右は橙にして、視線誘導標の左右色とそろえる
    for (let y = 2.5 * pym; y < H; y += 5 * pym) {
      ctx.fillStyle = 'rgba(235,235,225,0.85)'
      ctx.fillRect(px(0.55) - TS(), y, 2 * TS(), 3 * TS())
      ctx.fillStyle = 'rgba(255,150,40,0.85)'
      ctx.fillRect(px(width - 0.55) - TS(), y, 2 * TS(), 3 * TS())
    }
  }
  // 白線のかすれ（線の上を集中的に削る。真っ白な線は実在しない）
  for (const lx of lineXs) {
    for (let i = 0; i < 900 * TS(); i++) {
      const v = base + rnd() * 26
      ctx.fillStyle = `rgba(${v},${v},${v + 2},${0.3 + rnd() * 0.55})`
      ctx.fillRect(lx + (rnd() - 0.5) * lineW * 1.15, rnd() * H, (1 + rnd() * 2.4) * TS(), (1 + rnd() * 4) * TS())
    }
    // 線の欠けた区間（まとまって剥がれた所）
    for (let i = 0; i < 3; i++) {
      if (rnd() < 0.45) continue
      const v = base + rnd() * 18
      ctx.fillStyle = `rgba(${v},${v},${v + 2},${0.35 + rnd() * 0.3})`
      ctx.fillRect(lx - lineW / 2, rnd() * H, lineW, (0.4 + rnd() * 1.6) * pym)
    }
  }
  // 路面全体の摩耗
  for (let i = 0; i < 1600 * TS() * TS(); i++) {
    const v = base + rnd() * 30
    ctx.fillStyle = `rgba(${v},${v},${v + 2},${0.2 + rnd() * 0.45})`
    ctx.fillRect(rnd() * W, rnd() * H, (1 + rnd() * 3) * TS(), (1 + rnd() * 4) * TS())
  }
  // マンホールと四角い点検口（ときどき。縁のハイライトと模様つき）
  const manhole = (xm: number, ym: number, rM: number) => {
    const x = px(xm)
    const y = ym * pym
    const r = Math.max(5, rM * pxm)
    ctx.fillStyle = '#2c2d31'
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = 'rgba(150,152,158,0.6)'
    ctx.lineWidth = Math.max(1, 0.35 * r * 0.14)
    ctx.beginPath()
    ctx.arc(x, y, r * 0.92, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeStyle = 'rgba(110,112,118,0.5)'
    for (const f of [0.68, 0.42]) {
      ctx.beginPath()
      ctx.arc(x, y, r * f, 0, Math.PI * 2)
      ctx.stroke()
    }
    // 滑り止めの点と、開けるための穴
    ctx.fillStyle = 'rgba(140,142,148,0.55)'
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2
      ctx.fillRect(x + Math.cos(a) * r * 0.55 - TS(), y + Math.sin(a) * r * 0.55 - TS(), 2 * TS(), 2 * TS())
    }
    ctx.fillStyle = '#17181a'
    ctx.fillRect(x - r * 0.16, y - TS() * 1.5, r * 0.32, 3 * TS())
  }
  // 上下端にかかったマンホールが半分に切れないよう、上下にも同じ位置で描く
  const manholeWrapped = (rM: number) => {
    const xm = 0.8 + rnd() * Math.max(width - 1.6, 0.5)
    const ym = rnd() * ROAD_TEX_LENGTH
    for (const dy of [-ROAD_TEX_LENGTH, 0, ROAD_TEX_LENGTH]) manhole(xm, ym + dy, rM)
  }
  if (!motorway && rnd() < 0.55) manholeWrapped(0.33)
  if (!motorway && rnd() < 0.18) manholeWrapped(0.26)
  if (!motorway && rnd() < 0.28) {
    // 四角い点検口（コンクリート蓋）
    const x = px(0.5 + rnd() * Math.max(width - 1.4, 0.5))
    const y = rnd() * H
    const s = 0.62 * pxm
    ctx.fillStyle = '#55534e'
    ctx.fillRect(x, y, s, s * (pym / pxm))
    ctx.strokeStyle = 'rgba(24,24,26,0.8)'
    ctx.lineWidth = Math.max(1.5, TS() * 1.5)
    ctx.strokeRect(x, y, s, s * (pym / pxm))
    ctx.strokeStyle = 'rgba(150,148,140,0.4)'
    ctx.strokeRect(x + s * 0.14, y + s * 0.14 * (pym / pxm), s * 0.72, s * 0.72 * (pym / pxm))
  }

  // ---- 側溝と排水溝（歩道のある一般道。縁石沿いの暗い帯＋グレーチング） ----
  if (walk > 0) {
    for (const side of [0, 1]) {
      const gx = side === 0 ? px(0) : px(width - 0.5)
      ctx.fillStyle = 'rgba(22,22,24,0.42)'
      ctx.fillRect(gx, 0, 0.5 * pxm, H)
      // 排水溝の蓋（グレーチング）: 5m おきに格子の蓋
      for (let ym = 2.2; ym < ROAD_TEX_LENGTH; ym += 5) {
        const x = side === 0 ? px(0.06) : px(width - 0.44)
        const y = ym * pym
        const w = 0.38 * pxm
        const h = 0.5 * pym
        ctx.fillStyle = '#26272a'
        ctx.fillRect(x, y, w, h)
        ctx.fillStyle = 'rgba(120,124,130,0.65)'
        for (let i = 1; i < 5; i++) ctx.fillRect(x + (w * i) / 5, y + 2, Math.max(1, TS()), h - 4)
        ctx.strokeStyle = 'rgba(90,94,100,0.8)'
        ctx.lineWidth = Math.max(1, TS())
        ctx.strokeRect(x, y, w, h)
      }
    }
  }

  // ---- 歩道（タイル・縁石・点字ブロック）。幹線は立体歩道が上に重なる ----
  if (walk > 0) {
    for (const side of [0, 1]) {
      const x0 = side === 0 ? 0 : px(width)
      const bw = walk * pxm
      ctx.fillStyle = g === 't' || g === 'r' ? '#8a867e' : '#96928a'
      ctx.fillRect(x0, 0, bw, H)
      // タイルの粒と汚れ
      for (let i = 0; i < 900 * TS(); i++) {
        const v = 118 + rnd() * 46
        ctx.fillStyle = `rgba(${v},${v - 3},${v - 9},${0.25 + rnd() * 0.4})`
        ctx.fillRect(x0 + rnd() * bw, rnd() * H, (1 + rnd() * 2.5) * TS(), (1 + rnd() * 2.5) * TS())
      }
      // タイルの目地（横 1.5m おき、縦は真ん中）
      ctx.fillStyle = 'rgba(58,56,52,0.55)'
      for (let ym = 0; ym <= ROAD_TEX_LENGTH; ym += 1.5) ctx.fillRect(x0, ym * pym - TS() * 0.7, bw, 1.4 * TS())
      if (walk >= 1.3) ctx.fillRect(x0 + bw / 2 - TS() * 0.7, 0, 1.4 * TS(), H)
      // 縁石（車道側の明るい帯と、2m おきの継ぎ目）
      const curbW = 0.18 * pxm
      const curbX = side === 0 ? x0 + bw - curbW : x0
      ctx.fillStyle = '#b3afa4'
      ctx.fillRect(curbX, 0, curbW, H)
      ctx.fillStyle = 'rgba(70,68,62,0.7)'
      for (let ym = 0; ym <= ROAD_TEX_LENGTH; ym += 2) ctx.fillRect(curbX, ym * pym - TS() * 0.8, curbW, 1.6 * TS())
      ctx.fillStyle = 'rgba(40,40,42,0.35)'
      ctx.fillRect(side === 0 ? curbX - 2 * TS() : curbX + curbW, 0, 2 * TS(), H)
      // 点字ブロック（黄色の帯＋突起の点。歩道が広い道だけ）
      if (walk >= 1.3) {
        const tw = 0.4 * pxm
        const tx = side === 0 ? x0 + bw - curbW - 0.32 * pxm - tw : x0 + curbW + 0.32 * pxm
        ctx.fillStyle = '#c39a1f'
        ctx.fillRect(tx, 0, tw, H)
        ctx.fillStyle = 'rgba(90,66,10,0.55)'
        for (let ym = 0.14; ym < ROAD_TEX_LENGTH; ym += 0.28) {
          for (const fx of [0.28, 0.72]) {
            ctx.beginPath()
            ctx.arc(tx + tw * fx, ym * pym, Math.max(1.2, 0.035 * pxm), 0, Math.PI * 2)
            ctx.fill()
          }
        }
        // 汚れで黄色がくすむ所
        for (let i = 0; i < 26; i++) {
          ctx.fillStyle = `rgba(70,64,52,${0.12 + rnd() * 0.2})`
          ctx.fillRect(tx + rnd() * tw * 0.7, rnd() * H, tw * 0.4, (0.2 + rnd() * 0.8) * pym)
        }
      }
    }
  }

  const t = finish(c)
  roadCache.set(key, t)
  return t
}

const roadRoughCache = new Map<string, THREE.CanvasTexture>()

/**
 * 路面の粗さ（ラフネスマップ）。暗い所ほどツルツルで、街灯やテールランプが縦に伸びて映る。
 * タイヤの通る跡と、水たまり状のまだらを滑らかにして「半濡れ」の質感にする。
 */
export function roadRoughnessTexture(e: Edge): THREE.Texture {
  // 外部PBR（texture/road-asphalt）が登録・読み込み済みなら粗さはそちらを使う
  const extRough = cachedPbrSet('texture/road-asphalt')?.roughnessMap
  if (extRough) return extRough
  const key = roadTextureKey(e)
  const cached = roadRoughCache.get(key)
  if (cached) return cached
  const W = Math.round(256 * TS())
  const H = Math.round(512 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng(`${key}_rough`)
  // 基本はざらざら（明るい = 粗い）
  noise(ctx, W, H, 205, 34, Math.round(5000 * TS() * TS()), rnd)
  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  const laneW = laneWidth(e)
  const walk = sidewalkWidth(e)
  const totalW = e.width + walk * 2
  const px = (m: number) => ((walk + m) / totalW) * W
  const pxm = W / totalW
  // 水たまり状のまだら（つなぎ目で切れないよう上下にも描く）
  for (let i = 0; i < 16; i++) {
    const x = px(rnd() * e.width)
    const y = rnd() * H
    const r = (22 + rnd() * 70) * TS()
    for (const dy of [-H, 0, H]) {
      const grad = ctx.createRadialGradient(x, y + dy, 0, x, y + dy, r)
      grad.addColorStop(0, 'rgba(58,58,58,0.85)')
      grad.addColorStop(0.7, 'rgba(90,90,90,0.45)')
      grad.addColorStop(1, 'rgba(90,90,90,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x, y + dy, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  // タイヤの跡は磨かれて滑らか
  const lanes = e.oneway ? e.lanes : perDir * 2
  const left0 = (e.width - lanes * laneW) / 2
  ctx.fillStyle = 'rgba(96,96,96,0.75)'
  for (let i = 0; i < lanes; i++) {
    const cx = left0 + (i + 0.5) * laneW
    ctx.fillRect(px(cx - 1.0), 0, 0.55 * pxm, H)
    ctx.fillRect(px(cx + 0.45), 0, 0.55 * pxm, H)
  }
  // 歩道は濡れても光らない（ざらざらのまま）。白線は少し滑らか
  if (walk > 0) {
    ctx.fillStyle = 'rgba(232,232,232,0.95)'
    ctx.fillRect(0, 0, walk * pxm, H)
    ctx.fillRect(px(e.width), 0, walk * pxm, H)
  }
  const t = finish(c)
  t.colorSpace = THREE.NoColorSpace
  roadRoughCache.set(key, t)
  return t
}

let asphaltNormal: THREE.CanvasTexture | null = null
/**
 * アスファルトの凹凸（法線マップ）。周期の合う格子ノイズ（値ノイズの重ね合わせ）から作るので、
 * 繰り返してもつなぎ目が出ない。
 * 以前は斜めの正弦波6本を重ねていたため、昼に日光が路面で光ると規則正しい斜めの格子模様
 * （クロスハッチ）がはっきり見えていた（2026-12-15 修正）。粒の細かい不規則なノイズにして、
 * どの向きにも縞が出ないようにする
 */
export function asphaltNormalTexture(): THREE.Texture {
  // 外部PBR（texture/road-asphalt）が登録・読み込み済みなら法線はそちらを使う
  // （ベースカラーは車線標示を描くため手続きテクスチャのまま）
  const extNormal = cachedPbrSet('texture/road-asphalt')?.normalMap
  if (extNormal) return extNormal
  if (asphaltNormal) return asphaltNormal
  const S = 256
  const [c, ctx] = canvas(S, S)
  const img = ctx.createImageData(S, S)
  const rnd = seededRng('asphalt_normal')
  // [格子の数, 強さ]。大きなうねりは日光で水面のように光るので入れず、骨材の粒くらいの細かさだけ
  const octaves: [number, number][] = [[32, 0.25], [64, 0.5], [128, 0.6], [256, 0.5]]
  const height = new Float32Array(S * S)
  for (const [n, amp] of octaves) {
    const lattice = new Float32Array(n * n)
    for (let i = 0; i < n * n; i++) lattice[i] = rnd() * 2 - 1
    const cell = S / n
    for (let y = 0; y < S; y++) {
      const fy = y / cell
      const y0 = Math.floor(fy)
      const ty = fy - y0
      const sy = ty * ty * (3 - 2 * ty)
      const y1 = (y0 + 1) % n
      for (let x = 0; x < S; x++) {
        const fx = x / cell
        const x0 = Math.floor(fx)
        const tx = fx - x0
        const sx = tx * tx * (3 - 2 * tx)
        const x1 = (x0 + 1) % n
        const a = lattice[y0 * n + x0] + (lattice[y0 * n + x1] - lattice[y0 * n + x0]) * sx
        const b = lattice[y1 * n + x0] + (lattice[y1 * n + x1] - lattice[y1 * n + x0]) * sx
        height[y * S + x] += amp * (a + (b - a) * sy)
      }
    }
  }
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = height[y * S + ((x + 1) % S)] - height[y * S + ((x - 1 + S) % S)]
      const dy = height[((y + 1) % S) * S + x] - height[((y - 1 + S) % S) * S + x]
      const inv = 1 / Math.hypot(dx, dy, 1)
      const i = (y * S + x) * 4
      img.data[i] = ((-dx * inv) * 0.5 + 0.5) * 255
      img.data[i + 1] = ((-dy * inv) * 0.5 + 0.5) * 255
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  asphaltNormal = finish(c)
  asphaltNormal.colorSpace = THREE.NoColorSpace
  asphaltNormal.repeat.set(2, 4)
  return asphaltNormal
}

let zebra: THREE.CanvasTexture | null = null
/**
 * ゼブラ（導流帯）の斜めの白線。1枚 = 3m × 3m。透明の地に白い斜線
 */
/** 急カーブの赤い矢印標示（dir: -1 = 左向き、1 = 右向き） */
const chevronCache = new Map<number, THREE.CanvasTexture>()
export function chevronTexture(dir: number): THREE.CanvasTexture {
  const hit = chevronCache.get(dir)
  if (hit) return hit
  const [c, ctx] = canvas(256, 96)
  ctx.fillStyle = '#e8e6df'
  ctx.fillRect(0, 0, 256, 96)
  ctx.fillStyle = '#c81e1e'
  for (let k = 0; k < 3; k++) {
    const cx = 48 + k * 80
    ctx.beginPath()
    if (dir > 0) {
      ctx.moveTo(cx - 26, 10)
      ctx.lineTo(cx + 26, 48)
      ctx.lineTo(cx - 26, 86)
      ctx.lineTo(cx - 26, 62)
      ctx.lineTo(cx + 2, 48)
      ctx.lineTo(cx - 26, 34)
    } else {
      ctx.moveTo(cx + 26, 10)
      ctx.lineTo(cx - 26, 48)
      ctx.lineTo(cx + 26, 86)
      ctx.lineTo(cx + 26, 62)
      ctx.lineTo(cx - 2, 48)
      ctx.lineTo(cx + 26, 34)
    }
    ctx.closePath()
    ctx.fill()
  }
  const t = finish(c)
  chevronCache.set(dir, t)
  return t
}

export function zebraTexture(): THREE.CanvasTexture {
  if (zebra) return zebra
  const S = 128
  const [c, ctx] = canvas(S, S)
  ctx.clearRect(0, 0, S, S)
  ctx.strokeStyle = 'rgba(236, 236, 228, 0.95)'
  ctx.lineWidth = S * 0.16
  // 45度の線を1本（つなぎ目でつながるように、はみ出す分も描く）
  for (const o of [-S, 0, S]) {
    ctx.beginPath()
    ctx.moveTo(o, S)
    ctx.lineTo(o + S, 0)
    ctx.stroke()
  }
  zebra = finish(c)
  return zebra
}

let laneDash: THREE.CanvasTexture | null = null
/**
 * 合流・分岐の車線の境目の太い点線。横 = 0.7m（中央に幅0.3mの線）、縦 = 12m（6m 引いて 6m あける）。
 * 下地は路面と同じアスファルトにして、本線の実線を隠す
 */
export function laneDashTexture(): THREE.CanvasTexture {
  if (laneDash) return laneDash
  const W = 18
  const H = 307
  const [c, ctx] = canvas(W, H)
  noise(ctx, W, H, 64, 28, Math.round((6000 * W * H) / (256 * 512)))
  ctx.fillStyle = '#e4e4dc'
  const lw = (0.3 / 0.7) * W
  ctx.fillRect((W - lw) / 2, 0, lw, H / 2)
  laneDash = finish(c, false)
  laneDash.wrapT = THREE.RepeatWrapping
  laneDash.wrapS = THREE.ClampToEdgeWrapping
  return laneDash
}

let concrete: THREE.CanvasTexture | null = null
/**
 * コンクリート（高架の側面・壁）。1枚 = 4m × 4m。
 * 型枠の継ぎ目（1m ごと）・セパレーターの穴・雨だれ・補修の色むらまで描く。
 */
export function concreteTexture(): THREE.Texture {
  // 外部PBR（texture/concrete）が登録・読み込み済みならベースカラーはそちら
  const ext = cachedPbrSet('texture/concrete')?.map
  if (ext) return ext
  if (concrete) return concrete
  const S = Math.round(256 * TS())
  const [c, ctx] = canvas(S, S)
  const rnd = seededRng('concrete')
  noise(ctx, S, S, 158, 22, Math.round(5000 * TS() * TS()), rnd)
  // 打ち継ぎごとの色むら（パネルごとに明るさが違う）
  const panel = S / 4
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const v = 140 + rnd() * 36
      ctx.fillStyle = `rgba(${v},${v - 2},${v - 8},0.28)`
      ctx.fillRect(i * panel, j * panel, panel, panel)
    }
  }
  // 雨だれの筋（継ぎ目や穴から下へ）
  for (let i = 0; i < 46; i++) {
    const x = rnd() * S
    const y = rnd() * S * 0.5
    const grad = ctx.createLinearGradient(0, y, 0, y + S * (0.3 + rnd() * 0.6))
    grad.addColorStop(0, `rgba(42,42,46,${0.1 + rnd() * 0.14})`)
    grad.addColorStop(1, 'rgba(42,42,46,0)')
    ctx.fillStyle = grad
    ctx.fillRect(x, y, (1.5 + rnd() * 5) * TS(), S)
  }
  // 錆の垂れ（鉄筋や金物から）
  for (let i = 0; i < 10; i++) {
    const x = rnd() * S
    const y = rnd() * S * 0.6
    ctx.fillStyle = `rgba(122,74,44,${0.12 + rnd() * 0.16})`
    ctx.fillRect(x, y, (1 + rnd() * 2.5) * TS(), (0.15 + rnd() * 0.4) * S)
  }
  // 型枠の継ぎ目
  ctx.fillStyle = 'rgba(34,34,36,0.5)'
  for (let i = 0; i <= 4; i++) {
    ctx.fillRect(i * panel - TS(), 0, 2 * TS(), S)
    ctx.fillRect(0, i * panel - TS(), S, 2 * TS())
  }
  ctx.fillStyle = 'rgba(210,208,200,0.35)'
  for (let i = 0; i <= 4; i++) ctx.fillRect(i * panel + TS(), 0, TS(), S)
  // セパレーターの穴（型枠を止めた跡の丸）
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const x = (i + 0.5) * panel
      const y = (j + 0.5) * panel
      ctx.fillStyle = 'rgba(52,52,54,0.65)'
      ctx.beginPath()
      ctx.arc(x, y, 2.6 * TS(), 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = 'rgba(60,58,54,0.3)'
      ctx.fillRect(x - TS(), y, 2 * TS(), panel * 0.55)
    }
  }
  // ひび割れと欠け
  ctx.strokeStyle = 'rgba(50,50,52,0.45)'
  ctx.lineWidth = Math.max(1, TS() * 0.8)
  for (let i = 0; i < 8; i++) {
    let x = rnd() * S
    let y = rnd() * S
    ctx.beginPath()
    ctx.moveTo(x, y)
    for (let j = 0; j < 5; j++) {
      x += (rnd() - 0.5) * S * 0.16
      y += rnd() * S * 0.12
      ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
  concrete = finish(c)
  return concrete
}

let guardrail: THREE.CanvasTexture | null = null
/**
 * ガードレール白ビームの塗装鋼板。1枚 = 横4m（支柱間隔）× ビーム高。
 * 単色だと新品のプラスチックに見えるため、下端の排ガス汚れ・雨筋・
 * 擦り傷・支柱位置のボルトを描く。UV は u=距離/4m、v=ビーム下端0〜上端1
 * （canvas の下端が v=0 になるよう、汚れは下側に寄せる）。
 * ボルトは u=0 / 0.5 / 1 に置き、支柱4m・中央分離帯2mの両方に合う。
 */
export function guardrailTexture(): THREE.CanvasTexture {
  if (guardrail) return guardrail
  const W = Math.round(256 * TS())
  const H = Math.round(64 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng('guardrail')
  noise(ctx, W, H, 238, 14, Math.round(1800 * TS() * TS()), rnd)
  // 下端の排ガス・泥はね汚れ（canvas下端 = v0 = ビーム下端）
  const grad = ctx.createLinearGradient(0, H * 0.45, 0, H)
  grad.addColorStop(0, 'rgba(70,68,62,0)')
  grad.addColorStop(1, 'rgba(58,56,50,0.42)')
  ctx.fillStyle = grad
  ctx.fillRect(0, H * 0.45, W, H * 0.55)
  // 雨筋（上から下へ流れた薄い筋）
  for (let i = 0; i < 34; i++) {
    const x = rnd() * W
    ctx.fillStyle = `rgba(96,96,92,${0.08 + rnd() * 0.14})`
    ctx.fillRect(x, rnd() * H * 0.3, (1 + rnd() * 2.5) * TS(), H * (0.4 + rnd() * 0.6))
  }
  // 擦り傷・塗装の欠け（横方向に細長く）
  for (let i = 0; i < 22; i++) {
    const y = H * (0.25 + rnd() * 0.6)
    ctx.fillStyle = rnd() < 0.3 ? 'rgba(120,84,58,0.5)' : 'rgba(105,107,110,0.45)'
    ctx.fillRect(rnd() * W, y, (6 + rnd() * 42) * TS(), Math.max(1, TS()))
  }
  // ボルト（支柱位置。上下2段、影つきの丸）
  for (const fx of [0, 0.5, 1]) {
    for (const fy of [0.32, 0.68]) {
      const x = fx * W
      const y = fy * H
      const r = Math.max(2, 3.2 * TS())
      for (const dx of [-W, 0, W]) {
        ctx.fillStyle = 'rgba(70,72,76,0.85)'
        ctx.beginPath()
        ctx.arc(x + dx, y + r * 0.35, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = 'rgba(168,170,174,0.95)'
        ctx.beginPath()
        ctx.arc(x + dx, y, r * 0.82, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = 'rgba(235,236,238,0.9)'
        ctx.beginPath()
        ctx.arc(x + dx - r * 0.25, y - r * 0.25, r * 0.3, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }
  guardrail = finish(c)
  return guardrail
}

let pier: THREE.CanvasTexture | null = null
/**
 * 橋脚のコンクリート（箱の各面に1枚。縦に伸びても破綻しないよう
 * 横の打ち継ぎを多めに入れ、下部は排ガスと泥はねで暗くする）。
 */
export function pierTexture(): THREE.CanvasTexture {
  if (pier) return pier
  const W = Math.round(256 * TS())
  const H = Math.round(512 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng('pier')
  noise(ctx, W, H, 150, 20, Math.round(6000 * TS() * TS()), rnd)
  // 横の打ち継ぎ（型枠の段）。箱の高さで縦に伸縮するため、間隔の違いが
  // 目立たないよう線は弱め、縦の雨だれを主役にする
  for (let y = 0; y <= H; y += H / 8) {
    ctx.fillStyle = 'rgba(36,36,38,0.28)'
    ctx.fillRect(0, y - TS(), W, 2 * TS())
    ctx.fillStyle = 'rgba(205,203,195,0.3)'
    ctx.fillRect(0, y + TS(), W, TS())
  }
  ctx.fillStyle = 'rgba(36,36,38,0.45)'
  ctx.fillRect(W / 2 - TS(), 0, 2 * TS(), H)
  // セパレーターの穴
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 8; j++) {
      const x = (i + 0.5) * (W / 2)
      const y = (j + 0.5) * (H / 8)
      ctx.fillStyle = 'rgba(50,50,52,0.6)'
      ctx.beginPath()
      ctx.arc(x, y, 2.6 * TS(), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  // 雨だれ（上から長く）
  for (let i = 0; i < 60; i++) {
    const x = rnd() * W
    const grad = ctx.createLinearGradient(0, 0, 0, H * (0.4 + rnd() * 0.6))
    grad.addColorStop(0, `rgba(40,40,44,${0.12 + rnd() * 0.16})`)
    grad.addColorStop(1, 'rgba(40,40,44,0)')
    ctx.fillStyle = grad
    ctx.fillRect(x, 0, (1.5 + rnd() * 6) * TS(), H)
  }
  // 下部の汚れ（泥はね・排ガス）。canvas の下 = 箱の下
  const grad = ctx.createLinearGradient(0, H * 0.72, 0, H)
  grad.addColorStop(0, 'rgba(38,36,32,0)')
  grad.addColorStop(1, 'rgba(30,28,25,0.62)')
  ctx.fillStyle = grad
  ctx.fillRect(0, H * 0.72, W, H * 0.28)
  for (let i = 0; i < 500 * TS(); i++) {
    ctx.fillStyle = `rgba(44,40,34,${0.2 + rnd() * 0.4})`
    ctx.fillRect(rnd() * W, H * (0.82 + rnd() * 0.18), (1 + rnd() * 3) * TS(), (1 + rnd() * 3) * TS())
  }
  pier = finish(c)
  return pier
}

const barrierCache = new Map<number, THREE.CanvasTexture>()
/**
 * 遮音壁（首都高の壁の上のパネル）。1枚 = 4m × 1.8m。
 * variant 0=上半分透光パネル、1=金属パネルのみ、2=上半分透明板。
 * 透明板は本物の透過ではなく alphaTest の縦リブ網点で表す
 * （描画順・ソート破綻を避け、遠方ではミップ平均で半透明の面に見える）。
 */
export function barrierTexture(variant = 0): THREE.CanvasTexture {
  const hit = barrierCache.get(variant)
  if (hit) return hit
  const W = Math.round(512 * TS())
  const H = Math.round(256 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng(`barrier${variant}`)
  if (variant === 2) ctx.clearRect(0, 0, W, H)
  // 下半分: 金属パネル（くすんだ緑灰色。金属のみの区間は全面）
  const metalTop = variant === 1 ? 0 : H * 0.42
  ctx.fillStyle = variant === 1 ? '#6f7a72' : '#77837c'
  ctx.fillRect(0, metalTop, W, H - metalTop)
  for (let i = 0; i < 2600 * TS(); i++) {
    const v = 96 + rnd() * 44
    ctx.fillStyle = `rgba(${v * 0.92},${v},${v * 0.95},${0.2 + rnd() * 0.35})`
    ctx.fillRect(rnd() * W, metalTop + rnd() * (H - metalTop), (1 + rnd() * 3) * TS(), (1 + rnd() * 3) * TS())
  }
  if (variant === 1) {
    // 金属パネルの横リブ（吸音パネルの段）
    for (let y = H * 0.08; y < H; y += H * 0.14) {
      ctx.fillStyle = 'rgba(40,46,43,0.35)'
      ctx.fillRect(0, y, W, 2.4 * TS())
      ctx.fillStyle = 'rgba(220,226,220,0.22)'
      ctx.fillRect(0, y + 2.4 * TS(), W, 1.4 * TS())
    }
  } else if (variant === 2) {
    // 透明板: 縦リブの網点（被覆率約6割）。隙間は alpha 0 で抜ける
    for (let x = 0; x < W; x += Math.max(3, 5 * TS())) {
      const grad = ctx.createLinearGradient(x, 0, x + Math.max(2, 3 * TS()), 0)
      grad.addColorStop(0, 'rgba(196,220,218,0.96)')
      grad.addColorStop(0.55, 'rgba(150,180,180,0.96)')
      grad.addColorStop(1, 'rgba(110,140,142,0.96)')
      ctx.fillStyle = grad
      ctx.fillRect(x, 0, Math.max(2, 3 * TS()), H * 0.42)
    }
  } else {
    // 上半分: 透光パネル（淡い青緑。空が透けて明るい）
    const grad = ctx.createLinearGradient(0, 0, 0, H * 0.42)
    grad.addColorStop(0, '#b9cdc9')
    grad.addColorStop(1, '#93aca6')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, W, H * 0.42)
  }
  // パネルの継ぎ目（1m ごと）と支柱
  for (let i = 0; i <= 4; i++) {
    const x = (i * W) / 4
    ctx.fillStyle = 'rgba(38,44,42,0.75)'
    ctx.fillRect(x - 2.2 * TS(), 0, 4.4 * TS(), H)
    ctx.fillStyle = 'rgba(220,228,224,0.4)'
    ctx.fillRect(x + 2.2 * TS(), 0, 1.4 * TS(), H)
  }
  // 横桟
  for (const fy of [0.02, 0.42, 0.7, 0.97]) {
    ctx.fillStyle = 'rgba(44,50,48,0.8)'
    ctx.fillRect(0, H * fy - 2.4 * TS(), W, 4.8 * TS())
    ctx.fillStyle = 'rgba(214,220,216,0.35)'
    ctx.fillRect(0, H * fy + 2.4 * TS(), W, 1.4 * TS())
  }
  // 透光パネルの汚れと、下部の排ガス汚れ
  for (let i = 0; i < 36; i++) {
    ctx.fillStyle = `rgba(70,78,74,${0.06 + rnd() * 0.12})`
    ctx.fillRect(rnd() * W, rnd() * H * 0.3, (2 + rnd() * 7) * TS(), H * (0.15 + rnd() * 0.3))
  }
  const dirt = ctx.createLinearGradient(0, H * 0.78, 0, H)
  dirt.addColorStop(0, 'rgba(34,36,33,0)')
  dirt.addColorStop(1, 'rgba(30,32,29,0.55)')
  ctx.fillStyle = dirt
  ctx.fillRect(0, H * 0.78, W, H * 0.22)
  const t = finish(c)
  barrierCache.set(variant, t)
  return t
}


let roadPatch: THREE.CanvasTexture | null = null
/** 路面補修デカール（タール継ぎ目つきの四角い補修跡。縁は透明に溶ける） */
export function roadPatchTexture(): THREE.CanvasTexture {
  if (roadPatch) return roadPatch
  const S = Math.round(256 * TS())
  const [c, ctx] = canvas(S, S)
  const rnd = seededRng('roadPatch')
  ctx.clearRect(0, 0, S, S)
  ctx.fillStyle = 'rgba(24,24,27,0.88)'
  ctx.fillRect(S * 0.06, S * 0.08, S * 0.88, S * 0.84)
  for (let i = 0; i < 2600 * TS(); i++) {
    const v = 28 + rnd() * 42
    ctx.fillStyle = `rgba(${v},${v},${v + 3},${0.25 + rnd() * 0.5})`
    ctx.fillRect(S * 0.06 + rnd() * S * 0.88, S * 0.08 + rnd() * S * 0.84, (1 + rnd() * 2.5) * TS(), (1 + rnd() * 2.5) * TS())
  }
  ctx.strokeStyle = 'rgba(8,8,10,0.95)'
  ctx.lineWidth = Math.max(3, 5 * TS())
  ctx.strokeRect(S * 0.06, S * 0.08, S * 0.88, S * 0.84)
  // 継ぎ目からはみ出したタール
  ctx.fillStyle = 'rgba(10,10,12,0.75)'
  for (let i = 0; i < 18; i++) {
    const x = S * (0.08 + rnd() * 0.84)
    ctx.fillRect(x, S * 0.92, 2.5 * TS(), S * (0.02 + rnd() * 0.06))
  }
  roadPatch = finish(c, false)
  return roadPatch
}

const roadsideCache = new Map<string, THREE.CanvasTexture>()
/**
 * 首都高の路側設備の表示面。
 * vms=電光掲示板（具体的な渋滞・方面は捏造せず、ドットマトリクス風の抽象表示）、
 * phone=非常電話、kilo=キロポスト風小標識（数値は出さない）、
 * curveL/curveR=急カーブ警告、exit=非常口誘導灯（文字ではなく走る人と矢印の絵）。
 */
export function roadsideSignTexture(kind: 'vms' | 'phone' | 'kilo' | 'curveL' | 'curveR' | 'exit'): THREE.CanvasTexture {
  const hit = roadsideCache.get(kind)
  if (hit) return hit
  const W = kind === 'vms' ? 512 : 256
  const H = kind === 'vms' ? 176 : kind === 'exit' ? 160 : 320
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng(`roadside-${kind}`)
  if (kind === 'vms') {
    ctx.fillStyle = '#101216'
    ctx.fillRect(0, 0, W, H)
    ctx.strokeStyle = '#3a3f46'
    ctx.lineWidth = 8
    ctx.strokeRect(4, 4, W - 8, H - 8)
    // ドットマトリクス風の行（文字として読める形にはしない）
    for (let row = 0; row < 3; row++) {
      const y = 34 + row * 44
      let x = 34
      while (x < W - 70) {
        const seg = 24 + rnd() * 74
        for (let dx = 0; dx < seg; dx += 11) {
          for (let dy = -9; dy <= 9; dy += 9) {
            if (rnd() < 0.22) continue
            ctx.fillStyle = row === 1 && x > W * 0.55 ? 'rgba(255,90,40,0.95)' : 'rgba(255,176,32,0.95)'
            ctx.beginPath()
            ctx.arc(x + dx, y + dy, 3.2, 0, Math.PI * 2)
            ctx.fill()
          }
        }
        x += seg + 28 + rnd() * 30
      }
    }
  } else if (kind === 'phone') {
    ctx.fillStyle = '#f2f0e8'
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#c81e1e'
    ctx.fillRect(0, 0, W, H * 0.30)
    ctx.fillStyle = '#ffffff'
    ctx.font = `bold ${Math.round(H * 0.17)}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('非常電話', W / 2, H * 0.16)
    // 受話器の絵（太い弧と両端）
    ctx.strokeStyle = '#22252a'
    ctx.lineWidth = W * 0.075
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.arc(W / 2, H * 0.58, W * 0.27, Math.PI * 0.12, Math.PI * 0.88, false)
    ctx.stroke()
    ctx.fillStyle = '#22252a'
    for (const fx of [0.24, 0.76]) {
      ctx.save()
      ctx.translate(W * fx, H * 0.66)
      ctx.rotate(fx < 0.5 ? -0.5 : 0.5)
      ctx.fillRect(-W * 0.055, -H * 0.075, W * 0.11, H * 0.15)
      ctx.restore()
    }
    ctx.fillStyle = '#c81e1e'
    ctx.beginPath()
    ctx.arc(W / 2, H * 0.88, W * 0.07, 0, Math.PI * 2)
    ctx.fill()
  } else if (kind === 'kilo') {
    ctx.fillStyle = '#f4f4ee'
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#0a6b3a'
    ctx.fillRect(0, 0, W, H * 0.34)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(W * 0.18, H * 0.12, W * 0.64, H * 0.10)
    ctx.fillStyle = '#22252a'
    ctx.fillRect(W * 0.20, H * 0.52, W * 0.60, H * 0.09)
    ctx.fillRect(W * 0.30, H * 0.70, W * 0.40, H * 0.09)
    ctx.strokeStyle = '#555a60'
    ctx.lineWidth = 8
    ctx.strokeRect(4, 4, W - 8, H - 8)
  } else if (kind === 'exit') {
    ctx.fillStyle = '#07833f'
    ctx.fillRect(0, 0, W, H)
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 7
    ctx.strokeRect(6, 6, W - 12, H - 12)
    // 走る人の絵と矢印（避難方向の具体表示ではなく、非常口の存在だけを示す）
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = '#ffffff'
    ctx.lineWidth = 13
    ctx.lineCap = 'round'
    ctx.beginPath(); ctx.arc(W * 0.34, H * 0.28, 15, 0, Math.PI * 2); ctx.fill()
    ctx.beginPath()
    ctx.moveTo(W * 0.34, H * 0.40); ctx.lineTo(W * 0.27, H * 0.62)
    ctx.moveTo(W * 0.31, H * 0.48); ctx.lineTo(W * 0.46, H * 0.56)
    ctx.moveTo(W * 0.27, H * 0.62); ctx.lineTo(W * 0.16, H * 0.82)
    ctx.moveTo(W * 0.27, H * 0.62); ctx.lineTo(W * 0.43, H * 0.78)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(W * 0.58, H * 0.50); ctx.lineTo(W * 0.84, H * 0.50)
    ctx.moveTo(W * 0.74, H * 0.34); ctx.lineTo(W * 0.86, H * 0.50); ctx.lineTo(W * 0.74, H * 0.66)
    ctx.stroke()
  } else {
    // 急カーブ警告（黄色い菱形に黒い曲線矢印）
    ctx.clearRect(0, 0, W, H)
    ctx.save()
    ctx.translate(W / 2, H / 2)
    ctx.rotate(Math.PI / 4)
    const s = W * 0.34
    ctx.fillStyle = '#f2c200'
    ctx.fillRect(-s, -s, s * 2, s * 2)
    ctx.strokeStyle = '#191b1e'
    ctx.lineWidth = 9
    ctx.strokeRect(-s, -s, s * 2, s * 2)
    ctx.restore()
    const dir = kind === 'curveL' ? -1 : 1
    ctx.strokeStyle = '#191b1e'
    ctx.fillStyle = '#191b1e'
    ctx.lineWidth = W * 0.075
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(W / 2 - dir * W * 0.05, H * 0.76)
    ctx.quadraticCurveTo(W / 2 - dir * W * 0.05, H * 0.42, W / 2 + dir * W * 0.22, H * 0.34)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(W / 2 + dir * W * 0.34, H * 0.34)
    ctx.lineTo(W / 2 + dir * W * 0.13, H * 0.24)
    ctx.lineTo(W / 2 + dir * W * 0.16, H * 0.46)
    ctx.closePath()
    ctx.fill()
  }
  const t = finish(c, false)
  roadsideCache.set(kind, t)
  return t
}

let panelWall: THREE.CanvasTexture | null = null
/**
 * 首都高の外側の壁のパネル（上下線が壁で仕切られていない区間の外壁。実写の縦リブの金属パネル）。
 * 横 = 4m 繰り返し（パネル2枚）、縦 = パネルの高さ全体。下の方ほど排ガスで汚れる
 */
export function panelWallTexture(): THREE.CanvasTexture {
  if (panelWall) return panelWall
  const W = Math.round(512 * TS())
  const H = Math.round(192 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng('panelWall')
  ctx.fillStyle = '#b9bdbd'
  ctx.fillRect(0, 0, W, H)
  // 縦のリブ（明暗の帯を細かく繰り返す）
  const ribs = 40
  for (let i = 0; i < ribs; i++) {
    const x = (i * W) / ribs
    ctx.fillStyle = 'rgba(255,255,255,0.22)'
    ctx.fillRect(x, 0, (W / ribs) * 0.35, H)
    ctx.fillStyle = 'rgba(60,64,66,0.16)'
    ctx.fillRect(x + (W / ribs) * 0.62, 0, (W / ribs) * 0.18, H)
  }
  // パネルの継ぎ目（2m ごと）と上下の枠
  for (let i = 0; i <= 2; i++) {
    const x = (i * W) / 2
    ctx.fillStyle = 'rgba(70,74,76,0.85)'
    ctx.fillRect(x - 3 * TS(), 0, 6 * TS(), H)
  }
  for (const fy of [0, 1]) {
    ctx.fillStyle = 'rgba(96,100,102,0.9)'
    ctx.fillRect(0, fy * H - 5 * TS(), W, 10 * TS())
  }
  // 汚れ（下ほど濃い）と細かいむら
  const dirt = ctx.createLinearGradient(0, H * 0.45, 0, H)
  dirt.addColorStop(0, 'rgba(70,70,64,0)')
  dirt.addColorStop(1, 'rgba(62,62,56,0.45)')
  ctx.fillStyle = dirt
  ctx.fillRect(0, H * 0.45, W, H * 0.55)
  for (let i = 0; i < 1400 * TS(); i++) {
    const v = 120 + rnd() * 60
    ctx.fillStyle = `rgba(${v},${v},${v * 0.97},${0.08 + rnd() * 0.15})`
    ctx.fillRect(rnd() * W, rnd() * H, (1 + rnd() * 3) * TS(), (1 + rnd() * 6) * TS())
  }
  panelWall = finish(c)
  return panelWall
}

let fence: THREE.CanvasTexture | null = null
/**
 * 金網フェンス（菱形の網）。透過で、網の線だけが描かれる（alphaTest で抜く）。
 * 横 = 3m 繰り返し（支柱1本分）、縦 = フェンスの高さ全体（上下に枠のパイプ）
 */
export function fenceTexture(): THREE.CanvasTexture {
  if (fence) return fence
  const W = Math.round(512 * TS())
  const H = Math.round(256 * TS())
  const [c, ctx] = canvas(W, H)
  ctx.clearRect(0, 0, W, H)
  ctx.strokeStyle = 'rgba(150,156,158,1)'
  ctx.lineWidth = Math.max(1.6, 2.2 * TS())
  const cell = W / 36
  ctx.beginPath()
  for (let x = -H; x < W + H; x += cell) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x + H, H)
    ctx.moveTo(x, 0)
    ctx.lineTo(x - H, H)
  }
  ctx.stroke()
  // 上下の枠パイプと、繰り返しの端の支柱
  ctx.fillStyle = 'rgba(128,134,136,1)'
  ctx.fillRect(0, 0, W, 7 * TS())
  ctx.fillRect(0, H - 7 * TS(), W, 7 * TS())
  ctx.fillRect(0, 0, 8 * TS(), H)
  fence = finish(c)
  return fence
}

let tokyoFence: THREE.CanvasTexture | null = null
/**
 * 東京都道の歩道ガードレール（濃い緑の細い金属フェンス）。
 * 実写（都道沿いの横断防止柵）は、支柱の間に逆U字（アーチ）の横桟が
 * 繰り返され、中に縦の細桟、下に横桟が入る形。透過で桟だけを描き
 * （alphaTest で抜く）、横 = 支柱間隔2m の繰り返し、縦 = 高さ0.88m 全体。
 * 遠くでは細桟が消えてもアーチと支柱の輪郭が残るよう、線は太めに描く。
 */
export function tokyoFenceTexture(): THREE.CanvasTexture {
  if (tokyoFence) return tokyoFence
  const W = Math.round(256 * TS())
  const H = Math.round(128 * TS())
  const [c, ctx] = canvas(W, H)
  ctx.clearRect(0, 0, W, H)
  const green = 'rgba(27,84,52,1)'
  const dark = 'rgba(20,64,40,1)'
  ctx.strokeStyle = green
  ctx.lineCap = 'round'
  // アーチ（支柱の上部から上がって次の支柱へ下る逆U字）。二重にする
  for (const [inset, top, lw] of [[0, 26, 9], [16, -6, 6]] as const) {
    ctx.lineWidth = Math.max(2, lw * TS())
    ctx.beginPath()
    ctx.moveTo(inset * TS(), H * 0.42)
    ctx.quadraticCurveTo(W / 2, -top * TS(), W - inset * TS(), H * 0.42)
    ctx.stroke()
  }
  // 縦の細桟（アーチの中）
  ctx.strokeStyle = dark
  ctx.lineWidth = Math.max(1.6, 5 * TS())
  for (const fx of [0.25, 0.5, 0.75]) {
    const x = W * fx
    // アーチの高さに合わせて上端を決める（中央ほど高い）
    const topY = H * (0.42 - 0.34 * Math.sin(Math.PI * fx))
    ctx.beginPath()
    ctx.moveTo(x, topY)
    ctx.lineTo(x, H * 0.94)
    ctx.stroke()
  }
  // 横桟（中段と下段）
  ctx.strokeStyle = green
  ctx.lineWidth = Math.max(2, 7 * TS())
  for (const fy of [0.58, 0.94]) {
    ctx.beginPath()
    ctx.moveTo(0, H * fy)
    ctx.lineTo(W, H * fy)
    ctx.stroke()
  }
  // 支柱（繰り返しの端。実物の支柱は立体でも置くので、絵では細め）
  ctx.fillStyle = dark
  ctx.fillRect(0, H * 0.3, 9 * TS(), H * 0.7)
  tokyoFence = finish(c)
  return tokyoFence
}

/** 舗装種別ごとのキャッシュ（K6。最大3枚、必要な種別だけ生成する） */
let sidewalk: (THREE.CanvasTexture | null)[] = [null, null, null]

/**
 * 点字ブロック帯と縁石帯（全舗装共通。K6）。
 * 舗装模様の後に上書きするので、どの舗装でも黄色い帯と突起・縁石の
 * 明るい帯は同じ UV・同じ色で残る（UV 定数は sidewalkPaving.ts が正）。
 */
function paintTactileAndKerb(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  // 点字ブロック（車道側 = canvas の下から少し上。v 0.09〜0.26）
  const ty = H * (1 - SIDEWALK_UV.tactileV1)
  const th = H * (SIDEWALK_UV.tactileV1 - SIDEWALK_UV.tactileV0)
  ctx.fillStyle = SIDEWALK_UV.tactileColor
  ctx.fillRect(0, ty, W, th)
  ctx.fillStyle = SIDEWALK_UV.tactileDotColor
  for (let x = W * SIDEWALK_UV.tactileDotFirstU; x < W; x += W * SIDEWALK_UV.tactileDotStepU) {
    for (const fy of SIDEWALK_UV.tactileDotRows) {
      ctx.beginPath()
      ctx.arc(x, ty + th * fy, SIDEWALK_UV.tactileDotRadiusPx * TS(), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  // 縁石（一番下の明るい帯。v 0〜0.07）
  ctx.fillStyle = SIDEWALK_UV.kerbColor
  ctx.fillRect(0, H * (1 - SIDEWALK_UV.kerbV1), W, H * SIDEWALK_UV.kerbV1)
  ctx.fillStyle = 'rgba(70,68,62,0.6)'
  ctx.fillRect(0, H * (1 - SIDEWALK_UV.kerbV1), W, 1.6 * TS())
}

/** 汚れのまだら（u 方向の繰り返し境界で途切れないよう左右にも描く） */
function sidewalkDirt(
  ctx: CanvasRenderingContext2D, W: number, H: number, rnd: () => number, count: number,
): void {
  for (let i = 0; i < count; i++) {
    const x = rnd() * W
    const y = rnd() * H
    const r = (14 + rnd() * 44) * TS()
    const a = 0.08 + rnd() * 0.12
    for (const dx of [-W, 0, W]) {
      const grad = ctx.createRadialGradient(x + dx, y, 0, x + dx, y, r)
      grad.addColorStop(0, `rgba(66,62,54,${a})`)
      grad.addColorStop(1, 'rgba(66,62,54,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x + dx, y, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

/**
 * 赤茶色インターロッキング（K6）。ブロックは長さ0.25m×幅約0.13mの
 * 千鳥張りで、1個ごとに色を決定的に振る（灰茶の差し色ブロック混じり）。
 * 目地は砂色の暗い線。点字・縁石帯は呼び出し側で上書きする。
 */
function paintInterlocking(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const rnd = seededRng('sidewalk-interlocking')
  ctx.fillStyle = '#5d4a3e' // 目地（砂・土）
  ctx.fillRect(0, 0, W, H)
  const rows = 16
  const cols = 8
  const bw = W / cols
  const bh = H / rows
  const gap = Math.max(1, 1.6 * TS())
  for (let row = 0; row < rows; row++) {
    const offset = row % 2 ? bw / 2 : 0
    for (let col = -1; col < cols; col++) {
      const x = col * bw + offset
      const y = row * bh
      const t = rnd()
      if (rnd() < 0.12) {
        // 差し色（灰茶）。実物の張り分け・補修ブロックの混じり方
        const v = 118 + t * 26
        ctx.fillStyle = `rgb(${v + 8},${v},${v - 12})`
      } else {
        ctx.fillStyle = `rgb(${140 + t * 34},${84 + t * 24},${66 + t * 18})`
      }
      ctx.fillRect(x + gap / 2, y + gap / 2, bw - gap, bh - gap)
      // 上辺の明るい面取りと下辺の影（斜光でブロックの段差が見える）
      ctx.fillStyle = 'rgba(255,232,214,0.12)'
      ctx.fillRect(x + gap / 2, y + gap / 2, bw - gap, Math.max(1, TS()))
      ctx.fillStyle = 'rgba(40,24,18,0.18)'
      ctx.fillRect(x + gap / 2, y + bh - gap / 2 - Math.max(1, TS()), bw - gap, Math.max(1, TS()))
    }
  }
  // 骨材の粒
  for (let i = 0; i < 2600 * TS() * TS(); i++) {
    const v = 90 + rnd() * 110
    ctx.fillStyle = `rgba(${v},${v * 0.72},${v * 0.58},${0.18 + rnd() * 0.3})`
    ctx.fillRect(rnd() * W, rnd() * H, (1 + rnd() * 2) * TS(), (1 + rnd() * 2) * TS())
  }
  sidewalkDirt(ctx, W, H, rnd, 14)
}

/**
 * 石張り（K6）。0.5m四方の御影石タイルで、1枚ごとに明るさと
 * 暖色・寒色の寄りを決定的に振り、結晶の粒を打つ。目地は太めで暗い。
 */
function paintStone(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const rnd = seededRng('sidewalk-stone')
  ctx.fillStyle = '#4e4c48' // 目地
  ctx.fillRect(0, 0, W, H)
  const n = 4
  const tw = W / n
  const th = H / n
  const gap = Math.max(1.5, 2.2 * TS())
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const x = col * tw
      const y = row * th
      const v = 126 + rnd() * 30
      const warm = (rnd() - 0.5) * 14
      ctx.fillStyle = `rgb(${v + warm},${v + warm * 0.4},${v - warm})`
      ctx.fillRect(x + gap / 2, y + gap / 2, tw - gap, th - gap)
      // 御影石の結晶（暗い粒と明るい粒）
      for (let i = 0; i < 260 * TS() * TS(); i++) {
        const dark = rnd() < 0.55
        ctx.fillStyle = dark
          ? `rgba(52,52,56,${0.25 + rnd() * 0.4})`
          : `rgba(226,224,216,${0.2 + rnd() * 0.35})`
        const s = (0.8 + rnd() * 1.6) * TS()
        ctx.fillRect(x + gap / 2 + rnd() * (tw - gap), y + gap / 2 + rnd() * (th - gap), s, s)
      }
      // 面取り（上・左が明るく、下・右が暗い）
      ctx.fillStyle = 'rgba(255,255,250,0.14)'
      ctx.fillRect(x + gap / 2, y + gap / 2, tw - gap, Math.max(1, TS()))
      ctx.fillRect(x + gap / 2, y + gap / 2, Math.max(1, TS()), th - gap)
      ctx.fillStyle = 'rgba(30,30,32,0.22)'
      ctx.fillRect(x + gap / 2, y + th - gap / 2 - Math.max(1, TS()), tw - gap, Math.max(1, TS()))
      ctx.fillRect(x + tw - gap / 2 - Math.max(1, TS()), y + gap / 2, Math.max(1, TS()), th - gap)
    }
  }
  sidewalkDirt(ctx, W, H, rnd, 10)
}

/**
 * 立体歩道の上面（RoadBuilder の curb）。横 = 2m 繰り返し、縦 = 歩道の幅全体。
 * v=0 側（canvas の下）が車道側で、縁石と点字ブロックがそちらにある。
 * variant は舗装種別（K6、sidewalkPaving.ts）。0 平板は従来の絵そのもの
 * （低画質は常にこれ）、1 インターロッキング、2 石張り。どの種別でも
 * 点字ブロック・縁石帯は共通に上書きする。
 */
export function sidewalkTexture(variant: SidewalkPaving = 0): THREE.Texture {
  // 外部PBR（texture/sidewalk）が登録・読み込み済みならベースカラーはそちら。
  // 注意: 手続き生成の点字ブロック・縁石の帯も一緒に消える（registry.ts 参照）。
  // その場合は舗装種別も分かれない（外部絵が1枚のため）
  const ext = cachedPbrSet('texture/sidewalk')?.map
  if (ext) return ext
  const cached = sidewalk[variant]
  if (cached) return cached
  const W = Math.round(256 * TS())
  const H = Math.round(256 * TS())
  const [c, ctx] = canvas(W, H)
  if (variant === 1) {
    paintInterlocking(ctx, W, H)
  } else if (variant === 2) {
    paintStone(ctx, W, H)
  } else {
    const rnd = seededRng('sidewalk')
    ctx.fillStyle = '#97938b'
    ctx.fillRect(0, 0, W, H)
    for (let i = 0; i < 4200 * TS() * TS(); i++) {
      const v = 122 + rnd() * 52
      ctx.fillStyle = `rgba(${v},${v - 3},${v - 10},${0.25 + rnd() * 0.4})`
      ctx.fillRect(rnd() * W, rnd() * H, (1 + rnd() * 2.5) * TS(), (1 + rnd() * 2.5) * TS())
    }
    // タイルの目地（0.5m 四方）
    ctx.fillStyle = 'rgba(60,58,54,0.55)'
    for (let i = 0; i <= 4; i++) {
      ctx.fillRect((i * W) / 4 - TS() * 0.7, 0, 1.4 * TS(), H)
      ctx.fillRect(0, (i * H) / 4 - TS() * 0.7, W, 1.4 * TS())
    }
    // 汚れのまだら
    for (let i = 0; i < 18; i++) {
      const x = rnd() * W
      const y = rnd() * H
      const r = (14 + rnd() * 44) * TS()
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r)
      grad.addColorStop(0, `rgba(66,62,54,${0.08 + rnd() * 0.12})`)
      grad.addColorStop(1, 'rgba(66,62,54,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  paintTactileAndKerb(ctx, W, H)
  const tex = finish(c)
  sidewalk[variant] = tex
  return tex
}

/**
 * 店の日よけ（カテゴリごとの縞模様）。
 * 元絵はテクスチャ配列の層へ写した直後に破棄される（textureLayers.ts）ため
 * キャッシュしない（2026-12-17 OOM 対策。以前は元絵 Canvas が CPU 側に残り続けた）。
 * 呼び出し側は戻り値を保持・再利用しないこと。
 */
export function awningTexture(k: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128)
  const cols: [string, string][] = [
    ['#1a7a4a', '#e8f2ec'],
    ['#1d4e9e', '#dbe7f5'],
    ['#a03c26', '#f3e2d4'],
    ['#44506a', '#e2e6ee'],
    ['#0e7a8a', '#dff2f4'],
    ['#123a6e', '#d8e4f2'],
  ]
  const [a, b] = cols[k] ?? cols[3]
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 ? a : b
    ctx.fillRect((i * 128) / 8, 0, 128 / 8, 128)
  }
  const rnd = seededRng(`awning${k}`)
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = `rgba(60,56,48,${0.05 + rnd() * 0.1})`
    ctx.fillRect(rnd() * 128, rnd() * 128, 1 + rnd() * 3, 1 + rnd() * 3)
  }
  return finish(c)
}

let ground: THREE.CanvasTexture | null = null
export function groundTexture(): THREE.Texture {
  // 外部PBR（texture/ground）が登録・読み込み済みならベースカラーはそちら
  const ext = cachedPbrSet('texture/ground')?.map
  if (ext) return ext
  if (ground) return ground
  const [c, ctx] = canvas(256, 256)
  noise(ctx, 256, 256, 92, 22, 8000)
  ground = finish(c)
  return ground
}

let pool: THREE.CanvasTexture | null = null
/**
 * 街灯の下の光だまり（なだらかに暗くなる楕円。真下だけ少し明るい）。
 * 前後の光だまりと重ねて使うので、端まで広く、ゆっくり落ちる形にしてある（0.8(1-r²)^1.5 + 真下の明るさ）
 */
export function lightPoolTexture(): THREE.CanvasTexture {
  if (pool) return pool
  const S = 128
  const [c, ctx] = canvas(S, S)
  const img = ctx.createImageData(S, S)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / (S / 2) - 1
      const dy = (y + 0.5) / (S / 2) - 1
      const r2 = dx * dx + dy * dy
      const v = r2 >= 1 ? 0 : (0.8 * Math.pow(1 - r2, 1.5) + 0.35 * Math.exp(-r2 / 0.0625)) / 1.15
      const k = (y * S + x) * 4
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255
      img.data[k + 3] = Math.round(Math.min(1, v) * 255)
    }
  }
  ctx.putImageData(img, 0, 0)
  pool = finish(c, false)
  pool.colorSpace = THREE.NoColorSpace
  return pool
}

let waterNormal: THREE.CanvasTexture | null = null
/**
 * 水面の波の法線マップ。周期の合う波を重ねて作るので、繰り返してもつなぎ目が出ない。
 * ずらしながら使うと波が流れて見える（Water.ts）。
 */
export function waterNormalTexture(): THREE.CanvasTexture {
  if (waterNormal) return waterNormal
  const S = 256
  const [c, ctx] = canvas(S, S)
  const img = ctx.createImageData(S, S)
  // [x方向の周期, y方向の周期, 強さ, 位相]
  const waves: [number, number, number, number][] = [
    [3, 2, 1.0, 0.0],
    [5, -3, 0.7, 1.7],
    [8, 6, 0.45, 4.1],
    [-11, 9, 0.3, 2.3],
    [17, -13, 0.18, 5.2],
  ]
  const height = (u: number, v: number) =>
    waves.reduce((sum, [fx, fy, amp, phase]) => sum + amp * Math.sin(2 * Math.PI * (fx * u + fy * v) + phase), 0)
  const eps = 1 / S
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S
      const v = y / S
      const dx = (height(u + eps, v) - height(u - eps, v)) * 0.6
      const dy = (height(u, v + eps) - height(u, v - eps)) * 0.6
      const inv = 1 / Math.hypot(dx, dy, 1)
      const i = (y * S + x) * 4
      img.data[i] = ((-dx * inv) * 0.5 + 0.5) * 255
      img.data[i + 1] = ((-dy * inv) * 0.5 + 0.5) * 255
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  waterNormal = finish(c)
  waterNormal.colorSpace = THREE.NoColorSpace
  return waterNormal
}

const railCache = new Map<number, THREE.CanvasTexture>()
/**
 * 線路のテクスチャ（横 = バラストの幅 4.4m、縦 = 6m）。
 * 枕木と2本のレールを描く。gauge は軌間（mm）。
 */
export function railTexture(gauge: number): THREE.CanvasTexture {
  const cached = railCache.get(gauge)
  if (cached) return cached
  const W = 256
  const H = 256
  const [c, ctx] = canvas(W, H)
  // バラスト（砕石）
  noise(ctx, W, H, 74, 36, 9000)
  const px = (m: number) => ((m + 2.2) / 4.4) * W
  // 枕木（0.6m間隔、長さ2.4m）
  ctx.fillStyle = '#4a3a2c'
  for (let i = 0; i < 10; i++) {
    const y = (i / 10) * H
    ctx.fillRect(px(-1.2), y, px(1.2) - px(-1.2), H / 10 * 0.45)
  }
  // レール（頭部の光る面と側面の影）
  const half = gauge / 2000
  for (const side of [-1, 1]) {
    const x = px(side * half)
    ctx.fillStyle = '#2e2e33'
    ctx.fillRect(x - 3, 0, 6, H)
    ctx.fillStyle = '#c8ccd4'
    ctx.fillRect(x - 1.5, 0, 3, H)
  }
  const t = finish(c)
  railCache.set(gauge, t)
  return t
}

// ---------------------------------------------------------------
// 土地利用の地面テクスチャ（カテゴリごとに3種類）
//   0 緑地 / 1 農地 / 2 工業 / 3 商業 / 4 住宅地 / 5 学校・病院 /
//   6 鉄道用地 / 7 墓地 / 8 砂浜 / 9 空き地
// ---------------------------------------------------------------
const landuseCache = new Map<string, THREE.CanvasTexture>()

/** 決定的な乱数（同じテクスチャは毎回同じ絵になる） */
function seeded(seed: number): () => number {
  let s = seed * 2654435761 >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export function landuseTexture(k: number, variant: number): THREE.CanvasTexture {
  const key = `${k}_${variant}`
  let t = landuseCache.get(key)
  if (t) return t
  const S = 256
  const [c, ctx] = canvas(S, S)
  const rnd = seeded(k * 10 + variant + 1)
  const fill = (col: string) => {
    ctx.fillStyle = col
    ctx.fillRect(0, 0, S, S)
  }
  const speckle = (colors: string[], count: number, size: number) => {
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = colors[Math.floor(rnd() * colors.length)]
      ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * size, 1 + rnd() * size)
    }
  }
  const blobs = (colors: string[], count: number, rMin: number, rMax: number) => {
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = colors[Math.floor(rnd() * colors.length)]
      ctx.beginPath()
      ctx.arc(rnd() * S, rnd() * S, rMin + rnd() * (rMax - rMin), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  const stripes = (a: string, b: string, w: number, vertical = false) => {
    for (let i = 0; i < S / w; i++) {
      ctx.fillStyle = i % 2 ? a : b
      if (vertical) ctx.fillRect(i * w, 0, w, S)
      else ctx.fillRect(0, i * w, S, w)
    }
  }
  const grid = (line: string, step: number, width = 2) => {
    ctx.fillStyle = line
    for (let i = 0; i <= S; i += step) {
      ctx.fillRect(i - width / 2, 0, width, S)
      ctx.fillRect(0, i - width / 2, S, width)
    }
  }
  const rows = (soil: string, crop: string, step: number) => {
    fill(soil)
    for (let y = step / 2; y < S; y += step) {
      for (let x = 0; x < S; x += 7) {
        ctx.fillStyle = crop
        ctx.beginPath()
        ctx.arc(x + rnd() * 4, y + (rnd() - 0.5) * 4, 2.5 + rnd() * 2, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }

  switch (k) {
    case 0: // 緑地
      if (variant === 0) { fill('#3f6d34'); speckle(['#4c7f3e', '#355e2c', '#598c46', '#2f5527'], 5200, 2.4) }
      else if (variant === 1) { stripes('#47763a', '#3c6831', 32); speckle(['#528544', '#335c29'], 2600, 2) } // 芝生の刈り跡
      else { fill('#2f5228'); blobs(['#3a6531', '#27471f', '#446f38', '#1f3d1a'], 220, 7, 20) } // 林の樹冠
      break
    case 1: // 農地
      if (variant === 0) rows('#5d4a33', '#6f9a44', 26)
      else if (variant === 1) { fill('#7d94a0'); grid('#5d6b52', 64, 5); speckle(['#93aab4', '#6d8591'], 900, 3) } // 水田
      else { fill('#6b5a3e'); for (let y = 16; y < S; y += 42) for (let x = 16; x < S; x += 42) { ctx.fillStyle = '#4c7038'; ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill() } speckle(['#7d6c4c'], 1200, 2) } // 果樹園
      break
    case 2: // 工業・倉庫
      if (variant === 0) { fill('#8a8781'); grid('#6f6c66', 64, 3); speckle(['#97948d', '#7b7872'], 2400, 2) } // コンクリート舗装
      else if (variant === 1) { fill('#6e6a63'); speckle(['#7d7971', '#5d5952', '#8b867c'], 6000, 3) } // 砂利
      else {
        // コンテナヤードを上から見た絵（24mタイルに12m級コンテナの列と通路）。
        // 立体コンテナは LandUse が大きな工業用地だけに置き、ここは地面の区画感を担う
        fill('#4a4c4f'); speckle(['#56595d', '#3e4043'], 2400, 2)
        const cols = ['#2456a6', '#b03a2e', '#2e7d5b', '#c96a1e', '#6b7280', '#7a3b69']
        for (let row = 0; row < 3; row++) {
          const y = 18 + row * 82
          for (let x = 8; x < S - 50; x += 58) {
            if (rnd() < 0.18) continue
            ctx.fillStyle = cols[Math.floor(rnd() * cols.length)]
            ctx.fillRect(x, y, 50, 22)
            ctx.fillStyle = 'rgba(0,0,0,0.28)'
            for (let rx = x + 4; rx < x + 50; rx += 6) ctx.fillRect(rx, y, 2, 22)
            ctx.fillStyle = 'rgba(255,255,255,0.16)'
            ctx.fillRect(x, y, 50, 3)
          }
          ctx.fillStyle = 'rgba(230,200,80,0.7)'
          ctx.fillRect(0, y + 34, S, 4)
        }
      }
      break
    case 3: // 商業
      if (variant === 0) { fill('#9a8f88'); grid('#7d736c', 32, 2); speckle(['#a89c94', '#8b8078'], 1600, 2) } // 舗装タイル
      else if (variant === 1) { fill('#8f8578'); grid('#776e60', 64, 3); speckle(['#9d9484', '#80776a'], 2000, 2) } // 石畳の広場
      else { fill('#4c4e52'); speckle(['#585b60', '#404245'], 3200, 2); ctx.fillStyle = 'rgba(240,240,235,0.8)'; for (let x = 0; x <= S; x += 64) ctx.fillRect(x, 30, 4, 120) } // 駐車場
      break
    case 4: // 住宅地
      if (variant === 0) { fill('#8d8a84'); grid('#74716b', 42, 2); speckle(['#9a978f', '#7e7b74'], 2000, 2) }
      else if (variant === 1) { fill('#7a7264'); speckle(['#8a8172', '#6a6255', '#968b78'], 5200, 3) } // 砂利敷き
      else { fill('#5c6e4e'); speckle(['#6b7f5a', '#4f6142', '#7d8f68'], 4200, 2.4) } // 庭の草地
      break
    case 5: // 学校・病院の敷地
      if (variant === 0) { fill('#a08b6d'); speckle(['#b09a7a', '#8f7a5e'], 3600, 2.4) } // 土のグラウンド
      else if (variant === 1) { fill('#4a7a3e'); speckle(['#578a48', '#3f6c34'], 3800, 2.2); ctx.strokeStyle = 'rgba(240,240,235,0.85)'; ctx.lineWidth = 4; ctx.strokeRect(28, 28, S - 56, S - 56) } // 芝＋白線
      else { fill('#97938c'); grid('#7f7c75', 52, 2); speckle(['#a5a19a', '#8a877f'], 1800, 2) }
      break
    case 6: // 鉄道用地
      if (variant === 0) { fill('#5e5a55'); speckle(['#6f6a63', '#4e4a45', '#7d786f'], 7000, 3.4) } // バラスト
      else if (variant === 1) { fill('#4c4844'); speckle(['#5a564f', '#3e3a36'], 6000, 3) }
      else { fill('#7c7a74'); grid('#65635d', 86, 3); speckle(['#8a8880', '#6e6c66'], 2200, 2) }
      break
    case 7: // 墓地
      if (variant === 0) { fill('#46663c'); speckle(['#527549', '#3a5832'], 3000, 2.2); ctx.fillStyle = '#9aa0a4'; for (let y = 18; y < S; y += 36) for (let x = 14; x < S; x += 30) ctx.fillRect(x, y, 9, 14) } // 芝＋墓石
      else if (variant === 1) { fill('#8a8274'); speckle(['#9a9282', '#786f60'], 4600, 3); ctx.fillStyle = '#6d675c'; for (let y = 0; y < S; y += 52) ctx.fillRect(0, y, S, 7) } // 砂利＋通路
      else { fill('#3e5c3a'); blobs(['#4a6b44', '#334f30', '#557a4e'], 160, 6, 16); speckle(['#5d8455'], 1800, 2) }
      break
    case 8: // 砂浜・砂地
      if (variant === 0) { fill('#cdbb92'); for (let y = 0; y < S; y += 9) { ctx.fillStyle = 'rgba(180,160,115,0.55)'; ctx.fillRect(0, y + Math.sin(y) * 2, S, 3) } speckle(['#dcc9a2', '#bfa87e'], 1600, 2) }
      else if (variant === 1) { fill('#b3a07c'); speckle(['#c0ac86', '#a08d68'], 2600, 2.2) } // 濡れた砂
      else { fill('#a89a84'); speckle(['#bab09c', '#978a72', '#c6bba6', '#8a7c64'], 5200, 3.6) } // 小石
      break
    default: // 空き地・建設中
      if (variant === 0) { fill('#7d6c52'); speckle(['#8d7c60', '#6b5c44'], 3400, 2.6); blobs(['#5d7248', '#4c613c'], 90, 4, 11) } // 土＋雑草
      else if (variant === 1) { fill('#75706a'); speckle(['#85807a', '#65615c', '#948f87'], 5800, 3.2) }
      else { fill('#8f8c86'); grid('#74716b', 64, 3); ctx.strokeStyle = 'rgba(70,68,64,0.8)'; ctx.lineWidth = 1.6; for (let i = 0; i < 7; i++) { ctx.beginPath(); let x = rnd() * S, y = rnd() * S; ctx.moveTo(x, y); for (let j = 0; j < 5; j++) { x += (rnd() - 0.5) * 70; y += (rnd() - 0.5) * 70; ctx.lineTo(x, y) } ctx.stroke() } } // ひび割れコンクリート
      break
  }
  t = finish(c)
  landuseCache.set(key, t)
  return t
}

/**
 * 看板の文字を幅に収める。まず文字を小さくし、それでも収まらなければ
 * 末尾を「…」で省略する（fillText の maxWidth で横に潰すより読みやすい）。
 * ctx.font を決めた状態で、描く文字列を返す。
 */
export function fitSignText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  baseSize: number,
  minSize: number,
): string {
  let size = baseSize
  ctx.font = `bold ${size}px sans-serif`
  while (size > minSize && ctx.measureText(text).width > maxW) {
    size -= 2
    ctx.font = `bold ${size}px sans-serif`
  }
  if (ctx.measureText(text).width <= maxW) return text
  let s = text
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1)
  return `${s}…`
}

/**
 * 実店舗名・施設名のプレートをアトラスの1コマに描く。
 * 店・駐車場の看板は種類ごとに共有テクスチャでインスタンス化しているため、
 * 名前は看板の下部（駐車場は看板の下）に重ねる別プレートとして、
 * タイル単位のアトラスで近くの分だけ遅延生成する（Shops.ts / Parking.ts）。
 */
export function drawSignNamePlate(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  name: string,
  bg = '#14181f',
  fg = '#f2f4f6',
): void {
  ctx.fillStyle = bg
  ctx.fillRect(cx, cy, w, h)
  ctx.fillStyle = 'rgba(255,255,255,0.35)'
  ctx.fillRect(cx, cy, w, Math.max(2, h * 0.06))
  ctx.fillStyle = fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const text = fitSignText(ctx, name, w - 16, Math.floor(h * 0.62), Math.floor(h * 0.4))
  ctx.fillText(text, cx + w / 2, cy + h / 2 + 1)
}

/** 店の看板テクスチャ（カテゴリごと。店名を入れる） */
export function shopSignTexture(k: number, name: string): THREE.CanvasTexture {
  // 元絵キャッシュなし（awningTexture と同じ理由。層へ写したら破棄される）
  const [c, ctx] = canvas(512, 128)
  const styles: [string, string, string][] = [
    ['#ffffff', '#1a7a4a', '#e86a10'], // コンビニ: 白地に緑と橙の帯
    ['#1d4e9e', '#ffffff', '#f2c200'], // スーパー: 青地
    ['#7a2e22', '#ffe9c9', '#c8552e'], // 飲食: 暖色
    ['#f4f1ea', '#333a44', '#c8102e'], // 小売: 白地
    ['#0e7a8a', '#ffffff', '#7fd4de'], // 薬局: 青緑
    ['#123a6e', '#ffffff', '#9ec4ea'], // 銀行・郵便
    ['#14264c', '#7fc4e8', '#e6007e'], // ゲームセンター: 紺地に水色とピンク
    ['#c8102e', '#ffffff', '#ffd400'], // パチンコ: 赤地に白と黄
  ]
  const [bg, fg, accent] = styles[k] ?? styles[3]
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, 512, 128)
  ctx.fillStyle = accent
  ctx.fillRect(0, 104, 512, 24)
  if (k === 0) {
    ctx.fillStyle = fg
    ctx.fillRect(0, 0, 512, 18)
  }
  // 左端のロゴマーク（丸に店名の頭文字。名前がなくても店らしく見える）
  const label = name || ['コンビニ', 'スーパー', '飲食店', 'お店', '薬局', '銀行', 'ゲームセンター', 'パチンコ'][k] || 'お店'
  ctx.fillStyle = accent
  ctx.beginPath()
  ctx.arc(52, 52, 34, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = bg
  ctx.font = 'bold 40px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label.slice(0, 1), 52, 54)
  ctx.fillStyle = fg
  ctx.fillText(fitSignText(ctx, label, 400, 54, 28), 292, 54)
  return finish(c, false)
}

/** チェーン別外観（実写を貼らず、帯と文字で手続き生成する。トップ60チェーン＋秋葉原の6チェーン） */
export type ShopChain =
  | 'seven' | 'family' | 'lawson' | 'lawson100' | 'natural-lawson' | 'maibasket' | 'ministop'
  | 'starbucks'
  | 'doutor'
  | 'matsuya'
  | 'mcdonalds'
  | 'tullys'
  | 'softbank'
  | 'mizuho'
  | 'docomo'
  | 'pony'
  | 'sukiya'
  | 'au'
  | 'yoshinoya'
  | 'veloce'
  | 'matsukiyo'
  | 'saizeriya'
  | 'cocoichi'
  | 'saintmarc'
  | 'mufg'
  | 'mos'
  | 'hidakaya'
  | 'daiso'
  | 'fujisoba'
  | 'excelsior'
  | 'newdays'
  | 'tomods'
  | 'smbc'
  | 'renoir'
  | 'gusto'
  | 'maruetsu'
  | 'sugi'
  | 'crie'
  | 'cocokara'
  | 'pronto'
  | 'hottomotto'
  | 'kfc'
  | 'resona'
  | 'fukutaro'
  | 'uniqlo'
  | 'jonathan'
  | 'komoro'
  | 'daily-yamazaki'
  | 'kakuyasu'
  | 'nakau'
  | 'gyukaku'
  | 'torikizoku'
  | 'life'
  | 'origin'
  | 'seijo'
  | 'dennys'
  | 'dominos'
  | 'freshness'
  | 'ootoya'
  | 'daikokuya'
  | 'janpara'
  | 'iosys'
  | 'dospara'
  | 'sofmap'
  | 'akibao'
  | 'moses-kebab'
  // スーパー系チェーン
  | 'aeon' | 'york-mart' | 'york-foods' | 'ricos'
  // 業種別の大体の看板（チェーン判定に当たらなかった店に、店名キーワードや大分類で付ける）
  | 'genre-ramen' | 'genre-sushi' | 'genre-soba' | 'genre-yakiniku' | 'genre-yakitori'
  | 'genre-izakaya' | 'genre-italian' | 'genre-chinese' | 'genre-curry' | 'genre-korean'
  | 'genre-asian' | 'genre-tonkatsu' | 'genre-tempura' | 'genre-unagi' | 'genre-okonomiyaki'
  | 'genre-nabe' | 'genre-burger' | 'genre-cafe' | 'genre-bakery' | 'genre-cake'
  | 'genre-wagashi' | 'genre-bento' | 'genre-bar' | 'genre-pharmacy' | 'genre-salon'
  | 'genre-clinic' | 'genre-book' | 'genre-flower' | 'genre-liquor' | 'genre-meat'
  | 'genre-fish' | 'genre-greengrocer' | 'genre-karaoke' | 'genre-post' | 'genre-bank'
  | 'genre-supermarket' | 'genre-convenience'
  // ドラッグストア・銀行の追加チェーン
  | 'welcia' | 'sundrug' | 'tsuruha' | 'seims' | 'daikoku-drug' | 'yucho'
  // 業種別看板の追加分（件数が少なすぎる区分は作らない）
  | 'genre-cleaning' | 'genre-electronics' | 'genre-clothing' | 'genre-furniture'
  | 'genre-stationery' | 'genre-toy' | 'genre-cycle' | 'genre-glasses' | 'genre-jewelry'
  | 'genre-car-service' | 'genre-massage' | 'genre-photo' | 'genre-funeral' | 'genre-shoe'
  | 'genre-pet' | 'genre-game' | 'genre-pachinko'
  // 追加チェーン（今回の5チェーン＋件数順の拡大＋ドミナント出店型）
  | 'yakiniku-like' | 'ramen-jiro' | 'marugame' | 'hanamaru' | 'kagetsu' | 'yudetaro'
  | 'cando' | 'subway' | 'yayoiken' | 'burger-king' | 'maruetsu-full' | 'muji'
  | 'kohikan' | 'tenya' | 'donki' | 'papas' | 'tsutaya' | 'baskin'
  | 'ueshima' | 'bookoff' | 'white-kyubin' | 'katsuya' | 'summit' | 'uomin'
  | 'chiyoda-sushi' | 'aoyama-flower' | 'hanamasa' | 'mister-donut' | 'qb-house' | 'ikinari'
  | 'isomaru' | 'cycle-spot' | 'bamiyan' | 'okashi-machioka' | 'abc-mart' | 'ok-store'
  | 'aoyama-cloth' | 'megane-super' | 'gindaco' | 'hanko21' | 'tokyu-store' | 'komeda'
  | 'seria' | 'royal-host' | 'gyoza-ohsho' | 'sushizanmai' | 'nihon-chozai' | 'pizza-hut'
  | 'mekiki-ginji' | 'ringer-hut' | 'tenkaippin' | 'sushiro' | 'ymobile' | 'teketeke'
  | 'gyomu-super' | 'on-yasai' | 'kushikatsu-tanaka' | 'kaldi' | 'bic-camera' | 'pepper-lunch'
  | 'hinoya' | 'hoshino' | 'accea' | 'aoki' | 'hakuyosha' | 'cozy-corner'
  | 'tengu-sakaba' | 'osaka-ohsho' | 'three-f' | 'ganso-sushi' | 'olympic' | 'ippudo'
  | 'kirahoshi' | 'kura-sushi' | 'saboten' | 'yoro-no-taki' | 'donmaru' | 'seiyu'
  | 'negishi' | 'piago' | 'ichiran' | 'hanano-mai' | 'fukushin' | 'disk-union'
  | 'torafugu-tei' | 'smbc-trust' | 'acom' | 'gogo-curry' | 'higashi-nippon-bank' | 'jojoen'
  | 'palette-plaza' | 'yamazaki-shop' | 'ikkakuya' | 'peacock' | 'ozeki' | 'first-kitchen'
  | 'uogashi' | 'hub' | 'thali-ya' | 'kisoji' | 'gyushige' | 'blue-bottle'
  | 'yamaya' | 'taishoken' | 'reraku' | 'gu' | 'yodobashi' | 'comodi-iida'
  | 'lotteria' | 'toritetsu' | 'shoya' | 'poplar' | 'kin-no-kura' | 'domadoma'
  | 'shirokiya' | 'zara' | 'qol' | 'his' | 'shimamura' | 'tsukada'
  | 'wara-wara' | 'geo' | 'moyan' | 'nitori' | 'megane-store' | 'shinpachi'
  | 'cocos' | 'yanaka-coffee' | 'seijo-drug' | 'maruzen' | 'fujiya' | 'mine-drug'
  | 'yamada-denki' | 'jtb' | 'gucci' | 'rakuten-mobile' | 'hello-storage' | 'ikkenme'
  | 'second-street' | 'otakaraya' | 'naruto-taiyaki' | 'yamauchi-nojo' | 'hakata-gekijo' | 'midori-no-madoguchi'
  | 'matsu-no-ya' | 'sekai-no-yamachan' | 'becks' | 'kaburaya' | 'bunkado' | 'segafredo'
  | 'akafudado' | 'big-a' | 'kutsu-senka' | 'sakura-suisan' | 'surugaya' | 'santoku'
  | 'bio-c-bon' | 'chinmanya' | 'kyotaru' | 'kaitori-daikichi' | 'hands' | 'tsujita'
  | 'pony-cleaning' | 'uokin' | 'iori-an' | 'k-books' | '3coins' | 'goemon'
  | 'liberty-akiba' | 'animate-cafe' | 'animate' | 'pc-comfull' | 'card-labo' | 'tsukumo'
  | 'maidreamin' | 'kutsu-daiwa' | 'funawa' | 'takarajima24' | 'lashinbang' | 'mandarake'
  | 'gamers'
  // ネットカフェ・ホテル・カラオケ・ラーメン/居酒屋チェーン（2026-12-24追加）
  | 'kaikatsu-club' | 'jiyu-kukan' | 'dice-netcafe'
  | 'apa-hotel' | 'toyoko-inn' | 'super-hotel' | 'route-inn' | 'dormy-inn'
  | 'sotetsu-fresa' | 'keikyu-ex' | 'mystays' | 'daiwa-roynet' | 'richmond-hotel'
  | 'manekineko' | 'big-echo' | 'karaoke-kan' | 'cote-dazur' | 'utahiroba'
  | 'karaoke-banban' | 'karaoke-tetsujin' | 'joysound' | 'shidax' | 'karaoke-mac'
  | 'club-dam' | 'pasela'
  | 'yamaokaya' | 'korakuen' | 'rairaitei' | 'machida-shoten' | 'konshinya'
  | 'ramen-shop' | 'kurumaya' | 'dosanko' | 'mouko-tanmen' | 'butayama'
  | 'kairikiya' | 'marugen-ramen' | 'tadokoro-shoten' | 'iekei-ramen'
  | 'bankara' | 'yaro-ramen' | 'menya-musashi' | 'mita-seimen' | 'kamukura'
  | 'yoshusyonin' | 'afuri' | 'ore-ryu' | 'misokuma' | 'harukiya'
  | 'koshu-ichiba' | 'keika' | 'hakata-tenjin' | 'bannai' | 'aoba-ramen'
  | 'miraizaka' | 'torimero' | 'sennen-no-utage' | 'ogiya' | 'akikichi'
  | 'shinjidai' | 'dandadan' | 'yonjuhachi' | 'banpaiya' | 'kandaya'
  | 'watami' | 'toriyoshi' | 'kushitori' | 'dengana'
  // チェーン抜け漏れ監査で追加（2026-12-24。実データ件数の多い未対応系列）
  | 'gattensushi' | 'hanaya-yohei' | 'kase-souko' | 'asahi-shinkin' | 'shiba-shinkin' | 'tokyo-shinkin'
  | 'saitamaken-shinkin' | 'hanno-shinkin' | 'towa-bank' | 'ja-bank' | 'megane-drug' | 'anan-yakiniku'
  | 'hasegawa' | 'yamaguchi-pharmacy' | 'mammachao' | 'chinrai' | 'kozo-sushi' | 'hac-drug'
  | 'teruru' | 'laundry-depot' | 'tanabe-pharmacy' | 'kobac' | 'gap' | 'tsutsumi'
  | 'sumire-pharmacy' | 'cosmo-pharmacy' | 'renge-shokudo' | 'suehirokan' | 'karada-factory' | 'araiya-honpo'
  | 'yuzuan' | 'curtain-oukoku' | 'family-cut' | 'nissei-pharmacy' | 'hakkosha' | 'minmin-yakiniku'
  | 'joshuuya' | 'zoff' | 'royal-home' | 'seisen-top' | 'takakuramachi-coffee' | 'kaisan-misakiko'
  | 'jeansmate' | 'saint-germain' | 'baluko' | 'usachan-cleaning' | 'hoken-no-madoguchi' | 'yamato'
  | 'sagawa'
  // チェーン抜け漏れ監査で追加（2026-12-24。実データ件数の多い未対応系列）
  | 'create-sd' | 'sakura-pharmacy' | 'welpark' | 'ain-pharmacy' | 'hack-drug' | 'yakuju'
  | 'aisei-pharmacy' | 'fitcare-depot' | 'cosmos-drug' | 'seki-drug' | 'sogou-pharmacy' | 'kawachi'
  | 'yacks-drug' | 'kirindo' | 'smile-drug' | 'himawari-pharmacy' | 'inageya' | 'yaoko'
  | 'yokado' | 'coop' | 'belc' | 'belx' | 'acolle' | 'jason'
  | 'tobu-store' | 'lopia' | 'kasumi' | 'sotetsu-rosen' | 'mamiymart' | 'daiei'
  | 'maxvalu' | 'beisia' | 'aoba-foods' | 'wais-mart' | 'super-value' | 'super-alps'
  | 'gourmet-city' | 'sanwa-super' | 'odakyu-ox' | 'lincos' | 'japan-meat' | 'big-yosan'
  | 'libre-keisei' | 'landrome' | 'shoi-kago' | 'esupotto' | 'keikyu-store' | 'fuji-super'
  | 'ecos' | 'hamasushi' | 'yumean' | 'anrakutei' | 'shabuyo' | 'choshimaru'
  | 'tonden' | 'bikkuri-donkey' | 'jolly-pasta' | 'yakiniku-king' | 'pizza-la' | 'kappasushi'
  | 'yamada-udon' | 'gyoza-manshu' | 'karayama' | 'steak-gusto' | 'bigboy' | 'michitonbori'
  | 'steak-no-don' | 'aji-no-mingei' | 'kiyoken' | 'yataizushi' | 'aiya' | 'wako'
  | 'gin-no-sara' | 'washoku-sato' | 'olive-no-oka' | 'popolamama' | 'karayoshi' | 'uobei'
  | 'bronco-billy' | 'sutadon' | 'musashino-mori' | 'hakone-soba' | 'tengu-izakaya' | 'yakitori-daikichi'
  | 'chateraise' | 'vie-de-france' | 'little-mermaid' | 'hokka-hokka-tei' | 'gongcha' | 'workman'
  | 'nishimatsuya' | 'megane-ichiba' | 'hardoff' | 'offhouse' | 'hobbyoff' | 'cyclebase-asahi'
  | 'tokyo-kutsu' | 'nojima' | 'dcm' | 'yellowhat' | 'tirekan' | 'autobacs'
  | 'kitamura' | 'konaka' | 'seocycle' | 'kohnan' | 'cainz' | 'kojima'
  | 'pasios' | 'loft' | 'rirakuru' | 'treasure-factory' | 'gulliver' | 'red-baron'
  | 'golf-partner' | 'car-conveni' | 'honeys' | 'jins' | 'pc-depot' | 'hm'
  | 'avail' | 'birthday' | 'toysrus' | 'akachan-honpo' | 'shimachu' | 'vivahome'
  | 'paris-miki' | 'upgarage' | 'sanki' | 'watts' | 'earth-hair' | 'ash-hair'
  | 'joshin' | 'edion' | 'ks-denki' | 'tackleberry' | 'kumazawa-books' | 'bunkyodo'
  | 'yurindo' | 'miraiya-books' | 'shimamura-music' | 'shu-plaza' | 'mister-tireman' | 'swallow-cleaning'
  | 'takarakuji' | 'thanks-conveni' | 'taito-station' | 'gigo' | 'round1' | 'yokohama-bank'
  | 'chiba-bank' | 'keiyo-bank' | 'musashino-bank' | 'chiba-kogyo-bank' | 'joyo-bank' | 'suruga-bank'
  | 'kanagawa-bank' | 'tama-shinkin' | 'jonan-shinkin' | 'johoku-shinkin' | 'seibu-shinkin' | 'yokohama-shinkin'
  | 'sawayaka-shinkin' | 'tokyo-higashi-shinkin' | 'chiba-shinkin' | 'kawasaki-shinkin' | 'ome-shinkin' | 'anytime-fitness'
  | 'chocozap' | 'curves' | 'konami-sports' | 'joyfit' | 'fastgym24' | 'nippon-rentacar'
  | 'toyota-rentacar' | 'orix-rentacar' | 'nissan-rentacar' | 'niconico-rentacar' | 'times-car' | 'pitat-house'
  | 'able' | 'apaman-shop' | 'mitsui-rehouse' | 'century21' | 'town-housing' | 'tokyu-livable'
  | 'houscom' | 'homemate' | 'sumitomo-sales' | 'kumon' | 'meiko-gijuku' | 'rinkai-seminar'
  | 'school-ie' | 'shonan-zemi' | 'eiko-zemi' | 'waseda-academy' | 'itto' | 'tokyo-kobetsu'
  | 'ichishin' | 'toshin' | 'nova' | 'yamaha-music'
  // ガソリンスタンド系列（2026-12-24追加。施設データ k=16 専用判定）
  | 'eneos' | 'apollo-station' | 'cosmo-oil' | 'idemitsu' | 'shell' | 'kygnus'
  | 'esso' | 'mobil' | 'general-oil' | 'ja-ss' | 'usami' | 'mitsui-oil' | 'jomo'

/**
 * チェーンの看板デザイン（帯・文字・マークのテーブル。1024×192）
 * bands: [色, y, 高さ] / texts: [文字, x, y, 大きさ, 色] / awning: 日よけの2色
 */
interface ChainDesign {
  bg: string
  bands: [string, number, number][]
  texts: [string, number, number, number, string][]
  awning: [string, string]
  mark?: 'star' | 'equals' | 'arc' | 'cross' | 'domino'
  /** 縦割りストライプ [色の並び, y, 高さ]（イタリアン・韓国料理の国旗色など） */
  cols?: [string[], number, number]
  /** 暖簾 [色, y, 高さ]（下部に隙間のある布パネルを並べる） */
  noren?: [string, number, number]
}
const CHAIN_DESIGNS: Partial<Record<ShopChain, ChainDesign>> = {
  starbucks: { bg: '#00704A', bands: [], texts: [["STARBUCKS", 580, 96, 76, "#ffffff"]], awning: ["#00704A", "#00573A"], mark: 'star' },
  doutor: { bg: '#FFD400', bands: [["#E60012", 0, 18]], texts: [["DOUTOR", 512, 84, 92, "#1a1a1a"], ["ドトールコーヒー", 512, 156, 34, "#1a1a1a"]], awning: ["#FFD400", "#F2C200"] },
  matsuya: { bg: '#FFC400', bands: [["#005BAC", 160, 32]], texts: [["松 屋", 512, 80, 110, "#E60012"]], awning: ["#FFC400", "#F2A900"] },
  mcdonalds: { bg: '#DA291C', bands: [], texts: [["M", 150, 96, 150, "#FFC72C"], ["McDonald's", 600, 96, 80, "#ffffff"]], awning: ["#DA291C", "#B81F14"] },
  tullys: { bg: '#1F3D2B', bands: [["#E87722", 158, 10]], texts: [["TULLY'S COFFEE", 512, 82, 72, "#F5EFE0"]], awning: ["#1F3D2B", "#16301F"] },
  softbank: { bg: '#ffffff', bands: [["#C0C4CC", 168, 24]], texts: [["SoftBank", 560, 84, 84, "#1a1a1a"]], awning: ["#e8e8e4", "#d8d8d2"], mark: 'equals' },
  mizuho: { bg: '#001E50', bands: [], texts: [["みずほ銀行", 590, 96, 80, "#ffffff"]], awning: ["#001E50", "#00163C"], mark: 'arc' },
  docomo: { bg: '#ffffff', bands: [["#E60012", 0, 26], ["#E60012", 166, 26]], texts: [["docomo", 512, 96, 96, "#E60012"]], awning: ["#E60012", "#C40010"] },
  pony: { bg: '#ffffff', bands: [["#005BAC", 0, 30], ["#005BAC", 162, 30]], texts: [["ポニー", 512, 96, 100, "#005BAC"]], awning: ["#005BAC", "#004A8F"] },
  sukiya: { bg: '#E60012', bands: [["#FFD400", 150, 42]], texts: [["すき家", 512, 78, 112, "#ffffff"]], awning: ["#E60012", "#C40010"] },
  au: { bg: '#EB5505', bands: [], texts: [["au", 430, 96, 140, "#ffffff"], ["ショップ", 640, 96, 56, "#ffffff"]], awning: ["#EB5505", "#D14A04"] },
  yoshinoya: { bg: '#F39800', bands: [], texts: [["吉野家", 512, 96, 118, "#ffffff"]], awning: ["#F39800", "#DE8600"] },
  veloce: { bg: '#3B2314', bands: [["#C9A227", 158, 8]], texts: [["CAFE VELOCE", 512, 82, 74, "#F5EFE0"]], awning: ["#3B2314", "#2C190E"] },
  matsukiyo: { bg: '#FFD400', bands: [], texts: [["マツモトキヨシ", 590, 96, 82, "#005BAC"]], awning: ["#FFD400", "#F2C200"], mark: 'cross' },
  saizeriya: { bg: '#007A3D', bands: [["#E60012", 0, 16], ["#ffffff", 176, 16]], texts: [["サイゼリヤ", 512, 96, 96, "#ffffff"]], awning: ["#007A3D", "#006331"] },
  cocoichi: { bg: '#FFD400', bands: [["#1a1a1a", 164, 28]], texts: [["CoCo壱番屋", 512, 82, 96, "#1a1a1a"]], awning: ["#FFD400", "#F2C200"] },
  saintmarc: { bg: '#5B2C14', bands: [["#E87722", 158, 10]], texts: [["SAINT MARC CAFE", 512, 82, 68, "#F5EFE0"]], awning: ["#5B2C14", "#46200E"] },
  mufg: { bg: '#D7000F', bands: [], texts: [["三菱UFJ銀行", 512, 96, 88, "#ffffff"]], awning: ["#D7000F", "#B5000C"] },
  mos: { bg: '#00693C', bands: [], texts: [["M", 150, 96, 130, "#E60012"], ["MOS BURGER", 600, 96, 80, "#ffffff"]], awning: ["#00693C", "#005230"] },
  hidakaya: { bg: '#E60012', bands: [["#FFD400", 156, 36]], texts: [["日高屋", 512, 78, 112, "#ffffff"]], awning: ["#E60012", "#C40010"] },
  daiso: { bg: '#E6007E', bands: [], texts: [["DAISO", 512, 96, 110, "#ffffff"]], awning: ["#E6007E", "#C4006B"] },
  fujisoba: { bg: '#ffffff', bands: [["#003B8F", 0, 24], ["#E60012", 168, 24]], texts: [["富士そば", 512, 96, 104, "#003B8F"]], awning: ["#003B8F", "#002E70"] },
  excelsior: { bg: '#1E3A2F', bands: [["#C9A227", 158, 8]], texts: [["EXCELSIOR CAFFE", 512, 82, 66, "#F5EFE0"]], awning: ["#1E3A2F", "#152A22"] },
  newdays: { bg: '#ffffff', bands: [["#8DC63F", 150, 42]], texts: [["NewDays", 512, 72, 96, "#009A44"]], awning: ["#8DC63F", "#76AC34"] },
  tomods: { bg: '#ffffff', bands: [["#005BAC", 0, 26], ["#005BAC", 166, 26]], texts: [["トモズ", 580, 96, 104, "#005BAC"]], awning: ["#005BAC", "#004A8F"], mark: 'cross' },
  smbc: { bg: '#009B4D', bands: [], texts: [["三井住友銀行", 512, 96, 84, "#ffffff"]], awning: ["#009B4D", "#007F3F"] },
  renoir: { bg: '#3B2314', bands: [["#C9A227", 158, 8]], texts: [["喫茶室ルノアール", 512, 82, 80, "#F5EFE0"]], awning: ["#3B2314", "#2C190E"] },
  gusto: { bg: '#005BAC', bands: [["#FFD400", 156, 36]], texts: [["ガスト", 512, 78, 112, "#ffffff"]], awning: ["#005BAC", "#004A8F"] },
  maruetsu: { bg: '#ffffff', bands: [["#E87722", 164, 28]], texts: [["マルエツ", 400, 82, 96, "#009A44"], ["プチ", 700, 82, 80, "#E87722"]], awning: ["#009A44", "#007F39"] },
  sugi: { bg: '#ffffff', bands: [["#009A44", 0, 26], ["#009A44", 166, 26]], texts: [["スギ薬局", 580, 96, 100, "#009A44"]], awning: ["#009A44", "#007F39"], mark: 'cross' },
  crie: { bg: '#6E1423', bands: [["#C9A227", 158, 8]], texts: [["CAFE de CRIE", 512, 82, 76, "#F5EFE0"]], awning: ["#6E1423", "#57101C"] },
  cocokara: { bg: '#ffffff', bands: [["#E6007E", 164, 28]], texts: [["ココカラファイン", 512, 82, 80, "#E6007E"]], awning: ["#E6007E", "#C4006B"] },
  pronto: { bg: '#1a1a1a', bands: [["#E60012", 164, 28]], texts: [["PRONTO", 512, 82, 100, "#ffffff"]], awning: ["#1a1a1a", "#333333"] },
  hottomotto: { bg: '#E60012', bands: [["#FFD400", 156, 36]], texts: [["ほっともっと", 512, 78, 92, "#ffffff"]], awning: ["#E60012", "#C40010"] },
  kfc: { bg: '#E4002B', bands: [["#ffffff", 0, 26], ["#ffffff", 166, 26]], texts: [["KFC", 512, 96, 120, "#ffffff"]], awning: ["#E4002B", "#C00024"] },
  resona: { bg: '#009944', bands: [], texts: [["りそな銀行", 512, 96, 88, "#ffffff"]], awning: ["#009944", "#007F39"] },
  fukutaro: { bg: '#ffffff', bands: [["#E60012", 164, 28]], texts: [["くすりの福太郎", 590, 82, 80, "#005BAC"]], awning: ["#005BAC", "#004A8F"], mark: 'cross' },
  uniqlo: { bg: '#E60012', bands: [], texts: [["UNIQLO", 512, 96, 110, "#ffffff"]], awning: ["#E60012", "#C40010"] },
  jonathan: { bg: '#8B1E3F', bands: [["#C9A227", 158, 10]], texts: [["ジョナサン", 512, 82, 96, "#F5EFE0"]], awning: ["#8B1E3F", "#711833"] },
  komoro: { bg: '#ffffff', bands: [["#6E1423", 0, 24], ["#6E1423", 168, 24]], texts: [["小諸そば", 512, 96, 104, "#6E1423"]], awning: ["#6E1423", "#57101C"] },
  "daily-yamazaki": { bg: '#ffffff', bands: [["#E60012", 0, 30], ["#005BAC", 162, 30]], texts: [["デイリーヤマザキ", 512, 96, 80, "#E60012"]], awning: ["#E60012", "#C40010"] },
  kakuyasu: { bg: '#FFD400', bands: [["#1a1a1a", 164, 28]], texts: [["カクヤス", 512, 82, 104, "#1a1a1a"]], awning: ["#FFD400", "#F2C200"] },
  nakau: { bg: '#FFC400', bands: [["#E60012", 156, 36]], texts: [["なか卯", 512, 78, 112, "#1a1a1a"]], awning: ["#FFC400", "#F2A900"] },
  gyukaku: { bg: '#1a1a1a', bands: [["#E60012", 164, 28]], texts: [["牛角", 512, 82, 112, "#ffffff"]], awning: ["#1a1a1a", "#333333"] },
  torikizoku: { bg: '#FFD400', bands: [["#E60012", 164, 28]], texts: [["鳥貴族", 512, 82, 112, "#1a1a1a"]], awning: ["#FFD400", "#F2C200"] },
  life: { bg: '#ffffff', bands: [["#E87722", 164, 28]], texts: [["ライフ", 512, 82, 112, "#009A44"]], awning: ["#009A44", "#007F39"] },
  origin: { bg: '#005BAC', bands: [["#FFD400", 156, 36]], texts: [["オリジン弁当", 512, 78, 88, "#ffffff"]], awning: ["#005BAC", "#004A8F"] },
  seijo: { bg: '#1F3D2B', bands: [["#C9A227", 158, 8]], texts: [["成城石井", 512, 82, 96, "#F5EFE0"]], awning: ["#1F3D2B", "#16301F"] },
  dennys: { bg: '#FFD400', bands: [["#E60012", 164, 28]], texts: [["Denny's", 512, 82, 100, "#E60012"]], awning: ["#FFD400", "#F2C200"] },
  dominos: { bg: '#006491', bands: [], texts: [["Domino's", 600, 96, 96, "#ffffff"]], awning: ["#006491", "#005276"], mark: 'domino' },
  freshness: { bg: '#5B2C14', bands: [["#8DC63F", 158, 10]], texts: [["FRESHNESS BURGER", 512, 82, 62, "#F5EFE0"]], awning: ["#5B2C14", "#46200E"] },
  ootoya: { bg: '#ffffff', bands: [["#E87722", 164, 28]], texts: [["大戸屋", 512, 82, 112, "#1a1a1a"]], awning: ["#E87722", "#CC6519"] },
  daikokuya: { bg: '#FFD400', bands: [["#1a1a1a", 164, 28]], texts: [["大黒屋", 512, 82, 112, "#1a1a1a"]], awning: ["#FFD400", "#F2C200"] },
  // 秋葉原の6チェーン（実物の看板の色・ロゴの雰囲気に寄せた手続き生成）
  janpara: { bg: '#005BAC', bands: [["#ffffff", 158, 10]], texts: [["じゃんぱら", 512, 70, 100, "#ffffff"], ["JANPARA", 512, 142, 38, "#BFE0F5"]], awning: ["#005BAC", "#004A8F"] },
  iosys: { bg: '#1a1a1a', bands: [["#E87722", 164, 28]], texts: [["イオシス", 320, 82, 88, "#E87722"], ["けっこう安い。", 740, 86, 48, "#ffffff"]], awning: ["#1a1a1a", "#333333"] },
  dospara: { bg: '#0068B7', bands: [["#7FC4E8", 150, 14]], texts: [["ドスパラ", 512, 70, 104, "#ffffff"], ["DOSPARA", 512, 142, 38, "#D6EEFA"]], awning: ["#0068B7", "#005276"] },
  sofmap: { bg: '#ffffff', bands: [["#00479D", 0, 30], ["#E60012", 162, 30]], texts: [["ソフマップ", 512, 82, 100, "#00479D"]], awning: ["#00479D", "#003A7F"] },
  akibao: { bg: '#FFE600', bands: [["#E60012", 156, 36]], texts: [["あきばお〜", 512, 78, 104, "#1a1a1a"]], awning: ["#FFE600", "#F2D800"] },
  "moses-kebab": { bg: '#A31621', bands: [["#1F7A3A", 156, 36]], texts: [["モーゼスさんのケバブ", 512, 72, 76, "#FFD400"], ["MOSES KEBAB", 512, 134, 38, "#ffffff"]], awning: ["#A31621", "#84121B"] },
  // スーパー系チェーン（実物の看板の色の雰囲気に寄せた手続き生成）
  aeon: { bg: '#ffffff', bands: [["#E6007E", 164, 28]], texts: [["AEON", 400, 82, 100, "#E6007E"], ["イオン", 730, 86, 64, "#E6007E"]], awning: ["#E6007E", "#C4006B"] },
  "york-mart": { bg: '#ffffff', bands: [["#E60012", 164, 28]], texts: [["ヨークマート", 512, 82, 84, "#009A44"]], awning: ["#009A44", "#007F39"] },
  "york-foods": { bg: '#007A33', bands: [["#FFD400", 164, 14]], texts: [["ヨークフーズ", 512, 82, 88, "#ffffff"]], awning: ["#007A33", "#00612A"] },
  ricos: { bg: '#E60012', bands: [["#ffffff", 164, 14]], texts: [["リコス", 512, 82, 110, "#ffffff"]], awning: ["#E60012", "#C40010"] },
  // 業種別の大体の看板（業種名を大きく出し、実店舗名は下部の名前プレートで出す。
  // 暖簾・国旗色などで判別できるようにする）
  "genre-ramen": { bg: '#FFF6E8', bands: [], texts: [["ラーメン", 512, 56, 84, "#C8102E"]], awning: ["#C8102E", "#FFF6E8"], noren: ["#C8102E", 112, 80] },
  "genre-sushi": { bg: '#14264C', bands: [], texts: [["寿司", 512, 56, 92, "#ffffff"]], awning: ["#14264C", "#1E3A6E"], noren: ["#1E3A6E", 112, 80] },
  "genre-soba": { bg: '#F4EFE4', bands: [["#4A3520", 164, 28]], texts: [["そば・うどん", 512, 82, 80, "#4A3520"]], awning: ["#4A3520", "#F4EFE4"] },
  "genre-yakiniku": { bg: '#1a1a1a', bands: [["#E60012", 164, 28]], texts: [["焼肉", 512, 82, 120, "#E60012"]], awning: ["#1a1a1a", "#E60012"] },
  "genre-yakitori": { bg: '#3B2314', bands: [["#E87722", 164, 14]], texts: [["焼鳥", 512, 82, 110, "#FFD400"]], awning: ["#3B2314", "#2C190E"] },
  "genre-izakaya": { bg: '#7A0E14', bands: [], texts: [["居酒屋", 512, 56, 96, "#ffffff"]], awning: ["#A31621", "#84121B"], noren: ["#A31621", 112, 80] },
  "genre-italian": { bg: '#FFFDF5', bands: [], texts: [["イタリアン", 512, 112, 84, "#333333"]], awning: ["#009246", "#F5F5F0"], cols: [["#009246", "#ffffff", "#CE2B37"], 0, 36] },
  "genre-chinese": { bg: '#C8102E', bands: [["#FFD400", 164, 14]], texts: [["中華", 512, 82, 120, "#FFD400"]], awning: ["#C8102E", "#FFD400"] },
  "genre-curry": { bg: '#E87722', bands: [["#7A3B12", 164, 28]], texts: [["カレー", 512, 82, 110, "#ffffff"]], awning: ["#E87722", "#CC6519"] },
  "genre-korean": { bg: '#ffffff', bands: [], texts: [["韓国料理", 512, 112, 88, "#1a1a1a"]], awning: ["#CD2E3A", "#0047A0"], cols: [["#CD2E3A", "#ffffff", "#0047A0"], 0, 32] },
  "genre-asian": { bg: '#007A6E', bands: [["#FFD400", 164, 14]], texts: [["アジアン", 512, 82, 96, "#ffffff"]], awning: ["#007A6E", "#00665C"] },
  "genre-tonkatsu": { bg: '#FFF6E8', bands: [["#7A3B12", 164, 28]], texts: [["とんかつ", 512, 82, 96, "#7A3B12"]], awning: ["#7A3B12", "#FFF6E8"] },
  "genre-tempura": { bg: '#ffffff', bands: [["#C8102E", 164, 14]], texts: [["天ぷら", 512, 82, 104, "#C8102E"]], awning: ["#C8102E", "#ffffff"] },
  "genre-unagi": { bg: '#2E2A26', bands: [["#C9A227", 164, 10]], texts: [["うなぎ", 512, 82, 104, "#F5EFE0"]], awning: ["#2E2A26", "#211E1A"] },
  "genre-okonomiyaki": { bg: '#FFD400', bands: [["#C8102E", 164, 28]], texts: [["お好み焼", 512, 82, 96, "#1a1a1a"]], awning: ["#FFD400", "#F2C200"] },
  "genre-nabe": { bg: '#8B1E3F', bands: [["#FFD400", 164, 10]], texts: [["しゃぶしゃぶ", 512, 82, 84, "#ffffff"]], awning: ["#8B1E3F", "#711833"] },
  "genre-burger": { bg: '#F39800', bands: [["#C8102E", 164, 28]], texts: [["バーガー", 512, 82, 100, "#ffffff"]], awning: ["#F39800", "#D98200"] },
  "genre-cafe": { bg: '#3B2314', bands: [["#C9A227", 164, 10]], texts: [["カフェ", 512, 82, 104, "#F5EFE0"]], awning: ["#3B2314", "#2C190E"] },
  "genre-bakery": { bg: '#F7E7C3', bands: [["#8B5A2B", 164, 14]], texts: [["パン屋", 512, 82, 104, "#8B5A2B"]], awning: ["#F7E7C3", "#8B5A2B"] },
  "genre-cake": { bg: '#FCE4EC', bands: [["#C2185B", 164, 14]], texts: [["ケーキ", 512, 82, 104, "#C2185B"]], awning: ["#FCE4EC", "#F8BBD0"] },
  "genre-wagashi": { bg: '#EDE6DA', bands: [["#7A9A4D", 164, 14]], texts: [["和菓子", 512, 82, 104, "#5D4037"]], awning: ["#EDE6DA", "#7A9A4D"] },
  "genre-bento": { bg: '#009A44', bands: [["#FFD400", 164, 14]], texts: [["弁当", 512, 82, 120, "#ffffff"]], awning: ["#009A44", "#007F39"] },
  "genre-bar": { bg: '#14141F', bands: [["#C9A227", 164, 10]], texts: [["BAR", 512, 82, 110, "#C9A227"]], awning: ["#14141F", "#23233A"] },
  "genre-pharmacy": { bg: '#ffffff', bands: [["#0E7A8A", 164, 28]], texts: [["薬局", 580, 82, 110, "#0E7A8A"]], awning: ["#0E7A8A", "#0A6472"], mark: 'cross' },
  "genre-salon": { bg: '#2B2B3A', bands: [["#E6007E", 164, 10]], texts: [["美容室", 512, 82, 100, "#F5EFE0"]], awning: ["#2B2B3A", "#1E1E2A"] },
  "genre-clinic": { bg: '#ffffff', bands: [["#009944", 164, 14]], texts: [["クリニック", 600, 82, 84, "#009944"]], awning: ["#009944", "#007F39"], mark: 'cross' },
  "genre-book": { bg: '#274156', bands: [["#C9A227", 164, 10]], texts: [["書店", 512, 82, 110, "#F5EFE0"]], awning: ["#274156", "#1C3142"] },
  "genre-flower": { bg: '#FCE4EC', bands: [["#009A44", 164, 28]], texts: [["花屋", 512, 82, 110, "#C2185B"]], awning: ["#FCE4EC", "#009A44"] },
  "genre-liquor": { bg: '#1F3D2B', bands: [["#C9A227", 164, 10]], texts: [["酒屋", 512, 82, 110, "#F5EFE0"]], awning: ["#1F3D2B", "#16301F"] },
  "genre-meat": { bg: '#ffffff', bands: [["#C8102E", 164, 28]], texts: [["精肉店", 512, 82, 100, "#C8102E"]], awning: ["#C8102E", "#ffffff"] },
  "genre-fish": { bg: '#0B4F7A', bands: [["#7FC4E8", 164, 14]], texts: [["鮮魚", 512, 82, 110, "#ffffff"]], awning: ["#0B4F7A", "#083D5E"] },
  "genre-greengrocer": { bg: '#009A44', bands: [["#FFD400", 164, 14]], texts: [["八百屋", 512, 82, 104, "#ffffff"]], awning: ["#009A44", "#007F39"] },
  "genre-karaoke": { bg: '#6A1B9A', bands: [["#E6007E", 164, 14]], texts: [["カラオケ", 512, 82, 100, "#ffffff"]], awning: ["#6A1B9A", "#57157F"] },
  "genre-post": { bg: '#E60012', bands: [], texts: [["〒", 300, 96, 130, "#ffffff"], ["郵便局", 630, 96, 100, "#ffffff"]], awning: ["#E60012", "#C40010"] },
  "genre-bank": { bg: '#123A6E', bands: [["#9EC4EA", 164, 10]], texts: [["銀行", 512, 82, 120, "#ffffff"]], awning: ["#123A6E", "#0D2C54"] },
  "genre-supermarket": { bg: '#1D4E9E', bands: [["#F2C200", 164, 28]], texts: [["スーパー", 512, 82, 104, "#ffffff"]], awning: ["#1D4E9E", "#173E7E"] },
  "genre-convenience": { bg: '#ffffff', bands: [["#1A7A4A", 0, 30], ["#E86A10", 162, 30]], texts: [["コンビニ", 512, 96, 100, "#1A7A4A"]], awning: ["#1A7A4A", "#ffffff"] },
  // ドラッグストア・銀行の追加チェーン（色は実物の雰囲気）
  welcia: { bg: '#ffffff', bands: [["#009A44", 164, 28]], texts: [["ウエルシア", 580, 82, 88, "#009A44"]], awning: ["#009A44", "#007F39"], mark: 'cross' },
  sundrug: { bg: '#FFD400', bands: [["#E60012", 164, 28]], texts: [["サンドラッグ", 580, 82, 84, "#E60012"]], awning: ["#FFD400", "#F2C200"], mark: 'cross' },
  tsuruha: { bg: '#ffffff', bands: [["#005BAC", 164, 28]], texts: [["ツルハドラッグ", 580, 82, 76, "#005BAC"]], awning: ["#005BAC", "#004A8F"], mark: 'cross' },
  seims: { bg: '#ffffff', bands: [["#E87722", 164, 28]], texts: [["セイムス", 580, 82, 96, "#E87722"]], awning: ["#E87722", "#CC6519"], mark: 'cross' },
  "daikoku-drug": { bg: '#E60012', bands: [["#FFD400", 164, 14]], texts: [["ダイコクドラッグ", 580, 82, 72, "#ffffff"]], awning: ["#E60012", "#C40010"], mark: 'cross' },
  yucho: { bg: '#ffffff', bands: [["#009944", 164, 28]], texts: [["ゆうちょ銀行", 512, 82, 88, "#009944"]], awning: ["#009944", "#007F39"] },
  // 業種別看板の追加分
  "genre-cleaning": { bg: '#E3F2FD', bands: [["#29ABE2", 164, 28]], texts: [["クリーニング", 512, 82, 84, "#0B4F7A"]], awning: ["#29ABE2", "#E3F2FD"] },
  "genre-electronics": { bg: '#1A1A2E', bands: [["#29ABE2", 164, 14]], texts: [["電気店", 512, 82, 104, "#7FC4E8"]], awning: ["#1A1A2E", "#23233A"] },
  "genre-clothing": { bg: '#FCE4EC', bands: [["#AD1457", 164, 14]], texts: [["洋服", 512, 82, 110, "#AD1457"]], awning: ["#FCE4EC", "#F8BBD0"] },
  "genre-furniture": { bg: '#EFEBE9', bands: [["#6D4C41", 164, 28]], texts: [["家具", 512, 82, 110, "#6D4C41"]], awning: ["#6D4C41", "#EFEBE9"] },
  "genre-stationery": { bg: '#FFF8E1', bands: [["#E87722", 164, 14]], texts: [["文具", 512, 82, 110, "#7A3B12"]], awning: ["#FFF8E1", "#E87722"] },
  "genre-toy": { bg: '#FFD400', bands: [["#E6007E", 164, 28]], texts: [["おもちゃ", 512, 82, 100, "#1a1a1a"]], awning: ["#FFD400", "#E6007E"] },
  "genre-cycle": { bg: '#E8F5E9', bands: [["#2E7A3A", 164, 28]], texts: [["自転車・スポーツ", 512, 82, 72, "#2E7A3A"]], awning: ["#2E7A3A", "#E8F5E9"] },
  "genre-glasses": { bg: '#ffffff', bands: [["#14264C", 164, 14]], texts: [["メガネ", 512, 82, 104, "#14264C"]], awning: ["#14264C", "#ffffff"] },
  "genre-jewelry": { bg: '#1F1B2E', bands: [["#C9A227", 164, 10]], texts: [["宝石・時計", 512, 82, 88, "#C9A227"]], awning: ["#1F1B2E", "#2C2642"] },
  "genre-car-service": { bg: '#263238', bands: [["#E87722", 164, 14]], texts: [["自動車・整備", 512, 82, 84, "#ffffff"]], awning: ["#263238", "#37474F"] },
  "genre-massage": { bg: '#E0F2F1', bands: [["#00897B", 164, 14]], texts: [["整体・マッサージ", 512, 82, 68, "#00695C"]], awning: ["#00897B", "#E0F2F1"] },
  "genre-photo": { bg: '#212121', bands: [["#F2C200", 164, 10]], texts: [["写真館", 512, 82, 104, "#F5EFE0"]], awning: ["#212121", "#333333"] },
  "genre-funeral": { bg: '#ECEFF1', bands: [["#455A64", 164, 28]], texts: [["葬儀", 512, 82, 110, "#37474F"]], awning: ["#455A64", "#ECEFF1"] },
  "genre-shoe": { bg: '#FFF3E0', bands: [["#8B5A2B", 164, 28]], texts: [["靴", 512, 82, 120, "#8B5A2B"]], awning: ["#8B5A2B", "#FFF3E0"] },
  "genre-pet": { bg: '#FFF8E7', bands: [["#E87722", 164, 28]], texts: [["ペット", 512, 82, 104, "#7A3B12"]], awning: ["#E87722", "#FFF8E7"] },
  // ゲームセンター: 紺地に水色・ピンクのネオン風。パチンコ: 赤地に黄帯（実物は派手な電飾看板が多い）
  "genre-game": { bg: '#14264C', bands: [["#E6007E", 164, 14], ["#29ABE2", 0, 10]], texts: [["GAME", 512, 82, 110, "#7FC4E8"]], awning: ["#14264C", "#1E3A6E"] },
  "genre-pachinko": { bg: '#C8102E', bands: [["#FFD400", 164, 28], ["#FFD400", 0, 12]], texts: [["パチンコ・スロット", 512, 84, 76, "#ffffff"]], awning: ["#C8102E", "#A30D25"] },
}


/**
 * 追加チェーンの看板デザイン（[地色, 文字色, ロゴ文字, 帯色, マーク?]）。
 * 件数順の拡大分とドミナント出店型は、実物の色・雰囲気に寄せた帯＋ロゴ文字で
 * 手続き生成する。実店舗名は下部の名前プレートで出す。
 */
const EXTRA_CHAIN_DESIGNS: Partial<Record<ShopChain, [string, string, string, string, ('cross')?]>> = {
  'yakiniku-like': ['#1a1a1a', '#ffffff', '焼肉ライク', '#E60012'],
  'ramen-jiro': ['#FFD400', '#1a1a1a', 'ラーメン二郎', '#1a1a1a'],
  'marugame': ['#ffffff', '#1a1a1a', '丸亀製麺', '#C8102E'],
  'hanamaru': ['#E87722', '#ffffff', 'はなまるうどん', '#ffffff'],
  'kagetsu': ['#1a1a1a', '#FFD400', 'らあめん花月嵐', '#E60012'],
  'yudetaro': ['#ffffff', '#C8102E', 'ゆで太郎', '#14264C'],
  'cando': ['#E6007E', '#ffffff', 'Can★Do', '#ffffff'],
  'subway': ['#007A3D', '#FFD400', 'SUBWAY', '#FFD400'],
  'yayoiken': ['#ffffff', '#7A3B12', 'やよい軒', '#C8102E'],
  'burger-king': ['#F5EBDC', '#502314', 'BURGER KING', '#D62300'],
  'maruetsu-full': ['#ffffff', '#009A44', 'マルエツ', '#E87722'],
  'muji': ['#7F0019', '#ffffff', '無印良品', '#ffffff'],
  'kohikan': ['#3B2314', '#F5EFE0', '珈琲館', '#C9A227'],
  'tenya': ['#C8102E', '#ffffff', 'てんや', '#FFD400'],
  'donki': ['#FFD400', '#1a1a1a', 'ドン・キホーテ', '#E60012'],
  'papas': ['#ffffff', '#E6007E', 'ぱぱす', '#E6007E', 'cross'],
  'tsutaya': ['#003B8F', '#ffffff', 'TSUTAYA', '#FFD400'],
  'baskin': ['#FCE4EC', '#E6007E', 'サーティワン', '#005BAC'],
  'ueshima': ['#1F3D2B', '#F5EFE0', '上島珈琲店', '#C9A227'],
  'bookoff': ['#FFD400', '#005BAC', 'BOOKOFF', '#005BAC'],
  'white-kyubin': ['#ffffff', '#005BAC', 'ホワイト急便', '#7FC4E8'],
  'katsuya': ['#C8102E', '#ffffff', 'かつや', '#FFD400'],
  'summit': ['#009A44', '#ffffff', 'サミット', '#FFD400'],
  'uomin': ['#14264C', '#ffffff', '魚民', '#C8102E'],
  'chiyoda-sushi': ['#14264C', '#ffffff', 'ちよだ鮨', '#C9A227'],
  'aoyama-flower': ['#ffffff', '#2E7A3A', '青山フラワーマーケット', '#F8BBD0'],
  'hanamasa': ['#C8102E', '#ffffff', '肉のハナマサ', '#FFD400'],
  'mister-donut': ['#ffffff', '#E60012', 'ミスタードーナツ', '#E60012'],
  'qb-house': ['#1a1a1a', '#ffffff', 'QB HOUSE', '#E60012'],
  'ikinari': ['#C8102E', '#ffffff', 'いきなり！ステーキ', '#FFD400'],
  'isomaru': ['#14264C', '#ffffff', '磯丸水産', '#E87722'],
  'cycle-spot': ['#ffffff', '#009A44', 'サイクルスポット', '#009A44'],
  'bamiyan': ['#C8102E', '#FFD400', 'バーミヤン', '#FFD400'],
  'okashi-machioka': ['#FFD400', '#E60012', 'おかしのまちおか', '#E60012'],
  'abc-mart': ['#1a1a1a', '#ffffff', 'ABC-MART', '#E60012'],
  'ok-store': ['#ffffff', '#E60012', 'オーケーストア', '#009A44'],
  'aoyama-cloth': ['#14264C', '#ffffff', '洋服の青山', '#C9A227'],
  'megane-super': ['#ffffff', '#C8102E', 'メガネスーパー', '#C8102E'],
  'gindaco': ['#C8102E', '#ffffff', '築地銀だこ', '#FFD400'],
  'hanko21': ['#ffffff', '#C8102E', 'はんこ屋さん21', '#C8102E'],
  'tokyu-store': ['#ffffff', '#E60012', '東急ストア', '#009A44'],
  'komeda': ['#ffffff', '#7A3B12', 'コメダ珈琲店', '#C8102E'],
  'seria': ['#ffffff', '#009A44', 'Seria', '#009A44'],
  'royal-host': ['#14264C', '#ffffff', 'ロイヤルホスト', '#C9A227'],
  'gyoza-ohsho': ['#C8102E', '#ffffff', '餃子の王将', '#FFD400'],
  'sushizanmai': ['#14264C', '#ffffff', 'すしざんまい', '#C8102E'],
  'nihon-chozai': ['#ffffff', '#009A44', '日本調剤', '#009A44', 'cross'],
  'pizza-hut': ['#C8102E', '#ffffff', 'Pizza Hut', '#ffffff'],
  'mekiki-ginji': ['#14264C', '#ffffff', '目利きの銀次', '#7FC4E8'],
  'ringer-hut': ['#ffffff', '#E87722', 'リンガーハット', '#009A44'],
  'tenkaippin': ['#1a1a1a', '#ffffff', '天下一品', '#C8102E'],
  'sushiro': ['#C8102E', '#ffffff', 'スシロー', '#FFD400'],
  'ymobile': ['#E60012', '#ffffff', 'Y!mobile', '#ffffff'],
  'teketeke': ['#FFD400', '#1a1a1a', 'てけてけ', '#E60012'],
  'gyomu-super': ['#009A44', '#ffffff', '業務スーパー', '#FFD400'],
  'on-yasai': ['#8B1E3F', '#ffffff', 'しゃぶしゃぶ温野菜', '#FFD400'],
  'kushikatsu-tanaka': ['#FFD400', '#1a1a1a', '串カツ田中', '#C8102E'],
  'kaldi': ['#1F3D2B', '#F5EFE0', 'KALDI', '#C9A227'],
  'bic-camera': ['#E60012', '#ffffff', 'ビックカメラ', '#FFD400'],
  'pepper-lunch': ['#C8102E', '#ffffff', 'Pepper Lunch', '#FFD400'],
  'hinoya': ['#C8102E', '#ffffff', '日乃屋カレー', '#FFD400'],
  'hoshino': ['#3B2314', '#F5EFE0', '星乃珈琲店', '#C9A227'],
  'accea': ['#ffffff', '#E87722', 'アクセア', '#E87722'],
  'aoki': ['#14264C', '#ffffff', 'AOKI', '#C9A227'],
  'hakuyosha': ['#ffffff', '#005BAC', '白洋舎', '#7FC4E8'],
  'cozy-corner': ['#ffffff', '#C8102E', '銀座コージーコーナー', '#C8102E'],
  'tengu-sakaba': ['#C8102E', '#ffffff', 'テング酒場', '#FFD400'],
  'osaka-ohsho': ['#FFD400', '#C8102E', '大阪王将', '#C8102E'],
  'three-f': ['#ffffff', '#009A44', 'スリーエフ', '#E87722'],
  'ganso-sushi': ['#14264C', '#ffffff', '元祖寿司', '#C8102E'],
  'olympic': ['#ffffff', '#005BAC', 'オリンピック', '#E60012'],
  'ippudo': ['#C8102E', '#ffffff', '一風堂', '#1a1a1a'],
  'kirahoshi': ['#ffffff', '#005BAC', 'きらぼし銀行', '#7FC4E8'],
  'kura-sushi': ['#ffffff', '#C8102E', 'くら寿司', '#C8102E'],
  'saboten': ['#1F3D2B', '#ffffff', 'さぼてん', '#C9A227'],
  'yoro-no-taki': ['#14264C', '#ffffff', '養老乃瀧', '#C9A227'],
  'donmaru': ['#14264C', '#ffffff', '丼丸', '#7FC4E8'],
  'seiyu': ['#ffffff', '#005BAC', '西友', '#E60012'],
  'negishi': ['#1F3D2B', '#ffffff', 'ねぎし', '#C9A227'],
  'piago': ['#ffffff', '#E60012', 'ピアゴ', '#009A44'],
  'ichiran': ['#1a1a1a', '#ffffff', '一蘭', '#C8102E'],
  'hanano-mai': ['#8B1E3F', '#ffffff', 'はなの舞', '#FFD400'],
  'fukushin': ['#FFD400', '#C8102E', '福しん', '#C8102E'],
  'disk-union': ['#1a1a1a', '#ffffff', 'disk union', '#FFD400'],
  'torafugu-tei': ['#14264C', '#ffffff', 'とらふぐ亭', '#C9A227'],
  'smbc-trust': ['#ffffff', '#009B4D', '三井住友信託銀行', '#009B4D'],
  'acom': ['#005BAC', '#ffffff', 'アコム', '#FFD400'],
  'gogo-curry': ['#FFD400', '#1a1a1a', 'ゴーゴーカレー', '#C8102E'],
  'higashi-nippon-bank': ['#ffffff', '#005BAC', '東日本銀行', '#7FC4E8'],
  'jojoen': ['#1a1a1a', '#C9A227', '叙々苑', '#C9A227'],
  'palette-plaza': ['#ffffff', '#E6007E', 'パレットプラザ', '#E6007E'],
  'yamazaki-shop': ['#ffffff', '#C8102E', 'ヤマザキショップ', '#C8102E'],
  'ikkakuya': ['#C8102E', '#ffffff', '壱角家', '#FFD400'],
  'peacock': ['#ffffff', '#009A44', 'ピーコックストア', '#009A44'],
  'ozeki': ['#ffffff', '#C8102E', 'オオゼキ', '#C8102E'],
  'first-kitchen': ['#ffffff', '#C8102E', 'ファーストキッチン', '#FFD400'],
  'uogashi': ['#14264C', '#ffffff', '魚がし日本一', '#7FC4E8'],
  'hub': ['#1F3D2B', '#ffffff', 'HUB', '#C8102E'],
  'thali-ya': ['#E87722', '#ffffff', 'ターリー屋', '#7A3B12'],
  'kisoji': ['#1F3D2B', '#F5EFE0', '木曽路', '#C9A227'],
  'gyushige': ['#1a1a1a', '#ffffff', '牛繁', '#C8102E'],
  'blue-bottle': ['#ffffff', '#29ABE2', 'Blue Bottle Coffee', '#29ABE2'],
  'yamaya': ['#ffffff', '#C8102E', 'やまや', '#C8102E'],
  'taishoken': ['#ffffff', '#C8102E', '大勝軒', '#14264C'],
  'reraku': ['#ffffff', '#009A44', 'Re.Ra.Ku', '#009A44'],
  'gu': ['#14264C', '#ffffff', 'GU', '#ffffff'],
  'yodobashi': ['#ffffff', '#E60012', 'ヨドバシカメラ', '#1a1a1a'],
  'comodi-iida': ['#ffffff', '#009A44', 'コモディイイダ', '#E87722'],
  'lotteria': ['#C8102E', '#ffffff', 'ロッテリア', '#FFD400'],
  'toritetsu': ['#3B2314', '#FFD400', 'とり鉄', '#E87722'],
  'shoya': ['#14264C', '#ffffff', '庄や', '#C8102E'],
  'poplar': ['#ffffff', '#009A44', 'ポプラ', '#E87722'],
  'kin-no-kura': ['#1a1a1a', '#FFD400', '金の蔵', '#FFD400'],
  'domadoma': ['#3B2314', '#ffffff', '土間土間', '#E87722'],
  'shirokiya': ['#8B1E3F', '#ffffff', '白木屋', '#FFD400'],
  'zara': ['#ffffff', '#1a1a1a', 'ZARA', '#1a1a1a'],
  'qol': ['#ffffff', '#009A44', 'クオール', '#009A44', 'cross'],
  'his': ['#005BAC', '#ffffff', 'HIS', '#FFD400'],
  'shimamura': ['#ffffff', '#C8102E', 'しまむら', '#C8102E'],
  'tsukada': ['#1F3D2B', '#ffffff', '塚田農場', '#E87722'],
  'wara-wara': ['#FFD400', '#C8102E', '笑笑', '#C8102E'],
  'geo': ['#FFD400', '#1a1a1a', 'ゲオ', '#1a1a1a'],
  'moyan': ['#1F3D2B', '#ffffff', 'もうやんカレー', '#E87722'],
  'nitori': ['#ffffff', '#009A44', 'ニトリ', '#009A44'],
  'megane-store': ['#ffffff', '#005BAC', 'メガネストアー', '#005BAC'],
  'shinpachi': ['#ffffff', '#7A3B12', 'しんぱち食堂', '#C8102E'],
  'cocos': ['#ffffff', '#C8102E', 'COCO\'S', '#FFD400'],
  'yanaka-coffee': ['#3B2314', '#F5EFE0', 'やなか珈琲店', '#C9A227'],
  'seijo-drug': ['#ffffff', '#009A44', 'セイジョー', '#009A44', 'cross'],
  'maruzen': ['#14264C', '#ffffff', '丸善', '#C9A227'],
  'fujiya': ['#ffffff', '#C8102E', '不二家', '#C8102E'],
  'mine-drug': ['#ffffff', '#005BAC', 'ミネドラッグ', '#E60012', 'cross'],
  'yamada-denki': ['#ffffff', '#005BAC', 'ヤマダデンキ', '#E60012'],
  'jtb': ['#C8102E', '#ffffff', 'JTB', '#ffffff'],
  'gucci': ['#1a1a1a', '#F5EFE0', 'GUCCI', '#C9A227'],
  'rakuten-mobile': ['#E60012', '#ffffff', '楽天モバイル', '#ffffff'],
  'hello-storage': ['#ffffff', '#E87722', 'ハローストレージ', '#E87722'],
  'ikkenme': ['#C8102E', '#ffffff', '一軒め酒場', '#FFD400'],
  'second-street': ['#ffffff', '#005BAC', 'セカンドストリート', '#FFD400'],
  'otakaraya': ['#FFD400', '#1a1a1a', 'おたからや', '#C8102E'],
  'naruto-taiyaki': ['#8B1E3F', '#ffffff', '鳴門鯛焼本舗', '#FFD400'],
  'yamauchi-nojo': ['#1F3D2B', '#ffffff', '山内農場', '#E87722'],
  'hakata-gekijo': ['#C8102E', '#ffffff', '博多劇場', '#FFD400'],
  'midori-no-madoguchi': ['#ffffff', '#009A44', 'みどりの窓口', '#009A44'],
  'matsu-no-ya': ['#FFC400', '#1a1a1a', '松のや', '#005BAC'],
  'sekai-no-yamachan': ['#FFD400', '#1a1a1a', '世界の山ちゃん', '#C8102E'],
  'becks': ['#1F3D2B', '#ffffff', 'BECK\'S COFFEE', '#E87722'],
  'kaburaya': ['#C8102E', '#ffffff', 'かぶら屋', '#FFD400'],
  'bunkado': ['#ffffff', '#009A44', '文化堂', '#E87722'],
  'segafredo': ['#1a1a1a', '#ffffff', 'Segafredo', '#C8102E'],
  'akafudado': ['#C8102E', '#ffffff', '赤札堂', '#FFD400'],
  'big-a': ['#ffffff', '#E60012', 'Big-A', '#005BAC'],
  'kutsu-senka': ['#ffffff', '#7A3B12', '靴専科', '#7A3B12'],
  'sakura-suisan': ['#14264C', '#ffffff', 'さくら水産', '#E87722'],
  'surugaya': ['#ffffff', '#C8102E', '駿河屋', '#C8102E'],
  'santoku': ['#ffffff', '#009A44', '三徳', '#009A44'],
  'bio-c-bon': ['#ffffff', '#2E7A3A', 'Bio c\' Bon', '#2E7A3A'],
  'chinmanya': ['#C8102E', '#FFD400', '陳麻家', '#FFD400'],
  'kyotaru': ['#14264C', '#ffffff', '京樽', '#C8102E'],
  'kaitori-daikichi': ['#FFD400', '#C8102E', '買取大吉', '#C8102E'],
  'hands': ['#ffffff', '#009A44', 'ハンズ', '#009A44'],
  'tsujita': ['#1a1a1a', '#ffffff', 'つじ田', '#C9A227'],
  'pony-cleaning': ['#ffffff', '#005BAC', 'ポニークリーニング', '#7FC4E8'],
  'uokin': ['#14264C', '#ffffff', '魚金', '#7FC4E8'],
  'iori-an': ['#ffffff', '#7A3B12', 'いろり庵きらく', '#009A44'],
  'k-books': ['#ffffff', '#E6007E', 'K-BOOKS', '#E6007E'],
  '3coins': ['#ffffff', '#1a1a1a', '3COINS', '#E6007E'],
  'goemon': ['#1F3D2B', '#F5EFE0', '洋麺屋五右衛門', '#C9A227'],
  'liberty-akiba': ['#1a1a1a', '#FFD400', 'リバティー', '#FFD400'],
  'animate-cafe': ['#ffffff', '#005BAC', 'アニメイトカフェ', '#7FC4E8'],
  'animate': ['#ffffff', '#005BAC', 'アニメイト', '#E60012'],
  'pc-comfull': ['#ffffff', '#005BAC', 'PCコンフル', '#E87722'],
  'card-labo': ['#1a1a1a', '#ffffff', 'カードラボ', '#E60012'],
  'tsukumo': ['#ffffff', '#E60012', 'ツクモ', '#1a1a1a'],
  'maidreamin': ['#FCE4EC', '#E6007E', 'めいどりーみん', '#E6007E'],
  'kutsu-daiwa': ['#ffffff', '#C8102E', '靴のダイワ', '#C8102E'],
  'funawa': ['#ffffff', '#8B1E3F', '舟和', '#C9A227'],
  'takarajima24': ['#FFD400', '#C8102E', '宝島24', '#C8102E'],
  'lashinbang': ['#ffffff', '#E87722', 'らしんばん', '#E87722'],
  'mandarake': ['#1a1a1a', '#ffffff', 'まんだらけ', '#C8102E'],
  'gamers': ['#ffffff', '#009A44', 'ゲーマーズ', '#009A44'],
  // ネットカフェ・ホテル・カラオケ・ラーメン/居酒屋チェーン（2026-12-24追加。
  // 実物の看板色・雰囲気に寄せた帯＋ロゴ文字）
  'kaikatsu-club': ['#14264C', '#FFD400', '快活CLUB', '#E60012'],
  'jiyu-kukan': ['#1a1a1a', '#ffffff', '自遊空間', '#E6007E'],
  'dice-netcafe': ['#ffffff', '#14264C', 'DiCE', '#E60012'],
  'apa-hotel': ['#1a1a1a', '#ffffff', 'アパホテル', '#C9A227'],
  'toyoko-inn': ['#005BAC', '#ffffff', '東横イン', '#7FC4E8'],
  'super-hotel': ['#14264C', '#ffffff', 'スーパーホテル', '#E87722'],
  'route-inn': ['#ffffff', '#C8102E', 'ホテルルートイン', '#14264C'],
  'dormy-inn': ['#3B2314', '#F5EFE0', 'ドーミーイン', '#C9A227'],
  'sotetsu-fresa': ['#14264C', '#ffffff', '相鉄フレッサイン', '#7FC4E8'],
  'keikyu-ex': ['#C8102E', '#ffffff', '京急EXイン', '#14264C'],
  'mystays': ['#1a1a1a', '#ffffff', 'ホテルマイステイズ', '#C9A227'],
  'daiwa-roynet': ['#14264C', '#ffffff', 'ダイワロイネットホテル', '#7FC4E8'],
  'richmond-hotel': ['#3B2314', '#F5EFE0', 'リッチモンドホテル', '#C9A227'],
  'manekineko': ['#E60012', '#ffffff', 'カラオケまねきねこ', '#FFD400'],
  'big-echo': ['#14264C', '#ffffff', 'カラオケ ビッグエコー', '#E6007E'],
  'karaoke-kan': ['#C8102E', '#FFD400', 'カラオケ館', '#14264C'],
  'cote-dazur': ['#7FC4E8', '#14264C', 'コート・ダジュール', '#ffffff'],
  'utahiroba': ['#E87722', '#ffffff', 'カラオケ歌広場', '#14264C'],
  'karaoke-banban': ['#FFD400', '#1a1a1a', 'カラオケBanBan', '#E60012'],
  'karaoke-tetsujin': ['#1a1a1a', '#FFD400', 'カラオケの鉄人', '#E60012'],
  'joysound': ['#E6007E', '#ffffff', 'JOYSOUND', '#14264C'],
  'shidax': ['#ffffff', '#E60012', 'シダックス', '#14264C'],
  'karaoke-mac': ['#009A44', '#ffffff', 'カラオケマック', '#FFD400'],
  'club-dam': ['#14264C', '#ffffff', 'カラオケCLUB DAM', '#E6007E'],
  'pasela': ['#1a1a1a', '#C9A227', 'パセラ', '#7F0019'],
  'yamaokaya': ['#C8102E', '#ffffff', 'ラーメン山岡家', '#FFD400'],
  'korakuen': ['#ffffff', '#E60012', '幸楽苑', '#009A44'],
  'rairaitei': ['#FFD400', '#C8102E', '来来亭', '#1a1a1a'],
  'machida-shoten': ['#C8102E', '#ffffff', '町田商店', '#1a1a1a'],
  'konshinya': ['#1a1a1a', '#FFD400', '横浜家系ラーメン 魂心家', '#C8102E'],
  'ramen-shop': ['#C8102E', '#ffffff', 'ラーメンショップ', '#FFD400'],
  'kurumaya': ['#E87722', '#ffffff', 'くるまやラーメン', '#C8102E'],
  'dosanko': ['#ffffff', '#C8102E', 'どさん子', '#14264C'],
  'mouko-tanmen': ['#C8102E', '#FFD400', '蒙古タンメン中本', '#1a1a1a'],
  'butayama': ['#FFD400', '#1a1a1a', 'ラーメン豚山', '#C8102E'],
  'kairikiya': ['#14264C', '#ffffff', 'ラーメン魁力屋', '#C9A227'],
  'marugen-ramen': ['#C8102E', '#ffffff', '丸源ラーメン', '#FFD400'],
  'tadokoro-shoten': ['#3B2314', '#F5EFE0', '麺場 田所商店', '#C8102E'],
  'iekei-ramen': ['#C8102E', '#ffffff', '横浜家系ラーメン', '#FFD400'],
  'bankara': ['#1a1a1a', '#ffffff', '東京豚骨拉麺ばんから', '#C8102E'],
  'yaro-ramen': ['#FFD400', '#1a1a1a', '野郎ラーメン', '#C8102E'],
  'menya-musashi': ['#1a1a1a', '#ffffff', '麺屋武蔵', '#C9A227'],
  'mita-seimen': ['#14264C', '#ffffff', '三田製麺所', '#C8102E'],
  'kamukura': ['#ffffff', '#C8102E', 'どうとんぼり神座', '#009A44'],
  'yoshusyonin': ['#C8102E', '#FFD400', '揚州商人', '#14264C'],
  'afuri': ['#ffffff', '#1a1a1a', 'AFURI', '#E60012'],
  'ore-ryu': ['#14264C', '#ffffff', '俺流塩らーめん', '#7FC4E8'],
  'misokuma': ['#E87722', '#ffffff', '東京味噌らーめん みそ熊', '#3B2314'],
  'harukiya': ['#ffffff', '#1a1a1a', '春木屋', '#C8102E'],
  'koshu-ichiba': ['#C8102E', '#ffffff', '広州市場', '#FFD400'],
  'keika': ['#1a1a1a', '#ffffff', '桂花ラーメン', '#C9A227'],
  'hakata-tenjin': ['#C8102E', '#ffffff', '博多天神', '#FFD400'],
  'bannai': ['#ffffff', '#C8102E', '喜多方ラーメン坂内', '#14264C'],
  'aoba-ramen': ['#14264C', '#ffffff', '中華そば青葉', '#C9A227'],
  'miraizaka': ['#E87722', '#ffffff', 'ミライザカ', '#14264C'],
  'torimero': ['#C8102E', '#ffffff', '三代目鳥メロ', '#FFD400'],
  'sennen-no-utage': ['#14264C', '#F5EFE0', '千年の宴', '#C9A227'],
  'ogiya': ['#C8102E', '#ffffff', '備長扇屋', '#FFD400'],
  'akikichi': ['#FFD400', '#C8102E', 'やきとりの名門 秋吉', '#1a1a1a'],
  'shinjidai': ['#ffffff', '#C8102E', '新時代', '#14264C'],
  'dandadan': ['#C8102E', '#ffffff', '肉汁餃子のダンダダン', '#FFD400'],
  'yonjuhachi': ['#14264C', '#ffffff', '四十八漁場', '#7FC4E8'],
  'banpaiya': ['#ffffff', '#1a1a1a', '晩杯屋', '#C8102E'],
  'kandaya': ['#ffffff', '#C8102E', '神田屋', '#14264C'],
  'watami': ['#14264C', '#ffffff', '和民', '#C8102E'],
  'toriyoshi': ['#3B2314', '#F5EFE0', '鳥良', '#C8102E'],
  'kushitori': ['#C8102E', '#ffffff', '串鳥', '#FFD400'],
  'dengana': ['#FFD400', '#1a1a1a', '串カツでんがな', '#C8102E'],
  // チェーン抜け漏れ監査で追加（2026-12-24。色は実物の看板の雰囲気に寄せた帯＋ロゴ文字）
  'gattensushi': ['#ffffff', '#14264C', 'がってん寿司', '#C8102E'],
  'hanaya-yohei': ['#3B2314', '#F5EFE0', '華屋与兵衛', '#C9A227'],
  'kase-souko': ['#ffffff', '#005BAC', '加瀬倉庫', '#E87722'],
  'asahi-shinkin': ['#ffffff', '#005BAC', '朝日信用金庫', '#E87722'],
  'shiba-shinkin': ['#ffffff', '#005BAC', '芝信用金庫', '#29ABE2'],
  'tokyo-shinkin': ['#ffffff', '#005BAC', '東京信用金庫', '#7FC4E8'],
  'saitamaken-shinkin': ['#ffffff', '#009A44', '埼玉縣信用金庫', '#FFC400'],
  'hanno-shinkin': ['#ffffff', '#2E7A3A', '飯能信用金庫', '#8DC63F'],
  'towa-bank': ['#ffffff', '#005BAC', '東和銀行', '#29ABE2'],
  'ja-bank': ['#ffffff', '#009A44', 'JAバンク', '#FFC400'],
  'megane-drug': ['#ffffff', '#14264C', 'メガネドラッグ', '#C8102E'],
  'anan-yakiniku': ['#1a1a1a', '#ffffff', '安安', '#E60012'],
  'hasegawa': ['#ffffff', '#14264C', 'はせがわ', '#C9A227'],
  'yamaguchi-pharmacy': ['#ffffff', '#009A44', 'ヤマグチ薬局', '#FFC400', 'cross'],
  'mammachao': ['#ffffff', '#29ABE2', 'マンマチャオ', '#FFD400'],
  'chinrai': ['#ffffff', '#C8102E', '珍来', '#FFD400'],
  'kozo-sushi': ['#ffffff', '#C8102E', '小僧寿し', '#14264C'],
  'hac-drug': ['#ffffff', '#E60012', 'HACドラッグ', '#FFD400', 'cross'],
  'teruru': ['#ffffff', '#E6007E', 'テルル', '#29ABE2'],
  'laundry-depot': ['#ffffff', '#29ABE2', 'コインランドリーデポ', '#FFD400'],
  'tanabe-pharmacy': ['#ffffff', '#005BAC', '田辺薬局', '#7FC4E8', 'cross'],
  'kobac': ['#ffffff', '#E60012', 'コバック', '#FFD400'],
  'gap': ['#14264C', '#ffffff', 'Gap', '#14264C'],
  'tsutsumi': ['#ffffff', '#C8102E', 'ツツミ', '#C9A227'],
  'sumire-pharmacy': ['#ffffff', '#5B2C83', 'すみれ薬局', '#F8BBD0', 'cross'],
  'cosmo-pharmacy': ['#ffffff', '#005BAC', 'コスモ薬局', '#29ABE2', 'cross'],
  'renge-shokudo': ['#ffffff', '#C8102E', 'れんげ食堂 Toshu', '#FFD400'],
  'suehirokan': ['#1a1a1a', '#ffffff', 'スエヒロ館', '#E60012'],
  'karada-factory': ['#ffffff', '#009A8C', 'カラダファクトリー', '#7FC4E8'],
  'araiya-honpo': ['#ffffff', '#29ABE2', '洗い屋本舗', '#FFD400'],
  'yuzuan': ['#ffffff', '#2E7A3A', 'ゆず庵', '#FFC400'],
  'curtain-oukoku': ['#ffffff', '#E6007E', 'カーテンじゅうたん王国', '#FFD400'],
  'family-cut': ['#ffffff', '#E6007E', 'ファミリーカット1000', '#29ABE2'],
  'nissei-pharmacy': ['#ffffff', '#009A44', '日生薬局', '#FFC400', 'cross'],
  'hakkosha': ['#ffffff', '#005BAC', '白光舎', '#7FC4E8'],
  'minmin-yakiniku': ['#1a1a1a', '#ffffff', '味ん味ん', '#E60012'],
  'joshuuya': ['#ffffff', '#005BAC', '上州屋', '#E60012'],
  'zoff': ['#ffffff', '#1a1a1a', 'Zoff', '#29ABE2'],
  'royal-home': ['#ffffff', '#005BAC', 'ロイヤルホームセンター', '#E87722'],
  'seisen-top': ['#ffffff', '#C8102E', '生鮮市場TOP', '#FFC400'],
  'takakuramachi-coffee': ['#3B2314', '#F5EFE0', '高倉町珈琲', '#C9A227'],
  'kaisan-misakiko': ['#14264C', '#ffffff', '海鮮三崎港', '#C8102E'],
  'jeansmate': ['#ffffff', '#14264C', 'ジーンズメイト', '#E60012'],
  'saint-germain': ['#ffffff', '#7A3B12', 'サンジェルマン', '#C8102E'],
  'baluko': ['#ffffff', '#14264C', 'Baluko Laundry Place', '#29ABE2'],
  'usachan-cleaning': ['#ffffff', '#E6007E', 'うさちゃんクリーニング', '#F8BBD0'],
  'hoken-no-madoguchi': ['#ffffff', '#E87722', 'ほけんの窓口', '#005BAC'],
  'yamato': ['#ffffff', '#009A44', 'ヤマト運輸', '#FFD400'],
  'sagawa': ['#ffffff', '#005BAC', '佐川急便', '#29ABE2'],
  // チェーン抜け漏れ監査で追加（2026-12-24。色は実物の看板の雰囲気に寄せた帯＋ロゴ文字）
  'create-sd': ['#ffffff', '#009A44', 'クリエイトSD', '#E60012', 'cross'],
  'sakura-pharmacy': ['#ffffff', '#E6007E', 'さくら薬局', '#F8BBD0', 'cross'],
  'welpark': ['#ffffff', '#009A44', 'ウェルパーク', '#7FC4E8', 'cross'],
  'ain-pharmacy': ['#ffffff', '#005BAC', 'アイン薬局', '#29ABE2', 'cross'],
  'hack-drug': ['#ffffff', '#E60012', 'ハックドラッグ', '#FFD400', 'cross'],
  'yakuju': ['#ffffff', '#2E7A3A', '薬樹薬局', '#8DC63F', 'cross'],
  'aisei-pharmacy': ['#ffffff', '#005BAC', 'アイセイ薬局', '#7FC4E8', 'cross'],
  'fitcare-depot': ['#ffffff', '#E87722', 'フィットケアデポ', '#009A44', 'cross'],
  'cosmos-drug': ['#ffffff', '#E60012', 'ドラッグストア コスモス', '#FFD400', 'cross'],
  'seki-drug': ['#ffffff', '#005BAC', 'ドラッグストア セキ', '#E60012', 'cross'],
  'sogou-pharmacy': ['#ffffff', '#009A8C', 'そうごう薬局', '#7FC4E8', 'cross'],
  'kawachi': ['#ffffff', '#E60012', 'カワチ薬品', '#005BAC', 'cross'],
  'yacks-drug': ['#ffffff', '#009A44', 'ヤックスドラッグ', '#FFD400', 'cross'],
  'kirindo': ['#ffffff', '#E60012', 'キリン堂', '#FFD400', 'cross'],
  'smile-drug': ['#ffffff', '#E87722', 'スマイル薬局', '#FFD400', 'cross'],
  'himawari-pharmacy': ['#ffffff', '#E87722', 'ひまわり薬局', '#FFD400', 'cross'],
  'inageya': ['#ffffff', '#009A44', 'いなげや', '#E60012'],
  'yaoko': ['#ffffff', '#009A44', 'ヤオコー', '#FFC400'],
  'yokado': ['#ffffff', '#005BAC', 'イトーヨーカドー', '#E60012'],
  'coop': ['#ffffff', '#009A44', 'コープ', '#FFC400'],
  'belc': ['#ffffff', '#C8102E', 'ベルク', '#FFC400'],
  'belx': ['#C8102E', '#ffffff', 'ベルクス', '#1a1a1a'],
  'acolle': ['#ffffff', '#E87722', 'アコレ', '#009A44'],
  'jason': ['#ffffff', '#E60012', 'ジェーソン', '#005BAC'],
  'tobu-store': ['#ffffff', '#005BAC', '東武ストア', '#29ABE2'],
  'lopia': ['#ffffff', '#C8102E', 'ロピア', '#FFD400'],
  'kasumi': ['#ffffff', '#009A44', 'カスミ', '#FFC400'],
  'sotetsu-rosen': ['#ffffff', '#005BAC', '相鉄ローゼン', '#29ABE2'],
  'mamiymart': ['#ffffff', '#C8102E', 'マミーマート', '#FFC400'],
  'daiei': ['#ffffff', '#E87722', 'ダイエー', '#E87722'],
  'maxvalu': ['#ffffff', '#009A44', 'マックスバリュ', '#E60012'],
  'beisia': ['#ffffff', '#C8102E', 'ベイシア', '#005BAC'],
  'aoba-foods': ['#ffffff', '#009A44', '食品館あおば', '#FFD400'],
  'wais-mart': ['#ffffff', '#005BAC', 'ワイズマート', '#29ABE2'],
  'super-value': ['#ffffff', '#E60012', 'スーパーバリュー', '#FFD400'],
  'super-alps': ['#ffffff', '#005BAC', 'スーパーアルプス', '#E60012'],
  'gourmet-city': ['#ffffff', '#009A44', 'グルメシティ', '#FFC400'],
  'sanwa-super': ['#ffffff', '#005BAC', '三和', '#29ABE2'],
  'odakyu-ox': ['#ffffff', '#005BAC', 'Odakyu OX', '#29ABE2'],
  'lincos': ['#14264C', '#ffffff', 'リンコス', '#C9A227'],
  'japan-meat': ['#ffffff', '#C8102E', 'ジャパンミート', '#FFD400'],
  'big-yosan': ['#ffffff', '#E60012', 'ビッグヨーサン', '#FFD400'],
  'libre-keisei': ['#ffffff', '#009A44', 'リブレ京成', '#FFC400'],
  'landrome': ['#ffffff', '#009A44', 'ランドロームフードマーケット', '#E87722'],
  'shoi-kago': ['#ffffff', '#2E7A3A', 'しょいか〜ご', '#FFC400'],
  'esupotto': ['#ffffff', '#005BAC', 'エスポット', '#E60012'],
  'keikyu-store': ['#ffffff', '#005BAC', '京急ストア', '#E60012'],
  'fuji-super': ['#ffffff', '#005BAC', 'フジ', '#29ABE2'],
  'ecos': ['#ffffff', '#009A44', 'エコス', '#FFC400'],
  'hamasushi': ['#ffffff', '#C8102E', 'はま寿司', '#14264C'],
  'yumean': ['#3B2314', '#F5EFE0', '夢庵', '#C9A227'],
  'anrakutei': ['#1a1a1a', '#ffffff', '安楽亭', '#E60012'],
  'shabuyo': ['#ffffff', '#2E7A3A', 'しゃぶ葉', '#8DC63F'],
  'choshimaru': ['#14264C', '#ffffff', '銚子丸', '#C8102E'],
  'tonden': ['#ffffff', '#7A3B12', 'とんでん', '#C8102E'],
  'bikkuri-donkey': ['#3B2314', '#FFD400', 'びっくりドンキー', '#E87722'],
  'jolly-pasta': ['#ffffff', '#C8102E', 'ジョリーパスタ', '#009A44'],
  'yakiniku-king': ['#1a1a1a', '#FFD400', '焼肉きんぐ', '#E60012'],
  'pizza-la': ['#ffffff', '#C8102E', 'ピザーラ', '#009A44'],
  'kappasushi': ['#ffffff', '#009A44', 'かっぱ寿司', '#C8102E'],
  'yamada-udon': ['#ffffff', '#C8102E', '山田うどん', '#FFD400'],
  'gyoza-manshu': ['#ffffff', '#C8102E', 'ぎょうざの満洲', '#FFD400'],
  'karayama': ['#ffffff', '#C8102E', 'からやま', '#1a1a1a'],
  'steak-gusto': ['#14264C', '#ffffff', 'ステーキガスト', '#C8102E'],
  'bigboy': ['#ffffff', '#C8102E', 'ビッグボーイ', '#14264C'],
  'michitonbori': ['#ffffff', '#C8102E', '道とん堀', '#FFD400'],
  'steak-no-don': ['#ffffff', '#C8102E', 'ステーキのどん', '#3B2314'],
  'aji-no-mingei': ['#3B2314', '#F5EFE0', '味の民芸', '#C9A227'],
  'kiyoken': ['#ffffff', '#C8102E', '崎陽軒', '#14264C'],
  'yataizushi': ['#14264C', '#ffffff', 'や台ずし', '#C8102E'],
  'aiya': ['#14264C', '#F5EFE0', '藍屋', '#C9A227'],
  'wako': ['#ffffff', '#1a1a1a', 'とんかつ和幸', '#C8102E'],
  'gin-no-sara': ['#14264C', '#ffffff', '銀のさら', '#C9A227'],
  'washoku-sato': ['#ffffff', '#7A3B12', '和食さと', '#C8102E'],
  'olive-no-oka': ['#ffffff', '#2E7A3A', 'オリーブの丘', '#C8102E'],
  'popolamama': ['#ffffff', '#C8102E', 'ポポラマーマ', '#009A44'],
  'karayoshi': ['#ffffff', '#C8102E', 'から好し', '#FFD400'],
  'uobei': ['#ffffff', '#C8102E', '魚べい', '#14264C'],
  'bronco-billy': ['#3B2314', '#F5EFE0', 'ブロンコビリー', '#C8102E'],
  'sutadon': ['#C8102E', '#ffffff', '伝説のすた丼屋', '#FFD400'],
  'musashino-mori': ['#2E4A2E', '#F5EFE0', 'むさしの森珈琲', '#C9A227'],
  'hakone-soba': ['#ffffff', '#14264C', '箱根そば', '#C8102E'],
  'tengu-izakaya': ['#1a1a1a', '#ffffff', '天狗', '#C8102E'],
  'yakitori-daikichi': ['#ffffff', '#C8102E', 'やきとり大吉', '#FFD400'],
  'chateraise': ['#ffffff', '#7A3B12', 'シャトレーゼ', '#C8102E'],
  'vie-de-france': ['#ffffff', '#14264C', 'ヴィ・ド・フランス', '#C8102E'],
  'little-mermaid': ['#ffffff', '#005BAC', 'リトルマーメイド', '#7FC4E8'],
  'hokka-hokka-tei': ['#ffffff', '#E60012', 'ほっかほっか亭', '#FFD400'],
  'gongcha': ['#C8102E', '#ffffff', '貢茶', '#1a1a1a'],
  'workman': ['#005BAC', '#ffffff', 'ワークマン', '#FFD400'],
  'nishimatsuya': ['#ffffff', '#E6007E', '西松屋', '#7FC4E8'],
  'megane-ichiba': ['#ffffff', '#14264C', '眼鏡市場', '#C8102E'],
  'hardoff': ['#ffffff', '#005BAC', 'ハードオフ', '#FFD400'],
  'offhouse': ['#ffffff', '#009A44', 'オフハウス', '#FFD400'],
  'hobbyoff': ['#ffffff', '#E6007E', 'ホビーオフ', '#FFD400'],
  'cyclebase-asahi': ['#ffffff', '#005BAC', 'サイクルベースあさひ', '#E60012'],
  'tokyo-kutsu': ['#ffffff', '#C8102E', '東京靴流通センター', '#14264C'],
  'nojima': ['#ffffff', '#005BAC', 'ノジマ', '#FFD400'],
  'dcm': ['#ffffff', '#E87722', 'DCM', '#009A44'],
  'yellowhat': ['#FFD400', '#1a1a1a', 'イエローハット', '#E60012'],
  'tirekan': ['#ffffff', '#C8102E', 'タイヤ館', '#14264C'],
  'autobacs': ['#ffffff', '#E60012', 'オートバックス', '#14264C'],
  'kitamura': ['#ffffff', '#005BAC', 'カメラのキタムラ', '#E60012'],
  'konaka': ['#14264C', '#ffffff', 'コナカ', '#C9A227'],
  'seocycle': ['#ffffff', '#009A44', 'セオサイクル', '#FFD400'],
  'kohnan': ['#ffffff', '#009A44', 'コーナン', '#FFD400'],
  'cainz': ['#ffffff', '#009A44', 'カインズ', '#009A44'],
  'kojima': ['#ffffff', '#005BAC', 'コジマ×ビックカメラ', '#E60012'],
  'pasios': ['#ffffff', '#E6007E', 'パシオス', '#7FC4E8'],
  'loft': ['#FFD400', '#1a1a1a', 'ロフト', '#1a1a1a'],
  'rirakuru': ['#ffffff', '#009A8C', 'りらくる', '#7FC4E8'],
  'treasure-factory': ['#ffffff', '#005BAC', 'トレジャー・ファクトリー', '#FFD400'],
  'gulliver': ['#ffffff', '#005BAC', 'ガリバー', '#E60012'],
  'red-baron': ['#ffffff', '#C8102E', 'レッドバロン', '#1a1a1a'],
  'golf-partner': ['#ffffff', '#009A44', 'ゴルフパートナー', '#FFD400'],
  'car-conveni': ['#ffffff', '#E87722', 'カーコンビニ倶楽部', '#005BAC'],
  'honeys': ['#ffffff', '#E6007E', 'Honeys', '#F8BBD0'],
  'jins': ['#ffffff', '#1a1a1a', 'JINS', '#C8102E'],
  'pc-depot': ['#ffffff', '#005BAC', 'PCデポ', '#E87722'],
  'hm': ['#ffffff', '#C8102E', 'H&M', '#C8102E'],
  'avail': ['#ffffff', '#E6007E', 'アベイル', '#7FC4E8'],
  'birthday': ['#ffffff', '#E87722', 'バースデイ', '#7FC4E8'],
  'toysrus': ['#ffffff', '#005BAC', 'トイザらス', '#E60012'],
  'akachan-honpo': ['#ffffff', '#E6007E', 'アカチャンホンポ', '#FFD400'],
  'shimachu': ['#ffffff', '#005BAC', '島忠ホームズ', '#E60012'],
  'vivahome': ['#ffffff', '#0B4F7A', 'ビバホーム', '#E87722'],
  'paris-miki': ['#ffffff', '#14264C', 'パリミキ', '#C9A227'],
  'upgarage': ['#ffffff', '#E60012', 'アップガレージ', '#1a1a1a'],
  'sanki': ['#ffffff', '#E6007E', 'サンキ', '#FFD400'],
  'watts': ['#ffffff', '#E6007E', 'ワッツ', '#FFD400'],
  'earth-hair': ['#1a1a1a', '#ffffff', 'EARTH', '#C9A227'],
  'ash-hair': ['#ffffff', '#1a1a1a', 'Ash', '#E6007E'],
  'joshin': ['#ffffff', '#E60012', 'ジョーシン', '#FFD400'],
  'edion': ['#ffffff', '#005BAC', 'エディオン', '#29ABE2'],
  'ks-denki': ['#ffffff', '#E87722', 'ケーズデンキ', '#E87722'],
  'tackleberry': ['#ffffff', '#005BAC', 'タックルベリー', '#FFD400'],
  'kumazawa-books': ['#ffffff', '#14264C', 'くまざわ書店', '#C9A227'],
  'bunkyodo': ['#ffffff', '#005BAC', '文教堂', '#E87722'],
  'yurindo': ['#ffffff', '#14264C', '有隣堂', '#C9A227'],
  'miraiya-books': ['#ffffff', '#009A44', '未来屋書店', '#FFD400'],
  'shimamura-music': ['#ffffff', '#1a1a1a', '島村楽器', '#C9A227'],
  'shu-plaza': ['#ffffff', '#E60012', 'シュープラザ', '#14264C'],
  'mister-tireman': ['#ffffff', '#005BAC', 'ミスタータイヤマン', '#FFD400'],
  'swallow-cleaning': ['#ffffff', '#005BAC', 'スワローチェーン', '#7FC4E8'],
  'takarakuji': ['#ffffff', '#C8102E', '宝くじ', '#FFD400'],
  'thanks-conveni': ['#ffffff', '#009A44', 'サンクス', '#E87722'],
  'taito-station': ['#ffffff', '#0B4EA2', 'タイトーステーション', '#E60012'],
  'gigo': ['#171717', '#FF7A00', 'GiGO', '#FF7A00'],
  'round1': ['#D7000F', '#ffffff', 'ラウンドワン', '#005BAC'],
  'yokohama-bank': ['#ffffff', '#005BAC', '横浜銀行', '#29ABE2'],
  'chiba-bank': ['#ffffff', '#009A44', '千葉銀行', '#FFC400'],
  'keiyo-bank': ['#ffffff', '#005BAC', '京葉銀行', '#7FC4E8'],
  'musashino-bank': ['#ffffff', '#009A44', '武蔵野銀行', '#FFC400'],
  'chiba-kogyo-bank': ['#ffffff', '#005BAC', '千葉興業銀行', '#29ABE2'],
  'joyo-bank': ['#ffffff', '#005BAC', '常陽銀行', '#7FC4E8'],
  'suruga-bank': ['#ffffff', '#005BAC', 'スルガ銀行', '#E60012'],
  'kanagawa-bank': ['#ffffff', '#005BAC', '神奈川銀行', '#29ABE2'],
  'tama-shinkin': ['#ffffff', '#005BAC', '多摩信用金庫', '#E87722'],
  'jonan-shinkin': ['#ffffff', '#009A44', '城南信用金庫', '#FFC400'],
  'johoku-shinkin': ['#ffffff', '#005BAC', '城北信用金庫', '#29ABE2'],
  'seibu-shinkin': ['#ffffff', '#005BAC', '西武信用金庫', '#7FC4E8'],
  'yokohama-shinkin': ['#ffffff', '#005BAC', '横浜信用金庫', '#29ABE2'],
  'sawayaka-shinkin': ['#ffffff', '#29ABE2', 'さわやか信用金庫', '#8DC63F'],
  'tokyo-higashi-shinkin': ['#ffffff', '#005BAC', '東京東信用金庫', '#E87722'],
  'chiba-shinkin': ['#ffffff', '#009A44', '千葉信用金庫', '#FFC400'],
  'kawasaki-shinkin': ['#ffffff', '#005BAC', '川崎信用金庫', '#29ABE2'],
  'ome-shinkin': ['#ffffff', '#2E7A3A', '青梅信用金庫', '#8DC63F'],
  'anytime-fitness': ['#5B2C83', '#ffffff', 'エニタイムフィットネス', '#E6007E'],
  'chocozap': ['#FFD400', '#1a1a1a', 'chocoZAP', '#E6007E'],
  'curves': ['#ffffff', '#E6007E', 'カーブス', '#8DC63F'],
  'konami-sports': ['#ffffff', '#005BAC', 'コナミスポーツクラブ', '#E60012'],
  'joyfit': ['#ffffff', '#E87722', 'ジョイフィット', '#FFD400'],
  'fastgym24': ['#1a1a1a', '#ffffff', 'FASTGYM24', '#E60012'],
  'nippon-rentacar': ['#ffffff', '#E60012', 'ニッポンレンタカー', '#005BAC'],
  'toyota-rentacar': ['#ffffff', '#E60012', 'トヨタレンタカー', '#1a1a1a'],
  'orix-rentacar': ['#ffffff', '#005BAC', 'オリックスレンタカー', '#E60012'],
  'nissan-rentacar': ['#ffffff', '#C8102E', '日産レンタカー', '#14264C'],
  'niconico-rentacar': ['#FFD400', '#1a1a1a', 'ニコニコレンタカー', '#E60012'],
  'times-car': ['#FFD400', '#1a1a1a', 'タイムズカー', '#1a1a1a'],
  'pitat-house': ['#ffffff', '#E87722', 'ピタットハウス', '#005BAC'],
  'able': ['#ffffff', '#E60012', 'エイブル', '#005BAC'],
  'apaman-shop': ['#ffffff', '#E60012', 'アパマンショップ', '#FFD400'],
  'mitsui-rehouse': ['#ffffff', '#C8102E', '三井のリハウス', '#14264C'],
  'century21': ['#14264C', '#C9A227', 'センチュリー21', '#C9A227'],
  'town-housing': ['#ffffff', '#005BAC', 'タウンハウジング', '#29ABE2'],
  'tokyu-livable': ['#ffffff', '#005BAC', '東急リバブル', '#E60012'],
  'houscom': ['#ffffff', '#009A44', 'ハウスコム', '#FFD400'],
  'homemate': ['#ffffff', '#E87722', 'ホームメイト', '#005BAC'],
  'sumitomo-sales': ['#ffffff', '#005BAC', '住友不動産販売', '#29ABE2'],
  'kumon': ['#ffffff', '#29ABE2', 'KUMON', '#8DC63F'],
  'meiko-gijuku': ['#ffffff', '#005BAC', '明光義塾', '#FFD400'],
  'rinkai-seminar': ['#ffffff', '#005BAC', '臨海セミナー', '#E60012'],
  'school-ie': ['#ffffff', '#E87722', 'スクールIE', '#005BAC'],
  'shonan-zemi': ['#ffffff', '#005BAC', '湘南ゼミナール', '#29ABE2'],
  'eiko-zemi': ['#ffffff', '#009A44', '栄光ゼミナール', '#FFC400'],
  'waseda-academy': ['#ffffff', '#7F0019', '早稲田アカデミー', '#C9A227'],
  'itto': ['#ffffff', '#005BAC', 'ITTO個別指導学院', '#FFD400'],
  'tokyo-kobetsu': ['#ffffff', '#005BAC', '東京個別指導学院', '#29ABE2'],
  'ichishin': ['#ffffff', '#005BAC', '市進学院', '#E60012'],
  'toshin': ['#ffffff', '#005BAC', '東進衛星予備校', '#FFD400'],
  'nova': ['#ffffff', '#E6007E', 'NOVA', '#29ABE2'],
  'yamaha-music': ['#ffffff', '#5B2C83', 'ヤマハ音楽教室', '#E6007E'],
  // ガソリンスタンド系列（2026-12-24追加。ポール看板の帯＋ロゴ文字。
  // 実物のブランドカラーに寄せた手続き生成で、ロゴ画像は使わない）
  'eneos': ['#ffffff', '#E60012', 'ENEOS', '#F39800'],
  'apollo-station': ['#ffffff', '#C8102E', 'apollostation', '#1a1a1a'],
  'cosmo-oil': ['#005BAC', '#ffffff', 'COSMO', '#E60012'],
  'idemitsu': ['#E60012', '#ffffff', '出光 IDEMITSU', '#ffffff'],
  'shell': ['#FFD400', '#C8102E', 'Shell', '#C8102E'],
  'kygnus': ['#ffffff', '#005BAC', 'キグナス石油', '#E60012'],
  'esso': ['#ffffff', '#005BAC', 'ESSO', '#E60012'],
  'mobil': ['#ffffff', '#005BAC', 'Mobil', '#E60012'],
  'general-oil': ['#009A44', '#ffffff', 'ゼネラル石油', '#FFD400'],
  'ja-ss': ['#009A44', '#ffffff', 'JA-SS', '#F39800'],
  'usami': ['#C8102E', '#ffffff', '宇佐美', '#ffffff'],
  'mitsui-oil': ['#005BAC', '#ffffff', '三井石油', '#7FC4E8'],
  'jomo': ['#009A44', '#ffffff', 'JOMO', '#E60012'],
}
for (const [id, [bg, fg, label, accent, mark]] of Object.entries(EXTRA_CHAIN_DESIGNS)) {
  const size = label.length <= 4 ? 118 : label.length <= 6 ? 100 : label.length <= 8 ? 84 : label.length <= 10 ? 70 : 58
  CHAIN_DESIGNS[id as ShopChain] = {
    bg,
    bands: [[accent, 164, 28]],
    texts: [[label, mark ? 590 : 512, 80, size, fg]],
    awning: [bg, accent],
    ...(mark ? { mark } : {}),
  }
}

// チェーン看板・日よけの元絵もキャッシュしない（層へ写した直後に破棄される。
// 以前は約130チェーン分で CPU 側に約98MiB の Canvas が残り続けていた）
/**
 * チェーンの看板帯。店先の幅は店ごとに違う（中央値5.5m・高さ1.15m）ので、
 * ロゴは中央（セブンは左寄り）に置き、左右は帯を伸ばして幅の違いを吸収する。
 */
export function chainSignTexture(chain: ShopChain, width = 1024, height = 192): THREE.CanvasTexture {
  const W = 1024
  const H = 192
  const [c, ctx] = canvas(width, height)
  ctx.scale(width / W, height / H)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const band = (color: string, y: number, h: number, x0 = 0, x1 = W) => {
    ctx.fillStyle = color
    ctx.fillRect(x0, y, x1 - x0, h)
  }
  const design = CHAIN_DESIGNS[chain]
  if (design) {
    band(design.bg, 0, H)
    for (const [color, y, h] of design.bands) band(color, y, h)
    if (design.cols) {
      const [colors, y, h] = design.cols
      colors.forEach((color, i) => band(color, y, h, (W / colors.length) * i, (W / colors.length) * (i + 1)))
    }
    if (design.noren) {
      const [color, y, h] = design.noren
      ctx.fillStyle = color
      for (let x = 0; x < W; x += 128) ctx.fillRect(x + 5, y, 118, h)
    }
    if (design.mark === 'star') {
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 6
      ctx.beginPath()
      ctx.arc(120, 96, 50, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.font = 'bold 48px sans-serif'
      ctx.fillText('★', 120, 100)
    } else if (design.mark === 'equals') {
      ctx.fillStyle = '#9aa0a8'
      ctx.fillRect(250, 58, 65, 18)
      ctx.fillRect(250, 94, 65, 18)
    } else if (design.mark === 'arc') {
      ctx.strokeStyle = '#e60012'
      ctx.lineWidth = 14
      ctx.beginPath()
      ctx.arc(240, 96, 53, Math.PI * 0.65, Math.PI * 1.9)
      ctx.stroke()
    } else if (design.mark === 'cross') {
      ctx.fillStyle = '#e60012'
      ctx.fillRect(86, 56, 30, 80)
      ctx.fillRect(61, 81, 80, 30)
    } else if (design.mark === 'domino') {
      ctx.fillStyle = '#e31837'
      ctx.fillRect(90, 46, 100, 100)
      ctx.fillStyle = '#ffffff'
      for (const [x, y] of [[127, 78], [157, 113]] as const) {
        ctx.beginPath()
        ctx.arc(x, y, 13, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    for (const [text, x, y, size, color] of design.texts) {
      ctx.fillStyle = color
      ctx.font = `bold ${size}px sans-serif`
      ctx.fillText(text, x, y)
    }
    return finish(c, false)
  }
  if (chain === 'family') {
    // 白地、上に緑の太帯＋細線、下に青い細線、中央に青い文字
    band('#f7f7f5', 0, H)
    band('#009944', 0, 40)
    band('#009944', 52, 8)
    band('#00a0e9', H - 18, 10)
    ctx.fillStyle = '#009fe3'
    ctx.font = 'bold 76px sans-serif'
    ctx.fillText('FamilyMart', W / 2, 118)
  } else if (chain === 'seven') {
    // 白地に橙・緑・赤の3本ストライプ、左寄りの白抜きにロゴ
    band('#f7f7f5', 0, H)
    band('#f39800', 26, 34)
    band('#009944', 79, 34)
    band('#e60012', 132, 34)
    band('#f7f7f5', 0, H, 170, 330)
    ctx.fillStyle = '#f39800'
    ctx.font = 'bold italic 104px sans-serif'
    ctx.fillText('7', 250, 74)
    ctx.fillStyle = '#e60012'
    ctx.fillRect(238, 118, 24, 44)
    ctx.fillStyle = '#009944'
    ctx.font = 'bold 30px sans-serif'
    ctx.fillText('ELEVEN', 250, 104)
  } else if (chain === 'lawson') {
    // 白地に青い太帯（左右）、中央に青い文字、下にピンクの細線
    band('#f7f7f5', 0, H)
    band('#0068b7', 58, 62, 0, 250)
    band('#0068b7', 58, 62, W - 250, W)
    band('#f2a7c3', H - 22, 8)
    ctx.fillStyle = '#0068b7'
    ctx.font = 'bold 84px sans-serif'
    ctx.fillText('LAWSON', W / 2, 92)
  } else if (chain === 'lawson100') {
    // ローソンストア100: 白地に緑の太帯（左右）、緑の文字で100を大きく
    band('#f7f7f5', 0, H)
    band('#009944', 58, 62, 0, 110)
    band('#009944', 58, 62, W - 110, W)
    band('#f2a7c3', H - 22, 8)
    ctx.fillStyle = '#009944'
    ctx.font = 'bold 52px sans-serif'
    const head = 'LAWSON STORE '
    const headW = ctx.measureText(head).width
    ctx.font = 'bold 96px sans-serif'
    const numW = ctx.measureText('100').width
    const x0 = W / 2 - (headW + numW) / 2
    ctx.textAlign = 'left'
    ctx.font = 'bold 52px sans-serif'
    ctx.fillText(head, x0, 96)
    ctx.font = 'bold 96px sans-serif'
    ctx.fillText('100', x0 + headW, 92)
    ctx.textAlign = 'center'
  } else if (chain === 'natural-lawson') {
    // ナチュラルローソン: 生成り地に茶色の帯と文字、落ち着いた色調
    band('#f5efe2', 0, H)
    band('#7a5230', 64, 50, 0, 190)
    band('#7a5230', 64, 50, W - 190, W)
    band('#c9a876', H - 24, 8)
    ctx.fillStyle = '#6b4423'
    ctx.font = 'bold 58px sans-serif'
    ctx.fillText('NATURAL LAWSON', W / 2, 92)
  } else if (chain === 'maibasket') {
    // 赤い大きな文字、左右に緑・白・赤の小さな3色帯（日よけは緑）
    band('#f4f4f2', 0, H)
    for (const x0 of [40, W - 190]) {
      band('#009944', 72, 14, x0, x0 + 150)
      band('#ffffff', 86, 14, x0, x0 + 150)
      band('#e60012', 100, 14, x0, x0 + 150)
    }
    ctx.fillStyle = '#e60012'
    ctx.font = 'bold 96px sans-serif'
    ctx.fillText('まいばすけっと', W / 2, 98)
  } else {
    // ミニストップ: 黄色地に青と赤の帯、中央に家の枠付きの青い文字
    band('#ffe600', 0, H)
    band('#0068b7', 34, 38)
    band('#e60012', 122, 38)
    band('#ffe600', 0, H, 292, W - 292)
    ctx.strokeStyle = '#0068b7'
    ctx.lineWidth = 9
    ctx.beginPath()
    ctx.moveTo(330, 78)
    ctx.lineTo(W / 2, 22)
    ctx.lineTo(W - 330, 78)
    ctx.stroke()
    ctx.fillStyle = '#0068b7'
    ctx.font = 'bold 72px sans-serif'
    ctx.fillText('MINI STOP', W / 2, 122)
  }
  return finish(c, false)
}

/** チェーンの日よけ色（まいばすけっとは緑のオーニングが特徴） */
export function chainAwningTexture(chain: ShopChain): THREE.CanvasTexture {
  const cols: Partial<Record<ShopChain, [string, string]>> = {
    seven: ['#e8e8e4', '#d8d8d2'],
    family: ['#009944', '#e8f2ec'],
    lawson: ['#0068b7', '#dbe7f5'],
    lawson100: ['#009944', '#e2f2e6'],
    'natural-lawson': ['#7a5230', '#e8dcc4'],
    maibasket: ['#00a08a', '#00907c'],
    ministop: ['#ffe600', '#f2d800'],
  }
  const [a, b] = CHAIN_DESIGNS[chain]?.awning ?? cols[chain] ?? ['#888888', '#777777']
  const [c, ctx] = canvas(128, 128)
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 ? a : b
    ctx.fillRect((i * 128) / 8, 0, 128 / 8, 128)
  }
  const rnd = seededRng(`chain-awning${chain}`)
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = `rgba(60,56,48,${0.05 + rnd() * 0.1})`
    ctx.fillRect(rnd() * 128, rnd() * 128, 1 + rnd() * 3, 1 + rnd() * 3)
  }
  return finish(c)
}

/**
 * 横断歩道の縞（横 u = 横の位置 ÷ 0.9m で1周期。u が整数の所を中心に 0.45m の白、間は透明）。
 * 縞が道路の中心から左右対称になるので、両側から描いても（道路の途中の横断歩道）つながる
 */
let crosswalkTex: THREE.CanvasTexture | null = null
export function crosswalkTexture(): THREE.CanvasTexture {
  if (crosswalkTex) return crosswalkTex
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')!
  ctx.clearRect(0, 0, 64, 64)
  // 白い縞（少しかすれ）
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const f = x / 64
      if (f > 0.25 && f < 0.75) continue
      const wear = Math.random() < 0.06 ? 0.35 : 1
      ctx.fillStyle = `rgba(255,255,255,${wear})`
      ctx.fillRect(x, y, 1, 1)
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  crosswalkTex = t
  return t
}

/**
 * 自転車通行帯（青い路面標示）。u = 進行方向（12m で1周、自転車のピクトグラムと矢印が1つ）、
 * v = 横（0 = 縁石側、1 = 車道側）。両端に白い区画線を引く。
 * ピクトグラムは進行方向（+u）を向いた自転車の横姿で、頭は車道側（v の大きい側）に寄せる
 */
let bikeLaneTex: THREE.CanvasTexture | null = null
export function bikeLaneTexture(): THREE.CanvasTexture {
  if (bikeLaneTex) return bikeLaneTex
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 64
  const ctx = c.getContext('2d')!
  // 青いカラー舗装（少しむらとかすれ）
  ctx.fillStyle = '#1d5fa8'
  ctx.fillRect(0, 0, 512, 64)
  for (let i = 0; i < 2600; i++) {
    const x = Math.random() * 512
    const y = Math.random() * 64
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,20,50,0.10)'
    ctx.fillRect(x, y, 2, 1)
  }
  // 両端の白い区画線（v=0 の縁石側は canvas の下、v=1 の車道側は上）
  ctx.fillStyle = 'rgba(240,240,235,0.92)'
  ctx.fillRect(0, 0, 512, 4)
  ctx.fillRect(0, 60, 512, 4)
  // 自転車のピクトグラム（白）。車輪は進行方向に前後、頭は車道側（上）
  ctx.strokeStyle = 'rgba(245,245,240,0.95)'
  ctx.fillStyle = 'rgba(245,245,240,0.95)'
  ctx.lineWidth = 5
  ctx.lineCap = 'round'
  const wheel = (x: number) => {
    ctx.beginPath()
    ctx.arc(x, 44, 13, 0, Math.PI * 2)
    ctx.stroke()
  }
  wheel(150)
  wheel(228)
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.lineTo(x1, y1)
    ctx.stroke()
  }
  line(150, 44, 182, 44) // チェーンステー
  line(182, 44, 172, 24) // シートチューブ
  line(172, 24, 150, 44) // シートステー
  line(182, 44, 218, 26) // ダウンチューブ
  line(172, 24, 216, 24) // トップチューブ
  line(216, 24, 228, 44) // フォーク
  line(216, 24, 212, 16) // ハンドル
  // ライダー（頭・胴・腕・脚）
  ctx.beginPath()
  ctx.arc(196, 10, 6, 0, Math.PI * 2)
  ctx.fill()
  line(194, 16, 178, 26)
  line(192, 18, 212, 17)
  line(178, 26, 190, 36)
  line(190, 36, 182, 46)
  // 進行方向の矢印（ピクトグラムの先）
  ctx.beginPath()
  ctx.moveTo(300, 26)
  ctx.lineTo(356, 26)
  ctx.lineTo(356, 14)
  ctx.lineTo(398, 32)
  ctx.lineTo(356, 50)
  ctx.lineTo(356, 38)
  ctx.lineTo(300, 38)
  ctx.closePath()
  ctx.fill()
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  bikeLaneTex = t
  return t
}

/**
 * 植樹帯の上面（低い植え込みの緑。ところどころ土が見える）。u = 道路の向き（2m で1周）、v = 横（1.5m で1周）
 */
let plantingTex: THREE.CanvasTexture | null = null
export function plantingTexture(): THREE.CanvasTexture {
  if (plantingTex) return plantingTex
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 96
  const ctx = c.getContext('2d')!
  // 土
  ctx.fillStyle = '#4a3b2a'
  ctx.fillRect(0, 0, 128, 96)
  // 植え込み（丸い葉のかたまりを重ねる）
  const greens = ['#2f5a24', '#376a2a', '#41772f', '#2a4f20', '#4b8236', '#5a8f3e', '#24401c']
  // 決定的な乱数（起動ごとに絵が変わらない）。色と高さのばらつきは葉の明暗で出す
  const rnd = seededRng('planting')
  for (let i = 0; i < 520; i++) {
    const x = rnd() * 128
    const y = 6 + rnd() * 84
    const r = 3 + rnd() * 6
    ctx.fillStyle = greens[Math.floor(rnd() * greens.length)]
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    // 上下の端の続き（繰り返したときにつながるように）
    if (x < r) { ctx.beginPath(); ctx.arc(x + 128, y, r, 0, Math.PI * 2); ctx.fill() }
    if (x > 128 - r) { ctx.beginPath(); ctx.arc(x - 128, y, r, 0, Math.PI * 2); ctx.fill() }
  }
  // 縁石側の土の帯
  ctx.fillStyle = 'rgba(74,59,42,0.85)'
  ctx.fillRect(0, 0, 128, 5)
  ctx.fillRect(0, 91, 128, 5)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  plantingTex = t
  return t
}

/** コインパーキングの会社判定（名前・operator / brand から） */
export type ParkingCompany = 'times' | 'repark' | 'npc' | 'paraca' | 'akippa' | 'generic'
export function parkingCompanyOf(name: string, op: string): ParkingCompany {
  const s = `${name} ${op}`.toLowerCase()
  if (/タイムズ|times/.test(s)) return 'times'
  if (/リパーク|repark/.test(s)) return 'repark'
  if (/npc|エヌピーシー/.test(s)) return 'npc'
  if (/パラカ|paraca/.test(s)) return 'paraca'
  if (/アキッパ|akippa/.test(s)) return 'akippa'
  return 'generic'
}

const PARKING_DESIGNS: Record<ParkingCompany, { bg: string; fg: string; label: string; sub: string }> = {
  times: { bg: '#FFD400', fg: '#1a1a1a', label: 'Times', sub: 'タイムズ' },
  repark: { bg: '#009A44', fg: '#ffffff', label: 'Repark', sub: '三井のリパーク' },
  npc: { bg: '#005BAC', fg: '#ffffff', label: 'NPC24H', sub: 'NPCパーキング' },
  paraca: { bg: '#E60012', fg: '#ffffff', label: 'PARACA', sub: 'パラカ' },
  akippa: { bg: '#E87722', fg: '#ffffff', label: 'akippa', sub: 'アキッパ' },
  generic: { bg: '#0B4F9E', fg: '#ffffff', label: 'P', sub: '駐車場' },
}
const parkingSignCache = new Map<ParkingCompany, THREE.CanvasTexture>()

/** 駐車場の実名プレートの色（会社看板と揃える） */
export function parkingPlateColors(company: ParkingCompany): { bg: string; fg: string } {
  const d = PARKING_DESIGNS[company]
  return { bg: d.bg, fg: d.fg }
}

/** 駐車場の看板（会社ごとのコーポレートカラー＋会社名＋Pマーク。512×384） */
export function parkingSignTexture(company: ParkingCompany): THREE.CanvasTexture {
  let t = parkingSignCache.get(company)
  if (t) return t
  const d = PARKING_DESIGNS[company]
  const [c, ctx] = canvas(512, 384)
  ctx.fillStyle = d.bg
  ctx.fillRect(0, 0, 512, 384)
  ctx.strokeStyle = d.fg
  ctx.lineWidth = 10
  ctx.strokeRect(14, 14, 484, 356)
  ctx.fillStyle = d.fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = 'bold 190px sans-serif'
  ctx.fillText('P', 256, 140)
  ctx.font = `bold ${company === 'generic' ? 72 : 62}px sans-serif`
  ctx.fillText(company === 'generic' ? d.sub : d.label, 256, 292, 460)
  if (company !== 'generic') {
    ctx.font = 'bold 40px sans-serif'
    ctx.fillText(d.sub, 256, 346, 460)
  }
  t = finish(c, false)
  parkingSignCache.set(company, t)
  return t
}

/**
 * 施設（学校・大学・幼稚園・図書館・郵便局・警察・役所・消防・病院・銭湯・
 * 映画館・公園・神社仏閣など）の校名・施設名看板。k は extract_facilities.py
 * のカテゴリ。512×128 で描く（1024×256 の頃よりメモリ1/4。看板は3.6m幅で
 * 読める距離が限られるため）。元絵はテクスチャ配列の層へ写した直後に
 * 破棄されるためキャッシュしない（2026-12-17 OOM 対策。以前は最大約150MiB の
 * Canvas が CPU 側に残り、600件を超えた clear() でも解放されなかった）。
 * 同名施設の共有は層の借用（TextureLayers.acquire）が担う。
 */

/** ガソリンスタンドのキャノピー（屋根の帯）の系列色 */
export const FUEL_CANOPY_COLORS: Partial<Record<ShopChain, string>> = {
  eneos: '#F39800', 'apollo-station': '#C8102E', 'cosmo-oil': '#005BAC',
  idemitsu: '#E60012', shell: '#FFD400', kygnus: '#005BAC', esso: '#005BAC',
  mobil: '#005BAC', 'general-oil': '#009A44', 'ja-ss': '#009A44',
  usami: '#C8102E', 'mitsui-oil': '#005BAC', jomo: '#009A44',
}

/**
 * ガソリンスタンドの価格表示板（ポール看板の下に付く実物の特徴）。
 * 価格は実データが無いため代表値の手続き生成（系列色の帯だけ系列ごとに変える）。
 */
export function fuelPriceTexture(chain: ShopChain): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 128)
  ctx.fillStyle = '#14264C'
  ctx.fillRect(0, 0, 512, 128)
  ctx.fillStyle = FUEL_CANOPY_COLORS[chain] ?? '#E60012'
  ctx.fillRect(0, 0, 512, 14)
  ctx.textBaseline = 'middle'
  const rows: [string, string][] = [['レギュラー', '169'], ['ハイオク', '180'], ['軽油', '149']]
  rows.forEach(([label, price], i) => {
    const y = 36 + i * 34
    ctx.textAlign = 'left'
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 26px sans-serif'
    ctx.fillText(label, 28, y)
    ctx.textAlign = 'right'
    ctx.fillStyle = '#FFD400'
    ctx.font = 'bold 34px sans-serif'
    ctx.fillText(price, 430, y)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 20px sans-serif'
    ctx.fillText('円', 486, y)
  })
  return finish(c, false)
}

export function facilitySignTexture(k: number, name: string): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 128)
  ctx.scale(0.5, 0.5)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const band = (color: string, y: number, h: number, x0 = 0, x1 = 1024) => {
    ctx.fillStyle = color
    ctx.fillRect(x0, y, x1 - x0, h)
  }
  const cross = (color: string, cx: number, cy: number, r: number) => {
    ctx.fillStyle = color
    ctx.fillRect(cx - r * 0.32, cy - r, r * 0.64, r * 2)
    ctx.fillRect(cx - r, cy - r * 0.32, r * 2, r * 0.64)
  }
  const label = name || ['学校', '大学', '幼稚園', '専門学校', '図書館', '郵便局', '警察署', '交番', '役所', '消防署', '病院', 'クリニック', 'ホテル', '神社', '寺', '教会', 'ガソリンスタンド', '自動車販売', '整備工場', '公衆トイレ', '銭湯', 'カラオケ', '映画館', '劇場', '美術館・博物館', 'ホテル', '神社・寺・教会', 'スポーツ施設', 'ボウリング', '公園', '墓地', '地域施設', '動物病院', '歯科', '地下鉄入口', 'ターミナル', '観光施設', '史跡', '公共施設', '市場', 'ナイトクラブ', '施設', '葬祭', 'レジャー', 'レンタカー', '事業所', '工房', '塔・工場'][k] || '施設'
  let fg = '#1a1a1a'
  let tx = 560
  let maxW = 800
  if (k === 0) {
    // 学校: 白地に紺の校名、下に緑の帯、左に校章風の丸
    band('#f7f5ee', 0, 256)
    band('#2E7A3A', 216, 40)
    ctx.strokeStyle = '#14264C'
    ctx.lineWidth = 8
    ctx.beginPath()
    ctx.arc(118, 108, 62, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = '#14264C'
    ctx.font = 'bold 64px sans-serif'
    ctx.fillText('校', 118, 112)
    fg = '#14264C'
  } else if (k === 1) {
    // 大学: 紺地に白・金の文字
    band('#14264C', 0, 256)
    band('#C9A227', 216, 12)
    ctx.strokeStyle = '#C9A227'
    ctx.lineWidth = 8
    ctx.beginPath()
    ctx.arc(118, 108, 62, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = '#C9A227'
    ctx.font = 'bold 64px sans-serif'
    ctx.fillText('大', 118, 112)
    fg = '#ffffff'
  } else if (k === 2) {
    // 幼稚園・保育園: クリーム地に虹色の帯
    band('#FFF8E7', 0, 256)
    const rainbow = ['#E60012', '#E87722', '#FFD400', '#009A44', '#005BAC', '#6A1B9A']
    rainbow.forEach((color, i) => band(color, 0, 34, (1024 / 6) * i, (1024 / 6) * (i + 1)))
    band('#FFD400', 222, 34)
    fg = '#5D4037'
    tx = 512
    maxW = 960
  } else if (k === 3) {
    band('#0E6E6E', 0, 256)
    band('#FFD400', 216, 12)
    fg = '#ffffff'
    tx = 512
    maxW = 960
  } else if (k === 4) {
    // 図書館: クリーム地に茶の文字、左に本のマーク
    band('#F4EFE4', 0, 256)
    band('#6B4A2B', 216, 40)
    ctx.fillStyle = '#6B4A2B'
    ctx.beginPath()
    ctx.moveTo(118, 52)
    ctx.quadraticCurveTo(70, 34, 44, 48)
    ctx.lineTo(44, 164)
    ctx.quadraticCurveTo(70, 150, 118, 168)
    ctx.quadraticCurveTo(166, 150, 192, 164)
    ctx.lineTo(192, 48)
    ctx.quadraticCurveTo(166, 34, 118, 52)
    ctx.fill()
    ctx.strokeStyle = '#F4EFE4'
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.moveTo(118, 52)
    ctx.lineTo(118, 168)
    ctx.stroke()
    fg = '#4A3520'
  } else if (k === 5) {
    // 郵便局: 赤地に〒
    band('#E60012', 0, 256)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 170px sans-serif'
    ctx.fillText('〒', 130, 132)
    fg = '#ffffff'
  } else if (k === 6) {
    // 警察署: 紺地に金の徽章風の丸
    band('#0F2340', 0, 256)
    band('#C9A227', 216, 12)
    ctx.strokeStyle = '#C9A227'
    ctx.lineWidth = 8
    ctx.beginPath()
    ctx.arc(118, 108, 62, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = '#C9A227'
    ctx.font = 'bold 72px sans-serif'
    ctx.fillText('★', 118, 112)
    fg = '#ffffff'
  } else if (k === 7) {
    // 交番・派出所: 白地に青
    band('#ffffff', 0, 256)
    band('#005BAC', 0, 40)
    band('#005BAC', 216, 40)
    fg = '#005BAC'
    tx = 512
    maxW = 960
  } else if (k === 8) {
    // 役所: 白地にグレーの庁舎らしい看板
    band('#F2F2F0', 0, 256)
    band('#44506A', 216, 40)
    fg = '#2B3444'
    tx = 512
    maxW = 960
  } else if (k === 9) {
    // 消防署: 赤地に白
    band('#C8102E', 0, 256)
    band('#FFD400', 216, 12)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 96px sans-serif'
    ctx.fillText('消', 118, 112)
    fg = '#ffffff'
  } else if (k === 10) {
    // 病院: 白地に赤十字
    band('#ffffff', 0, 256)
    band('#C8102E', 216, 20)
    cross('#C8102E', 118, 108, 58)
    fg = '#1a1a1a'
  } else if (k === 12) {
    // ホテル: 紺地に金の文字
    band('#1A2340', 0, 256)
    band('#C9A227', 216, 12)
    ctx.fillStyle = '#C9A227'
    ctx.font = 'bold 80px sans-serif'
    ctx.fillText('H', 118, 112)
    fg = '#F5EFE0'
  } else if (k === 13) {
    // 神社: 白地に朱の鳥居風マーク
    band('#F7F3EA', 0, 256)
    band('#C73E2C', 216, 20)
    ctx.fillStyle = '#C73E2C'
    ctx.fillRect(48, 44, 140, 16)
    ctx.fillRect(62, 84, 112, 12)
    ctx.fillRect(70, 44, 16, 128)
    ctx.fillRect(150, 44, 16, 128)
    fg = '#3A2E28'
  } else if (k === 14) {
    // 寺: 生成り地に墨の文字
    band('#EDE6DA', 0, 256)
    band('#4A4238', 216, 20)
    ctx.fillStyle = '#4A4238'
    ctx.font = 'bold 84px sans-serif'
    ctx.fillText('卍', 118, 112)
    fg = '#2E2A26'
  } else if (k === 15) {
    // 教会: 白地に青の十字
    band('#ffffff', 0, 256)
    band('#005BAC', 216, 20)
    cross('#005BAC', 118, 104, 56)
    fg = '#14264C'
  } else if (k === 16) {
    // ガソリンスタンド: 赤地に白
    band('#C8102E', 0, 256)
    band('#ffffff', 216, 16)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 84px sans-serif'
    ctx.fillText('給油', 118, 112)
    fg = '#ffffff'
  } else if (k === 17) {
    // 自動車ディーラー: 青地に白
    band('#0B3D91', 0, 256)
    band('#7FC4E8', 216, 12)
    fg = '#ffffff'
    tx = 512
    maxW = 960
  } else if (k === 18) {
    // 整備工場: グレー地に橙
    band('#37474F', 0, 256)
    band('#E87722', 216, 16)
    fg = '#ffffff'
    tx = 512
    maxW = 960
  } else if (k >= 19) {
    // 追加カテゴリ（19〜44）: 地色・文字色・帯色・左マーク文字のテーブルで描く
    const table: Record<number, [string, string, string, string]> = {
      19: ['#005BAC', '#ffffff', '#7FC4E8', 'WC'], // 公衆トイレ
      20: ['#0B4F7A', '#ffffff', '#E60012', '湯'], // 銭湯・サウナ
      21: ['#6A1B9A', '#ffffff', '#E6007E', '♪'], // カラオケ
      22: ['#14141F', '#F5EFE0', '#C9A227', '映'], // 映画館
      23: ['#4A1F2E', '#F5EFE0', '#C9A227', '劇'], // 劇場・ホール
      24: ['#F4EFE4', '#4A3520', '#6B4A2B', '博'], // 美術館・博物館
      25: ['#1A2340', '#F5EFE0', '#C9A227', 'H'], // ホテル・宿泊
      26: ['#F7F3EA', '#3A2E28', '#C73E2C', '社'], // 神社・寺・教会
      27: ['#0E6E3A', '#ffffff', '#FFD400', '体'], // スポーツ施設
      28: ['#14264C', '#ffffff', '#E6007E', 'B'], // ボウリング
      29: ['#2E7A3A', '#ffffff', '#A8D8A8', '公'], // 公園
      30: ['#ECEFF1', '#37474F', '#78909C', '墓'], // 墓地
      31: ['#FFF3E0', '#5D4037', '#E87722', '地'], // 地域・福祉
      32: ['#E0F2F1', '#00695C', '#00897B', '犬'], // 動物病院
      33: ['#ffffff', '#0B4F7A', '#29ABE2', '歯'], // 歯科
      34: ['#14264C', '#ffffff', '#E60012', 'M'], // 地下鉄入口
      35: ['#123A6E', '#ffffff', '#9EC4EA', '発'], // ターミナル
      36: ['#E87722', '#ffffff', '#FFD400', '観'], // 観光施設
      37: ['#EDE6DA', '#4A3520', '#8B5A2B', '史'], // 史跡
      38: ['#F2F2F0', '#2B3444', '#44506A', '公'], // 公共施設
      39: ['#C8102E', '#ffffff', '#FFD400', '市'], // 市場
      40: ['#14141F', '#E6007E', '#6A1B9A', '夜'], // ナイトクラブ
      41: ['#263238', '#ECEFF1', '#29ABE2', '研'], // 研究・会議・スタジオ
      42: ['#ECEFF1', '#37474F', '#455A64', '葬'], // 葬祭
      43: ['#E6007E', '#ffffff', '#FFD400', '遊'], // レジャー
      44: ['#0B3D91', '#ffffff', '#7FC4E8', '車'], // レンタカー・カーシェア
      45: ['#ECEFF1', '#37474F', '#44506A', '事'], // オフィス・事業所
      46: ['#FFF3E0', '#7A3B12', '#E87722', '工'], // 工房・職人
      47: ['#E8EEF4', '#2B3444', '#78909C', '塔'], // 塔・工場等
    }
    const [bg, fg2, accent, mark] = table[k] ?? ['#F2F2F0', '#2B3444', '#44506A', '施']
    band(bg, 0, 256)
    band(accent, 216, 20)
    ctx.fillStyle = accent
    ctx.beginPath()
    ctx.arc(118, 108, 58, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = bg === '#ffffff' || bg === '#F4EFE4' || bg === '#F7F3EA' || bg === '#ECEFF1' || bg === '#FFF3E0' || bg === '#E0F2F1' || bg === '#EDE6DA' || bg === '#F2F2F0' ? '#ffffff' : bg
    ctx.font = `bold ${mark.length > 1 ? 52 : 72}px sans-serif`
    ctx.fillText(mark, 118, 112)
    fg = fg2
  } else {
    // 診療所・クリニック: 白地に緑の十字
    band('#ffffff', 0, 256)
    band('#009944', 216, 20)
    cross('#009944', 118, 108, 58)
    fg = '#1a1a1a'
  }
  ctx.fillStyle = fg
  // 実施設名を出す。長い名前は文字を小さくし、それでも収まらなければ「…」で省略する
  const size = label.length <= 8 ? 104 : label.length <= 12 ? 84 : label.length <= 16 ? 68 : 56
  ctx.fillText(fitSignText(ctx, label, maxW, size, 40), tx, k === 2 ? 140 : 116)
  return finish(c, false)
}

/**
 * 大型施設（ドン・キホーテ・イオン・イトーヨーカドー等の大型チェーン）の
 * 建物全体の外装。系列ごとに壁テクスチャ1枚＋看板テクスチャ1枚を共有し、
 * 建物サイズに合わせて繰り返し（切り貼り）で貼る。実在ロゴの画像素材は使わず、
 * ブランドカラーと文字で再現する。対象建物は tools/plateau/large-facilities.ts が
 * 店名パターン＋PLATEAU 建物ポリゴンの対応付けで決める（large.json）。
 * [壁地色, 看板地色, 看板文字色, アクセント色, 看板文字, 屋根色, 壁面の業態]
 */
export interface LargeFacilityDesign {
  wall: THREE.CanvasTexture
  sign: THREE.CanvasTexture
  roof: number
}
type LargeFacade =
  | 'donki'
  | 'mall'
  | 'warehouse'
  | 'electronics'
  | 'department'
  | 'glass'
  | 'entertainment'
  | 'arcade'
  | 'pachinko'
  | 'izakaya'
  | 'supermarket'
const LARGE_DESIGNS: Record<string, [string, string, string, string, string, number, LargeFacade]> = {
  donki: ['#1a1a1a', '#1a1a1a', '#FFD400', '#E60012', 'ドン・キホーテ', 0x2a2a2a, 'donki'],
  aeon: ['#F2F2F0', '#ffffff', '#C2185B', '#C2185B', 'AEON', 0xd8d8d4, 'mall'],
  yokado: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', 'イトーヨーカドー', 0xd8d8d4, 'mall'],
  lalaport: ['#E8EEF4', '#ffffff', '#0B4F7A', '#29ABE2', 'ららぽーと', 0xc8d2dc, 'mall'],
  lalaterrace: ['#F4EFE4', '#ffffff', '#6B4A2B', '#C9A227', 'ららテラス', 0xd8cfbc, 'mall'],
  ario: ['#F2F2F0', '#ffffff', '#E60012', '#005BAC', 'アリオ', 0xd8d8d4, 'mall'],
  sevenpark: ['#F2F2F0', '#ffffff', '#009944', '#E87722', 'セブンパーク', 0xd8d8d4, 'mall'],
  costco: ['#EDE6DA', '#ffffff', '#C8102E', '#005BAC', 'COSTCO', 0xcfc4ae, 'warehouse'],
  ikea: ['#0058A3', '#0058A3', '#FFDB00', '#FFDB00', 'IKEA', 0x004a87, 'warehouse'],
  nitori: ['#F2F2F0', '#009A8C', '#ffffff', '#009A8C', 'ニトリ', 0xd8d8d4, 'warehouse'],
  yodobashi: ['#F2F2F0', '#E60012', '#ffffff', '#E60012', 'ヨドバシカメラ', 0xd8d8d4, 'electronics'],
  bic: ['#0B3D91', '#0B3D91', '#ffffff', '#E60012', 'ビックカメラ', 0x0a3278, 'electronics'],
  yamada: ['#F2F2F0', '#005BAC', '#ffffff', '#E60012', 'ヤマダデンキ', 0xd8d8d4, 'electronics'],
  edion: ['#F2F2F0', '#005BAC', '#ffffff', '#29ABE2', 'エディオン', 0xd8d8d4, 'electronics'],
  ks: ['#F2F2F0', '#E87722', '#ffffff', '#E87722', 'ケーズデンキ', 0xd8d8d4, 'electronics'],
  nojima: ['#F2F2F0', '#005BAC', '#ffffff', '#FFD400', 'ノジマ', 0xd8d8d4, 'electronics'],
  cainz: ['#F2F2F0', '#009944', '#ffffff', '#009944', 'カインズ', 0xd8d8d4, 'warehouse'],
  kohnan: ['#F2F2F0', '#009944', '#ffffff', '#FFD400', 'コーナン', 0xd8d8d4, 'warehouse'],
  vivahome: ['#F2F2F0', '#0B4F7A', '#ffffff', '#E87722', 'ビバホーム', 0xd8d8d4, 'warehouse'],
  shimachu: ['#F2F2F0', '#005BAC', '#ffffff', '#E60012', '島忠', 0xd8d8d4, 'warehouse'],
  dcm: ['#F2F2F0', '#E87722', '#ffffff', '#009944', 'DCM', 0xd8d8d4, 'warehouse'],
  takashimaya: ['#F7F3EA', '#ffffff', '#8B1A1A', '#C8102E', '高島屋', 0xd8cfbc, 'department'],
  mitsukoshi: ['#F7F3EA', '#ffffff', '#1a1a1a', '#C8102E', '三越', 0xd8cfbc, 'department'],
  daimaru: ['#F2F2F0', '#ffffff', '#0E6E3A', '#0E6E3A', '大丸', 0xd8d8d4, 'department'],
  matsuzakaya: ['#F7F3EA', '#ffffff', '#4A3520', '#C9A227', '松坂屋', 0xd8cfbc, 'department'],
  seibu: ['#E8EEF4', '#0B3D91', '#ffffff', '#29ABE2', '西武', 0xc8d2dc, 'department'],
  tobu: ['#E8EEF4', '#005BAC', '#ffffff', '#7FC4E8', '東武', 0xc8d2dc, 'department'],
  keio: ['#F2F2F0', '#ffffff', '#C2185B', '#005BAC', '京王', 0xd8d8d4, 'department'],
  odakyu: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', '小田急', 0xd8d8d4, 'department'],
  marui: ['#F2F2F0', '#E60012', '#ffffff', '#E60012', 'マルイ', 0xd8d8d4, 'mall'],
  lumine: ['#ECEFF1', '#14141F', '#ffffff', '#C9A227', 'LUMINE', 0xc8ccd0, 'mall'],
  atre: ['#F4EFE4', '#ffffff', '#6B4A2B', '#6B4A2B', 'アトレ', 0xd8cfbc, 'mall'],
  parco: ['#F2F2F0', '#14141F', '#ffffff', '#14141F', 'PARCO', 0xd8d8d4, 'mall'],
  // 郊外・田舎地域で増えた大型商業施設（スーパー・ホームセンター・駅ビル・シネマ等）
  yorkmart: ['#F2F2F0', '#ffffff', '#005BAC', '#FFC400', 'ヨークマート', 0xd8d8d4, 'supermarket'],
  lalagarden: ['#F2F2F0', '#ffffff', '#009A8C', '#E6007E', 'ララガーデン', 0xd8d8d4, 'mall'],
  life: ['#F2F2F0', '#ffffff', '#E60012', '#009944', 'ライフ', 0xd8d8d4, 'supermarket'],
  okstore: ['#F2F2F0', '#005BAC', '#ffffff', '#FFD400', 'オーケーストア', 0xd8d8d4, 'supermarket'],
  summit: ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'サミット', 0xd8d8d4, 'supermarket'],
  maruetsu: ['#F2F2F0', '#ffffff', '#C8102E', '#C8102E', 'マルエツ', 0xd8d8d4, 'supermarket'],
  yaoko: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'ヤオコー', 0xd8d8d4, 'supermarket'],
  seiyu: ['#F2F2F0', '#005BAC', '#ffffff', '#29ABE2', '西友', 0xd8d8d4, 'supermarket'],
  inageya: ['#F2F2F0', '#ffffff', '#009944', '#E60012', 'いなげや', 0xd8d8d4, 'supermarket'],
  belc: ['#F2F2F0', '#ffffff', '#C8102E', '#FFC400', 'ベルク', 0xd8d8d4, 'supermarket'],
  belx: ['#F2F2F0', '#C8102E', '#ffffff', '#1a1a1a', 'ベルクス', 0xd8d8d4, 'supermarket'],
  lopia: ['#F2F2F0', '#ffffff', '#C8102E', '#FFD400', 'ロピア', 0xd8d8d4, 'supermarket'],
  gyomu: ['#F2F2F0', '#009944', '#ffffff', '#FFD400', '業務スーパー', 0xd8d8d4, 'supermarket'],
  olympic: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', 'オリンピック', 0xd8d8d4, 'supermarket'],
  tokyustore: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', '東急ストア', 0xd8d8d4, 'supermarket'],
  tobustore: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', '東武ストア', 0xd8d8d4, 'supermarket'],
  keikyustore: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', '京急ストア', 0xd8d8d4, 'supermarket'],
  sotetsu: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', '相鉄ローゼン', 0xd8d8d4, 'supermarket'],
  coop: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'コープ', 0xd8d8d4, 'supermarket'],
  beisia: ['#F2F2F0', '#ffffff', '#C8102E', '#005BAC', 'ベイシア', 0xd8d8d4, 'supermarket'],
  apita: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'アピタ', 0xd8d8d4, 'mall'],
  daiei: ['#F2F2F0', '#ffffff', '#E87722', '#E87722', 'ダイエー', 0xd8d8d4, 'supermarket'],
  maxvalu: ['#F2F2F0', '#ffffff', '#009944', '#E60012', 'マックスバリュ', 0xd8d8d4, 'supermarket'],
  kasumi: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'カスミ', 0xd8d8d4, 'supermarket'],
  mamiymart: ['#F2F2F0', '#ffffff', '#C8102E', '#FFC400', 'マミーマート', 0xd8d8d4, 'supermarket'],
  aoba: ['#F2F2F0', '#ffffff', '#009944', '#E87722', '食品館あおば', 0xd8d8d4, 'supermarket'],
  sanwa: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', '三和', 0xd8d8d4, 'supermarket'],
  ozeki: ['#F2F2F0', '#ffffff', '#C8102E', '#C8102E', 'オオゼキ', 0xd8d8d4, 'supermarket'],
  comodi: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'コモディイイダ', 0xd8d8d4, 'supermarket'],
  trial: ['#F2F2F0', '#005BAC', '#ffffff', '#FFD400', 'トライアル', 0xd8d8d4, 'supermarket'],
  mitsuioutlet: ['#F2F2F0', '#14264C', '#ffffff', '#C9A227', '三井アウトレットパーク', 0xd8d8d4, 'mall'],
  isetan: ['#F2F2F0', '#ffffff', '#1a1a1a', '#C8102E', '伊勢丹', 0xd8d8d4, 'department'],
  sogo: ['#F2F2F0', '#ffffff', '#0B4F7A', '#0B4F7A', 'そごう', 0xd8d8d4, 'department'],
  maruhiro: ['#F2F2F0', '#ffffff', '#C8102E', '#C8102E', '丸広', 0xd8d8d4, 'department'],
  kojima: ['#F2F2F0', '#005BAC', '#ffffff', '#E60012', 'コジマ', 0xd8d8d4, 'electronics'],
  sofmap: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'ソフマップ', 0xd8d8d4, 'electronics'],
  joyfulhonda: ['#F2F2F0', '#E87722', '#ffffff', '#005BAC', 'ジョイフル本田', 0xd8d8d4, 'warehouse'],
  komeri: ['#F2F2F0', '#ffffff', '#009944', '#009944', 'コメリ', 0xd8d8d4, 'warehouse'],
  royalhome: ['#F2F2F0', '#ffffff', '#005BAC', '#E87722', 'ロイヤルホームセンター', 0xd8d8d4, 'warehouse'],
  keiyode2: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'ケーヨーデイツー', 0xd8d8d4, 'warehouse'],
  sekichu: ['#F2F2F0', '#ffffff', '#009944', '#E87722', 'セキチュー', 0xd8d8d4, 'warehouse'],
  unidy: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'ユニディ', 0xd8d8d4, 'warehouse'],
  doit: ['#F2F2F0', '#ffffff', '#E87722', '#005BAC', 'ドイト', 0xd8d8d4, 'warehouse'],
  muji: ['#F2F2F0', '#F4EFE4', '#7A1F1F', '#7A1F1F', '無印良品', 0xd8d8d4, 'mall'],
  uniqlo: ['#F2F2F0', '#E60012', '#ffffff', '#E60012', 'ユニクロ', 0xd8d8d4, 'mall'],
  shimamura: ['#F2F2F0', '#ffffff', '#C8102E', '#005BAC', 'しまむら', 0xd8d8d4, 'warehouse'],
  workman: ['#F2F2F0', '#005BAC', '#ffffff', '#FFD400', 'ワークマン', 0xd8d8d4, 'warehouse'],
  sportsdepo: ['#F2F2F0', '#005BAC', '#ffffff', '#E60012', 'スポーツデポ', 0xd8d8d4, 'warehouse'],
  xebio: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', 'ゼビオ', 0xd8d8d4, 'warehouse'],
  alpen: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'アルペン', 0xd8d8d4, 'warehouse'],
  atrevi: ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', 'アトレヴィ', 0xd8d8d4, 'mall'],
  ikspiari: ['#F2F2F0', '#F4EFE4', '#6B4A2B', '#C9A227', 'イクスピアリ', 0xd8d8d4, 'mall'],
  dex: ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'デックス東京ビーチ', 0xd8d8d4, 'mall'],
  aquacity: ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'アクアシティ', 0xd8d8d4, 'mall'],
  treccia: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'トレッサ横浜', 0xd8d8d4, 'mall'],
  joinus: ['#F2F2F0', '#14264C', '#ffffff', '#C9A227', 'ジョイナス', 0xd8d8d4, 'mall'],
  cial: ['#F2F2F0', '#14264C', '#ffffff', '#29ABE2', 'CIAL', 0xd8d8d4, 'mall'],
  rise: ['#F2F2F0', '#ffffff', '#009944', '#29ABE2', 'ライズ', 0xd8d8d4, 'mall'],
  etomo: ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', 'etomo', 0xd8d8d4, 'mall'],
  odakyuox: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'Odakyu OX', 0xd8d8d4, 'supermarket'],
  keiostore: ['#F2F2F0', '#ffffff', '#C2185B', '#005BAC', '京王ストア', 0xd8d8d4, 'supermarket'],
  peacock: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'ピーコックストア', 0xd8d8d4, 'supermarket'],
  kinokuniya: ['#F2F2F0', '#ffffff', '#0E6E3A', '#C9A227', '紀ノ国屋', 0xd8d8d4, 'supermarket'],
  fuji: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'フジ', 0xd8d8d4, 'supermarket'],
  ecos: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'エコス', 0xd8d8d4, 'supermarket'],
  top: ['#F2F2F0', '#ffffff', '#C8102E', '#FFC400', '生鮮市場TOP', 0xd8d8d4, 'supermarket'],
  sendou: ['#F2F2F0', '#ffffff', '#C8102E', '#FFC400', 'せんどう', 0xd8d8d4, 'supermarket'],
  naritaya: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'ナリタヤ', 0xd8d8d4, 'supermarket'],
  valor: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', 'バロー', 0xd8d8d4, 'supermarket'],
  wanzmall: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'ワンズモール', 0xd8d8d4, 'mall'],
  mona: ['#F2F2F0', '#ffffff', '#C2185B', '#FFC400', 'MONA', 0xd8d8d4, 'mall'],
  frente: ['#F2F2F0', '#ffffff', '#009944', '#29ABE2', 'フレンテ', 0xd8d8d4, 'mall'],
  frel: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'フレル', 0xd8d8d4, 'mall'],
  plare: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'プラーレ', 0xd8d8d4, 'mall'],
  apire: ['#F2F2F0', '#ffffff', '#C8102E', '#FFC400', 'アピレ', 0xd8d8d4, 'mall'],
  southwood: ['#F2F2F0', '#ffffff', '#009944', '#C9A227', 'サウスウッド', 0xd8d8d4, 'mall'],
  grandberry: ['#F2F2F0', '#ffffff', '#0E6E3A', '#C9A227', 'グランベリーパーク', 0xd8d8d4, 'mall'],
  emio: ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', 'エミオ', 0xd8d8d4, 'mall'],
  beans: ['#F2F2F0', '#ffffff', '#009944', '#FFC400', 'ビーンズ', 0xd8d8d4, 'mall'],
  perie: ['#F2F2F0', '#14264C', '#ffffff', '#C9A227', 'ペリエ', 0xd8d8d4, 'mall'],
  shapo: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'シャポー', 0xd8d8d4, 'mall'],
  celeo: ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', 'セレオ', 0xd8d8d4, 'mall'],
  ecuto: ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', 'エキュート', 0xd8d8d4, 'mall'],
  gransta: ['#F2F2F0', '#14264C', '#ffffff', '#C9A227', 'グランスタ', 0xd8d8d4, 'mall'],
  terracemall: ['#F2F2F0', '#ffffff', '#0E6E3A', '#29ABE2', 'テラスモール', 0xd8d8d4, 'mall'],
  toho: ['#F2F2F0', '#0B4F7A', '#ffffff', '#29ABE2', 'TOHOシネマズ', 0xd8d8d4, 'entertainment'],
  aeoncinema: ['#F2F2F0', '#ffffff', '#C2185B', '#C2185B', 'イオンシネマ', 0xd8d8d4, 'entertainment'],
  movix: ['#F2F2F0', '#005BAC', '#ffffff', '#29ABE2', 'MOVIX', 0xd8d8d4, 'entertainment'],
  unitedcinema: ['#F2F2F0', '#14264C', '#ffffff', '#29ABE2', 'ユナイテッド・シネマ', 0xd8d8d4, 'entertainment'],
  cinema109: ['#F2F2F0', '#1a1a1a', '#ffffff', '#E60012', '109シネマズ', 0xd8d8d4, 'entertainment'],
  matsuya: ['#F2F2F0', '#ffffff', '#1a1a1a', '#C9A227', '松屋', 0xd8d8d4, 'department'],
  hankyu: ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', '阪急', 0xd8d8d4, 'department'],
  tokyuplaza: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', '東急プラザ', 0xd8d8d4, 'mall'],
  ginzasix: ['#F2F2F0', '#1a1a1a', '#ffffff', '#C9A227', 'GINZA SIX', 0xd8d8d4, 'department'],
  sunshine: ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'サンシャインシティ', 0xd8d8d4, 'mall'],
  divercity: ['#F2F2F0', '#ffffff', '#005BAC', '#E87722', 'ダイバーシティ東京', 0xd8d8d4, 'mall'],
  laqua: ['#F2F2F0', '#ffffff', '#009A8C', '#29ABE2', 'ラクーア', 0xd8d8d4, 'mall'],
  laforet: ['#F2F2F0', '#1a1a1a', '#ffffff', '#E6007E', 'ラフォーレ原宿', 0xd8d8d4, 'mall'],
  shibuya109: ['#F2F2F0', '#1a1a1a', '#ffffff', '#E6007E', 'SHIBUYA109', 0xd8d8d4, 'mall'],
  // ゲームセンター系。窓の少ない壁にネオン風の縦帯とポスター風色面を付け、
  // 壁地色・アクセント・看板の組み合わせで系列ごとに分ける。
  taito: ['#0E2A5C', '#ffffff', '#0B4EA2', '#E60012', 'タイトーステーション', 0x0a1f42, 'arcade'],
  gigo: ['#171717', '#171717', '#FF7A00', '#FF7A00', 'GiGO', 0x111111, 'arcade'],
  round1: ['#F2F2F0', '#D7000F', '#ffffff', '#005BAC', 'ラウンドワン', 0xd8d8d4, 'arcade'],
  adores: ['#2A1238', '#2A1238', '#FF4FC3', '#FF4FC3', 'アドアーズ', 0x1d0c28, 'arcade'],
  namco: ['#FFF3D6', '#ffffff', '#E60012', '#FFC400', 'namco', 0xe8dcc0, 'arcade'],
  leisureland: ['#063B3B', '#063B3B', '#2FE0C0', '#FFD400', 'レジャーランド', 0x042828, 'arcade'],
  // パチンコ・飲み屋カテゴリ（系列ではなく業態。配色2種を名前ハッシュで分ける）
  pachinko: ['#B8001F', '#FFD400', '#B8001F', '#FFD400', 'パチンコ・スロット', 0x8f0018, 'pachinko'],
  'pachinko-2': ['#0B2A6B', '#ffffff', '#D7000F', '#FFD400', 'パチンコ・スロット', 0x081f4f, 'pachinko'],
  izakaya: ['#2B1A12', '#FFF6E0', '#B8001F', '#E60012', '居酒屋・バー', 0x1d110b, 'izakaya'],
  'izakaya-2': ['#16264C', '#16264C', '#FFD98A', '#E60012', '居酒屋・バー', 0x101b38, 'izakaya'],
  // 系列が特定できない大型商業施設・複数系列の駅ビル等。看板は出さず壁面だけ使う。
  'generic-mall': ['#DFE5EA', '#ffffff', '#334155', '#2563EB', '', 0xcbd5e1, 'mall'],
  'generic-department': ['#E8E0D0', '#ffffff', '#4A3520', '#7C2D12', '', 0xd8cfbc, 'department'],
  'generic-glass': ['#263746', '#ffffff', '#334155', '#22D3EE', '', 0x1e293b, 'glass'],
  'generic-panel': ['#E5E7EB', '#ffffff', '#334155', '#EA580C', '', 0xd1d5db, 'electronics'],
  // 施設固有の複合ビル・モール（2026-12-24。汎用104棟のうち施設名そのものの25棟。
  // 系列ではないため1棟ずつ色と看板を作る。色は実在ロゴ画像を使わず近似）
  'daiwa-shibuya': ['#263746', '#14264C', '#ffffff', '#29ABE2', 'Daiwa渋谷スクエア', 0x1e293b, 'glass'],
  'hollywood-plaza': ['#F7F3EA', '#ffffff', '#8B1A4A', '#E6007E', 'ハリウッドビューティプラザ', 0xd8cfbc, 'department'],
  'premier-yokohama': ['#ECEFF1', '#14264C', '#ffffff', '#C9A227', 'プレミア ヨコハマ', 0xc8ccd0, 'mall'],
  'lionsplaza-kugahara': ['#F4EFE4', '#ffffff', '#6B4A2B', '#C8102E', 'ライオンズプラザ久が原', 0xd8cfbc, 'mall'],
  'toyosu-prime': ['#263746', '#0B4F7A', '#ffffff', '#22D3EE', '豊洲プライムスクエア', 0x1e293b, 'glass'],
  kobikicho: ['#F7F3EA', '#ffffff', '#4A3520', '#8B1A1A', '木挽町広場', 0xd8cfbc, 'department'],
  'new-shinbashi': ['#E8E0D0', '#ffffff', '#4A3520', '#7C2D12', 'NEWしんばしビル', 0xd8cfbc, 'department'],
  'qplaza-harajuku': ['#263746', '#1a1a1a', '#ffffff', '#E6007E', 'キュープラザ原宿', 0x1e293b, 'glass'],
  'petitmall-futatsugi': ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'プチモールふたつぎ', 0xd8d8d4, 'mall'],
  'plaza-nakayama': ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'プラザなかやま', 0xd8d8d4, 'mall'],
  'toranomon-hills': ['#263746', '#14264C', '#ffffff', '#C9A227', '虎ノ門ヒルズ森タワー', 0x1e293b, 'glass'],
  'daiwa-azabu': ['#F4EFE4', '#ffffff', '#14264C', '#29ABE2', 'Daiwa麻布テラス', 0xd8cfbc, 'mall'],
  emall: ['#F2F2F0', '#ffffff', '#E87722', '#FFD400', 'eモール', 0xd8d8d4, 'mall'],
  'my-building': ['#ECEFF1', '#14141F', '#ffffff', '#E6007E', 'my', 0xc8ccd0, 'mall'],
  tekko: ['#263746', '#14264C', '#ffffff', '#C9A227', 'TEKKO avenue', 0x1e293b, 'glass'],
  'the-prime': ['#263746', '#1a1a1a', '#ffffff', '#C9A227', 'THE PRIME', 0x1e293b, 'glass'],
  toc: ['#E8E0D0', '#ffffff', '#005BAC', '#C8102E', 'TOCビル', 0xd8cfbc, 'department'],
  islandmall: ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'アイランドモール', 0xd8d8d4, 'mall'],
  'garden-air': ['#F2F2F0', '#ffffff', '#0E6E3A', '#29ABE2', 'ガーデン エアテラス', 0xd8d8d4, 'glass'],
  'skyplaza-akasaka': ['#ECEFF1', '#ffffff', '#14264C', '#C9A227', 'スカイプラザ赤坂', 0xc8ccd0, 'mall'],
  forestterrace: ['#F4EFE4', '#ffffff', '#0E6E3A', '#C9A227', 'フォレスト テラス 明治神宮', 0xd8cfbc, 'mall'],
  'housquare-yokohama': ['#F2F2F0', '#ffffff', '#005BAC', '#E87722', 'ハウスクエア横浜', 0xd8d8d4, 'warehouse'],
  'palte-aobadai': ['#F4EFE4', '#ffffff', '#6B4A2B', '#009A44', 'パルテ青葉台', 0xd8cfbc, 'mall'],
  'yokohama-east': ['#263746', '#0B4F7A', '#ffffff', '#29ABE2', '横浜イーストスクエア', 0x1e293b, 'glass'],
  'funabashi-square21': ['#ECEFF1', '#14264C', '#ffffff', '#29ABE2', '船橋スクエア21ビル', 0xc8ccd0, 'mall'],
  // チェーン・モール抜け漏れ監査で追加（2026-12-24。汎用177棟のうち単独名で系列・施設が分かるもの）
  japanmeat: ['#F2F2F0', '#ffffff', '#C8102E', '#FFD400', 'ジャパンミート', 0xd8d8d4, 'supermarket'],
  bigyosan: ['#F2F2F0', '#ffffff', '#E60012', '#FFD400', 'ビッグヨーサン', 0xd8d8d4, 'supermarket'],
  librekeisei: ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'リブレ京成', 0xd8d8d4, 'supermarket'],
  bayquarter: ['#F2F2F0', '#14264C', '#ffffff', '#C9A227', '横浜ベイクォーター', 0xd8d8d4, 'mall'],
  landmarkplaza: ['#F2F2F0', '#ffffff', '#14264C', '#C9A227', 'ランドマークプラザ', 0xd8d8d4, 'mall'],
  marinewalk: ['#F2F2F0', '#ffffff', '#14264C', '#29ABE2', 'MARINE & WALK', 0xd8d8d4, 'mall'],
  asakusarox: ['#F2F2F0', '#ffffff', '#C8102E', '#14264C', '浅草ROX', 0xd8d8d4, 'entertainment'],
  yoshikei: ['#F2F2F0', '#ffffff', '#C8102E', '#14264C', '吉池', 0xd8d8d4, 'department'],
  tokyusquare: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', '東急スクエア', 0xd8d8d4, 'mall'],
  presse: ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'プレッセ', 0xd8d8d4, 'supermarket'],
  'susukino-tokyu': ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', 'すすき野とうきゅう', 0xd8d8d4, 'supermarket'],
  joshin: ['#F2F2F0', '#ffffff', '#E60012', '#FFD400', 'ジョーシン', 0xd8d8d4, 'electronics'],
  supervalue: ['#F2F2F0', '#ffffff', '#E60012', '#FFD400', 'スーパーバリュー', 0xd8d8d4, 'supermarket'],
  landrome: ['#F2F2F0', '#ffffff', '#009A44', '#E87722', 'ランドロームフードマーケット', 0xd8d8d4, 'supermarket'],
  shoikago: ['#F2F2F0', '#ffffff', '#2E7A3A', '#FFC400', 'しょいか〜ご', 0xd8d8d4, 'supermarket'],
  maibasket: ['#F2F2F0', '#ffffff', '#009A44', '#E87722', 'まいばすけっと', 0xd8d8d4, 'supermarket'],
  esupotto: ['#F2F2F0', '#ffffff', '#005BAC', '#E60012', 'エスポット', 0xd8d8d4, 'supermarket'],
  vivamall: ['#F2F2F0', '#ffffff', '#0B4F7A', '#E87722', 'ビバモール', 0xd8d8d4, 'mall'],
  frespo: ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'フレスポ', 0xd8d8d4, 'mall'],
  sunnymall: ['#F2F2F0', '#ffffff', '#E87722', '#FFD400', 'サニーモール', 0xd8d8d4, 'mall'],
  iterras: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'アイテラス', 0xd8d8d4, 'mall'],
  platz: ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'プラッツ五香', 0xd8d8d4, 'mall'],
  'souq-makuhari': ['#F2F2F0', '#14264C', '#ffffff', '#C9A227', 'スーク海浜幕張', 0xd8d8d4, 'mall'],
  'prena-makuhari': ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'プレナ幕張', 0xd8d8d4, 'mall'],
  acrosplaza: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'アクロスプラザ', 0xd8d8d4, 'mall'],
  'cattleya-plaza': ['#F2F2F0', '#ffffff', '#E6007E', '#F8BBD0', 'カトレアプラザ', 0xd8d8d4, 'mall'],
  seafort: ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'シーフォートスクエア', 0xd8d8d4, 'mall'],
  shibans: ['#F2F2F0', '#ffffff', '#14264C', '#29ABE2', 'シーバンス ア・モール', 0xd8d8d4, 'mall'],
  'hiroo-plaza': ['#F2F2F0', '#ffffff', '#6B4A2B', '#C9A227', '広尾プラザ', 0xd8d8d4, 'mall'],
  akafudado: ['#F2F2F0', '#ffffff', '#C8102E', '#FFD400', '赤札堂', 0xd8d8d4, 'supermarket'],
  suzukiya: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'スズキヤ', 0xd8d8d4, 'supermarket'],
  taiga: ['#F2F2F0', '#ffffff', '#E60012', '#FFD400', 'スーパーTAIGA', 0xd8d8d4, 'supermarket'],
  selection: ['#F2F2F0', '#ffffff', '#14264C', '#C9A227', 'セレクション', 0xd8d8d4, 'supermarket'],
  marudai: ['#F2F2F0', '#ffffff', '#C8102E', '#FFC400', 'マルダイスクエア', 0xd8d8d4, 'mall'],
  yoshiya: ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'よしや', 0xd8d8d4, 'supermarket'],
  'furente-forte': ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'フォルテ船橋', 0xd8d8d4, 'mall'],
  'stage-funabashi': ['#F2F2F0', '#14264C', '#ffffff', '#29ABE2', 'Stage Funabashi', 0xd8d8d4, 'mall'],
  cocoti: ['#F2F2F0', '#1a1a1a', '#ffffff', '#E6007E', 'cocoti', 0xd8d8d4, 'mall'],
  petmall: ['#F2F2F0', '#ffffff', '#E87722', '#FFD400', 'PET MALL', 0xd8d8d4, 'mall'],
  'anpanman-museum': ['#F2F2F0', '#ffffff', '#E60012', '#FFD400', '横浜アンパンマンこどもミュージアム', 0xd8d8d4, 'entertainment'],
  'portplaza-chiba': ['#F2F2F0', '#ffffff', '#0B4F7A', '#29ABE2', 'ポートプラザちば', 0xd8d8d4, 'mall'],
  parrette: ['#F2F2F0', '#ffffff', '#009A44', '#FFC400', 'パレッテ', 0xd8d8d4, 'mall'],
  sunsquare: ['#F2F2F0', '#ffffff', '#E87722', '#FFD400', 'サンスクエア', 0xd8d8d4, 'mall'],
  metropolaza: ['#F2F2F0', '#ffffff', '#005BAC', '#29ABE2', 'メトロプラザ', 0xd8d8d4, 'mall'],
  'fukagawa-gatheria': ['#F2F2F0', '#ffffff', '#14264C', '#29ABE2', '深川ギャザリア', 0xd8d8d4, 'mall'],
  // チェーン・モール抜け漏れ監査で追加（2026-12-24。汎用177棟のうち単独名で系列・施設が分かるもの）
  'generic-entertainment': ['#2B2135', '#ffffff', '#ffffff', '#EC4899', '', 0x1f1729, 'entertainment'],
}
const largeDesignCache = new Map<string, LargeFacilityDesign>()
export function largeFacilityDesign(chain: string): LargeFacilityDesign {
  const hit = largeDesignCache.get(chain)
  if (hit) return hit
  const [wallBg, signBg, signFg, accent, label, roof, facade] =
    LARGE_DESIGNS[chain] ?? ['#F2F2F0', '#ffffff', '#333a44', '#44506a', chain, 0xd8d8d4, 'mall' as LargeFacade]
  // 壁: 24m×15m 分を1枚に描き、建物サイズに合わせて繰り返す。
  // 下部は入口・ガラス面、上部は業態別のパネル・ガラス帯。遠くから系列色が分かる。
  const [wc, wctx] = canvas(512, 320)
  wctx.fillStyle = wallBg
  wctx.fillRect(0, 0, 512, 320)
  const darkWall = [
    '#1a1a1a',
    '#0B3D91',
    '#0058A3',
    '#263746',
    '#2B2135',
    '#0E2A5C',
    '#171717',
    '#2A1238',
    '#063B3B',
    '#B8001F',
    '#0B2A6B',
    '#2B1A12',
    '#16264C',
  ].includes(wallBg)
  const winCol = darkWall ? 'rgba(170,215,245,0.78)' : 'rgba(24,36,52,0.82)'
  const seamCol = darkWall ? 'rgba(255,255,255,0.20)' : 'rgba(40,50,65,0.18)'
  const band = (y: number, h: number, col: string) => {
    wctx.fillStyle = col
    wctx.fillRect(0, y, 512, h)
  }
  const seams = (step: number) => {
    wctx.fillStyle = seamCol
    for (let x = 0; x < 512; x += step) wctx.fillRect(x, 0, 2, 320)
  }
  // 業態ごとに窓の量とパネルの割り付けを変える。大型商業施設はオフィスのような
  // 小窓の格子ではなく、無窓のパネル・横長のガラス帯・大きな色面が主体になる。
  if (facade === 'donki') {
    band(0, 34, '#FFD400')
    band(34, 10, '#E60012')
    seams(64)
    // 黄色い斜めストライプとポスター風の色面（文字は入れない）
    wctx.fillStyle = '#FFD400'
    for (let x = -64; x < 512; x += 128) {
      wctx.beginPath()
      wctx.moveTo(x, 238)
      wctx.lineTo(x + 42, 238)
      wctx.lineTo(x + 82, 196)
      wctx.lineTo(x + 40, 196)
      wctx.closePath()
      wctx.fill()
    }
    const posters = ['#E60012', '#ffffff', '#FFD400', '#2563EB']
    for (let i = 0; i < 4; i++) {
      wctx.fillStyle = posters[i]
      wctx.fillRect(24 + i * 128, 72, 84, 104)
      wctx.fillStyle = i === 1 ? '#E60012' : 'rgba(255,255,255,0.85)'
      wctx.fillRect(36 + i * 128, 90, 60, 12)
      wctx.fillRect(36 + i * 128, 116, 44, 8)
      wctx.fillRect(36 + i * 128, 132, 52, 8)
    }
  } else if (facade === 'electronics') {
    band(0, 30, accent)
    band(30, 8, darkWall ? '#ffffff' : accent)
    seams(64)
    // 家電量販店らしい無窓パネル＋横長の細い窓。大きな色面で遠くから系列が分かる。
    for (const y of [82, 158]) {
      wctx.fillStyle = winCol
      for (let x = 24; x < 512; x += 128) wctx.fillRect(x, y, 88, 20)
      wctx.fillStyle = 'rgba(190,220,245,0.45)'
      for (let x = 24; x < 512; x += 128) wctx.fillRect(x, y, 88, 6)
    }
    band(218, 18, accent)
  } else if (facade === 'department') {
    band(0, 22, accent)
    seams(86)
    for (const y of [58, 142]) {
      wctx.fillStyle = seamCol
      wctx.fillRect(0, y + 58, 512, 3)
      wctx.fillStyle = winCol
      for (let x = 34; x < 512; x += 128) wctx.fillRect(x, y, 46, 54)
      wctx.fillStyle = 'rgba(190,220,245,0.4)'
      for (let x = 34; x < 512; x += 128) wctx.fillRect(x, y, 46, 12)
    }
    band(226, 12, accent)
  } else if (facade === 'warehouse') {
    band(0, 26, accent)
    // 縦リブの金属パネル。窓は上部にまばらにだけ付ける。
    wctx.fillStyle = seamCol
    for (let x = 0; x < 512; x += 32) wctx.fillRect(x, 26, 3, 222)
    wctx.fillStyle = winCol
    for (let x = 42; x < 512; x += 128) wctx.fillRect(x, 62, 52, 24)
    band(196, 16, accent)
  } else if (facade === 'glass') {
    // 全面ガラスの商業ビル。大きなガラス面と縦フィンでオフィスの小窓格子と分ける。
    wctx.fillStyle = 'rgba(125,190,230,0.34)'
    wctx.fillRect(0, 18, 512, 230)
    wctx.fillStyle = accent
    for (let x = 0; x < 512; x += 64) wctx.fillRect(x, 0, 5, 248)
    band(0, 14, accent)
    band(118, 5, 'rgba(255,255,255,0.35)')
    band(232, 8, accent)
  } else if (facade === 'arcade') {
    // ゲームセンター: 窓はほぼ無く、ネオン風の縦帯・横帯とポスター風の色面が
    // 壁面を占める。色は系列のアクセントと看板文字色で作り分ける。
    band(0, 16, accent)
    band(16, 6, signFg)
    seams(64)
    for (let i = 0; i < 4; i++) {
      const x = i * 128
      // ネオン縦帯
      wctx.fillStyle = accent
      wctx.fillRect(x + 10, 34, 10, 196)
      wctx.fillStyle = signFg
      wctx.fillRect(x + 24, 34, 4, 196)
      // ポスター風の色面（文字は入れない）
      wctx.fillStyle = darkWall ? 'rgba(255,255,255,0.14)' : 'rgba(24,36,52,0.10)'
      wctx.fillRect(x + 44, 48, 68, 104)
      wctx.fillStyle = accent
      wctx.fillRect(x + 54, 62, 48, 34)
      wctx.fillStyle = signFg
      wctx.fillRect(x + 54, 108, 34, 9)
      wctx.fillRect(x + 54, 126, 44, 9)
      // 小さなスリット窓
      wctx.fillStyle = winCol
      wctx.fillRect(x + 44, 178, 68, 22)
      wctx.fillStyle = 'rgba(190,220,245,0.45)'
      wctx.fillRect(x + 44, 178, 68, 6)
    }
    band(232, 10, accent)
  } else if (facade === 'pachinko') {
    // パチンコ屋: 放射状の光線・大きな玉の円・電飾風の帯で派手にする。窓は無い。
    band(0, 20, accent)
    band(20, 8, signFg)
    // 下部中央から広がる光線（横方向に繰り返しても継ぎ目が目立たないよう周期128）
    for (let i = 0; i < 4; i++) {
      const cx = i * 128 + 64
      for (let r = 0; r < 7; r++) {
        const a = Math.PI * (0.08 + r * 0.14)
        wctx.fillStyle = r % 2 ? 'rgba(255,255,255,0.20)' : 'rgba(255,212,0,0.30)'
        wctx.beginPath()
        wctx.moveTo(cx, 248)
        wctx.lineTo(cx + Math.cos(a) * 190, 248 - Math.sin(a) * 190)
        wctx.lineTo(cx + Math.cos(a + 0.07) * 190, 248 - Math.sin(a + 0.07) * 190)
        wctx.closePath()
        wctx.fill()
      }
      // 玉の円
      for (const [dx, dy, rad] of [
        [-34, 92, 26],
        [30, 70, 18],
        [38, 140, 30],
        [-28, 168, 16],
      ] as const) {
        wctx.fillStyle = '#ffffff'
        wctx.beginPath()
        wctx.arc(cx + dx, dy, rad, 0, Math.PI * 2)
        wctx.fill()
        wctx.fillStyle = accent
        wctx.beginPath()
        wctx.arc(cx + dx, dy, rad * 0.62, 0, Math.PI * 2)
        wctx.fill()
        wctx.fillStyle = 'rgba(255,255,255,0.85)'
        wctx.beginPath()
        wctx.arc(cx + dx - rad * 0.3, dy - rad * 0.3, rad * 0.22, 0, Math.PI * 2)
        wctx.fill()
      }
    }
    band(224, 12, accent)
    band(236, 6, signFg)
  } else if (facade === 'izakaya') {
    // 飲み屋: のれん風の上帯・赤提灯の列・暖色に光る窓で派手にする。
    seams(64)
    // のれん（縦に割れた布＋白丸）
    for (let x = 0; x < 512; x += 64) {
      wctx.fillStyle = accent
      wctx.fillRect(x + 2, 0, 60, 52)
      wctx.fillStyle = 'rgba(255,255,255,0.92)'
      wctx.beginPath()
      wctx.arc(x + 32, 26, 13, 0, Math.PI * 2)
      wctx.fill()
    }
    band(52, 6, signFg)
    // 赤提灯の列
    for (let x = 32; x < 512; x += 64) {
      wctx.fillStyle = 'rgba(255,190,90,0.35)'
      wctx.beginPath()
      wctx.arc(x, 92, 30, 0, Math.PI * 2)
      wctx.fill()
      wctx.fillStyle = '#E60012'
      wctx.beginPath()
      wctx.ellipse(x, 92, 19, 25, 0, 0, Math.PI * 2)
      wctx.fill()
      wctx.fillStyle = 'rgba(255,255,255,0.9)'
      wctx.fillRect(x - 7, 80, 14, 5)
      wctx.fillRect(x - 7, 92, 14, 5)
      wctx.fillRect(x - 7, 104, 14, 5)
      wctx.fillStyle = '#1a1a1a'
      wctx.fillRect(x - 8, 64, 16, 6)
      wctx.fillRect(x - 8, 114, 16, 6)
    }
    // 暖色の窓（格子）
    for (const y of [142, 196]) {
      for (let x = 16; x < 512; x += 64) {
        wctx.fillStyle = 'rgba(255,196,96,0.92)'
        wctx.fillRect(x, y, 42, 38)
        wctx.fillStyle = 'rgba(60,32,16,0.85)'
        wctx.fillRect(x + 20, y, 3, 38)
        wctx.fillRect(x, y + 18, 42, 3)
      }
    }
    band(238, 8, accent)
  } else if (facade === 'entertainment') {
    band(0, 18, accent)
    const cols = ['#EC4899', '#FACC15', '#22D3EE', '#A78BFA']
    for (let i = 0; i < 4; i++) {
      wctx.fillStyle = cols[i]
      wctx.fillRect(28 + i * 128, 52, 18, 168)
      wctx.fillStyle = 'rgba(255,255,255,0.16)'
      wctx.fillRect(58 + i * 128, 66, 58, 82)
      wctx.fillStyle = winCol
      wctx.fillRect(58 + i * 128, 166, 58, 28)
    }
    band(232, 10, '#FACC15')
  } else if (facade === 'supermarket') {
    // スーパー: 上部の系列色帯＋横長のガラス帯＋入口まわりの色帯。
    // モールより窓を少なくし、郊外の平屋・低層店舗らしくする。
    band(0, 34, accent)
    band(34, 8, signFg === '#ffffff' ? accent : signFg)
    seams(86)
    wctx.fillStyle = winCol
    wctx.fillRect(0, 92, 512, 54)
    wctx.fillStyle = 'rgba(190,220,245,0.45)'
    wctx.fillRect(0, 92, 512, 14)
    wctx.fillStyle = seamCol
    for (let x = 0; x < 512; x += 64) wctx.fillRect(x, 92, 3, 54)
    band(158, 14, accent)
    wctx.fillStyle = winCol
    for (let x = 30; x < 512; x += 128) wctx.fillRect(x, 196, 72, 28)
  } else {
    // mall: 階ごとの横帯と連続ガラス。窓は横長にまとめ、パネル目地は粗くする。
    band(0, 26, accent)
    seams(128)
    for (const y of [58, 132]) {
      wctx.fillStyle = winCol
      wctx.fillRect(0, y, 512, 42)
      wctx.fillStyle = 'rgba(190,220,245,0.45)'
      wctx.fillRect(0, y, 512, 12)
      wctx.fillStyle = seamCol
      for (let x = 0; x < 512; x += 64) wctx.fillRect(x, y, 3, 42)
      band(y + 52, 10, accent)
    }
  }
  // 1階のガラス面と入口
  wctx.fillStyle = 'rgba(18,28,42,0.92)'
  wctx.fillRect(0, 248, 512, 72)
  wctx.fillStyle = 'rgba(190,220,245,0.5)'
  for (let col = 0; col < 8; col++) wctx.fillRect(10 + col * 64, 256, 52, 52)
  band(248, 6, accent)
  const wall = finish(wc, true)
  // 看板: 屋上・壁面上部に置く大きな文字看板
  const [sc, sctx] = canvas(1024, 192)
  sctx.fillStyle = signBg
  sctx.fillRect(0, 0, 1024, 192)
  sctx.fillStyle = accent
  sctx.fillRect(0, 168, 1024, 24)
  sctx.fillRect(0, 0, 1024, 10)
  sctx.fillStyle = signFg
  sctx.textAlign = 'center'
  sctx.textBaseline = 'middle'
  sctx.fillText(fitSignText(sctx, label, 940, 118, 56), 512, 92)
  const sign = finish(sc, false)
  const design = { wall, sign, roof }
  largeDesignCache.set(chain, design)
  return design
}

// ---- 道路構造物（muse-road）: 路面オーバーレイ・鋼桁・トンネル内装・路側設備 ----

let asphaltOverlay: THREE.CanvasTexture | null = null
/**
 * 路面の大判オーバーレイ（横 = 道路幅、縦 = 73m。透明地にまだら・補修・
 * タイヤの擦り跡・砂埃だけを描く）。20m周期の路面テクスチャの上に
 * エッジごとに位相をずらして重ね、繰り返し感を崩す。白線は描かない
 * （下の標示を隠さないため）。上下端で切れないよう全要素を巻き戻して描く。
 */
export function asphaltOverlayTexture(): THREE.CanvasTexture {
  if (asphaltOverlay) return asphaltOverlay
  const W = Math.round(256 * TS())
  const H = Math.round(1024 * TS())
  const [c, ctx] = canvas(W, H)
  ctx.clearRect(0, 0, W, H)
  const rnd = seededRng('asphalt_overlay')
  const wrapped = (draw: (dy: number) => void) => { for (const dy of [-H, 0, H]) draw(dy) }
  // 大きな色むら（舗装の新旧・日当たりの差）
  for (let i = 0; i < 46; i++) {
    const x = rnd() * W, y = rnd() * H, r = (36 + rnd() * 150) * TS()
    const dark = rnd() < 0.55
    wrapped((dy) => {
      const grad = ctx.createRadialGradient(x, y + dy, 0, x, y + dy, r)
      grad.addColorStop(0, dark ? 'rgba(10,10,12,0.20)' : 'rgba(138,132,118,0.15)')
      grad.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = grad
      ctx.beginPath(); ctx.arc(x, y + dy, r, 0, Math.PI * 2); ctx.fill()
    })
  }
  // 補修パッチ（タール継ぎ目つき。場所は20m周期と無関係に散る）
  for (let i = 0; i < 9; i++) {
    const x = rnd() * W * 0.85, y = rnd() * H
    const w = (0.12 + rnd() * 0.3) * W, h = (0.02 + rnd() * 0.07) * H
    const fill = `rgba(${16 + rnd() * 16},${16 + rnd() * 16},${19 + rnd() * 16},${0.34 + rnd() * 0.3})`
    wrapped((dy) => {
      ctx.fillStyle = fill
      ctx.fillRect(x, y + dy, w, h)
      ctx.strokeStyle = 'rgba(8,8,10,0.8)'
      ctx.lineWidth = Math.max(1.5, 2 * TS())
      ctx.strokeRect(x, y + dy, w, h)
    })
  }
  // タイヤの擦り跡（緩い弧。ブレーキ痕は直線寄り）
  for (let i = 0; i < 7; i++) {
    const x = (0.15 + rnd() * 0.7) * W, y = rnd() * H
    const len = (0.1 + rnd() * 0.3) * H, bend = (rnd() - 0.5) * 0.22 * W
    wrapped((dy) => {
      ctx.strokeStyle = `rgba(10,10,12,${0.16 + rnd() * 0.14})`
      ctx.lineWidth = (5 + rnd() * 7) * TS()
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(x, y + dy)
      ctx.quadraticCurveTo(x + bend * 0.4, y + dy + len * 0.55, x + bend, y + dy + len)
      ctx.stroke()
    })
  }
  // ひび割れの群れと、継ぎ目に沿った割れ
  ctx.strokeStyle = 'rgba(14,14,16,0.5)'
  ctx.lineWidth = Math.max(1, TS())
  for (let i = 0; i < 12; i++) {
    let x = rnd() * W, y = rnd() * H
    const pts: [number, number][] = [[x, y]]
    for (let j = 0; j < 7; j++) { x += (rnd() - 0.5) * 0.09 * W; y += (0.008 + rnd() * 0.02) * H; pts.push([x, y]) }
    wrapped((dy) => {
      ctx.beginPath()
      pts.forEach(([px, py], k) => k === 0 ? ctx.moveTo(px, py + dy) : ctx.lineTo(px, py + dy))
      ctx.stroke()
    })
  }
  // 路肩側の砂・小石の吹き溜まり（左右端）
  for (const side of [0, 1]) {
    for (let i = 0; i < 900 * TS(); i++) {
      const v = 116 + rnd() * 56
      ctx.fillStyle = `rgba(${v},${v * 0.87},${v * 0.66},${0.16 + rnd() * 0.3})`
      const gx = side === 0 ? Math.pow(rnd(), 2) * 0.1 * W : W - Math.pow(rnd(), 2) * 0.1 * W
      ctx.fillRect(gx, rnd() * H, (1 + rnd() * 2.6) * TS(), (1 + rnd() * 2) * TS())
    }
  }
  asphaltOverlay = finish(c)
  return asphaltOverlay
}

let steelGirder: THREE.CanvasTexture | null = null
/** 鋼桁の塗装（灰緑色。継ぎ板・ボルト列・錆筋・排ガス汚れ）。横4m繰り返し */
export function steelGirderTexture(): THREE.CanvasTexture {
  if (steelGirder) return steelGirder
  const W = Math.round(512 * TS()), H = Math.round(128 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng('steel_girder')
  ctx.fillStyle = '#6d7a72'
  ctx.fillRect(0, 0, W, H)
  for (let i = 0; i < 3200 * TS(); i++) {
    const v = 88 + rnd() * 44
    ctx.fillStyle = `rgba(${v * 0.92},${v},${v * 0.94},${0.18 + rnd() * 0.3})`
    ctx.fillRect(rnd() * W, rnd() * H, (1 + rnd() * 3) * TS(), (1 + rnd() * 3) * TS())
  }
  // 継ぎ板（スプライス）とボルト列
  for (const fx of [0, 0.5, 1]) {
    const x = fx * W
    ctx.fillStyle = 'rgba(52,60,56,0.85)'
    ctx.fillRect(x - 7 * TS(), 0, 14 * TS(), H)
    ctx.fillStyle = 'rgba(196,204,198,0.5)'
    ctx.fillRect(x + 7 * TS(), 0, 1.6 * TS(), H)
    for (const bx of [-3.5, 3.5]) for (let j = 0; j < 4; j++) {
      const y = H * (0.14 + j * 0.24)
      ctx.fillStyle = 'rgba(40,44,42,0.9)'
      ctx.beginPath(); ctx.arc(x + bx * TS(), y, 2.6 * TS(), 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = 'rgba(178,186,180,0.85)'
      ctx.beginPath(); ctx.arc(x + bx * TS() - TS(), y - TS(), 1.5 * TS(), 0, Math.PI * 2); ctx.fill()
    }
  }
  // 上下フランジの影と、錆・雨筋
  ctx.fillStyle = 'rgba(30,34,32,0.55)'
  ctx.fillRect(0, 0, W, 5 * TS()); ctx.fillRect(0, H - 5 * TS(), W, 5 * TS())
  for (let i = 0; i < 30; i++) {
    const x = rnd() * W
    ctx.fillStyle = rnd() < 0.4 ? `rgba(122,76,46,${0.1 + rnd() * 0.18})` : `rgba(36,40,38,${0.1 + rnd() * 0.16})`
    ctx.fillRect(x, rnd() * H * 0.4, (1.5 + rnd() * 4) * TS(), H * (0.3 + rnd() * 0.7))
  }
  steelGirder = finish(c)
  return steelGirder
}

let tunnelWall: THREE.CanvasTexture | null = null
/** トンネル内装壁（タイル貼り下部＋コンクリート上部。排ガス汚れ・継ぎ目）。横4m×縦全体 */
export function tunnelWallTexture(): THREE.CanvasTexture {
  if (tunnelWall) return tunnelWall
  const W = Math.round(512 * TS()), H = Math.round(512 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng('tunnel_wall')
  // 上部コンクリート（canvas上 = 壁の上）
  noise(ctx, W, H, 142, 20, Math.round(4200 * TS() * TS()), rnd)
  // 下部タイル（canvas下側 45%。明るいクリーム色で汚れが目立つ）
  const tileTop = H * 0.55
  ctx.fillStyle = '#cfc9b4'
  ctx.fillRect(0, tileTop, W, H - tileTop)
  const tw = W / 16, th = (H - tileTop) / 6
  for (let i = 0; i < 16; i++) for (let j = 0; j < 6; j++) {
    const v = 192 + rnd() * 26
    ctx.fillStyle = `rgba(${v},${v - 6},${v - 26},0.55)`
    ctx.fillRect(i * tw + 1, tileTop + j * th + 1, tw - 2, th - 2)
  }
  ctx.strokeStyle = 'rgba(84,80,70,0.75)'
  ctx.lineWidth = Math.max(1, 1.4 * TS())
  for (let i = 0; i <= 16; i++) { ctx.beginPath(); ctx.moveTo(i * tw, tileTop); ctx.lineTo(i * tw, H); ctx.stroke() }
  for (let j = 0; j <= 6; j++) { ctx.beginPath(); ctx.moveTo(0, tileTop + j * th); ctx.lineTo(W, tileTop + j * th); ctx.stroke() }
  // タイルとコンクリートの境の見切り
  ctx.fillStyle = 'rgba(70,68,62,0.9)'
  ctx.fillRect(0, tileTop - 3 * TS(), W, 5 * TS())
  // 排ガスの黒ずみ（下ほど濃い）と雨漏りの筋
  const dirt = ctx.createLinearGradient(0, H * 0.3, 0, H)
  dirt.addColorStop(0, 'rgba(34,32,30,0)')
  dirt.addColorStop(1, 'rgba(30,28,26,0.5)')
  ctx.fillStyle = dirt
  ctx.fillRect(0, H * 0.3, W, H * 0.7)
  for (let i = 0; i < 26; i++) {
    const x = rnd() * W
    ctx.fillStyle = `rgba(52,50,46,${0.1 + rnd() * 0.16})`
    ctx.fillRect(x, rnd() * H * 0.3, (2 + rnd() * 6) * TS(), H * (0.35 + rnd() * 0.65))
  }
  // 内装板の縦継ぎ目（4m周期の端）
  ctx.fillStyle = 'rgba(40,40,42,0.65)'
  ctx.fillRect(0, 0, 3 * TS(), H)
  tunnelWall = finish(c)
  return tunnelWall
}

let tunnelCeil: THREE.CanvasTexture | null = null
/** トンネル天井（コンクリート＋配管ダクトの影・継ぎ目・煤）。横=幅方向、縦4m繰り返し */
export function tunnelCeilingTexture(): THREE.CanvasTexture {
  if (tunnelCeil) return tunnelCeil
  const W = Math.round(512 * TS()), H = Math.round(256 * TS())
  const [c, ctx] = canvas(W, H)
  const rnd = seededRng('tunnel_ceiling')
  noise(ctx, W, H, 118, 22, Math.round(3800 * TS() * TS()), rnd)
  // 煤のまだら
  for (let i = 0; i < 30; i++) {
    const x = rnd() * W, y = rnd() * H, r = (24 + rnd() * 90) * TS()
    for (const dy of [-H, 0, H]) {
      const grad = ctx.createRadialGradient(x, y + dy, 0, x, y + dy, r)
      grad.addColorStop(0, 'rgba(26,25,24,0.26)')
      grad.addColorStop(1, 'rgba(26,25,24,0)')
      ctx.fillStyle = grad
      ctx.beginPath(); ctx.arc(x, y + dy, r, 0, Math.PI * 2); ctx.fill()
    }
  }
  // 横継ぎ目とケーブルラックの影の帯（両端寄り）
  ctx.fillStyle = 'rgba(36,36,38,0.6)'
  ctx.fillRect(0, 0, W, 3 * TS())
  for (const fx of [0.06, 0.94]) {
    ctx.fillStyle = 'rgba(48,50,54,0.75)'
    ctx.fillRect(W * fx - 9 * TS(), 0, 18 * TS(), H)
    ctx.fillStyle = 'rgba(150,154,160,0.5)'
    for (let y = 0; y < H; y += 16 * TS()) ctx.fillRect(W * fx - 9 * TS(), y, 18 * TS(), 2 * TS())
  }
  tunnelCeil = finish(c)
  return tunnelCeil
}

const signCache = new Map<string, THREE.CanvasTexture>()
function signTexture(key: string, w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const hit = signCache.get(key)
  if (hit) return hit
  const [c, ctx] = canvas(Math.round(w * TS()), Math.round(h * TS()))
  ctx.scale(TS(), TS())
  draw(ctx)
  const t = finish(c, false)
  signCache.set(key, t)
  return t
}

/** 非常口・避難誘導表示（緑地に白のピクトグラムと文字。方向矢印つき） */
export function emergencyExitTexture(dir: -1 | 0 | 1): THREE.CanvasTexture {
  return signTexture(`exit${dir}`, 256, 96, (ctx) => {
    ctx.fillStyle = '#0a7a3c'
    ctx.fillRect(0, 0, 256, 96)
    ctx.strokeStyle = '#f2f2ea'
    ctx.lineWidth = 4
    ctx.strokeRect(4, 4, 248, 88)
    // 走る人のピクトグラム（簡略形）
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = '#ffffff'
    ctx.lineWidth = 7
    ctx.lineCap = 'round'
    ctx.beginPath(); ctx.arc(52, 24, 8, 0, Math.PI * 2); ctx.fill()
    const line = (x0: number, y0: number, x1: number, y1: number) => {
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke()
    }
    line(50, 34, 42, 56); line(48, 42, 66, 50); line(48, 42, 32, 54)
    line(42, 56, 58, 68); line(58, 68, 56, 84); line(42, 56, 28, 70); line(28, 70, 16, 66)
    ctx.font = 'bold 40px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('非常口', 140, 50)
    if (dir !== 0) {
      ctx.beginPath()
      const cx = dir > 0 ? 222 : 96
      ctx.moveTo(cx - dir * 14, 34); ctx.lineTo(cx + dir * 14, 48); ctx.lineTo(cx - dir * 14, 62)
      ctx.closePath(); ctx.fill()
    }
  })
}

/** 非常電話の表示板（赤地に白文字と受話器の絵。数値・番号は出さない） */
export function emergencyPhoneTexture(): THREE.CanvasTexture {
  return signTexture('phone', 160, 200, (ctx) => {
    ctx.fillStyle = '#c81e1e'
    ctx.fillRect(0, 0, 160, 200)
    ctx.strokeStyle = '#f5f2ea'
    ctx.lineWidth = 5
    ctx.strokeRect(6, 6, 148, 188)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.font = 'bold 34px sans-serif'
    ctx.fillText('非常', 80, 52)
    ctx.fillText('電話', 80, 94)
    // 受話器
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 11
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.arc(80, 142, 34, Math.PI * 1.08, Math.PI * 1.92)
    ctx.stroke()
    ctx.fillRect(38, 128, 16, 26)
    ctx.fillRect(106, 128, 16, 26)
  })
}

/** 距離標の板（白地に緑帯。実測できない距離数値は描かない） */
export function distanceMarkerTexture(): THREE.CanvasTexture {
  return signTexture('distance', 96, 128, (ctx) => {
    ctx.fillStyle = '#eef0ea'
    ctx.fillRect(0, 0, 96, 128)
    ctx.fillStyle = '#0b6e3f'
    ctx.fillRect(0, 0, 96, 34)
    ctx.fillRect(0, 94, 96, 34)
    ctx.strokeStyle = '#3a3d40'
    ctx.lineWidth = 4
    ctx.strokeRect(3, 3, 90, 122)
    ctx.fillStyle = '#22252a'
    ctx.fillRect(28, 52, 40, 10)
    ctx.fillRect(28, 68, 40, 10)
  })
}

/** 電光掲示板（黒地に琥珀色ドット文字。一般的な注意喚起のみで交通情報は偽らない） */
export function messageSignTexture(message = '安全運転'): THREE.CanvasTexture {
  return signTexture(`vms:${message}`, 640, 160, (ctx) => {
    ctx.fillStyle = '#0c0d0e'
    ctx.fillRect(0, 0, 640, 160)
    ctx.strokeStyle = '#3c4044'
    ctx.lineWidth = 6
    ctx.strokeRect(4, 4, 632, 152)
    // ドットマトリクス風に文字を描いてから粒を抜く
    const [tc, tctx] = canvas(640, 160)
    tctx.fillStyle = '#ffb020'
    tctx.font = `bold ${message.length >= 5 ? 76 : 92}px sans-serif`
    tctx.textAlign = 'center'
    tctx.textBaseline = 'middle'
    tctx.fillText(message, 320, 84)
    const img = tctx.getImageData(0, 0, 640, 160).data
    ctx.fillStyle = '#ffb020'
    for (let y = 4; y < 160; y += 8) for (let x = 4; x < 640; x += 8) {
      if (img[(y * 640 + x) * 4 + 3] > 90) {
        ctx.beginPath(); ctx.arc(x, y, 2.7, 0, Math.PI * 2); ctx.fill()
      }
    }
    // 消灯ドットの薄い格子
    ctx.fillStyle = 'rgba(255,176,32,0.07)'
    for (let y = 4; y < 160; y += 8) for (let x = 4; x < 640; x += 8) {
      if (img[(y * 640 + x) * 4 + 3] <= 90) ctx.fillRect(x - 1, y - 1, 2, 2)
    }
  })
}

/** クッションドラム（黄色地に黒帯と反射材） */
export function cushionDrumTexture(): THREE.CanvasTexture {
  return signTexture('drum', 256, 256, (ctx) => {
    ctx.fillStyle = '#e8b81c'
    ctx.fillRect(0, 0, 256, 256)
    ctx.fillStyle = '#1c1d1f'
    ctx.fillRect(0, 52, 256, 42)
    ctx.fillRect(0, 162, 256, 42)
    const rnd = seededRng('drum')
    for (let i = 0; i < 700; i++) {
      ctx.fillStyle = `rgba(60,52,30,${0.1 + rnd() * 0.25})`
      ctx.fillRect(rnd() * 256, rnd() * 256, 2, 2)
    }
    ctx.fillStyle = 'rgba(245,245,240,0.85)'
    ctx.fillRect(0, 118, 256, 16)
  })
}

/** 路面の進行方向矢印（透明地に白矢印。かすれつき） */
export function laneArrowTexture(): THREE.CanvasTexture {
  return signTexture('lane_arrow', 128, 256, (ctx) => {
    ctx.clearRect(0, 0, 128, 256)
    ctx.fillStyle = 'rgba(238,238,230,0.96)'
    ctx.beginPath()
    ctx.moveTo(64, 8)
    ctx.lineTo(112, 92)
    ctx.lineTo(82, 92)
    ctx.lineTo(82, 248)
    ctx.lineTo(46, 248)
    ctx.lineTo(46, 92)
    ctx.lineTo(16, 92)
    ctx.closePath()
    ctx.fill()
    const rnd = seededRng('lane_arrow')
    ctx.globalCompositeOperation = 'destination-out'
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = `rgba(0,0,0,${0.25 + rnd() * 0.55})`
      ctx.fillRect(14 + rnd() * 100, rnd() * 256, 1 + rnd() * 4, 1 + rnd() * 6)
    }
    ctx.globalCompositeOperation = 'source-over'
  })
}

/** 伸縮継手の指板（鋼製フィンガープレート。横方向に繰り返す） */
export function expansionJointTexture(): THREE.CanvasTexture {
  const t = signTexture('joint', 256, 64, (ctx) => {
    ctx.fillStyle = '#2c2e30'
    ctx.fillRect(0, 0, 256, 64)
    for (let x = 0; x < 256; x += 16) {
      ctx.fillStyle = '#565b60'
      ctx.beginPath()
      ctx.moveTo(x, 6); ctx.lineTo(x + 10, 6); ctx.lineTo(x + 13, 32); ctx.lineTo(x + 10, 58); ctx.lineTo(x, 58)
      ctx.closePath(); ctx.fill()
      ctx.fillStyle = 'rgba(20,21,23,0.8)'
      ctx.fillRect(x + 12, 0, 3, 64)
    }
    ctx.fillStyle = 'rgba(140,96,58,0.35)'
    const rnd = seededRng('joint')
    for (let i = 0; i < 160; i++) ctx.fillRect(rnd() * 256, rnd() * 64, 3, 2)
  })
  t.wrapS = THREE.RepeatWrapping
  return t
}

/**
 * textureScale 変更時に全キャッシュを破棄する（setTextureScale から）。
 * 単体保持（let）と Map の両方を列挙する。新しいキャッシュを足したら
 * ここにも足すこと（漏れると画質切替後も旧解像度が返る）。
 * 外部 PBR（cachedPbrSet）はアセット側の管理なので触らない。
 */
function resetTextureCaches(): void {
  const maps: Map<unknown, THREE.CanvasTexture>[] = [
    roadCache, roadRoughCache, chevronCache, barrierCache, roadsideCache,
    railCache, landuseCache, parkingSignCache, signCache,
  ]
  for (const m of maps) {
    for (const t of m.values()) t.dispose()
    m.clear()
  }
  for (const d of largeDesignCache.values()) {
    d.wall.dispose()
    d.sign.dispose()
  }
  largeDesignCache.clear()
  const singles: (THREE.CanvasTexture | null)[] = [
    asphaltNormal, zebra, laneDash, concrete, guardrail, pier, roadPatch,
    panelWall, fence, tokyoFence, ...sidewalk, ground, pool, waterNormal,
    crosswalkTex, bikeLaneTex, plantingTex, asphaltOverlay, steelGirder,
    tunnelWall, tunnelCeil, rubberPoleTex, rubberPoleEmissiveTex,
  ]
  for (const t of singles) t?.dispose()
  asphaltNormal = zebra = laneDash = concrete = guardrail = pier = roadPatch = null
  panelWall = fence = tokyoFence = ground = pool = waterNormal = null
  sidewalk = [null, null, null]
  crosswalkTex = bikeLaneTex = plantingTex = asphaltOverlay = steelGirder = null
  tunnelWall = tunnelCeil = null
  rubberPoleTex = rubberPoleEmissiveTex = null
}

/**
 * ラバーポール（車線分離標）の絵。オレンジのゴムに白い反射帯が1本入る実物どおり。
 * 円柱UVの v は高さ方向（0=下、1=上）なので、反射帯は上寄りに描く。
 * emissive=true は夜間反射用で、反射帯だけを白くし、ゴム部分は発光させない。
 */
let rubberPoleTex: THREE.CanvasTexture | null = null
let rubberPoleEmissiveTex: THREE.CanvasTexture | null = null
export function rubberPoleTexture(emissive = false): THREE.CanvasTexture {
  const cached = emissive ? rubberPoleEmissiveTex : rubberPoleTex
  if (cached) return cached
  const c = document.createElement('canvas')
  c.width = 32
  c.height = 128
  const ctx = c.getContext('2d')!
  ctx.fillStyle = emissive ? '#000000' : '#e8641c'
  ctx.fillRect(0, 0, 32, 128)
  if (!emissive) {
    // 汚れ・擦り傷
    const rnd = seededRng('rubber-pole')
    for (let i = 0; i < 90; i++) {
      ctx.fillStyle = `rgba(60,40,25,${0.05 + rnd() * 0.16})`
      ctx.fillRect(rnd() * 32, rnd() * 128, 1 + rnd() * 3, 2 + rnd() * 9)
    }
  }
  // 白い反射帯（上から約15〜30%の位置。Canvasは上がv=1）
  ctx.fillStyle = '#f2f2ea'
  ctx.fillRect(0, 18, 32, 20)
  if (!emissive) {
    ctx.fillStyle = 'rgba(120,120,110,0.35)'
    ctx.fillRect(0, 36, 32, 2)
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  if (emissive) rubberPoleEmissiveTex = t
  else rubberPoleTex = t
  return t
}
