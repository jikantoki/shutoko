/**
 * インターチェンジ・ジャンクションの名前を、その場所の上空に看板で出す。
 * （OSM の motorway_junction の点。同じ名前が近くに複数あれば1つにまとめる）
 *
 * 看板は半径1km以内のものだけ作り、遠くなったら捨てる。
 * 空中に実際に置いてある物として描くので、遠いほど小さく見え、手前のビルに隠れることもある。
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import type { RoadIndex } from './RoadIndex.ts'
import { SIGN_STYLE, disposeLabel, makeLabel } from './labels.ts'

interface Spot {
  name: string
  x: number
  z: number
  y: number
  sprite: THREE.Sprite | null
  pole: THREE.Line | null
}

/** 看板を出す高さ（道路から）。ビルに隠れにくいよう高めに置く */
const HEIGHT = 48
/** 表示する半径（m）。これより遠い看板は出さない */
const SHOW = 1000
/** ここから先は少しずつ薄くする */
const FADE_START = 700

export class JunctionLabels {
  readonly root = new THREE.Group()
  private spots: Spot[] = []
  private poleMat = new THREE.LineBasicMaterial({ color: 0x9fd8b8, transparent: true, opacity: 0.5, fog: false })

  constructor(net: RoadNetwork, index: RoadIndex) {
    const groups = new Map<string, { x: number; z: number; n: number }[]>()
    for (const p of net.points) {
      if (p.kind !== 'motorway_junction' || !p.name) continue
      let list = groups.get(p.name)
      if (!list) groups.set(p.name, (list = []))
      // 800m 以内の同じ名前（入口と出口など）は同じ場所としてまとめる
      const near = list.find((g) => Math.hypot(g.x / g.n - p.x, g.z / g.n - p.z) < 800)
      if (near) {
        near.x += p.x
        near.z += p.z
        near.n++
      } else {
        list.push({ x: p.x, z: p.z, n: 1 })
      }
    }
    for (const [name, list] of groups) {
      for (const g of list) {
        const x = g.x / g.n
        const z = g.z / g.n
        // 近くの高速道路の高さ（高架の上なら高架の高さ）
        const hit = index.query(x, z, 30, 60, 40)
        this.spots.push({ name, x, z, y: hit ? hit.y : 0, sprite: null, pole: null })
      }
    }
  }

  update(camera: THREE.Camera): void {
    const cx = camera.position.x
    const cz = camera.position.z
    for (const s of this.spots) {
      const d = Math.hypot(s.x - cx, s.z - cz)
      if (d < SHOW) {
        if (!s.sprite) {
          s.sprite = makeLabel(s.name, SIGN_STYLE)
          s.sprite.position.set(s.x, s.y + HEIGHT, s.z)
          const geo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(s.x, s.y + 1, s.z),
            new THREE.Vector3(s.x, s.y + HEIGHT - SIGN_STYLE.height / 2, s.z),
          ])
          s.pole = new THREE.Line(geo, this.poleMat)
          this.root.add(s.sprite, s.pole)
        }
        // 遠いほど薄く、真下に来たら少し薄く（道路が見えるように）
        const far = 1 - Math.min(1, Math.max(0, (d - FADE_START) / (SHOW - FADE_START)))
        const near = Math.min(1, 0.35 + d / 120)
        s.sprite.material.opacity = far * near
      } else if (s.sprite && d > SHOW + 300) {
        this.root.remove(s.sprite)
        disposeLabel(s.sprite)
        s.sprite = null
        if (s.pole) {
          this.root.remove(s.pole)
          s.pole.geometry.dispose()
          s.pole = null
        }
      }
    }
  }
}
