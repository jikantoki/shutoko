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
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoadNetwork, type Edge } from '@shutoko/shared'
import { WALL_GAP, type RoadLayout } from './RoadLayout.ts'

/** 壁（ガードレール）の高さ。RoadBuilder の PARAPET と同じ */
const WALL_TOP = 1.0
/** 緑看板の板の高さと、路面から板の中心までの高さ（板の下端は路面から約 5m） */
const GREEN_H = 2.3
const GREEN_Y = 5.0 + GREEN_H / 2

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
        // 看板は柱（壁）の内側に収める。対向車線や隣の道路の上にはみ出さない
        const w = Math.min(12, Math.max(6.5, pos.edge.width * 0.95), sp.inner - 0.7)
        this.specs.push({
          kind: 'green',
          x: smp.x,
          y: smp.y + GREEN_Y,
          z: smp.z,
          yaw: Math.atan2(-smp.dz, smp.dx),
          w,
          h: GREEN_H,
          panels,
          span: pos.edge.width / 2 + 0.6,
          spanL: sp.l,
          spanR: sp.r,
          key: `g|${w.toFixed(1)}|${panels.map((p) => p.arrow + p.text + (p.sub ?? '') + (p.ref ?? '')).join('|')}`,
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
      // 最初の子は板（緑看板は板が複数ある Group。材質は共通）
      const board = l.mesh.children[0]
      const mesh = (board instanceof THREE.Mesh ? board : board.children[0]) as THREE.Mesh
      ;(mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = this.glow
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
    // 看板（表に文字、ほかの面は灰色 = テクスチャの角の色）。
    // 緑看板は実写どおり板を1枚ずつ分けて掛ける（白い距離パネルは少し背が低い）
    const boardMesh = new THREE.Group()
    const rects: UvRect[] = tex.userData.rects ?? [{ u0: 0, u1: 1, v0: 0, v1: 1 }]
    const boards: THREE.BufferGeometry[] = []
    for (const r of rects) {
      const board = new THREE.BoxGeometry(0.12, (r.v1 - r.v0) * s.h, (r.u1 - r.u0) * s.w)
      const uv = board.getAttribute('uv') as THREE.BufferAttribute
      // BoxGeometry の面の順: +x, -x, +y, -y, +z, -z。-x（来る車の方）が表（u は右へ、v は上へ増える）
      for (let i = 0; i < uv.count; i++) {
        const face = Math.floor(i / 4)
        if (face !== 1) uv.setXY(i, 0.003, 0.003)
        else uv.setXY(i, r.u0 + uv.getX(i) * (r.u1 - r.u0), r.v0 + uv.getY(i) * (r.v1 - r.v0))
      }
      board.translate(0, ((r.v0 + r.v1) / 2 - 0.5) * s.h, ((r.u0 + r.u1) / 2 - 0.5) * s.w)
      boards.push(board)
    }
    // 板はまとめて1つのメッシュにする（描画命令を減らす）
    const merged = boards.length > 1 ? mergeGeometries(boards, false) : boards[0]
    if (merged !== boards[0]) for (const b of boards) b.dispose()
    boardMesh.add(new THREE.Mesh(merged, mat))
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
      const POLE_BOTTOM = -GREEN_Y + WALL_TOP // 壁の上端（看板の中心からの高さ）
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
    // 柱・梁・斜材もまとめて1つのメッシュにする
    if (parts.length) {
      const frame = parts.length > 1 ? mergeGeometries(parts, false) : parts[0]
      if (frame !== parts[0]) for (const p of parts) p.dispose()
      g.add(new THREE.Mesh(frame, s.kind === 'green' ? this.frameMat : this.poleMat))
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
    const pxPerM = s.kind === 'green' ? 120 : 128
    const W = Math.min(2048, Math.round(s.w * pxPerM))
    const H = Math.round(s.h * pxPerM)
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    // いちばん外（箱のほかの面が使う色）
    ctx.fillStyle = '#5b6068'
    ctx.fillRect(0, 0, W, H)
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'
    let rects: PanelRect[] = [{ x0: 0, x1: W, y0: 0, y1: H }]
    if (s.kind === 'green') {
      rects = drawGreen(ctx, s.panels, W, H)
    } else {
      const b = Math.max(3, H * 0.05)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(4, 4, W - 8, H - 8)
      ctx.fillStyle = BLUE
      ctx.fillRect(4 + b, 4 + b, W - 8 - b * 2, H - 8 - b * 2)
      ctx.fillStyle = '#ffffff'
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
    // 板ごとの、テクスチャ上の範囲（0〜1）。create() で板を分けて貼るのに使う
    tex.userData.rects = rects.map(
      (r): UvRect => ({ u0: r.x0 / W, u1: r.x1 / W, v0: 1 - r.y1 / H, v1: 1 - r.y0 / H }),
    )
    this.textures.set(s.key, { tex, refs: 1 })
    return tex
  }
}

/** キャンバス上の板の範囲（px） */
interface PanelRect {
  x0: number
  x1: number
  y0: number
  y1: number
}

/** テクスチャ上の板の範囲（0〜1、v は下が 0） */
interface UvRect {
  u0: number
  u1: number
  v0: number
  v1: number
}

const font = (px: number) => `bold ${px}px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif`
/** 英字（英語表記・路線番号・JCT・距離）。実写の細めの書体に寄せる */
const fontEn = (px: number) => `bold ${px}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif`

/** (x, y) を中心に、横 sx・縦 sy 倍で文字を書く（ctx.font は先に設定しておく） */
function textAt(ctx: CanvasRenderingContext2D, str: string, x: number, y: number, sx: number, sy: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(sx, sy)
  ctx.fillText(str, 0, 0)
  ctx.restore()
}

/**
 * 入りきらない文字の縮め方。まず横だけ縮め（長体、0.8 倍まで）、それでも入らなければ全体を小さくする。
 * 下限は作らない（必ず板の中に収める）
 */
function fitScale(natural: number, avail: number): { sx: number; sy: number } {
  const f = natural > 0 ? Math.min(1, avail / natural) : 1
  return { sx: f, sy: f >= 0.8 ? 1 : f / 0.8 }
}

/**
 * 行き先を語に分ける。「羽田・銀座」→ 羽田 / 銀座（実写は語を横に並べ、それぞれの下に英語）。
 * 実写の1枚の板に出る行き先は2つまでなので、3つ目以降は出さない（OSM の車線ごとの「|」区切りの重複も消す）。
 * 路線番号が丸で出るときは「6号向島線」の「6号」を外す
 */
function itemsOf(p: Panel): { ja: string; en: string }[] {
  let text = p.text
  if (p.ref && text.startsWith(`${p.ref}号`) && text.length > p.ref.length + 2) text = text.slice(p.ref.length + 1)
  const parts = [...new Set(text.split(/[・／/|;]/).map((t) => t.trim()).filter(Boolean))].slice(0, 2)
  if (parts.length <= 1) {
    const one = parts[0] ?? text
    return [{ ja: one, en: englishOf(one) || (one === p.text ? (p.en ?? '') : '') }]
  }
  return parts.map((t) => ({ ja: t, en: englishOf(t) }))
}

/** 首都高の路線番号（白い丸囲み。実写の ⑥ C1 など） */
function drawRouteBadge(ctx: CanvasRenderingContext2D, ref: string, x: number, y: number, r: number): void {
  ctx.save()
  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineWidth = r * 0.14
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.font = fontEn(ref.length > 1 ? r * 1.05 : r * 1.35)
  const w = ctx.measureText(ref).width
  textAt(ctx, ref, x, y + r * 0.06, Math.min(1, (r * 1.5) / w), 1)
  ctx.restore()
}

/**
 * 緑看板（首都高）。実写（江戸橋JCT手前など）に寄せたレイアウト:
 *   - 板は行き先ごとに1枚ずつ分かれ、すき間を空けて並ぶ。板の幅は中身の量に合わせて配分
 *   - 上段に行き先（日本語・大）、その下に英語（小）。「羽田・銀座」は語ごとに横に並べる
 *   - 下段に車線を指す下向き矢印（分岐は斜め下）、その左に路線番号の丸
 *   - 白い距離パネル（江戸橋 / JCT / 200m）は細く、緑の板より背が低い
 * 文字は板の幅を超えない（長体 → 縮小の順に、必ず収める）
 */
function drawGreen(ctx: CanvasRenderingContext2D, panels: Panel[], W: number, H: number): PanelRect[] {
  const M = 4 // 外周（箱のほかの面の色を残す）
  const gap = H * 0.08
  const pad = H * 0.12
  const JA = H * 0.27
  const EN = H * 0.1
  const ITEM_GAP = H * 0.16
  const plans = panels.map((p) => {
    if (p.note) {
      // 「芝浦JCT」も「芝浦 / JCT」の段に分ける（実写は 江戸橋 / JCT / 200m の3段）
      const name = p.text.replace(/\s*(JCT|IC)$/, ' $1')
      const lines = [...name.split(' '), ...(p.sub ? [p.sub] : [])].filter(Boolean)
      const k3 = lines.length >= 3 ? 0.82 : 1
      const sizes = lines.map((l, i) => k3 * (i === 0 ? H * 0.2 : /^\d+m$/.test(l) ? H * 0.17 : H * 0.14))
      let top = 0
      lines.forEach((l, i) => {
        ctx.font = (/^[\x20-\x7e]+$/.test(l) ? fontEn : font)(sizes[i])
        top = Math.max(top, ctx.measureText(l).width)
      })
      return { p, lines, sizes, items: [], top, nat: Math.max(H * 0.5, top + H * 0.16) }
    }
    const items = itemsOf(p).map((it) => {
      ctx.font = font(JA)
      const wj = ctx.measureText(it.ja).width
      ctx.font = fontEn(EN)
      const we = it.en ? ctx.measureText(it.en).width : 0
      // 英語が長すぎるときは英語の方を余分に縮める（日本語が小さくなりすぎないように）
      return { ...it, wj, we, w: Math.max(wj, Math.min(we, wj * 1.4 + H * 0.2)) }
    })
    const top = items.reduce((a, it) => a + it.w, 0) + ITEM_GAP * (items.length - 1)
    const bottom = p.ref || p.sub ? H * 0.95 : H * 0.5
    return { p, lines: [] as string[], sizes: [] as number[], items, top, nat: Math.max(top + pad * 2, bottom, H * 0.8) }
  })
  // 板の幅の配分: 距離パネルを先に（看板全体の3割まで）取り、残りを緑の板に中身の量の割合で分ける
  const avail = W - M * 2 - gap * (panels.length - 1)
  let noteSum = 0
  let greenSum = 0
  for (const pl of plans) {
    if (pl.p.note) noteSum += pl.nat
    else greenSum += pl.nat
  }
  let noteK = 1
  let greenK = 1
  if (greenSum === 0) noteK = avail / noteSum
  else {
    if (noteSum > 0) noteK = Math.min(1, (avail * 0.3) / noteSum)
    greenK = (avail - noteSum * noteK) / greenSum
  }
  const rects: PanelRect[] = []
  let x = M
  for (const pl of plans) {
    const p = pl.p
    const pw = pl.nat * (p.note ? noteK : greenK)
    const y0 = M
    const y1 = p.note ? M + (H - M * 2) * 0.7 : H - M
    const hh = y1 - y0
    const cx = x + pw / 2
    rects.push({ x0: x, x1: x + pw, y0, y1 })
    // 板と、内側の縁取り線
    const ins = H * 0.035
    ctx.fillStyle = p.note ? '#f3f3ef' : GREEN
    ctx.beginPath()
    ctx.roundRect(x, y0, pw, hh, H * 0.03)
    ctx.fill()
    ctx.strokeStyle = p.note ? '#1c2024' : '#ffffff'
    ctx.lineWidth = Math.max(3, H * 0.014)
    ctx.beginPath()
    ctx.roundRect(x + ins, y0 + ins, pw - ins * 2, hh - ins * 2, H * 0.04)
    ctx.stroke()
    if (p.note) {
      // 白い距離パネル: 「江戸橋」「JCT」「200m」を縦に3段
      ctx.fillStyle = '#1c2024'
      const n = pl.lines.length
      pl.lines.forEach((l, i) => {
        ctx.font = (/^[\x20-\x7e]+$/.test(l) ? fontEn : font)(pl.sizes[i])
        const w = ctx.measureText(l).width
        const k = Math.min(1, (pw - H * 0.14) / w)
        textAt(ctx, l, cx, y0 + hh * (0.12 + (0.76 * (i + 0.5)) / n), k, k >= 0.8 ? 1 : k / 0.8)
      })
    } else {
      ctx.fillStyle = '#ffffff'
      const { sx, sy } = fitScale(pl.top, pw - pad * 2)
      const hasEn = pl.items.some((it) => it.en)
      let ix = cx - (pl.top * sx) / 2
      for (const it of pl.items) {
        const icx = ix + (it.w * sx) / 2
        ctx.font = font(JA)
        textAt(ctx, it.ja, icx, hasEn ? H * 0.27 : H * 0.33, sx * Math.min(1, it.w / it.wj), sy)
        if (it.en) {
          ctx.font = fontEn(EN)
          const ek = Math.min(1, it.w / it.we)
          textAt(ctx, it.en, icx, H * 0.49, sx * ek, sy)
        }
        ix += (it.w + ITEM_GAP) * sx
      }
      // 下段: 真ん中に矢印、左に路線番号の丸、右に「出口」。板が細いときは下段ごと小さくする
      const ay = H * 0.76
      const need = (p.ref || p.sub ? H * 0.44 : H * 0.2) * 2
      const k = Math.min(1, (pw - H * 0.1) / need)
      const r = H * 0.1 * k
      const off = H * 0.3 * k
      drawDownArrow(ctx, cx, ay, H * 0.3 * k, p.arrow)
      if (p.ref) drawRouteBadge(ctx, p.ref, cx - off, ay, r)
      if (p.sub) {
        ctx.font = font(H * 0.13 * k)
        const w = ctx.measureText(p.sub).width
        ctx.fillStyle = '#ffffff'
        textAt(ctx, p.sub, cx + off + H * 0.04 * k, ay, Math.min(1, (H * 0.3 * k) / w), 1)
      }
    }
    x += pw + gap
  }
  return rects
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
