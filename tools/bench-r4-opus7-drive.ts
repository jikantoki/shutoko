/**
 * 実データの道路タイルで「首都高を走る・遠くへジャンプする・メモリが圧迫する」を
 * 早送りし、先読みの範囲の決め方（変更前／R4）を比べる（R4 Opus7）。
 *
 * RegionStream・タイル・道路網は本物。描画はなく、1枚の統合にかかる時間
 * （統合後の更新を含む）だけを仮に置く。そのため fps ではなく、
 *   - 表示半径の中に道路タイルが無かった時間（＝欠けたまま走った時間）
 *   - 取得・統合した枚数（少ないほど裏の処理が軽い）
 *   - 表示中の路面を作り直した統合の回数（統合は中心から2,600m以内の路面を捨てて作り直す）
 *   - 止まってから先読みが終わるまでの時間（収束）
 * を見る。
 *
 * 使い方: node --experimental-transform-types tools/bench-r4-opus7-drive.ts
 */
import { readFileSync } from 'node:fs'
import { NetworkTileLoader, RoadNetwork, decodeNetwork, networkTilesInRadius, type Edge, type NetworkTilesManifest } from '../packages/shared/src/index.ts'
import { RegionStream, type StreamArea } from '../apps/client/src/game/regionStream.ts'
import { streamProfileFor } from '../apps/client/src/game/memoryGuard.ts'
import { REBUILD_REACH_M, R4Streaming } from '../apps/client/src/game/streaming/r4/index.ts'

const DIR = new URL('../apps/client/public/data/road/tiles/', import.meta.url)
const bin = async (f: string) => {
  const b = readFileSync(new URL(f, DIR))
  return decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
}
const manifest = JSON.parse(readFileSync(new URL('manifest.json', DIR), 'utf8')) as NetworkTilesManifest
const START = { x: -132, z: -359 }

async function world(at: { x: number; z: number }) {
  const loader = new NetworkTileLoader(manifest, (_k, f) => bin(f), () => bin(manifest.coarse.file))
  const coarse = (await loader.loadCoarse())!
  await loader.ensureAreas([{ x: at.x, z: at.z, radius: 3500 }])
  return { net: new RoadNetwork(loader.data()), loader, coarseIds: new Set(coarse.edges.map((e) => e.id)) }
}

/** 首都高を本線沿いにたどった点列（なるべくまっすぐ・ランプを避ける） */
function expressway(net: RoadNetwork, needM: number): number[] {
  const line = (first: Edge) => {
    const pts: number[] = []
    const seen = new Set<number>()
    let e: Edge | undefined = first
    let len = 0
    while (e && !seen.has(e.id) && len < needM) {
      seen.add(e.id)
      for (let i = 0; i < e.pointCount; i++) pts.push(e.xs[i], e.zs[i])
      len += e.length
      const next = e.next.map((id) => net.edgeById(id)).filter((n): n is Edge => !!n && n.kind === 'motorway')
      e = next.find((n) => !n.link) ?? next[0]
    }
    return { pts, len }
  }
  const starts = net.edges.filter((e) => e.kind === 'motorway' && !e.link)
    .map((e) => ({ e, d: Math.hypot(e.cx - START.x, e.cz - START.z) })).filter((s) => s.d < 3000).sort((a, b) => a.d - b.d)
  let best = { pts: [] as number[], len: 0 }
  for (const s of starts.slice(0, 200)) {
    const l = line(s.e)
    if (l.len > best.len) best = l
    if (best.len >= needM) break
  }
  return best.pts
}

interface Case { name: string; quality: 'low' | 'mid' | 'high'; roadRadius: number; mem: number; kmh: number; secPerTile: number; distM: number; jumps?: { x: number; z: number }[]; pressureAt?: number }

