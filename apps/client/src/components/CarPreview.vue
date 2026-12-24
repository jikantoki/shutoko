<script setup lang="ts">
/**
 * 設定画面の車両プレビュー。車種・色・装備・ホイール・ナンバーを変えると
 * その場で見た目に反映される。ドラッグで回せる（触っていないときはゆっくり回る）。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as THREE from 'three'
import { settings } from '../game/state.ts'
import {
  buildCarModel,
  createBodyMaterial,
  setCaliperColor,
  createGlassMaterial,
  createLightsMaterial,
  createWheelMaterial,
  createWheelMeshes,
  disposeBodyMaterial,
  setGlassSmoke,
  HEAD_COLORS,
  FOG_COLORS,
  type CarGeometry,
} from '../game/vehicles/CarFactory.ts'
import { createPlateMesh, plateTexture } from '../game/vehicles/plateTexture.ts'
import { isTwoWheelModel, sanitizeCarOptions, sanitizePlate, type CarModel, type CarOptions, type Plate } from '@shutoko/shared'

/**
 * still: プロフィールカードの顔写真用。回転もドラッグもなしで、明るい背景に静止画として出す。
 * model / color / plate / options 指定時はその値で描く（未購入車種のプレビューと
 * /user/{userId} の公開プロフィールで他人の車を出す用。未指定なら自分の設定）
 */
const props = defineProps<{
  still?: boolean
  model?: CarModel
  color?: string
  plate?: Plate
  options?: CarOptions
}>()
const host = ref<HTMLDivElement>()
let renderer: THREE.WebGLRenderer | null = null
let scene: THREE.Scene | null = null
let camera: THREE.PerspectiveCamera | null = null
let carGroup: THREE.Group | null = null
let envTex: THREE.Texture | null = null
let raf = 0
let yaw = -2.25
let carLength = 4
let dragging = false
let lastX = 0
let lastTouch = 0

/** ソフトボックス付きスタジオ環境（PMREM の元シーン。描画には使わない） */
function buildStudioScene(): THREE.Scene {
  const studio = new THREE.Scene()
  studio.background = new THREE.Color(0.04, 0.045, 0.06)
  const box = (w: number, h: number, x: number, y: number, z: number, rx: number, ry: number, gain: number, warm = false) => {
    const mat = new THREE.MeshBasicMaterial()
    // 1を超える色で発光面の明るさを表す（HDR のまま PMREM に入る）
    mat.color.setRGB(gain, gain * (warm ? 0.88 : 0.97), gain * (warm ? 0.72 : 1.05))
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat)
    mesh.position.set(x, y, z)
    mesh.rotation.set(rx, ry, 0)
    studio.add(mesh)
  }
  // 天井の長いソフトボックス2本（ルーフ・ボンネットに帯が流れる）
  box(14, 2.2, 0, 7, -2.6, Math.PI / 2, 0, 7)
  box(14, 2.2, 0, 7, 2.6, Math.PI / 2, 0, 7)
  // 左右の縦長ソフトボックス（ドア・フェンダーの曲面用）
  box(12, 3.2, 0, 3.2, -8, 0, 0, 3.2)
  box(12, 3.2, 0, 3.2, 8, 0, Math.PI, 3.2)
  // 前後の弱い面光（バンパー・リアの階調用）
  box(7, 3, 9, 3, 0, 0, -Math.PI / 2, 1.6, true)
  box(7, 3, -9, 3, 0, 0, Math.PI / 2, 1.2)
  // 床の照り返し
  box(18, 10, 0, -0.4, 0, -Math.PI / 2, 0, 0.35, true)
  return studio
}

