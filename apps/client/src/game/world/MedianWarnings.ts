/**
 * 中央分離帯の先端の二灯式警告灯。
 *
 * 交差点で切れた中央分離帯が再開する先端（鼻先）に車が刺さるため、実物と同じ
 * 黄色い筐体の縦型二灯式警告灯を、近づく車へ向けて立てる（2026-12-17）。
 * 形は信号機の灯器を縦向きにして二灯にしたもので、上段と下段が歩行者信号の
 * 青点滅と同じ速さ（0.5秒ごと）で交互に黄色く点滅する。土台は黒と黄色の
 * 斜めストライプの防護標識を付けたコンクリートの塊（実写の分離帯先端）。
 *
 * 先端の判定は medianWarning.ts（分離帯の植え込みが始まる所）。横位置は
 * 植え込みと同じ測り方（向かいの車道までのすき間の半分）で分離帯の真ん中に置く。
 * 数が多い（1万5千か所ほど）ので、信号機と同じくカメラの近く（500m）のものだけを
 * 部品ごとのインスタンスでまとめて描く。点いている灯だけを描き、0.5秒ごとに
 * 上段と下段へ置き直す。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { junctionsOf, isMedianSide, type Edge, type RoadNetwork } from '@shutoko/shared'
import { medianProfile } from './Roadside.ts'
import { findMedianNoses, medianWarningUpperLit } from './medianWarning.ts'
import type { RoadLayout } from './RoadLayout.ts'

/** 近くのものだけ描く距離と、一度に描く数の上限 */
const SHOW = 500
const CAPACITY = 600
const MOVE = 25
/** 先端から少し奥に立てる（土台が植え込みの上に収まるように） */
const SETBACK = 1.1
/** 土台の大きさ（長さ・高さ・幅）と、灯器の大きさ・灯の間隔・半径 */
const BASE = { l: 1.5, h: 0.5, w: 0.72 }
const HEAD = { d: 0.2, h: 1.0, w: 0.46, gap: 0.52, r: 0.16 }
/** 灯器の中心の高さ（路面から） */
const HEAD_Y = BASE.h + 0.25 + HEAD.h / 2

const YELLOW = new THREE.Color(0.85, 0.55, 0.04)
const CONCRETE = new THREE.Color(0.62, 0.6, 0.55)
const GRAY = new THREE.Color(0.5, 0.52, 0.53)
const DARK = new THREE.Color(0.035, 0.037, 0.04)

interface Site {
  x: number
  y: number
  z: number
  yaw: number
}

