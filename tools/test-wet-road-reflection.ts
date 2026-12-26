/**
 * 濡れ路面の平面反射（G3: 空・建物・街路樹まで拡張）の合成テスト。
 *
 * - 画質ごとの解像度・更新間隔・近距離ゲート・追加描画命令の上限
 * - 映す／映さない分類と userData.wetReflect の印の判定
 * - 距離ゲート、カメラ移動量による撮り直し判定
 * - 合成シーンの走査で、撮影中に見えている物・隠れている物、
 *   鏡写しカメラ、クリッピング面、例外時の復元を確認する
 *
 * 実機の fps・実画面の見た目はここでは分からない（要実機確認）。
 * 使い方: node --experimental-transform-types tools/test-wet-road-reflection.ts
 */
import * as THREE from 'three'
import { QUALITY } from '../apps/client/src/game/quality.ts'
import {
  WetRoadReflection,
  type WetReflectionSource,
} from '../apps/client/src/game/world/WetRoadReflection.ts'
import {
  selectWetReflectCandidates,
  shouldCaptureWetReflection,
  wetReflectDistanceIncluded,
  wetReflectKindIncluded,
  wetReflectTagIncluded,
  wetReflectionPlan,
  wetReflectionTargetBytes,
  type WetReflectKind,
} from '../apps/client/src/game/world/wetRoadReflectionPolicy.ts'

let failures = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) console.log(`ok: ${name}`)
  else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

// ---- 画質ごとの計画 ----
{
  const off0 = wetReflectionPlan(0)
  const off256 = wetReflectionPlan(256)
  const high = wetReflectionPlan(512)
  const max = wetReflectionPlan(1024)
  check('低・中（0）は拡張なし', !off0.extended && off0.tier === 'off')
  check('カスタム256は拡張なし（車だけ従来どおり）', !off256.extended && off256.width === 256)
  check('高は512x256・170m・3フレームに1回・260m以内',
    high.extended && high.width === 512 && high.height === 256 && high.extent === 170
    && high.intervalFrames === 3 && high.nearRadius === 260 && high.farPlane === 520)
  check('最高は1024x512・260m・2フレームに1回・380m以内',
    max.extended && max.width === 1024 && max.height === 512 && max.extent === 260
    && max.intervalFrames === 2 && max.nearRadius === 380 && max.farPlane === 760)
  check('追加描画命令の上限は高96・最高160',
    high.maxAddedDrawCalls === 96 && max.maxAddedDrawCalls === 160)
  check('反射画像のメモリ目安は高1.5MiB・最高6MiB',
    wetReflectionTargetBytes(high) === 512 * 256 * 12
    && wetReflectionTargetBytes(max) === 1024 * 512 * 12)
  check('プリセットの wetReflectionSize は低・中0 / 高512 / 最高1024',
    QUALITY.low.wetReflectionSize === 0 && QUALITY.mid.wetReflectionSize === 0
    && QUALITY.high.wetReflectionSize === 512 && QUALITY.ultra.wetReflectionSize === 1024)
  check('プリセットから拡張が有効になるのは高・最高だけ',
    !wetReflectionPlan(QUALITY.low.wetReflectionSize).extended
    && !wetReflectionPlan(QUALITY.mid.wetReflectionSize).extended
    && wetReflectionPlan(QUALITY.high.wetReflectionSize).extended
    && wetReflectionPlan(QUALITY.ultra.wetReflectionSize).extended)
}

// ---- 分類と印の判定 ----
{
  const high = wetReflectionPlan(512)
  const off = wetReflectionPlan(256)
  for (const kind of ['sky', 'building', 'tree', 'hedge'] as WetReflectKind[]) {
    check(`${kind} は高で映し、256では映さない`,
      wetReflectKindIncluded(kind, high) && !wetReflectKindIncluded(kind, off))
  }
  check('車はどの大きさでも映す（従来互換）',
    wetReflectKindIncluded('car', high) && wetReflectKindIncluded('car', off))
  for (const kind of ['particle', 'pedestrian', 'hud', 'water', 'road', 'sign',
    'prop', 'far-mob', 'wet-road', 'exclude'] as WetReflectKind[]) {
    check(`${kind} は映さない`, !wetReflectKindIncluded(kind, high)
      && !wetReflectKindIncluded(kind, wetReflectionPlan(1024)))
  }
  check('印なしは通常の source では通る', wetReflectTagIncluded(undefined, 'building', false))
  check('印なしは filterByTag（Props）では通らない',
    !wetReflectTagIncluded(undefined, 'tree', true))
  check('tree/hedge の印は filterByTag で通る',
    wetReflectTagIncluded('tree', 'tree', true) && wetReflectTagIncluded('hedge', 'tree', true))
  check('exclude / far-mob / water の印はどこでも通らない',
    !wetReflectTagIncluded('exclude', 'car', false)
    && !wetReflectTagIncluded('far-mob', 'car', false)
    && !wetReflectTagIncluded('water', 'building', false))
}

