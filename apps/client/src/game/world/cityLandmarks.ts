/**
 * 都市スカイラインの補強（建物・都市景観担当 Muse②、2026-12-24）。
 *
 * 既存の Landmarks.ts / landmarkRegistry.ts が東京タワー・スカイツリー・
 * 都庁・主要駅・高層ビルを手続き生成しているため、ここでは重複させず
 * 次の2つだけを足す:
 *   1. 湾岸の大型ガントリークレーン・煙突・タンク群のシルエット
 *      （大井・青海・品川ふ頭、東扇島、本牧。PLATEAU の建物だけでは
 *      港湾・工業地帯らしく見えないため。自作の軽量形状で、位置は
 *      各ふ頭・工業地帯の代表点の近似、高さは実物の目安:
 *      クレーン約55〜65m、煙突約110〜150m、タンク約15〜22m。
 *      正確な測量位置ではないので、個別施設の再現とは謳わない）
 *   2. 高さ150m以上の既存ランドマークへの航空障害灯
 *      （登録簿の位置・高さを使う。塔体そのものは既存実装のまま）
 *
 * 描画は形状ごとの InstancedMesh 数個だけ（個別 Mesh・ライトなし）。
 * 夜はクレーン・煙突の赤色障害灯と、ヤードの暖色灯が点く。
 * 表示は視点から14km以内（スカイラインとして遠くから見える範囲）。
 * 低画質ではヤード灯だけ消し、シルエットは残す。
 */
import * as THREE from 'three'
import { lonLatToLocal } from '@shutoko/shared'
import { LANDMARKS_LOCAL } from './landmarkRegistry.ts'
import type { Terrain } from './Terrain.ts'
import { createCityBeaconMaterial, type CityBeaconMaterial } from './cityBeacon.ts'

interface PortSite {
  name: string
  lat: number
  lon: number
  /** クレーンの向き（度。0=北向きにブーム、時計回り） */
  craneYawDeg: number
  cranes: number
  /** 煙突の高さ（m）。0 なら無し */
  chimneyH: number
  tanks: number
}

// ふ頭・工業地帯の代表点（近似）。ブームは概ね水面側へ向ける
const PORT_SITES: PortSite[] = [
  { name: '品川ふ頭', lat: 35.632, lon: 139.756, craneYawDeg: 95, cranes: 3, chimneyH: 0, tanks: 0 },
  { name: '大井ふ頭', lat: 35.59, lon: 139.767, craneYawDeg: 80, cranes: 4, chimneyH: 110, tanks: 4 },
  { name: '青海ふ頭', lat: 35.62, lon: 139.788, craneYawDeg: 160, cranes: 3, chimneyH: 0, tanks: 0 },
  { name: '東扇島', lat: 35.505, lon: 139.745, craneYawDeg: 60, cranes: 3, chimneyH: 150, tanks: 8 },
  { name: '本牧ふ頭', lat: 35.425, lon: 139.685, craneYawDeg: 110, cranes: 4, chimneyH: 130, tanks: 6 },
  { name: '船橋港', lat: 35.685, lon: 139.99, craneYawDeg: 190, cranes: 2, chimneyH: 0, tanks: 5 },
]

const VIEW_DIST = 14000

