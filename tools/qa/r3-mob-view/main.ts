/**
 * MOB の動き・舵角・灯火・路面照射の目視確認ページ（地図データ不要）。
 * 本物の TrafficSim と TrafficRenderer を合成の道路（tools/r3-mob-scenes.ts）で動かす。
 *
 * 起動: npx vite tools/qa/r3-mob-view --port 5180
 *   ?scene=場面の番号  ?night=1  ?hdr=1（高画質と同じ線形の描画先＋トーンマップ）  ?tunnel=1
 *   ?renderer=/@fs/…/TrafficRenderer.ts（変更前のコードと比べるとき）  ?auto=1（自分で動く）
 * window.view.step(ms) で時計を手で進められる（連続画像・動画の撮影用）
 */
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RoadNetwork, createSample, decodeTraffic, encodeSimsNear, type Edge } from '@shutoko/shared'
import type { TrafficRenderer as Renderer } from '../../../apps/client/src/game/vehicles/TrafficRenderer.ts'
import { makeNet, scenes } from '../../r3-mob-scenes.ts'

const q = new URLSearchParams(location.search)
let clock = 1000
performance.now = () => clock
const other = q.get('renderer')
const { TrafficRenderer } = (other
  ? await import(/* @vite-ignore */ other)
  : await import('../../../apps/client/src/game/vehicles/TrafficRenderer.ts')) as { TrafficRenderer: typeof Renderer }
const name = Object.keys(scenes)[Number(q.get('scene') ?? 0)]
const def = scenes[name]
const net = makeNet(def)
const sims = def.sims(net)
const night = q.get('night') === '1'
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = THREE.ACESFilmicToneMapping
document.body.append(renderer.domElement)
const scene = new THREE.Scene()
scene.background = new THREE.Color(night ? 0x05060c : 0xa9c4dc)
scene.add(new THREE.HemisphereLight(night ? 0x26304a : 0xe8f0ff, 0x2a2a28, night ? 0.9 : 1.6))
const sun = new THREE.DirectionalLight(night ? 0x8090b0 : 0xffffff, night ? 0.25 : 2.2)
sun.position.set(-60, 120, 40)
scene.add(sun)
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 3000)

// 道路: エッジごとに帯を張り、車線の線を引く
const roadMat = new THREE.MeshStandardMaterial({ color: 0x3a3b3e, roughness: 0.9 })
const lineMat = new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
const smp = createSample()
function ribbon(e: Edge, a: number, b: number, dash: boolean): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = []
  const n = Math.max(4, Math.ceil(e.length / 2))
  for (let i = 0; i <= n; i++) for (const l of [a, b]) { net.sample(e, (e.length * i) / n, l, smp); pos.push(smp.x, smp.y + (a === -e.width / 2 ? 0.01 : 0.03), smp.z) }
  for (let i = 0; i < n; i++) if (!dash || i % 6 < 3) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3) }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
  roadMat.side = lineMat.side = THREE.DoubleSide
  return g
}
for (const e of net.allEdges) {
  scene.add(new THREE.Mesh(ribbon(e, -e.width / 2, e.width / 2, false), roadMat))
  for (let l = 0; l < e.simLanes; l++) {
    const o = RoadNetwork.laneOffset(e, l) + 1.62
    scene.add(new THREE.Mesh(ribbon(e, o - 0.07, o + 0.07, l < e.simLanes - 1), lineMat))
  }
}
const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3d4a35, roughness: 1 }))
ground.position.y = -0.12
scene.add(ground)

const tr = new TrafficRenderer(net)
tr.setHighDetail(true)
scene.add(tr.root)
for (const s of sims) s.setFocus([{ x: def.x, z: def.z }])
for (let i = 0; i < 300; i++) for (const s of sims) s.step(0.1)
let composer: EffectComposer | null = null
if (q.get('hdr') === '1') {
  composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  composer.addPass(new OutputPass())
}
let time = 0, tick = 0
const view = {
  net, sims, tr, camera, name, renderer, scene,
  /** 見る中心（描画半径・障害物の収集の基準） */
  focus: { x: def.x, y: 0, z: def.z },
  cam: null as null | ((c: THREE.PerspectiveCamera) => void),
  step(ms: number, draw = true): void {
    clock += ms
    time += ms / 1000
    while ((tick + 1) * 0.1 <= time + 1e-9) {
      for (const s of sims) s.step(0.1)
      if (++tick % 2 === 0) tr.setSnapshot(decodeTraffic(encodeSimsNear(net, sims, view.focus.x, view.focus.z, 1500), net), time)
    }
    tr.update(time, view.focus.x, view.focus.y, view.focus.z, 700, null)
    tr.setNight(night ? 1 : 0)
    if (!draw) return
    if (view.cam) view.cam(camera)
    else { camera.position.set(def.x - 40, 45, def.z + 60); camera.lookAt(def.x, 0, def.z) }
    camera.updateMatrixWorld()
    if (composer) composer.render()
    else renderer.render(scene, camera)
  },
}
;(window as unknown as { view: typeof view }).view = view
if (q.get('auto') === '1') { const loop = (): void => { view.step(1000 / 60); requestAnimationFrame(loop) }; loop() }
