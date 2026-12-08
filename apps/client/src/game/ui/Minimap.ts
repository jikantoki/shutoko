/**
 * ミニマップ（進行方向が上）。Canvas 2D に、近くの道路・MOB・ほかのプレイヤー・JCT名を描く。
 * 毎フレームではなく 1秒に15回ほど描き直す。
 */
import type { RoadNetwork } from '@shutoko/shared'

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

// 道路の色（下から順に描く）
const STYLES = [
  { kind: 'secondary', link: false, color: '#3a4152' },
  { kind: 'primary', link: false, color: '#4a5264' },
  { kind: 'trunk', link: false, color: '#5a6377' },
  { kind: 'motorway', link: true, color: '#a87b36' },
  { kind: 'motorway', link: false, color: '#e8a63a' },
] as const

export class Minimap {
  private labels: Label[] = []
  private range = 400

  constructor(private net: RoadNetwork) {
    // JCT・出入口の名前（同じ名前は1つにまとめる）
    const seen = new Set<string>()
    for (const p of net.points) {
      if (p.kind !== 'motorway_junction' || !p.name || seen.has(p.name)) continue
      seen.add(p.name)
      this.labels.push({ name: p.name, x: p.x, z: p.z })
    }
  }

  draw(
    canvas: HTMLCanvasElement,
    view: MinimapView,
    mob: Float32Array,
    mobCount: number,
    others: { x: number; z: number }[],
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

    // ---- 道路 ----
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const reach = R * 1.45
    for (const st of STYLES) {
      ctx.strokeStyle = st.color
      for (const e of this.net.edges) {
        if (e.kind !== st.kind || (st.kind === 'motorway' && e.link !== st.link)) continue
        if (Math.hypot(e.cx - px, e.cz - pz) - e.radius > reach) continue
        ctx.lineWidth = Math.max(1.2 * dpr, e.width * k)
        ctx.beginPath()
        for (let i = 0; i < e.pointCount; i++) {
          const u = toU(e.xs[i], e.zs[i])
          const v = toV(e.xs[i], e.zs[i])
          if (i === 0) ctx.moveTo(u, v)
          else ctx.lineTo(u, v)
        }
        ctx.stroke()
      }
    }

    // ---- MOB（点） ----
    ctx.fillStyle = 'rgba(220, 228, 245, 0.85)'
    const dot = Math.max(1.2, 1.4 * dpr)
    for (let i = 0; i < mobCount; i++) {
      const x = mob[i * 2], z = mob[i * 2 + 1]
      if (Math.abs(x - px) > reach || Math.abs(z - pz) > reach) continue
      ctx.fillRect(toU(x, z) - dot / 2, toV(x, z) - dot / 2, dot, dot)
    }

    // ---- ほかのプレイヤー ----
    ctx.fillStyle = '#4fb3ff'
    for (const o of others) {
      ctx.beginPath()
      ctx.arc(toU(o.x, o.z), toV(o.x, o.z), 3.5 * dpr, 0, Math.PI * 2)
      ctx.fill()
    }

    // ---- JCT・出入口の名前 ----
    ctx.font = `${10 * dpr}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const l of this.labels) {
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
