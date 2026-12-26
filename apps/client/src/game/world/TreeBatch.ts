/**
 * 外部モデル（GLB）の街路樹を、全タイル・全樹種まとめて BatchedMesh で描く。
 *
 * - マテリアルごとに BatchedMesh を1つ作る（街路樹の GLB は全樹種で樹皮・葉の2マテリアルを
 *   共有しているので2つ）。描画命令は木全体で2回（影を含めて4回）で、樹種や本数に比例しない
 * - 樹種 × 詳細度（LOD0〜2）のジオメトリを最初に1回だけ登録し、木1本ごとに
 *   マテリアルの数だけインスタンスを足す
 * - LOD はプレイヤーからの距離で1本ずつ切り替える（relod。インスタンスの
 *   ジオメトリIDを差し替えるだけで、ジオメトリの作り直しは無い）
 * - 画面外の木は BatchedMesh の1本ずつの視錐台カリングで外れる
 * - 置く・消す・表示の切り替えは Props.ts がタイル単位で呼ぶ
 */
import * as THREE from 'three'
import { maxLodOf, type ModelPart } from '../assets/loader.ts'
import { applyTreeWindSway, SAKURA_SPECIES, setTreeWind } from './Trees.ts'
import { currentBloom } from './season.ts'

/**
 * LOD の切り替え距離（m、プレイヤーから1本ずつ）。
 * LOD0 = 元の細かさ（約1,800〜5,800三角形）、LOD1 = 葉カードを約4割に間引いて大きく（約800〜3,000）、
 * LOD2 = 約1割に間引いて枝なし（約70〜600）。それより遠くは全部 LOD2。
 */
export const TREE_LOD_DIST = [70, 220]
/** LOD を振り分け直す移動量（m） */
const RELOD_STEP = 12
const WHITE = new THREE.Color(1, 1, 1)
/**
 * 満開時のサクラ（GLB）の葉色倍率。GLB の葉は緑（葉桜）のため、
 * インスタンス色で緑を落として赤を持ち上げ、淡い桃色に寄せる（2026-12-26 P3）。
 * 手続き生成のサクラは頂点色自体を桃色にする（Trees.ts sakura()）。
 */
const SAKURA_BLOOM_TINT = new THREE.Color(1.85, 0.58, 0.98)
const tintTmp = new THREE.Color()

interface BatchSlot {
  mesh: THREE.BatchedMesh
  /**
   * 使い終わって非表示にしたインスタンスID。deleteInstance は空きIDの並べ替えが
   * 追加のたびに走って重いので使わず、自前で使い回す（ジオメトリIDは差し替える）
   */
  pool: number[]
  /** geometryId[樹種][LOD]（その段に部品が無ければ、より細かい段のもの） */
  geometry: number[][]
}

export class TreeBatch {
  readonly object = new THREE.Group()
  private slots: BatchSlot[] = []
  private lodCount: number
  private capacity: number
  // 木1本ごとの情報（ハンドル = 添字。消した木は free に戻して使い回す）
  private variant: number[] = []
  private lod: number[] = []
  private xs: number[] = []
  private zs: number[] = []
  /** instances[slot][handle] = インスタンスID（-1 = 未使用） */
  private instances: number[][] = []
  private alive: boolean[] = []
  private free: number[] = []
  private lastX = Number.NaN
  private lastZ = Number.NaN

  /** 樹種ごとの部品（全樹種がそろっていて LOD を持つときだけ作れる。tryCreate を使う） */
  private constructor(partsBySpecies: ModelPart[][], castShadow: boolean) {
    this.lodCount = Math.max(...partsBySpecies.map(maxLodOf)) + 1
    // マテリアルごとに部品を分ける
    const materials: THREE.Material[] = []
    for (const parts of partsBySpecies) for (const p of parts) if (!materials.includes(p.material)) materials.push(p.material)
    // 葉マテリアル（alphaTest あり）に風の揺れを足す。幹は揺らさない
    for (const material of materials) {
      if (material.alphaTest > 0) applyTreeWindSway(material)
    }
    this.capacity = 4096
    for (const material of materials) {
      let verts = 0
      let index = 0
      for (const parts of partsBySpecies) {
        for (const p of parts) {
          if (p.material !== material) continue
          verts += p.geometry.attributes.position.count
          index += p.geometry.index ? p.geometry.index.count : p.geometry.attributes.position.count
        }
      }
      const mesh = new THREE.BatchedMesh(this.capacity, verts, index, material)
      mesh.sortObjects = false
      mesh.perObjectFrustumCulled = true
      // 全体の包み球は木の出入りで変わるので、全体としてのカリングはしない（1本ずつ行う）
      mesh.frustumCulled = false
      mesh.castShadow = castShadow
      mesh.receiveShadow = true
      const geometry: number[][] = []
      const ids = new Map<ModelPart, number>()
      partsBySpecies.forEach((parts, v) => {
        const row: number[] = []
        for (let l = 0; l < this.lodCount; l++) {
          let part: ModelPart | undefined
          for (let k = l; k >= 0 && !part; k--) part = parts.find((p) => p.material === material && p.lod === k)
          if (!part) {
            row.push(-1)
            continue
          }
          // 同じ部品（幹を段で使い回す場合など）は1回だけ登録する
          let id = ids.get(part)
          if (id === undefined) ids.set(part, (id = mesh.addGeometry(part.geometry)))
          row.push(id)
        }
        geometry[v] = row
      })
      this.slots.push({ mesh, geometry, pool: [] })
      this.instances.push([])
      this.object.add(mesh)
    }
  }

