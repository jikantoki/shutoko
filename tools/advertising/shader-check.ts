/**
 * 広告シェーダーの実描画チェック（開発用、2026-12-25 Muse51）。
 * 建物シェーダー（壁面・縦長広告）と屋上広告パネルのシェーダーが
 * コンパイルでき、実際に描画されることをヘッドレス Chrome で確認する。
 * 実行は tools/advertising/render-preview.mjs と同じ要領で束ねて開くか、
 * vite dev でこのファイルを入口にして開く。結果は document.body に JSON で出る。
 */
import * as THREE from 'three'
import { createBuildingMaterial, setBuildingBustle } from '../../apps/client/src/game/world/buildingMaterial.ts'
import { RooftopBillboards } from '../../apps/client/src/game/world/RooftopBillboards.ts'

const errors: string[] = []
window.addEventListener('error', (e) => errors.push(String(e.message)))

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setSize(900, 600)
document.body.append(renderer.domElement)
const scene = new THREE.Scene()
scene.background = new THREE.Color(0x87b5d9)
const camera = new THREE.PerspectiveCamera(55, 900 / 600, 0.1, 500)
camera.position.set(0, 18, 62)
camera.lookAt(0, 14, 0)
scene.add(new THREE.AmbientLight(0xffffff, 1.2))
const sun = new THREE.DirectionalLight(0xffffff, 2)
sun.position.set(30, 60, 40)
scene.add(sun)

// 建物（用途3=店舗、高さ30m、にぎやかさ最大）→ 壁面・縦長広告が出る条件
const buildingMat = createBuildingMaterial()
const bustle = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat)
bustle.needsUpdate = true
setBuildingBustle(buildingMat, bustle, -1000, -1000, 2000, 2000)
function building(x: number, usage: number, seedRand: number): THREE.Mesh {
  const geo = new THREE.BoxGeometry(26, 30, 26)
  geo.translate(0, 15, 0) // 建物シェーダーは足元原点（vUv.y が高さ）前提
  const count = geo.attributes.position.count
  const seed = new Float32Array(count).fill(30 * 256 + seedRand * 16 + usage)
  const seed2 = new Float32Array(count).fill(1234)
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1))
  geo.setAttribute('seed2', new THREE.BufferAttribute(seed2, 1))
  const mesh = new THREE.Mesh(geo, buildingMat)
  mesh.position.set(x, 0, 0)
  return mesh
}
scene.add(building(-16, 3, 5))
scene.add(building(16, 7, 5)) // 教育（公共施設）: 商業広告が出ないこと
// 登録壁面広告（5%）が文字の向きも含めて出ることの確認用に、種を変えた棟を並べる
for (let i = 0; i < 36; i++) {
  const mesh = building(-150 + (i % 12) * 28, 3, i % 16)
  mesh.position.z = -70 - Math.floor(i / 12) * 34
  scene.add(mesh)
}

// 屋上広告（用途3を多数＋用途7を1基。7は塔自体が出ない）
const fakeSource = {
  gated: false,
  pendingWork: 0,
  tileSize: 1000,
  url: 'shader-check',
  protectPlannedKeys: () => undefined,
  releaseFar: () => undefined,
  ensureDetailed: async () => ({ tiles: [], missingKeys: [], unavailable: false }),
}
const boards = new (RooftopBillboards as unknown as new (s: unknown, t: null) => RooftopBillboards)(fakeSource, null)
const billboards = []
for (let i = 0; i < 24; i++) {
  billboards.push([-44 + i * 4, -6, 0, 1, 12, 5, 30, 1.6, 2.4, i * 37, 3])
}
billboards.push([0, 8, 0, 1, 12, 5, 30, 1.6, 2.4, 999, 7])
;(boards as unknown as { planDataTile: (k: string, d: unknown) => void }).planDataTile('check', { billboards })
boards.update(0, 0, 800)
boards.setNight(0)
scene.add(boards.group)

function samplePixels(): { nonSky: number; lime: number } {
  const gl = renderer.getContext()
  const pixels = new Uint8Array(900 * 600 * 4)
  gl.readPixels(0, 0, 900, 600, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  let nonSky = 0
  let lime = 0
  for (let i = 0; i < pixels.length; i += 16) {
    const r = pixels[i]
    const g = pixels[i + 1]
    const b = pixels[i + 2]
    if (!(r > 110 && g > 160 && b > 200)) nonSky++
    if (g > 150 && r > 90 && r < 210 && b < 130) lime++
  }
  return { nonSky, lime }
}

renderer.render(scene, camera)
const day = samplePixels()
boards.setNight(1)
renderer.render(scene, camera)
const night = samplePixels()

const result = {
  errors,
  programs: renderer.info.programs?.length ?? 0,
  drawCalls: renderer.info.render.calls,
  triangles: renderer.info.render.triangles,
  day,
  night,
  rooftopCount: boards.count,
}
const pre = document.createElement('pre')
pre.id = 'result'
pre.textContent = JSON.stringify(result)
document.body.append(pre)
