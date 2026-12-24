/**
 * MOB の動き（車線変更・右左折・通信の揺れ）の数値計測。docs/r3-claude-mob-realism.md の表はこれで出す。
 *
 * 本物の TrafficSim（サーバーと同じコード）を動かし、5Hz の交通データを TrafficRenderer に渡して、
 * 描かれた姿勢（obstacles = 当たり判定に使う位置と同じ値）を毎フレーム測る。時計は仮想時刻なので、
 * 計測機の速さに結果が左右されない（CPU 時間だけは実時間で測る）。
 *
 * 使い方:
 *   node --experimental-transform-types tools/bench-r3-mob-realism.ts [--scene all] [--fps 60] [--sec 60] [--json out.json]
 *   RENDERER=/path/to/old/TrafficRenderer.ts node --experimental-transform-types tools/bench-r3-mob-realism.ts
 *                                              変更前のコードを同じ条件で測る（git worktree 等で用意する）
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  RoadNetwork, TrafficSim, VEHICLE_TYPES, createSample, decodeNetwork, decodeTraffic, encodeSimsNearMulti, isBicycleType, mergeNetworkData,
  networkTilesInRadius, type NetworkData, type NetworkTilesManifest, type TrafficSnapshot,
} from '../packages/shared/src/index.ts'
import { installDomStub } from './r3-mob-stub.ts'
import { makeNet, scenes, type SceneName } from './r3-mob-scenes.ts'

const args = process.argv.slice(2)
const opt = (n: string, d: string): string => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
installDomStub()
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const realNow = performance.now.bind(performance)
let clock = 1000
performance.now = () => clock

const { TrafficRenderer } = await import(
  process.env.RENDERER ? pathToFileURL(process.env.RENDERER).href : '../apps/client/src/game/vehicles/TrafficRenderer.ts'
) as typeof import('../apps/client/src/game/vehicles/TrafficRenderer.ts')
const { buildCar } = await import('../apps/client/src/game/vehicles/CarFactory.ts')
const axles = VEHICLE_TYPES.map((_, i) => {
  const g = buildCar(i)
  const f = Math.max(...g.wheelCenters.map((c) => c.x))
  const rs = g.wheelCenters.filter((c) => c.x < f - 0.1).map((c) => c.x)
  return { front: f, rear: rs.reduce((a, b) => a + b, 0) / rs.length }
})

export function loadArea(x: number, z: number, radius: number): RoadNetwork {
  const dir = join(root, 'apps/client/public/data/road/tiles')
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as NetworkTilesManifest
  const read = (f: string): NetworkData => { const b = readFileSync(join(dir, f)); return decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) }
  const keys = new Set(networkTilesInRadius(x, z, radius, manifest.tileSize))
  const tiles = manifest.tiles.filter((t) => keys.has(t.key) && existsSync(join(dir, t.file))).map((t) => read(t.file))
  return new RoadNetwork(mergeNetworkData(manifest, { ...tiles[0], edges: [], points: [] }, tiles))
}

interface Track {
  frames: number; x: number; z: number; h: number; yaw: number; ay: number; v: number; fresh: boolean
}
const wrap = (a: number): number => (a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a)
const pct = (a: number[], p: number): number => (a.length ? a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0)

interface Net { latency: number; jitter: number; loss: number }

/** 1つの場面を動かして測る */
export function run(net: RoadNetwork, sims: TrafficSim[], o: {
  sec: number; warm: number; fps: number; x: number; z: number; wire?: Net; compact?: boolean; seed?: number
}): Record<string, number> {
  const tr = new TrafficRenderer(net)
  tr.setNight(1)
  const dt = 1 / o.fps
  const wire = o.wire ?? { latency: 0, jitter: 0, loss: 0 }
  let rs = o.seed ?? 7
  const rnd = (): number => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff }
  for (const s of sims) s.setFocus([{ x: o.x, z: o.z }])
  for (let i = 0; i < o.warm * 10; i++) for (const s of sims) s.step(0.1)
  const tracks = new Map<number, Track>()
  const inbox: { at: number; snap: TrafficSnapshot }[] = []
  // 各 tick の本当の位置（描画との誤差を測る）
  const truth: Map<number, { e: number; s: number; l: number }>[] = []
  const truthTick: number[] = []
  const smp = createSample()
  const yaws: number[] = [], jumps: number[] = [], slips: number[] = [], ays: number[] = [], jerks: number[] = [], errs: number[] = [], errLat: number[] = []
  let big = 0, bigJump = 0, vehFrames = 0, lag = 0, lagN = 0, cpu = 0, frames = 0, warps = 0, overlap = 0, overlapN = 0, back = 0, stopShake = 0
  let tick = 0, time = 0
  const cpuFrames: number[] = []
  const total = Math.round(o.sec * o.fps)
  for (let f = 0; f < total; f++) {
    time += dt
    clock += dt * 1000
    while ((tick + 1) * 0.1 <= time + 1e-9) {
      for (const s of sims) s.step(0.1)
      tick++
      const m = new Map<number, { e: number; s: number; l: number }>()
      for (const s of sims) for (const v of s.vehicles) if (v.active) m.set(v.id, { e: v.edge, s: v.s, l: v.lane })
      truth.push(m); truthTick.push(sims[0].tick)
      if (truth.length > 20) { truth.shift(); truthTick.shift() }
      if (tick % 2 === 0) {
        const buf = encodeSimsNearMulti(net, sims, [{ x: o.x, z: o.z, compact: o.compact }], 1500)[0]
        if (rnd() >= wire.loss) inbox.push({ at: time + wire.latency + (rnd() - 0.5) * 2 * wire.jitter, snap: decodeTraffic(buf, net) })
      }
    }
    const t0 = realNow()
    for (let i = 0; i < inbox.length; i++) if (inbox[i].at <= time) { tr.setSnapshot(inbox[i].snap, time); inbox.splice(i--, 1) }
    tr.update(time, o.x, 0, o.z, 700, null)
    tr.setNight(1)
    const ms = realNow() - t0
    if (time > 3) { cpu += ms; frames++; cpuFrames.push(ms) }
    const rt = (tr as unknown as { renderT: number }).renderT
    if (time < 2) continue
    lag += sims[0].tick * 0.1 - rt + (time - tick * 0.1); lagN++
    const ti = truthTick.findIndex((t) => t * 0.1 > rt)
    const obs = tr.obstacles
    for (const ob of obs) {
      if (isBicycleType(ob.type)) continue
      const h = Math.atan2(ob.dz, ob.dx)
      const ax = axles[ob.type]
      const rx = ob.x + ob.dx * ax.rear, rz = ob.z + ob.dz * ax.rear
      const k = tracks.get(ob.id)
      if (k && k.frames === f - 1) {
        vehFrames++
        const dh = wrap(h - k.h)
        const mx = rx - k.x, mz = rz - k.z
        const d = Math.hypot(mx, mz)
        const yaw = dh / dt
        const v = d / dt
        jumps.push(Math.abs(dh) * 57.3)
        if (Math.abs(dh) * 57.3 > 15) big++
        bigJump = Math.max(bigJump, Math.abs(dh) * 57.3)
        if (d > 60 * dt + 1.5) warps++
        if (mx * ob.dx + mz * ob.dz < -0.02) back++
        if (ob.v < 0.01 && d > 0.004) stopShake++
        // 横滑り: 後車軸の移動の向きと車体の向きの差（旋回の中心は後車軸の延長にあるので、ここで測れば舵角に左右されない）
        if (v > 1 && d < 60 * dt + 1.5) slips.push(Math.abs(Math.atan2(mx * ob.dz - mz * ob.dx, mx * ob.dx + mz * ob.dz)) * 57.3)
        yaws.push(Math.abs(yaw) * 57.3)
        // 横加速度・ジャークは 0.1 秒の移動平均で見る（フレームレートの違いで値が変わらないように）
        const w = 1 - Math.exp(-dt / 0.1)
        const ay = k.ay + (v * yaw - k.ay) * w
        ays.push(Math.abs(ay))
        if (!k.fresh) jerks.push(Math.abs(ay - k.ay) / dt)
        k.ay = ay; k.fresh = false
      } else if (k) { k.ay = 0; k.fresh = true }
      const tk = k ?? ({ ay: 0, fresh: true } as Track)
      tk.frames = f; tk.x = rx; tk.z = rz; tk.h = h
      if (!k) tracks.set(ob.id, tk)
      if (ti > 0 && f % 6 === 0) {
        const a = truth[ti - 1].get(ob.id), b = truth[ti].get(ob.id)
        if (a && b && a.e === b.e) {
          const u = (rt - truthTick[ti - 1] * 0.1) / 0.1
          const e = net.allEdgeById(a.e)!
          net.sample(e, a.s + (b.s - a.s) * u, RoadNetwork.laneOffset(e, Math.min(b.l, e.simLanes - 1)), smp)
          const half = VEHICLE_TYPES[ob.type].length / 2
          const qx = ob.x + ob.dx * half - smp.x, qz = ob.z + ob.dz * half - smp.z
          errs.push(Math.hypot(qx, qz))
          errLat.push(Math.abs(-qx * smp.dz + qz * smp.dx))
        }
      }
    }
    // 描いた車どうしの重なり（中心線を円で近似）
    if (f % 15 === 0) for (let i = 0; i < obs.length; i++) for (let j = i + 1; j < obs.length; j++) {
      const p = obs[i], q = obs[j]
      if (isBicycleType(p.type) || isBicycleType(q.type) || Math.abs(p.y - q.y) > 2.5) continue
      const dx = p.x - q.x, dz = p.z - q.z
      if (dx * dx + dz * dz > 150) continue
      overlapN++
      let hit = false
      for (const u of [-1, -0.33, 0.33, 1]) for (const w of [-1, -0.33, 0.33, 1]) {
        const a = u * (p.len / 2 - p.width / 2), b = w * (q.len / 2 - q.width / 2)
        if (Math.hypot(dx + p.dx * a - q.dx * b, dz + p.dz * a - q.dz * b) < (p.width + q.width) / 2 - 0.25) hit = true
      }
      if (hit) overlap++
    }
  }
  const n = Math.max(1, vehFrames)
  const st = (tr as unknown as { motionStats?: Record<string, number> }).motionStats
  return {
    台数: Math.round(n / Math.max(1, total)), 最大の向き変化_度per1f: bigJump, 向き15度超の回数: big,
    yaw_p99: pct(yaws, 0.99), yaw_max: pct(yaws, 1), 横滑り角_p99: pct(slips, 0.99), 横滑り角_max: pct(slips, 1),
    横加速度_p99: pct(ays, 0.99), 横加速度_max: pct(ays, 1), ジャーク_p99: pct(jerks, 0.99), ジャーク_max: pct(jerks, 1),
    誤差_p50: pct(errs, 0.5), 誤差_p95: pct(errs, 0.95), 横誤差_p95: pct(errLat, 0.95), 誤差_max: pct(errs, 1),
    描画の遅れ_ms: (lag / lagN) * 1000, ワープ: warps, 後退フレーム: back, 停車中の揺れ: stopShake,
    重なりper1万: (overlap / Math.max(1, overlapN)) * 1e4, CPU_ms: cpu / Math.max(1, frames), CPU_p99: pct(cpuFrames, 0.99), 描画台数: tr.visibleCount,
    ...(st ? { 道筋: st.paths, 置き直し: st.resets, 作り直し: st.builds, 照射: st.beams } : {}),
  }
}

