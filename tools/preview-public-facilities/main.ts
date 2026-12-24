/**
 * 公共施設プレビュー（R4 Muse52）。
 * 全域地図を読まず、建物シェーダー（buildingMaterial.ts）だけで
 * 従来/住宅/オフィス/小中高/体育館/消防/警察/交番/区役所/病院を横並び比較する。
 * 使い方: npx vite --root tools/preview-public-facilities --port 5199
 *         http://localhost:5199/?time=day|evening|night&signs=1|0&view=front|angle|side|driver&lite=1
 */
import * as THREE from 'three'
import { createBuildingMaterial } from '../../apps/client/src/game/world/buildingMaterial.ts'
import {
  entranceCanopy,
  flagPole,
  kobanRedLamp,
  outdoorUnit,
  rooftopFence,
  schoolClock,
} from '../../apps/client/src/game/world/publicFacilities/props.ts'
import { createPublicMaterialAtlas, PUBLIC_TEXTURE_MATERIALS } from '../../apps/client/src/game/world/publicFacilities/textures.ts'
import { packSeed2 } from '../../packages/shared/src/buildingClass.ts'

const params = new URLSearchParams(location.search)
const time = params.get('time') ?? 'day'
const signs = params.get('signs') !== '0'
const view = params.get('view') ?? 'angle'
const lite = params.get('lite') === '1'
const focus = params.get('focus') ?? ''

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setSize(innerWidth, innerHeight)
renderer.setPixelRatio(params.get('shot') === '1' ? 1 : Math.min(devicePixelRatio, 2))
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.15
document.body.appendChild(renderer.domElement)

const scene = new THREE.Scene()
const skyColors = { day: 0x9fc4e8, evening: 0xe8a06a, night: 0x0b1226 } as const
scene.background = new THREE.Color(skyColors[time as keyof typeof skyColors] ?? skyColors.day)
scene.fog = new THREE.Fog(scene.background, 220, 520)

const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.1, 1000)

const sun = new THREE.DirectionalLight(0xffffff, time === 'night' ? 0.25 : 2.2)
sun.position.set(60, 90, 70)
scene.add(sun, new THREE.HemisphereLight(0xcfe4ff, 0x5a5a52, time === 'night' ? 0.35 : 1.1))

// 地面（アスファルト＋歩道っぽい帯）
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(900, 320),
  new THREE.MeshStandardMaterial({ color: time === 'night' ? 0x2c2f33 : 0x6d7276, roughness: 0.95 }),
)
ground.rotation.x = -Math.PI / 2
ground.position.z = 18
scene.add(ground)
const sidewalk = new THREE.Mesh(
  new THREE.PlaneGeometry(600, 7),
  new THREE.MeshStandardMaterial({ color: time === 'night' ? 0x3d4045 : 0x9a9da0, roughness: 0.9 }),
)
sidewalk.rotation.x = -Math.PI / 2
sidewalk.position.set(0, 0.02, 9)
scene.add(sidewalk)

const mat = createBuildingMaterial(undefined, lite)
{
  const u = mat.uniforms
  const presets = {
    day: { hour: 10.5, day: 1, glow: 0.25, lit: 0.1, light: [1.15, 1.1, 1.0], sky: [0.55, 0.68, 0.85] },
    evening: { hour: 17.6, day: 0.45, glow: 0.75, lit: 0.24, light: [1.05, 0.72, 0.48], sky: [0.85, 0.55, 0.38] },
    night: { hour: 22.2, day: 0, glow: 1, lit: 0.32, light: [0.16, 0.2, 0.34], sky: [0.08, 0.12, 0.24] },
  } as const
  const p = presets[time as keyof typeof presets] ?? presets.day
  u.hour.value = p.hour
  u.day.value = p.day
  u.windowGlow.value = p.glow
  u.litRatio.value = p.lit
  u.lightDir.value.set(0.45, 0.75, 0.55).normalize()
  u.lightColor.value.setRGB(p.light[0], p.light[1], p.light[2])
  u.hemiSky.value.setRGB(p.sky[0] * 0.75, p.sky[1] * 0.75, p.sky[2] * 0.75)
  u.hemiGround.value.setRGB(0.32, 0.31, 0.29)
  u.skyColor.value.setRGB(p.sky[0], p.sky[1], p.sky[2])
}

interface Spec {
  label: string
  usage: number
  cls: number
  kind: number
  w: number
  h: number
  d: number
  /** seed 乱数4bit（正面方向・校舎系統の選択） */
  rand4: number
  sign: string
}

