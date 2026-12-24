/**
 * サーバーの道路網を用意する。上から順に試し、使えなければ次へ進む。
 *
 *   1. キャッシュ（道路網イメージ）を読む      … 通常の起動
 *   2. 子プロセスで network.bin から直接構築してキャッシュへ保存し、それを読む … 初回・地図や処理の更新後
 *      （構築で使う約2GBを子プロセスごと返し、サーバー本体のメモリを通常起動と同じにするため）
 *      キャッシュを書けないときは、このプロセスの中で直接構築する
 *   3. 従来の構築（RoadNetwork → CSR 詰め替え）   … 直接構築が扱えないデータ・想定外の失敗
 *
 * どの経路でも、道路網・信号・規制・交通の結果は同じ（tools/test-r3-sim-image.ts）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BuildingCoverage, RoadNetwork, decodeNetwork, type NetworkData } from '@shutoko/shared'
import { EventCandidates, buildSimImage, networkFromSimImage, type SimImage } from '@shutoko/shared/simnet'
import type { BootProfiler } from './bootProfile.ts'
import { cleanSimCache, loadSimCache, probeSimCacheDir, saveSimCache, simCacheDir, simCacheKey, type SimCacheKey } from './simCache.ts'

export interface EventPlaces {
  readonly length: number
  /** エッジ番号 */
  idAt(i: number): number
  nameAt(i: number): string
}

export interface RoadBoot {
  net: RoadNetwork
  source: 'cache' | 'build' | 'legacy'
  events: EventPlaces
  buildingCoverage: BuildingCoverage | null
  /** 起動ログに出す説明 */
  notes: string[]
  /** TrafficSim などを作り終えた後に呼ぶ（従来経路だけ CSR への詰め替えをする） */
  afterSims: (holders: { refreshEdgeRefs(): void }[]) => void
}

export interface RoadInputs {
  dataDir: string
  networkFile: string
  network: Uint8Array
  buildingIndex: Uint8Array | null
}

export function readRoadInputs(dataDir: string): RoadInputs | null {
  const bin = join(dataDir, 'road', 'network.bin')
  const networkFile = existsSync(bin) ? bin : join(dataDir, 'road', 'network.json')
  if (!existsSync(networkFile)) return null
  let buildingIndex: Uint8Array | null = null
  try {
    buildingIndex = readFileSync(join(dataDir, 'bldg', 'index.json'))
  } catch (e) {
    console.warn('[イベント] 建物タイル索引が読めないため無建物地域の除外をしません', (e as Error).message)
  }
  return { dataDir, networkFile, network: readFileSync(networkFile), buildingIndex }
}

/** 立体の建物が入っている地域の判定（索引が読めなければ null で、全域を対象にする） */
export function coverageOf(inputs: RoadInputs): BuildingCoverage | null {
  if (!inputs.buildingIndex) return null
  try {
    const index = JSON.parse(new TextDecoder().decode(inputs.buildingIndex))
    return index.tiles?.length ? new BuildingCoverage(index) : null
  } catch (e) {
    console.warn('[イベント] 建物タイル索引が壊れているため無建物地域の除外をしません', (e as Error).message)
    return null
  }
}

export const cacheKeyOf = (inputs: RoadInputs): SimCacheKey =>
  simCacheKey({ network: inputs.network, buildingIndex: inputs.buildingIndex })

export function buildImage(inputs: RoadInputs, coverage: BuildingCoverage | null, onPhase?: (name: string, input: number, output: number) => void): SimImage {
  return buildSimImage(inputs.network, { isEventArea: coverage ? (x, z) => coverage.hasBuildings(x, z) : undefined, onPhase })
}

const mb = (n: number) => Math.round(n / 1048576)

/** 子プロセス（simCacheCli.ts build）にキャッシュを作らせる。できなければ理由を返す */
function buildInChild(env: NodeJS.ProcessEnv, dataDir: string, dir: string): string | null {
  const cli = fileURLToPath(new URL('./simCacheCli.ts', import.meta.url))
  const r = spawnSync(process.execPath, [cli, 'build'], {
    env: { ...env, DATA_DIR: dataDir, SIM_CACHE_DIR: dir }, stdio: ['ignore', 'inherit', 'inherit'],
  })
  if (r.error) return r.error.message
  return r.status === 0 ? null : r.signal ? `シグナル ${r.signal} で終了` : `終了コード ${r.status}`
}

