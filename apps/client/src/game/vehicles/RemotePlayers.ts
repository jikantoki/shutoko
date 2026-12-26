/**
 * ほかのプレイヤーの車（ナンバー・名前付き）。届いた位置になめらかに追いつくように動かす。
 */
import * as THREE from 'three'
import { isTwoWheelModel, sanitizeCarOptions, sanitizeUserId, type CarOptions, type FarPlayer, type PlayerMeta, type RemotePlayer } from '@shutoko/shared'
import {
  buildCarModel,
  createBodyMaterial,
  setCaliperColor,
  createGlassMaterial,
  createLightsMaterial,
  createWheelMaterial,
  createSimpleWheelMaterial,
  createWheelMeshes,
  disposeBodyMaterial,
  FOG_COLORS,
  HEAD_COLORS,
  leanAngle,
  indicatorLit,
  setGlassSmoke,
  setGlassTransparent,
  type CarGeometry,
} from './CarFactory.ts'
import { createPlateMesh, plateTexture } from './plateTexture.ts'
import { drlIntensity } from './vehicleDetailPolicy.ts'
import { NAME_STYLE, disposeLabel, makeLabel } from '../world/labels.ts'
import { Horn, ReverseBeeper } from '../audio.ts'
import { settings } from '../state.ts'

/** 地図に出すほかのプレイヤー */
export interface OtherPlayer {
  x: number
  z: number
  name: string
  /** 表示ID（名前の付近に「@xxxxx」と薄く小さく出す。古いサーバーでは undefined） */
  userId?: string
  /** 向き（前方 = (cos h, -sin h)） */
  heading: number
}

interface Entry {
  /** クラクション（その車の場所から聞こえる。鳴らしている間だけ音を作る） */
  horn?: Horn
  /** バック中の警告音（その車の場所から聞こえる。後退している間だけ音を作る） */
  reverseBeeper?: ReverseBeeper
  reverseBeeping?: boolean
  group: THREE.Group
  /** 車体側（ボディ・ガラス・ライト・ナンバー）のまとまり。車高調整はここを上下させる（タイヤは地面に残す） */
  bodyGroup: THREE.Group
  mat: THREE.MeshPhysicalMaterial
  body: THREE.Mesh
  wheels: THREE.Mesh[]
  wheelAngle: number
  glass: THREE.Mesh
  lights: THREE.Mesh
  lightsMat: THREE.MeshBasicMaterial
  reverse: THREE.Mesh
  reverseMat: THREE.MeshBasicMaterial
  geo: CarGeometry
  plates: THREE.Mesh[]
  label: THREE.Sprite | null
  name: string
  /** 表示ID（検証済みの形だけ。なければ undefined） */
  userId?: string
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
  drl: THREE.Mesh
  drlMat: THREE.MeshBasicMaterial
  fog: THREE.Mesh
  fogMat: THREE.MeshBasicMaterial
  indicatorsL: THREE.Mesh
  indicatorsR: THREE.Mesh
  indMat: THREE.MeshBasicMaterial
  /** 前回受け取った装備の生の値（変わったときだけ整え直す。setList は毎tick来るので JSON 化しない） */
  optsSeen: unknown[] | null
  /** 整えた装備（灯火の色付けで毎フレーム整え直さない） */
  opts: CarOptions
  /** 前回受け取ったナンバーの生の値 */
  plateSeen: unknown[] | null
  /** ナンバーのテクスチャ（前後で共有。差し替え・切断時に解放する） */
  plateTex: THREE.Texture | null
  /** 前回受け取った表示IDの生の値（検証の正規表現を毎tick回さない） */
  userIdRaw: unknown
}

export class RemotePlayers {
  private wheelsEnabled = true
  readonly root = new THREE.Group()
  private entries = new Map<number, Entry>()
  /** 遠方のプレイヤー（3Dモデルは作らず、地図・一覧用の位置と名前だけ持つ） */
  private far = new Map<number, { x: number; z: number; h: number; v: number; seen: number }>()
  /** 静的情報（名前・表示ID・車種。遠方表示と近傍の補完用） */
  private meta = new Map<number, PlayerMeta>()
  private glassMat = createGlassMaterial(false)
  private transparent = false
  /** 夜の明るさ（ヘッドライトなど） */
  private level = 1
  /** setNight で最後に当てた明るさ（同じなら全員の灯火を塗り直さない） */
  private nightLevel = NaN
  myId = -1

