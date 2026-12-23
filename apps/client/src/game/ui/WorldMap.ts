/**
 * 全体地図（ダイアログで開く、北が上の地図）。ドラッグで移動、ホイール・ピンチで拡大縮小。
 * 道路網全体・MOB・ほかのプレイヤー・自分・IC/JCT 名を描く。
 */
import type { CongestionSegment, RoadNetwork } from '@shutoko/shared'
import { EdgeGrid, MAP_STYLES, mapStyleIndex } from './edgeGrid.ts'
import { LabelPlacer } from './labelGrid.ts'
import { drawOtherPlayers } from './drawPlayers.ts'
import { WaterLayer } from './waterLayer.ts'
import { LandUseLayer } from './landuseLayer.ts'
import { RailLayer } from './railLayer.ts'
import { SubwayLayer } from './subwayLayer.ts'
import { BuildingCoverageLayer } from './buildingCoverageLayer.ts'
import { drawCongestion } from './congestionLayer.ts'
import type { OtherPlayer } from '../vehicles/RemotePlayers.ts'
import type { ViewDetailTiles } from './viewDetailTiles.ts'

export interface WorldMapOptions {
  /**
   * 静的レイヤー（土地利用・水面・道路・鉄道・地名）をオフスクリーンへ
   * キャッシュし、毎フレームは貼り付け＋動的要素（MOB・渋滞・プレイヤー）
   * だけを描く。観覧画面（/view）のように常時再描画する画面用。
   * パンは余白の範囲で貼り付け位置をずらして済ませ、拡大縮小中は
   * キャッシュを拡縮して見せ、止まってから描き直す。
   */
  cacheStatic?: boolean
  /** 土地利用・鉄道レイヤーの読み込みを初回表示後まで遅らせる（プレイ画面用） */
  deferLayers?: boolean
  /** 拡大時だけ生活道路タイルを重ねる層（/view の粗グラフ地図用） */
  detail?: ViewDetailTiles | null
  /** 建物タイル索引のURL（無建物地域のグレーアウト用。空なら描かない） */
  buildingIndexUrl?: string
}

export interface MapLive {
  x: number
  z: number
  fx: number
  fz: number
  mob: Float32Array
  mobCount: number
  others: OtherPlayer[]
  /** 渋滞区間（黄色＝混雑・赤＝渋滞） */
  congestion: CongestionSegment[]
  /** 自分の矢印を描くか（観覧画面 /view では自分がいないので false。既定 true） */
  showSelf?: boolean
  /** MOB の点を描く最小の縮尺（既定 0.15。観覧画面では引いても見えるよう 0 にする） */
  mobMinScale?: number
  /** 配達の集荷・配達地点（受注中のみ） */
  delivery?: {
    pickup: { x: number; z: number }
    dropoff: { x: number; z: number }
    phase: 'pickup' | 'dropoff'
    /** タクシー仕事はピンが「客」「目」になる */
    kind?: 'delivery' | 'taxi'
  } | null
  /** サーバー抜き打ちイベントの地点（半径つき） */
  event?: { x: number; z: number; radius: number } | null
  /** ナビ案内のコース（残りの点列 [x, z] の繰り返し）と目的地 */
  route?: { pts: Float32Array; dest: { x: number; z: number } } | null
}

export interface MapView {
  /** 地図の中心（ゲーム内座標） */
  cx: number
  cz: number
  /** 1m が何px か */
  scale: number
  /** ジャンプ先の印（なければ描かない） */
  marker?: { x: number; z: number } | null
}

export class WorldMap {
  readonly bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
  private labels: { name: string; x: number; z: number }[] = []
  private grid: EdgeGrid
  private water: WaterLayer
  private landuse: LandUseLayer
  private rail: RailLayer
  private subway: SubwayLayer
  private buildingCoverage: BuildingCoverageLayer
  private net: RoadNetwork
  private cacheStatic: boolean
  private detail: ViewDetailTiles | null
  /** 静的レイヤーのオフスクリーンキャッシュと、その描画条件 */
  private staticCanvas: HTMLCanvasElement | null = null
  private staticKey: {
    cx: number; cz: number; scale: number; w: number; h: number; dpr: number
    margin: number; version: number
  } | null = null
  private prevScale = 0
  private scaleChangedAt = 0
  /** MOB の点のピクセル間引き用格子（使い回す） */
  private mobGrid = new Uint8Array(0)