const SPECS: Spec[] = [
  { label: '従来（業務）', usage: 4, cls: 4, kind: 0, w: 26, h: 15, d: 14, rand4: 11, sign: '' },
  { label: '一般住宅', usage: 1, cls: 1, kind: 0, w: 11, h: 7, d: 10, rand4: 7, sign: '' },
  { label: '民間オフィス', usage: 4, cls: 4, kind: 0, w: 24, h: 21, d: 15, rand4: 15, sign: '' },
  { label: '小学校A', usage: 7, cls: 4, kind: 1, w: 44, h: 14.5, d: 12, rand4: 11, sign: '○○小学校' },
  { label: '中学校B', usage: 7, cls: 4, kind: 2, w: 44, h: 14.5, d: 12, rand4: 7, sign: '○○中学校' },
  { label: '高校C', usage: 7, cls: 4, kind: 3, w: 44, h: 15.5, d: 12, rand4: 15, sign: '○○高等学校' },
  { label: '体育館', usage: 7, cls: 4, kind: 7, w: 34, h: 11, d: 22, rand4: 11, sign: '体育館' },
  { label: '消防署', usage: 8, cls: 4, kind: 9, w: 34, h: 13, d: 16, rand4: 7, sign: '○○消防署' },
  { label: '警察署', usage: 8, cls: 4, kind: 11, w: 32, h: 16, d: 16, rand4: 11, sign: '○○警察署' },
  { label: '交番', usage: 8, cls: 4, kind: 12, w: 8, h: 6.2, d: 7, rand4: 15, sign: '交番' },
  { label: '区役所', usage: 8, cls: 4, kind: 15, w: 40, h: 17, d: 17, rand4: 7, sign: '○○区役所' },
  { label: '病院', usage: 6, cls: 4, kind: 24, w: 36, h: 18, d: 17, rand4: 11, sign: '○○病院' },
]

/** GLSL hash の再現（正面方向バケットを求める） */
function glslHash(x: number, y: number, z: number): number {
  const fract = (v: number) => v - Math.floor(v)
  const p = [x, y, z].map((v) => fract(v * 0.3183099 + 0.1) * 17)
  return fract(p[0] * p[1] * p[2] * (p[0] + p[1] + p[2]))
}

function signTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 96
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#f4f4f0'
  ctx.fillRect(0, 0, 512, 96)
  ctx.strokeStyle = '#444'
  ctx.strokeRect(4, 4, 504, 88)
  ctx.fillStyle = '#22252a'
  ctx.font = 'bold 52px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 256, 50)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

const labelDivs: { el: HTMLDivElement; pos: THREE.Vector3 }[] = []
let x = 0
const centers: Record<string, THREE.Vector3> = {}
for (const spec of SPECS) {
  const geo = new THREE.BoxGeometry(spec.w, spec.h, spec.d)
  geo.translate(0, spec.h / 2, 0)
  const count = geo.getAttribute('position').count
  const seed = Math.round(spec.h) * 256 + spec.rand4 * 16 + spec.usage
  const seed2 = packSeed2(37, spec.cls, spec.h >= 18 ? 2 : 1, spec.kind)
  geo.setAttribute('seed', new THREE.BufferAttribute(new Float32Array(count).fill(seed), 1))
  geo.setAttribute('seed2', new THREE.BufferAttribute(new Float32Array(count).fill(seed2), 1))
  const mesh = new THREE.Mesh(geo, mat)
  // 正面（玄関・車庫のある面）をカメラ側へ向ける
  const sd = spec.rand4 / 16
  const bucket = Math.floor(glslHash(sd * 16, 3, 7) * 4)
  mesh.rotation.y = ((bucket * 90 - 90) * Math.PI) / 180
  const cx = x + spec.w / 2
  mesh.position.set(cx, 0, -spec.d / 2)
  scene.add(mesh)
  centers[spec.label] = new THREE.Vector3(cx, spec.h / 2, 0)

  const group = new THREE.Group()
  group.position.set(cx, 0, 0.4)
  if (spec.kind >= 1 && spec.kind <= 3) {
    const fence = rooftopFence(spec.w - 1, spec.d - 1)
    fence.position.set(0, spec.h, -spec.d / 2)
    const pole = flagPole(8.5)
    pole.position.set(-spec.w / 2 + 3, 0, 3.5)
    group.add(fence, pole)
  }
  if (spec.kind === 12) {
    const lamp = kobanRedLamp()
    lamp.position.set(2.2, 3.1, 0.5)
    group.add(lamp, entranceCanopy(5.5, 1.6))
  }
  if (spec.kind === 15 || spec.kind === 24 || spec.kind === 11) {
    group.add(entranceCanopy(spec.kind === 11 ? 9 : 13, 2.6))
    const pole = flagPole(9)
    pole.position.set(-spec.w / 2 + 4, 0, 4)
    group.add(pole)
  }
  if (spec.kind > 0) {
    const ac = outdoorUnit()
    ac.position.set(spec.w / 2 - 2.5, 0, 0.6)
    group.add(ac)
  }
  scene.add(group)

  if (signs && spec.sign) {
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.min(11, spec.w * 0.42), 1.5),
      new THREE.MeshBasicMaterial({ map: signTexture(spec.sign) }),
    )
    board.position.set(cx, spec.h - 1.1, 0.25)
    scene.add(board)
  }
  const el = document.createElement('div')
  el.textContent = spec.label
  el.style.cssText =
    'position:absolute;transform:translate(-50%,0);color:#fff;background:rgba(10,14,24,.72);' +
    'padding:2px 8px;border-radius:4px;font:13px sans-serif;white-space:nowrap;pointer-events:none'
  document.body.appendChild(el)
  labelDivs.push({ el, pos: new THREE.Vector3(cx, -0.4, 7) })
  x += spec.w + 7
}
const totalW = x - 7
scene.position.x = -totalW / 2

