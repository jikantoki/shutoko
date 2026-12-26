/**
 * 建物（PLATEAU の豆腐）を、車の周りのタイルだけ読み込んで表示する。
 * 遠くなったタイルは捨ててメモリを空ける。
 *
 * 表示できない環境への備え:
 *   - Web Worker が起動しない・返事がない → 形状づくりをメインの処理に切り替える
 *   - ビル用のシェーダーがその GPU で動かない → 単色のマテリアルに切り替える
 *   どちらもブラウザのコンソールに理由を出す
 *
 * 読み込みは完了駆動パイプライン（2026-12-24）:
 *   取得待ち → fetch → 受信済み待ち → Worker群で形状づくり →
 *   メイン反映待ち → Scene登録
 * 各段階の完了・失敗・キャンセルで即座に次の仕事を補充し、次の
 * update（巡回）や描画フレームを待たない。並列数と保持量の判定は
 * buildingPipeline/scheduler.ts、詳細は docs/r2-muse-building-pipeline.md。
 */
import * as THREE from 'three'
import { releaseAfterUpload } from './gpuOnly.ts'
import {
  applyTerrainDisplacement,
  createBuildingMaterial,
  setBuildingEdgeFade,
} from './buildingMaterial.ts'
import type { Terrain } from './Terrain.ts'
import { buildTile, type BuildingResponse, type BuildingResult } from './buildingGeometry.ts'
import { inFrontRect, type FrontDir } from './frontFilter.ts'
import { createCityBeaconMaterial } from './cityBeacon.ts'
import {
  FACADE_RELIEF_FADE_START,
  FACADE_RELIEF_HIDE_DIST,
  FACADE_RELIEF_MAX_DIST,
  FACADE_RELIEF_SHOW_DIST,
  facadeReliefQualityOk,
  generateFacadeRelief,
  generateOpeningRelief,
  OPENING_RELIEF_FADE_START,
  OPENING_RELIEF_MAX_DIST,
  parseFacadeSegments,
} from './facadeRelief.ts'
import { CityLandmarks } from './cityLandmarks.ts'
import {
  AdaptiveBuildingConcurrency,
  buildingPriorityScore,
  buildingResultBytes,
  type BuildingPipelineLimits,
} from './buildingPipeline/scheduler.ts'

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
  /** ファサードレリーフ（G5。LOD2層だけ。箱と室外機ファンの円盤） */
  relief: THREE.InstancedMesh[]
  /** レリーフの表示状態（400m境界のヒステリシス） */
  reliefVisible: boolean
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
  stage: 'fetch' | 'build' | 'apply'
  /** stage に入った時刻（滞留判定は build のときだけ使う） */
  since: number
  /** 世代番号。破棄・無効化後に届いた古い返答を捨てるため */
  token: number
}

/** 直近 update で欲しい層（優先度計算に必要な分だけ持つ） */
interface DesiredTile {
  id: string
  distance: number
  cx: number
  cz: number
  layerRank: number
  lod2: boolean
  firstSeenAt: number
}

type BuildingJobStage = 'fetch' | 'fetched' | 'build' | 'apply'

interface BuildingJob {
  id: string
  token: number
  stage: BuildingJobStage
  stageSince: number
  fetchStartedAt: number
  abort: AbortController | null
  buffer: ArrayBuffer | null
  bufferBytes: number
  result: BuildingResult | null
  resultBytes: number
  workerId: number | null
  buildDeadline: number
  cancelled: boolean
}

interface BuildingWorkerEntry {
  id: number
  worker: Worker
  busy: Set<string>
}

/** pendingWork の内訳（最終処理の診断・統合担当向け。読み取り専用） */
export interface BuildingPendingBreakdown {
  total: number
  desired: number
  loadedDesired: number
  queued: number
  retryWaiting: number
  fetching: number
  fetched: number
  building: number
  applying: number
}