function buildCar(): THREE.Group {
  // model 指定時は未購入車種のプレビュー（乗っている車種は変えない）
  const model = props.model ?? settings.carModel
  const geo: CarGeometry = buildCarModel(model)
  const opts = sanitizeCarOptions(props.options ?? settings.carOptions, model) // タクシーはフォグなし・白ヘッドライト固定
  const g = new THREE.Group()
  const bodyMat = createBodyMaterial(true)
  bodyMat.color.set(props.color ?? settings.carColor)
  setCaliperColor(bodyMat, opts.caliper, opts.wheelMaterial)
  const body = new THREE.Mesh(geo.body, bodyMat)
  body.castShadow = true
  const glassMat = createGlassMaterial(false, true)
  const rearGlassMat = createGlassMaterial(false, true)
  setGlassSmoke(rearGlassMat, opts.smoke)
  const headsMat = createLightsMaterial()
  headsMat.color.copy(HEAD_COLORS[opts.head])
  const fogMat = createLightsMaterial()
  if (opts.fog !== 'off') fogMat.color.copy(FOG_COLORS[opts.fog])
  const fog = new THREE.Mesh(geo.fog, fogMat)
  fog.visible = opts.fog !== 'off'
  // 車体側はまとめて車高分だけ上下させる（タイヤは地面に残す）
  const bodyGroup = new THREE.Group()
  bodyGroup.position.y = opts.rideHeightMm / 1000
  bodyGroup.add(
    body,
    new THREE.Mesh(geo.glass, glassMat),
    new THREE.Mesh(geo.rearGlass, rearGlassMat),
    new THREE.Mesh(geo.lights, createLightsMaterial()),
    new THREE.Mesh(geo.heads, headsMat),
    fog,
  )
  g.add(bodyGroup, ...createWheelMeshes(geo, createWheelMaterial(opts)))
  const plate = sanitizePlate(props.plate ?? settings.plate, model)
  const tex = plateTexture(plate, isTwoWheelModel(model))
  const rear = createPlateMesh(tex, plate.illuminated === true)
  rear.position.set(geo.plateRear.x, geo.plateRear.y, geo.plateRear.z ?? 0)
  rear.rotation.y = -Math.PI / 2
  rear.scale.setScalar(geo.plateScale)
  bodyGroup.add(rear)
  if (geo.plateFront) {
    const front = createPlateMesh(tex, plate.illuminated === true)
    front.position.set(geo.plateFront.x, geo.plateFront.y, geo.plateFront.z ?? 0)
    front.rotation.y = Math.PI / 2
    bodyGroup.add(front)
  }
  g.userData.length = geo.length
  return g
}

function disposeCar(g: THREE.Group) {
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const m = o.material as THREE.MeshStandardMaterial
      if (m.map && o.geometry.type === 'PlaneGeometry') m.map.dispose()
      if (m instanceof THREE.MeshPhysicalMaterial) disposeBodyMaterial(m)
      else m.dispose()
    }
  })
}

let dirty = true
function refresh() {
  dirty = true
  if (!scene || !camera) return
  if (carGroup) {
    scene.remove(carGroup)
    disposeCar(carGroup)
  }
  carGroup = buildCar()
  scene.add(carGroup)
  carLength = carGroup.userData.length as number
  fitCamera()
}

/**
 * 車全体が枠に収まるようカメラ距離を決める。免許証の写真欄は縦長（3:4）で
 * 横方向の画角が狭くなるため、固定距離だと車が枠外にはみ出して
 * 何も映っていないように見える。縦横比から必要な距離を逆算する。
 */
function fitCamera(): void {
  if (!camera) return
  const vHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  const hHalf = vHalf * Math.max(0.2, camera.aspect)
  const dist = Math.max(carLength * 1.18, (carLength * 0.62) / hHalf, 1.52 / vHalf)
  camera.position.set(0, dist * 0.34, dist * 0.94)
  camera.lookAt(0, carLength < 3.6 ? 0.79 : 0.68, 0)
}