// ---- 距離ゲート ----
{
  const high = wetReflectionPlan(512)
  check('建物は手前端が260m以内なら映す',
    wetReflectDistanceIncluded('building', 300, 40, high)
    && wetReflectDistanceIncluded('building', 260, 0, high))
  check('建物は手前端が260mを超えたら映さない',
    !wetReflectDistanceIncluded('building', 301, 40, high)
    && !wetReflectDistanceIncluded('tree', 1000, 5, high))
  check('包み球が分からない建物は落とす（費用を bounded にする）',
    !wetReflectDistanceIncluded('building', Number.NaN, 10, high))
  check('空と車は距離ゲートしない',
    wetReflectDistanceIncluded('sky', 9000, 9000, high)
    && wetReflectDistanceIncluded('car', 5000, 2, high))
}

// ---- 撮り直しの判定 ----
{
  const high = wetReflectionPlan(512)
  const base = { lastFrameNo: 100, time: 10, lastTime: 9, movedM: 10, turnedRad: 1 }
  check('初回は撮る', shouldCaptureWetReflection(high,
    { frameNo: 0, lastFrameNo: -1, time: 0, lastTime: -1, movedM: 0, turnedRad: 0 }))
  check('最小間隔（3フレーム）未満は撮らない',
    !shouldCaptureWetReflection(high, { ...base, frameNo: 102 }))
  check('間隔が来て動いていれば撮る',
    shouldCaptureWetReflection(high, { ...base, frameNo: 103 }))
  check('止まっていれば間隔が来ても待つ',
    !shouldCaptureWetReflection(high, { ...base, frameNo: 110, movedM: 0.1, turnedRad: 0.001 }))
  check('止まっていても stale（18フレーム）で撮り直す',
    shouldCaptureWetReflection(high, { ...base, frameNo: 118, movedM: 0, turnedRad: 0 }))
  check('回転だけでも撮り直す',
    shouldCaptureWetReflection(high, { ...base, frameNo: 103, movedM: 0, turnedRad: 0.02 }))
  check('フレーム番号が無ければ時刻（60fps換算）で間隔を見る',
    !shouldCaptureWetReflection(high, { lastFrameNo: -1, time: 9.02, lastTime: 9, movedM: 10, turnedRad: 0 })
    && shouldCaptureWetReflection(high, { lastFrameNo: -1, time: 9.1, lastTime: 9, movedM: 10, turnedRad: 0 }))
}

// ---- 追加描画命令の上限（近い順に残す） ----
{
  const high = wetReflectionPlan(512)
  const candidates = [
    { object: 'sky', kind: 'sky' as const, distance: 0, drawCalls: 1 },
    ...Array.from({ length: 50 }, (_, i) => ({
      object: `car${i}`, kind: 'car' as const, distance: i, drawCalls: 4,
    })),
    ...Array.from({ length: 300 }, (_, i) => ({
      object: `b${i}`, kind: 'building' as const, distance: 300 - i, drawCalls: 1,
    })),
  ]
  const sel = selectWetReflectCandidates(candidates, high)
  check('拡張分の描画命令は上限96以内', sel.addedDrawCalls <= 96, `${sel.addedDrawCalls}`)
  check('空と車は上限によらず全部残る',
    sel.kept.filter((c) => c.kind === 'sky' || c.kind === 'car').length === 51)
  check('建物は近い順に残る（最も近い b299 が残り、最も遠い b0 が落ちる）',
    sel.kept.some((c) => c.object === 'b299') && sel.dropped.some((c) => c.object === 'b0'))
  check('合計描画命令 = 車・空 201 + 拡張分',
    sel.drawCalls === 201 + sel.addedDrawCalls, `${sel.drawCalls}`)
}

// ---- 合成シーンの走査と撮影 ----
function fakeRenderer(onRender: (scene: THREE.Scene, camera: THREE.Camera) => void) {
  let target: unknown = null
  let alpha = 1
  return {
    clippingPlanes: [] as THREE.Plane[],
    shadowMap: { autoUpdate: true, needsUpdate: true },
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => { target = t },
    getClearAlpha: () => alpha,
    setClearAlpha: (a: number) => { alpha = a },
    clear: () => {},
    render: onRender,
  }
}

function box(name: string, x: number, y = 10, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 10), new THREE.MeshBasicMaterial())
  m.name = name
  m.position.set(x, y, z)
  return m
}

