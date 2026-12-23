/**
 * ミニマップ（進行方向が上）。Canvas 2D に、近くの道路・MOB・ほかのプレイヤー・JCT名を描く。
 * 毎フレームではなく 1秒に15回ほど描き直す。
 */
import type { CongestionSegment, RoadNetwork } from '@shutoko/shared'
import { EdgeGrid, MAP_STYLES, mapStyleIndex } from './edgeGrid.ts'
import { drawOtherPlayers } from './drawPlayers.ts'
import { WaterLayer } from './waterLayer.ts'
import { LandUseLayer } from './landuseLayer.ts'
import { RailLayer } from './railLayer.ts'
import { SubwayLayer } from './subwayLayer.ts'
import { BuildingCoverageLayer } from './buildingCoverageLayer.ts'
import { drawCongestion } from './congestionLayer.ts'
import type { OtherPlayer } from '../vehicles/RemotePlayers.ts'

export interface MinimapView {
  x: number
  z: number
  /** 前方向（単位ベクトル） */
  fx: number
  fz: number
  /** 速度（m/s） */
  speed: number
  /** 表示範囲の半径（m） */
  range: number
}

interface Label {
  name: string
  x: number
  z: number
}

export class Minimap {
  private labels: Label[] = []
  private range = 400
  private grid: EdgeGrid
  private water: WaterLayer
  private landuse: LandUseLayer
  private rail: RailLayer
  private subway: SubwayLayer
  private buildingCoverage: BuildingCoverageLayer
  private net: RoadNetwork

