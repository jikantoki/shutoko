/**
 * K2 ランプ/カーブのバンク（roadBanking.ts）の検証。
 *
 * - 曲率 → cant が単調・上限つき・直線で 0、種別ごとの上限
 * - 合成カーブ（円弧・S字・直線→カーブ）で cant が滑らか（すり付け率上限内）、
 *   分岐端テーパーで 0 に戻り、分割点では段差が出ない
 * - 高さ: バンク面の高さ（中心 + cant*lat）と RoadIndex.query /
 *   MOB 道筋（mobPath）のサンプリングが一致する。平坦サンプリングだった場合の
 *   誤差上限（cant 上限 × 横位置）も数値で出す
 * - ロール: 車体ロール（-atan(cant)）が路面の傾きと一致し、
 *   逆向きエッジ（対面通行の MOB）でも高さが同じになる
 *
 * 使い方: node tools/test-k2-banking.ts
 */
import {
  BankingField,
  bankingParams,
  cantForCurvature,
  cantRunoffRate,
  edgeCantProfile,
} from '../apps/client/src/game/world/roadBanking.ts'
import { RoadIndex } from '../apps/client/src/game/world/RoadIndex.ts'
import { buildMobPath, createMobPath, mobLateral, pathY } from '../apps/client/src/game/vehicles/mob/mobPath.ts'

let fail = 0
const check = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}${extra ? ` (${extra})` : ''}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps

// ---- 合成エッジ ----
interface FakeEdge {
  id: number; kind: string; link: boolean; tunnel: boolean; bridge: boolean; oneway: boolean
  lanes: number; width: number; limit: number; length: number
  xs: Float32Array; ys: Float32Array; zs: Float32Array; cum: Float32Array
  cx: number; cz: number; radius: number
  next: number[]; prev: number[]; reverseOf: number; reverseId: number; simLanes: number
  segmentAt(s: number): number
  get pointCount(): number
}
function makeEdge(
  id: number, pts: [number, number][], opts: Partial<FakeEdge> = {},
): FakeEdge {
  const xs = Float32Array.from(pts, (p) => p[0])
  const zs = Float32Array.from(pts, (p) => p[1])
  const ys = new Float32Array(pts.length)
  const cum = new Float32Array(pts.length)
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1])
  const e: FakeEdge = {
    id, kind: 'motorway', link: true, tunnel: false, bridge: true, oneway: true,
    lanes: 1, width: 7.2, limit: 40, length: cum[cum.length - 1],
    xs, ys, zs, cum, cx: xs[0], cz: zs[0], radius: cum[cum.length - 1],
    next: [], prev: [], reverseOf: -1, reverseId: -1, simLanes: 1,
    segmentAt(s: number) {
      let i = 0
      while (i < cum.length - 2 && cum[i + 1] < s) i++
      return i
    },
    get pointCount() { return xs.length },
    ...opts,
  }
  return e
}
/** 半径 R の右カーブ（東向きから南へ）。step m 間隔、長さ len */
function arcPts(R: number, len: number, step = 4, right = true): [number, number][] {
  const pts: [number, number][] = []
  for (let s = 0; s <= len; s += step) {
    const a = s / R
    pts.push([R * Math.sin(a), (right ? 1 : -1) * R * (1 - Math.cos(a))])
  }
  return pts
}
function straightPts(len: number, step = 4): [number, number][] {
  const pts: [number, number][] = []
  for (let s = 0; s <= len; s += step) pts.push([s, 0])
  return pts
}
function fakeNet(edges: FakeEdge[]) {
  const byId = new Map(edges.map((e) => [e.id, e]))
  return {
    edges,
    focus: null,
    edgeById: (id: number) => byId.get(id),
    sample(e: FakeEdge, s: number, lat: number, out: { x: number; y: number; z: number; dx: number; dz: number; grade: number }) {
      const i = e.segmentAt(Math.min(Math.max(s, 0), e.length))
      const seg = Math.max(e.cum[i + 1] - e.cum[i], 1e-4)
      const u = Math.min(Math.max((s - e.cum[i]) / seg, 0), 1)
      const dx = (e.xs[i + 1] - e.xs[i]) / seg, dz = (e.zs[i + 1] - e.zs[i]) / seg
      out.x = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * u - dz * lat
      out.z = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * u + dx * lat
      out.y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * u
      out.dx = dx; out.dz = dz; out.grade = 0
      return out
    },
  }
}

