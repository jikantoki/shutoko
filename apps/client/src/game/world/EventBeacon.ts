/**
 * サーバー抜き打ちイベントの場所を示すピンクの光るビーコン。
 *
 * 遠くからでも分かるよう、半径100mの範囲を地面の円で示し、中心から
 * 高さ300mの半透明の光の柱を立てる。メッシュは4枚だけ（柱2枚・地面の円・
 * 外周リング）で、テクスチャもライトも使わないため低画質でも重くならない。
 * 霧の影響を受けない（fog: false）ので、遠距離でも柱が見える。
 * 達成済みは金色、ジャンプで対象外は薄い灰色に変わる。
 */
import * as THREE from 'three'

const PINK = new THREE.Color(0xff4fb8)
const GOLD = new THREE.Color(0xffc832)
const GRAY = new THREE.Color(0x9aa3b2)

export class EventBeacon {
  readonly group = new THREE.Group()
  private mats: THREE.MeshBasicMaterial[] = []
  private baseOpacity: number[] = []

  constructor() {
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
    // 光の柱（外側の太い柱＋内側の明るい芯）
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(7, 10, 300, 24, 1, true), make(0.16))
    pillar.position.y = 150
    const core = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 3.5, 300, 16, 1, true), make(0.3))
    core.position.y = 150
    // 半径100mの範囲（地面の薄い円＋外周リング）。地面より少し浮かせてちらつきを防ぐ
    const disc = new THREE.Mesh(new THREE.CircleGeometry(100, 48), make(0.07))
    disc.rotation.x = -Math.PI / 2
    disc.position.y = 0.6
    const ring = new THREE.Mesh(new THREE.RingGeometry(96, 100, 64), make(0.55))
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.8
    for (const mesh of [pillar, core, disc, ring]) {
      mesh.frustumCulled = false
      mesh.renderOrder = 20
      this.group.add(mesh)
    }
    this.group.visible = false
  }

  /** イベント地点へ置く（y は道路面の高さ）。state で色が変わる */
  show(x: number, y: number, z: number, state: 'active' | 'achieved' | 'jumped'): void {
    this.group.position.set(x, y, z)
    this.group.visible = true
    const color = state === 'achieved' ? GOLD : state === 'jumped' ? GRAY : PINK
    const dim = state === 'jumped' ? 0.35 : 1
    this.mats.forEach((m, i) => {
      m.color.copy(color)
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
      // show() で決めた色・薄さを保ちつつ、基準不透明度に対して明滅させる
      const dim = m.color.equals(GRAY) ? 0.35 : 1
      m.opacity = this.baseOpacity[i] * dim * pulse
    })
  }
}