/** パイプラインの計測値（診断用。表示・判定には使わない） */
export interface BuildingPipelineStats extends BuildingPendingBreakdown {
  limits: BuildingPipelineLimits | null
  workers: number
  /** 表示中タイル層の総数（長時間走行で有界かの確認用） */
  loadedTiles: number
  /** うち欲しい集合の外で保持ヒステリシスにより残っている層数 */
  retainedTiles: number
  /** 取得中〜反映待ちの仕事の総数（欲しい集合の外の保持分も含む） */
  activeJobs: number
  fetchedBytes: number
  applyBytes: number
  maxQueued: number
  maxFetchedBytes: number
  maxApplyBytes: number
  fetchStarted: number
  fetchCompleted: number
  buildCompleted: number
  applied: number
  failures: number
  cancelled: number
  staleDropped: number
  duplicateSuppressed: number
  requeuedAfterWorkerDisable: number
  fetchMsAvg: number | null
  buildMsAvg: number | null
  applyMsAvg: number | null
  fetchMsMax: number
  buildMsMax: number
  applyMsMax: number
  firstDesiredAt: number | null
  firstLoadedAt: number | null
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
  /** 直近 update で欲しい層。完了駆動の補充はこの集合を基準にする */
  private desired = new Map<string, DesiredTile>()
  /** 取得中〜反映待ちの仕事（1層につき1本だけ。重複要求はここで統合） */
  private jobs = new Map<string, BuildingJob>()
  private workers: BuildingWorkerEntry[] = []
  private workerSeq = 0
  private workerDisabled = false
  private concurrency = new AdaptiveBuildingConcurrency()
  private limits: BuildingPipelineLimits | null = null
  private pumping = false
  private pumpAgain = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null
  private applyTimer: ReturnType<typeof setTimeout> | null = null
  private applyBurstStartedAt = 0
  private applyBurstMs = 0
  private lastApplyEndedAt = -Infinity
  private viewRadius = 0
  private viewLod2Radius = 0
  private lastViewAt = 0
  private speedMps = 0
  private velocityX = 0
  private velocityZ = 0
  private lastTickAt = 0
  private frameMsEma: number | null = null
  private fetchMsEma: number | null = null
  private buildMsEma: number | null = null
  private applyMsEma: number | null = null
  private averageTileBytes: number | null = null
  /** 統合担当が memoryGuard の逼迫度を渡す場合の外部入力（0〜2、未接続ならnull） */
  private externalMemoryPressure: number | null = null
  private stats = {
    maxQueued: 0, maxFetchedBytes: 0, maxApplyBytes: 0,
    fetchStarted: 0, fetchCompleted: 0, buildCompleted: 0, applied: 0,
    failures: 0, cancelled: 0, staleDropped: 0, duplicateSuppressed: 0,
    requeuedAfterWorkerDisable: 0,
    fetchMsMax: 0, buildMsMax: 0, applyMsMax: 0,
    firstDesiredAt: null as number | null,
    firstLoadedAt: null as number | null,
  }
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
  /**
   * ファサードレリーフ（G5）の統合側ゲート。既定は有効で、内部の
   * 画質判定（lod2Radius が中画質の400m超＝高画質以上）でも止まる。
   * 統合側は画質確定時に setFacadeReliefEnabled(detailRadius >= 1400)
   * のように明示すると、中画質では生成自体も省ける。
   */
  private facadeReliefEnabled = true
  private reliefMat: THREE.MeshStandardMaterial | null = null
  private reliefFanMat: THREE.MeshStandardMaterial | null = null
  /** 開口レリーフ（K11）用。G5 より近い240mでフェードする共有マテリアル */
  private openingMat: THREE.MeshStandardMaterial | null = null
  private openingGlowMat: THREE.MeshBasicMaterial | null = null
  /** 距離フェード用（330〜400mで画面ドア方式に薄れる） */
  private reliefUniforms = { uReliefView: { value: new THREE.Vector2() } }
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
    // Worker はまず1本だけ作り、取得済みキューが伸びたときに
    // 端末容量の範囲で遅延追加する（起動直後のメモリ・CPUを抑える）
    if (!this.createWorker()) {
      this.workerDisabled = true
      this.problem = 'Worker が使えないため簡易モード'
    }
  }

  /** 形状づくり Worker を1本追加する。追加失敗時は既存Workerを止めない */
  private createWorker(): boolean {
    if (this.disposed || this.workerDisabled) return false
    try {
      const worker = new Worker(new URL('./buildingWorker.ts', import.meta.url), { type: 'module' })
      const entry: BuildingWorkerEntry = { id: ++this.workerSeq, worker, busy: new Set() }
      worker.onmessage = (ev: MessageEvent<BuildingResponse>) => this.onWorkerReply(entry.id, ev.data)
      worker.onerror = (e) => this.disableWorker(`Worker のエラー: ${e.message || '読み込めません'}`)
      worker.onmessageerror = () => this.disableWorker('Worker から受け取れません')
      this.workers.push(entry)
      return true
    } catch (e) {
      if (this.workers.length === 0) {
        console.warn(`[建物] Worker を起動できません: ${String(e)} → メインの処理で建物を作ります（少しカクつくことがあります）`)
      }
      return false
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
   * 低画質の軽量シェーダーに切り替える（インテリア等の計算を外し、屋上設備とファサードレリーフも描かない）。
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
        // レリーフも低画質では生成しない約束なので、既存分も捨てる
        for (const mesh of tile.relief) {
          this.root.remove(mesh)
          mesh.dispose()
        }
        tile.relief = []
        tile.reliefVisible = false
      } else {
        this.applyRooftopVisibility(tile)
        this.applyReliefVisibility(tile)
      }
    }
    // lite では並列数・Worker本数・反映予算が変わるため即座に再評価する
    this.pump()
  }

  /**
   * メモリ逼迫度を外部から渡す任意API（統合担当向け）。
   * memoryGuard の pressure（1=予算ちょうど）をそのまま渡せる。
   * 未接続でも performance.memory / deviceMemory で判定する。
   */
  /**
   * ファサードレリーフ（G5）の明示ゲート（統合担当向け）。
   * 画質「高」以上で true にする想定（例: detailRadius >= 1400）。
   * false の間は表示せず、タイル生成時も作らない（メモリを省く）。
   * 既に生成済みの分は保持するので、true に戻せばすぐ表示される。
   * 内部判定（lod2Radius・lite・400m距離）はこのゲートと併せて効く。
   */
  setFacadeReliefEnabled(on: boolean): void {
    if (this.facadeReliefEnabled === on) return
    this.facadeReliefEnabled = on
    for (const tile of this.loaded.values()) this.applyReliefVisibility(tile)
  }

  /** 表示中タイルのレリーフ部品数（診断用） */
  get facadeReliefCount(): number {
    let n = 0
    for (const tile of this.loaded.values()) {
      for (const mesh of tile.relief) n += mesh.count
    }
    return n
  }

  setMemoryPressure(pressure: number | null): void {
    this.externalMemoryPressure =
      pressure === null || !Number.isFinite(pressure)
        ? null
        : Math.max(0, Math.min(2, pressure))
    this.pump()
  }

  /** Worker が使えないので、メインの処理で形状を作るように切り替える */
  private disableWorker(reason: string): void {
    if (this.disposed || this.workerDisabled) return
    this.workerDisabled = true
    console.warn(`[建物] ${reason} → メインの処理で建物を作ります（少しカクつくことがあります）`)
    this.problem = 'Worker が使えないため簡易モード'
    for (const entry of this.workers) entry.worker.terminate()
    this.workers = []
    // Worker へ送ったタイルは buffer が転送済みで手元に無いため取り直す
    // （失敗に備えたコピーを保持するとタイル分メモリが倍になるため保持しない）。
    // 取得中・受信済み・反映待ちのタイルはそのまま続ける（二重取得しない）。
    // 取り直しは失敗ではないので再試行間隔は置かず、優先キューへ戻す。
    for (const job of [...this.jobs.values()]) {
      if (job.stage !== 'build' || job.workerId === null) continue
      this.jobs.delete(job.id)
      this.pending.delete(job.id)
      this.stats.requeuedAfterWorkerDisable++
    }
    this.pump()
  }

  /** 失敗を記録して再試行間隔を置く（残件 pendingWork からは除外しない） */
  private recordFailure(key: string, what: string, e: unknown): void {
    const attempts = (this.failed.get(key)?.attempts ?? 0) + 1
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1))
    this.failed.set(key, { attempts, retryAt: performance.now() + wait })
    this.stats.failures++
    this.scheduleRetry()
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
    const now = performance.now()
    // 速度は update 位置の差から推定する（公開APIを変えずに進行方向優先へ使う）。
    // ジャンプ直後は速度として扱わない。
    if (this.hasView && this.lastViewAt > 0) {
      const dt = (now - this.lastViewAt) / 1000
      const dx = x - this.viewX
      const dz = z - this.viewZ
      const dist = Math.hypot(dx, dz)
      if (dt >= 0.05 && dt <= 2 && dist <= 1000) {
        const vx = dx / dt
        const vz = dz / dt
        const a = 0.45
        this.velocityX += (vx - this.velocityX) * a
        this.velocityZ += (vz - this.velocityZ) * a
        this.speedMps = Math.hypot(this.velocityX, this.velocityZ)
      } else if (dist > 1000) {
        this.velocityX = 0
        this.velocityZ = 0
        this.speedMps = 0
      }
    }
    this.viewX = x
    this.viewZ = z
    this.reliefUniforms.uReliefView.value.set(x, z)
    if (radius !== this.viewRadius) {
      // 遠端フェード（霧色への溶け込み）を描画半径に合わせる
      setBuildingEdgeFade(this.material, radius)
    }
    this.viewRadius = radius
    this.viewLod2Radius = lod2Radius
    this.lastViewAt = now
    this.hasView = true
    const ts = this.tileSize
    const half = ts * 0.71
    // Worker へ送ってから返事がないまま時間が過ぎたら、Worker は使えないとみなす
    // （取得中・受信済み待ちは数えない。Worker内待ちの分は期限を延ばしてある）
    this.checkWorkerWatchdog(now)
    this.front = front ?? null
    this.cityLandmarks.update(x, z)
    const want = new Map<string, DesiredTile>()
    // 保持ヒステリシス込みでも届かないタイルは距離計算の前に落とす（index 全走査の軽量化）
    const limit = radius + 200 + half
    for (const t of this.index) {
      const cx = (t.x + 0.5) * ts
      const cz = (t.z + 0.5) * ts
      const dx = cx - x
      const dz = cz - z
      if (dx > limit || dx < -limit || dz > limit || dz < -limit) continue
      const d = Math.hypot(dx, dz) - half
      const key = `${t.x}_${t.z}`
      // 読み込み・保持は全方向（前方判定は描画スキップだけ。振り向くたびに
      // 読み込み・破棄を繰り返さない）。破棄には+200mのヒステリシスを持たせる
      const retained = this.loaded.has(key) || this.loaded.has(`${key}@2`) || this.loaded.has(`${key}_h`)
      if (d >= radius + (retained ? 200 : 0)) continue
      const add = (id: string, layerRank: number, lod2: boolean) => {
        const prev = this.desired.get(id)
        want.set(id, {
          id, distance: d, cx, cz, layerRank, lod2,
          firstSeenAt: prev?.firstSeenAt ?? now,
        })
      }
      add(key, 0, false)
      if (t.lod2) {
        // 境目で行ったり来たりしないよう、今 LOD2 なら少し遠くまで LOD2 のまま
        const near = lod2Radius > 0 && d < lod2Radius + (this.loaded.has(`${key}@2`) ? 100 : 0)
        add(near ? `${key}@2` : `${key}_h`, 1, near)
      }
    }
    this.desired = want
    for (const id of want.keys()) if (this.jobs.has(id)) this.stats.duplicateSuppressed++
    if (want.size > 0 && this.stats.firstDesiredAt === null) this.stats.firstDesiredAt = now
    this.cancelObsoleteJobs(radius)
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
    this.refreshPendingWork()
    // 遠いタイルの屋上設備は消す（建物本体はそのまま。影も一緒に外れる）
    for (const tile of this.loaded.values()) {
      this.applyRooftopVisibility(tile)
      this.applyReliefVisibility(tile)
      // 前方優先（低画質）は描画スキップだけ。タイル自体はメモリに保持する
      let visible = inFrontRect(tile.cx, tile.cz, this.tileSize / 2, x, z, this.front, lod2Radius > 0 ? 450 : 300)
      // 保持ヒステリシスで残っているタイルでも、遠端フェードの終端より
      // 遠ければ建物は霧色そのもので見えない。描画命令と三角形を
      // 無駄にしないよう描画自体を止める（戻れば update で再表示。
      // 単色フォールバック時はフェードが無いので従来どおり描く）
      if (visible && !this.fallbackMaterial) {
        const nearest = Math.hypot(tile.cx - x, tile.cz - z) - this.tileSize * 0.71
        if (nearest > radius) visible = false
      }
      tile.mesh.visible = visible
      if (tile.beacons) tile.beacons.visible = visible
      if (!visible) {
        for (const prop of tile.props) prop.visible = false
        for (const mesh of tile.relief) mesh.visible = false
      }
    }
    // update は「欲しい集合の更新」だけが役割。実際の補充は pump が行い、
    // 以後は各段階の完了イベントが pump を呼ぶため巡回を待たない。
    this.pump()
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

  /**
   * ファサードレリーフだけを距離・画質で切り替える（判定はタイルの
   * 最近点）。部品ごとの400m境界はシェーダーの距離フェードが担うので、
   * ここではタイル最近点が400m未満のタイルだけ描く。
   */
  private applyReliefVisibility(tile: LoadedTile): void {
    if (tile.relief.length === 0) return
    const d = Math.hypot(tile.cx - this.viewX, tile.cz - this.viewZ) - this.tileSize * 0.71
    const visible =
      this.hasView &&
      this.facadeReliefEnabled &&
      facadeReliefQualityOk(this.viewLod2Radius, this.lite) &&
      d < (tile.reliefVisible ? FACADE_RELIEF_HIDE_DIST : FACADE_RELIEF_SHOW_DIST)
    tile.reliefVisible = visible
    for (const mesh of tile.relief) mesh.visible = visible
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

  /** pendingWork の段階別内訳（合計は pendingWork と一致する） */
  get pendingWorkBreakdown(): BuildingPendingBreakdown {
    const now = performance.now()
    let loadedDesired = 0
    let queued = 0
    let retryWaiting = 0
    for (const id of this.desired.keys()) {
      if (this.loaded.has(id)) loadedDesired++
      else if (!this.jobs.has(id)) {
        queued++
        const fail = this.failed.get(id)
        if (fail && now < fail.retryAt) retryWaiting++
      }
    }
    let fetching = 0
    let fetched = 0
    let building = 0
    let applying = 0
    for (const job of this.jobs.values()) {
      if (!this.desired.has(job.id) || this.loaded.has(job.id)) continue
      if (job.stage === 'fetch') fetching++
      else if (job.stage === 'fetched') fetched++
      else if (job.stage === 'build') building++
      else applying++
    }
    return {
      total: this.pendingWorkCount,
      desired: this.desired.size,
      loadedDesired,
      queued,
      retryWaiting,
      fetching,
      fetched,
      building,
      applying,
    }
  }

  /** パイプライン診断値のコピー（統合担当・最終処理診断向け） */
  get pipelineStats(): BuildingPipelineStats {
    let fetchedBytes = 0
    let applyBytes = 0
    for (const job of this.jobs.values()) {
      if (job.stage === 'fetched') fetchedBytes += job.bufferBytes
      if (job.stage === 'apply') applyBytes += job.resultBytes
    }
    let retainedTiles = 0
    for (const id of this.loaded.keys()) if (!this.desired.has(id)) retainedTiles++
    return {
      ...this.pendingWorkBreakdown,
      limits: this.limits ? { ...this.limits } : null,
      workers: this.workers.length,
      loadedTiles: this.loaded.size,
      retainedTiles,
      activeJobs: this.jobs.size,
      fetchedBytes,
      applyBytes,
      maxQueued: this.stats.maxQueued,
      maxFetchedBytes: this.stats.maxFetchedBytes,
      maxApplyBytes: this.stats.maxApplyBytes,
      fetchStarted: this.stats.fetchStarted,
      fetchCompleted: this.stats.fetchCompleted,
      buildCompleted: this.stats.buildCompleted,
      applied: this.stats.applied,
      failures: this.stats.failures,
      cancelled: this.stats.cancelled,
      staleDropped: this.stats.staleDropped,
      duplicateSuppressed: this.stats.duplicateSuppressed,
      requeuedAfterWorkerDisable: this.stats.requeuedAfterWorkerDisable,
      fetchMsAvg: this.fetchMsEma,
      buildMsAvg: this.buildMsEma,
      applyMsAvg: this.applyMsEma,
      fetchMsMax: this.stats.fetchMsMax,
      buildMsMax: this.stats.buildMsMax,
      applyMsMax: this.stats.applyMsMax,
      firstDesiredAt: this.stats.firstDesiredAt,
      firstLoadedAt: this.stats.firstLoadedAt,
    }
  }

  private refreshPendingWork(): void {
    let work = 0
    for (const id of this.desired.keys()) if (!this.loaded.has(id)) work++
    this.pendingWorkCount = work
  }

  private stageCounts(): {
    queued: number; activeFetch: number; fetchedCount: number; fetchedBytes: number
    buildInFlight: number; applyCount: number; applyBytes: number
  } {
    let queued = 0
    for (const id of this.desired.keys()) {
      if (!this.loaded.has(id) && !this.jobs.has(id)) queued++
    }
    let activeFetch = 0
    let fetchedCount = 0
    let fetchedBytes = 0
    let buildInFlight = 0
    let applyCount = 0
    let applyBytes = 0
    for (const job of this.jobs.values()) {
      if (job.stage === 'fetch') activeFetch++
      else if (job.stage === 'fetched') { fetchedCount++; fetchedBytes += job.bufferBytes }
      else if (job.stage === 'build') buildInFlight++
      else { applyCount++; applyBytes += job.resultBytes }
    }
    this.stats.maxQueued = Math.max(this.stats.maxQueued, queued)
    this.stats.maxFetchedBytes = Math.max(this.stats.maxFetchedBytes, fetchedBytes)
    this.stats.maxApplyBytes = Math.max(this.stats.maxApplyBytes, applyBytes)
    return { queued, activeFetch, fetchedCount, fetchedBytes, buildInFlight, applyCount, applyBytes }
  }

  private priorityOf(d: DesiredTile, now: number): number {
    const dx = d.cx - this.viewX
    const dz = d.cz - this.viewZ
    const centerDist = Math.hypot(dx, dz)
    let alignment = 0
    const front = this.front ?? (this.speedMps > 1
      ? { x: this.velocityX / this.speedMps, z: this.velocityZ / this.speedMps }
      : null)
    if (front && centerDist > 1) {
      const fl = Math.hypot(front.x, front.z) || 1
      alignment = (dx * front.x + dz * front.z) / (centerDist * fl)
    }
    return buildingPriorityScore({
      distance: d.distance,
      alignment,
      speedMps: this.speedMps,
      layerRank: d.layerRank,
      waitMs: now - d.firstSeenAt,
      lod2: d.lod2,
    })
  }

  /** 条件に合う欲しい層のうち優先度が最も高いものを選ぶ（同点はID順で決定的に） */
  private chooseDesired(now: number, accept: (d: DesiredTile) => boolean): DesiredTile | null {
    let best: DesiredTile | null = null
    let bestScore = Infinity
    for (const d of this.desired.values()) {
      if (!accept(d)) continue
      const score = this.priorityOf(d, now)
      if (score < bestScore || (score === bestScore && best !== null && d.id < best.id)) {
        best = d
        bestScore = score
      }
    }
    return best
  }

  private ema(prev: number | null, value: number): number {
    return prev === null ? value : prev * 0.8 + value * 0.2
  }

  /**
   * 完了駆動スケジューラ本体。update・取得完了・生成完了・反映完了・
   * 失敗・キャンセル・再試行時刻・Worker無効化の全てから呼ばれる。
   * 空いたスロットはその場で補充し、次の巡回・描画フレームを待たない。
   */
  private pump(): void {
    if (this.disposed) return
    if (this.pumping) {
      this.pumpAgain = true
      return
    }
    this.pumping = true
    try {
      do {
        this.pumpAgain = false
        this.pumpOnce()
      } while (this.pumpAgain && !this.disposed)
    } finally {
      this.pumping = false
    }
  }

  private pumpOnce(): void {
    const now = performance.now()
    const counts = this.stageCounts()
    const nav = globalThis.navigator as
      | { hardwareConcurrency?: number; deviceMemory?: number }
      | undefined
    const mem = (performance as unknown as {
      memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number }
    }).memory
    const heapUsedRatio = Math.max(
      mem?.usedJSHeapSize && mem?.jsHeapSizeLimit
        ? mem.usedJSHeapSize / mem.jsHeapSizeLimit
        : 0,
      this.externalMemoryPressure ?? 0,
    ) || null
    const limits = this.concurrency.update({
      now,
      queued: counts.queued,
      activeFetch: counts.activeFetch,
      fetchedCount: counts.fetchedCount,
      fetchedBytes: counts.fetchedBytes,
      buildInFlight: counts.buildInFlight,
      applyCount: counts.applyCount,
      applyBytes: counts.applyBytes,
      lite: this.lite,
      radius: this.viewRadius,
      workerAvailable: !this.workerDisabled && this.workers.length > 0,
      hardwareConcurrency: nav?.hardwareConcurrency ?? null,
      deviceMemoryGb: nav?.deviceMemory ?? null,
      heapUsedRatio,
      frameMs: this.frameMsEma,
      fetchMs: this.fetchMsEma,
      buildMs: this.buildMsEma,
      applyMs: this.applyMsEma,
      averageTileBytes: this.averageTileBytes,
    })
    this.limits = limits
    this.retireIdleWorkers(limits.workerTarget)
    this.expandWorkers(limits, counts)
    this.dispatchBuilds(limits, now)
    this.startFetches(limits, now)
    // 反映待ちが欲しい層に戻ってきた等でタイマーが無い場合は起こす
    if (this.stageCounts().applyCount > 0 && this.applyTimer === null) {
      const hasDesiredApply = [...this.jobs.values()].some(
        (j) => j.stage === 'apply' && this.desired.has(j.id),
      )
      if (hasDesiredApply) this.scheduleApply()
    }
    this.scheduleRetry()
    this.scheduleWatchdog()
    this.refreshPendingWork()
  }

  private expandWorkers(
    limits: BuildingPipelineLimits,
    counts: ReturnType<Buildings['stageCounts']>,
  ): void {
    if (this.workerDisabled) return
    while (this.workers.length < limits.workerTarget) {
      const idle = this.workers.filter((w) => w.busy.size === 0).length
      const demand = counts.fetchedCount + counts.buildInFlight
      // 受信済みが空きWorkerを超えたときだけ増やす（起動コストとメモリの抑制）
      if (counts.fetchedCount <= idle && demand < this.workers.length + 1) break
      if (!this.createWorker()) break
    }
  }

  private retireIdleWorkers(target: number): void {
    while (this.workers.length > target) {
      const at = this.workers.findIndex((w) => w.busy.size === 0)
      if (at < 0) break
      const [entry] = this.workers.splice(at, 1)
      entry.worker.terminate()
    }
  }

  private dispatchBuilds(limits: BuildingPipelineLimits, now: number): void {
    for (;;) {
      const counts = this.stageCounts()
      if (counts.buildInFlight >= limits.buildDispatchConcurrency) return
      // 反映待ちが上限なら生成を進めない（生成済みデータの山を作らない）
      if (counts.applyCount > 0 &&
          (counts.applyCount >= limits.applyQueueMaxCount ||
           counts.applyBytes >= limits.applyQueueMaxBytes)) return
      const desired = this.chooseDesired(now, (d) => {
        const job = this.jobs.get(d.id)
        return !!job && job.stage === 'fetched' && !job.cancelled && !this.loaded.has(d.id)
      })
      if (!desired) return
      const job = this.jobs.get(desired.id)!
      const buffer = job.buffer
      if (!buffer) {
        this.removeJob(job)
        this.recordFailure(job.id, '受信データがありません', new Error('missing buffer'))
        continue
      }
      if (this.workers.length > 0) {
        const entry = [...this.workers].sort((a, b) => a.busy.size - b.busy.size)[0]
        if (!entry || entry.busy.size >= 2) return
        job.stage = 'build'
        job.stageSince = now
        job.workerId = entry.id
        // Worker内待ちの分は開始通知（ack）で期限を張り直す。ack前の
        // 暫定期限は直近の生成時間から見積もる。実行中タイル自体の
        // 上限は従来どおり8秒で、詰まったWorkerは先頭の期限で検出する。
        job.buildDeadline = now + WORKER_TIMEOUT + (this.buildMsEma ?? 1000) * entry.busy.size
        job.buffer = null
        entry.busy.add(job.id)
        this.pending.set(job.id, { stage: 'build', since: now, token: job.token })
        try {
          entry.worker.postMessage({ key: job.id, buffer, ack: entry.busy.size > 1 }, [buffer])
        } catch (e) {
          entry.busy.delete(job.id)
          this.removeJob(job)
          this.disableWorker(`Worker へ送れません: ${String(e)}`)
          return
        }
      } else {
        // メイン生成は1枚ずつ。タイマーで進めるため描画フレームには依存しない
        if (counts.buildInFlight > 0) return
        job.stage = 'build'
        job.stageSince = now
        job.workerId = null
        job.buildDeadline = 0
        this.pending.set(job.id, { stage: 'build', since: now, token: job.token })
        setTimeout(() => this.runMainBuild(job), 0)
      }
    }
  }

  private startFetches(limits: BuildingPipelineLimits, now: number): void {
    for (;;) {
      const counts = this.stageCounts()
      if (counts.activeFetch >= limits.fetchConcurrency) return
      // 下流の保持量で止める。取得中分の見込みも含めるため、
      // 完了が集中しても受信済みデータが上限を超えて積み上がらない。
      const avg = this.averageTileBytes ?? 512 * 1024
      if (counts.fetchedCount >= limits.fetchedQueueMaxCount) return
      if (counts.fetchedBytes >= limits.fetchedQueueMaxBytes) return
      if (counts.activeFetch > 0 &&
          counts.fetchedBytes + counts.activeFetch * avg >= limits.fetchedQueueMaxBytes) return
      if (counts.applyCount >= limits.applyQueueMaxCount ||
          counts.applyBytes >= limits.applyQueueMaxBytes) return
      const desired = this.chooseDesired(now, (d) => {
        if (this.loaded.has(d.id) || this.jobs.has(d.id)) return false
        const fail = this.failed.get(d.id)
        return !fail || now >= fail.retryAt
      })
      if (!desired) return
      const job: BuildingJob = {
        id: desired.id,
        token: ++this.loadSeq,
        stage: 'fetch',
        stageSince: now,
        fetchStartedAt: now,
        abort: typeof AbortController !== 'undefined' ? new AbortController() : null,
        buffer: null,
        bufferBytes: 0,
        result: null,
        resultBytes: 0,
        workerId: null,
        buildDeadline: 0,
        cancelled: false,
      }
      this.jobs.set(job.id, job)
      this.pending.set(job.id, { stage: 'fetch', since: now, token: job.token })
      this.stats.fetchStarted++
      void this.runFetch(job)
    }
  }

  private async runFetch(job: BuildingJob): Promise<void> {
    try {
      const res = await fetch(this.urlFor(job.id), job.abort ? { signal: job.abort.signal } : undefined)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buffer = await res.arrayBuffer()
      if (this.disposed || this.jobs.get(job.id) !== job || job.cancelled) {
        this.stats.staleDropped++
        return
      }
      const now = performance.now()
      const fetchMs = now - job.fetchStartedAt
      this.fetchMsEma = this.ema(this.fetchMsEma, fetchMs)
      this.stats.fetchMsMax = Math.max(this.stats.fetchMsMax, fetchMs)
      this.stats.fetchCompleted++
      this.averageTileBytes = this.ema(this.averageTileBytes, buffer.byteLength)
      job.stage = 'fetched'
      job.stageSince = now
      job.buffer = buffer
      job.bufferBytes = buffer.byteLength
      job.abort = null
      // 取得完了のこの場で生成へ回し、空いた取得スロットへ次を入れる
      this.pump()
    } catch (e) {
      if (this.disposed || this.jobs.get(job.id) !== job || job.cancelled ||
          job.abort?.signal.aborted) {
        this.stats.staleDropped++
        return
      }
      this.removeJob(job)
      this.recordFailure(job.id, 'タイルの読み込みに失敗', e)
      this.pump()
    }
  }

  private runMainBuild(job: BuildingJob): void {
    if (this.disposed || this.jobs.get(job.id) !== job || job.stage !== 'build') return
    if (job.cancelled) {
      this.removeJob(job)
      this.pump()
      return
    }
    const buffer = job.buffer
    job.buffer = null
    if (!buffer) {
      this.removeJob(job)
      this.recordFailure(job.id, '受信データがありません', new Error('missing buffer'))
      this.pump()
      return
    }
    try {
      const result = buildTile(job.id, buffer)
      this.enqueueApply(job, result)
    } catch (e) {
      this.removeJob(job)
      this.recordFailure(job.id, '形状を作れませんでした', e)
      this.pump()
    }
  }

  /** Worker からの返答。タイル単位の失敗は Worker を無効化せず再試行に回す */
  private onWorkerReply(workerId: number, r: BuildingResponse): void {
    const entry = this.workers.find((w) => w.id === workerId)
    if ('started' in r) {
      const job = this.jobs.get(r.key)
      if (job && job.stage === 'build' && job.workerId === workerId && !job.cancelled) {
        const now = performance.now()
        job.stageSince = now
        job.buildDeadline = now + WORKER_TIMEOUT
        this.pending.set(job.id, { stage: 'build', since: now, token: job.token })
        this.scheduleWatchdog()
      }
      return
    }
    entry?.busy.delete(r.key)
    const job = this.jobs.get(r.key)
    if (this.disposed || !job || job.stage !== 'build' || job.workerId !== workerId) {
      this.stats.staleDropped++
      return
    }
    if (job.cancelled) {
      this.removeJob(job)
      this.stats.staleDropped++
      this.pump()
      return
    }
    if ('error' in r) {
      this.removeJob(job)
      this.recordFailure(r.key, '形状を作れませんでした', r.error)
      this.pump()
      return
    }
    this.enqueueApply(job, r)
  }

  private enqueueApply(job: BuildingJob, result: BuildingResult): void {
    const now = performance.now()
    const buildMs = now - job.stageSince
    this.buildMsEma = this.ema(this.buildMsEma, buildMs)
    this.stats.buildMsMax = Math.max(this.stats.buildMsMax, buildMs)
    this.stats.buildCompleted++
    job.stage = 'apply'
    job.stageSince = now
    job.result = result
    job.resultBytes = buildingResultBytes(result)
    job.workerId = null
    this.pending.set(job.id, { stage: 'apply', since: now, token: job.token })
    this.stageCounts()
    // 重いメイン反映の前に、空いた生成・取得スロットへ次の仕事を入れる
    this.pump()
    this.drainApply(false)
  }

  private scheduleApply(): void {
    if (this.applyTimer !== null || this.disposed) return
    this.applyTimer = setTimeout(() => {
      this.applyTimer = null
      this.drainApply(true)
    }, this.limits?.applyIntervalMs ?? 0)
  }

  /**
   * 生成済みタイルをメインへ反映する。1回目は即時（初回表示を遅らせない）、
   * 返答が集中したときは時間予算で刻んでタイマーへ逃がす。
   * 予算を超えても最低1枚は進めるため、低FPSでも止まらない。
   */
  private drainApply(fromTimer: boolean): void {
    if (this.disposed) return
    const budget = this.limits?.applyBudgetMs ?? 8
    const startedAt = performance.now()
    if (fromTimer || startedAt - this.lastApplyEndedAt > 8) {
      this.applyBurstStartedAt = startedAt
      this.applyBurstMs = 0
    }
    let applied = 0
    for (;;) {
      const now = performance.now()
      const desired = this.chooseDesired(now, (d) => {
        const job = this.jobs.get(d.id)
        return !!job && job.stage === 'apply' && !job.cancelled && !this.loaded.has(d.id)
      })
      if (!desired) break
      if (applied > 0 && now - startedAt >= budget) {
        this.scheduleApply()
        break
      }
      if (applied === 0 && !fromTimer &&
          this.applyBurstMs >= budget && now - this.applyBurstStartedAt < 8) {
        this.scheduleApply()
        break
      }
      const job = this.jobs.get(desired.id)!
      const t0 = performance.now()
      this.applyJob(job)
      const applyMs = performance.now() - t0
      this.applyMsEma = this.ema(this.applyMsEma, applyMs)
      this.stats.applyMsMax = Math.max(this.stats.applyMsMax, applyMs)
      this.applyBurstMs += applyMs
      this.lastApplyEndedAt = performance.now()
      applied++
    }
    this.pump()
  }

  private applyJob(job: BuildingJob): void {
    const result = job.result
    this.removeJob(job)
    if (!result) {
      this.recordFailure(job.id, '生成結果がありません', new Error('missing result'))
      return
    }
    if (this.loaded.has(job.id)) {
      this.stats.staleDropped++
      return
    }
    try {
      this.onBuilt(result)
      if (this.loaded.has(job.id)) {
        this.stats.applied++
        if (this.stats.firstLoadedAt === null) this.stats.firstLoadedAt = performance.now()
      } else {
        this.stats.staleDropped++
      }
    } catch (e) {
      this.recordFailure(job.id, '建物を表示できませんでした', e)
    }
    this.refreshPendingWork()
  }

  private removeJob(job: BuildingJob): void {
    if (this.jobs.get(job.id) === job) this.jobs.delete(job.id)
    const pend = this.pending.get(job.id)
    if (pend?.token === job.token) this.pending.delete(job.id)
    if (job.workerId !== null) {
      this.workers.find((w) => w.id === job.workerId)?.busy.delete(job.id)
    }
    job.buffer = null
    job.result = null
  }

  private cancelJob(job: BuildingJob): void {
    if (job.stage === 'build') {
      // Worker内の同期計算は止められない。返答を捨て、スロットは返答時に空く
      if (!job.cancelled) {
        job.cancelled = true
        this.stats.cancelled++
      }
      return
    }
    job.cancelled = true
    this.stats.cancelled++
    job.abort?.abort()
    this.removeJob(job)
  }

  /**
   * 欲しくなくなった仕事を整理する。保持ヒステリシス内（+200m）の
   * 取得中・受信済みは戻ってきたときの再取得を避けるため残すが、
   * LOD切替で不要になった層と遠方ジャンプ分は即座に止める。
   */
  private cancelObsoleteJobs(radius: number): void {
    const desiredBases = new Set<string>()
    for (const id of this.desired.keys()) desiredBases.add(id.replace(/(_h|@2)$/, ''))
    for (const job of [...this.jobs.values()]) {
      if (this.desired.has(job.id)) {
        job.cancelled = false
        continue
      }
      const base = job.id.replace(/(_h|@2)$/, '')
      const obsoleteLayer = desiredBases.has(base)
      const [tx, tz] = base.split('_').map(Number)
      const cx = (tx + 0.5) * this.tileSize
      const cz = (tz + 0.5) * this.tileSize
      const d = Math.hypot(cx - this.viewX, cz - this.viewZ) - this.tileSize * 0.71
      if (obsoleteLayer || d >= radius + 200) this.cancelJob(job)
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.disposed) return
    const now = performance.now()
    let earliest = Infinity
    for (const [id, fail] of this.failed) {
      if (!this.desired.has(id) || this.loaded.has(id) || this.jobs.has(id)) continue
      if (fail.retryAt > now) earliest = Math.min(earliest, fail.retryAt)
    }
    if (!Number.isFinite(earliest)) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.pump()
    }, Math.max(0, Math.min(RETRY_MAX_MS, earliest - now)))
  }

  private workerDeadline(job: BuildingJob): number {
    const pend = this.pending.get(job.id)
    // pending.since が外部（回帰テスト等）で巻き戻されていたらそれを正とする
    if (pend && pend.since < job.stageSince - 1) return pend.since + WORKER_TIMEOUT
    return job.buildDeadline
  }

  private checkWorkerWatchdog(now: number): void {
    if (this.workers.length === 0) return
    for (const job of this.jobs.values()) {
      if (job.stage !== 'build' || job.workerId === null) continue
      if (now > this.workerDeadline(job)) {
        this.disableWorker(`Worker から ${WORKER_TIMEOUT / 1000} 秒間返事がありません`)
        return
      }
    }
  }

  private scheduleWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer)
      this.watchdogTimer = null
    }
    if (this.disposed || this.workers.length === 0) return
    let earliest = Infinity
    for (const job of this.jobs.values()) {
      if (job.stage === 'build' && job.workerId !== null) {
        earliest = Math.min(earliest, this.workerDeadline(job))
      }
    }
    if (!Number.isFinite(earliest)) return
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null
      this.checkWorkerWatchdog(performance.now())
      this.scheduleWatchdog()
    }, Math.max(0, Math.min(WORKER_TIMEOUT * 2, earliest - performance.now())))
  }

  private onBuilt(r: BuildingResult): void {
    if (this.disposed || this.loaded.has(r.key)) return
    this.failed.delete(r.key)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(r.position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3, true))
    g.setAttribute('seed', new THREE.BufferAttribute(r.seed, 1))
    g.setAttribute('seed2', new THREE.BufferAttribute(r.seed2, 1))
    // 航空写真の平均色（P5。壁・屋根の RGB565。色なしタイルは全て0）
    g.setAttribute('aerialTint', new THREE.BufferAttribute(r.aerial, 2))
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

    let beacons: THREE.InstancedMesh | null = null
    let props: THREE.InstancedMesh[] = []
    let relief: THREE.InstancedMesh[] = []
    try {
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
      }
      // 低画質では屋上設備を生成しない（見えない物の行列・色バッファを持たない）
      props = this.lite ? [] : this.buildRooftopProps(r.rooftops)
      // ファサードレリーフ（G5）は LOD2 層だけ。統合側ゲートが閉じて
      // いる間と低画質では生成自体をしない。画質（lod2Radius）の内部
      // 判定は表示側で効くので、中→高への切替でも生成済み分が出る
      relief =
        r.key.endsWith('@2') && this.facadeReliefEnabled && !this.lite &&
        r.facades.length > 0
          ? this.buildFacadeRelief(r.facades)
          : []
    } catch (e) {
      // 部品づくりで失敗したら、未登録のまま残る形状・インスタンス
      // バッファを解放してから失敗として扱う（再試行のたびに漏らさない。
      // 共有 geometry/material はタイル所有ではないので触らない）
      g.dispose()
      beacons?.dispose()
      for (const prop of props) prop.dispose()
      for (const mesh of relief) mesh.dispose()
      throw e
    }
    // 全部品が作れてから Scene へ登録する。途中で例外が出ても
    // 未登録メッシュが残って再試行時に二重表示にならないようにするため。
    this.root.add(mesh)
    if (beacons) this.root.add(beacons)
    for (const prop of props) this.root.add(prop)
    for (const mesh of relief) this.root.add(mesh)
    const [tx, tz] = r.key.replace(/(_h|@2)$/, '').split('_').map(Number)
    const tile: LoadedTile = {
      key: r.key, mesh, beacons, props, relief, count: r.count,
      cx: (tx + 0.5) * this.tileSize, cz: (tz + 0.5) * this.tileSize,
      propsVisible: true,
      reliefVisible: true,
    }
    this.loaded.set(r.key, tile)
    // LOD切替の反対側の層がまだ表示中なら、この場で外す。次の update
    // まで待つと _h と @2 が数フレーム重なって描かれ、壁が二重に
    // チラつく（欲しい集合に反対側が残っている場合だけ保持する）
    const counterpart = r.key.endsWith('@2')
      ? `${r.key.slice(0, -2)}_h`
      : r.key.endsWith('_h')
        ? `${r.key.slice(0, -2)}@2`
        : null
    if (counterpart && !this.desired.has(counterpart)) {
      const old = this.loaded.get(counterpart)
      if (old) this.unload(old)
    }
    this.applyRooftopVisibility(tile)
    this.applyReliefVisibility(tile)
    if (this.hasView && !inFrontRect(tile.cx, tile.cz, this.tileSize / 2, this.viewX, this.viewZ, this.front, 300)) {
      tile.mesh.visible = false
      if (tile.beacons) tile.beacons.visible = false
      for (const prop of tile.props) prop.visible = false
      for (const mesh of tile.relief) mesh.visible = false
    }
    this.countIn(r.key, r.count)
  }

  /**
   * ファサードレリーフ（G5）のマテリアル。距離フェード（330〜400m、
   * 画面ドア方式）を標準マテリアルへ差し込む。透明化しないので
   * 描画順・深度の問題がなく、400mより遠くの部品はフラグメントで
   * 捨てられる（タイル単位の表示判定と併用）。
   */
  private makeReliefMaterial(
    roughness: number, metalness: number,
    fadeStart = FACADE_RELIEF_FADE_START, maxDist = FACADE_RELIEF_MAX_DIST,
    cacheKey = 'facade-relief-g5',
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ roughness, metalness })
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uReliefView = this.reliefUniforms.uReliefView
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vReliefWorld;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vec4 reliefWp = modelMatrix * vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            reliefWp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          #endif
          vReliefWorld = reliefWp.xyz;`,
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vReliefWorld;
          uniform vec2 uReliefView;`,
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          float reliefDist = distance(vReliefWorld.xz, uReliefView);
          float reliefFade = 1.0 - smoothstep(${fadeStart}.0, ${maxDist}.0, reliefDist);
          float reliefHash = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          if (reliefHash > reliefFade) discard;`,
        )
    }
    mat.customProgramCacheKey = () => cacheKey
    return mat
  }

  /**
   * 開口レリーフの常夜灯（K11）。発光色はインスタンス色（1超えのHDR値で
   * ブルームに乗る）で、距離フェードは G5 と同じ画面ドア方式（180〜240m）。
   * 共有マテリアル1個だけ（建物ごとのマテリアルは作らない）。
   */
  private makeOpeningGlowMaterial(): THREE.MeshBasicMaterial {
    const mat = new THREE.MeshBasicMaterial({ toneMapped: false })
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uReliefView = this.reliefUniforms.uReliefView
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vReliefWorld;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vec4 reliefWp = modelMatrix * vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            reliefWp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          #endif
          vReliefWorld = reliefWp.xyz;`,
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vReliefWorld;
          uniform vec2 uReliefView;`,
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          float reliefDist = distance(vReliefWorld.xz, uReliefView);
          float reliefFade = 1.0 - smoothstep(${OPENING_RELIEF_FADE_START}.0, ${OPENING_RELIEF_MAX_DIST}.0, reliefDist);
          float reliefHash = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          if (reliefHash > reliefFade) discard;`,
        )
    }
    mat.customProgramCacheKey = () => 'opening-relief-glow-k11'
    return mat
  }

  /**
   * ファサードレリーフ（庇・出窓・段差・手すり・室外機。facadeRelief.ts）
   * をタイル分まとめて InstancedMesh にする。描画命令は箱と円盤の最大2回。
   * 影は落とさない（小さい部品の影は街路からほぼ見えず、影描画を
   * タイルごとに増やさないため。屋上設備と同じ判断）。影は受ける。
   */
  private buildFacadeRelief(facades: Float32Array): THREE.InstancedMesh[] {
    const segs = parseFacadeSegments(facades)
    const groundAt = (x: number, z: number) => this.terrain?.sample(x, z) ?? 0
    const { instances } = generateFacadeRelief(segs, { groundAt })
    // K11: 立体駐車場・大型倉庫の開口レリーフ（240m以内・高画質以上。
    // 表示ゲートは G5 と共通で、距離フェードだけ近い側に寄せる）
    const opening = generateOpeningRelief(segs, { groundAt }).instances
    if (instances.length === 0 && opening.length === 0) return []
    this.reliefMat ??= this.makeReliefMaterial(0.85, 0.08)
    this.reliefFanMat ??= this.makeReliefMaterial(0.6, 0.3)
    this.openingMat ??= this.makeReliefMaterial(
      0.82, 0.1, OPENING_RELIEF_FADE_START, OPENING_RELIEF_MAX_DIST,
      'opening-relief-k11')
    this.openingGlowMat ??= this.makeOpeningGlowMaterial()
    const buckets: {
      geo: THREE.BufferGeometry
      mat: THREE.Material
      list: typeof instances
    }[] = [
      { geo: this.propGeo, mat: this.reliefMat, list: instances.filter((i) => i.shape === 'box') },
      { geo: this.propCylGeo, mat: this.reliefFanMat, list: instances.filter((i) => i.shape === 'disc') },
      { geo: this.propGeo, mat: this.openingMat, list: opening.filter((i) => i.shape === 'box') },
      { geo: this.propGeo, mat: this.openingGlowMat, list: opening.filter((i) => i.shape === 'glow') },
    ]
    const out: THREE.InstancedMesh[] = []
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    for (const b of buckets) {
      if (b.list.length === 0) continue
      const mesh = new THREE.InstancedMesh(b.geo, b.mat, b.list.length)
      const cols = new Float32Array(b.list.length * 3)
      b.list.forEach((inst, i) => {
        e.set(inst.rotX, inst.yaw, 0, 'YXZ')
        q.setFromEuler(e)
        pos.set(inst.x, inst.y, inst.z)
        scl.set(inst.sx, inst.sy, inst.sz)
        mesh.setMatrixAt(i, m.compose(pos, q, scl))
        cols[i * 3] = inst.r
        cols[i * 3 + 1] = inst.g
        cols[i * 3 + 2] = inst.b
      })
      mesh.instanceColor = new THREE.InstancedBufferAttribute(cols, 3)
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.computeBoundingSphere()
      out.push(mesh)
    }
    return out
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

  /**
   * タイル層を外して所有リソースを解放する。タイル所有は本体 geometry と
   * beacons/props のインスタンスバッファだけ。共有 geometry/material
   * （beaconGeo・propGeo 群・material・propMat 群）は dispose() まで保持し、
   * ここでは触らない（他タイルが使い続けているため）。
   */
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
    for (const mesh of t.relief) {
      this.root.remove(mesh)
      mesh.dispose()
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
    for (const job of this.jobs.values()) {
      job.cancelled = true
      job.abort?.abort()
      job.buffer = null
      job.result = null
    }
    this.jobs.clear()
    this.desired.clear()
    this.pending.clear()
    this.failed.clear()
    this.pendingWorkCount = 0
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    if (this.watchdogTimer !== null) clearTimeout(this.watchdogTimer)
    if (this.applyTimer !== null) clearTimeout(this.applyTimer)
    this.retryTimer = null
    this.watchdogTimer = null
    this.applyTimer = null
    for (const entry of this.workers) entry.worker.terminate()
    this.workers = []
    for (const t of [...this.loaded.values()]) this.unload(t)
    this.cityLandmarks.dispose()
    this.beacon.dispose()
    this.beaconGeo.dispose()
    this.propGeo.dispose()
    this.propCylGeo.dispose()
    this.propConeGeo.dispose()
    this.propMat.dispose()
    this.reliefMat?.dispose()
    this.reliefFanMat?.dispose()
    this.openingMat?.dispose()
    this.openingGlowMat?.dispose()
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
    // フレーム時間はメイン反映予算の判定だけに使う（取得並列数は落とさない）
    const now = performance.now()
    if (this.lastTickAt > 0) {
      const frameMs = now - this.lastTickAt
      if (frameMs > 0 && frameMs < 5000) this.frameMsEma = this.ema(this.frameMsEma, frameMs)
    }
    this.lastTickAt = now
    const glow = (this.material.uniforms.windowGlow?.value as number | undefined) ?? 1
    const night = Math.min(1, Math.max(0, (glow - 0.25) / 0.75))
    this.beacon.update(time, night)
    this.cityLandmarks.tick(time, night)
  }
}