// ---- 曲率 → cant: 単調・上限・直線0 ----
for (const [name, e] of [
  ['ランプ', { kind: 'motorway', link: true, tunnel: false }],
  ['本線', { kind: 'motorway', link: false, tunnel: false }],
  ['幹線', { kind: 'primary', link: false, tunnel: false }],
  ['補助幹線', { kind: 'secondary', link: false, tunnel: false }],
] as const) {
  const p = bankingParams(e as never)!
  let prev = 0, mono = true, bounded = true
  for (let R = 2000; R >= 25; R -= 25) {
    const c = Math.abs(cantForCurvature(1 / R, p))
    if (c < prev - 1e-12) mono = false
    if (c > p.maxCant + 1e-12) bounded = false
    prev = c
  }
  check(`${name}: cant は曲率に対して単調非減少`, mono)
  check(`${name}: cant は上限 ${(p.maxCant * 100).toFixed(1)}% 以内`, bounded)
  check(`${name}: 直線（κ=0）で cant=0`, cantForCurvature(0, p) === 0)
  check(`${name}: 右カーブは右下がり（cant<0）、左は逆`,
    cantForCurvature(1 / 100, p) < 0 && cantForCurvature(-1 / 100, p) > 0)
}
check('トンネルはバンクしない', bankingParams({ kind: 'motorway', link: true, tunnel: true } as never) === null)
check('生活道路はバンクしない', bankingParams({ kind: 'residential', link: false, tunnel: false } as never) === null)
{
  const ramp = bankingParams({ kind: 'motorway', link: true, tunnel: false } as never)!
  const main = bankingParams({ kind: 'motorway', link: false, tunnel: false } as never)!
  const at = (p: typeof ramp, R: number) => Math.abs(cantForCurvature(1 / R, p)) * 100
  console.log(`  参考: ランプ R60=${at(ramp, 60).toFixed(1)}% R100=${at(ramp, 100).toFixed(1)}% R150=${at(ramp, 150).toFixed(1)}% R300=${at(ramp, 300).toFixed(1)}% / 本線 R200=${at(main, 200).toFixed(1)}% R300=${at(main, 300).toFixed(1)}% R500=${at(main, 500).toFixed(1)}% R1000=${at(main, 1000).toFixed(1)}%`)
  check('ランプ R100 でほぼ上限（6〜7%）', at(ramp, 100) > 6 && at(ramp, 100) <= 7)
  check('本線 R1000 は 1% 未満', at(main, 1000) < 1)
}

// ---- 合成カーブのプロファイル: 滑らかさ・上限・符号 ----
{
  const e = makeEdge(1, arcPts(80, 320))
  const prof = edgeCantProfile(e as never)
  const mid = prof[Math.floor(prof.length / 2)]
  check('ランプ R80 カーブ中ほどは上限近く（-7〜-5.5%）', mid < -0.055 && mid >= -0.0701, `mid=${(mid * 100).toFixed(2)}%`)
  const rate = cantRunoffRate(e as never)
  let maxSlope = 0
  for (let i = 1; i < prof.length; i++) {
    maxSlope = Math.max(maxSlope, Math.abs(prof[i] - prof[i - 1]) / Math.max(e.cum[i] - e.cum[i - 1], 1e-6))
  }
  check('すり付け率が上限内', maxSlope <= rate + 1e-9, `max=${maxSlope.toFixed(5)}/m rate=${rate.toFixed(5)}/m`)
  const straight = edgeCantProfile(makeEdge(2, straightPts(200)) as never)
  check('直線エッジは全点 cant=0', straight.every((c) => c === 0))
  // S字: 符号が反転し、境目で連続（跳ねない）
  const sPts: [number, number][] = [[0, 0]]
  {
    // 向き θ を積分する（右カーブ θ 増・左カーブ θ 減、R90）
    let x = 0, z = 0, th = 0
    for (let s = 1; s <= 400; s++) {
      th += (s <= 200 ? 1 : -1) / 90
      x += Math.cos(th); z += Math.sin(th)
      if (s % 4 === 0) sPts.push([x, z])
    }
  }
  const sEdge = makeEdge(3, sPts)
  const sProf = edgeCantProfile(sEdge as never)
  check('S字で cant の符号が反転する', sProf[25] < -0.03 && sProf[sProf.length - 25] > 0.03,
    `前=${(sProf[25] * 100).toFixed(1)}% 後=${(sProf[sProf.length - 25] * 100).toFixed(1)}%`)
  let sMax = 0
  for (let i = 1; i < sProf.length; i++) sMax = Math.max(sMax, Math.abs(sProf[i] - sProf[i - 1]) / 4)
  check('S字の反転もすり付け率上限内', sMax <= rate + 1e-9, `max=${sMax.toFixed(5)}/m`)
}