  constructor(net: RoadNetwork, waterUrl: string, railUrl: string, stationsUrl: string, landuseUrl = '', subwayUrl = '', deferLayers = false, buildingIndexUrl = '') {
    this.net = net
    this.grid = new EdgeGrid(net)
    this.water = new WaterLayer(waterUrl)
    this.landuse = new LandUseLayer(landuseUrl, deferLayers)
    this.rail = new RailLayer(railUrl, stationsUrl, deferLayers)
    this.subway = new SubwayLayer(subwayUrl)
    this.buildingCoverage = new BuildingCoverageLayer(buildingIndexUrl)
    // JCT・出入口の名前（同じ名前は1つにまとめる）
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

  draw(
    canvas: HTMLCanvasElement,
    view: MinimapView,
    mob: Float32Array,
    mobCount: number,
    others: OtherPlayer[],
    congestion: CongestionSegment[] = [],
    deliveryPins: {
      pickup: { x: number; z: number }
      dropoff: { x: number; z: number }
      phase: 'pickup' | 'dropoff'
      kind?: 'delivery' | 'taxi'
    } | null = null,
    eventPin: { x: number; z: number; radius: number } | null = null,
    /** ナビ案内のコース（残りの点列 [x, z] の繰り返し） */
    routePts: Float32Array | null = null,
  ): void {
    const dpr = Math.min(globalThis.devicePixelRatio ?? 1, 2)
    const cssW = canvas.clientWidth || 180
    const size = Math.round(cssW * dpr)
    if (canvas.width !== size) {
      canvas.width = size
      canvas.height = size
    }
    const ctx = canvas.getContext('2d')!
    const half = size / 2
    // 速いときは少し広く見せる
    const target = view.range * (1 + Math.min(1, Math.abs(view.speed) / 40) * 0.6)
    this.range += (target - this.range) * 0.15
    const R = this.range
    const k = half / R
    const { x: px, z: pz, fx, fz } = view
    const rx = -fz, rz = fx
    const toU = (x: number, z: number) => ((x - px) * rx + (z - pz) * rz) * k + half
    const toV = (x: number, z: number) => -((x - px) * fx + (z - pz) * fz) * k + half

    ctx.clearRect(0, 0, size, size)
    ctx.save()
    ctx.beginPath()
    ctx.arc(half, half, half - dpr, 0, Math.PI * 2)
    ctx.clip()
    ctx.fillStyle = 'rgba(10, 14, 24, 0.8)'
    ctx.fillRect(0, 0, size, size)

    // ---- 土地利用（公園・農地など） ----
    this.landuse.draw(
      ctx,
      [rx * k, -fx * k, rz * k, -fz * k, half - (px * rx + pz * rz) * k, half + (px * fx + pz * fz) * k],
      px,
      pz,
      R * 1.45,
    )

    // ---- 海・川 ----
    this.water.draw(
      ctx,
      [rx * k, -fx * k, rz * k, -fz * k, half - (px * rx + pz * rz) * k, half + (px * fx + pz * fz) * k],
      px,
      pz,
      R * 1.45,
      'rgba(43, 102, 156, 0.85)',
    )

    // ---- 道路 ----
    // 種別×太さ（0.5px刻み）ごとに Path2D へまとめて一括 stroke する。
    // 従来は種別ごとに近傍エッジを全走査し、エッジごとに beginPath/stroke
    // していた（都心部では近傍数千本×15回/秒）。折れ線はゲーム内座標のまま
    // Path2D に入れ、回転行列で一括変換する。画面上で0.8px未満しか動かない
    // 点は間引く（全体地図と同じ）。広く見ているときは細い道を省く
    const reach = R * 1.45
    const near = this.grid.query(px, pz, reach)
    const showMinor = R <= 900
    const buckets = new Map<number, Path2D>()
    const minStep = 0.8 / k
    const minStep2 = minStep * minStep
    for (const e of near) {
      const si = mapStyleIndex(e.kind, e.link, showMinor)
      if (si < 0) continue
      if (
        Math.abs(e.cx - px) - e.radius > reach ||
        Math.abs(e.cz - pz) - e.radius > reach
      ) {
        continue
      }
      const widthPx = Math.max(1.2 * dpr, e.width * k)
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
    ctx.setTransform(rx * k, -fx * k, rz * k, -fz * k, half - (px * rx + pz * rz) * k, half + (px * fx + pz * fz) * k)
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

    // ---- 鉄道の線路と駅 ----
    this.rail.draw(
      ctx,
      [rx * k, -fx * k, rz * k, -fz * k, half - (px * rx + pz * rz) * k, half + (px * fx + pz * fz) * k],
      (x, z) => [toU(x, z), toV(x, z)],
      k,
      dpr,
      R < 900,
    )

    // ---- 地下鉄の路線と駅（表示範囲が狭い＝拡大しているときだけ） ----
    this.subway.draw(
      ctx,
      [rx * k, -fx * k, rz * k, -fz * k, half - (px * rx + pz * rz) * k, half + (px * fx + pz * fz) * k],
      (x, z) => [toU(x, z), toV(x, z)],
      k,
      dpr,
      R < 1000,
      R < 550,
    )

    // ---- 立体の建物が入っていない地域のグレーアウト（明るさ約50%の幕。
    // 道路・鉄道の上、渋滞・ピン・自分の矢印の下に描く） ----
    this.buildingCoverage.draw(
      ctx,
      [rx * k, -fx * k, rz * k, -fz * k, half - (px * rx + pz * rz) * k, half + (px * fx + pz * fz) * k],
      px,
      pz,
      R,
      R,
    )

    // ---- 渋滞（黄色＝混雑・赤＝渋滞） ----
    drawCongestion(ctx, this.net, congestion, (x, z) => [toU(x, z), toV(x, z)], k, dpr, px, pz, reach)

    // ---- MOB（点） ----
    ctx.fillStyle = 'rgba(220, 228, 245, 0.85)'
    const dot = Math.max(1.2, 1.4 * dpr)
    for (let i = 0; i < mobCount; i++) {
      const x = mob[i * 2], z = mob[i * 2 + 1]
      if (Math.abs(x - px) > reach || Math.abs(z - pz) > reach) continue
      ctx.fillRect(toU(x, z) - dot / 2, toV(x, z) - dot / 2, dot, dot)
    }

    // ---- ほかのプレイヤー（向きのある矢印と名前。範囲の外は縁に寄せて方向だけ示す） ----
    const edgeR = half - 12 * dpr
    drawOtherPlayers(
      ctx,
      others,
      dpr,
      (x, z) => {
        let u = toU(x, z) - half, v = toV(x, z) - half
        const d = Math.hypot(u, v)
        if (d > edgeR) {
          u = (u / d) * edgeR
          v = (v / d) * edgeR
        }
        return [u + half, v + half]
      },
      // 前方 (cos h, -sin h) を、画面（上 = 自分の前、右 = 自分の右）に直す
      (h) => {
        const ox = Math.cos(h), oz = -Math.sin(h)
        const su = ox * rx + oz * rz
        const sv = -(ox * fx + oz * fz)
        return Math.atan2(su, -sv)
      },
      0.9,
    )

    // ---- JCT・出入口の名前 ----
    ctx.font = `${10 * dpr}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const l of this.labels) {
      // 全ラベル走査のため、hypot の前に軸方向で粗く落とす
      if (Math.abs(l.x - px) > R * 0.9 || Math.abs(l.z - pz) > R * 0.9) continue
      const d = Math.hypot(l.x - px, l.z - pz)
      if (d > R * 0.9) continue
      const u = toU(l.x, l.z)
      const v = toV(l.x, l.z)
      ctx.lineWidth = 3 * dpr
      ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)'
      ctx.strokeText(l.name, u, v)
      ctx.fillStyle = '#ffd88a'
      ctx.fillText(l.name, u, v)
    }

    // ---- ナビ案内のコース（青い線。範囲内だけ描く） ----
    if (routePts && routePts.length >= 4) {
      ctx.strokeStyle = 'rgba(47, 123, 255, 0.9)'
      ctx.lineWidth = 4 * dpr
      ctx.beginPath()
      let started = false
      for (let i = 0; i < routePts.length; i += 2) {
        const u = toU(routePts[i], routePts[i + 1])
        const v = toV(routePts[i], routePts[i + 1])
        if (Math.hypot(u - half, v - half) > half + 20 * dpr) {
          started = false
          continue
        }
        if (!started) {
          ctx.moveTo(u, v)
          started = true
        } else ctx.lineTo(u, v)
      }
      ctx.stroke()
    }

    // ---- 配達の集荷・配達地点（範囲の外は縁に寄せて方向だけ示す） ----
    if (deliveryPins) {
      const pin = (pt: { x: number; z: number }, label: string, color: string, active: boolean) => {
        let u = toU(pt.x, pt.z) - half, v = toV(pt.x, pt.z) - half
        const d = Math.hypot(u, v)
        const edgeR2 = half - 16 * dpr
        if (d > edgeR2) {
          u = (u / d) * edgeR2
          v = (v / d) * edgeR2
        }
        const r = (active ? 11 : 9) * dpr
        ctx.fillStyle = color
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 1.5 * dpr
        ctx.beginPath()
        ctx.arc(u + half, v + half, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#ffffff'
        ctx.font = `bold ${r * 1.05}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, u + half, v + half)
      }
      const taxi = deliveryPins.kind === 'taxi'
      pin(deliveryPins.pickup, taxi ? '客' : '集', taxi ? '#b8860b' : '#e07b1f', deliveryPins.phase === 'pickup')
      pin(deliveryPins.dropoff, taxi ? '目' : '配', '#1f9d55', deliveryPins.phase === 'dropoff')
    }