async function run(c: Case, r4: boolean) {
  const { net, loader, coarseIds } = await world(START)
  const profileAt = (stage: 0 | 1 | 2) => streamProfileFor({ level: c.quality, mode: 'auto' as never, deviceMemoryGb: c.mem, heapLimitBytes: null, stage })
  let stage: 0 | 1 | 2 = 0
  let profile = profileAt(0)
  const path = expressway(net, c.distM)
  let x = path[0], z = path[1]
  let done = 0, rebuilt = 0, underfoot = 0, driving = true
  const stream = new RegionStream(net, loader, manifest, coarseIds, loader.residentKeys(), profile, { onIntegrated: (_r, _k, cx, cz) => {
    done++
    const d = Math.hypot(cx - x, cz - z) - REBUILD_REACH_M - 710
    if (driving && d < c.roadRadius) rebuilt++
    if (driving && d < 0) underfoot++
  }, onEvict: () => {} })
  const have = (stream as unknown as { integratedKeys: Set<string> }).integratedKeys
  const r = new R4Streaming()
  const v = c.kmh / 3.6
  let fx = 1, fz = 0, seg = 0, along = 0, driven = 0
  let t = 0, nextTile = 0, missing = 0, worst = 0, peak = 0, speed = v
  const TICK = 0.5
  const missingNow = () => networkTilesInRadius(x, z, c.roadRadius, manifest.tileSize).filter((k) => loader.hasTile(k) && !have.has(k)).length
  const backlog = () => { const s = stream.stats(); return s.pendingFetch + s.pendingIntegrate }
  const tick = async () => {
    t += TICK
    const desired: StreamArea[] = []
    const protectedAreas: StreamArea[] = [{ x, z, radius: 0 }]
    if (r4) {
      r.observeTiles(t, done, backlog())
      const plan = r.planAreas({ x, z, forwardX: fx, forwardZ: fz, speed, roadRadius: c.roadRadius, prefetchRadius: profile.prefetchRadius, memoryStage: stage, route: null, offRoute: false })
      desired.push(...plan.areas)
      for (const a of plan.areas) if (a.kind === 'ahead') protectedAreas.push({ x: a.x, z: a.z, radius: 0 })
    } else {
      // 変更前の Game.streamAreas と同じ
      const lead = Math.min(2500, speed * 45)
      const pr = profile.prefetchRadius
      desired.push({ x, z, radius: Math.min(750, pr), priority: 0 }, { x, z, radius: pr, priority: 2 }, { x: x + fx * lead, z: z + fz * lead, radius: pr * 0.75, priority: 1 })
      protectedAreas.push({ x: x + fx * lead, z: z + fz * lead, radius: pr * 0.5 })
    }
    stream.updateDesired(desired, protectedAreas, new Set(), x, z)
    if (r4 && r.shouldRelease(stage, false)) (stream as unknown as { releaseReservations?: () => number }).releaseReservations?.()
    await new Promise((res) => setImmediate(res))
    while (nextTile <= t) {
      if (stream.stats().fetchedWaiting) stream.step(1e9, 1)
      nextTile += c.secPerTile
      await new Promise((res) => setImmediate(res))
    }
    if (Math.floor(t) === t) stream.evict(x, z)
    const m = missingNow()
    if (m) missing += TICK
    worst = Math.max(worst, m)
    peak = Math.max(peak, stream.stats().residentTiles)
  }
  const settle = async () => {
    const from = t
    speed = 0
    while (backlog() && t - from < 900) await tick()
    return t - from
  }
  while (driven < c.distM && seg + 3 < path.length) {
    let move = v * TICK
    while (move > 0 && seg + 3 < path.length) {
      const dx = path[seg + 2] - path[seg], dz = path[seg + 3] - path[seg + 1]
      const len = Math.hypot(dx, dz)
      const go = Math.min(move, len - along)
      along += go; driven += go; move -= go
      if (len > 0) { fx = dx / len; fz = dz / len; x = path[seg] + fx * along; z = path[seg + 1] + fz * along }
      if (along >= len - 1e-6) { seg += 2; along = 0 }
    }
    if (c.pressureAt !== undefined && driven >= c.pressureAt && stage === 0) { stage = 2; profile = profileAt(2); stream.setProfile(profile) }
    await tick()
  }
  const s0 = stream.stats()
  driving = false
  const driveMissing = missing
  const driveSettle = await settle()
  const jumps: string[] = []
  for (const j of c.jumps ?? []) {
    // ジャンプ準備（半径2,200m）は変更していない共通の経路
    let ready = false
    const from = t
    void stream.prepareArea(j.x, j.z, 2200, 0).then(() => { ready = true })
    while (!ready && t - from < 300) await tick()
    const prep = t - from
    x = j.x; z = j.z
    const m0 = missing
    const back = await settle()
    jumps.push(`準備${prep.toFixed(0)}秒・欠け${(missing - m0).toFixed(1)}秒・収束${back.toFixed(0)}秒`)
  }
  const s = stream.stats()
  stream.dispose()
  return { rebuilt, underfoot, driven, driveMissing, worst, driveTiles: s0.fetchStartedTiles, driveSettle, jumps, tiles: s.fetchStartedTiles, peak, edges: s.residentEdges, failed: s.failedTiles }
}

const JUMPS = [{ x: -9000, z: -1500 }, { x: 14_000, z: 9000 }, { x: -20_000, z: 24_000 }, START]
const cases: Case[] = [
  { name: '高画質・100km/h・1枚0.5秒', quality: 'high', roadRadius: 2200, mem: 8, kmh: 100, secPerTile: 0.5, distM: 6000, jumps: JUMPS },
  { name: '高画質・100km/h・1枚3秒（遅い）', quality: 'high', roadRadius: 2200, mem: 8, kmh: 100, secPerTile: 3, distM: 6000, jumps: JUMPS },
  { name: '高画質・180km/h・1枚3秒', quality: 'high', roadRadius: 2200, mem: 8, kmh: 180, secPerTile: 3, distM: 10_000 },
  { name: '高画質・途中で圧迫（段階2）', quality: 'high', roadRadius: 2200, mem: 8, kmh: 100, secPerTile: 3, distM: 6000, pressureAt: 2000 },
  { name: '中画質・80km/h・1枚3秒', quality: 'mid', roadRadius: 1500, mem: 8, kmh: 80, secPerTile: 3, distM: 6000 },
  { name: '低画質・80km/h・1枚5秒', quality: 'low', roadRadius: 600, mem: 4, kmh: 80, secPerTile: 5, distM: 6000, jumps: JUMPS },
]
for (const c of cases) {
  console.log(`\n${c.name}`)
  for (const r4 of [false, true]) {
    const o = await run(c, r4)
    console.log(`  ${r4 ? 'R4    ' : '変更前'} ${(o.driven / 1000).toFixed(1)}km 走行中の取得${String(o.driveTiles).padStart(3)}枚 欠け${o.driveMissing.toFixed(1)}秒（最大${o.worst}枚） 表示中の作り直し${o.rebuilt}回（足元${o.underfoot}回） 停車後の収束${o.driveSettle.toFixed(0)}秒 常駐の最大${o.peak}枚 失敗${o.failed}`)
    if (o.jumps.length) console.log(`         ジャンプ: ${o.jumps.join(' / ')}（合計取得${o.tiles}枚）`)
  }
}
