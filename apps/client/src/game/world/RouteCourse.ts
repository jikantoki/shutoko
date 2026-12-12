/**
 * ナビ案内のコースを道路上に描くリボン（青い帯＋進行方向のシェブロン）と、
 * 目的地のピン。
 *
 * - メッシュはリボン1枚＋ピンの柱・リングだけ。テクスチャは Canvas で
 *   作る小さなシェブロン1枚を繰り返すだけなので、低画質でも重くならない
 * - 描くのは現在位置から前方1,500mまで（drawRange で切り取る）。
 *   進んだ分と遠すぎる分は描かない
 * - 路面から少し浮かせてちらつきを防ぎ、深度テストは有効のまま
 *   （建物の向こうのコースは見えない）
 */
import * as THREE from 'three'
import type { RoutePoints } from '../navigation.ts'

const COURSE_COLOR = 0x2f7bff
/** 前方に描く距離（m） */
const AHEAD_M = 1500
/** リボンの半幅（m） */
const HALF_W = 0.9

function chevronTexture(): THREE.Texture {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')!
  ctx.clearRect(0, 0, 64, 64)
  // 帯の地色（半透明の青）
  ctx.fillStyle = 'rgba(47, 123, 255, 0.45)'
  ctx.fillRect(0, 0, 64, 64)
  // 進行方向を示す白いシェブロン。リボンの v は進行方向に増えるが、
  // CanvasTexture は既定で flipY されるため canvas の上が v の大きい側になる。
  // 頂点は canvas の上側に置く（下側に置くと進行方向と逆向きに見える）
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)'
  ctx.lineWidth = 9
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(12, 44)
  ctx.lineTo(32, 22)
  ctx.lineTo(52, 44)
  ctx.stroke()
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

export class RouteCourse {
  readonly group = new THREE.Group()
  private ribbon: THREE.Mesh | null = null
  private pin = new THREE.Group()
  private points: RoutePoints | null = null
  private mat: THREE.MeshBasicMaterial

  constructor() {
    this.mat = new THREE.MeshBasicMaterial({
      map: chevronTexture(),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    // 目的地のピン（柱＋地面のリング。イベントのビーコンより控えめ）
    const pinMat = new THREE.MeshBasicMaterial({
      color: COURSE_COLOR,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    })
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.4, 60, 16, 1, true), pinMat)
    pillar.position.y = 30
    const ring = new THREE.Mesh(new THREE.RingGeometry(4.5, 6, 32), pinMat)
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.7
    for (const m of [pillar, ring]) {
      m.frustumCulled = false
      m.renderOrder = 19
      this.pin.add(m)
    }
    this.pin.visible = false
    this.group.add(this.pin)
    this.group.visible = false
  }

  /** 経路のコースを置く（目的地は点列の最後） */
  setRoute(points: RoutePoints): void {
    this.clear()
    this.points = points
    const n = points.cum.length
    if (n < 2) return
    const pos = new Float32Array(n * 2 * 3)
    const uv = new Float32Array(n * 2 * 2)
    const index = new Uint32Array((n - 1) * 6)
    for (let i = 0; i < n; i++) {
      const x = points.pts[i * 3], y = points.pts[i * 3 + 1], z = points.pts[i * 3 + 2]
      // 前後の点から進行方向を取り、直交方向に帯を広げる
      const j = Math.min(n - 1, i + 1)
      const k = Math.max(0, i - 1)
      let dx = points.pts[j * 3] - points.pts[k * 3]
      let dz = points.pts[j * 3 + 2] - points.pts[k * 3 + 2]
      const len = Math.hypot(dx, dz) || 1
      dx /= len
      dz /= len
      const rx = -dz * HALF_W, rz = dx * HALF_W
      pos.set([x - rx, y + 0.18, z - rz, x + rx, y + 0.18, z + rz], i * 6)
      const v = points.cum[i] / 12
      uv.set([0, v, 1, v], i * 4)
      if (i < n - 1) {
        const a = i * 2
        index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6)
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setIndex(new THREE.BufferAttribute(index, 1))
    geo.computeBoundingSphere()
    this.ribbon = new THREE.Mesh(geo, this.mat)
    this.ribbon.frustumCulled = false
    this.ribbon.renderOrder = 18
    this.group.add(this.ribbon)
    // 目的地ピン
    const last = (n - 1) * 3
    this.pin.position.set(points.pts[last], points.pts[last + 1], points.pts[last + 2])
    this.pin.visible = true
    this.group.visible = true
    this.update(0)
  }

  /** 進捗に合わせて、現在位置から前方 AHEAD_M だけ描く */
  update(progress: number): void {
    if (!this.ribbon || !this.points) return
    const cum = this.points.cum
    let start = 0
    while (start < cum.length - 2 && cum[start + 1] < progress - 5) start++
    let end = start
    while (end < cum.length - 1 && cum[end] < progress + AHEAD_M) end++
    const geo = this.ribbon.geometry
    geo.setDrawRange(start * 6, Math.max(0, (end - start) * 6))
  }

  clear(): void {
    if (this.ribbon) {
      this.group.remove(this.ribbon)
      this.ribbon.geometry.dispose()
      this.ribbon = null
    }
    this.points = null
    this.pin.visible = false
    this.group.visible = false
  }
}