// ---- 分岐端テーパーと分割点の連続性（BankingField） ----
{
  // ランプ（R80）→ 本線（直線）: ランプ終端は 0 へ戻る
  const ramp = makeEdge(10, arcPts(80, 240))
  const mainPts = straightPts(240).map(([x, z]) => [x + 200, z + 120] as [number, number])
  const main = makeEdge(11, mainPts, { link: false, lanes: 2, width: 11, simLanes: 2 })
  ramp.next = [11]; main.prev = [10]
  const field = new BankingField(fakeNet([ramp, main]) as never)
  const rp = field.profile(ramp as never)
  check('合流端（種別が変わる）で cant が 0 に戻る', near(rp[rp.length - 1], 0, 1e-6), `end=${rp[rp.length - 1]}`)
  check('分岐始端でも 0 から始まる', near(rp[0], 0, 1e-6))
  check('ランプ中ほどはバンクしている', Math.min(...rp) < -0.05, `min=${(Math.min(...rp) * 100).toFixed(1)}%`)

  // 同種別の分割点: 1本の円弧を2エッジに割っても境目で段差が出ない
  const whole = makeEdge(20, arcPts(100, 400))
  const half = 200
  const ptsA = arcPts(100, half)
  const a0 = half / 100
  const ptsB: [number, number][] = []
  for (let s = 0; s <= 200; s += 4) {
    const a = a0 + s / 100
    ptsB.push([100 * Math.sin(a), 100 * (1 - Math.cos(a))])
  }
  const eA = makeEdge(21, ptsA), eB = makeEdge(22, ptsB)
  eA.next = [22]; eB.prev = [21]
  const f2 = new BankingField(fakeNet([eA, eB]) as never)
  const pA = f2.profile(eA as never), pB = f2.profile(eB as never)
  const pWhole = edgeCantProfile(whole as never)
  check('分割点で cant が連続（段差 < 0.2%）',
    Math.abs(pA[pA.length - 1] - pB[0]) < 0.002,
    `A末=${(pA[pA.length - 1] * 100).toFixed(2)}% B頭=${(pB[0] * 100).toFixed(2)}%`)
  check('分割しても中ほどの cant は1本のときとほぼ同じ',
    near(pA[Math.floor(pA.length / 2)], pWhole[25], 0.004),
    `分割=${(pA[Math.floor(pA.length / 2)] * 100).toFixed(2)}% 1本=${(pWhole[25] * 100).toFixed(2)}%`)
}