const main = async (): Promise<void> => {
  const which = opt('--scene', 'all')
  const fps = Number(opt('--fps', '60'))
  const sec = Number(opt('--sec', '60'))
  const out: Record<string, Record<string, number>> = {}
  const show = (name: string, r: Record<string, number>): void => {
    out[name] = r
    console.log(`\n[${name}]`)
    console.log(Object.entries(r).map(([k, v]) => `${k} ${Number.isInteger(v) ? v : v.toFixed(v < 10 ? 3 : 1)}`).join(' / '))
  }
  for (const [name, def] of Object.entries(scenes)) {
    if (which !== 'all' && which !== 'synthetic' && which !== name) continue
    const net = makeNet(def)
    const sims = def.sims(net)
    show(name, run(net, sims, { sec, warm: 20, fps, x: def.x, z: def.z }))
  }
  if (which === 'all' || which === 'real' || which === 'wire') {
    // 銀座（首都高 C1・数寄屋橋・複数車線の交差点が密集）と、江東区の住宅街まじりの一般道
    for (const [name, x, z] of [['実データ・銀座', 300, 900], ['実データ・錦糸町', 4600, -1900]] as const) {
      const net = loadArea(x, z, 1500)
      const mk = (): TrafficSim[] => [
        new TrafficSim(net, { count: 500, seed: 3 }),
        new TrafficSim(net, { count: 1800, mode: 'ground', idBase: 1_000_000, seed: 4 }),
        new TrafficSim(net, { count: 100, mode: 'bicycle', idBase: 2_000_000, seed: 5 }),
      ]
      if (which !== 'wire') show(name, run(net, mk(), { sec, warm: 40, fps, x, z, compact: true }))
      if (name === '実データ・銀座' && which !== 'real') {
        for (const [w, wire] of [['遅延100ms±80ms', { latency: 0.1, jitter: 0.08, loss: 0 }], ['欠落10%・遅延100ms±80ms', { latency: 0.1, jitter: 0.08, loss: 0.1 }], ['欠落30%', { latency: 0.05, jitter: 0.02, loss: 0.3 }]] as [string, Net][])
          show(`${name}（${w}）`, run(net, mk(), { sec, warm: 40, fps, x, z, compact: true, wire }))
      }
    }
  }
  const j = opt('--json', '')
  if (j) writeFileSync(j, JSON.stringify(out, null, 1))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
export type { SceneName }
