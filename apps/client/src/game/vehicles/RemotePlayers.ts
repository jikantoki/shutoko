/**
 * ほかのプレイヤーの車（ナンバー付き）。届いた位置になめらかに追いつくように動かす。
 */
import * as THREE from 'three'
import type { RemotePlayer } from '@shutoko/shared'
import { buildCar, createLightsMaterial } from './CarFactory.ts'
import { createPlateMesh, plateTexture } from './plateTexture.ts'

interface Entry {
  group: THREE.Group
  mat: THREE.MeshStandardMaterial
  plates: THREE.Mesh[]
  plateKey: string
  target: RemotePlayer
  seen: number
}

export class RemotePlayers {
  readonly root = new THREE.Group()
  private entries = new Map<number, Entry>()
  private geo = buildCar(0)
  private lightsMat = createLightsMaterial()
  myId = -1

  setList(list: RemotePlayer[], now: number): void {
    for (const p of list) {
      if (p.id === this.myId) continue
      let e = this.entries.get(p.id)
      if (!e) {
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.6, envMapIntensity: 1.6 })
        const group = new THREE.Group()
        group.add(new THREE.Mesh(this.geo.body, mat), new THREE.Mesh(this.geo.lights, this.lightsMat))
        group.position.set(p.x, p.y, p.z)
        group.rotation.y = p.h
        this.root.add(group)
        e = { group, mat, plates: [], plateKey: '', target: p, seen: now }
        this.entries.set(p.id, e)
      }
      e.target = p
      e.seen = now
      e.mat.color.set(p.color || '#cccccc')
      const key = JSON.stringify(p.plate)
      if (key !== e.plateKey) {
        e.plateKey = key
        for (const m of e.plates) e.group.remove(m)
        const tex = plateTexture(p.plate)
        const f = createPlateMesh(tex)
        f.position.set(2.41, 0.5, 0)
        f.rotation.y = Math.PI / 2
        const r = createPlateMesh(tex)
        r.position.set(-2.41, 0.58, 0)
        r.rotation.y = -Math.PI / 2
        e.plates = [f, r]
        e.group.add(f, r)
      }
    }
  }

  /** ミニマップ用の位置 */
  get positions(): { x: number; z: number }[] {
    return [...this.entries.values()].map((e) => ({ x: e.group.position.x, z: e.group.position.z }))
  }

  get count(): number {
    return this.entries.size
  }

  update(dt: number, now: number): void {
    for (const [id, e] of this.entries) {
      if (now - e.seen > 3) {
        this.root.remove(e.group)
        this.entries.delete(id)
        continue
      }
      const t = e.target
      const k = Math.min(1, dt * 10)
      e.group.position.x += (t.x - e.group.position.x) * k
      e.group.position.y += (t.y - e.group.position.y) * k
      e.group.position.z += (t.z - e.group.position.z) * k
      let d = t.h - e.group.rotation.y
      d = Math.atan2(Math.sin(d), Math.cos(d))
      e.group.rotation.y += d * k
    }
  }
}
