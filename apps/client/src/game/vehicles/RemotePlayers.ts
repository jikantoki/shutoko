/**
 * ほかのプレイヤーの車（ナンバー・名前付き）。届いた位置になめらかに追いつくように動かす。
 */
import * as THREE from 'three'
import { sanitizeCarOptions, type RemotePlayer } from '@shutoko/shared'
import {
  buildCarModel,
  createBodyMaterial,
  createGlassMaterial,
  createLightsMaterial,
  createWheelMaterial,
  createWheelMeshes,
  disposeBodyMaterial,
  FOG_COLORS,
  HEAD_COLORS,
  leanAngle,
  setGlassSmoke,
  setGlassTransparent,
  type CarGeometry,
} from './CarFactory.ts'
import { createPlateMesh, plateTexture } from './plateTexture.ts'
import { NAME_STYLE, disposeLabel, makeLabel } from '../world/labels.ts'

/** 地図に出すほかのプレイヤー */
export interface OtherPlayer {
  x: number
  z: number
  name: string
  /** 向き（前方 = (cos h, -sin h)） */
  heading: number
}

interface Entry {
  group: THREE.Group
  mat: THREE.MeshPhysicalMaterial
  body: THREE.Mesh
  wheels: THREE.Mesh[]
  wheelAngle: number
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
  /** 向き（傾きと分けて持つ） */
  heading: number
  /** バイクの傾き */
  lean: number
  rearGlass: THREE.Mesh
  rearGlassMat: THREE.MeshStandardMaterial
  heads: THREE.Mesh
  headsMat: THREE.MeshBasicMaterial
  fog: THREE.Mesh
  fogMat: THREE.MeshBasicMaterial
  optsKey: string
}

export class RemotePlayers {
  readonly root = new THREE.Group()
  private entries = new Map<number, Entry>()
  private lightsMat = createLightsMaterial()
  private glassMat = createGlassMaterial(false)
  private transparent = false
  /** 夜の明るさ（ヘッドライトなど） */
  private level = 1
  myId = -1

  setGlassTransparent(on: boolean): void {
    this.transparent = on
    setGlassTransparent(this.glassMat, on)
    for (const e of this.entries.values()) setGlassTransparent(e.rearGlassMat, on)
  }

  setNight(night: number): void {
    this.level = 0.45 + 0.55 * night
    this.lightsMat.color.setScalar(night > 0.3 ? this.level : 0.1)
    for (const e of this.entries.values()) this.applyLampColors(e)
  }

  private applyLampColors(e: Entry): void {
    const o = sanitizeCarOptions(e.target.opts)
    const on = this.level > 0.45 + 0.55 * 0.3
    e.heads.visible = on
    e.fog.visible = on && o.fog !== 'off'
    e.headsMat.color.copy(HEAD_COLORS[o.head]).multiplyScalar(this.level)
    if (o.fog !== 'off') e.fogMat.color.copy(FOG_COLORS[o.fog]).multiplyScalar(this.level)
  }

