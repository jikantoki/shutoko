/**
 * 全体地図（ダイアログで開く、北が上の地図）。ドラッグで移動、ホイール・ピンチで拡大縮小。
 * 道路網全体・MOB・ほかのプレイヤー・自分・IC/JCT 名を描く。
 */
import type { CongestionSegment, RoadNetwork } from '@shutoko/shared'
import { EdgeGrid, MAP_STYLES, styleMatches } from './edgeGrid.ts'
import { drawOtherPlayers } from './drawPlayers.ts'
import { WaterLayer } from './waterLayer.ts'
import { LandUseLayer } from './landuseLayer.ts'
import { RailLayer } from './railLayer.ts'
import { SubwayLayer } from './subwayLayer.ts'
import { drawCongestion } from './congestionLayer.ts'
import type { OtherPlayer } from '../vehicles/RemotePlayers.ts'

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
  private majors: RoadNetwork['edges']
  private water: WaterLayer
  private landuse: LandUseLayer
  private rail: RailLayer
  private subway: SubwayLayer
  private net: RoadNetwork

  constructor(net: RoadNetwork, waterUrl: string, railUrl: string, stationsUrl: string, landuseUrl = '', subwayUrl = '') {
    this.net = net
    this.grid = new EdgeGrid(net)
    this.water = new WaterLayer(waterUrl)
    this.landuse = new LandUseLayer(landuseUrl)
    this.rail = new RailLayer(railUrl, stationsUrl)
    this.subway = new SubwayLayer(subwayUrl)
    this.majors = net.edges.filter((e) => e.kind !== 'residential' && e.kind !== 'service')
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

    ctx.fillStyle = '#0a0e18'
    ctx.fillRect(0, 0, w, h)

    // 土地利用（公園・農地など）
    this.landuse.draw(ctx, [k, 0, 0, k, w / 2 - view.cx * k, h / 2 - view.cz * k], view.cx, view.cz, viewR)

    // 海・川
    this.water.draw(
      ctx,
      [k, 0, 0, k, w / 2 - view.cx * k, h / 2 - view.cz * k],
      view.cx,
      view.cz,
      viewR,
      '#1d4e73',
    )

    // 道路
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    // 引いて見ているときは細い道を省く（数が多く、つぶれて見えないため）
    const showMinor = view.scale > 0.35
    const edges = showMinor ? this.grid.query(view.cx, view.cz, viewR) : this.majors
    for (const st of MAP_STYLES) {
      if (st.minor && !showMinor) continue
      ctx.strokeStyle = st.color
      for (const e of edges) {
        if (!styleMatches(st, e)) continue
        if (Math.hypot(e.cx - view.cx, e.cz - view.cz) - e.radius > viewR) continue
        ctx.lineWidth = Math.max(dpr * (e.kind === 'motorway' ? 1.6 : st.minor ? 0.6 : 1), e.width * k)
        ctx.beginPath()
        for (let i = 0; i < e.pointCount; i++) {
          const x = toX(e.xs[i]), y = toY(e.zs[i])
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.stroke()
      }
    }

    // 鉄道の線路と駅
    this.rail.draw(
      ctx,
      [k, 0, 0, k, w / 2 - view.cx * k, h / 2 - view.cz * k],
      (x, z) => [toX(x), toY(z)],
      k,
      dpr,
      view.scale > 0.08,
    )

    // 地下鉄の路線と駅（拡大したときだけ。引いていると地上の情報と混ざって読めない）
    this.subway.draw(
      ctx,
      [k, 0, 0, k, w / 2 - view.cx * k, h / 2 - view.cz * k],
      (x, z) => [toX(x), toY(z)],
      k,
      dpr,
      view.scale > 0.12,
      view.scale > 0.3,
    )

    // 渋滞（黄色＝混雑・赤＝渋滞。引いて見ているときも線の太さの下限で見える）
    drawCongestion(ctx, this.net, live.congestion, (x, z) => [toX(x), toY(z)], k, dpr, view.cx, view.cz, viewR)

    // MOB
    if (view.scale > (live.mobMinScale ?? 0.15)) {
      ctx.fillStyle = 'rgba(220, 228, 245, 0.85)'
      const d = Math.max(1.5, 2 * dpr * Math.min(1, view.scale))
      for (let i = 0; i < live.mobCount; i++) {
        const x = toX(live.mob[i * 2]), y = toY(live.mob[i * 2 + 1])
        if (x < -4 || y < -4 || x > w + 4 || y > h + 4) continue
        ctx.fillRect(x - d / 2, y - d / 2, d, d)
      }
    }

    // IC・JCT 名（拡大しているときだけ全部、引いているときは間引く）
    ctx.font = `${11 * dpr}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const placed: [number, number][] = []
    for (const l of this.labels) {
      const x = toX(l.x), y = toY(l.z)
      if (x < -50 || y < -20 || x > w + 50 || y > h + 20) continue
      if (placed.some(([px, py]) => Math.abs(px - x) < 70 * dpr && Math.abs(py - y) < 16 * dpr)) continue
      placed.push([x, y])
      ctx.lineWidth = 3 * dpr
      ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)'
      ctx.strokeText(l.name, x, y)
      ctx.fillStyle = '#ffd88a'
      ctx.fillText(l.name, x, y)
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
}
