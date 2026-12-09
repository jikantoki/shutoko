/**
 * 案内標識（青看板・緑看板）。
 *
 *   緑（首都高の分岐）… 分岐の手前に、門型の柱で道路の上に掲げる。柱は左右の壁（ガードレール）の上から立て、
 *                       看板は自分の車線の上に収める（対向車線・隣の道路の上にはみ出さない）。
 *                       行き先は OSM の destination、なければ分岐点の名前（○○出口・○○JCT）や
 *                       分岐の先の路線名（湾岸線など）から自動で作る。矢印は分岐する側に向ける
 *   青（交差点名）     … 名前のある信号交差点の、それぞれの入口の信号の上
 *   青（行き先）       … 一般道で destination の入っている分岐（ランプなど）の入口
 *
 * 数が多いので、車の近くのものだけ作り、遠くなったら捨てる（文字の画像も使い回す）。
 */
import * as THREE from 'three'
import { RoadNetwork, type Edge } from '@shutoko/shared'
import { WALL_GAP, type RoadLayout } from './RoadLayout.ts'

/** 壁（ガードレール）の高さ。RoadBuilder の PARAPET と同じ */
const WALL_TOP = 1.0

type Kind = 'green' | 'blue' | 'blueDest' | 'marking'

interface Panel {
  arrow: 'up' | 'left' | 'right'
  text: string
  sub?: string
  /** 路線番号（C1、6 など。シールドで描く） */
  ref?: string
  /** 英語表記 */
  en?: string
  /** 白地の案内パネル（JCT名＋距離） */
  note?: boolean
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
  /** 緑看板: 左右の柱の位置（道路の中心から。右がプラス、NaN = その側は柱なし＝片持ち） */
  spanL?: number
  spanR?: number
  key: string
}

interface Live {
  spec: Spec
  mesh: THREE.Group
}

const GREEN = '#0a6b3a'
const BLUE = '#1d4fa8'
const NEAR = { green: 900, blue: 320, blueDest: 400, marking: 700 }

/** 「首都高速都心環状線」→「都心環状線」 */
function shortRoute(name: string): string {
  return name.replace(/^首都高速(道路)?/, '').replace(/^\d+号/, (m) => m) || name
}

/** よく出る地名・路線名の英語表記 */
const EN: Record<string, string> = {
  羽田: 'Haneda', 銀座: 'Ginza', 横浜: 'Yokohama', 成田: 'Narita', 箱崎: 'Hakozaki',
  江戸橋: 'Edobashi', 向島: 'Mukojima', 湾岸: 'Bayshore', 都心環状: 'Inner Circular',
  台場: 'Daiba', 深川: 'Fukagawa', 小松川: 'Komatsugawa', 中央環状: 'Central Circular',
  新宿: 'Shinjuku', 渋谷: 'Shibuya', 池袋: 'Ikebukuro', 上野: 'Ueno', 品川: 'Shinagawa',
  目黒: 'Meguro', 大橋: 'Ohashi', 板橋: 'Itabashi', 埼玉: 'Saitama', 千葉: 'Chiba',
  葛西: 'Kasai', 有明: 'Ariake', 豊洲: 'Toyosu', 木場: 'Kiba', 辰巳: 'Tatsumi',
  汐留: 'Shiodome', 芝浦: 'Shibaura', 大井: 'Oi', 平和島: 'Heiwajima', 川崎: 'Kawasaki',
  浮島: 'Ukishima', 浦安: 'Urayasu', 市川: 'Ichikawa', 船橋: 'Funabashi', 松戸: 'Matsudo',
  練馬: 'Nerima', 高速埼玉大宮: 'Saitama-Omiya', 三郷: 'Misato', 川口: 'Kawaguchi',
  戸田: 'Toda', 美女木: 'Bijogi', 大宮: 'Omiya', 東北: 'Tohoku', 常磐: 'Joban',
  関越: 'Kan-etsu', 中央: 'Chuo', 東名: 'Tomei', 第三京浜: 'Daisan-Keihin',
  横浜横須賀: 'Yokohama-Yokosuka', 館山: 'Tateyama', 京葉: 'Keiyo', 東関東: 'Higashi-Kanto',
  新空港: 'Shinkuko', アクアライン: 'Aqua-Line', 圏央: 'Ken-O', 外環: 'Gaikan',
  首都高: 'Shutoko', 空港: 'Airport', 方面: '',
}

/** 行き先の英語表記を作る（分からなければ空） */
function englishOf(text: string): string {
  const route = text.match(/^(?:\d+号)?(.+?)線$/)
  if (route) {
    const en = EN[route[1]]
    return en ? `${en} Route` : ''
  }
  const parts = text.split(/[・／/]/).map((t) => EN[t.replace(/方面$/, '')] ?? '')
  return parts.every(Boolean) ? parts.join(' / ') : ''
}