  setList(list: RemotePlayer[], now: number): void {
    for (const p of list) {
      if (p.id === this.myId) continue
      let e = this.entries.get(p.id)
      if (!e) {
        const mat = createBodyMaterial()
        const geo = buildCarModel(p.model ?? 'sedan')
        const group = new THREE.Group()
        const body = new THREE.Mesh(geo.body, mat)
        const wheels = createWheelMeshes(geo, createWheelMaterial(sanitizeCarOptions(p.opts)))
        const glass = new THREE.Mesh(geo.glass, this.glassMat)
        glass.renderOrder = 2
        const lights = new THREE.Mesh(geo.lights, this.lightsMat)
        const reverse = new THREE.Mesh(geo.reverse, this.lightsMat)
        reverse.visible = false
        const rearGlassMat = createGlassMaterial(this.transparent)
        const rearGlass = new THREE.Mesh(geo.rearGlass, rearGlassMat)
        rearGlass.renderOrder = 2
        const headsMat = createLightsMaterial()
        const heads = new THREE.Mesh(geo.heads, headsMat)
        const fogMat = createLightsMaterial()
        const fog = new THREE.Mesh(geo.fog, fogMat)
        group.add(body, ...wheels, glass, rearGlass, lights, heads, fog, reverse)
        group.position.set(p.x, p.y, p.z)
        group.rotation.set(0, p.h, 0, 'YXZ')
        this.root.add(group)
        e = {
          group, mat, body, wheels, wheelAngle: 0, glass, lights, reverse, geo, plates: [], plateKey: '', label: null, name: '', target: p, seen: now,
          heading: p.h, lean: 0, rearGlass, rearGlassMat, heads, headsMat, fog, fogMat, optsKey: '',
        }
        this.entries.set(p.id, e)
      }
      // 車種が変わったら形を差し替える
      if ((p.model ?? 'sedan') !== e.geo.name) {
        e.geo = buildCarModel(p.model ?? 'sedan')
        e.body.geometry = e.geo.body
        for (const w of e.wheels) e.group.remove(w)
        e.wheels = createWheelMeshes(e.geo, createWheelMaterial(sanitizeCarOptions(p.opts)))
        e.group.add(...e.wheels)
        e.glass.geometry = e.geo.glass
        e.lights.geometry = e.geo.lights
        e.reverse.geometry = e.geo.reverse
        e.rearGlass.geometry = e.geo.rearGlass
        e.heads.geometry = e.geo.heads
        e.fog.geometry = e.geo.fog
        e.plateKey = ''
      }
      e.reverse.visible = p.v < -0.3
      e.target = p
      // 装備（リアガラススモーク・フォグランプ・ヘッドライトの色）
      const optsKey = JSON.stringify(p.opts ?? null)
      if (optsKey !== e.optsKey) {
        e.optsKey = optsKey
        setGlassSmoke(e.rearGlassMat, sanitizeCarOptions(p.opts).smoke)
        for (const w of e.wheels) w.material = createWheelMaterial(sanitizeCarOptions(p.opts))
        this.applyLampColors(e)
      }
      e.seen = now
      e.mat.color.set(p.color || '#cccccc')
      const key = JSON.stringify(p.plate)
      if (key !== e.plateKey) {
        e.plateKey = key
        for (const m of e.plates) e.group.remove(m)
        const tex = plateTexture(p.plate)
        const r = createPlateMesh(tex)
        r.position.set(e.geo.plateRear.x, e.geo.plateRear.y, 0)
        r.rotation.y = -Math.PI / 2
        r.scale.setScalar(e.geo.plateScale)
        e.plates = [r]
        if (e.geo.plateFront) {
          const f = createPlateMesh(tex)
          f.position.set(e.geo.plateFront.x, e.geo.plateFront.y, 0)
          f.rotation.y = Math.PI / 2
          e.plates.push(f)
        }
        e.group.add(...e.plates)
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

  /** 地図用の位置・名前・向き */
  get positions(): OtherPlayer[] {
    return [...this.entries.values()].map((e) => ({
      x: e.group.position.x,
      z: e.group.position.z,
      name: e.name,
      heading: e.heading,
    }))
  }

  get count(): number {
    return this.entries.size
  }

  update(dt: number, now: number): void {
    for (const [id, e] of this.entries) {
      if (now - e.seen > 3) {
        this.root.remove(e.group)
        if (e.label) disposeLabel(e.label)
        disposeBodyMaterial(e.mat)
        e.rearGlassMat.dispose()
        e.headsMat.dispose()
        e.fogMat.dispose()
        this.entries.delete(id)
        continue
      }
      const t = e.target
      const k = Math.min(1, dt * 10)
      e.group.position.x += (t.x - e.group.position.x) * k
      e.group.position.y += (t.y - e.group.position.y) * k
      e.group.position.z += (t.z - e.group.position.z) * k
      let d = t.h - e.heading
      d = Math.atan2(Math.sin(d), Math.cos(d))
      e.heading += d * k
      // バイクは曲がる速さと速度から傾きを決める（向きがプラス方向に回る = 左曲がり）
      const target = e.geo.leans && dt > 0 ? leanAngle(t.v, -(d * k) / dt) : 0
      e.lean += (target - e.lean) * Math.min(1, dt * 6)
      e.group.rotation.set(e.lean, e.heading, 0, 'YXZ')
      // タイヤを転がす
      e.wheelAngle -= ((t.v ?? 0) * dt) / e.geo.wheelRadius
      for (const w of e.wheels) w.rotation.z = e.wheelAngle
    }
  }
}