  constructor(
    net: RoadNetwork,
    waterUrl: string,
    railUrl: string,
    stationsUrl: string,
    landuseUrl = '',
    subwayUrl = '',
    options: WorldMapOptions = {},
  ) {
    this.net = net
    this.cacheStatic = options.cacheStatic ?? false
    this.detail = options.detail ?? null
    this.grid = new EdgeGrid(net)
    this.water = new WaterLayer(waterUrl)
    this.landuse = new LandUseLayer(landuseUrl, options.deferLayers ?? false)
    this.rail = new RailLayer(railUrl, stationsUrl, options.deferLayers ?? false)
    this.subway = new SubwayLayer(subwayUrl)
    this.buildingCoverage = new BuildingCoverageLayer(options.buildingIndexUrl ?? '')
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const e of net.edges) {
      minX = Math.min(minX, e.cx - e.radius)
      maxX = Math.max(maxX, e.cx + e.radius)
      minZ = Math.min(minZ, e.cz - e.radius)
      maxZ = Math.max(maxZ, e.cz + e.radius)
    }
    this.bounds = { minX, maxX, minZ, maxZ }
    const seen = new Set<string>()
    for (const p of net.points) {
      if (p.kind !== 'motorway_junction' || !p.name || seen.has(p.name)) continue
      seen.add(p.name)
      this.labels.push({ name: p.name, x: p.x, z: p.z })
    }
  }

  /** 遅延させた土地利用・鉄道レイヤーの読み込み開始（初回表示後） */
  startDeferredLayers(): void {
    this.landuse.start()
    this.rail.start()
  }

  draw(canvas: HTMLCanvasElement, view: MapView, live: MapLive): void {
    const dpr = Math.min(globalThis.devicePixelRatio ?? 1, 2)
    const w = Math.round((canvas.clientWidth || 600) * dpr)
    const h = Math.round((canvas.clientHeight || 400) * dpr)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d')!
    const k = view.scale * dpr
    const toX = (x: number) => (x - view.cx) * k + w / 2
    const toY = (z: number) => (z - view.cz) * k + h / 2
    const viewR = Math.hypot(w, h) / 2 / k

    // 拡大時だけ生活道路タイルを読み込む（粗グラフ地図の /view 用）
    this.detail?.ensure(view.cx, view.cz, w / 2 / k, h / 2 / k, view.scale)

    if (this.cacheStatic) this.drawStaticCached(ctx, view, w, h, dpr)
    else this.renderStatic(ctx, view, w, h, dpr)

    // 渋滞（黄色＝混雑・赤＝渋滞。引いて見ているときも線の太さの下限で見える）
    drawCongestion(ctx, this.net, live.congestion, (x, z) => [toX(x), toY(z)], k, dpr, view.cx, view.cz, viewR)

    // MOB（点が多いときは同じピクセルに重なる点を間引く。
    // 一都三県全域表示では上限3万点が数百px四方に潰れるため、
    // 間引かないと fillRect だけでフレームが埋まる）
    if (view.scale > (live.mobMinScale ?? 0.15)) {
      ctx.fillStyle = 'rgba(220, 228, 245, 0.85)'
      const d = Math.max(1.5, 2 * dpr * Math.min(1, view.scale))
      const cell = Math.max(2, Math.round(d))
      const gw = Math.ceil(w / cell)
      const gh = Math.ceil(h / cell)
      const dedupe = live.mobCount > 6000
      if (dedupe) {
        if (this.mobGrid.length < gw * gh) this.mobGrid = new Uint8Array(gw * gh)
        this.mobGrid.fill(0, 0, gw * gh)
      }
      for (let i = 0; i < live.mobCount; i++) {
        const x = toX(live.mob[i * 2]), y = toY(live.mob[i * 2 + 1])
        if (x < -4 || y < -4 || x > w + 4 || y > h + 4) continue
        if (dedupe) {
          const gx = Math.min(gw - 1, Math.max(0, Math.floor(x / cell)))
          const gz = Math.min(gh - 1, Math.max(0, Math.floor(y / cell)))
          const gi = gz * gw + gx
          if (this.mobGrid[gi]) continue
          this.mobGrid[gi] = 1
        }
        ctx.fillRect(x - d / 2, y - d / 2, d, d)
      }
    }

    // ほかのプレイヤー（向きのある矢印と名前）
    drawOtherPlayers(
      ctx,
      live.others,
      dpr,
      (x, z) => [toX(x), toY(z)],
      // 北が上の地図: 前方 (cos h, -sin h) → 画面では右 = +x、上 = -z
      (h) => Math.atan2(Math.cos(h), Math.sin(h)),
    )

    // 配達の集荷・配達地点（受注中のみ。集荷=橙「集」、配達=緑「配」。今向かう先を大きく）
    if (live.delivery) {
      const a = live.delivery.pickup, b = live.delivery.dropoff
      ctx.strokeStyle = 'rgba(255, 180, 60, 0.75)'
      ctx.lineWidth = 2 * dpr
      ctx.setLineDash([6 * dpr, 5 * dpr])
      ctx.beginPath()
      ctx.moveTo(toX(a.x), toY(a.z))
      ctx.lineTo(toX(b.x), toY(b.z))
      ctx.stroke()
      ctx.setLineDash([])
      const pin = (pt: { x: number; z: number }, label: string, color: string, active: boolean) => {
        const mx = toX(pt.x), my = toY(pt.z)
        const r = (active ? 13 : 10) * dpr
        ctx.fillStyle = color
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 2 * dpr
        ctx.beginPath()
        ctx.arc(mx, my - r - 4 * dpr, r, Math.PI * 0.15, Math.PI * 0.85, true)
        ctx.lineTo(mx, my)
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#ffffff'
        ctx.font = `bold ${r * 1.05}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, mx, my - r - 4 * dpr)
      }
      const taxi = live.delivery.kind === 'taxi'
      pin(a, taxi ? '客' : '集', taxi ? '#b8860b' : '#e07b1f', live.delivery.phase === 'pickup')
      pin(b, taxi ? '目' : '配', '#1f9d55', live.delivery.phase === 'dropoff')
    }

    // サーバー抜き打ちイベント（半径の円＋金のピン）
    if (live.event) {
      const ex = toX(live.event.x), ey = toY(live.event.z)
      ctx.fillStyle = 'rgba(255, 79, 184, 0.20)'
      ctx.strokeStyle = 'rgba(255, 79, 184, 0.95)'
      ctx.lineWidth = 2 * dpr
      ctx.beginPath()
      ctx.arc(ex, ey, Math.max(10 * dpr, live.event.radius * k), 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#ff4fb8'
      ctx.font = `bold ${15 * dpr}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('★', ex, ey)
    }

    // ナビ案内のコース（青い線＋目的地ピン）
    if (live.route && live.route.pts.length >= 4) {
      ctx.strokeStyle = 'rgba(47, 123, 255, 0.9)'
      ctx.lineWidth = 4 * dpr
      ctx.beginPath()
      for (let i = 0; i < live.route.pts.length; i += 2) {
        const x = toX(live.route.pts[i]), y = toY(live.route.pts[i + 1])
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()
      const mx = toX(live.route.dest.x), my = toY(live.route.dest.z)
      ctx.strokeStyle = '#ffffff'
      ctx.fillStyle = '#2f7bff'
      ctx.lineWidth = 2 * dpr
      ctx.beginPath()
      ctx.arc(mx, my - 16 * dpr, 8 * dpr, Math.PI * 0.15, Math.PI * 0.85, true)
      ctx.lineTo(mx, my)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.font = `bold ${10 * dpr}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('目', mx, my - 16 * dpr)
    }

    // ジャンプ先の候補（クリックした場所の近くの道路）
    if (view.marker) {
      const mx = toX(view.marker.x), my = toY(view.marker.z)
      ctx.strokeStyle = '#ffffff'
      ctx.fillStyle = '#ff5a4e'
      ctx.lineWidth = 2 * dpr
      ctx.beginPath()
      ctx.arc(mx, my - 16 * dpr, 7 * dpr, Math.PI * 0.15, Math.PI * 0.85, true)
      ctx.lineTo(mx, my)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    }

    // 自分（向きのある矢印。観覧画面では描かない）
    if (live.showSelf !== false) {
    const px = toX(live.x), py = toY(live.z)
    const ang = Math.atan2(live.fz, live.fx) + Math.PI / 2
    ctx.save()
    ctx.translate(px, py)
    ctx.rotate(ang)
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = '#d8282b'
    ctx.lineWidth = 2 * dpr
    ctx.beginPath()
    ctx.moveTo(0, -12 * dpr)
    ctx.lineTo(8 * dpr, 9 * dpr)
    ctx.lineTo(0, 4 * dpr)
    ctx.lineTo(-8 * dpr, 9 * dpr)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
    }

    // 縮尺
    const nice = [50, 100, 200, 500, 1000, 2000, 5000]
    const meters = nice.find((m) => m * view.scale > 80) ?? 5000
    const barW = meters * k
    ctx.fillStyle = 'rgba(255,255,255,0.8)'
    ctx.fillRect(16 * dpr, h - 20 * dpr, barW, 3 * dpr)
    ctx.textAlign = 'left'
    ctx.fillText(meters >= 1000 ? `${meters / 1000}km` : `${meters}m`, 16 * dpr, h - 32 * dpr)
    ctx.textAlign = 'right'
    ctx.fillStyle = '#ff6b5e'
    ctx.font = `bold ${13 * dpr}px system-ui, sans-serif`
    ctx.fillText('↑N', w - 14 * dpr, 22 * dpr)
  }

  /** 静的レイヤーの版数（非同期読み込み完了・詳細タイル追加で変わる） */
  private staticVersion(): number {
    return (
      this.water.version +
      this.landuse.version +
      this.rail.version +
      this.subway.version +
      this.buildingCoverage.version +
      (this.detail?.version ?? 0) +
      this.grid.version
    )
  }

  /**
   * 静的レイヤーをキャッシュから貼る。パンが余白内なら貼り付け位置を
   * ずらすだけ、拡大縮小中はキャッシュを拡縮して見せて止まってから
   * 描き直す。条件が変わったときだけ renderStatic を呼ぶ。
   */
  private drawStaticCached(
    ctx: CanvasRenderingContext2D,
    view: MapView,
    w: number,
    h: number,
    dpr: number,
  ): void {
    const now = performance.now()
    if (view.scale !== this.prevScale) {
      this.prevScale = view.scale
      this.scaleChangedAt = now
    }
    const version = this.staticVersion()
    const key = this.staticKey
    const k = view.scale * dpr
    if (key && this.staticCanvas && key.w === w && key.h === h && key.dpr === dpr && key.version === version) {
      const dx = (view.cx - key.cx) * k
      const dy = (view.cz - key.cz) * k
      if (key.scale === view.scale && Math.abs(dx) <= key.margin && Math.abs(dy) <= key.margin) {
        ctx.drawImage(this.staticCanvas, -key.margin - dx, -key.margin - dy)
        return
      }
      // 拡大縮小の途中はキャッシュを拡縮して見せる（止まって140ms後に描き直す）
      const ratio = view.scale / key.scale
      if (now - this.scaleChangedAt < 140 && ratio > 0.4 && ratio < 2.5) {
        const cw = this.staticCanvas.width
        const ch = this.staticCanvas.height
        ctx.fillStyle = '#0a0e18'
        ctx.fillRect(0, 0, w, h)
        ctx.save()
        ctx.translate(w / 2, h / 2)
        ctx.scale(ratio, ratio)
        ctx.drawImage(
          this.staticCanvas,
          -cw / 2 - (view.cx - key.cx) * key.scale * dpr,
          -ch / 2 - (view.cz - key.cz) * key.scale * dpr,
        )
        ctx.restore()
        return
      }
    }
    // 余白付きで描き直す（余白の分だけパンで再描画しなくて済む。
    // キャンバスが大きい画面ではメモリを抑えるため余白を絞る）
    let margin = Math.round(160 * dpr)
    if ((w + margin * 2) * (h + margin * 2) > 14_000_000) margin = Math.round(64 * dpr)
    if (!this.staticCanvas) this.staticCanvas = document.createElement('canvas')
    const cw = w + margin * 2
    const ch = h + margin * 2
    if (this.staticCanvas.width !== cw || this.staticCanvas.height !== ch) {
      this.staticCanvas.width = cw
      this.staticCanvas.height = ch
    }
    const sctx = this.staticCanvas.getContext('2d')!
    this.renderStatic(sctx, view, cw, ch, dpr)
    this.staticKey = { cx: view.cx, cz: view.cz, scale: view.scale, w, h, dpr, margin, version }
    ctx.drawImage(this.staticCanvas, -margin, -margin)
  }

  /**
   * 静的レイヤー（背景・土地利用・水面・生活道路タイル・道路・鉄道・
   * 地下鉄・IC/JCT名）を描く。w/h は描き先キャンバスの大きさで、
   * 中心は view.cx/cz がキャンバス中央に来る。
   */
  private renderStatic(
    ctx: CanvasRenderingContext2D,
    view: MapView,
    w: number,
    h: number,
    dpr: number,
  ): void {
    const k = view.scale * dpr
    const toX = (x: number) => (x - view.cx) * k + w / 2
    const toY = (z: number) => (z - view.cz) * k + h / 2
    const viewR = Math.hypot(w, h) / 2 / k
    const matrix: [number, number, number, number, number, number] = [
      k, 0, 0, k, w / 2 - view.cx * k, h / 2 - view.cz * k,
    ]

    ctx.fillStyle = '#0a0e18'
    ctx.fillRect(0, 0, w, h)

    // 土地利用（公園・農地など）
    this.landuse.draw(ctx, matrix, view.cx, view.cz, viewR)

    // 海・川
    this.water.draw(ctx, matrix, view.cx, view.cz, viewR, '#1d4e73')

    // 生活道路タイル（拡大時のみ常駐している。幹線より下に描く）
    this.detail?.draw(ctx, matrix, k, dpr)

    // 道路。種別×太さごとに Path2D へまとめて一括で描く
    // （1本ずつ stroke すると一都三県の粗グラフだけで13万回になる）。
    // 引いて見ているときは細い道を省き、折れ線の点も画面上で
    // 1px未満しか動かない分は間引く
    const showMinor = view.scale > 0.35
    const edges = this.grid.query(view.cx, view.cz, viewR)
    const buckets = new Map<number, Path2D>()
    const minStep = 0.8 / k
    const minStep2 = minStep * minStep
    for (const e of edges) {
      const si = mapStyleIndex(e.kind, e.link, showMinor)
      if (si < 0) continue
      if (
        Math.abs(e.cx - view.cx) - e.radius > viewR ||
        Math.abs(e.cz - view.cz) - e.radius > viewR
      ) {
        continue
      }
      const st = MAP_STYLES[si]
      const widthPx = Math.max(
        dpr * (e.kind === 'motorway' ? 1.6 : st.minor ? 0.6 : 1),
        e.width * k,
      )
      const bucketKey = si * 1000 + Math.round(widthPx * 2)
      let path = buckets.get(bucketKey)
      if (!path) buckets.set(bucketKey, (path = new Path2D()))
      let lastX = 0
      let lastZ = 0
      for (let i = 0; i < e.pointCount; i++) {
        const x = e.xs[i]
        const z = e.zs[i]
        if (i === 0) {
          path.moveTo(x, z)
          lastX = x
          lastZ = z
        } else if (i === e.pointCount - 1) {
          path.lineTo(x, z)
        } else {
          const dx = x - lastX
          const dz = z - lastZ
          if (dx * dx + dz * dz >= minStep2) {
            path.lineTo(x, z)
            lastX = x
            lastZ = z
          }
        }
      }
    }
    ctx.save()
    ctx.setTransform(...matrix)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const bucketKey of [...buckets.keys()].sort((a, b) => a - b)) {
      const si = Math.floor(bucketKey / 1000)
      ctx.strokeStyle = MAP_STYLES[si].color
      // 変換行列の中では単位が m。太さの刻み（0.5px）を m に直す
      ctx.lineWidth = (bucketKey % 1000) / 2 / k
      ctx.stroke(buckets.get(bucketKey)!)
    }
    ctx.restore()

    // 鉄道の線路と駅
    this.rail.draw(ctx, matrix, (x, z) => [toX(x), toY(z)], k, dpr, view.scale > 0.08, view.cx, view.cz, viewR)

    // 地下鉄の路線と駅（拡大したときだけ。引いていると地上の情報と混ざって読めない）
    this.subway.draw(
      ctx,
      matrix,
      (x, z) => [toX(x), toY(z)],
      k,
      dpr,
      view.scale > 0.12,
      view.scale > 0.3,
    )

    // 立体の建物が入っていない地域のグレーアウト（明るさ約50%の幕。
    // 道路・鉄道の上、ラベルやピンの下に描く）
    this.buildingCoverage.draw(ctx, matrix, view.cx, view.cz, w / 2 / k, h / 2 / k)

    // IC・JCT 名（拡大しているときだけ全部、引いているときは間引く）
    ctx.font = `${11 * dpr}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    // 重なり判定は画面グリッドで（総当たり O(n²) と結果は同じ）
    const placer = new LabelPlacer(70 * dpr, 16 * dpr)
    for (const l of this.labels) {
      const x = toX(l.x), y = toY(l.z)
      if (x < -50 || y < -20 || x > w + 50 || y > h + 20) continue
      if (!placer.tryPlace(x, y)) continue
      ctx.lineWidth = 3 * dpr
      ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)'
      ctx.strokeText(l.name, x, y)
      ctx.fillStyle = '#ffd88a'
      ctx.fillText(l.name, x, y)
    }
  }
}
