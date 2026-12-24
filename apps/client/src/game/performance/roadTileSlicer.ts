/**
 * 道路タイル（1km四方）の生成を、道路・交差点・メッシュの単位で分割する。
 *
 * RoadBuilder.buildTile は1枚を1回で作り切る。密な市街地では1枚で数百msになり、
 * 初回・ジャンプ直後は最大4枚以上を同じフレームで作るため、系統どうしの予算では
 * 止められない（docs/r4-opus5.md）。ここでは RoadBuilder を書き換えずに buildTile だけを
 * 差し替え、共通予算（UploadBudgetQueue）の作業として少しずつ進める。
 *
 * - 作る中身は同じ。RoadBuilder の buildEdge / buildJunctions / 元の buildTile をそのまま呼ぶ
 * - 道路の統合で作り直すタイルは、新しい路面ができるまで古い路面を出したままにする
 *   （分割すると作り直しに数フレームかかり、その間に足元へ穴があくため）
 * - ジャンプ先は、移る前に作ったタイルが元の場所の更新で捨てられないよう守る
 *
 * RoadBuilder の非公開の項目は ['名前'] で触る。名前や型が変われば型検査で気づける。
 */
import * as THREE from 'three'
import { ROAD_TILE, type RoadBuilder, type RoadTile } from '../world/RoadBuilder.ts'
import type { ResourceLedger } from '../memory/ledger.ts'
import { nextUploadBytes, trackBytes, type GpuUploader, type UploadUnit } from './gpuUpload.ts'
import type { BudgetTask, UploadBudgetQueue } from './uploadBudget.ts'

const partsOf = (r: RoadBuilder) => r['makeParts']()
type Parts = ReturnType<typeof partsOf>

/** 1回の作業で道路・交差点に使う時間の目安（ms） */
const STEP_MS = 1.5
/** 1回でメッシュにする量の目安（配列の要素数） */
const EMIT_WEIGHT = 90_000
/** 足元とみなす距離（タイルの矩形まで。m） */
const URGENT_M = 150

export const tileRectDistance = (key: string, x: number, z: number): number => {
  const [tx, tz] = key.split('_').map(Number)
  const dx = Math.max(tx * ROAD_TILE - x, x - (tx + 1) * ROAD_TILE, 0)
  const dz = Math.max(tz * ROAD_TILE - z, z - (tz + 1) * ROAD_TILE, 0)
  return Math.hypot(dx, dz)
}

interface Job {
  key: string
  task: BudgetTask
  phase: 'edges' | 'junctions' | 'materials' | 'emit' | 'upload'
  /** 開始時点の写し。途中で道路が増えても、始めた内容で最後まで作る */
  edges: Parameters<RoadBuilder['addStreamed']>[0]
  junctions: Parameters<RoadBuilder['addStreamed']>[1]
  cursor: number
  map: Map<string, Parts>
  sink: Parts | null
  chunks: Parts[] | null
  group: THREE.Group | null
  units: UploadUnit[]
  bytes: number
  /** 作っている間に道路が変わった。できたら出して、もう一度作り直す */
  dirty: boolean
  /** やり直しは1タイル1回まで */
  restarted: boolean
  started: boolean
}

export interface RoadTileSlicerOptions {
  roads: RoadBuilder
  queue: UploadBudgetQueue
  /** 無ければ転送の先送りはしない（three.js が描くときに送る） */
  uploader?: GpuUploader | null
  ledger?: ResourceLedger | null
  /** タイルが1枚できるたびに呼ぶ（表示範囲・LOD の当て直し、材質の集め直し） */
  onTile?: (key: string) => void
}

export class RoadTileSlicer {
  private jobs = new Map<string, Job>()
  private guard: { x: number; z: number; radius: number } | null = null
  private keepOld = false
  private readonly roads: RoadBuilder
  private readonly build: (key: string) => void
  private readonly drop: (tile: RoadTile) => void
  /** 累計（性能表示・テスト用） */
  built = 0
  restarts = 0

  private readonly o: RoadTileSlicerOptions

