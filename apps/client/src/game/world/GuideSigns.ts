/**
 * 案内標識（青看板・緑看板）。
 *
 *   緑（首都高の分岐）… 分岐の約120m手前に、門型の柱で道路の上に掲げる。
 *                       行き先は OSM の destination、なければ分岐点の名前（○○出口・○○JCT）や
 *                       分岐の先の路線名（湾岸線など）から自動で作る。矢印は分岐する側に向ける
 *   青（交差点名）     … 名前のある信号交差点の、それぞれの入口の信号の上
 *   青（行き先）       … 一般道で destination の入っている分岐（ランプなど）の入口
 *
 * 数が多いので、車の近くのものだけ作り、遠くなったら捨てる（文字の画像も使い回す）。
 */
import * as THREE from 'three'
import { RoadNetwork, type Edge } from '@shutoko/shared'

type Kind = 'green' | 'blue' | 'blueDest'

interface Panel {
  arrow: 'up' | 'left' | 'right'
  text: string
  sub?: string
}

interface Spec {
  kind: Kind
  x: number
  y: number
  z: number
  yaw: number
  w: number
  h: number
  panels: Panel[]
  /** 門型の柱の間隔（緑看板のみ） */
  span: number
  key: string
}

interface Live {
  spec: Spec
  mesh: THREE.Group
}

const GREEN = '#1f7a45'
const BLUE = '#1d4fa8'
const NEAR = { green: 900, blue: 320, blueDest: 400 }

/** 「首都高速都心環状線」→「都心環状線」 */
function shortRoute(name: string): string {
  return name.replace(/^首都高速(道路)?/, '').replace(/^\d+号/, (m) => m) || name
}

