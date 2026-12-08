/**
 * 建物（PLATEAU の豆腐）を、車の周りのタイルだけ読み込んで表示する。
 * 遠くなったタイルは捨ててメモリを空ける。
 *
 * 表示できない環境への備え:
 *   - Web Worker が起動しない・返事がない → 形状づくりをメインの処理に切り替える
 *   - ビル用のシェーダーがその GPU で動かない → 単色のマテリアルに切り替える
 *   どちらもブラウザのコンソールに理由を出す
 */
import * as THREE from 'three'
import { applyTerrainDisplacement, createBuildingMaterial } from './buildingMaterial.ts'
import type { Terrain } from './Terrain.ts'
import { buildTile, type BuildingResult } from './buildingGeometry.ts'

export interface TileInfo {
  x: number
  z: number
  count: number
  /** LOD2 がある建物の数（0 ならこのタイルは LOD1 だけ） */
  lod2?: number
}

interface LoadedTile {
  key: string
  mesh: THREE.Mesh
  beacons: THREE.InstancedMesh | null
  /** 屋上設備（機械室・室外機） */
  props: THREE.InstancedMesh | null
  count: number
}

/** Worker からこの秒数返事がなければ、Worker は使えないとみなす */
const WORKER_TIMEOUT = 8000

export class Buildings {
  readonly root = new THREE.Group()
  /** 窓の模様を描くシェーダー（使えないときは fallbackMaterial に切り替える） */
  readonly material: THREE.ShaderMaterial
  private depthMaterial: THREE.MeshDepthMaterial
  readonly beaconMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.15, 0.1), toneMapped: false })
  private fallbackMaterial: THREE.MeshStandardMaterial | null = null
  private tileSize = 500
  /** タイルの大きさ（m） */
  get tileSizeM(): number {
    return this.tileSize
  }
  /** タイルの一覧（当たり判定でも使う） */
  index: TileInfo[] = []
  private loaded = new Map<string, LoadedTile>()
  /** 形状づくりを待っているタイル（いつ頼んだか） */
  private pending = new Map<string, number>()
  private buffers = new Map<string, ArrayBuffer>()
  private worker: Worker | null = null
  private beaconGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7)
  private propGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  private propMat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.05 })
  buildingCount = 0
  /** 最後に起きた問題（性能表示に出す） */
  problem = ''
  /** 今表示している LOD2 の建物の数 */
  lod2Count = 0

  constructor(
    private baseUrl: string,
    private terrain: Terrain | null = null,
  ) {
    this.material = createBuildingMaterial(terrain?.uniforms())
    // 影も地形の分だけ持ち上げる
    this.depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    applyTerrainDisplacement(this.depthMaterial, terrain?.uniforms())
    try {
      this.worker = new Worker(new URL('./buildingWorker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (ev: MessageEvent<BuildingResult>) => this.onBuilt(ev.data)
      this.worker.onerror = (e) => this.disableWorker(`Worker のエラー: ${e.message || '読み込めません'}`)
      this.worker.onmessageerror = () => this.disableWorker('Worker から受け取れません')
    } catch (e) {
      this.disableWorker(`Worker を起動できません: ${String(e)}`)
    }
  }

  async init(): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/index.json`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const idx = (await res.json()) as { tileSize: number; tiles: TileInfo[] }
      this.tileSize = idx.tileSize
      this.index = idx.tiles
      console.info(`[建物] タイル ${idx.tiles.length} 枚の一覧を読み込みました`)
    } catch (e) {
      this.problem = '建物データが読み込めません'
      console.warn('[建物] 建物データ（data/bldg/index.json）が読み込めませんでした。npm run data:bldg で作成してください。', e)
    }
  }

  /** Worker が使えないので、メインの処理で形状を作るように切り替える */
  private disableWorker(reason: string): void {
    if (!this.worker && this.problem.startsWith('Worker')) return
    console.warn(`[建物] ${reason} → メインの処理で建物を作ります（少しカクつくことがあります）`)
    this.problem = 'Worker が使えないため簡易モード'
    this.worker?.terminate()
    this.worker = null
    // 待っていたタイルは、メインの処理で作り直す
    for (const key of [...this.pending.keys()]) {
      const buf = this.buffers.get(key)
      if (buf) this.buildOnMain(key, buf)
    }
  }

  /** ビル用のシェーダーが動かないとき、単色のマテリアルに切り替える */
  useFallbackMaterial(reason: string): void {
    if (this.fallbackMaterial) return
    console.warn(`[建物] ビルのシェーダーがこの GPU で動きませんでした → 単色で表示します。${reason}`)
    this.problem = 'シェーダーが動かないため単色表示'
    this.fallbackMaterial = new THREE.MeshStandardMaterial({
      color: 0x9a9ea6,
      roughness: 0.9,
      side: THREE.DoubleSide,
    })
    applyTerrainDisplacement(this.fallbackMaterial, this.terrain?.uniforms())
    for (const t of this.loaded.values()) t.mesh.material = this.fallbackMaterial
  }

  /**
   * 位置 (x, z) から半径 radius のタイルを読み込み、遠いものは捨てる。
   * LOD2 がある建物は、半径 lod2Radius 以内なら LOD2、それより遠ければ LOD1 で表示する。
   *
   * 1つのタイルは最大3つの層に分かれている
   *   {key}    LOD1（LOD2 がない建物）
   *   {key}_h  LOD1（LOD2 がある建物を遠くから見るとき）
   *   {key}@2  LOD2（近くで見るとき）
   */
  update(x: number, z: number, radius: number, lod2Radius: number): void {
    const ts = this.tileSize
    const half = ts * 0.71
    const now = performance.now()
    // Worker から返事がないまま時間が過ぎたら、Worker は使えないとみなす
    if (this.worker) {
      for (const t of this.pending.values()) {
        if (now - t > WORKER_TIMEOUT && this.buffers.size > 0) {
          this.disableWorker(`Worker から ${WORKER_TIMEOUT / 1000} 秒間返事がありません`)
          break
        }
      }
    }
    const want = new Map<string, number>() // 層の名前 → 距離
    for (const t of this.index) {
      const d = Math.hypot((t.x + 0.5) * ts - x, (t.z + 0.5) * ts - z) - half
      if (d >= radius) continue
      const key = `${t.x}_${t.z}`
      want.set(key, d)
      if (t.lod2) {
        // 境目で行ったり来たりしないよう、今 LOD2 なら少し遠くまで LOD2 のまま
        const near = lod2Radius > 0 && d < lod2Radius + (this.loaded.has(`${key}@2`) ? 100 : 0)
        want.set(near ? `${key}@2` : `${key}_h`, d)
      }
    }
    // 近い順に読み込む
    const order = [...want.entries()].sort((a, b) => a[1] - b[1])
    for (const [id] of order) {
      if (this.loaded.has(id) || this.pending.has(id)) continue
      if (this.pending.size >= 3) break
      this.load(id)
    }
    // いらなくなった層を捨てる（LOD の切り替えは、もう片方が表示できてから）
    for (const [id, tile] of this.loaded) {
      if (want.has(id)) continue
      const key = id.replace(/(_h|@2)$/, '')
      if (want.has(key)) {
        const other = id.endsWith('@2') ? `${key}_h` : id.endsWith('_h') ? `${key}@2` : null
        if (other && want.has(other) && !this.loaded.has(other)) continue
      }
      this.unload(tile)
    }
  }

  private urlFor(id: string): string {
    if (id.endsWith('@2')) return `${this.baseUrl}2/${id.slice(0, -2)}.bin`
    return `${this.baseUrl}/${id}.bin`
  }

  get loadedCount(): number {
    return this.loaded.size
  }

  private async load(key: string): Promise<void> {
    this.pending.set(key, performance.now())
    try {
      const res = await fetch(this.urlFor(key))
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buffer = await res.arrayBuffer()
      if (this.worker) {
        // Worker が失敗したときに作り直せるよう、コピーを残しておく
        this.buffers.set(key, buffer.slice(0))
        this.pending.set(key, performance.now())
        this.worker.postMessage({ key, buffer }, [buffer])
      } else {
        this.buildOnMain(key, buffer)
      }
    } catch (e) {
      console.warn('[建物] タイルの読み込みに失敗', key, e)
      this.problem = `タイル ${key} の読み込みに失敗`
      this.pending.delete(key)
    }
  }

  private buildOnMain(key: string, buffer: ArrayBuffer): void {
    // 画面が固まらないよう、次の空き時間に1枚ずつ作る
    setTimeout(() => {
      try {
        this.onBuilt(buildTile(key, buffer))
      } catch (e) {
        console.warn('[建物] 形状を作れませんでした', key, e)
        this.pending.delete(key)
      }
    }, 0)
  }

  private onBuilt(r: BuildingResult): void {
    this.pending.delete(r.key)
    this.buffers.delete(r.key)
    if (this.loaded.has(r.key)) return
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(r.position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3, true))
    g.setAttribute('seed', new THREE.BufferAttribute(r.seed, 1))
    g.setIndex(new THREE.BufferAttribute(r.index, 1))
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, this.fallbackMaterial ?? this.material)
    // LOD2 は位置が 2cm 単位の整数なので、倍率と原点で m に戻す
    mesh.scale.setScalar(r.scale)
    mesh.position.set(r.originX, 0, r.originZ)
    mesh.updateMatrix()
    mesh.matrixAutoUpdate = false
    mesh.castShadow = true
    mesh.customDepthMaterial = this.depthMaterial
    this.root.add(mesh)

    let beacons: THREE.InstancedMesh | null = null
    const nb = r.beacons.length / 3
    if (nb > 0) {
      beacons = new THREE.InstancedMesh(this.beaconGeo, this.beaconMaterial, nb)
      const m = new THREE.Matrix4()
      for (let i = 0; i < nb; i++) {
        const bx = r.beacons[i * 3]
        const bz = r.beacons[i * 3 + 2]
        m.makeTranslation(bx, r.beacons[i * 3 + 1] + (this.terrain?.sample(bx, bz) ?? 0) - 0.3, bz)
        beacons.setMatrixAt(i, m)
      }
      beacons.computeBoundingSphere()
      this.root.add(beacons)
    }
    const props = this.buildRooftopProps(r.rooftops)
    if (props) this.root.add(props)
    this.loaded.set(r.key, { key: r.key, mesh, beacons, props, count: r.count })
    this.countIn(r.key, r.count)
  }

  /**
   * 屋上設備（エレベーター機械室・空調室外機・給水タンク）を建物ごとに自動配置する。
   * 高層ビル群のシルエットの単調さを消すためのもの。位置は建物ごとの乱数から決める。
   */
  private buildRooftopProps(rooftops: Float32Array): THREE.InstancedMesh | null {
    const mats: THREE.Matrix4[] = []
    const cols: THREE.Color[] = []
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const col = new THREE.Color()
    const rnd = (seed: number, i: number) => {
      const h = Math.imul(Math.floor(seed * 1e6) ^ Math.imul(i + 1, 2654435761), 1274126177) >>> 0
      return (h % 10007) / 10007
    }
    for (let b = 0; b + 4 < rooftops.length; b += 5) {
      const cx = rooftops[b]
      const h = rooftops[b + 1]
      const cz = rooftops[b + 2]
      const seed = rooftops[b + 3]
      const rad = rooftops[b + 4]
      const ground = (this.terrain?.sample(cx, cz) ?? 0) - 0.3
      const yaw = rnd(seed, 0) * Math.PI
      // 機械室（大きめの箱。足元が広い建物だけ）
      if (rad > 7) {
        const w = 3 + rnd(seed, 1) * Math.min(6, rad * 0.7)
        const d = 2.5 + rnd(seed, 2) * Math.min(5, rad * 0.6)
        const ph = 2.2 + rnd(seed, 3) * 1.6
        e.set(0, yaw, 0)
        q.setFromEuler(e)
        pos.set(cx + (rnd(seed, 4) - 0.5) * rad * 0.5, h + ground, cz + (rnd(seed, 5) - 0.5) * rad * 0.5)
        scl.set(w, ph, d)
        mats.push(m.compose(pos, q, scl).clone())
        col.setScalar(0.42 + rnd(seed, 6) * 0.2)
        cols.push(col.clone())
      }
      // 室外機（小さな箱を数個）
      const acCount = 1 + Math.floor(rnd(seed, 7) * 4)
      for (let i = 0; i < acCount; i++) {
        const a = rnd(seed, 10 + i) * Math.PI * 2
        const dist = rad * (0.25 + rnd(seed, 20 + i) * 0.45)
        e.set(0, rnd(seed, 30 + i) * Math.PI, 0)
        q.setFromEuler(e)
        pos.set(cx + Math.cos(a) * dist, h + ground, cz + Math.sin(a) * dist)
        scl.set(0.9 + rnd(seed, 40 + i) * 1.4, 0.7 + rnd(seed, 50 + i) * 0.8, 0.7 + rnd(seed, 60 + i) * 0.9)
        mats.push(m.compose(pos, q, scl).clone())
        col.setScalar(0.5 + rnd(seed, 70 + i) * 0.25)
        cols.push(col.clone())
      }
    }
    if (mats.length === 0) return null
    const mesh = new THREE.InstancedMesh(this.propGeo, this.propMat, mats.length)
    mats.forEach((mm, i) => {
      mesh.setMatrixAt(i, mm)
      mesh.setColorAt(i, cols[i])
    })
    mesh.castShadow = true
    mesh.computeBoundingSphere()
    return mesh
  }

  private unload(t: LoadedTile): void {
    this.root.remove(t.mesh)
    t.mesh.geometry.dispose()
    if (t.beacons) {
      this.root.remove(t.beacons)
      t.beacons.dispose()
    }
    if (t.props) {
      this.root.remove(t.props)
      t.props.dispose()
    }
    this.loaded.delete(t.key)
    this.countIn(t.key, -t.count)
  }

  /** 表示中の棟数（LOD1 と LOD2 の同じ建物を二重に数えない） */
  private countIn(id: string, n: number): void {
    if (id.endsWith('@2')) this.lod2Count += n
    else this.buildingCount += n
    if (id.endsWith('_h')) return
    if (id.endsWith('@2')) this.buildingCount += n
  }

  dispose(): void {
    this.worker?.terminate()
    for (const t of [...this.loaded.values()]) this.unload(t)
  }

  /** 航空障害灯の点滅 */
  tick(time: number): void {
    const on = time % 1.6 < 0.8
    this.beaconMaterial.color.setRGB(on ? 3 : 0.25, on ? 0.15 : 0.02, on ? 0.1 : 0.01)
  }
}
