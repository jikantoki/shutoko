/**
 * 「走り始めると自車・MOB・信号・標識が消える」不具合（2026-12-25）の回帰テスト。
 *
 * - 反射（車体・濡れ路面・水面）の撮影中に例外が出ても、隠した物と描画の設定が戻る
 * - 土地利用タイルの取得・破棄が、描画の途中（onBeforeRender）で動かない
 * - 車体反射のキューブカメラは position が原点のままなので、描画中のカメラ位置を
 *   追従に使ってはいけない、という前提の確認
 *
 * 使い方: node --experimental-transform-types tools/test-reflection-visibility.ts
 */
import * as THREE from 'three'
import { CarReflection } from '../apps/client/src/game/vehicles/CarReflection.ts'
import { WaterReflection } from '../apps/client/src/game/world/WaterReflection.ts'
import { WetRoadReflection } from '../apps/client/src/game/world/WetRoadReflection.ts'
import { LandUse } from '../apps/client/src/game/world/LandUse.ts'

let failures = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) console.log(`ok: ${name}`)
  else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

/** 描画だけ失敗する（または記録する）最小の renderer */
function fakeRenderer(render: (scene: THREE.Scene, camera: THREE.Camera) => void) {
  let target: unknown = null
  let alpha = 1
  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    autoClear: true,
    clippingPlanes: [] as THREE.Plane[],
    shadowMap: { autoUpdate: false, needsUpdate: true },
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => { target = t },
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c: THREE.Color) => c,
    setClearColor: (_c: THREE.Color, a: number) => { alpha = a },
    getClearAlpha: () => alpha,
    setClearAlpha: (a: number) => { alpha = a },
    clear: () => {},
    render,
  }
}

const boom = (): void => { throw new TypeError('描画中の例外') }
const camera = new THREE.PerspectiveCamera(60, 1.6, 0.3, 4000)
camera.position.set(12000, 5, -8000)

for (const [name, run] of [
  ['車体反射', (r: THREE.WebGLRenderer, s: THREE.Scene, o: THREE.Object3D[]) =>
    new CarReflection(64, 1).update(r, s, camera.position, o)],
  ['水面反射', (r: THREE.WebGLRenderer, s: THREE.Scene) =>
    new WaterReflection(64).update(r, s, camera, [])],
  ['濡れ路面反射', (r: THREE.WebGLRenderer, s: THREE.Scene) =>
    new WetRoadReflection(64).update(r, s, camera, camera.position, [], 1, 1, 0)],
] as const) {
  const scene = new THREE.Scene()
  const car = new THREE.Group()
  const signals = new THREE.Group()
  const alreadyHidden = new THREE.Group()
  alreadyHidden.visible = false
  scene.add(car, signals, alreadyHidden)
  const r = fakeRenderer(boom)
  const planes = r.clippingPlanes
  let threw = false
  try {
    run(r as unknown as THREE.WebGLRenderer, scene, [car, signals, alreadyHidden])
  } catch {
    threw = true
  }
  check(`${name}: 例外は握りつぶさない`, threw)
  check(`${name}: 例外の後も隠した物が戻る`, car.visible && signals.visible)
  check(`${name}: 元から非表示の物は出さない`, !alreadyHidden.visible)
  check(`${name}: 描画先・影・透明度・切り取り面が戻る`,
    r.getRenderTarget() === null && r.shadowMap.needsUpdate && r.getClearAlpha() === 1 && r.clippingPlanes === planes)
}

{
  const seen: THREE.Vector3[] = []
  const r = fakeRenderer((_s, c) => { seen.push(c.position.clone()) })
  new CarReflection(64, 1).update(r as unknown as THREE.WebGLRenderer, new THREE.Scene(), camera.position, [])
  check('前提: キューブカメラの面カメラは position が原点', seen.length === 1 && seen[0].length() === 0)
}

{
  const source = {
    kind: 'legacy', cell: 2000, index: new Map(),
    compact: { count: 0, ids: [], bbox: new Float32Array(0) },
  }
  const landUse = new (LandUse as unknown as new (s: unknown, t: null) => LandUse)(source, null)
  let hooks = 0
  landUse.group.traverse((o) => { if (o.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) hooks++ })
  check('土地利用: 描画の途中で動く処理を持たない', hooks === 0, `${hooks}件`)
  const calls: number[] = []
  const update = landUse.update.bind(landUse)
  landUse.update = (x, z, radius) => { calls.push(x); update(x, z, radius) }
  landUse.tick(12000, -8000)
  check('土地利用: 250mを超えて動いたらすぐ更新する', calls.length === 1 && calls[0] === 12000)
  landUse.tick(12010, -8000)
  check('土地利用: 少し動いただけでは更新しない', calls.length === 1)
  for (let i = 0; i < 20; i++) landUse.tick(12010, -8000)
  check('土地利用: 止まっていても20フレームに1回は更新する', calls.length === 2, `${calls.length}回`)
  landUse.dispose()
  landUse.tick(0, 0)
  check('土地利用: 破棄後は動かない', calls.length === 2)
}

if (failures) {
  console.error(`${failures}件失敗`)
  process.exit(1)
}
console.log('すべて成功')
