/**
 * ほかのプレイヤーの車（ナンバー・名前付き）。届いた位置になめらかに追いつくように動かす。
 */
import * as THREE from 'three'
import type { RemotePlayer } from '@shutoko/shared'
import { buildCarModel, createGlassMaterial, createLightsMaterial, setGlassTransparent, type CarGeometry } from './CarFactory.ts'
import { createPlateMesh, plateTexture } from './plateTexture.ts'
import { NAME_STYLE, disposeLabel, makeLabel } from '../world/labels.ts'

interface Entry {
  group: THREE.Group
  mat: THREE.MeshStandardMaterial
  body: THREE.Mesh
  glass: THREE.Mesh
  lights: THREE.Mesh
  reverse: THREE.Mesh
  geo: CarGeometry
  plates: THREE.Mesh[]
  plateKey: string
  label: THREE.Sprite | null
  name: string
  target: RemotePlayer
  seen: number
}

export class RemotePlayers {
  readonly root = new THREE.Group()
  private entries = new Map<number, Entry>()
  private lightsMat = createLightsMaterial()
  private glassMat = createGlassMaterial(false)
  myId = -1

  setGlassTransparent(on: boolean): void {
    setGlassTransparent(this.glassMat, on)
  }

  setList(list: RemotePlayer[], now: number): void {
    for (const p of list) {
      if (p.id === this.myId) continue
      let e = this.entries.get(p.id)
      if (!e) {
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.6, envMapIntensity: 1.6 })
        const geo = buildCarModel(p.model ?? 'sedan')
        const group = new THREE.Group()
        const body = new THREE.Mesh(geo.body, mat)
        const glass = new THREE.Mesh(geo.glass, this.glassMat)
        glass.renderOrder = 2
        const lights = new THREE.Mesh(geo.lights, this.lightsMat)
        const reverse = new THREE.Mesh(geo.reverse, this.lightsMat)
        reverse.visible = false
        group.add(body, glass, lights, reverse)
        group.position.set(p.x, p.y, p.z)
        group.rotation.y = p.h
        this.root.add(group)
        e = { group, mat, body, glass, lights, reverse, geo, plates: [], plateKey: '', label: null, name: '', target: p, seen: now }
        this.entries.set(p.id, e)
      }
      // 車種が変わったら形を差し替える
      if ((p.model ?? 'sedan') !== e.geo.name) {
        e.geo = buildCarModel(p.model ?? 'sedan')
        e.body.geometry = e.geo.body
        e.glass.geometry = e.geo.glass
        e.lights.geometry = e.geo.lights
        e.reverse.geometry = e.geo.reverse
        e.plateKey = ''
      }
      e.reverse.visible = p.v < -0.3
      e.target = p
      e.seen = now
      e.mat.color.set(p.color || '#cccccc')
      const key = JSON.stringify(p.plate)
      if (key !== e.plateKey) {
        e.plateKey = key
        for (const m of e.plates) e.group.remove(m)
        const tex = plateTexture(p.plate)
        const f = createPlateMesh(tex)
        f.position.set(e.geo.plateFront.x, e.geo.plateFront.y, 0)
        f.rotation.y = Math.PI / 2
        const r = createPlateMesh(tex)
        r.position.set(e.geo.plateRear.x, e.geo.plateRear.y, 0)
        r.rotation.y = -Math.PI / 2
        e.plates = [f, r]
        e.group.add(f, r)
      }
      // 車の上の名前
      if (p.name !== e.name) {
        e.name = p.name
        if (e.label) {
          e.group.remove(e.label)
          disposeLabel(e.label)
        }
        e.label = makeLabel(p.name, NAME_STYLE)
        e.label.position.set(0, 2.4, 0)
        e.group.add(e.label)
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
        if (e.label) disposeLabel(e.label)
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