export class GuideSigns {
  readonly root = new THREE.Group()
  private specs: Spec[] = []
  private live = new Map<Spec, Live>()
  private textures = new Map<string, { tex: THREE.CanvasTexture; refs: number }>()
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6, metalness: 0.5 })
  private glow = 0.2

  constructor(private net: RoadNetwork) {
    this.buildGreen()
    this.buildBlue()
  }

  get count(): number {
    return this.specs.length
  }

  // ---------------------------------------------------------------
  // 緑看板（首都高の分岐）
  // ---------------------------------------------------------------
  private buildGreen(): void {
    const net = this.net
    const outOf = new Map<number, Edge[]>()
    const inOf = new Map<number, Edge[]>()
    for (const e of net.simEdges) {
      ;(outOf.get(e.from) ?? outOf.set(e.from, []).get(e.from)!).push(e)
      ;(inOf.get(e.to) ?? inOf.set(e.to, []).get(e.to)!).push(e)
    }
    const junctions = net.points.filter((p) => p.kind === 'motorway_junction' && p.name)
    for (const [node, outs] of outOf) {
      const ins = inOf.get(node) ?? []
      if (outs.length !== 2 || ins.length === 0) continue
      const main = ins.reduce((a, b) => (b.lanes > a.lanes ? b : a))
      const n = main.pointCount - 1
      const nx = main.xs[n], nz = main.zs[n]
      // 分岐点の名前（○○出口・○○JCT）
      let jname = ''
      let best = 80
      for (const p of junctions) {
        const d = Math.hypot(p.x - nx, p.z - nz)
        if (d < best) {
          best = d
          jname = p.name!
        }
      }
      // 左右の判定（分岐して 60m 先の位置を、本線の向きの右方向で比べる）
      const fdx = main.xs[n] - main.xs[n - 1], fdz = main.zs[n] - main.zs[n - 1]
      const fl = Math.hypot(fdx, fdz) || 1
      const rx = -fdz / fl, rz = fdx / fl
      const side = (e: Edge) => {
        const s = Math.min(60, e.length)
        const i = Math.min(e.segmentAt(s) + 1, e.pointCount - 1)
        return (e.xs[i] - nx) * rx + (e.zs[i] - nz) * rz
      }
      const [a, b] = outs
      const sa = side(a), sb = side(b)
      const left = sa < sb ? a : b
      const right = left === a ? b : a
      const straight = (e: Edge) => !e.link && (e.name === main.name || (!left.link === !right.link ? false : true))
      const panelFor = (e: Edge, dir: 'left' | 'right'): Panel => {
        const text = e.dest || this.routeAhead(e, jname)
        const arrow = straight(e) && !e.link ? 'up' : dir
        const sub = e.link && /出口|出入口/.test(jname) ? '出口' : e.ref && !e.link ? e.ref : undefined
        return { arrow, text, sub }
      }
      const panels = [panelFor(left, 'left'), panelFor(right, 'right')]
      // 看板の位置: 分岐の 120m 手前（本線が短ければ、その始まり）
      const s = Math.max(0, main.length - 120)
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      net.sample(main, s, 0, smp)
      const w = Math.min(12, Math.max(6.5, main.width * 0.95))
      this.specs.push({
        kind: 'green',
        x: smp.x,
        y: smp.y + 5.8,
        z: smp.z,
        yaw: Math.atan2(-smp.dz, smp.dx),
        w,
        h: 2.4,
        panels,
        span: main.width / 2 + 0.6,
        key: `g|${panels.map((p) => p.arrow + p.text + (p.sub ?? '')).join('|')}`,
      })
    }
  }

  /** 分岐の先の行き先（出口の名前、または合流する路線の名前） */
  private routeAhead(e: Edge, jname: string): string {
    if (e.link && /出口|出入口/.test(jname)) return jname.replace(/出入口|出口/, '')
    // 1.5km 先まで、ランプでない首都高を探してその路線名を使う
    let cur: Edge | undefined = e
    let len = 0
    while (cur && len < 1500) {
      if (!cur.link && cur.name) return shortRoute(cur.name)
      len += cur.length
      cur = cur.next.length ? this.net.allEdges[cur.next[0]] : undefined
    }
    if (e.link) return jname ? jname.replace(/ジャンクション|JCT/, '') + '方面' : '出口'
    return shortRoute(e.name || e.ref || '首都高速')
  }

  // ---------------------------------------------------------------
  // 青看板（交差点名・行き先）
  // ---------------------------------------------------------------
  private buildBlue(): void {
    const net = this.net
    const CELL = 30
    const ends = new Map<number, Edge[]>()
    const key = (x: number, z: number) => (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768)
    for (const e of net.groundEdges) {
      if (e.length < 12) continue
      const n = e.pointCount - 1
      const k = key(e.xs[n], e.zs[n])
      ;(ends.get(k) ?? ends.set(k, []).get(k)!).push(e)
    }
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const seen = new Set<string>()
    for (const p of net.points) {
      if (p.kind !== 'traffic_signals' || !p.name) continue
      const found: Edge[] = []
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const e of ends.get(key(p.x + dx * CELL, p.z + dz * CELL)) ?? []) {
            const n = e.pointCount - 1
            if (Math.hypot(e.xs[n] - p.x, e.zs[n] - p.z) < 18) found.push(e)
          }
        }
      }
      for (const e of found.slice(0, 6)) {
        net.sample(e, Math.max(0, e.length - 3), RoadNetwork.laneOffset(e, 0), smp)
        const k = `${p.name}|${Math.round(smp.x / 4)}|${Math.round(smp.z / 4)}`
        if (seen.has(k)) continue
        seen.add(k)
        this.specs.push({
          kind: 'blue',
          x: smp.x,
          y: smp.y + 6.5,
          z: smp.z,
          yaw: Math.atan2(-smp.dz, smp.dx),
          w: Math.min(3.2, 0.9 + p.name.length * 0.32),
          h: 0.6,
          panels: [{ arrow: 'up', text: p.name }],
          span: 0,
          key: `b|${p.name}`,
        })
      }
    }
    // 行き先の入っている一般道の分岐（ランプなど）
    for (const e of net.edges) {
      if (!e.dest || e.kind === 'motorway' || e.length < 20) continue
      net.sample(e, Math.min(12, e.length / 3), e.width / 2 + 0.8, smp)
      this.specs.push({
        kind: 'blueDest',
        x: smp.x,
        y: smp.y + 3.2,
        z: smp.z,
        yaw: Math.atan2(-smp.dz, smp.dx),
        w: 2.6,
        h: 1.1,
        panels: [{ arrow: 'up', text: e.dest }],
        span: 0,
        key: `d|${e.dest}`,
      })
    }
  }

  // ---------------------------------------------------------------
  // 近くのものだけ作る
  // ---------------------------------------------------------------
  update(x: number, z: number): void {
    for (const s of this.specs) {
      const d = Math.hypot(s.x - x, s.z - z)
      const near = NEAR[s.kind]
      const l = this.live.get(s)
      if (!l && d < near) this.create(s)
      else if (l && d > near * 1.3) this.remove(l)
    }
  }

  /** 夜は少し光って見える（反射材） */
  setNight(night: number): void {
    this.glow = 0.12 + 0.45 * night
    for (const l of this.live.values()) {
      const m = (l.mesh.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial
      m.emissiveIntensity = this.glow
    }
  }

  private create(s: Spec): void {
    const g = new THREE.Group()
    const tex = this.texture(s)
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: 0xffffff,
      emissiveIntensity: this.glow,
      roughness: 0.6,
    })
    // 看板（表に文字、ほかの面は灰色 = テクスチャの角の色）
    const board = new THREE.BoxGeometry(0.12, s.h, s.w)
    const uv = board.getAttribute('uv') as THREE.BufferAttribute
    // BoxGeometry の面の順: +x, -x, +y, -y, +z, -z。-x（来る車の方）が表
    for (let i = 0; i < uv.count; i++) {
      const face = Math.floor(i / 4)
      if (face !== 1) uv.setXY(i, 0.003, 0.003)
    }
    const boardMesh = new THREE.Mesh(board, mat)
    g.add(boardMesh)
    // 柱
    const parts: THREE.BufferGeometry[] = []
    if (s.kind === 'green') {
      for (const side of [-1, 1]) {
        const pole = new THREE.BoxGeometry(0.35, s.y - (s.y - 5.8) + 1.2, 0.35)
        pole.translate(0.25, -5.8 / 2 + s.h / 2 - 0.3, side * s.span)
        parts.push(pole)
      }
      const beam = new THREE.BoxGeometry(0.25, 0.3, s.span * 2 + 0.4)
      beam.translate(0.25, s.h / 2 - 0.2, 0)
      parts.push(beam)
    } else if (s.kind === 'blueDest') {
      const pole = new THREE.BoxGeometry(0.14, 3.2 + s.h / 2, 0.14)
      pole.translate(0.12, -(3.2 + s.h / 2) / 2 + s.h / 2, 0)
      parts.push(pole)
    }
    for (const p of parts) {
      const m = new THREE.Mesh(p, this.poleMat)
      g.add(m)
    }
    g.position.set(s.x, s.y, s.z)
    g.rotation.set(0, s.yaw, 0)
    g.updateMatrixWorld()
    this.root.add(g)
    this.live.set(s, { spec: s, mesh: g })
  }

  private remove(l: Live): void {
    this.root.remove(l.mesh)
    l.mesh.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose()
        if (o.material !== this.poleMat) (o.material as THREE.Material).dispose()
      }
    })
    const t = this.textures.get(l.spec.key)
    if (t && --t.refs <= 0) {
      t.tex.dispose()
      this.textures.delete(l.spec.key)
    }
    this.live.delete(l.spec)
  }

  private texture(s: Spec): THREE.CanvasTexture {
    const hit = this.textures.get(s.key)
    if (hit) {
      hit.refs++
      return hit.tex
    }
    const pxPerM = s.kind === 'green' ? 96 : 128
    const W = Math.min(2048, Math.round(s.w * pxPerM))
    const H = Math.round(s.h * pxPerM)
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    // いちばん外（箱のほかの面が使う色）
    ctx.fillStyle = '#5b6068'
    ctx.fillRect(0, 0, W, H)
    const bg = s.kind === 'green' ? GREEN : BLUE
    const b = Math.max(3, H * 0.05)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(4, 4, W - 8, H - 8)
    ctx.fillStyle = bg
    ctx.fillRect(4 + b, 4 + b, W - 8 - b * 2, H - 8 - b * 2)
    ctx.fillStyle = '#ffffff'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'
    const font = (px: number) => `bold ${px}px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif`
    if (s.kind === 'green') {
      const n = s.panels.length
      const pw = (W - 8) / n
      s.panels.forEach((p, i) => {
        const x0 = 4 + pw * i
        if (i > 0) {
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(x0 - 2, 4 + b, 4, H - 8 - b * 2)
        }
        // 矢印
        const ax = p.arrow === 'right' ? x0 + pw - H * 0.32 : x0 + H * 0.32
        drawArrow(ctx, ax, H * 0.5, H * 0.42, p.arrow)
        // 行き先（長いときは小さく）
        const textW = pw - H * 0.75
        const tx = p.arrow === 'right' ? x0 + (pw - H * 0.6) / 2 : x0 + H * 0.6 + textW / 2
        let px = H * 0.34
        ctx.font = font(px)
        while (ctx.measureText(p.text).width > textW && px > H * 0.14) {
          px -= 2
          ctx.font = font(px)
        }
        ctx.fillStyle = '#ffffff'
        ctx.fillText(p.text, tx, p.sub ? H * 0.42 : H * 0.5)
        if (p.sub) {
          ctx.font = font(H * 0.16)
          ctx.fillText(p.sub, tx, H * 0.75)
        }
      })
    } else {
      const p = s.panels[0]
      let px = H * (s.kind === 'blue' ? 0.55 : 0.36)
      const maxW = W - b * 2 - 20 - (s.kind === 'blueDest' ? H * 0.5 : 0)
      ctx.font = font(px)
      while (ctx.measureText(p.text).width > maxW && px > 10) {
        px -= 2
        ctx.font = font(px)
      }
      if (s.kind === 'blueDest') {
        drawArrow(ctx, H * 0.35, H * 0.5, H * 0.4, 'up')
        ctx.fillText(p.text, W / 2 + H * 0.2, H * 0.5)
      } else {
        ctx.fillText(p.text, W / 2, H * 0.52)
      }
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    this.textures.set(s.key, { tex, refs: 1 })
    return tex
  }
}

/** 白い矢印（上・左上・右上） */
function drawArrow(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, dir: 'up' | 'left' | 'right'): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(dir === 'up' ? 0 : dir === 'left' ? -Math.PI / 4 : Math.PI / 4)
  const s = size
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.moveTo(0, -s * 0.5)
  ctx.lineTo(s * 0.32, -s * 0.12)
  ctx.lineTo(s * 0.11, -s * 0.12)
  ctx.lineTo(s * 0.11, s * 0.5)
  ctx.lineTo(-s * 0.11, s * 0.5)
  ctx.lineTo(-s * 0.11, -s * 0.12)
  ctx.lineTo(-s * 0.32, -s * 0.12)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}
