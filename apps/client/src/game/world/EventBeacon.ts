/**
 * 場所を示す光るビーコン（光の柱＋地面の円）。
 *
 * サーバー抜き打ちイベント（ピンク・半径100m・高さ300m）と、
 * 配達／タクシーの集荷・配送先（橙／緑・完了判定の半径25m・高さ150m）で使う。
 * メッシュは4枚だけ（柱2枚・地面の円・外周リング）で、テクスチャもライトも
 * 使わないため低画質でも重くならない。霧の影響を受けない（fog: false）ので、
 * 遠距離でも柱が見える。
 */
import * as THREE from 'three'

const PINK = new THREE.Color(0xff4fb8)
const GOLD = new THREE.Color(0xffc832)
const GRAY = new THREE.Color(0x9aa3b2)

export class PlaceBeacon {
  readonly group = new THREE.Group()
  private mats: THREE.MeshBasicMaterial[] = []
  private baseOpacity: number[] = []
  /** show() で決めた薄さ（明滅の基準） */
  private dim = 1

  constructor(radius = 100, height = 300) {
    const make = (opacity: number) => {
      const m = new THREE.MeshBasicMaterial({
        color: PINK.clone(),
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      })
      this.mats.push(m)
      this.baseOpacity.push(opacity)
      return m
    }
    // 光の柱（外側の太い柱＋内側の明るい芯）。半径に合わせて太さを変える
    const w = Math.max(0.35, radius / 100)
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(7 * w, 10 * w, height, 24, 1, true), make(0.16))
    pillar.position.y = height / 2
    const core = new THREE.Mesh(new THREE.CylinderGeometry(2.5 * w, 3.5 * w, height, 16, 1, true), make(0.3))
    core.position.y = height / 2
    // 範囲を示す地面の薄い円＋外周リング。地面より少し浮かせてちらつきを防ぐ
    const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, 48), make(0.07))
    disc.rotation.x = -Math.PI / 2
    disc.position.y = 0.6
    const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 0.96, radius, 64), make(0.55))
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.8
    for (const mesh of [pillar, core, disc, ring]) {
      mesh.frustumCulled = false
      mesh.renderOrder = 20
      this.group.add(mesh)
    }
    this.group.visible = false
  }

  /** 地点へ置く（y は道路面の高さ）。dim で控えめにできる（0〜1） */
  show(x: number, y: number, z: number, color: THREE.ColorRepresentation, dim = 1): void {
    this.group.position.set(x, y, z)
    this.group.visible = true
    this.dim = dim
    this.mats.forEach((m, i) => {
      m.color.set(color)
      m.opacity = this.baseOpacity[i] * dim
    })
  }

  hide(): void {
    this.group.visible = false
  }

  /** ゆっくり明滅させる（毎フレーム呼ぶ。計算は数値だけ） */
  update(timeSec: number): void {
    if (!this.group.visible) return
    const pulse = 0.82 + 0.18 * Math.sin(timeSec * 2.4)
    this.mats.forEach((m, i) => {
      m.opacity = this.baseOpacity[i] * this.dim * pulse
    })
  }
}

/** サーバー抜き打ちイベントのビーコン（達成済みは金色、ジャンプで対象外は薄い灰色） */
export class EventBeacon extends PlaceBeacon {
  constructor() {
    super(100, 300)
  }

  showEvent(x: number, y: number, z: number, state: 'active' | 'achieved' | 'jumped'): void {
    const color = state === 'achieved' ? GOLD : state === 'jumped' ? GRAY : PINK
    super.show(x, y, z, color, state === 'jumped' ? 0.35 : 1)
  }
}