export function bootRoads(inputs: RoadInputs, prof: BootProfiler, env: NodeJS.ProcessEnv = process.env, shared = false): RoadBoot {
  const notes: string[] = []
  const coverage = coverageOf(inputs)
  prof.mark('building-index')
  const fromImage = (image: SimImage, source: 'cache' | 'build'): RoadBoot => {
    const net = networkFromSimImage(image)
    const list = new EventCandidates(image)
    prof.mark('network-views', image.meta.allEdges, Object.keys(image.sections).length)
    return {
      net, source, notes, buildingCoverage: coverage,
      events: { length: list.length, idAt: (i) => list.ids[i], nameAt: (i) => list.nameAt(i) },
      afterSims: () => {},
    }
  }
  // SIM_NETWORK=legacy は、問題の切り分け用に従来の構築を強制する
  if (inputs.networkFile.endsWith('.bin') && env.SIM_NETWORK !== 'legacy') {
    const dir = simCacheDir(env)
    let key: SimCacheKey | null = null
    if (dir) {
      try {
        key = cacheKeyOf(inputs)
        prof.mark('cache-key', inputs.network.length)
        const hit = loadSimCache(dir, key, shared)
        prof.mark('cache-load', hit.image ? hit.bytes : 0, hit.image ? hit.image.meta.allEdges : 0)
        if (hit.image) {
          notes.push(`[キャッシュ] 道路網キャッシュを使いました（${key.id}・${mb(hit.bytes)}MB・${dir}）`)
          return fromImage(hit.image, 'cache')
        }
        notes.push(`[キャッシュ] 道路網キャッシュを使えないため作り直しました（${hit.reason}・${key.id}・${dir}）`)
        const blocked = probeSimCacheDir(dir, inputs.network.length)
        if (blocked !== null) {
          // 書けない置き場のために作り直しを2回しない
          notes.push(`[キャッシュ] 置き場へ書けないため、キャッシュを作りません（${blocked}・${dir}）。起動はこのまま続けますが、次回も作り直します`)
          key = null
        } else if (env.SIM_BUILD_INPROCESS !== '1') {
          console.log(`[キャッシュ] 道路網キャッシュを作ります（${hit.reason}）。地図や処理の更新後の1回だけで、次の起動からは数秒です`)
          const failed = buildInChild(env, inputs.dataDir, dir)
          prof.mark('child-build')
          if (failed === null) {
            const made = loadSimCache(dir, key, shared)
            prof.mark('cache-load', made.image ? made.bytes : 0, made.image ? made.image.meta.allEdges : 0)
            if (made.image) return fromImage(made.image, 'build')
            notes.push(`[キャッシュ] 作ったキャッシュを読めませんでした（${made.reason}）`)
          } else notes.push(`[キャッシュ] 子プロセスでの構築に失敗しました（${failed}）。このプロセスで構築します`)
        }
      } catch (e) {
        notes.push(`[キャッシュ] 道路網キャッシュを確認できませんでした（${(e as Error).message}）`)
      }
    } else notes.push('[キャッシュ] SIM_CACHE_DIR が無効のため、道路網キャッシュを使いません')
    try {
      const image = buildImage(inputs, coverage, (name, input, output) => prof.mark(name, input, output))
      if (dir && key) {
        const saved = saveSimCache(dir, key, image)
        prof.mark('cache-save', image.meta.allEdges, saved.ok ? saved.bytes : 0)
        if (saved.ok) {
          notes.push(`[キャッシュ] 道路網キャッシュを保存しました（${mb(saved.bytes)}MB）。次回の起動から使います`)
          const removed = cleanSimCache(dir, key)
          if (removed.length) notes.push(`[キャッシュ] 古いキャッシュを消しました: ${removed.join('、')}`)
        } else notes.push(`[キャッシュ] 保存できませんでした（${saved.reason}）。起動はこのまま続けますが、次回も作り直します`)
      }
      return fromImage(image, 'build')
    } catch (e) {
      notes.push(`[起動] 直接構築できないため従来の構築に切り替えました（${(e as Error).message}）`)
      prof.mark('direct-build-failed')
    }
  }
  return legacyBoot(inputs, coverage, prof, notes)
}

/** 従来の構築。値は同じで、時間とメモリが多くかかる（一都三県では --max-old-space-size=6144 が要る） */
function legacyBoot(inputs: RoadInputs, coverage: BuildingCoverage | null, prof: BootProfiler, notes: string[]): RoadBoot {
  const read = (): NetworkData => inputs.networkFile.endsWith('.bin')
    ? decodeNetwork(inputs.network)
    : (JSON.parse(new TextDecoder().decode(inputs.network)) as NetworkData)
  const net = new RoadNetwork(read(), { simOnly: true })
  prof.mark('legacy-network-build', inputs.network.length, net.allEdgeCount)
  // 詰め替えで name / ref を捨てる前に、候補の番号と名前だけを写す（Edge を抱え続けない）
  const ids: number[] = [], names: string[] = []
  for (const e of net.edges) {
    if (!e.sim || e.kind === 'motorway' || e.kind === 'service' || e.link || e.tunnel || e.length < 60 || e.next.length === 0) continue
    if (coverage && !coverage.hasBuildings(e.cx, e.cz)) continue
    ids.push(e.id)
    names.push(e.name || e.ref || '一般道')
  }
  prof.mark('event-candidates', net.edgeCount, ids.length)
  return {
    net, source: 'legacy', notes, buildingCoverage: coverage,
    events: { length: ids.length, idAt: (i) => ids[i], nameAt: (i) => names[i] },
    afterSims: (holders) => {
      net.compactForSimulation()
      for (const h of holders) h.refreshEdgeRefs()
      prof.mark('legacy-compact', net.allEdgeCount)
    },
  }
}