  constructor(o: RoadTileSlicerOptions) {
    this.o = o
    const roads = (this.roads = o.roads)
    this.build = roads['buildTile'].bind(roads)
    this.drop = roads['disposeTile'].bind(roads)
    roads['buildTile'] = (key) => this.request(key)
    roads['disposeTile'] = (tile) => {
      if (this.keepOld) {
        // 「作り直しが要る」印だけ付ける。表示は新しい路面ができるまで続ける
        roads['built'].delete(tile.key)
        return
      }
      if (this.guard && this.inGuard(tile.key)) return
      this.drop(tile)
    }
  }

  get pending(): number {
    return this.jobs.size
  }

  /** 差し替えを戻し、途中の分を捨てる */
  dispose(): void {
    this.roads['buildTile'] = this.build
    this.roads['disposeTile'] = this.drop
    for (const j of [...this.jobs.values()]) this.o.queue.cancel(j.task)
  }

  /** RoadBuilder.addStreamed の代わりに呼ぶ */
  addStreamed(...args: Parameters<RoadBuilder['addStreamed']>): void {
    this.replacing(() => this.roads.addStreamed(...args))
    const [edges, added, removed, touched, cx = 0, cz = 0] = args
    if (!edges.length && !added.length && !removed.length && !touched.size) return
    for (const j of this.jobs.values()) {
      if (Math.hypot(...this.centerFrom(j.key, cx, cz)) <= 3600 && this.changed(j, touched)) this.invalidate(j)
    }
  }

  /** RoadBuilder.evictStreamed の代わりに呼ぶ */
  evictStreamed(...args: Parameters<RoadBuilder['evictStreamed']>): void {
    this.replacing(() => this.roads.evictStreamed(...args))
    // 索引ごと消えたタイルは作り直されないので、古い路面もここで捨てる
    const live = this.roads['tileEdges']
    for (const t of [...this.roads.tiles]) if (!live.has(t.key)) this.drop(t)
    for (const j of [...this.jobs.values()]) if (!live.has(j.key)) this.o.queue.cancel(j.task)
  }

  private replacing(fn: () => void): void {
    this.keepOld = true
    try { fn() } finally { this.keepOld = false }
  }

  private changed(j: Job, touched: ReadonlySet<number>): boolean {
    if (!j.started) return false
    const edges = this.roads['tileEdges'].get(j.key) ?? []
    const junctions = this.roads['tileJunctions'].get(j.key) ?? []
    return edges.length !== j.edges.length || junctions.length !== j.junctions.length
      || junctions.some((v, i) => v !== j.junctions[i]) || j.edges.some((e) => touched.has(e.id))
  }

  /**
   * 作りかけの間に道路が変わった。まだ道路を並べている前半なら最初からやり直す。
   * 後半は最後まで作って出し、あとでもう一度作る。統合が続く間ずっと
   * やり直して、いつまでも路面が出ないのを防ぐ
   */
  private invalidate(j: Job): void {
    if (!j.restarted && j.phase === 'edges' && j.cursor * 2 < j.edges.length) {
      this.reset(j)
      j.restarted = true
      this.restarts++
    } else j.dirty = true
  }

  /** ジャンプ先のタイルを、元の場所の更新から守る。null で解除 */
  protect(area: { x: number; z: number; radius: number } | null): void {
    this.guard = area
  }

  /** 更新の中心が守っている場所へ移っていたら、保護を終える */
  releaseGuardAt(x: number, z: number): void {
    if (this.guard && Math.hypot(this.guard.x - x, this.guard.z - z) < 300) this.guard = null
  }

  private centerFrom(key: string, x: number, z: number): [number, number] {
    const [tx, tz] = key.split('_').map(Number)
    return [(tx + 0.5) * ROAD_TILE - x, (tz + 0.5) * ROAD_TILE - z]
  }

  private inGuard(key: string): boolean {
    const g = this.guard
    return !!g && Math.hypot(...this.centerFrom(key, g.x, g.z)) < g.radius + ROAD_TILE * 0.71
  }