// 素材アトラス（?atlas=1 で左下に表示）
if (params.get('atlas') === '1') {
  const atlas = createPublicMaterialAtlas(128)
  atlas.style.cssText = 'position:absolute;left:8px;bottom:8px;width:512px;border:2px solid #fff'
  atlas.title = PUBLIC_TEXTURE_MATERIALS.join(' / ')
  document.body.appendChild(atlas)
}

// 操作バー
const bar = document.createElement('div')
bar.style.cssText =
  'position:absolute;top:8px;left:8px;display:flex;gap:6px;flex-wrap:wrap;font:13px sans-serif'
const mkBtn = (label: string, patch: Record<string, string>) => {
  const b = document.createElement('button')
  b.textContent = label
  b.onclick = () => {
    const q = new URLSearchParams(location.search)
    for (const [k, v] of Object.entries(patch)) q.set(k, v)
    location.search = q.toString()
  }
  bar.appendChild(b)
}
mkBtn('昼', { time: 'day' })
mkBtn('夕方', { time: 'evening' })
mkBtn('夜', { time: 'night' })
mkBtn(signs ? '看板OFF' : '看板ON', { signs: signs ? '0' : '1' })
mkBtn('正面', { view: 'front' })
mkBtn('斜め', { view: 'angle' })
mkBtn('側面', { view: 'side' })
mkBtn('運転視点', { view: 'driver' })
mkBtn(lite ? '高画質' : '低画質', { lite: lite ? '0' : '1' })
document.body.appendChild(bar)

const focusCenter = centers[focus]
if (focusCenter) {
  const c = focusCenter.clone()
  c.x -= totalW / 2
  if (view === 'driver') camera.position.set(c.x - 14, 1.35, 16)
  else if (view === 'side') camera.position.set(c.x + 34, 9, 10)
  else if (view === 'front') camera.position.set(c.x, 8, 46)
  else camera.position.set(c.x + 22, 13, 42)
  camera.lookAt(c.x, Math.min(c.y, 8), 0)
} else if (view === 'driver') {
  camera.position.set(-totalW / 2 + 30, 1.35, 15)
  camera.lookAt(-totalW / 2 + 95, 5, 0)
} else if (view === 'side') {
  camera.position.set(totalW / 2 + 55, 16, 26)
  camera.lookAt(0, 7, 0)
} else if (view === 'front') {
  camera.position.set(0, 14, 215)
  camera.lookAt(0, 8, 0)
} else {
  camera.position.set(-totalW / 2 - 25, 46, 165)
  camera.lookAt(25, 5, 0)
}

function render() {
  renderer.render(scene, camera)
  for (const { el, pos } of labelDivs) {
    const v = pos.clone()
    v.x -= totalW / 2
    v.project(camera)
    el.style.left = `${((v.x + 1) / 2) * innerWidth}px`
    el.style.top = `${((1 - v.y) / 2) * innerHeight}px`
    el.style.display = v.z < 1 ? '' : 'none'
  }
  if (params.get('shot') !== '1') requestAnimationFrame(render)
}
render()
;(window as unknown as { __previewReady: boolean }).__previewReady = true
