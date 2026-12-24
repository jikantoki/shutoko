/**
 * 密度モデルの先行計算（apps/server/src/densityThread.ts）の検証。
 *
 * 別スレッドで次の1歩を先に進めても、同じスレッドで計算した場合と、車・密度・信号の感応制御・
 * 渋滞・配信が毎tick完全に一致することを確認する。台数変更・全削除を挟んだ場合の台数の保存と、
 * スレッドが止まったときに同じスレッドでの計算へ切り替わることも見る。
 *
 * 使い方: node tools/test-r3-density-thread.ts
 */
import { CongestionTracker, RoadNetwork, SignalPriority, TrafficSim, encodeSimsNearMulti, encodeViewerMob, wrapSignalCycle } from '../packages/shared/src/index.ts'
import { startDensityThread } from '../apps/server/src/densityThread.ts'
import { makeRng, syntheticNetwork } from './r3-synthetic-network.ts'

let n = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  n++
  console.log(`OK: ${msg}`)
}
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms))

const net = new RoadNetwork(syntheticNetwork(30, 9), { simOnly: true })
function make(shared: boolean) {
  const express = new TrafficSim(net, { count: 900, entityCap: 200, sharedDensity: shared })
  const ground = new TrafficSim(net, { count: 7000, mode: 'ground', entityCap: 900, idBase: 1_000_000, sharedDensity: shared })
  const priority = new SignalPriority(net)
  priority.demandProvider = () => ground.signalQueueDemand()
  ground.signalControl = priority.control
  const congestion = new CongestionTracker(net)
  const sims = [express, ground]
  let i = 0
  const focus = [{ x: 900, z: 900 }, { x: 2200, z: 1500 }]
  return {
    express, ground, priority, sims,
    tick() {
      focus[0].x += 1.5
      if (i === 400) focus[1].x -= 1500
      for (const s of sims) s.setFocus(focus)
      express.step(0.1)
      const updates = priority.tick(ground.time)
      ground.step(0.1)
      congestion.sample(sims, 2, i % 20, 20)
      const out = JSON.stringify([
        updates, i % 20 === 0 ? congestion.segments() : 0,
        sims.map((s) => [s.densityCount, s.densityCells, s.activeCount, s.vehicles.reduce((h, v) => (h * 31 + v.edge * 7 + v.s + v.v * 3 + (v.active ? 1 : 0)) % 1e9, 0)]),
      ]) + (i % 10 === 0 ? Buffer.from(encodeViewerMob(net, sims)).toString('base64') + encodeSimsNearMulti(net, sims, focus, 1500).map((b) => Buffer.from(b).toString('base64')).join() : '')
      i++
      for (const s of sims) s.beginDensityStep()
      return out
    },
  }
}

const plain = make(false), threaded = make(true)
assert(plain.ground.densityCount > 1000 && plain.express.densityCount > 100, '密度モデルが動く台数になっている')
let stopReason = ''
const stop = startDensityThread([threaded.express.densityField!, threaded.ground.densityField!], (r) => { stopReason = r })
let same = 0
for (let i = 0; i < 900; i++) {
  const a = plain.tick(), b = threaded.tick()
  if (a !== b) throw new Error(`NG: tick ${i} の結果が違う`)
  same++
  // すぐ次へ進む場合（まだ計算中で待つ）と、間が空く場合（もう終わっている）の両方を通す
  if (i % 3 === 0) await rest(2)
}
assert(same === 900 && plain.priority.adaptiveStats.extensions > 0, `900tick すべて一致（感応制御の延長 ${plain.priority.adaptiveStats.extensions}回を含む）`)

const count = (s: TrafficSim) => s.entityActiveCount + s.densityCount
for (const target of [9000, 3000, 7000]) {
  threaded.ground.setCount(target)
  for (let i = 0; i < 30; i++) threaded.tick()
}
threaded.ground.resetAll()
for (let i = 0; i < 100; i++) threaded.tick()
assert(Math.abs(count(threaded.ground) - 7000) < 60, `先行計算中に台数変更・全削除をしても台数が保たれる（${count(threaded.ground).toFixed(1)}台）`)

stop()
for (let i = 0; i < 50; i++) threaded.tick()
assert(stopReason !== '' && Math.abs(count(threaded.ground) - 7000) < 60, 'スレッドを止めても、同じスレッドの計算で続けられる')

// 応答しない相手: 状態を作り直して続ける
const quiet = console.error
console.error = () => {}
threaded.ground.densityField!.setRemote({ begin() {}, finish: () => false })
for (let i = 0; i < 50; i++) threaded.tick()
console.error = quiet
assert(Math.abs(count(threaded.ground) - 7000) < 60 && Number.isFinite(threaded.ground.densityCount), '応答がなくても、台数を配り直して続けられる')

const rnd = makeRng(3)
for (let i = 0; i < 300_000; i++) {
  const x = (rnd() - 0.5) * 10 ** (rnd() * 9 - 1)
  if (!Object.is(wrapSignalCycle(x), ((x % 64) + 64) % 64)) throw new Error(`NG: 信号周期の折り返しが違う（${x}）`)
}
assert(true, '信号周期の折り返しが剰余の式と一致する')
console.log(`全て合格（${n}件）`)
process.exit(0)