  /** (x, z) の足元の路面が、古い分も含めてまだ1枚も出ていないか */
  missingAt(x: number, z: number, within = URGENT_M): boolean {
    for (const key of this.jobs.keys()) {
      if (tileRectDistance(key, x, z) <= within && !this.roads.tiles.some((t) => t.key === key)) return true
    }
    return false
  }

  /** (x, z) の足元のタイルを作っている途中か（古い路面が出ている分も含む） */
  busyAt(x: number, z: number, within = URGENT_M): boolean {
    for (const key of this.jobs.keys()) if (tileRectDistance(key, x, z) <= within) return true
    return false
  }

  private request(key: string): void {
    const roads = this.roads
    const priority = tileRectDistance(key, roads['lastCx'], roads['lastCz'])
    const old = this.jobs.get(key)
    if (old) {
      this.o.queue.reprioritize(old.task, priority)
      return
    }
    const job: Job = {
      key, phase: 'edges', edges: [], junctions: [], cursor: 0, map: new Map(), sink: null, chunks: null,
      group: null, units: [], bytes: 0, dirty: false, restarted: false, started: false,
      task: {
        kind: '路面', priority,
        bytes: () => (job.phase === 'upload' ? nextUploadBytes(job.units) : 0),
        run: () => this.step(job),
        // 表示範囲から外れ、ジャンプ先でもないタイルは続けない
        relevant: () => this.inGuard(key)
          || Math.hypot(...this.centerFrom(key, roads['lastCx'], roads['lastCz'])) < roads['lastRadius'] + ROAD_TILE * 0.71 + 200,
        cancel: () => { this.jobs.delete(key); this.discard(job) },
      },
    }
    this.jobs.set(key, job)
    this.o.queue.enqueue(job.task)
  }

  private reset(j: Job): void {
    this.discard(j)
    Object.assign(j, { phase: 'edges', edges: [], junctions: [], cursor: 0, map: new Map(), sink: null, chunks: null, units: [], bytes: 0, started: false })
  }

  /** 途中まで作ったメッシュを捨てる（形状の共有判定は RoadBuilder の破棄に任せる） */
  private discard(j: Job): void {
    if (j.group) this.drop({ key: `${j.key}#破棄`, cx: 0, cz: 0, group: j.group, lod: -1 })
    j.group = null
  }

  private step(j: Job): boolean {
    if (!j.started) {
      j.started = true
      j.edges = (this.roads['tileEdges'].get(j.key) ?? []).slice()
      j.junctions = (this.roads['tileJunctions'].get(j.key) ?? []).slice()
    }
    switch (j.phase) {
      case 'edges':
        this.within(j, () => this.each(j, j.edges, (e) => this.roads['buildEdge'](e)))
        if (j.cursor >= j.edges.length) { j.phase = 'junctions'; j.cursor = 0 }
        return false
      case 'junctions':
        this.within(j, () => this.each(j, j.junctions, (v) => this.roads['buildJunctions']([v])))
        if (j.cursor >= j.junctions.length) j.phase = 'materials'
        return false
      case 'materials': {
        // 初めて出る道路の種類は、路面の絵を描くところから始まる。1回に1種類ずつ
        const made = this.roads['surfaceMats']
        for (const [name, { edge }] of j.map.get(j.key)?.surfaces ?? []) {
          if (made.has(name)) continue
          this.roads['surfaceMaterial'](edge)
          if (!made.has(name)) break
          return false
        }
        j.phase = 'emit'
        return false
      }
      case 'emit': {
        j.group ??= Object.assign(new THREE.Group(), { name: `road_${j.key}` })
        j.chunks ??= this.split(j.map.get(j.key))
        const chunk = j.chunks.shift()
        if (chunk) this.emit(j, chunk)
        if (j.chunks.length) return false
        j.map = new Map()
        j.sink = null
        j.units = this.o.uploader?.collect(j.group) ?? []
        j.bytes = j.units.reduce((n, u) => n + u.bytes, 0)
        j.phase = 'upload'
        return false
      }
      case 'upload':
        if (j.units.length) {
          try {
            this.o.uploader!.upload(j.units)
          } catch (e) {
            console.warn('[路面] 先行転送に失敗したので、描くときに送ります', e)
            j.units.length = 0
          }
          if (j.units.length) return false
        }
        this.finish(j)
        return true
    }
  }