onMounted(() => {
  const el = host.value!
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  el.appendChild(renderer.domElement)
  scene = new THREE.Scene()
  // ボディ・ガラスに映す景色: 自動車撮影スタジオのソフトボックス。
  // 長い発光面がルーフ・ドアの曲面に帯状に映り、黒い車でも形が読める。
  // （ゲーム中の映り込みの画像は別の描画先のものなので使わない）
  const pmrem = new THREE.PMREMGenerator(renderer)
  const studio = buildStudioScene()
  envTex = pmrem.fromScene(studio, 0.04).texture
  pmrem.dispose()
  studio.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose()
      ;(o.material as THREE.Material).dispose()
    }
  })
  scene.environment = envTex
  scene.environmentIntensity = 0.95
  renderer.toneMappingExposure = 1.06
  camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100)
  const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x2a2f3a, 0.85)
  const sun = new THREE.DirectionalLight(0xfff2dd, 2.2)
  sun.position.set(5, 8, 4)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.bias = -0.0004
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  const fill = new THREE.DirectionalLight(0xbcd0ff, 0.7)
  fill.position.set(-6, 3, -5)
  // 後方からのリムライト（黒い車の輪郭を背景から分ける）
  const rim = new THREE.DirectionalLight(0xcfe0ff, 1.5)
  rim.position.set(-4, 5, 7)
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(4.2, 48),
    new THREE.ShadowMaterial({ opacity: 0.42 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(hemi, sun, fill, rim, ground)
  refresh()

  const resize = () => {
    const w = el.clientWidth || 320
    const h = el.clientHeight || 200
    dirty = true
    renderer!.setSize(w, h)
    camera!.aspect = w / h
    camera!.updateProjectionMatrix()
    fitCamera()
  }
  resize()
  const ro = new ResizeObserver(resize)
  ro.observe(el)

  const dom = renderer.domElement
  dom.style.touchAction = 'pan-y'
  if (props.still) yaw = -2.25 // 正面やや斜めの固定アングル
  const down = (x: number) => {
    dragging = true
    lastX = x
    lastTouch = performance.now()
  }
  const move = (x: number) => {
    if (!dragging) return
    yaw += (x - lastX) * 0.01
    lastX = x
    lastTouch = performance.now()
  }
  const up = () => {
    dragging = false
    lastTouch = performance.now()
  }
  dom.addEventListener('pointerdown', (e) => down(e.clientX))
  dom.addEventListener('pointermove', (e) => move(e.clientX))
  dom.addEventListener('pointerup', up)
  dom.addEventListener('pointerleave', up)

  let prev = performance.now()
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop)
    const dt = Math.min(0.05, (now - prev) / 1000)
    prev = now
    if (!props.still && !dragging && now - lastTouch > 2500) yaw += dt * 0.35
    if (!dirty && carGroup?.rotation.y === yaw) return
    dirty = false
    if (carGroup) carGroup.rotation.y = yaw
    renderer!.render(scene!, camera!)
  }
  raf = requestAnimationFrame(loop)
  onBeforeUnmount(() => {
    cancelAnimationFrame(raf)
    ro.disconnect()
    if (carGroup) disposeCar(carGroup)
    ground.geometry.dispose()
    ground.material.dispose()
    sun.shadow.dispose()
    envTex?.dispose()
    renderer!.dispose()
    dom.remove()
  })
})

/**
 * 今の見た目を PNG の data URL で返す（プロフィールカードの画像化用）。
 * preserveDrawingBuffer なしでも、描画直後に同期で読み取れば真っ黒にならない。
 */
function snapshot(): string | null {
  if (!renderer || !scene || !camera || !carGroup) return null
  carGroup.rotation.y = yaw
  renderer.render(scene, camera)
  return renderer.domElement.toDataURL('image/png')
}
defineExpose({ snapshot })

// 車種・色・装備・ナンバーのどれが変わっても作り直す（軽いので毎回でよい）
watch(
  () => [
    props.model,
    props.color,
    props.plate ? { ...props.plate } : null,
    props.options ? { ...props.options } : null,
    settings.carModel,
    settings.carColor,
    { ...settings.carOptions },
    { ...settings.plate },
  ],
  refresh,
  { deep: true },
)
</script>

<template>
  <div ref="host" class="car-preview" :class="{ still: props.still }" :title="props.still ? '' : 'ドラッグで回せます'" />
</template>

<style scoped>
.car-preview {
  width: 100%;
  height: 210px;
  border-radius: 10px;
  background:
    radial-gradient(420px 180px at 50% 78%, rgba(240, 162, 58, 0.14), transparent 70%),
    linear-gradient(180deg, rgba(30, 38, 60, 0.55), rgba(10, 14, 24, 0.75));
  border: 1px solid var(--line, #2a3049);
  cursor: grab;
  overflow: hidden;
}
.car-preview:active {
  cursor: grabbing;
}
/* プロフィールカードの顔写真用: 免許証の写真のような明るい水色背景で、枠いっぱいに表示 */
.car-preview.still {
  height: 100%;
  min-height: 120px;
  border-radius: 4px;
  border: none;
  background: linear-gradient(180deg, #cfe4f2, #a9c8de);
  cursor: default;
  pointer-events: none;
}
</style>
