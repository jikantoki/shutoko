/**
 * 実際の首都高の道路データ（都心環状線・湾岸線・中央環状線）を、キーボードと同じ「押す・離す」だけの操作で走る検証。
 * 道路の索引・壁・勾配は本物、描画と MOB はなし。車線からの外れ・壁への接触・横揺れ・車体の動きを数値で見る。
 * 変更前と比べるときは ROOT に変更前のソースの場所を渡す（合否は判定しない）。
 *
 * 使い方: node --experimental-transform-types tools/test-r3-shutoko-drive.ts
 */
import { readFileSync } from 'node:fs'
import type { CarModel, Edge, EdgeData } from '../packages/shared/src/index.ts'
import type { InputState } from '../apps/client/src/game/input/Input.ts'

const compare = process.env.ROOT
const here = new URL('..', import.meta.url).pathname
const root = compare ?? here
const ctx: object = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx), set: () => true })
;(globalThis as Record<string, unknown>).document = { createElement: () => ({ width: 1, height: 1, getContext: () => ctx, style: {} }) }
const shared = (await import(`${root}/packages/shared/src/index.ts`)) as typeof import('../packages/shared/src/index.ts')
const { decodeNetwork } = (await import(`${root}/packages/shared/src/networkCodec.ts`)) as typeof import('../packages/shared/src/networkCodec.ts')
const { PlayerCar } = (await import(`${root}/apps/client/src/game/vehicles/PlayerCar.ts`)) as typeof import('../apps/client/src/game/vehicles/PlayerCar.ts')
const { RoadIndex } = (await import(`${root}/apps/client/src/game/world/RoadIndex.ts`)) as typeof import('../apps/client/src/game/world/RoadIndex.ts')
const { RoadLayout } = (await import(`${root}/apps/client/src/game/world/RoadLayout.ts`)) as typeof import('../apps/client/src/game/world/RoadLayout.ts')

// 首都高の主な区間だけを取り出す（全体を読むとメモリを使いすぎる）
const all = decodeNetwork(readFileSync(`${here}/apps/client/public/data/road/tiles/coarse.bin`) as unknown as Uint8Array)
const near = (e: EdgeData) => Math.hypot(e.pts[0], e.pts[2]) < 16000
const net = new shared.RoadNetwork({ ...all, points: [], turns: [], edges: all.edges.filter((e) => e.kind === 'motorway' && near(e)) } as never)
const index = new RoadIndex(net)
const layout = new RoadLayout(net)
const DT = 1 / 120

/** 同じ路線名の道を、終わりまで順につないだ走行経路（周回するものは1周） */
function routeOf(name: string, skip = 0, max = 15000): Edge[] {
  let best: Edge[] = []
  let bestLen = 0
  const starts = net.edges.filter((e) => e.name === name)
  const used = new Set<number>()
  const found: { r: Edge[]; len: number }[] = []
  for (const s of starts) {
    if (used.has(s.id)) continue
    const r: Edge[] = []
    let e: Edge | undefined = s
    let len = 0
    const seen = new Set<number>()
    while (e && !seen.has(e.id) && len < max) {
      seen.add(e.id)
      used.add(e.id)
      r.push(e)
      len += e.length
      const i = e.pointCount - 1
      const dx = e.xs[i] - e.xs[i - 1], dz = e.zs[i] - e.zs[i - 1]
      let next: Edge | undefined, top = 0.5
      for (const id of e.next) {
        const n = net.edgeById(id)
        if (!n || n.name !== name) continue
        const ax = n.xs[1] - n.xs[0], az = n.zs[1] - n.zs[0]
        const cos = (dx * ax + dz * az) / (Math.hypot(dx, dz) * Math.hypot(ax, az) || 1)
        if (cos > top) { top = cos; next = n }
      }
      e = next
    }
    found.push({ r, len })
  }
  found.sort((a, b) => b.len - a.len)
  const pick = found[skip] ?? found[0]
  if (pick) { best = pick.r; bestLen = pick.len }
  if (bestLen < 2000) throw new Error(`${name} の経路が短すぎます（${bestLen.toFixed(0)}m）`)
  return best
}
/** 経路を5mごとの点に。中心線から左端・右端の車線の中央までずらし、折れをならす */
function line(route: Edge[], side: 'left' | 'right'): { x: number[]; z: number[]; k: number[]; start: Edge } {
  const x: number[] = [], z: number[] = []
  const s = shared.createSample()
  for (const e of route) for (let d = 0; d < e.length; d += 5) {
    net.sample(e, d, shared.RoadNetwork.laneOffset(e, side === 'left' ? 0 : e.lanes - 1), s)
    x.push(s.x)
    z.push(s.z)
  }
  // 車線数の変わり目の段と、中心線の細かな折れを人がなぞる線にする
  const smooth = (a: number[]) => a.map((_, i) => { let t = 0, n = 0; for (let j = Math.max(0, i - 6); j <= Math.min(a.length - 1, i + 6); j++) { t += a[j]; n++ } return t / n })
  const sx = smooth(smooth(x)), sz = smooth(smooth(z))
  const k = sx.map((_, i) => {
    const a = Math.max(0, i - 4), b = Math.min(sx.length - 1, i + 4)
    const m = Math.round((a + b) / 2)
    const h1 = Math.atan2(sz[m] - sz[a], sx[m] - sx[a]), h2 = Math.atan2(sz[b] - sz[m], sx[b] - sx[m])
    const d = Math.atan2(Math.sin(h2 - h1), Math.cos(h2 - h1))
    return d / (Math.max(1, (b - a) / 2) * 5)
  })
  return { x: sx, z: sz, k, start: route[0] }
}
const plate = { region: '品川', classNo: '330', kana: 'さ', number: '1234', kind: 'private' }
const BASE: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }

