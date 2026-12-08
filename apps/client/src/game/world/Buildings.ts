/**
 * 建物（PLATEAU の豆腐）を、車の周りのタイルだけ読み込んで表示する。
 * 遠くなったタイルは捨ててメモリを空ける。
 */
import * as THREE from 'three'
import { createBuildingMaterial } from './buildingMaterial.ts'
import type { BuildingResult } from './buildingWorker.ts'

interface TileInfo {
  x: number
  z: number
  count: number
}

interface LoadedTile {
  key: string
  mesh: THREE.Mesh
  beacons: THREE.InstancedMesh | null
  count: number
}

export class Buildings {
  readonly root = new THREE.Group()
  readonly material = createBuildingMaterial()
  readonly beaconMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.15, 0.1), toneMapped: false })
  private tileSize = 500
  private index: TileInfo[] = []
  private loaded = new Map<string, LoadedTile>()
  private pending = new Set<string>()
  private worker: Worker
  private beaconGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7)
  buildingCount = 0

  constructor(private baseUrl: string) {
    this.worker = new Worker(new URL('./buildingWorker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (ev: MessageEvent<BuildingResult>) => this.onBuilt(ev.data)
  }

  async init(): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/index.json`)
      if (!res.ok) throw new Error(String(res.status))
      const idx = (await res.json()) as { tileSize: number; tiles: TileInfo[] }
      this.tileSize = idx.tileSize
      this.index = idx.tiles
    } catch (e) {
      console.warn('建物データが読み込めませんでした（npm run data:bldg で作成）', e)
    }
  }

  /** 位置 (x, z) から半径 radius のタイルを読み込み、遠いものは捨てる */
  update(x: number, z: number, radius: number): void {
    const ts = this.tileSize
    const half = ts * 0.71
    // 近い順に読み込む
    const want = this.index
      .map((t) => ({ t, d: Math.hypot((t.x + 0.5) * ts - x, (t.z + 0.5) * ts - z) }))
      .filter((o) => o.d - half < radius)
      .sort((a, b) => a.d - b.d)
    for (const { t } of want) {
      const key = `${t.x}_${t.z}`
      if (this.loaded.has(key) || this.pending.has(key)) continue
      if (this.pending.size >= 2) break
      this.load(key)
    }
    for (const [key, tile] of this.loaded) {
      const [tx, tz] = key.split('_').map(Number)
      const d = Math.hypot((tx + 0.5) * ts - x, (tz + 0.5) * ts - z)
      if (d - half > radius + 400) this.unload(tile)
    }
  }

  private async load(key: string): Promise<void> {
    this.pending.add(key)
    try {
      const res = await fetch(`${this.baseUrl}/${key}.bin`)
      const buffer = await res.arrayBuffer()
      this.worker.postMessage({ key, buffer }, [buffer])
    } catch (e) {
      console.warn('建物タイルの読み込みに失敗', key, e)
      this.pending.delete(key)
    }
  }

  private onBuilt(r: BuildingResult): void {
    this.pending.delete(r.key)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(r.position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3, true))
    g.setAttribute('uv', new THREE.BufferAttribute(r.uv, 2))
    g.setAttribute('seed', new THREE.BufferAttribute(r.seed, 1))
    g.setIndex(new THREE.BufferAttribute(r.index, 1))
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, this.material)
    mesh.matrixAutoUpdate = false
    mesh.castShadow = true
    this.root.add(mesh)

    let beacons: THREE.InstancedMesh | null = null
    const nb = r.beacons.length / 3
    if (nb > 0) {
      beacons = new THREE.InstancedMesh(this.beaconGeo, this.beaconMaterial, nb)
      const m = new THREE.Matrix4()
      for (let i = 0; i < nb; i++) {
        m.makeTranslation(r.beacons[i * 3], r.beacons[i * 3 + 1], r.beacons[i * 3 + 2])
        beacons.setMatrixAt(i, m)
      }
      beacons.computeBoundingSphere()
      this.root.add(beacons)
    }
    this.loaded.set(r.key, { key: r.key, mesh, beacons, count: r.count })
    this.buildingCount += r.count
  }

  private unload(t: LoadedTile): void {
    this.root.remove(t.mesh)
    t.mesh.geometry.dispose()
    if (t.beacons) {
      this.root.remove(t.beacons)
      t.beacons.dispose()
    }
    this.loaded.delete(t.key)
    this.buildingCount -= t.count
  }

  dispose(): void {
    this.worker.terminate()
    for (const t of [...this.loaded.values()]) this.unload(t)
  }

  /** 航空障害灯の点滅 */
  tick(time: number): void {
    const on = time % 1.6 < 0.8
    this.beaconMaterial.color.setRGB(on ? 3 : 0.25, on ? 0.15 : 0.02, on ? 0.1 : 0.01)
  }
}