  /**
   * 樹種の数だけ部品を渡して作る。どれか欠けている・LOD が無いときは null
   * （そのときは Props.ts が従来どおりタイルごとの InstancedMesh で描く）。
   */
  static tryCreate(partsBySpecies: (ModelPart[] | null)[], castShadow: boolean): TreeBatch | null {
    if (partsBySpecies.length === 0 || partsBySpecies.some((p) => !p || p.length === 0 || maxLodOf(p) === 0)) return null
    return new TreeBatch(partsBySpecies as ModelPart[][], castShadow)
  }

  /** 木を1本置く。tint は葉に掛ける色味（null なら白） */
  add(variant: number, matrix: THREE.Matrix4, tint: THREE.Color | null, x: number, z: number): number {
    let h = this.free.pop()
    if (h === undefined) {
      h = this.variant.length
      this.variant.push(0)
      this.lod.push(0)
      this.xs.push(0)
      this.zs.push(0)
      this.alive.push(false)
      for (const list of this.instances) list.push(-1)
    }
    const lod = this.lodFor(x, z)
    this.variant[h] = variant
    this.lod[h] = lod
    this.xs[h] = x
    this.zs[h] = z
    this.alive[h] = true
    this.slots.forEach((slot, s) => {
      const gid = slot.geometry[variant][lod]
      if (gid < 0) return
      let id = slot.pool.pop()
      if (id === undefined) {
        this.ensureCapacity(slot.mesh)
        id = slot.mesh.addInstance(gid)
      } else {
        slot.mesh.setGeometryIdAt(id, gid)
        slot.mesh.setVisibleAt(id, true)
      }
      slot.mesh.setMatrixAt(id, matrix)
      // 色味は葉（透過マテリアル）だけ。樹皮は頂点色で樹種の色が付いている
      if ((slot.mesh.material as THREE.Material).alphaTest > 0) {
        // 開花期のサクラは花色に寄せる（置いた時点の開花度。設定変更は走り直しで反映）
        const bloom = variant === SAKURA_SPECIES ? currentBloom() : 0
        if (bloom > 0) {
          tintTmp.copy(tint ?? WHITE).lerp(SAKURA_BLOOM_TINT, bloom)
          slot.mesh.setColorAt(id, tintTmp)
        } else {
          slot.mesh.setColorAt(id, tint ?? WHITE)
        }
      }
      this.instances[s][h!] = id
    })
    return h
  }

  remove(h: number): void {
    if (!this.alive[h]) return
    this.slots.forEach((slot, s) => {
      const id = this.instances[s][h]
      if (id >= 0) {
        slot.mesh.setVisibleAt(id, false)
        slot.pool.push(id)
      }
      this.instances[s][h] = -1
    })
    this.alive[h] = false
    this.free.push(h)
  }

  setVisible(h: number, visible: boolean): void {
    if (!this.alive[h]) return
    this.slots.forEach((slot, s) => {
      const id = this.instances[s][h]
      if (id >= 0) slot.mesh.setVisibleAt(id, visible)
    })
  }

  /** 風の強さと向き（揺れ用。省略時は通常の風）。Game 側から呼べる追加 API */
  setWind(strength: number, dirX = 0.82, dirZ = 0.57): void {
    this.windStrength = strength
    this.windDirX = dirX
    this.windDirZ = dirZ
  }

  private windStrength = 1
  private windDirX = 0.82
  private windDirZ = 0.57

  /** プレイヤーの位置で LOD を振り分け直す（移動が小さいときは何もしない）。毎フレーム呼んでよい */
  relod(x: number, z: number): void {
    // 揺れの時刻は移動量によらず毎回進める
    setTreeWind(performance.now() / 1000, this.windStrength, this.windDirX, this.windDirZ)
    if (Math.hypot(x - this.lastX, z - this.lastZ) < RELOD_STEP) return
    this.lastX = x
    this.lastZ = z
    const n = this.variant.length
    for (let h = 0; h < n; h++) {
      if (!this.alive[h]) continue
      const lod = this.lodFor(this.xs[h], this.zs[h], this.lod[h])
      if (lod === this.lod[h]) continue
      this.lod[h] = lod
      const v = this.variant[h]
      this.slots.forEach((slot, s) => {
        const id = this.instances[s][h]
        const gid = slot.geometry[v][lod]
        if (id >= 0 && gid >= 0) slot.mesh.setGeometryIdAt(id, gid)
      })
    }
  }

  dispose(): void {
    for (const slot of this.slots) slot.mesh.dispose()
    this.object.clear()
  }

  private lodFor(x: number, z: number, current?: number): number {
    if (Number.isNaN(this.lastX)) return this.lodCount - 1
    const d = Math.hypot(x - this.lastX, z - this.lastZ)
    // ヒステリシス: 近づくときは62m/200mで精細化し、離れるときは78m/235mまで維持する。
    // 境界で往復してもLOD切替（ポップ）が繰り返されない。帯は再振り分け間隔12mより広い
    let lvl: number
    if (current === 0) lvl = d < 78 ? 0 : d < 235 ? 1 : 2
    else if (current === 1) lvl = d < 62 ? 0 : d < 235 ? 1 : 2
    else if (current === 2) lvl = d < 62 ? 0 : d < 200 ? 1 : 2
    else lvl = d < TREE_LOD_DIST[0] ? 0 : d < TREE_LOD_DIST[1] ? 1 : 2
    return Math.min(lvl, this.lodCount - 1)
  }

  private ensureCapacity(mesh: THREE.BatchedMesh): void {
    if (mesh.instanceCount < mesh.maxInstanceCount) return
    mesh.setInstanceCount(mesh.maxInstanceCount * 2)
  }
}