  setGlassTransparent(on: boolean): void {
    this.transparent = on
    setGlassTransparent(this.glassMat, on)
    for (const e of this.entries.values()) setGlassTransparent(e.rearGlassMat, on)
  }

  /** 低画質ではホイールの描画とタイヤの回転を省略する */
  setWheelsEnabled(on: boolean): void {
    this.wheelsEnabled = on
    for (const e of this.entries.values()) {
      for (const w of e.wheels) {
        w.material = on ? createWheelMaterial(sanitizeCarOptions(e.target.opts, e.target.model)) : createSimpleWheelMaterial()
        if (!on) w.rotation.z = 0
      }
    }
  }

  setNight(night: number): void {
    const level = 0.45 + 0.55 * night
    // 昼・夜の間は明るさが変わらないので、毎フレーム全員の灯火を塗り直さない
    // （新しく来た人は setList 側で塗る）
    if (level === this.nightLevel) return
    this.nightLevel = level
    this.level = level
    for (const e of this.entries.values()) this.applyLampColors(e)
  }

  private applyLampColors(e: Entry): void {
    const o = e.opts
    // 本人の L キー切り替えを優先。届いていない（古いクライアント）場合は時刻で自動判定
    const on = e.target.lights ?? this.level > 0.45 + 0.55 * 0.3
    // パッシング中は昼でもヘッドライトを表示して強く光らせる
    e.heads.visible = on || e.target.flash === true
    e.fog.visible = on && o.fog !== 'off'
    // テールは点灯時だけ。ブレーキとバックは昼間でも明るく光る
    e.lightsMat.color.setScalar(e.target.brake ? 1.7 : on ? this.level : 0.1)
    e.reverseMat.color.setScalar(1)
    e.headsMat.color.copy(HEAD_COLORS[o.head]).multiplyScalar(e.target.flash ? 2.4 : this.level)
    // DRL は昼も点き、ヘッドライト点灯時は減光（K14。level から夜度を戻す）
    e.drlMat.color.copy(HEAD_COLORS[o.head])
      .multiplyScalar(drlIntensity((this.level - 0.45) / 0.55, on || e.target.flash === true))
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
        const wheels = createWheelMeshes(
          geo,
          this.wheelsEnabled ? createWheelMaterial(sanitizeCarOptions(p.opts, p.model)) : createSimpleWheelMaterial(),
        )
        const glass = new THREE.Mesh(geo.glass, this.glassMat)
        glass.renderOrder = 2
        const lightsMat = createLightsMaterial()
        const lights = new THREE.Mesh(geo.lights, lightsMat)
        const reverseMat = createLightsMaterial()
        const reverse = new THREE.Mesh(geo.reverse, reverseMat)
        reverse.visible = false
        const rearGlassMat = createGlassMaterial(this.transparent)
        const rearGlass = new THREE.Mesh(geo.rearGlass, rearGlassMat)
        rearGlass.renderOrder = 2
        const headsMat = createLightsMaterial()
        const heads = new THREE.Mesh(geo.heads, headsMat)
        const drlMat = createLightsMaterial()
        const drl = new THREE.Mesh(geo.drl, drlMat)
        const fogMat = createLightsMaterial()
        const fog = new THREE.Mesh(geo.fog, fogMat)
        const indMat = createLightsMaterial()
        const indicatorsL = new THREE.Mesh(geo.indicatorsL, indMat)
        const indicatorsR = new THREE.Mesh(geo.indicatorsR, indMat)
        indicatorsL.visible = indicatorsR.visible = false
        const bodyGroup = new THREE.Group()
        bodyGroup.add(body, glass, rearGlass, lights, heads, drl, fog, reverse, indicatorsL, indicatorsR)
        group.add(bodyGroup, ...wheels)
        group.position.set(p.x, p.y, p.z)
        group.rotation.set(0, p.h, 0, 'YXZ')
        this.root.add(group)
        e = {
          group, bodyGroup, mat, body, wheels, wheelAngle: 0, glass, lights, lightsMat, reverse, reverseMat, geo, plates: [], label: null, name: '', target: p, seen: now,
          heading: p.h, lean: 0, rearGlass, rearGlassMat, heads, headsMat, drl, drlMat, fog, fogMat, indicatorsL, indicatorsR, indMat,
          optsSeen: null, opts: sanitizeCarOptions(p.opts, p.model), plateSeen: null, plateTex: null, userIdRaw: undefined,
        }
        this.entries.set(p.id, e)
      }
      // 車種が変わったら形を差し替える
      if ((p.model ?? 'sedan') !== e.geo.name) {
        e.geo = buildCarModel(p.model ?? 'sedan')
        e.body.geometry = e.geo.body
        for (const w of e.wheels) e.group.remove(w)
        e.wheels = createWheelMeshes(
          e.geo,
          this.wheelsEnabled ? createWheelMaterial(sanitizeCarOptions(p.opts, p.model)) : createSimpleWheelMaterial(),
        )
        e.group.add(...e.wheels)
        e.glass.geometry = e.geo.glass
        e.lights.geometry = e.geo.lights
        e.reverse.geometry = e.geo.reverse
        e.rearGlass.geometry = e.geo.rearGlass
        e.heads.geometry = e.geo.heads
        e.drl.geometry = e.geo.drl
        e.fog.geometry = e.geo.fog
        e.indicatorsL.geometry = e.geo.indicatorsL
        e.indicatorsR.geometry = e.geo.indicatorsR
        // 車種で装備の整え方（タクシー・軽バンの固定等）とナンバーの並びが変わるので当て直す
        e.optsSeen = null
        e.plateSeen = null
      }
      e.reverse.visible = p.v < -0.3
      e.target = p
      // 装備（リアガラススモーク・フォグランプ・ヘッドライトの色）。
      // 毎tick届くので、JSON 化せず生の値を1つずつ比べて、変わったときだけ整えて当て直す
      const rawOpts = p.opts as Partial<CarOptions> | undefined
      const seen = e.optsSeen
      if (
        !seen ||
        seen[0] !== (p.model ?? 'sedan') || seen[1] !== rawOpts?.smoke || seen[2] !== rawOpts?.fog ||
        seen[3] !== rawOpts?.head || seen[4] !== rawOpts?.wheelAspect || seen[5] !== rawOpts?.wheelMaterial ||
        seen[6] !== rawOpts?.wheelColor || seen[7] !== rawOpts?.caliper || seen[8] !== rawOpts?.rideHeightMm
      ) {
        e.optsSeen = [
          p.model ?? 'sedan', rawOpts?.smoke, rawOpts?.fog, rawOpts?.head, rawOpts?.wheelAspect,
          rawOpts?.wheelMaterial, rawOpts?.wheelColor, rawOpts?.caliper, rawOpts?.rideHeightMm,
        ]
        const o = sanitizeCarOptions(p.opts, p.model)
        e.opts = o
        setGlassSmoke(e.rearGlassMat, o.smoke)
        // 車高（タイヤは地面に残し、車体側だけ上下させる）
        e.bodyGroup.position.y = o.rideHeightMm / 1000
        setCaliperColor(e.mat, o.caliper, o.wheelMaterial)
        for (const w of e.wheels)
          w.material = this.wheelsEnabled ? createWheelMaterial(o) : createSimpleWheelMaterial()
      }
      this.applyLampColors(e)
      e.seen = now
      e.mat.color.set(p.color || '#cccccc')
      const plateSeen = e.plateSeen
      if (
        !plateSeen ||
        plateSeen[0] !== (p.model ?? 'sedan') || plateSeen[1] !== p.plate.kind || plateSeen[2] !== p.plate.region ||
        plateSeen[3] !== p.plate.classNo || plateSeen[4] !== p.plate.kana || plateSeen[5] !== p.plate.number ||
        plateSeen[6] !== p.plate.illuminated
      ) {
        e.plateSeen = [p.model ?? 'sedan', p.plate.kind, p.plate.region, p.plate.classNo, p.plate.kana, p.plate.number, p.plate.illuminated]
        this.disposePlates(e)
        const tex = plateTexture(p.plate, isTwoWheelModel(p.model))
        e.plateTex = tex
        const r = createPlateMesh(tex, p.plate.kind === 'private' && p.plate.illuminated === true)
        r.position.set(e.geo.plateRear.x, e.geo.plateRear.y, e.geo.plateRear.z ?? 0)
        r.rotation.y = -Math.PI / 2
        r.scale.setScalar(e.geo.plateScale)
        e.plates = [r]
        if (e.geo.plateFront) {
          const f = createPlateMesh(tex, p.plate.kind === 'private' && p.plate.illuminated === true)
          f.position.set(e.geo.plateFront.x, e.geo.plateFront.y, e.geo.plateFront.z ?? 0)
          f.rotation.y = Math.PI / 2
          e.plates.push(f)
        }
        e.bodyGroup.add(...e.plates)
      }
      // 車の上の名前（付近に表示IDを「@xxxxx」と小さく薄く出す）
      if (p.userId !== e.userIdRaw) {
        e.userIdRaw = p.userId
        e.userId = sanitizeUserId(p.userId)
      }
      const userId = e.userId
      if (p.name !== e.name || userId !== e.userId) {
        e.name = p.name
        e.userId = userId
        if (e.label) {
          e.group.remove(e.label)
          disposeLabel(e.label)
        }
        // 長い表示IDで板が横に伸びすぎないよう、車の上では24文字で切る（全文は一覧・チャットで見える）
        const sub = userId ? `@${userId.length > 24 ? `${userId.slice(0, 23)}…` : userId}` : undefined
        e.label = makeLabel(p.name, NAME_STYLE, sub)
        e.label.position.set(0, 2.4, 0)
        e.group.add(e.label)
      }
    }
  }

  /** ナンバーの板とテクスチャを解放する（差し替え・切断時。以前は外すだけで GPU 側に残っていた） */
  private disposePlates(e: Entry): void {
    for (const m of e.plates) {
      e.bodyGroup.remove(m)
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
    e.plates = []
    e.plateTex?.dispose()
    e.plateTex = null
  }

  /** 遠方一覧（2秒ごと）を受け取る。3Dモデルは作らない */
  setFarList(list: FarPlayer[], now: number): void {
    for (const p of list) {
      if (p.id === this.myId) continue
      const f = this.far.get(p.id)
      if (f) {
        f.x = p.x; f.z = p.z; f.h = p.h; f.v = p.v; f.seen = now
      } else {
        this.far.set(p.id, { x: p.x, z: p.z, h: p.h, v: p.v, seen: now })
      }
    }
  }

  /** 静的情報の差分を受け取る */
  setMeta(list: PlayerMeta[]): void {
    for (const m of list) {
      const prev = this.meta.get(m.id)
      this.meta.set(m.id, prev && !m.plate ? { ...prev, ...m, plate: prev.plate, opts: prev.opts } : m)
    }
  }

  /** 地図用の位置・名前・向き（近傍＋遠方） */
  get positions(): OtherPlayer[] {
    const out: OtherPlayer[] = []
    for (const e of this.entries.values()) {
      out.push({
        x: e.group.position.x,
        z: e.group.position.z,
        name: e.name,
        userId: e.userId,
        heading: e.heading,
      })
    }
    for (const [id, f] of this.far) {
      if (this.entries.has(id)) continue
      const m = this.meta.get(id)
      out.push({ x: f.x, z: f.z, name: m?.name ?? '…', userId: sanitizeUserId(m?.userId), heading: f.h })
    }
    return out
  }

  get count(): number {
    let n = this.entries.size
    for (const id of this.far.keys()) if (!this.entries.has(id)) n++
    return n
  }

  /** 追従・視点の対象選び用の一覧（horn / flash は後ろからのクラクション＋パッシング判定用、model は他車エンジン音用） */
  list(): { id: number; name: string; userId?: string; model: string; x: number; y: number; z: number; heading: number; v: number; horn: boolean; flash: boolean }[] {
    return [...this.entries.entries()].map(([id, e]) => ({
      id,
      name: e.name,
      userId: e.userId,
      model: e.target.model ?? 'sedan',
      x: e.group.position.x,
      y: e.group.position.y,
      z: e.group.position.z,
      heading: e.heading,
      v: e.target.v ?? 0,
      horn: e.target.horn === true,
      flash: e.target.flash === true,
    }))
  }

  /** 近傍＋遠方の一覧（地図の他プレイヤー一覧・追従先選び用） */
  listAll(): { id: number; name: string; userId?: string; model: string; x: number; y: number; z: number; heading: number; v: number; horn: boolean; flash: boolean }[] {
    const out = this.list()
    for (const [id, f] of this.far) {
      if (this.entries.has(id)) continue
      const m = this.meta.get(id)
      out.push({
        id,
        name: m?.name ?? '…',
        userId: sanitizeUserId(m?.userId),
        model: m?.model ?? 'sedan',
        x: f.x,
        y: 0,
        z: f.z,
        heading: f.h,
        v: f.v,
        horn: false,
        flash: false,
      })
    }
    return out
  }

  /** 1台分の今の位置（いなければ null。切断後3秒で entries から消える） */
  get(id: number): { name: string; userId?: string; x: number; y: number; z: number; heading: number; v: number } | null {
    const e = this.entries.get(id)
    if (!e) {
      // 遠方だけにいる相手（追従・視点の開始直後。watch 申告で近傍情報が来るまでのつなぎ）
      const f = this.far.get(id)
      if (!f) return null
      const m = this.meta.get(id)
      return { name: m?.name ?? '…', userId: sanitizeUserId(m?.userId), x: f.x, y: 0, z: f.z, heading: f.h, v: f.v }
    }
    return {
      name: e.name,
      userId: e.userId,
      x: e.group.position.x,
      y: e.group.position.y,
      z: e.group.position.z,
      heading: e.heading,
      v: e.target.v ?? 0,
    }
  }

  /** 自動運転の障害物判定用（MOB の Obstacle と同じ形） */
  obstacles(): { x: number; y: number; z: number; dx: number; dz: number; len: number; width: number; v: number }[] {
    return [...this.entries.values()].map((e) => ({
      x: e.group.position.x,
      y: e.group.position.y,
      z: e.group.position.z,
      dx: Math.cos(e.heading),
      dz: -Math.sin(e.heading),
      len: e.geo.length,
      width: e.geo.width,
      v: e.target.v ?? 0,
    }))
  }

  update(dt: number, now: number): void {
    // 遠方は2秒ごとの更新なので、7秒来なければ切断とみなす
    for (const [id, f] of this.far) if (now - f.seen > 7) this.far.delete(id)
    for (const [id, e] of this.entries) {
      if (now - e.seen > 3) {
        e.horn?.stop()
        e.reverseBeeper?.stop()
        this.root.remove(e.group)
        if (e.label) disposeLabel(e.label)
        this.disposePlates(e)
        disposeBodyMaterial(e.mat)
        disposeBodyMaterial(e.rearGlassMat)
        e.headsMat.dispose()
        e.drlMat.dispose()
        e.fogMat.dispose()
        e.lightsMat.dispose()
        e.reverseMat.dispose()
        e.indMat.dispose()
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
      if (this.wheelsEnabled) {
        e.wheelAngle -= ((t.v ?? 0) * dt) / e.geo.wheelRadius
        for (const w of e.wheels) w.rotation.z = e.wheelAngle
      }
      // クラクション
      const gp = e.group.position
      if (t.horn) {
        e.horn ??= new Horn(true)
        e.horn.setSound(t.hornFreqs ?? [400, 500], t.hornType ?? 'spiral')
        if (!e.horn.playing) e.horn.start(gp.x, gp.y, gp.z)
        else e.horn.move(gp.x, gp.y, gp.z)
      } else if (e.horn?.playing) e.horn.stop()
      // バック中の警告音。速度 v は既に同期されているので、専用の通信は足さず後退速度から判定する
      // （バックランプと同じ -0.3m/s で鳴らし始め、-0.1m/s で止める）
      e.reverseBeeping = e.reverseBeeping ? (t.v ?? 0) < -0.1 : (t.v ?? 0) < -0.3
      if (e.reverseBeeping && settings.reverseVolume > 0) {
        e.reverseBeeper ??= new ReverseBeeper(true)
        e.reverseBeeper.update(true, settings.reverseVolume, gp.x, gp.y, gp.z)
      } else {
        e.reverseBeeper?.update(false, settings.reverseVolume)
      }
      // ウィンカー・ハザード（同期された状態を点滅させる）
      const ind = t.hazard ? 2 : (t.indicator ?? 0)
      const lit = ind !== 0 && indicatorLit(now, (id % 10) * 0.07)
      e.indicatorsL.visible = lit && (ind === -1 || ind === 2)
      e.indicatorsR.visible = lit && (ind === 1 || ind === 2)
    }
  }
}