export class CityLandmarks {
  readonly group = new THREE.Group()
  private beacon: CityBeaconMaterial = createCityBeaconMaterial()
  private yardLightMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.25, 0.16, 0.07),
    toneMapped: false,
  })
  private items: { obj: THREE.Object3D; x: number; z: number }[] = []
  private yardLights: THREE.InstancedMesh | null = null
  private lite = false
  private night = 0
  private disposables: { dispose(): void }[] = []

  constructor(terrain: Terrain | null) {
    const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    const cylGeo = new THREE.CylinderGeometry(0.5, 0.42, 1, 12).translate(0, 0.5, 0)
    const tankGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 18).translate(0, 0.5, 0)
    const steelMat = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.45 })
    const concreteMat = new THREE.MeshStandardMaterial({ roughness: 0.94, metalness: 0.03 })
    this.disposables.push(boxGeo, cylGeo, tankGeo, steelMat, concreteMat, this.yardLightMat)

    interface Bucket {
      geo: THREE.BufferGeometry
      mat: THREE.Material
      mats: THREE.Matrix4[]
      cols: THREE.Color[]
    }
    const steel: Bucket = { geo: boxGeo, mat: steelMat, mats: [], cols: [] }
    const concrete: Bucket = { geo: cylGeo, mat: concreteMat, mats: [], cols: [] }
    const tanks: Bucket = { geo: tankGeo, mat: concreteMat, mats: [], cols: [] }
    const beacons: THREE.Matrix4[] = []
    const yard: THREE.Matrix4[] = []

    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const put = (
      b: Bucket, x: number, y: number, z: number, yaw: number,
      sx: number, sy: number, sz: number, col: THREE.Color, tiltX = 0,
    ) => {
      e.set(tiltX, yaw, 0, 'YXZ')
      q.setFromEuler(e)
      m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz))
      b.mats.push(m.clone())
      b.cols.push(col.clone())
    }
    const beaconAt = (x: number, y: number, z: number) => {
      m.makeTranslation(x, y, z)
      beacons.push(m.clone())
    }
    const yardAt = (x: number, y: number, z: number) => {
      m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(1.6, 1.6, 1.6))
      yard.push(m.clone())
    }
    const col = new THREE.Color()
    // 決定的な疑似乱数（サイト名＋番号から。読み直しても同じ配置）
    const rnd = (seed: number, i: number) => {
      const h = Math.imul(seed ^ Math.imul(i + 1, 2654435761), 1274126177) >>> 0
      return (h % 10007) / 10007
    }

    PORT_SITES.forEach((site, si) => {
      const [sx, sz] = lonLatToLocal(site.lon, site.lat)
      const groundY = terrain?.sample(sx, sz) ?? 0
      const yaw = (-site.craneYawDeg * Math.PI) / 180
      // ブーム方向（水面側）と岸壁に沿う方向
      const fx = Math.sin((site.craneYawDeg * Math.PI) / 180)
      const fz = -Math.cos((site.craneYawDeg * Math.PI) / 180)
      const rx = -fz
      const rz = fx
      const craneCol = si % 2 === 0 ? col.setRGB(0.62, 0.64, 0.66) : col.setRGB(0.55, 0.5, 0.44)

      for (let i = 0; i < site.cranes; i++) {
        const along = (i - (site.cranes - 1) / 2) * 95
        const cx = sx + rx * along
        const cz = sz + rz * along
        const H = 56 + rnd(si * 31 + 7, i) * 10 // クレーン高さ約56〜66m
        const legSpan = 30 // 脚の間隔（レールゲージの目安）
        const legDepth = 16
        // 4本脚
        for (const a of [-1, 1]) {
          for (const b of [-1, 1]) {
            const lx = cx + rx * a * (legSpan / 2) + fx * b * (legDepth / 2)
            const lz = cz + rz * a * (legSpan / 2) + fz * b * (legDepth / 2)
            put(steel, lx, groundY, lz, yaw, 1.6, H * 0.78, 1.6, craneCol)
          }
        }
        // 脚の横つなぎ（岸壁方向・奥行き方向）
        for (const b of [-1, 1]) {
          put(steel, cx + fx * b * (legDepth / 2), groundY + H * 0.72, cz + fz * b * (legDepth / 2),
            yaw, legSpan, 1.4, 1.2, craneCol)
        }
        // 機械室（上部の箱）と運転室
        put(steel, cx - fx * 4, groundY + H * 0.78, cz - fz * 4, yaw, 12, 5, 14, craneCol)
        put(steel, cx + fx * 14, groundY + H * 0.74, cz + fz * 14, yaw, 3, 3, 3.4,
          col.setRGB(0.2, 0.24, 0.28))
        // ブーム（水面側へ水平に張り出す）と後方ブーム
        const boomLen = 52
        put(steel, cx + fx * (boomLen / 2 - 6), groundY + H * 0.86, cz + fz * (boomLen / 2 - 6),
          yaw, 2.2, 2.6, boomLen, craneCol)
        put(steel, cx - fx * 13, groundY + H * 0.86, cz - fz * 13, yaw, 2.2, 2.6, 26, craneCol)
        // Aフレームの頂部とタイバー（斜材は細い箱を傾けて代用）
        put(steel, cx, groundY + H * 0.86, cz, yaw, 1.4, H * 0.16, 1.4, craneCol)
        const tieLen = Math.hypot(boomLen - 8, H * 0.16)
        const tieAng = Math.atan2(H * 0.16, boomLen - 8)
        put(steel, cx + fx * ((boomLen - 8) / 2 - 2), groundY + H * 0.94, cz + fz * ((boomLen - 8) / 2 - 2),
          yaw, 0.35, 0.35, tieLen, col.setRGB(0.3, 0.31, 0.33), tieAng)
        // トロリと吊り具（ブーム下の小さな箱＋ワイヤ）
        const trolleyD = 18 + rnd(si * 17 + 3, i) * 22
        put(steel, cx + fx * trolleyD, groundY + H * 0.82, cz + fz * trolleyD, yaw, 2.6, 1.6, 3, craneCol)
        put(steel, cx + fx * trolleyD, groundY + H * 0.45, cz + fz * trolleyD, yaw, 0.18, H * 0.37, 0.18,
          col.setRGB(0.25, 0.25, 0.26))
        put(steel, cx + fx * trolleyD, groundY + H * 0.42, cz + fz * trolleyD, yaw, 6, 2.6, 2.4,
          col.setRGB(0.45, 0.3, 0.22))
        // 障害灯（頂部）とヤード灯（脚元）
        beaconAt(cx, groundY + H + 1.2, cz)
        yardAt(cx + rx * 10, groundY + 14, cz + rz * 10)
        yardAt(cx - rx * 10, groundY + 14, cz - rz * 10)
      }

      if (site.chimneyH > 0) {
        const cx = sx - rx * (site.cranes * 55 + 60)
        const cz = sz - rz * (site.cranes * 55 + 60)
        const H = site.chimneyH
        // 煙突（上が細い円筒＋赤白の帯＋頂部の障害灯）
        put(concrete, cx, groundY, cz, 0, 11, H, 11, col.setRGB(0.58, 0.56, 0.53))
        put(concrete, cx, groundY + H * 0.82, cz, 0, 9.6, H * 0.09, 9.6, col.setRGB(0.62, 0.2, 0.16))
        put(concrete, cx, groundY + H * 0.93, cz, 0, 9.2, H * 0.07, 9.2, col.setRGB(0.66, 0.64, 0.6))
        beaconAt(cx, groundY + H + 1.5, cz)
        beaconAt(cx, groundY + H * 0.62, cz)
        yardAt(cx + 16, groundY + 12, cz + 10)
      }

      for (let i = 0; i < site.tanks; i++) {
        const gx = sx + rx * (site.cranes * 55 + 40 + (i % 4) * 34) - fx * Math.floor(i / 4) * 36
        const gz = sz + rz * (site.cranes * 55 + 40 + (i % 4) * 34) - fz * Math.floor(i / 4) * 36
        const r = 11 + rnd(si * 41 + 5, i) * 7
        const h = 14 + rnd(si * 43 + 9, i) * 8
        const tankCol = rnd(si * 47 + 11, i) > 0.35
          ? col.setRGB(0.66, 0.67, 0.66)
          : col.setRGB(0.5, 0.55, 0.58)
        put(tanks, gx, groundY, gz, 0, r * 2, h, r * 2, tankCol)
        // 屋根の縁と階段塔（小さな箱）
        put(tanks, gx, groundY + h, gz, 0, r * 2.04, 0.5, r * 2.04, col.setRGB(0.45, 0.46, 0.46))
        if (i % 3 === 0) yardAt(gx + r, groundY + h + 2, gz)
      }
      this.items.push({ obj: this.group, x: sx, z: sz })
    })

    // 既存ランドマーク（150m以上）への航空障害灯。塔体は既存実装のまま
    for (const lm of LANDMARKS_LOCAL) {
      const h = lm.height ?? 0
      if (h < 150) continue
      const groundY = terrain?.sample(lm.x, lm.z) ?? 0
      beaconAt(lm.x, groundY + h + 1, lm.z)
      if (h >= 300) {
        // 東京タワー・スカイツリー級は中間にも付ける（実物も複数段）
        beaconAt(lm.x, groundY + h * 0.66, lm.z)
        beaconAt(lm.x, groundY + h * 0.38, lm.z)
      } else if (h >= 200) {
        beaconAt(lm.x, groundY + h * 0.55, lm.z)
      }
    }

    for (const b of [steel, concrete, tanks]) {
      if (b.mats.length === 0) continue
      const mesh = new THREE.InstancedMesh(b.geo, b.mat, b.mats.length)
      b.mats.forEach((mm, i) => {
        mesh.setMatrixAt(i, mm)
        mesh.setColorAt(i, b.cols[i])
      })
      mesh.computeBoundingSphere()
      mesh.frustumCulled = false // サイトが点在するため全体で1回だけ描く
      this.group.add(mesh)
      this.disposables.push(mesh)
    }
    if (beacons.length > 0) {
      const geo = new THREE.BoxGeometry(0.9, 0.9, 0.9)
      const mesh = new THREE.InstancedMesh(geo, this.beacon.material, beacons.length)
      beacons.forEach((mm, i) => mesh.setMatrixAt(i, mm))
      mesh.computeBoundingSphere()
      mesh.frustumCulled = false
      this.group.add(mesh)
      this.disposables.push(geo, mesh)
    }
    if (yard.length > 0) {
      const geo = new THREE.BoxGeometry(1, 1, 1)
      this.yardLights = new THREE.InstancedMesh(geo, this.yardLightMat, yard.length)
      yard.forEach((mm, i) => this.yardLights!.setMatrixAt(i, mm))
      this.yardLights.computeBoundingSphere()
      this.yardLights.frustumCulled = false
      this.group.add(this.yardLights)
      this.disposables.push(geo, this.yardLights)
    }
  }

  /** 視点から14km以内だけ表示する（スカイライン用。タイル半径に縛られない） */
  update(x: number, z: number): void {
    let near = false
    for (const it of this.items) {
      if (Math.hypot(it.x - x, it.z - z) < VIEW_DIST) {
        near = true
        break
      }
    }
    // ランドマーク障害灯は都心部でも要るため、原点（東京駅）から14kmでも出す
    if (!near && Math.hypot(x, z) < VIEW_DIST) near = true
    this.group.visible = near
    if (this.yardLights) this.yardLights.visible = near && !this.lite && this.night > 0.05
  }

  setLite(on: boolean): void {
    this.lite = on
    if (this.yardLights) this.yardLights.visible = !on && this.night > 0.05
  }

  /** 時刻と夜の度合いで障害灯・ヤード灯を更新する */
  tick(timeSec: number, night: number): void {
    this.night = night
    this.beacon.update(timeSec, night)
    const g = 0.12 + 1.5 * night
    this.yardLightMat.color.setRGB(1.4 * g, 0.85 * g, 0.42 * g)
    if (this.yardLights) this.yardLights.visible = !this.lite && night > 0.05 && this.group.visible
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
    this.beacon.dispose()
  }
}