export class MedianWarnings {
  readonly root = new THREE.Group()
  /** 立てた警告灯の総数 */
  siteCount: number
  private sites: Site[] = []
  private planned = new Set<number>()
  private placed = new Map<number, Site[]>()
  private grid = new Map<number, Site[]>()
  private active: Site[] = []
  private bases: THREE.InstancedMesh
  private stripes: THREE.InstancedMesh
  private heads: THREE.InstancedMesh
  private lamps: THREE.InstancedMesh
  private lastX = Infinity
  private lastZ = Infinity
  private upperLit: boolean | null = null
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)

  constructor(private net: RoadNetwork, private layout: RoadLayout) {
    for (const e of net.edges) this.addSites(e)
    this.siteCount = this.sites.length

    // ---- 部品の形（ローカル座標: x = 進む向き、y = 上、z = 右。灯器の表は -x = 来る車の方） ----
    const solid = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.6, metalness: 0.15 })
    this.bases = new THREE.InstancedMesh(baseGeometry(), solid, CAPACITY)
    const stripeTex = stripeTexture()
    const stripe = new THREE.PlaneGeometry(BASE.w, BASE.h)
    stripe.rotateY(-Math.PI / 2) // 表が -x
    stripe.translate(-BASE.l / 2 - 0.004, BASE.h / 2, 0)
    this.stripes = new THREE.InstancedMesh(
      stripe,
      new THREE.MeshStandardMaterial({
        map: stripeTex,
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveMap: stripeTex,
        emissiveIntensity: 0.3,
      }),
      CAPACITY,
    )
    this.heads = new THREE.InstancedMesh(headGeometry(), solid, CAPACITY)
    const lamp = new THREE.CircleGeometry(HEAD.r - 0.005, 20)
    lamp.rotateY(-Math.PI / 2) // 表が -x
    this.lamps = new THREE.InstancedMesh(
      lamp,
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 2.0, 0.05), toneMapped: false }),
      CAPACITY,
    )
    for (const im of [this.bases, this.stripes, this.heads, this.lamps]) {
      im.count = 0
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
      this.root.add(im)
    }
    this.bases.castShadow = true
    this.heads.castShadow = true
  }

  private addSites(e: Edge): void {
    if (this.planned.has(e.id)) return
    this.planned.add(e.id)
    const net = this.net
    const layout = this.layout
    const J = junctionsOf(net)
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const beside = { d: 0, level: false }
    const pkey = (x: number, z: number) => (Math.floor(x / 6) + 32768) * 65536 + (Math.floor(z / 6) + 32768)
    if (e.kind === 'motorway' || e.tunnel || e.bridge) return
    for (const side of [-1, 1]) {
      if (!isMedianSide(J, e, side)) continue
      const prof = medianProfile(net, e, side)
      if (!prof) continue
      for (const nose of findMedianNoses(prof.cut, prof.full, e.length)) {
        const s = nose.s + SETBACK
        if (s > e.length - 2) continue
        layout.underpass.beside(e, side, s, 16, beside)
        const plant = beside.d === Infinity ? nose.half : Math.min(8, beside.level ? beside.d / 2 : beside.d - 0.35)
        if (plant < 0.5) continue
        net.sample(e, s, side * (e.width / 2 + plant), smp)
        if (J.contains(smp.x, smp.z, 0)) continue
        let dup = false
        for (let i = -1; i <= 1 && !dup; i++) {
          for (let j = -1; j <= 1 && !dup; j++) {
            for (const o of this.placed.get(pkey(smp.x + i * 6, smp.z + j * 6)) ?? []) {
              if ((o.x - smp.x) ** 2 + (o.z - smp.z) ** 2 < 36) dup = true
            }
          }
        }
        if (dup) continue
        const site: Site = { x: smp.x, y: smp.y, z: smp.z, yaw: Math.atan2(-smp.dz, smp.dx) }
        this.sites.push(site)
        const pk = pkey(site.x, site.z)
        ;(this.placed.get(pk) ?? this.placed.set(pk, []).get(pk)!).push(site)
        const k = this.cell(site.x, site.z)
        ;(this.grid.get(k) ?? this.grid.set(k, []).get(k)!).push(site)
      }
    }
    this.siteCount = this.sites.length
    this.lastX = Infinity
  }

  addEdges(edges: Edge[]): void { for (const e of edges) this.addSites(e) }

  evictFar(x: number, z: number, keepRadius: number): void {
    const before = this.sites.length
    this.sites = this.sites.filter((site) => Math.hypot(site.x - x, site.z - z) <= keepRadius + 1000)
    if (this.sites.length === before) return
    this.grid.clear()
    this.placed.clear()
    const pkey = (a: number, b: number) => (Math.floor(a / 6) + 32768) * 65536 + (Math.floor(b / 6) + 32768)
    for (const site of this.sites) {
      const k = this.cell(site.x, site.z)
      ;(this.grid.get(k) ?? this.grid.set(k, []).get(k)!).push(site)
      const pk = pkey(site.x, site.z)
      ;(this.placed.get(pk) ?? this.placed.set(pk, []).get(pk)!).push(site)
    }
    // 遠方を捨てた分は、戻ったときに再計画できるよう計画済み印を全て外す。
    // 残っているサイトは placed の重複判定で二重にならない
    this.planned.clear()
    for (const e of this.net.edges) if (Math.hypot(e.cx - x, e.cz - z) <= keepRadius) this.planned.add(e.id)
    this.siteCount = this.sites.length
    this.lastX = Infinity
  }

  private cell(x: number, z: number): number {
    return (Math.floor(x / 250) + 32768) * 65536 + (Math.floor(z / 250) + 32768)
  }

  /** 部品をサイトのローカル座標（前 dx・上 dy）に置く */
  private put(im: THREE.InstancedMesh, i: number, s: Site, dx: number, dy: number): void {
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e)
    // 進む向きは yaw から戻す（右向きの単位ベクトルは (sin yaw, cos yaw)）
    const fx = Math.cos(s.yaw), fz = -Math.sin(s.yaw)
    this.p.set(s.x + fx * dx, s.y + dy, s.z + fz * dx)
    this.m.compose(this.p, this.q, this.one)
    im.setMatrixAt(i, this.m)
  }

  /** 確保した分ではなく、実際に詰めた分だけGPUへ送る */
  private upload(attr: THREE.BufferAttribute, count: number): void {
    if (count <= 0) return
    attr.clearUpdateRanges()
    attr.addUpdateRange(0, count * attr.itemSize)
    attr.needsUpdate = true
  }

  /** カメラの近くの警告灯を選び直して置き直す */
  private refresh(x: number, z: number): void {
    this.active.length = 0
    const r = Math.ceil(SHOW / 250)
    const cx = Math.floor(x / 250), cz = Math.floor(z / 250)
    for (let i = -r; i <= r; i++) {
      for (let j = -r; j <= r; j++) {
        for (const s of this.grid.get((cx + i + 32768) * 65536 + (cz + j + 32768)) ?? []) {
          if ((s.x - x) ** 2 + (s.z - z) ** 2 < SHOW * SHOW) this.active.push(s)
        }
      }
    }
    if (this.active.length > CAPACITY) {
      this.active.sort((a, b) => (a.x - x) ** 2 + (a.z - z) ** 2 - ((b.x - x) ** 2 + (b.z - z) ** 2))
      this.active.length = CAPACITY
    }
    let gx = 0, gy = 0, gz = 0
    for (const s of this.active) { gx += s.x; gy += s.y; gz += s.z }
    if (this.active.length) { gx /= this.active.length; gy /= this.active.length; gz /= this.active.length }
    let range = 0
    this.active.forEach((s, k) => {
      this.put(this.bases, k, s, 0, 0.1)
      this.put(this.stripes, k, s, 0, 0.1)
      this.put(this.heads, k, s, 0, 0.1)
      range = Math.max(range, Math.hypot(s.x - gx, s.y - gy, s.z - gz))
    })
    for (const im of [this.bases, this.stripes, this.heads, this.lamps]) {
      im.count = this.active.length
      im.boundingSphere?.center.set(gx, gy + 1, gz)
      if (im.boundingSphere) im.boundingSphere.radius = range + 10
    }
    for (const im of [this.bases, this.stripes, this.heads]) this.upload(im.instanceMatrix, im.count)
    this.upperLit = null // 灯も置き直す
  }

  /**
   * 点滅をシミュレーションの時刻に合わせる（歩行者信号の青点滅と同じく
   * 0.5秒ごとに上段と下段が入れ替わる）。camera の近くのものだけ描く
   */
  update(simTime: number, camera?: THREE.Vector3): void {
    if (camera && Math.hypot(camera.x - this.lastX, camera.z - this.lastZ) > MOVE) {
      this.lastX = camera.x
      this.lastZ = camera.z
      this.refresh(camera.x, camera.z)
    }
    const upper = medianWarningUpperLit(simTime)
    if (upper === this.upperLit) return
    this.upperLit = upper
    const y = HEAD_Y + (upper ? HEAD.gap / 2 : -HEAD.gap / 2)
    this.active.forEach((s, k) => this.put(this.lamps, k, s, -HEAD.d / 2 - 0.004, 0.1 + y))
    this.upload(this.lamps.instanceMatrix, this.lamps.count)
  }

  /** 夜の度合い（0=昼、1=夜）。昼は眩しくしすぎず、夜は灯と反射ストライプを強める */
  setNight(night: number): void {
    const on = Math.min(1, Math.max(0, night))
    const lampMat = this.lamps.material as THREE.MeshBasicMaterial
    const k = 0.55 + 0.45 * on
    lampMat.color.setRGB(3.4 * k, 2.0 * k, 0.05 * k)
    const stripeMat = this.stripes.material as THREE.MeshStandardMaterial
    stripeMat.emissiveIntensity = 0.18 + 0.3 * on
  }

  /** GPUリソースを解放する（共有マテリアルは部品ごとに1回だけ） */
  dispose(): void {
    const mats = new Set<THREE.Material>()
    for (const im of [this.bases, this.stripes, this.heads, this.lamps]) {
      im.geometry.dispose()
      const mat = im.material as THREE.Material
      if (!mats.has(mat)) {
        mats.add(mat)
        const m = mat as THREE.MeshStandardMaterial
        m.map?.dispose()
        mat.dispose()
      }
      im.dispose()
    }
    this.root.clear()
    this.sites = []
    this.active = []
    this.grid.clear()
    this.placed.clear()
    this.planned.clear()
  }
}

