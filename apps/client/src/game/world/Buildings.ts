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
import { createBuildingMaterial } from './buildingMaterial.ts'
import { buildTile, type BuildingResult } from './buildingGeometry.ts'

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

/** Worker からこの秒数返事がなければ、Worker は使えないとみなす */
const WORKER_TIMEOUT = 8000

export class Buildings {
  readonly root = new THREE.Group()
  /** 窓の模様を描くシェーダー（使えないときは fallbackMaterial に切り替える） */
  readonly material = createBuildingMaterial()
  readonly beaconMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.15, 0.1), toneMapped: false })
  private fallbackMaterial: THREE.MeshStandardMaterial | null = null
  private tileSize = 500
  private index: TileInfo[] = []
  private loaded = new Map<string, LoadedTile>()
  /** 形状づくりを待っているタイル（いつ頼んだか） */
  private pending = new Map<string, number>()
  private buffers = new Map<string, ArrayBuffer>()
  private worker: Worker | null = null
  private beaconGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7)
  buildingCount = 0
  /** 最後に起きた問題（性能表示に出す） */
  problem = ''

  constructor(private baseUrl: string) {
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
    this.fallbackMaterial = new THREE.MeshStandardMaterial({ color: 0x9a9ea6, roughness: 0.9 })
    for (const t of this.loaded.values()) t.mesh.material = this.fallbackMaterial
  }

  /** 位置 (x, z) から半径 radius のタイルを読み込み、遠いものは捨てる */
  update(x: number, z: number, radius: number): void {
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

  get loadedCount(): number {
    return this.loaded.size
  }

  private async load(key: string): Promise<void> {
    this.pending.set(key, performance.now())
    try {
      const res = await fetch(`${this.baseUrl}/${key}.bin`)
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
    g.setAttribute('uv', new THREE.BufferAttribute(r.uv, 2))
    g.setAttribute('seed', new THREE.BufferAttribute(r.seed, 1))
    g.setIndex(new THREE.BufferAttribute(r.index, 1))
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, this.fallbackMaterial ?? this.material)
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
    this.worker?.terminate()
    for (const t of [...this.loaded.values()]) this.unload(t)
  }

  /** 航空障害灯の点滅 */
  tick(time: number): void {
    const on = time % 1.6 < 0.8
    this.beaconMaterial.color.setRGB(on ? 3 : 0.25, on ? 0.15 : 0.02, on ? 0.1 : 0.01)
  }
}