// ---- 高さサンプリングの一致（RoadIndex / MOB道筋 / バンク面） ----
{
  const e = makeEdge(30, arcPts(80, 320))
  const net = fakeNet([e])
  const field = new BankingField(net as never)
  // RoadIndex は bankingFor(net) を使う。fakeNet は毎回別物なので、
  // ここでは同じ net を渡して共有キャッシュに乗せる
  const index = new RoadIndex(net as never)
  let maxErr = 0, maxFlatErr = 0
  for (const s of [80, 120, 160, 200, 240]) {
    const i = e.segmentAt(s)
    const dx = e.xs[i + 1] - e.xs[i], dz = e.zs[i + 1] - e.zs[i]
    const l = Math.hypot(dx, dz), ux = dx / l, uz = dz / l
    for (const lat of [-3, -1.75, 0, 1.75, 3]) {
      const x = e.xs[i] - uz * lat, z = e.zs[i] + ux * lat
      const hit = index.query(x, z, 0, 3)
      if (!hit) { maxErr = Infinity; continue }
      const surfaceY = field.cantAt(e as never, hit.s) * hit.lateral // 中心高さ0
      maxErr = Math.max(maxErr, Math.abs(hit.y - surfaceY))
      maxFlatErr = Math.max(maxFlatErr, Math.abs(surfaceY))
      if (!near(hit.cant, field.cantAt(e as never, hit.s), 1e-9)) maxErr = Infinity
    }
  }
  check('RoadIndex.query の高さがバンク面と一致（誤差 < 1mm）', maxErr < 0.001, `maxErr=${(maxErr * 1000).toFixed(2)}mm`)
  console.log(`  参考: 平坦サンプリングのままだと最大 ${(maxFlatErr * 100).toFixed(1)}cm ずれた（lat=±3m, R80ランプ）`)

  // MOB 道筋: 車線中心（lat≠0）の高さがバンク面と一致
  const e2 = makeEdge(31, arcPts(150, 400), { link: false, lanes: 2, width: 11, simLanes: 2 })
  const net2 = fakeNet([e2])
  const route = { edges: [e2], start: [0], rev: 1 }
  const spec = { swing: 0, leftRadius: 10, rightRadius: 10 } as never
  const path = createMobPath()
  buildMobPath(path, net2 as never, route as never, 1, false, spec, 200)
  const lat = mobLateral(e2 as never, 1, false)
  let mobErr = 0
  for (const s of [180, 200, 220]) {
    const want = new BankingField(net2 as never).cantAt(e2 as never, s) * lat
    mobErr = Math.max(mobErr, Math.abs(pathY(path, s) - want))
  }
  check('MOB道筋の高さがバンク面と一致（誤差 < 2cm、道筋の平滑化分）', mobErr < 0.02, `err=${(mobErr * 100).toFixed(1)}cm lat=${lat}`)
}

// ---- ロール一致と逆向きエッジ ----
{
  const e = makeEdge(40, arcPts(80, 320), { kind: 'primary', link: false, oneway: false, lanes: 2, width: 9, simLanes: 1 })
  const revPts = [...arcPts(80, 320)].reverse()
  const rev = makeEdge(41, revPts, { kind: 'primary', link: false, oneway: false, lanes: 2, width: 9, simLanes: 1, reverseOf: 40 })
  const net = fakeNet([e, rev])
  const field = new BankingField(net as never)
  const cant = field.cantAt(e as never, 160)
  const roll = -Math.atan(cant)
  // 路面の傾き: 右へ1m進むと cant m 上がる。車体ロール（右下がり正）はその逆符号
  check('ロール角が路面傾斜と一致', near(Math.tan(roll), -cant, 1e-12) && cant < 0 && roll > 0,
    `cant=${(cant * 100).toFixed(2)}% roll=${(roll * 180 / Math.PI).toFixed(2)}deg`)
  // 逆向き MOB: 物理的に同じ点・同じ側の高さが一致する
  let revErr = 0
  for (const s of [80, 160, 240]) {
    for (const lat of [-2.5, 2.5]) {
      const yFwd = field.cantAt(e as never, s) * lat
      const yRev = field.cantAt(rev as never, rev.length - s) * -lat
      revErr = Math.max(revErr, Math.abs(yFwd - yRev))
    }
  }
  check('逆向きエッジでも同じ物理点の高さが一致', revErr < 1e-9, `err=${revErr}`)
  // 平坦だった場合の誤差上限（文書化用）
  const rampP = bankingParams({ kind: 'motorway', link: true, tunnel: false } as never)!
  console.log(`  参考: 平坦サンプリング誤差上限 = cant上限×横位置。ランプ車線中心(lat≦1.75m)で ${(rampP.maxCant * 1.75 * 100).toFixed(1)}cm、壁際(lat=3.6m)で ${(rampP.maxCant * 3.6 * 100).toFixed(1)}cm`)
}

console.log(fail ? `\n${fail}件 NG` : '\n全て ok')
process.exit(fail ? 1 : 0)