function paint(g: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g
  geo.deleteAttribute('uv')
  const n = geo.attributes.position.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3)
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return geo
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(list, false)
  if (!g) throw new Error('MedianWarnings: geometry merge failed')
  return g
}

/** コンクリートの土台（先端側が少し細い塊）。原点は路面の高さ、中心が原点の真上 */
function baseGeometry(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(BASE.l, BASE.h, BASE.w)
  box.translate(0, BASE.h / 2, 0)
  const cap = new THREE.BoxGeometry(BASE.l - 0.24, 0.08, BASE.w - 0.16)
  cap.translate(0.04, BASE.h + 0.04, 0)
  return merge([paint(box, CONCRETE), paint(cap, CONCRETE)])
}

/**
 * 縦型二灯の灯器と支柱。信号機の灯器（Signals.ts の headGeometry）を縦向きに
 * して二灯にし、黄色く塗ったもの。黒い2つの灯のうち点いている方は別に重ねる
 */
function headGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const pole = new THREE.CylinderGeometry(0.055, 0.07, HEAD_Y - BASE.h, 10)
  pole.translate(0, (BASE.h + HEAD_Y) / 2, 0)
  parts.push(paint(pole, GRAY))
  const box = new THREE.BoxGeometry(HEAD.d, HEAD.h, HEAD.w)
  box.translate(0, HEAD_Y, 0)
  parts.push(paint(box, YELLOW))
  for (const dy of [-HEAD.gap / 2, HEAD.gap / 2]) {
    const off = new THREE.CircleGeometry(HEAD.r, 20)
    off.rotateY(-Math.PI / 2)
    off.translate(-HEAD.d / 2 - 0.002, HEAD_Y + dy, 0)
    parts.push(paint(off, DARK))
    // ひさし: 灯の上半分を覆う短い筒（前に 0.11m。信号機と同じ）
    const visor = new THREE.CylinderGeometry(HEAD.r + 0.02, HEAD.r + 0.02, 0.11, 14, 1, true, 0, Math.PI)
    visor.rotateZ(Math.PI / 2)
    visor.translate(-HEAD.d / 2 - 0.055, HEAD_Y + dy, 0)
    parts.push(paint(visor, YELLOW))
  }
  return merge(parts)
}

/** 土台の前面の防護標識（黒と黄色の斜めストライプ） */
function stripeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 96
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#f2b705'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.fillStyle = '#151515'
  // 実物は中央から左右へ下がる山形のストライプ
  for (const dir of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = c.width / 2 + dir * (10 + i * 34)
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x + dir * 17, 0)
      ctx.lineTo(x + dir * 17 - dir * c.height * 0.7, c.height)
      ctx.lineTo(x - dir * c.height * 0.7, c.height)
      ctx.closePath()
      ctx.fill()
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}