  /** 生成中タイルの状態を一時的に RoadBuilder へ戻して実行する */
  private within(j: Job, fn: () => void): void {
    const r = this.roads
    const saved = r['parts']
    const [tx, tz] = j.key.split('_').map(Number)
    r['parts'] = j.map
    r['sink'] = j.sink
    r['buildingKey'] = j.key
    r['buildingTx'] = tx
    r['buildingTz'] = tz
    try { fn() } finally {
      j.sink = r['sink']
      r['parts'] = saved
      r['sink'] = null
      r['buildingKey'] = null
      r['buildingTx'] = NaN
      r['buildingTz'] = NaN
    }
  }

  private each<T>(j: Job, list: T[], fn: (v: T) => void): void {
    const t0 = performance.now()
    while (j.cursor < list.length) {
      try {
        fn(list[j.cursor])
      } catch (e) {
        // 1本の失敗でタイル全体（路面）を失わない
        console.warn(`[路面] タイル ${j.key} の一部を作れませんでした`, e)
      }
      j.cursor++
      if (performance.now() - t0 >= STEP_MS) break
    }
  }

  /** 部品を、1回でメッシュにする量ごとの束へ分ける。路面は遠景用に1つへまとめるため分けない */
  private split(parts: Parts | undefined): Parts[] {
    if (!parts) return []
    const surface = this.roads['makeParts']()
    surface.surfaces = parts.surfaces
    const out = [surface]
    let chunk: Parts | null = null
    let weight = 0
    for (const name of Object.keys(parts) as (keyof Parts)[]) {
      if (name === 'surfaces') continue
      const v = parts[name] as { idx?: number[]; pos?: number[]; count?: number }
      const w = v.idx ? v.idx.length + v.pos!.length * 8 / 3 : (v.count ?? 0) * 19
      if (!w) continue
      if (!chunk || weight + w > EMIT_WEIGHT) {
        out.push((chunk = this.roads['makeParts']()))
        weight = 0
      }
      ;(chunk as unknown as Record<string, unknown>)[name] = v
      weight += w
    }
    return out
  }

  /**
   * 元の buildTile の後半（メッシュ化）だけを、部品の束に対して実行する。
   * 道路の一覧を空にしておき、交差点の段で束を差し込む。できた子は自分の group へ移す
   */
  private emit(j: Job, chunk: Parts): void {
    const r = this.roads
    const edges = r['tileEdges'].get(j.key)
    const junctions = r['buildJunctions']
    r['tileEdges'].set(j.key, [])
    r['buildJunctions'] = () => { r['parts'].set(j.key, chunk) }
    try {
      this.build(j.key)
    } finally {
      r['buildJunctions'] = junctions
      if (edges) r['tileEdges'].set(j.key, edges)
      else r['tileEdges'].delete(j.key)
    }
    const at = r.tiles.length - 1
    const tile = r.tiles[at]
    r.tiles.splice(at, 1)
    r['built'].delete(j.key)
    r.root.remove(tile.group)
    for (const c of [...tile.group.children]) j.group!.add(c)
  }

  private finish(j: Job): void {
    const r = this.roads
    this.jobs.delete(j.key)
    const old = r.tiles.find((t) => t.key === j.key)
    const [tx, tz] = j.key.split('_').map(Number)
    const group = j.group!
    // 表示範囲・LOD は onTile での update が決める。それまで遠くの細部を出さない
    group.visible = old?.group.visible ?? false
    if (old) this.drop(old)
    r.root.add(group)
    trackBytes(this.o.ledger ?? null, group, j.bytes, '路面')
    r.tiles.push({ key: j.key, cx: (tx + 0.5) * ROAD_TILE, cz: (tz + 0.5) * ROAD_TILE, group, lod: -1 })
    // 作っている間に変わっていたら「未生成」のままにして、次の update で作り直させる
    if (!j.dirty) r['built'].set(j.key, r.tiles[r.tiles.length - 1])
    r['refreshPending']()
    j.group = null
    this.built++
    this.o.onTile?.(j.key)
  }
}