export class GuideSigns {
  readonly root = new THREE.Group()
  private specs: Spec[] = []
  private live = new Map<Spec, Live>()
  private textures = new Map<string, { tex: THREE.CanvasTexture; refs: number }>()
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6, metalness: 0.5 })
  private frameMat = new THREE.MeshStandardMaterial({ color: 0xcfc8b8, roughness: 0.55, metalness: 0.35 })
  private glow = 0.2

  constructor(
    private net: RoadNetwork,
    /** 道路の重なりの整理結果（壁の位置）。看板の柱を壁の上に立てるのに使う */
    private layout?: RoadLayout,
  ) {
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
        const sub = e.link && /出口|出入口/.test(jname) ? '出口' : undefined
        const num = text.match(/^(\d+)号/)
        const ref = !e.link ? (num ? num[1] : e.ref || undefined) : undefined
        return { arrow, text, sub, ref, en: englishOf(text) || undefined }
      }
      const basePanels = [panelFor(left, 'left'), panelFor(right, 'right')]
      const jshort = jname
        ? jname.replace(/ジャンクション$/, ' JCT').replace(/出入口$/, '').replace(/出口$/, '')
        : ''
      // 分岐から dist m 手前の位置。前の分岐より手前になる場合は null（配置しない）
      const walkBack = (dist: number): { edge: Edge; at: number } | null => {
        let cur: Edge | undefined = main
        let remain = dist
        while (cur && remain > cur.length) {
          remain -= cur.length
          // cur の始点が前の分岐なら、それより手前には置かない
          if ((outOf.get(cur.from)?.length ?? 0) >= 2) return null
          const prevs: Edge[] = (inOf.get(cur.from) ?? []).filter(
            (f) => f.kind === 'motorway' && !f.link && f !== cur,
          )
          cur = prevs.sort(
            (a, b) =>
              Number(b.name === main.name && !!main.name) - Number(a.name === main.name && !!main.name) ||
              b.lanes - a.lanes,
          )[0]
        }
        if (!cur) return null
        return { edge: cur, at: cur.length - remain }
      }
      // 緑看板は分岐の 1km・500m・200m・0m 手前の4か所
      for (const dist of [1000, 500, 200, 0]) {
        const pos = walkBack(dist)
        if (!pos) continue
        const panels = basePanels.map((p) => ({ ...p }))
        if (jshort || dist > 0) {
          panels.splice(1, 0, {
            arrow: 'up',
            text: jshort || `${dist}m`,
            sub: jshort && dist > 0 ? `${dist}m` : undefined,
            note: true,
          })
        }
        const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
        net.sample(pos.edge, pos.at, 0, smp)
        const sp = this.spanAt(pos.edge, pos.at)
        this.specs.push({
          kind: 'green',
          x: smp.x,
          y: smp.y + 6.4,
          z: smp.z,
          yaw: Math.atan2(-smp.dz, smp.dx),
          // 看板は柱（壁）の内側に収める。対向車線や隣の道路の上にはみ出さない
          w: Math.min(12, Math.max(6.5, pos.edge.width * 0.95), sp.inner - 0.7),
          h: 3.0,
          panels,
          span: pos.edge.width / 2 + 0.6,
          spanL: sp.l,
          spanR: sp.r,
          key: `g|${panels.map((p) => p.arrow + p.text + (p.sub ?? '') + (p.ref ?? '')).join('|')}`,
        })
      }
      // 路面標示は分岐の手前 500m・200m・100m の3か所だけ（各車線に矢印＋路線番号）
      for (const dist of [500, 200, 100]) {
        const pos = walkBack(dist)
        if (!pos) continue
        const cur = pos.edge
        for (let lane = 0; lane < cur.lanes; lane++) {
          const off = RoadNetwork.laneOffset(cur, lane)
          const ms = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
          net.sample(cur, pos.at, off, ms)
          this.specs.push({
            kind: 'marking',
            x: ms.x,
            y: ms.y + 0.07,
            z: ms.z,
            yaw: Math.atan2(-ms.dz, ms.dx),
            w: 1.7,
            h: 8,
            panels: [{ arrow: 'up', text: cur.ref ?? '' }],
            span: 0,
            key: `m|${cur.ref ?? ''}`,
          })
        }
      }
    }
  }

  /**
   * 緑看板の柱の位置。道路の左右の壁（ガードレール）の位置を RoadLayout から取る。
   * 分岐・合流で壁がない側（隣の道路と路面がつながっている側）は NaN（柱を立てず片持ちにする）
   */
  private spanAt(e: Edge, at: number): { l: number; r: number; inner: number } {
    const hw = e.width / 2 + WALL_GAP
    const lay = this.layout?.get(e)
    if (!lay) return { l: -hw, r: hw, inner: hw * 2 }
    // 前後の頂点のうち近い方
    const i = e.segmentAt(at)
    const k = at - e.cum[i] > e.cum[i + 1] - at ? i + 1 : i
    const sc = lay.scale[k] || 1
    const l = lay.wallL[k] / sc
    const r = lay.wallR[k] / sc
    // 看板を載せてよい幅: 壁があれば壁の間、なければ自分の路面の端まで
    const il = Number.isNaN(l) ? Math.max(-hw, lay.clipL[k] / sc) : l
    const ir = Number.isNaN(r) ? Math.min(hw, lay.clipR[k] / sc) : r
    if (Number.isNaN(l) && Number.isNaN(r)) return { l: -hw, r: hw, inner: ir - il }
    return { l, r, inner: ir - il }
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
      if (l.spec.kind === 'marking') continue
      const m = (l.mesh.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial
      m.emissiveIntensity = this.glow
    }
  }

  private create(s: Spec): void {
    if (s.kind === 'marking') {
      const g = new THREE.Group()
      const tex = this.texture(s)
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -6,
      })
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(s.h, s.w), mat)
      mesh.rotation.set(-Math.PI / 2, 0, 0)
      g.add(mesh)
      g.position.set(s.x, s.y, s.z)
      g.rotation.set(0, s.yaw, 0)
      this.root.add(g)
      this.live.set(s, { spec: s, mesh: g })
      return
    }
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
      // 門型フレーム: 柱は左右の壁（ガードレール）の上から立てる。上下の梁＋斜材（実写のベージュ色のトラス）
      // 壁のない側（分岐・合流で隣の道路とつながっている側）は柱を立てず、反対側からの片持ちにする
      const l = s.spanL ?? -s.span
      const r = s.spanR ?? s.span
      const hasL = !Number.isNaN(l), hasR = !Number.isNaN(r)
      const half = s.w / 2
      // 看板の中心: 両側に柱があれば柱の間の真ん中、片側だけなら柱から自分の道路の側へ張り出す
      const bz = hasL && hasR ? (l + r) / 2 : hasL ? l + 0.35 + half : hasR ? r - 0.35 - half : 0
      boardMesh.position.z = bz
      const zl = hasL ? l : bz - half
      const zr = hasR ? r : bz + half
      const b0 = Math.min(zl, bz - half), b1 = Math.max(zr, bz + half)
      const POLE_BOTTOM = -6.4 + WALL_TOP // 壁の上端（看板の中心からの高さ）
      const poleH = s.h / 2 + 0.4 - POLE_BOTTOM
      for (const [has, z, side] of [[hasL, zl, -1], [hasR, zr, 1]] as const) {
        if (!has) continue
        // 壁の線の真上に立てる（柱の太さの分だけ外へ）
        const pole = new THREE.BoxGeometry(0.45, poleH, 0.45)
        pole.translate(0.35, POLE_BOTTOM + poleH / 2, z + side * 0.12)
        parts.push(pole)
      }
      for (const dy of [s.h / 2 + 0.25, -s.h / 2 - 0.25]) {
        const beam = new THREE.BoxGeometry(0.3, 0.35, b1 - b0 + 0.5)
        beam.translate(0.35, dy, (b0 + b1) / 2)
        parts.push(beam)
      }
      const diagLen = Math.hypot(2.2, s.h + 0.5)
      for (let z = b0 + 1.1; z < b1; z += 2.2) {
        const diag = new THREE.BoxGeometry(0.14, diagLen, 0.14)
        diag.rotateX(Math.atan2(2.2, s.h + 0.5) * (Math.round(z / 2.2) % 2 === 0 ? 1 : -1))
        diag.translate(0.35, 0, z)
        parts.push(diag)
      }
    } else if (s.kind === 'blueDest') {
      const pole = new THREE.BoxGeometry(0.14, 3.2 + s.h / 2, 0.14)
      pole.translate(0.12, -(3.2 + s.h / 2) / 2 + s.h / 2, 0)
      parts.push(pole)
    }
    for (const p of parts) {
      const m = new THREE.Mesh(p, s.kind === 'green' ? this.frameMat : this.poleMat)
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
        if (o.material !== this.poleMat && o.material !== this.frameMat) (o.material as THREE.Material).dispose()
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
    if (s.kind === 'marking') {
      const c = document.createElement('canvas')
      c.width = 512
      c.height = 128
      const ctx = c.getContext('2d')!
      ctx.clearRect(0, 0, 512, 128)
      ctx.fillStyle = 'rgba(235,235,228,0.88)'
      // 矢印（右が進行方向）
      ctx.beginPath()
      ctx.moveTo(500, 64)
      ctx.lineTo(400, 14)
      ctx.lineTo(400, 44)
      ctx.lineTo(300, 44)
      ctx.lineTo(300, 84)
      ctx.lineTo(400, 84)
      ctx.lineTo(400, 114)
      ctx.closePath()
      ctx.fill()
      // 路線番号（進行方向に縦長）
      const ref = s.panels[0].text
      if (ref) {
        ctx.save()
        ctx.translate(150, 64)
        ctx.scale(2.2, 1)
        ctx.font = 'bold 64px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(ref, 0, 2)
        ctx.restore()
      }
      const tex = new THREE.CanvasTexture(c)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = 4
      this.textures.set(s.key, { tex, refs: 1 })
      return tex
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
      // パネルごとに枠を分ける（実写は板が分かれている）
      const n = s.panels.length
      const gap = H * 0.035
      const pw = (W - 8 - gap * (n - 1)) / n
      s.panels.forEach((p, i) => {
        const x0 = 4 + (pw + gap) * i
        const cx = x0 + pw / 2
        ctx.fillStyle = p.note ? '#f2f2ee' : bg
        ctx.fillRect(x0, 4, pw, H - 8)
        ctx.strokeStyle = p.note ? '#22262a' : '#ffffff'
        ctx.lineWidth = Math.max(3, H * 0.018)
        ctx.strokeRect(x0 + b * 0.7, 4 + b * 0.7, pw - b * 1.4, H - 8 - b * 1.4)
        ctx.fillStyle = p.note ? '#1c2024' : '#ffffff'
        if (p.note) {
          let px = H * 0.3
          ctx.font = font(px)
          while (ctx.measureText(p.text).width > pw - H * 0.25 && px > H * 0.13) {
            px -= 2
            ctx.font = font(px)
          }
          ctx.fillText(p.text, cx, H * 0.36)
          if (p.sub) {
            ctx.font = font(H * 0.26)
            ctx.fillText(p.sub, cx, H * 0.68)
          }
          return
        }
        // 路線番号シールド（左上）
        let textLeft = x0 + H * 0.14
        if (p.ref) {
          const sw = H * 0.34
          const sh = H * 0.3
          const sx = x0 + H * 0.12
          const sy = H * 0.1
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = Math.max(2.5, H * 0.016)
          ctx.beginPath()
          ctx.roundRect(sx, sy, sw, sh, H * 0.07)
          ctx.stroke()
          ctx.font = font(H * 0.19)
          ctx.fillStyle = '#ffffff'
          ctx.fillText(p.ref, sx + sw / 2, sy + sh / 2 + 1)
          textLeft = sx + sw + H * 0.08
        }
        // 行き先（上段）
        const textW = x0 + pw - H * 0.12 - textLeft
        let px = H * 0.3
        ctx.font = font(px)
        while (ctx.measureText(p.text).width > textW && px > H * 0.13) {
          px -= 2
          ctx.font = font(px)
        }
        ctx.fillStyle = '#ffffff'
        ctx.fillText(p.text, textLeft + textW / 2, H * 0.26)
        // 英語表記（中段）
        if (p.en) {
          let epx = H * 0.13
          ctx.font = font(epx)
          while (ctx.measureText(p.en).width > pw - H * 0.3 && epx > H * 0.07) {
            epx -= 1
            ctx.font = font(epx)
          }
          ctx.fillText(p.en, cx, H * 0.47)
        }
        if (p.sub) {
          ctx.font = font(H * 0.15)
          ctx.fillText(p.sub, cx, H * 0.47)
        }
        // 矢印（下段・車線を指す下向き。分岐は斜め下）
        drawDownArrow(ctx, cx, H * 0.76, H * 0.34, p.arrow)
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

/** 下向き矢印（直進は真下、分岐は斜め下） */
function drawDownArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  dir: 'up' | 'left' | 'right',
): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(dir === 'up' ? Math.PI : dir === 'left' ? Math.PI + Math.PI / 4 : Math.PI - Math.PI / 4)
  const s = size
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.moveTo(0, -s * 0.5)
  ctx.lineTo(s * 0.34, -s * 0.1)
  ctx.lineTo(s * 0.13, -s * 0.1)
  ctx.lineTo(s * 0.13, s * 0.5)
  ctx.lineTo(-s * 0.13, s * 0.5)
  ctx.lineTo(-s * 0.13, -s * 0.1)
  ctx.lineTo(-s * 0.34, -s * 0.1)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}