function buildScene() {
  const scene = new THREE.Scene()
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(9000, 8, 4),
    new THREE.MeshBasicMaterial({ side: THREE.BackSide }),
  )
  sky.name = 'sky'
  const buildings = new THREE.Group()
  buildings.add(box('building-near', 50), box('building-far', 1000))
  const props = new THREE.Group()
  const tree = box('tree', 20, 4)
  tree.userData.wetReflect = 'tree'
  const hedge = box('hedge', 15, 1)
  hedge.userData.wetReflect = 'hedge'
  const vending = box('vending', 12, 1)
  const wires = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 6, 0), new THREE.Vector3(30, 6, 0)]),
    new THREE.LineBasicMaterial(),
  )
  wires.name = 'wires'
  props.add(tree, hedge, vending, wires)
  const cars = new THREE.Group()
  const farBody = box('far-mob-body', 200, 1)
  farBody.userData.wetReflect = 'exclude'
  const rain = new THREE.Points(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 5, 0)]),
    new THREE.PointsMaterial(),
  )
  rain.name = 'rain-particles'
  cars.add(box('car', 5, 1), farBody, rain)
  const pedestrians = new THREE.Group()
  pedestrians.add(box('pedestrian', 8, 1))
  const water = box('water', 30, 0)
  const light = new THREE.DirectionalLight()
  light.name = 'sun'
  scene.add(sky, buildings, props, cars, pedestrians, water, light)
  const sources: WetReflectionSource[] = [
    { object: sky, kind: 'sky' },
    { object: buildings, kind: 'building' },
    { object: props, kind: 'tree', filterByTag: true },
    { object: cars, kind: 'car' },
  ]
  return { scene, sky, sources }
}

function visibleNames(scene: THREE.Scene): string[] {
  const names: string[] = []
  scene.traverse((o) => {
    if (!o.visible) return
    // 祖先が隠れている物は実際には描かれない
    let p = o.parent
    while (p) {
      if (!p.visible) return
      p = p.parent
    }
    if (o.name) names.push(o.name)
  })
  return names
}

{
  const { scene, sky, sources } = buildScene()
  const wet = new WetRoadReflection(512)
  scene.add(wet.root)
  const camera = new THREE.PerspectiveCamera(65, 1.6, 0.5, 10000)
  camera.position.set(0, 3, 10)
  camera.lookAt(0, 1, -50)
  camera.updateMatrixWorld()
  scene.updateMatrixWorld(true)

  let during: string[] = []
  let skyScaleDuring = 1
  let rootVisibleDuring = true
  let clipConstant = Number.NaN
  let vcPos = new THREE.Vector3()
  let vcFar = 0
  let renders = 0
  const renderer = fakeRenderer((s, c) => {
    renders++
    during = visibleNames(s)
    skyScaleDuring = sky.scale.x
    rootVisibleDuring = wet.root.visible
    clipConstant = renderer.clippingPlanes[0]?.constant ?? Number.NaN
    vcPos = c.position.clone()
    vcFar = (c as THREE.PerspectiveCamera).far
  })
  const center = new THREE.Vector3(0, 0, 0)
  wet.update(renderer as unknown as THREE.WebGLRenderer, scene, camera, center, [],
    1, 0, 0, { sources, frameNo: 0 })

  check('撮影中は空・近くの建物・街路樹・植え込み・車・ライトが見える',
    ['sky', 'building-near', 'tree', 'hedge', 'car', 'sun'].every((n) => during.includes(n)),
    during.join(','))
  check('撮影中は遠い建物・小物・電線・遠方MOB本体・粒子・歩行者・水面が隠れる',
    ['building-far', 'vending', 'wires', 'far-mob-body', 'rain-particles', 'pedestrian', 'water']
      .every((n) => !during.includes(n)), during.join(','))
  check('反射面自身は撮影中隠れる（再帰なし）', !rootVisibleDuring)
  check('空は撮影中だけ遠平面内へ縮む', skyScaleDuring > 0 && skyScaleDuring < 0.1,
    `${skyScaleDuring}`)
  check('鏡写しカメラは反射面（y=0.03）で反転し、遠平面は520',
    Math.abs(vcPos.y - (2 * 0.03 - 3)) < 1e-6 && vcPos.x === 0 && vcPos.z === 10 && vcFar === 520,
    `${vcPos.toArray()} far=${vcFar}`)
  check('クリッピング面は反射面の高さ', Math.abs(clipConstant - -0.03) < 1e-6, `${clipConstant}`)
  check('撮影後は全部戻る（表示・空の拡縮・板の表示）',
    visibleNames(scene).includes('building-far') && visibleNames(scene).includes('water')
    && sky.scale.x === 1 && wet.root.visible)
  check('統計: 拡張分の描画命令は上限以内で、走査数も上限以内',
    wet.stats.captures === 1 && wet.stats.lastAddedDrawCalls <= 96
    && wet.stats.lastVisitedNodes <= 6000,
    JSON.stringify(wet.stats))

  // 止まっている間は撮り直さず、stale で撮り直す
  wet.update(renderer as unknown as THREE.WebGLRenderer, scene, camera, center, [],
    1, 0, 0.05, { sources, frameNo: 3 })
  check('カメラが止まっていれば3フレーム後でも撮り直さない', renders === 1)
  wet.update(renderer as unknown as THREE.WebGLRenderer, scene, camera, center, [],
    1, 0, 0.3, { sources, frameNo: 18 })
  check('stale（18フレーム）で撮り直す', renders === 2)
  camera.position.x += 2
  camera.updateMatrixWorld()
  wet.update(renderer as unknown as THREE.WebGLRenderer, scene, camera, center, [],
    1, 0, 0.35, { sources, frameNo: 21 })
  check('動けば最小間隔で撮り直す', renders === 3)

  // 例外が出ても戻る
  const boom = fakeRenderer(() => { throw new TypeError('描画中の例外') })
  let threw = false
  try {
    wet.update(boom as unknown as THREE.WebGLRenderer, scene, camera, center, [],
      1, 0, 1, { sources, frameNo: 100, forceCapture: true })
  } catch {
    threw = true
  }
  check('例外は握りつぶさず、表示と空の拡縮は戻る',
    threw && sky.scale.x === 1 && visibleNames(scene).includes('building-far')
    && visibleNames(scene).includes('pedestrian') && wet.root.visible)

  // resize / dispose
  check('resize で最高へ切り替わる', wet.resize(1024) && wet.reflectionPlan.tier === 'max'
    && wet.reflectionPlan.extent === 260)
  check('同じ大きさの resize は何もしない', !wet.resize(1024))
  wet.dispose()
  check('dispose で板がシーンから外れ、二重 dispose でも落ちない',
    wet.root.parent === null && (wet.dispose(), true))
}