    // ---- サーバー抜き打ちイベント（範囲の外は縁に寄せて方向だけ示す） ----
    if (eventPin) {
      let u = toU(eventPin.x, eventPin.z) - half, v = toV(eventPin.x, eventPin.z) - half
      const d = Math.hypot(u, v)
      const edgeR3 = half - 16 * dpr
      const inside = d <= edgeR3
      if (!inside) {
        u = (u / d) * edgeR3
        v = (v / d) * edgeR3
      }
      if (inside) {
        ctx.fillStyle = 'rgba(255, 79, 184, 0.20)'
        ctx.strokeStyle = 'rgba(255, 79, 184, 0.95)'
        ctx.lineWidth = 1.5 * dpr
        ctx.beginPath()
        ctx.arc(u + half, v + half, Math.max(10 * dpr, eventPin.radius * k), 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
      ctx.fillStyle = '#ff4fb8'
      ctx.font = `bold ${15 * dpr}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('★', u + half, v + half)
    }

    // ---- 自分（中心の矢印） ----
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = '#d8282b'
    ctx.lineWidth = 1.5 * dpr
    ctx.beginPath()
    ctx.moveTo(half, half - 9 * dpr)
    ctx.lineTo(half + 6 * dpr, half + 7 * dpr)
    ctx.lineTo(half, half + 3 * dpr)
    ctx.lineTo(half - 6 * dpr, half + 7 * dpr)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()

    // ---- 北の向き・縁・縮尺 ----
    const nu = -fx, nv = fz // 北（-z）が画面上でどちらか
    const nl = Math.hypot(nu, nv) || 1
    const nr = half - 11 * dpr
    ctx.font = `bold ${11 * dpr}px system-ui, sans-serif`
    ctx.fillStyle = '#ff6b5e'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('N', half + (nu / nl) * nr, half + (nv / nl) * nr)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)'
    ctx.lineWidth = 1.5 * dpr
    ctx.beginPath()
    ctx.arc(half, half, half - dpr, 0, Math.PI * 2)
    ctx.stroke()
    ctx.font = `${9 * dpr}px system-ui, sans-serif`
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)'
    ctx.fillText(`半径 ${Math.round(R / 10) * 10}m`, half, size - 12 * dpr)
  }
}
