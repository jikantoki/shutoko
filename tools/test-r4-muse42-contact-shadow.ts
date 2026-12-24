/**
 * Muse42「MOB描画負荷と接地感」の検証（docs/r4-muse42.md）。
 *
 * - LOD 110m / ナンバー 70m のヒステリシスで境界往復の切り替えが起きないこと
 * - 接地影の濃さ（昼/夜/トンネル/距離フェード）の単調性
 * - 詳細モデルと簡略モデルの三角形数（車種加重平均）と、合成シーンでの
 *   MOB だけの描画命令・三角形・update CPU 時間
 *
 * 実画面・実機の fps は測れないため、ここでは合成試験の数値で代替する。
 * 使い方: node --experimental-transform-types tools/test-r4-muse42-contact-shadow.ts
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { VEHICLE_TYPES, decodeTraffic, encodeSimsNearMulti, isBicycleType } from '../packages/shared/src/index.ts'
import { installDomStub, installVirtualClock, realNow, virtualClock } from './r3-mob-stub.ts'
import { makeNet, scenes } from './r3-mob-scenes.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const { nextFarState, nextPlateState, contactShadowAlpha, contactShadowScale } =
  await import('../apps/client/src/game/vehicles/mob/mobLod.ts')

// --- ヒステリシス: 境界を往復しても切り替わらない ---
function transitions(next: (prev: boolean, d2: number) => boolean, center: number, amp: number): number {
  let state = next(false, center * center)
  let n = 0
  for (let f = 0; f < 600; f++) {
    const d = center + Math.sin(f / 9) * amp
    const s = next(state, d * d)
    if (s !== state) n++
    state = s
  }
  return n
}
assert(transitions(nextFarState, 110, 4) === 0, 'LOD 110±4m 往復で切り替え0回')
assert(transitions(nextPlateState, 70, 2.5) === 0, 'ナンバー 70±2.5m 往復で切り替え0回')
assert(nextFarState(false, 116 * 116) && !nextFarState(true, 104 * 104), 'LOD は115m超で簡略・105m未満で詳細')
assert(nextPlateState(false, 66 * 66) && !nextPlateState(true, 74 * 74), 'ナンバーは67m未満で付け・73m超で外す')

// --- 接地影の濃さ ---
const day = contactShadowAlpha(50, 0, false, false)
const night = contactShadowAlpha(50, 1, false, false)
const tunnel = contactShadowAlpha(50, 0, true, false)
assert(day > night && night > 0.2, `接地影は昼${day.toFixed(2)} > 夜${night.toFixed(2)} > 0`)
assert(tunnel < day && tunnel > 0, `トンネル内は薄くする (${tunnel.toFixed(2)})`)
assert(contactShadowAlpha(260, 0, false, false) === 0 && contactShadowAlpha(200, 0, false, false) < day, '140〜260mでフェードアウト')
const sc = contactShadowScale(4.6, 1.8)
assert(sc.x > 4.6 && sc.z > 1.8 && sc.z < 2.4, '接地影は車体の真下に絞った楕円')

// --- 三角形数（詳細 vs 簡略、車種の出現比率で加重） ---
installDomStub()
const { buildCar, wheelCenterY } = await import('../apps/client/src/game/vehicles/CarFactory.ts')
const { clusterSimplify } = await import('../apps/client/src/game/vehicles/lodGeometry.ts')
const tris = (g: THREE.BufferGeometry | null | undefined): number =>
  g ? (g.index ? g.index.count : g.attributes.position.count) / 3 : 0
const posOnly = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
  const src = g.index ? g.toNonIndexed() : g
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', src.attributes.position.clone())
  return out
}
let wSum = 0, detailTri = 0, farTri = 0
VEHICLE_TYPES.forEach((vt, i) => {
  if (isBicycleType(i)) return
  const geo = buildCar(i)
  const front = Math.max(...geo.wheelCenters.map((c) => c.x))
  let d = tris(geo.body) + tris(geo.glass) + tris(geo.rearGlass) + tris(geo.lights) + tris(geo.heads) + tris(geo.fog) + tris(geo.indicatorsL) + tris(geo.indicatorsR)
  for (const c of geo.wheelCenters) d += tris(c.x < front - 0.1 ? geo.rearWheel : geo.wheel)
  const parts = [geo.body, geo.glass, geo.rearGlass].filter((g) => g && g.attributes.position.count > 0).map(posOnly)
  for (const c of geo.wheelCenters) {
    const w = posOnly((c.x < front - 0.1 ? geo.rearWheel : geo.wheel) ?? geo.wheel)
    w.translate(c.x, wheelCenterY(geo), c.z)
    parts.push(w)
  }
  const farBody = clusterSimplify(mergeGeometries(parts, false)!, 0.12)
  const lparts = [geo.lights, geo.heads].filter((g) => g && g.attributes.position.count > 0).map(posOnly)
  const farLight = lparts.length ? clusterSimplify(mergeGeometries(lparts, false)!, 0.05) : null
  const f = tris(farBody) + tris(farLight)
  wSum += vt.weight
  detailTri += d * vt.weight
  farTri += f * vt.weight
})
detailTri /= wSum
farTri /= wSum
console.log(`三角形/台（加重平均）: 詳細 ${Math.round(detailTri)} / 簡略 ${Math.round(farTri)} (${(farTri / detailTri * 100).toFixed(1)}%)`)
assert(farTri < detailTri / 4, '簡略モデルは詳細の1/4未満の三角形')

// --- 合成シーン（繁華街相当: 片側3車線グリッド110台・夜・半径500m=低画質） ---
installVirtualClock()
const { TrafficRenderer } = await import('../apps/client/src/game/vehicles/TrafficRenderer.ts')
const scene = scenes['直角交差点・片側3車線']
const net = makeNet(scene)
const sims = scene.sims(net)
const tr = new TrafficRenderer(net)
for (const s of sims) s.setFocus([{ x: 0, z: 0 }])
for (let i = 0; i < 200; i++) for (const s of sims) s.step(0.1)
let cpuMs = 0, frames = 0
for (let f = 0; f < 900; f++) {
  const time = f / 60
  virtualClock.ms = 1000 + time * 1000
  if (f % 6 === 0) for (const s of sims) s.step(0.1)
  if (f % 12 === 0) tr.setSnapshot(decodeTraffic(encodeSimsNearMulti(net, sims, [{ x: 0, z: 0, compact: false }], 1500)[0], net), time)
  const t0 = realNow()
  tr.update(time, 0, 0, 0, 500, null)
  tr.setNight(1)
  if (f >= 600) { cpuMs += realNow() - t0; frames++ }
}
let drawCalls = 0, instancedTri = 0
tr.root.traverse((o) => {
  const m = o as THREE.InstancedMesh
  if ((o as THREE.Mesh).isMesh && o.visible && typeof m.count === 'number' && m.count > 0) {
    drawCalls++
    instancedTri += tris(m.geometry) * m.count
  }
})
const priv = tr as unknown as { contactUsed: number; farUsed: number }
console.log(`合成シーン: 描画台数 ${tr.visibleCount} / 簡略 ${priv.farUsed} / 接地影 ${priv.contactUsed}`)
console.log(`MOB描画命令 ${drawCalls} 回（接地影+1含む）/ インスタンス三角形 ${Math.round(instancedTri)}（簡略分は別途約 ${Math.round(priv.farUsed * farTri)}）`)
console.log(`update CPU ${(cpuMs / frames).toFixed(3)} ms/frame（この計測機・合成）`)
assert(priv.contactUsed > 0, '接地影が描かれている')
const byPart: Record<string, number> = {}
for (const m of (tr as unknown as { meshes: Record<string, { mesh: THREE.InstancedMesh }>[] }).meshes)
  for (const k of ['body','wheels','rearWheels','glass','rearGlass','lights','heads','fog','indicatorsL','indicatorsR'])
    if (m[k].mesh.visible && m[k].mesh.count > 0) byPart[k] = (byPart[k] ?? 0) + 1
console.log('部品別描画命令', byPart)
assert(drawCalls <= 44, 'MOB描画命令が44回以内（ウィンカー統合後）')
console.log('ALL OK')
