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
import { releaseAfterUpload } from './gpuOnly.ts'
import { applyTerrainDisplacement, createBuildingMaterial } from './buildingMaterial.ts'
import type { Terrain } from './Terrain.ts'
import { buildTile, type BuildingResponse, type BuildingResult } from './buildingGeometry.ts'
import { inFrontRect, type FrontDir } from './frontFilter.ts'
import { createCityBeaconMaterial } from './cityBeacon.ts'
import { CityLandmarks } from './cityLandmarks.ts'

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
  /** 屋上設備（機械室・室外機・給水タンク等。形状ごとに分かれる） */
  props: THREE.InstancedMesh[]
  count: number
  /** タイル中心（屋上設備の距離カリング用） */
  cx: number
  cz: number
  /** 屋上設備の表示状態（境界で点滅しないようヒステリシスを持つ） */
  propsVisible: boolean
}

/**
 * 屋上設備を出す距離の上限（m）。室外機や給水タンクはこれより遠くでは
 * 数ピクセル以下になるので、タイルごと消す。建物本体と航空障害灯は
 * radius いっぱいまで出す（LOD1/LOD2 の切り替えは従来どおり lod2Radius）。
 */
/** 屋上設備の表示/非表示の境目（ヒステリシス。高速走行時の点滅防止） */
const ROOFTOP_SHOW_DIST = 600
const ROOFTOP_HIDE_DIST = 720
/** 1タイルの屋上設備インスタンス上限（密集タイルでも描画・メモリを抑える） */
const ROOFTOP_PROP_BUDGET = 9000

/** Worker へ送ってからこの秒数返事がなければ、Worker は使えないとみなす
 * （取得中の時間は含めない。遅い回線で誤って無効化し二重取得しないため） */
const WORKER_TIMEOUT = 8000
/** タイル取得・形状づくりに失敗したときの再試行間隔（ms）。失敗のたびに倍、最大30秒。
 * 失敗した層も pendingWork には数え続ける（残件から除外しない） */
const RETRY_BASE_MS = 2000
const RETRY_MAX_MS = 30000

interface PendingTile {
  /** fetch 中か、形状づくり（Worker／メイン）待ちか */
  stage: 'fetch' | 'build'
  /** stage に入った時刻（滞留判定は build のときだけ使う） */
  since: number
  /** 世代番号。破棄・無効化後に届いた古い返答を捨てるため */
  token: number
}