function drive(model: CarModel, L: ReturnType<typeof line>, cruise: number, wet = 0) {
  const car = new PlayerCar(index, layout, model, '#ffffff', plate as never, shared.sanitizeCarOptions({}, 'sedan'))
  car.wetness = wet
  car.placeAt(L.x[4], L.start.ys[0], L.z[4], Math.atan2(-(L.z[6] - L.z[4]), L.x[6] - L.x[4]))
  let at = 4, off = 0, offSum = 0, n = 0, hits = 0, bumped = false, sq = 0, presses = 0, last = 0, beta = 0, far = 0, gap = 0, pitch = 0, heave = 0, shaken = 0, t = 0
  const seenLat: number[] = [], seenWant: number[] = []
  const body = (car as unknown as { suspension: { pitch: number; heave: number } }).suspension
  const comfy = wet ? 3.4 : 4.2
  for (let i = 0; i < 120 * 900; i++, t += DT) {
    const p = car.position
    while (at < L.x.length - 2 && (L.x[at + 1] - p.x) ** 2 + (L.z[at + 1] - p.z) ** 2 <= (L.x[at] - p.x) ** 2 + (L.z[at] - p.z) ** 2) at++
    if (at > L.x.length - 40) break
    const v = Math.max(3, car.speed)
    // 先を見る（約0.9秒先の車線の中央へ向かうのに要る曲がり方）
    const ahead = Math.min(L.x.length - 1, at + Math.max(2, Math.round((v * 0.9) / 5)))
    const dx = L.x[ahead] - p.x, dz = L.z[ahead] - p.z
    const right = -dx * car.forwardZ + dz * car.forwardX
    const want = Math.max(-8, Math.min(8, (2 * v * v * right) / (dx * dx + dz * dz)))
    // カーブに合わせた速さ（4秒先まで見て、手前で落とす）
    let goal = cruise / 3.6
    for (let j = at; j < Math.min(L.k.length, at + Math.round((v * 4) / 5)); j++) {
      const lim = Math.sqrt(comfy / Math.max(1e-5, Math.abs(L.k[j])))
      goal = Math.min(goal, Math.sqrt(lim * lim + 2 * 2.5 * Math.max(0, (j - at) * 5 - 10)))
    }
    seenWant.push(want)
    // 見て・感じてから手が動くまで約0.13秒
    const w = seenWant[Math.max(0, i - 16)], a = seenLat[i - 16] ?? 0
    const key = a < w - 0.7 ? 1 : a > w + 0.7 ? -1 : 0
    // 逆向きのキーは、必要な曲がり方と逆に大きく行き過ぎたときだけ
    const steer = key * w < 0 && Math.abs(a - w) < 2.5 ? 0 : key
    if (steer !== last && steer) presses++
    last = steer
    const h0 = car.heading
    car.update(DT, { ...BASE, steer, throttle: car.speed < goal - 0.3 ? 0.6 : car.speed < goal ? 0.25 : 0, brake: car.speed > goal + 1.2 ? 0.35 : 0 }, [])
    const lat = ((h0 - car.heading) / DT) * car.speed
    seenLat.push(lat)
    if (t > 6) {
      // 車線の中央の線からの垂直な距離
      const tx = L.x[at + 1] - L.x[at - 1], tz = L.z[at + 1] - L.z[at - 1]
      const e = Math.abs((car.position.x - L.x[at]) * -tz + (car.position.z - L.z[at]) * tx) / Math.hypot(tx, tz)
      off = Math.max(off, e)
      offSum += e
      if (e > 2.4) far++
      sq += (lat - want) ** 2
      n++
      beta = Math.max(beta, car.speed > 5 ? Math.abs(Math.atan2(-car.vx * car.forwardZ + car.vz * car.forwardX, car.speed)) * 57.3 : 0)
      const hit = index.query(car.position.x, car.position.z, car.position.y, 3)
      if (hit) gap = Math.max(gap, Math.abs(hit.y - car.position.y))
      pitch = Math.max(pitch, Math.abs(body.pitch) * 57.3)
      const lift = Math.abs(body.heave) * 1000
      heave = Math.max(heave, lift)
      if (lift > 20) shaken++
    }
    const c = car.crashed > 0.05
    if (c && !bumped) hits++
    bumped = c
    if (!Number.isFinite(car.position.x + car.heading + car.speed)) throw new Error(`${model}: 値が壊れた`)
  }
  return { km: (at * 5) / 1000, kmh: ((at - 4) * 5 * 3.6) / t, off: offSum / n, max: off, out: (far / n) * 100, hits, wobble: Math.sqrt(sq / n), presses: presses / t, beta, gap: gap * 100, pitch, heave, shaken: (shaken / n) * 100, done: at > L.x.length - 60 }
}
let failed = 0
const check = (ok: boolean, msg: string) => { if (compare) return; if (!ok) { failed++; console.log(`NG: ${msg}`) } }
const courses: [string, ReturnType<typeof line>, number][] = [
  ['都心環状線', line(routeOf('首都高速都心環状線', 0), 'left'), 80],
  ['都心環状線（逆回り）', line(routeOf('首都高速都心環状線', 1), 'left'), 80],
  ['湾岸線', line(routeOf('首都高速湾岸線'), 'right'), 120],
  ['中央環状線', line(routeOf('首都高速中央環状線'), 'right'), 100],
]
console.log('| 区間 | 車種 | 距離km | 平均km/h | 外れ平均m | 外れ最大m | 車線外% | 接触 | 横揺れm/s² | キー回/秒 | 横滑り° | 接地cm | 前後傾き° | 上下mm | 揺れ時間% |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
const only = process.env.ONLY?.split(',')
for (const [name, L, v] of courses) for (const [m, wet] of [['coupe', 0], ['sedan', 0], ['compact-sport', 0], ['kei-wagon', 0], ['one-box', 0], ['bike', 0], ['sedan', 1]] as [CarModel, number][]) {
  if (only && !(only.includes(m) && only.includes(name))) continue
  const r = drive(m, L, v, wet)
  console.log(`| ${name} | ${m}${wet ? '（雨）' : ''} | ${r.km.toFixed(1)} | ${r.kmh.toFixed(0)} | ${r.off.toFixed(2)} | ${r.max.toFixed(2)} | ${r.out.toFixed(1)} | ${r.hits} | ${r.wobble.toFixed(1)} | ${r.presses.toFixed(1)} | ${r.beta.toFixed(1)} | ${r.gap.toFixed(0)} | ${r.pitch.toFixed(1)} | ${r.heave.toFixed(0)} | ${r.shaken.toFixed(1)} |`)
  check(r.done, `${name} ${m}: 最後まで走れる`)
  // 都心環状線は車線数の変わり目で左端の車線が壁に寄り、なぞる線そのものが壁に触れる所がある（変更前の車でも同じ）
  if (!r.hits) check(r.beta < 6, `${name} ${m}: 車体が振られない（${r.beta.toFixed(1)}°）`)
  check(r.off < 0.5, `${name} ${m}: 車線の中を走れる（平均 ${r.off.toFixed(2)}m）`)
}
if (failed) { console.error(`${failed}件 失敗`); process.exit(1) }
if (!compare) console.log('全部OK')