{
  // 256（カスタム）では建物・空を渡されても車だけ映す
  const { scene, sources } = buildScene()
  const wet = new WetRoadReflection(256)
  scene.add(wet.root)
  const camera = new THREE.PerspectiveCamera(65, 1.6, 0.5, 10000)
  camera.position.set(0, 3, 10)
  camera.lookAt(0, 1, -50)
  camera.updateMatrixWorld()
  scene.updateMatrixWorld(true)
  let during: string[] = []
  const renderer = fakeRenderer((s) => { during = visibleNames(s) })
  wet.update(renderer as unknown as THREE.WebGLRenderer, scene, camera,
    new THREE.Vector3(0, 0, 0), [], 1, 0, 0, { sources, frameNo: 0 })
  check('256では建物・空・樹木は映らず車だけ映る',
    during.includes('car') && !during.includes('sky')
    && !during.includes('building-near') && !during.includes('tree'), during.join(','))
  wet.dispose()
}

{
  // 建物が大量にあっても拡張分の描画命令は上限で止まり、近い物が残る
  const scene = new THREE.Scene()
  const buildings = new THREE.Group()
  for (let i = 0; i < 300; i++) {
    const b = box(`b${i}`, 20 + i * 0.5, 10, (i % 7) * 3)
    buildings.add(b)
  }
  scene.add(buildings)
  const wet = new WetRoadReflection(512)
  scene.add(wet.root)
  const camera = new THREE.PerspectiveCamera(65, 1.6, 0.5, 10000)
  camera.position.set(0, 3, 10)
  camera.lookAt(0, 1, -50)
  camera.updateMatrixWorld()
  scene.updateMatrixWorld(true)
  let during: string[] = []
  const renderer = fakeRenderer((s) => { during = visibleNames(s) })
  wet.update(renderer as unknown as THREE.WebGLRenderer, scene, camera,
    new THREE.Vector3(0, 0, 0), [], 1, 0, 0,
    { sources: [{ object: buildings, kind: 'building' }], frameNo: 0 })
  const shown = during.filter((n) => n.startsWith('b')).length
  check('建物300棟でも映すのは上限96描画命令まで',
    shown <= 96 && wet.stats.lastAddedDrawCalls <= 96 && wet.stats.lastDroppedObjects > 0,
    `shown=${shown} ${JSON.stringify(wet.stats)}`)
  check('近い建物が残り、遠い建物が落ちる',
    during.includes('b0') && !during.includes('b299'))
  check('撮影後は300棟とも戻る',
    visibleNames(scene).filter((n) => n.startsWith('b')).length === 300)
  wet.dispose()
}

if (failures) {
  console.error(`${failures}件失敗`)
  process.exit(1)
}
console.log('すべて成功')