export class Buildings {
  readonly root = new THREE.Group()
  /** 窓の模様を描くシェーダー（使えないときは fallbackMaterial に切り替える） */
  readonly material: THREE.ShaderMaterial
  private depthMaterial: THREE.MeshDepthMaterial
  /** 航空障害灯（棟ごとに位相がずれ、高さで赤/白が変わる。cityBeacon.ts） */
  private beacon = createCityBeaconMaterial()
  readonly beaconMaterial = this.beacon.material
  /** 湾岸クレーン・煙突・タンクと高層ランドマークの障害灯（cityLandmarks.ts） */
  private cityLandmarks: CityLandmarks
  private fallbackMaterial: THREE.MeshStandardMaterial | null = null
  private tileSize = 500
  /** タイルの大きさ（m） */
  get tileSizeM(): number {
    return this.tileSize
  }
  /** タイルの一覧（当たり判定でも使う） */
  index: TileInfo[] = []
  private loaded = new Map<string, LoadedTile>()
  /** 読み込み中のタイル（取得中／形状づくり待ち） */
  private pending = new Map<string, PendingTile>()
  /** 失敗したタイルの再試行時刻と連続失敗回数 */
  private failed = new Map<string, { attempts: number; retryAt: number }>()
  private loadSeq = 0
  private disposed = false
  private pendingWorkCount = 0
  private worker: Worker | null = null
  private beaconGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7)
  private propGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  private propCylGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 14).translate(0, 0.5, 0)
  private propConeGeo = new THREE.CylinderGeometry(0.04, 0.55, 1, 14).translate(0, 0.5, 0)
  private propMat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.05 })
  private propMetalMat = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.55 })
  private propSolarMat = new THREE.MeshStandardMaterial({ roughness: 0.28, metalness: 0.4 })
  /** 最後の update の位置（読み込み直後のタイルにも距離カリングを効かせるため） */
  private viewX = 0
  private front: FrontDir | null = null
  /** 低画質の軽量表示（屋上設備を描かない） */
  private lite = false
  private viewZ = 0
  private hasView = false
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
    this.cityLandmarks = new CityLandmarks(terrain)
    this.root.add(this.cityLandmarks.group)
    // 影も地形の分だけ持ち上げる
    this.depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    applyTerrainDisplacement(this.depthMaterial, terrain?.uniforms())
    try {
      this.worker = new Worker(new URL('./buildingWorker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (ev: MessageEvent<BuildingResponse>) => this.onWorkerReply(ev.data)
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
      if (this.disposed) return
      this.tileSize = idx.tileSize
      this.index = idx.tiles
      console.info(`[建物] タイル ${idx.tiles.length} 枚の一覧を読み込みました`)
    } catch (e) {
      this.problem = '建物データが読み込めません'
      console.warn('[建物] 建物データ（data/bldg/index.json）が読み込めませんでした。npm run data:bldg で作成してください。', e)
    }
  }

  /**
   * 低画質の軽量シェーダーに切り替える（インテリア等の計算を外し、屋上設備も描かない）。
   * 屋上設備は低画質では生成自体をしない（onBuilt）。既に生成済みの分も
   * ここで破棄してメモリを空ける。そのため途中で低→中以上に戻しても、
   * 読み込み済みタイルの屋上設備はタイルが読み直されるまで戻らない
   * （テクスチャ解像度と同じく、画質変更の完全反映は走り直し前提）。
   */
  setLite(on: boolean): void {
    if (this.lite === on) return
    this.lite = on
    this.cityLandmarks.setLite(on)
    if (on) this.material.defines = { LITE: 1 }
    else delete this.material.defines.LITE
    // 低画質はLOD2を使わないので表だけ描く
    this.material.side = on ? THREE.FrontSide : THREE.DoubleSide
    this.material.needsUpdate = true
    for (const tile of this.loaded.values()) {
      if (on) {
        for (const prop of tile.props) {
          this.root.remove(prop)
          prop.dispose()
        }
        tile.props = []
      } else this.applyRooftopVisibility(tile)
    }
  }

  /** Worker が使えないので、メインの処理で形状を作るように切り替える */
  private disableWorker(reason: string): void {
    if (this.disposed) return
    if (!this.worker && this.problem.startsWith('Worker')) return
    console.warn(`[建物] ${reason} → メインの処理で建物を作ります（少しカクつくことがあります）`)
    this.problem = 'Worker が使えないため簡易モード'
    this.worker?.terminate()
    this.worker = null
    // Worker へ送ったタイルは buffer が転送済みで手元に無いため取り直す
    // （失敗に備えたコピーを保持するとタイル分メモリが倍になるため保持しない）。
    // 取得中のタイルはそのまま続け、届いたらメインの処理で作る（二重取得しない）
    for (const [key, pend] of [...this.pending]) {
      if (pend.stage !== 'build') continue
      this.pending.delete(key)
      void this.load(key)
    }
  }

  /** 失敗を記録して再試行間隔を置く（残件 pendingWork からは除外しない） */
  private recordFailure(key: string, what: string, e: unknown): void {
    const attempts = (this.failed.get(key)?.attempts ?? 0) + 1
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1))
    this.failed.set(key, { attempts, retryAt: performance.now() + wait })
    console.warn(`[建物] ${what}`, key, e, `（${wait / 1000}秒後に再試行）`)
    this.problem = `タイル ${key} の読み込みに失敗`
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
  update(x: number, z: number, radius: number, lod2Radius: number, front?: FrontDir | null): void {
    if (this.disposed) return
    this.viewX = x
    this.viewZ = z
    this.hasView = true
    const ts = this.tileSize
    const half = ts * 0.71
    const now = performance.now()
    // Worker へ送ってから返事がないまま時間が過ぎたら、Worker は使えないとみなす
    // （取得中のタイルは数えない。遅い取得で誤発火して二重取得しないため）
    if (this.worker) {
      for (const pend of this.pending.values()) {
        if (pend.stage === 'build' && now - pend.since > WORKER_TIMEOUT) {
          this.disableWorker(`Worker から ${WORKER_TIMEOUT / 1000} 秒間返事がありません`)
          break
        }
      }
    }
    this.front = front ?? null
    this.cityLandmarks.update(x, z)
    const want = new Map<string, number>() // 層の名前 → 距離
    // 保持ヒステリシス込みでも届かないタイルは距離計算の前に落とす（index 全走査の軽量化）
    const limit = radius + 200 + half
    for (const t of this.index) {
      const dx = (t.x + 0.5) * ts - x
      const dz = (t.z + 0.5) * ts - z
      if (dx > limit || dx < -limit || dz > limit || dz < -limit) continue
      const d = Math.hypot(dx, dz) - half
      const key = `${t.x}_${t.z}`
      // 読み込み・保持は全方向（前方判定は描画スキップだけ。振り向くたびに
      // 読み込み・破棄を繰り返さない）。破棄には+200mのヒステリシスを持たせる
      const retained = this.loaded.has(key) || this.loaded.has(`${key}@2`) || this.loaded.has(`${key}_h`)
      if (d >= radius + (retained ? 200 : 0)) continue
      want.set(key, d)
      if (t.lod2) {
        // 境目で行ったり来たりしないよう、今 LOD2 なら少し遠くまで LOD2 のまま
        const near = lod2Radius > 0 && d < lod2Radius + (this.loaded.has(`${key}@2`) ? 100 : 0)
        want.set(near ? `${key}@2` : `${key}_h`, d)
      }
    }
    // 近い順に読み込む。pendingWork は「欲しいのにまだ表示できていない層」の数で、
    // 未着手・取得中・失敗して再試行待ちの分も含む（残件から除外しない）
    const order = [...want.entries()].sort((a, b) => a[1] - b[1])
    let work = 0
    for (const [id] of order) if (!this.loaded.has(id)) work++
    this.pendingWorkCount = work
    for (const [id] of order) {
      if (this.loaded.has(id) || this.pending.has(id)) continue
      // 失敗直後のタイルは間隔を置く。その間は次の近いタイルを先に読み込む
      const fail = this.failed.get(id)
      if (fail && now < fail.retryAt) continue
      if (this.pending.size >= 3) break
      void this.load(id)
    }
    // 欲しくなくなった層の失敗記録は捨てる（戻ってきたらすぐ試せる）
    for (const id of this.failed.keys()) {
      if (!want.has(id)) this.failed.delete(id)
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
    // 遠いタイルの屋上設備は消す（建物本体はそのまま。影も一緒に外れる）
    for (const tile of this.loaded.values()) {
      this.applyRooftopVisibility(tile)
      // 前方優先（低画質）は描画スキップだけ。タイル自体はメモリに保持する
      const visible = inFrontRect(tile.cx, tile.cz, this.tileSize / 2, x, z, this.front, lod2Radius > 0 ? 450 : 300)
      tile.mesh.visible = visible
      if (tile.beacons) tile.beacons.visible = visible
      if (!visible) for (const prop of tile.props) prop.visible = false
    }
  }

  /** 屋上設備だけを距離で切り替える（判定はタイルの最近点） */
  private applyRooftopVisibility(tile: LoadedTile): void {
    if (!this.hasView || tile.props.length === 0) return
    const d = Math.hypot(tile.cx - this.viewX, tile.cz - this.viewZ) - this.tileSize * 0.71
    // 表示中は遠くまで保持し、非表示からは近づいてから出す（境界の点滅防止）
    const visible = !this.lite && d < (tile.propsVisible ? ROOFTOP_HIDE_DIST : ROOFTOP_SHOW_DIST)
    tile.propsVisible = visible
    for (const prop of tile.props) prop.visible = visible
  }

  private urlFor(id: string): string {
    if (id.endsWith('@2')) return `${this.baseUrl}2/${id.slice(0, -2)}.bin`
    return `${this.baseUrl}/${id}.bin`
  }

  get loadedCount(): number {
    return this.loaded.size
  }

  /** 最終処理ダイアログ用: 直近の update で欲しかったのにまだ表示できていない層の数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  private async load(key: string): Promise<void> {
    // 二重取得の防止（無効化・再試行・update の競合でも1層につき1本だけ）
    if (this.disposed || this.loaded.has(key) || this.pending.has(key)) return
    const token = ++this.loadSeq
    this.pending.set(key, { stage: 'fetch', since: performance.now(), token })
    try {
      const res = await fetch(this.urlFor(key))
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buffer = await res.arrayBuffer()
      // 破棄後・世代が変わった後の返答は捨てる
      if (this.disposed || this.pending.get(key)?.token !== token) return
      if (this.worker) {
        this.pending.set(key, { stage: 'build', since: performance.now(), token })
        this.worker.postMessage({ key, buffer }, [buffer])
      } else {
        this.buildOnMain(key, buffer, token)
      }
    } catch (e) {
      if (this.pending.get(key)?.token === token) this.pending.delete(key)
      if (!this.disposed) this.recordFailure(key, 'タイルの読み込みに失敗', e)
    }
  }

  private buildOnMain(key: string, buffer: ArrayBuffer, token: number): void {
    this.pending.set(key, { stage: 'build', since: performance.now(), token })
    // 画面が固まらないよう、次の空き時間に1枚ずつ作る
    setTimeout(() => {
      if (this.disposed || this.pending.get(key)?.token !== token) return
      try {
        this.onBuilt(buildTile(key, buffer))
      } catch (e) {
        if (this.pending.get(key)?.token === token) this.pending.delete(key)
        this.recordFailure(key, '形状を作れませんでした', e)
      }
    }, 0)
  }

  /** Worker からの返答。タイル単位の失敗は Worker を無効化せず再試行に回す */
  private onWorkerReply(r: BuildingResponse): void {
    if (this.disposed) return
    if ('error' in r) {
      this.pending.delete(r.key)
      this.recordFailure(r.key, '形状を作れませんでした', r.error)
      return
    }
    this.onBuilt(r)
  }

  private onBuilt(r: BuildingResult): void {
    this.pending.delete(r.key)
    if (this.disposed || this.loaded.has(r.key)) return
    this.failed.delete(r.key)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(r.position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3, true))
    g.setAttribute('seed', new THREE.BufferAttribute(r.seed, 1))
    g.setAttribute('seed2', new THREE.BufferAttribute(r.seed2, 1))
    g.setIndex(new THREE.BufferAttribute(r.index, 1))
    g.computeBoundingSphere()
    // 建物の頂点は作った後に書き換えも読みもしないので、GPU に送ったら JS 側の配列を捨てる
    releaseAfterUpload(g)
    const mesh = new THREE.Mesh(g, this.fallbackMaterial ?? this.material)
    // LOD2 は位置が 2cm 単位の整数なので、倍率と原点で m に戻す
    mesh.scale.setScalar(r.scale)
    mesh.position.set(r.originX, 0, r.originZ)
    mesh.updateMatrix()
    mesh.matrixAutoUpdate = false
    mesh.castShadow = true
    // 隣の建物・街路樹・高架の影を壁で受ける（2026-12-16。影が無効な画質では何も起きない）
    mesh.receiveShadow = true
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
    // 低画質では屋上設備を生成しない（見えない物の行列・色バッファを持たない）
    const props = this.lite ? [] : this.buildRooftopProps(r.rooftops)
    for (const prop of props) this.root.add(prop)
    const [tx, tz] = r.key.replace(/(_h|@2)$/, '').split('_').map(Number)
    const tile: LoadedTile = {
      key: r.key, mesh, beacons, props, count: r.count,
      cx: (tx + 0.5) * this.tileSize, cz: (tz + 0.5) * this.tileSize,
      propsVisible: true,
    }
    this.loaded.set(r.key, tile)
    this.applyRooftopVisibility(tile)
    if (this.hasView && !inFrontRect(tile.cx, tile.cz, this.tileSize / 2, this.viewX, this.viewZ, this.front, 300)) {
      tile.mesh.visible = false
      if (tile.beacons) tile.beacons.visible = false
      for (const prop of tile.props) prop.visible = false
    }
    this.countIn(r.key, r.count)
  }

  /**
   * 屋上設備（機械室・室外機・給水タンク・換気筒・アンテナ・太陽光パネル・設備フェンス）を
   * 建物ごとに自動配置する。高層ビル群のシルエットの単調さを消すためのもの。
   * 位置は建物ごとの乱数から決める。rooftops の rad は「中心から壁までの最短距離」なので、
   * 設備の中心＋大きさが rad の内側に収まるよう配置し、屋上からはみ出させない。
   * 形状（箱・円筒・円錐・パネル）ごとに InstancedMesh を分けるので描画回数は最大4回。
   */
  private buildRooftopProps(rooftops: Float32Array): THREE.InstancedMesh[] {
    interface Bucket {
      geo: THREE.BufferGeometry
      mat: THREE.Material
      /** インスタンス行列の要素（16個/件）をそのまま並べたもの。
       * Matrix4/Color を件数分 clone しない（上限9,000件級・メインスレッド） */
      mats: number[]
      /** インスタンス色の要素（3個/件） */
      cols: number[]
    }
    const buckets: Bucket[] = [
      { geo: this.propGeo, mat: this.propMat, mats: [], cols: [] },
      { geo: this.propCylGeo, mat: this.propMetalMat, mats: [], cols: [] },
      { geo: this.propConeGeo, mat: this.propMetalMat, mats: [], cols: [] },
      { geo: this.propGeo, mat: this.propSolarMat, mats: [], cols: [] },
    ]
    const [boxes, cyls, cones, panels] = buckets
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    let propCount = 0
    const put = (
      b: Bucket, x: number, y: number, z: number, yaw: number,
      sx: number, sy: number, sz: number, col: THREE.Color, tiltX = 0,
    ) => {
      e.set(tiltX, yaw, 0, 'YXZ')
      q.setFromEuler(e)
      pos.set(x, y, z)
      scl.set(sx, sy, sz)
      propCount++
      const el = m.compose(pos, q, scl).elements
      for (let i = 0; i < 16; i++) b.mats.push(el[i])
      b.cols.push(col.r, col.g, col.b)
    }
    const col = new THREE.Color()
    const gray = (v: number, warm = 0) => col.setRGB(v + warm, v, v - warm * 0.6)
    const rnd = (seed: number, i: number) => {
      const h = Math.imul(Math.floor(seed * 1e6) ^ Math.imul(i + 1, 2654435761), 1274126177) >>> 0
      return (h % 10007) / 10007
    }
    // 中心から rad の内側に収まるよう、オフセットを丸める
    const clampOff = (v: number, room: number) => Math.max(-room, Math.min(room, v))

    for (let b = 0; b + 4 < rooftops.length; b += 5) {
      const cx = rooftops[b]
      const h = rooftops[b + 1]
      const cz = rooftops[b + 2]
      const seed = rooftops[b + 3]
      const rad = rooftops[b + 4]
      if (rad < 1.6) continue
      const roofY = h + (this.terrain?.sample(cx, cz) ?? 0) - 0.3
      const yaw = rnd(seed, 0) * Math.PI
      const cosY = Math.cos(yaw)
      const sinY = Math.sin(yaw)
      // 建物の向きに合わせたローカル座標 → ワールド座標
      const at = (lx: number, lz: number): [number, number] => [
        cx + lx * cosY + lz * sinY,
        cz - lx * sinY + lz * cosY,
      ]

      // 機械室（大きめの箱＋屋根スラブ＋扉＋ガラリ。足元が広い建物だけ）
      if (rad > 4.2) {
        const w = Math.min(3 + rnd(seed, 1) * 5, rad * 1.05)
        const d = Math.min(2.5 + rnd(seed, 2) * 4, rad * 0.9)
        const ph = 2.2 + rnd(seed, 3) * 1.5
        const lx = clampOff((rnd(seed, 4) - 0.5) * rad * 0.7, Math.max(0, rad - w / 2 - 0.4))
        const lz = clampOff((rnd(seed, 5) - 0.5) * rad * 0.7, Math.max(0, rad - d / 2 - 0.4))
        const [x, z] = at(lx, lz)
        put(boxes, x, roofY, z, yaw, w, ph, d, gray(0.4 + rnd(seed, 6) * 0.2, (rnd(seed, 7) - 0.5) * 0.07))
        put(boxes, x, roofY + ph, z, yaw, w + 0.35, 0.18, d + 0.35, gray(0.34 + rnd(seed, 8) * 0.12))
        // 扉（側面の暗い板）と換気ガラリ
        const [dx, dz] = at(lx + w * 0.22, lz + d / 2 + 0.04)
        put(boxes, dx, roofY, dz, yaw, 0.9, 1.9, 0.08, gray(0.16))
        const [vx, vz] = at(lx - w * 0.25, lz + d / 2 + 0.04)
        put(boxes, vx, roofY + ph * 0.45, vz, yaw, 1.1, 0.8, 0.08, gray(0.22))
        // 機械室から伸びるダクト
        if (rnd(seed, 9) > 0.45) {
          const [ux, uz] = at(lx, lz - d / 2 - 1.1)
          put(boxes, ux, roofY + 0.25, uz, yaw, 0.7, 0.55, 2.2, gray(0.52))
        }
      }
      // 塔屋（階段室・エレベーター機械室。機械室より背が高い）
      if (rad > 6 && rnd(seed, 12) > 0.4) {
        const w = 2.2 + rnd(seed, 13) * 1.6
        const d = 2 + rnd(seed, 14) * 1.4
        const ph = 2.8 + rnd(seed, 15) * 1.4
        const lx = clampOff((rnd(seed, 16) - 0.5) * rad, Math.max(0, rad - w / 2 - 0.4))
        const lz = clampOff((rnd(seed, 17) - 0.5) * rad, Math.max(0, rad - d / 2 - 0.4))
        const [x, z] = at(lx, lz)
        put(boxes, x, roofY, z, yaw, w, ph, d, gray(0.44 + rnd(seed, 18) * 0.16, 0.02))
        put(boxes, x, roofY + ph, z, yaw, w + 0.3, 0.16, d + 0.3, gray(0.36))
      }
      // 給水タンク（円筒＋円錐屋根。半分は脚の上に載る）
      if (rad > 3.6 && rnd(seed, 20) > 0.52) {
        const tr = Math.min(1 + rnd(seed, 21) * 1.1, rad * 0.34)
        const th = 1.7 + rnd(seed, 22) * 1.3
        const lx = clampOff((rnd(seed, 23) - 0.5) * rad * 0.9, Math.max(0, rad - tr - 0.5))
        const lz = clampOff((rnd(seed, 24) - 0.5) * rad * 0.9, Math.max(0, rad - tr - 0.5))
        const [x, z] = at(lx, lz)
        const onLegs = rnd(seed, 25) > 0.5
        const baseY = roofY + (onLegs ? 1.5 : 0.25)
        if (onLegs) {
          for (const [ox, oz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]] as const) {
            put(boxes, x + ox * tr, roofY, z + oz * tr, yaw, 0.14, 1.5, 0.14, gray(0.3))
          }
          put(boxes, x, roofY + 1.42, z, yaw, tr * 1.7, 0.12, tr * 1.7, gray(0.34))
        }
        const tankCol = rnd(seed, 26) > 0.6
          ? col.setRGB(0.55, 0.62, 0.68)
          : gray(0.58 + rnd(seed, 27) * 0.18)
        put(cyls, x, baseY, z, yaw, tr * 2, th, tr * 2, tankCol)
        // 胴の帯（継ぎ目）と円錐屋根
        put(cyls, x, baseY + th * 0.55, z, yaw, tr * 2.04, 0.1, tr * 2.04, gray(0.4))
        put(cones, x, baseY + th, z, yaw, tr * 2.15, 0.55 + tr * 0.25, tr * 2.15, gray(0.42))
      }
      // 室外機（列に並ぶことが多い。天面のファン付き。
      // インスタンス上限を超えたら小物から省略し、機械室等の大きな形を残す）
      const acCount = propCount > ROOFTOP_PROP_BUDGET ? 0 : Math.min(6, 1 + Math.floor(rad / 2.2) + Math.floor(rnd(seed, 30) * 3))
      const acYaw = yaw + (rnd(seed, 31) > 0.5 ? 0 : Math.PI / 2)
      const rowX = clampOff((rnd(seed, 32) - 0.5) * rad * 0.6, Math.max(0, rad - 2.2))
      const rowZ = clampOff((rnd(seed, 33) - 0.5) * rad * 0.6, Math.max(0, rad - 2.2))
      for (let i = 0; i < acCount; i++) {
        const along = (i - (acCount - 1) / 2) * (1.35 + rnd(seed, 34) * 0.5)
        const jitterA = (rnd(seed, 40 + i) - 0.5) * 0.5
        const lx = clampOff(rowX + along * Math.cos(acYaw - yaw) + jitterA, Math.max(0, rad - 1.1))
        const lz = clampOff(rowZ - along * Math.sin(acYaw - yaw) + (rnd(seed, 50 + i) - 0.5) * 0.5, Math.max(0, rad - 1.1))
        const [x, z] = at(lx, lz)
        const aw = 0.9 + rnd(seed, 60 + i) * 1.1
        const ah = 0.7 + rnd(seed, 70 + i) * 0.7
        const ad = 0.7 + rnd(seed, 80 + i) * 0.7
        const rusty = rnd(seed, 90 + i) > 0.82
        put(boxes, x, roofY, z, acYaw, aw, ah, ad,
          rusty ? col.setRGB(0.52, 0.4, 0.32) : gray(0.52 + rnd(seed, 100 + i) * 0.22, 0.015))
        if (aw > 1.25) {
          put(cyls, x, roofY + ah, z, acYaw, Math.min(aw, ad) * 0.72, 0.07, Math.min(aw, ad) * 0.72, gray(0.2))
        }
      }
      // 換気筒（細い円筒＋傘）
      const ventCount = propCount > ROOFTOP_PROP_BUDGET ? 0 : rad > 5 ? 1 + Math.floor(rnd(seed, 110) * 3) : 1
      for (let i = 0; i < ventCount; i++) {
        const lx = clampOff((rnd(seed, 120 + i) - 0.5) * rad * 1.1, Math.max(0, rad - 0.7))
        const lz = clampOff((rnd(seed, 130 + i) - 0.5) * rad * 1.1, Math.max(0, rad - 0.7))
        const [x, z] = at(lx, lz)
        const vh = 0.8 + rnd(seed, 140 + i) * 1.1
        const vr = 0.22 + rnd(seed, 150 + i) * 0.22
        put(cyls, x, roofY, z, yaw, vr * 2, vh, vr * 2, gray(0.5 + rnd(seed, 160 + i) * 0.15))
        put(cones, x, roofY + vh, z, yaw, vr * 2.7, 0.3, vr * 2.7, gray(0.4))
      }
      // アンテナ（高い建物。マスト＋横棒）
      if ((h > 32 || (rad > 7 && rnd(seed, 170) > 0.6)) && rad > 3) {
        const lx = clampOff((rnd(seed, 171) - 0.5) * rad * 0.7, Math.max(0, rad - 1.2))
        const lz = clampOff((rnd(seed, 172) - 0.5) * rad * 0.7, Math.max(0, rad - 1.2))
        const [x, z] = at(lx, lz)
        const mh = 3.5 + rnd(seed, 173) * 5
        put(cyls, x, roofY, z, yaw, 0.14, mh, 0.14, gray(0.36))
        const bars = 2 + Math.floor(rnd(seed, 174) * 2)
        for (let i = 0; i < bars; i++) {
          put(boxes, x, roofY + mh * (0.62 + i * 0.16), z, yaw + i * 0.7,
            1.5 - i * 0.3, 0.07, 0.07, gray(0.4))
        }
        put(boxes, x, roofY, z, yaw, 0.7, 0.5, 0.5, gray(0.45))
      }
      // 太陽光パネル（傾けた板の列。広い屋上だけ）
      if (rad > 6.5 && rnd(seed, 180) > 0.62) {
        const colsN = 3
        const rowsN = 2
        const cxL = clampOff((rnd(seed, 181) - 0.5) * rad * 0.4, Math.max(0, rad - 3.4))
        const czL = clampOff((rnd(seed, 182) - 0.5) * rad * 0.4, Math.max(0, rad - 2.2))
        for (let rI = 0; rI < rowsN; rI++) {
          for (let cI = 0; cI < colsN; cI++) {
            const lx = cxL + (cI - (colsN - 1) / 2) * 1.85
            const lz = czL + (rI - (rowsN - 1) / 2) * 1.7
            const [x, z] = at(lx, lz)
            put(panels, x, roofY + 0.32, z, yaw, 1.7, 0.07, 1.15,
              col.setRGB(0.1 + rnd(seed, 190 + rI * 3 + cI) * 0.05, 0.14, 0.3), -0.42)
            put(boxes, x, roofY, z, yaw, 1.4, 0.3, 0.12, gray(0.4))
          }
        }
      }
      // 設備フェンス（機械まわりの囲い。支柱＋上下のレール）
      if (rad > 7.5 && rnd(seed, 200) > 0.55 && propCount <= ROOFTOP_PROP_BUDGET) {
        const hw = Math.min(rad * 0.52, 5.5)
        const hd = Math.min(rad * 0.42, 4.5)
        const fx = clampOff((rnd(seed, 201) - 0.5) * rad * 0.3, Math.max(0, rad - hw - 0.3))
        const fz = clampOff((rnd(seed, 202) - 0.5) * rad * 0.3, Math.max(0, rad - hd - 0.3))
        const fenceCol = gray(0.46)
        const post = (lx: number, lz: number) => {
          const [x, z] = at(fx + lx, fz + lz)
          put(boxes, x, roofY, z, yaw, 0.07, 1.15, 0.07, fenceCol)
        }
        const nx = Math.max(2, Math.round(hw))
        const nz = Math.max(2, Math.round(hd))
        for (let i = 0; i <= nx; i++) {
          const lx = -hw + (2 * hw * i) / nx
          post(lx, -hd)
          post(lx, hd)
        }
        for (let i = 1; i < nz; i++) {
          const lz = -hd + (2 * hd * i) / nz
          post(-hw, lz)
          post(hw, lz)
        }
        for (const railY of [0.55, 1.12]) {
          for (const sgn of [-1, 1]) {
            const [x1, z1] = at(fx, fz + sgn * hd)
            put(boxes, x1, roofY + railY, z1, yaw, hw * 2, 0.05, 0.05, fenceCol)
            const [x2, z2] = at(fx + sgn * hw, fz)
            put(boxes, x2, roofY + railY, z2, yaw, 0.05, 0.05, hd * 2, fenceCol)
          }
        }
      }
    }
    const out: THREE.InstancedMesh[] = []
    for (const b of buckets) {
      if (b.mats.length === 0) continue
      const mesh = new THREE.InstancedMesh(b.geo, b.mat, b.mats.length / 16)
      ;(mesh.instanceMatrix.array as Float32Array).set(b.mats)
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(b.cols), 3)
      // 屋上の設備の影は屋根の上にしか落ちず、街路からはほぼ見えないので落とさない
      // （タイルごとに最大4回の影描画を省く。建物本体の影は従来どおり）
      mesh.castShadow = false
      mesh.computeBoundingSphere()
      out.push(mesh)
    }
    return out
  }

  private unload(t: LoadedTile): void {
    this.root.remove(t.mesh)
    t.mesh.geometry.dispose()
    if (t.beacons) {
      this.root.remove(t.beacons)
      t.beacons.dispose()
    }
    for (const prop of t.props) {
      this.root.remove(prop)
      prop.dispose()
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
    // 先に印を付けて、進行中の取得・タイマー・Worker の返答を全て捨てる
    this.disposed = true
    this.pending.clear()
    this.failed.clear()
    this.pendingWorkCount = 0
    this.worker?.terminate()
    this.worker = null
    for (const t of [...this.loaded.values()]) this.unload(t)
    this.cityLandmarks.dispose()
    this.beacon.dispose()
    this.beaconGeo.dispose()
    this.propGeo.dispose()
    this.propCylGeo.dispose()
    this.propConeGeo.dispose()
    this.propMat.dispose()
    this.propMetalMat.dispose()
    this.propSolarMat.dispose()
    this.depthMaterial.dispose()
    this.material.dispose()
    this.fallbackMaterial?.dispose()
  }

  /**
   * 航空障害灯の点滅。位相と色は棟ごとの位置・高さでシェーダーが決める
   * （cityBeacon.ts）。夜の度合いは建物シェーダーの windowGlow
   * （昼0.25〜夜1.0）から取るので、昼夜切り替えと自動でそろう。
   */
  tick(time: number): void {
    const glow = (this.material.uniforms.windowGlow?.value as number | undefined) ?? 1
    const night = Math.min(1, Math.max(0, (glow - 0.25) / 0.75))
    this.beacon.update(time, night)
    this.cityLandmarks.tick(time, night)
  }
}
