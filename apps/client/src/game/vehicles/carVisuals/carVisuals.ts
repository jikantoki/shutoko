/**
 * 車両の質感（塗装・ガラス・ホイール）の共通基盤。Muse 19 担当。
 *
 * 背景（2026-12-24 夜間スクリーンショット）:
 * 低画質（lite）では scene.environment が外れ、CarReflection も作られず、
 * setReflectiveLite が clearcoat=0 / envMapIntensity=0 にしていたため、
 * 黒い塗装は夜間の弱い半球光の拡散反射だけになり真っ黒に潰れていた。
 * 塗装の形が見えるのは本来「周囲の光の映り込み」なので、環境マップが
 * 無いときでも効く解析的な環境反射（空のグラデーション＋地平線の街明かり
 * ＋路面の照り返し）をシェーダー内で計算し、フレネルで重ねる。
 * 黒は黒のまま、映り込みだけでルーフ・ドア・フェンダーの曲面が読める。
 *
 * 追加で、自車専用に街灯の光がボディを流れる解析ハイライト
 * （首都高の街灯間隔 45m・高さ約8mを車体ローカル座標で再現）、
 * 周囲車両ライトの受け口（最大4灯）、雨天の濡れ・水滴、塗装フィニッシュ
 * （ソリッド/メタリック/パール/マット/サテン/クローム）の内部APIを持つ。
 *
 * Game.ts からは未接続でも動く（夜度は PlayerCar.setNight 経由で入る）。
 * 夕方・トンネル・雨・周囲車両ライトは setCarVisualEnvironment /
 * setCarVisualNearbyLights で後から接続できる（docs/r2-muse-car-visuals.md）。
 */
import * as THREE from 'three'

/** 塗装フィニッシュ（UI・セーブデータは今回対象外。内部APIのみ） */
export type PaintFinish = 'solid' | 'metallic' | 'pearl' | 'matte' | 'satin' | 'chrome'

export interface PaintParams {
  /** ベース層の粗さ */
  roughness: number
  /** ベース層の金属度（塗装は基本0。クロームのみ1） */
  metalness: number
  /** クリアコート量 0..1 */
  clearcoat: number
  /** クリアコートの粗さ */
  clearcoatRoughness: number
  /** 金属フレークのきらめき 0..1 */
  flake: number
  /** パールの色移り 0..1 */
  pearl: number
  /** 虹彩（three.js iridescence） */
  iridescence: number
  /** 解析環境反射の倍率 */
  analyticScale: number
  /** 解析反射のぼかし（粗さに足す分） */
  analyticBlur: number
}

export const PAINT_FINISHES: Record<PaintFinish, PaintParams> = {
  solid: { roughness: 0.34, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, flake: 0, pearl: 0, iridescence: 0, analyticScale: 1, analyticBlur: 0 },
  metallic: { roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, flake: 1, pearl: 0, iridescence: 0.04, analyticScale: 1, analyticBlur: 0 },
  pearl: { roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.045, flake: 0.55, pearl: 1, iridescence: 0.22, analyticScale: 1.05, analyticBlur: 0 },
  matte: { roughness: 0.78, metalness: 0, clearcoat: 0.04, clearcoatRoughness: 0.6, flake: 0.15, pearl: 0, iridescence: 0, analyticScale: 0.55, analyticBlur: 0.55 },
  satin: { roughness: 0.46, metalness: 0, clearcoat: 0.4, clearcoatRoughness: 0.32, flake: 0.35, pearl: 0, iridescence: 0.02, analyticScale: 0.8, analyticBlur: 0.25 },
  chrome: { roughness: 0.07, metalness: 1, clearcoat: 0, clearcoatRoughness: 0.03, flake: 0, pearl: 0, iridescence: 0, analyticScale: 1.25, analyticBlur: 0 },
}

/** 車両質感の環境状態（Game / PlayerCar から更新する） */
export interface CarVisualEnvironment {
  /** 夜度 0..1（トンネル内は Game が tunnelBlend*0.9 を混ぜて setNight する） */
  night: number
  /** 夕焼け度 0..1 */
  sunset: number
  /** トンネル度 0..1（空反射を抑え、連続照明に切り替える） */
  tunnel: number
  /** 路面・車体の濡れ 0..1（雨上がりにゆっくり乾く値） */
  wet: number
  /** 降雨量 0..1（水滴の量） */
  rain: number
  /** 曇り 0..1 */
  cloud: number
}

const envState: CarVisualEnvironment = { night: 0, sunset: 0, tunnel: 0, wet: 0, rain: 0, cloud: 0 }

/**
 * 全車両マテリアルで共有する uniform（同じオブジェクトを参照させるので
 * 更新は1回で済み、毎フレームの確保もない）。
 */
export const carVisualSharedUniforms = {
  uCarZenith: { value: new THREE.Color(0.1, 0.22, 0.45) },
  uCarHorizon: { value: new THREE.Color(0.45, 0.55, 0.65) },
  uCarGround: { value: new THREE.Color(0.08, 0.075, 0.07) },
  uCarCityGlow: { value: new THREE.Color(0, 0, 0) },
  uCarLampColor: { value: new THREE.Color(1.0, 0.72, 0.42) },
  uCarNight: { value: 0 },
  uCarTunnel: { value: 0 },
  uCarWet: { value: 0 },
  uCarRain: { value: 0 },
  uCarTime: { value: 0 },
  /** 動的キューブマップ反射が有効か（有効時は解析反射を補助に下げる） */
  uCarEnvPresent: { value: 0 },
  /** 自車の走行距離を街灯間隔で割った余り（m）。街灯が後方へ流れる位相 */
  uCarLampPhase: { value: 0 },
  uCarSpeed: { value: 0 },
  /** 水滴が走行風で後方へ流れる量（m相当） */
  uCarDropletFlow: { value: 0 },
  /** 周囲車両ライト（xyz=ワールド位置、w=強さ）。最大4灯、未使用は w=0 */
  uCarNearPos: {
    value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()],
  },
  uCarNearColor: {
    value: [new THREE.Color(0, 0, 0), new THREE.Color(0, 0, 0), new THREE.Color(0, 0, 0), new THREE.Color(0, 0, 0)],
  },
}

/** 首都高の街灯間隔（RoadBuilder の motorway lampStep）と灯具高さ */
export const LAMP_SPACING_MOTORWAY = 45
export const LAMP_HEIGHT = 8.4
/** トンネル照明の間隔（RoadBuilder の tunnel lampStep） */
export const LAMP_SPACING_TUNNEL = 6

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

// 空・地平線・地面の解析反射色（リニア）。昼/夕/夜を混ぜる。
// 夜の地平線と地面は「街灯で照らされた路面・遮音壁・ビルの明かり」を
// 代表する明るさにしてある（真っ黒な空だけを映すと黒塗装が潰れるため）。
const SKY_DAY = { zenith: [0.1, 0.22, 0.45], horizon: [0.45, 0.55, 0.65], ground: [0.085, 0.08, 0.075], glow: [0, 0, 0] }
const SKY_SUNSET = { zenith: [0.05, 0.075, 0.16], horizon: [0.5, 0.22, 0.09], ground: [0.06, 0.045, 0.04], glow: [0.06, 0.03, 0.01] }
const SKY_NIGHT = { zenith: [0.012, 0.02, 0.045], horizon: [0.13, 0.1, 0.11], ground: [0.085, 0.06, 0.04], glow: [0.22, 0.12, 0.05] }

function mix3(out: THREE.Color, a: readonly number[], b: readonly number[], t: number): void {
  out.setRGB(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
}

const tmpA = new THREE.Color()
const tmpB = new THREE.Color()

/** 環境状態から共有 uniform の色・強さを更新する（確保なし） */
function refreshEnvUniforms(): void {
  const { night, sunset, tunnel, wet, rain, cloud } = envState
  const u = carVisualSharedUniforms
  // 昼 → 夕 → 夜 の順に混ぜる（Environment の envMap 選択と同じ考え方）
  for (const key of ['zenith', 'horizon', 'ground', 'glow'] as const) {
    mix3(tmpA, SKY_DAY[key], SKY_SUNSET[key], clamp01(sunset))
    mix3(tmpB, [tmpA.r, tmpA.g, tmpA.b], SKY_NIGHT[key], clamp01(night))
    const target =
      key === 'zenith' ? u.uCarZenith.value
      : key === 'horizon' ? u.uCarHorizon.value
      : key === 'ground' ? u.uCarGround.value
      : u.uCarCityGlow.value
    target.copy(tmpB)
  }
  // 曇りは空を灰色へ、全体を少し落とす
  if (cloud > 0) {
    const grey = 0.5 - 0.42 * night
    u.uCarZenith.value.lerp(tmpA.setScalar(grey * 0.55), cloud * 0.6)
    u.uCarHorizon.value.lerp(tmpA.setScalar(grey), cloud * 0.5)
  }
  // トンネル: 空の反射を消し、天井・壁の暖色照明の反射に寄せる
  if (tunnel > 0) {
    u.uCarZenith.value.lerp(tmpA.setRGB(0.035, 0.03, 0.024), tunnel)
    u.uCarHorizon.value.lerp(tmpA.setRGB(0.1, 0.07, 0.045), tunnel)
    u.uCarGround.value.lerp(tmpA.setRGB(0.07, 0.055, 0.04), tunnel)
    u.uCarCityGlow.value.lerp(tmpA.setRGB(0.07, 0.042, 0.02), tunnel)
  }
  // 濡れると路面の照り返しが増える
  if (wet > 0) u.uCarGround.value.multiplyScalar(1 + 0.55 * wet)
  u.uCarNight.value = Math.max(night, tunnel * 0.9)
  u.uCarTunnel.value = tunnel
  u.uCarWet.value = wet
  u.uCarRain.value = rain
  // 街灯色: 首都高は暖色、トンネルはナトリウム橙
  u.uCarLampColor.value.setRGB(1.0, 0.72 - 0.24 * tunnel, 0.42 - 0.26 * tunnel)
}

refreshEnvUniforms()

/**
 * 環境状態を更新する後方互換API（省略した項目は据え置き）。
 * Astra 統合時: Game の毎フレーム更新で sky.night / sky.sunset /
 * tunnelBlend / wetBlend / rainBlend / cloudBlend を渡す。
 * 未接続でも PlayerCar.setNight 経由で night だけは入る。
 */
export function setCarVisualEnvironment(partial: Partial<CarVisualEnvironment>): void {
  let changed = false
  for (const key of Object.keys(partial) as (keyof CarVisualEnvironment)[]) {
    const v = partial[key]
    if (v === undefined || !Number.isFinite(v)) continue
    const c = clamp01(v)
    if (Math.abs(envState[key] - c) > 0.0005) {
      envState[key] = c
      changed = true
    }
  }
  if (changed) refreshEnvUniforms()
}

export function getCarVisualEnvironment(): Readonly<CarVisualEnvironment> {
  return envState
}

/** 動的キューブマップ反射の有無（CarFactory.setBodyEnvMap から呼ばれる） */
export function setCarVisualEnvPresent(present: boolean): void {
  carVisualSharedUniforms.uCarEnvPresent.value = present ? 1 : 0
}

export interface NearbyCarLight {
  x: number
  y: number
  z: number
  /** リニア色（例: テールランプ赤、ヘッドライト暖白、ウインカー橙） */
  r: number
  g: number
  b: number
  /** 強さ（1 = 近距離のテールランプ程度） */
  intensity: number
}

/**
 * 周囲車両ライトの受け口（最大4灯）。全交通の走査は呼び出し側で
 * 近傍だけに絞ること（Astra 統合手順は docs 参照）。
 * 配列は再利用され、ここでは確保しない。
 */
export function setCarVisualNearbyLights(lights: readonly NearbyCarLight[]): void {
  const pos = carVisualSharedUniforms.uCarNearPos.value
  const col = carVisualSharedUniforms.uCarNearColor.value
  for (let i = 0; i < 4; i++) {
    const l = lights[i]
    if (l && l.intensity > 0) {
      pos[i].set(l.x, l.y, l.z, Math.min(4, l.intensity))
      col[i].setRGB(Math.max(0, l.r), Math.max(0, l.g), Math.max(0, l.b))
    } else {
      pos[i].w = 0
    }
  }
}

let odometer = 0
let prevX = Number.NaN
let prevZ = Number.NaN
let lastTime = 0

/**
 * 自車の状態を質感へ反映する（PlayerCar の描画同期から呼ぶ。確保なし）。
 * 走行距離から街灯の位相を作るので、街灯の下を通るたびに
 * ハイライトがルーフ・ボンネットを後方へ流れる。
 * ワープ（大きな位置跳び）では位相を進めない。
 */
export function updateCarVisualsPlayer(x: number, z: number, speed: number, timeSec: number): void {
  if (Number.isFinite(prevX)) {
    const dx = x - prevX
    const dz = z - prevZ
    const d = Math.hypot(dx, dz)
    if (d < 30) odometer += d
  }
  prevX = x
  prevZ = z
  const dt = Math.min(0.1, Math.max(0, timeSec - lastTime))
  lastTime = timeSec
  const u = carVisualSharedUniforms
  u.uCarLampPhase.value = odometer % LAMP_SPACING_MOTORWAY
  u.uCarSpeed.value = speed
  u.uCarTime.value = timeSec
  // 水滴は速度に比例して後方へ流れる（止まればその場に留まる）
  u.uCarDropletFlow.value = (u.uCarDropletFlow.value + Math.abs(speed) * dt * 0.22) % 64
}

/** マテリアルごとの質感 uniform（共有 uniform とは別に持つ分） */
export interface CarVisualMaterialUniforms {
  uCarDetail: { value: number }
  uCarAnalytic: { value: number }
  /** x=フレーク, y=パール, z=解析反射倍率, w=解析ぼかし */
  uPaintParams: { value: THREE.Vector4 }
  uPaintTint: { value: THREE.Color }
}

export type CarVisualKind = 'body' | 'glass' | 'wheel'

export interface CarVisualShaderOptions {
  kind: CarVisualKind
  /** 自車専用（街灯ストリーク・周囲車両ライト・水滴を計算する） */
  player: boolean
  /** 細部量 0..1（自車/プレビュー=1、リモート=0.35、MOB=0.15） */
  detail: number
  /** 解析環境反射の強さ（プレビューはスタジオ環境光を使うので0） */
  analytic: number
}

export function createCarVisualUniforms(opts: CarVisualShaderOptions): CarVisualMaterialUniforms {
  const p = PAINT_FINISHES.metallic
  return {
    uCarDetail: { value: opts.detail },
    uCarAnalytic: { value: opts.analytic },
    uPaintParams: { value: new THREE.Vector4(p.flake, p.pearl, p.analyticScale, p.analyticBlur) },
    uPaintTint: { value: new THREE.Color(0.75, 0.82, 1.0) },
  }
}

/** 塗装フィニッシュをマテリアルへ適用する（lite 中はクリア層だけ落とす） */
export function applyPaintFinish(
  material: THREE.MeshPhysicalMaterial,
  uniforms: CarVisualMaterialUniforms,
  finish: PaintFinish,
  lite: boolean,
): void {
  const p = PAINT_FINISHES[finish]
  material.roughness = p.roughness
  material.metalness = p.metalness
  material.clearcoat = lite ? 0 : p.clearcoat
  material.clearcoatRoughness = p.clearcoatRoughness
  material.iridescence = lite ? 0 : p.iridescence
  uniforms.uPaintParams.value.set(p.flake, p.pearl, p.analyticScale, p.analyticBlur)
  material.userData.paintFinish = finish
}

/**
 * 解析環境反射＋街灯ハイライトの GLSL を注入する。
 * 既存の onBeforeCompile の置換と併用できるよう、頂点は
 * `#include <project_vertex>` の後、断片は `#include <opaque_fragment>`
 * の前に差し込む（トーンマッピング前・リニア空間で加算する）。
 *
 * body の場合は呼び出し側が vPaint / vChrome / vDirt / vLocal を
 * 用意している前提（CarFactory.createBodyMaterial）。
 */
export function injectCarVisualShader(
  shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, unknown> },
  opts: CarVisualShaderOptions,
  uniforms: CarVisualMaterialUniforms,
): void {
  Object.assign(shader.uniforms, carVisualSharedUniforms, uniforms)
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
      varying vec3 vCarWorldPos;
      varying vec3 vCarLocalPos;
      varying vec3 vCarFwdV;
      varying vec3 vCarUpV;
      varying vec3 vCarSideV;`,
    )
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      {
        vec4 carWp = vec4(position, 1.0);
        #ifdef USE_BATCHING
          carWp = batchingMatrix * carWp;
        #endif
        #ifdef USE_INSTANCING
          carWp = instanceMatrix * carWp;
        #endif
        vCarWorldPos = (modelMatrix * carWp).xyz;
        vCarLocalPos = position;
        vCarFwdV = normalize((viewMatrix * vec4(normalize(modelMatrix[0].xyz), 0.0)).xyz);
        vCarUpV = normalize((viewMatrix * vec4(normalize(modelMatrix[1].xyz), 0.0)).xyz);
        vCarSideV = normalize((viewMatrix * vec4(normalize(modelMatrix[2].xyz), 0.0)).xyz);
      }`,
    )

  const playerCode = opts.player
    ? `
      // ---- 街灯の光がボディを流れる（自車専用・解析近似） ----
      // 車体ローカル座標に仮想の街灯を置く。走行距離の位相で後方へ流れ、
      // ルーフ・ボンネット・ガラス・ドアにハイライトが移動する。
      {
        vec3 nLocal = normalize(vec3(dot(normal, vCarFwdV), dot(normal, vCarUpV), dot(normal, vCarSideV)));
        vec3 vLocalDir = normalize(vec3(dot(geometryViewDir, vCarFwdV), dot(geometryViewDir, vCarUpV), dot(geometryViewDir, vCarSideV)));
        float lampOn = max(uCarNight, uCarTunnel) * mix(1.0, 0.5, uCarTunnel);
        if (lampOn > 0.01) {
          float spacing = mix(${LAMP_SPACING_MOTORWAY.toFixed(1)}, ${LAMP_SPACING_TUNNEL.toFixed(1)}, uCarTunnel);
          float phase = mod(uCarLampPhase, spacing);
          // 首都高は左側（ローカル -z）に暖色灯、反対側は弱く。トンネルは両側ナトリウム灯。
          for (int k = -1; k <= 1; k++) {
            float lx = float(k) * spacing - phase;
            for (int s = 0; s < 2; s++) {
              float sideSign = s == 0 ? -1.0 : 1.0;
              float sideGain = mix(s == 0 ? 1.0 : 0.38, 0.52, uCarTunnel);
              vec3 lampPos = vec3(lx, mix(${LAMP_HEIGHT.toFixed(1)}, 5.2, uCarTunnel), sideSign * mix(6.0, 4.6, uCarTunnel));
              vec3 toLamp = lampPos - vCarLocalPos;
              float dist = length(toLamp);
              vec3 lDir = toLamp / max(dist, 0.001);
              float atten = sideGain * lampOn / (1.0 + 0.014 * dist * dist);
              vec3 hDir = normalize(lDir + vLocalDir);
              float ndh = max(dot(nLocal, hDir), 0.0);
              // 鋭い芯＋クリア層の伸びたにじみ（線光源近似）
              float spec = pow(ndh, 240.0) * 1.35 + pow(ndh, 28.0) * 0.16;
              float diff = max(dot(nLocal, lDir), 0.0);
              carAdd += uCarLampColor * atten * (spec * carSpecMask + diff * 0.10) * carLampMask;
            }
          }
        }
        // ---- 周囲車両のライト（最大4灯・ワールド座標） ----
        for (int i = 0; i < 4; i++) {
          float inten = uCarNearPos[i].w;
          if (inten <= 0.0) continue;
          vec3 toLight = uCarNearPos[i].xyz - vCarWorldPos;
          float dist = length(toLight);
          vec3 lDirW = toLight / max(dist, 0.001);
          vec3 hDirW = normalize(lDirW + carViewDirW);
          float ndh = max(dot(carNormalW, hDirW), 0.0);
          float atten = inten / (1.0 + 0.16 * dist * dist);
          float spec = pow(ndh, 180.0) * 1.2 + pow(ndh, 24.0) * 0.12;
          float diff = max(dot(carNormalW, lDirW), 0.0);
          carAdd += uCarNearColor[i] * atten * (spec * carSpecMask + diff * 0.14 * diffuseColor.rgb) * carLampMask;
        }
      }`
    : ''

  const maskCode =
    opts.kind === 'body'
      ? `
      // 塗装=1 / クローム=金属反射 / 樹脂=弱い反射。汚れで反射も曇る。
      float carPaintMask = vPaint;
      float carChromeMask = vChrome;
      float carResinMask = clamp(1.0 - vPaint - vChrome - vCaliper, 0.0, 1.0);
      float carDirt = clamp(vDirt, 0.0, 1.0);
      float carF0 = mix(mix(0.03, 0.045, carPaintMask), 1.0, carChromeMask);
      vec3 carF0Tint = mix(vec3(1.0), diffuseColor.rgb * 2.2, carChromeMask);
      float carSpecMask = (carPaintMask + carChromeMask + carResinMask * 0.45 + vCaliper * 0.7) * (1.0 - 0.55 * carDirt);
      float carLampMask = carPaintMask + carChromeMask * 0.8 + carResinMask * 0.35 + vCaliper * 0.6;
      float carBlur = clamp(roughnessFactor + uPaintParams.w * carPaintMask + carResinMask * 0.45, 0.0, 1.0);
      float carAo = mix(0.55, 1.0, smoothstep(0.04, 0.6, vCarLocalPos.y));
      float carDiffuseMask = carPaintMask + carResinMask + vCaliper;`
      : opts.kind === 'glass'
        ? `
      float carPaintMask = 0.0;
      float carChromeMask = 0.0;
      float carResinMask = 0.0;
      float carDirt = 0.0;
      float carF0 = 0.05;
      vec3 carF0Tint = vec3(0.92, 1.0, 0.98);
      float carSpecMask = 1.35;
      float carLampMask = 1.15;
      float carBlur = clamp(roughnessFactor, 0.0, 1.0);
      float carAo = 1.0;
      float carDiffuseMask = 0.35;`
        : `
      // ホイール: タイヤ（暗い頂点色）は粗く弱く、リムは金属らしく
      float carPaintMask = 0.0;
      float carChromeMask = 0.0;
      float carResinMask = 0.0;
      float carDirt = 0.0;
      float carF0 = 0.04;
      vec3 carF0Tint = vec3(1.0);
      float carSpecMask = mix(0.35, 0.9, clamp(roughnessFactor, 0.0, 1.0) < 0.6 ? 1.0 : 0.0);
      float carLampMask = 0.5;
      float carBlur = clamp(roughnessFactor, 0.0, 1.0);
      float carAo = 1.0;
      float carDiffuseMask = 0.85;`

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      varying vec3 vCarWorldPos;
      varying vec3 vCarLocalPos;
      varying vec3 vCarFwdV;
      varying vec3 vCarUpV;
      varying vec3 vCarSideV;
      uniform vec3 uCarZenith;
      uniform vec3 uCarHorizon;
      uniform vec3 uCarGround;
      uniform vec3 uCarCityGlow;
      uniform vec3 uCarLampColor;
      uniform float uCarNight;
      uniform float uCarTunnel;
      uniform float uCarWet;
      uniform float uCarRain;
      uniform float uCarTime;
      uniform float uCarEnvPresent;
      uniform float uCarLampPhase;
      uniform float uCarSpeed;
      uniform float uCarDropletFlow;
      uniform vec4 uCarNearPos[4];
      uniform vec3 uCarNearColor[4];
      uniform float uCarDetail;
      uniform float uCarAnalytic;
      uniform vec4 uPaintParams;
      uniform vec3 uPaintTint;
      float carHash(vec3 p) {
        return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
      }
      vec3 carEnvRadiance(vec3 dir) {
        float t = dir.y;
        vec3 sky = mix(uCarHorizon, uCarZenith, pow(clamp(t, 0.0, 1.0), 0.55));
        vec3 gnd = mix(uCarHorizon, uCarGround, pow(clamp(-t, 0.0, 1.0), 0.6));
        vec3 col = t >= 0.0 ? sky : gnd;
        // 地平線付近の街明かりの帯（ビルの窓・街灯の列の代表）
        col += uCarCityGlow * exp(-abs(t) * 5.5);
        return col;
      }`,
    )
    .replace(
      '#include <opaque_fragment>',
      `
      // ===== 車両質感: 解析環境反射・街灯・濡れ（carVisuals） =====
      {
        vec3 carNormalW = normalize(transpose(mat3(viewMatrix)) * normal);
        vec3 carViewDirW = normalize(cameraPosition - vCarWorldPos);
        float carDotNV = clamp(dot(carNormalW, carViewDirW), 0.0, 1.0);
        ${maskCode}
        vec3 carAdd = vec3(0.0);
        if (uCarAnalytic > 0.001) {
          vec3 refl = reflect(-carViewDirW, carNormalW);
          vec3 envCol = carEnvRadiance(refl);
          // 粗い面ほど平均的な明るさへ寄せる（ぼかしの近似）
          vec3 envAvg = (uCarZenith + uCarHorizon * 2.0 + uCarGround) * 0.25 + uCarCityGlow * 0.35;
          envCol = mix(envCol, envAvg, carBlur * 0.75);
          float fres = carF0 + (1.0 - carF0) * pow(1.0 - carDotNV, 5.0);
          // 動的キューブマップがある画質では補助に下げ、二重反射を防ぐ。
          // 無い画質（低・lite・初期化前）ではこれが唯一の映り込みになる。
          float envScale = mix(1.0, 0.38, uCarEnvPresent);
          float nightBoost = mix(0.85, 2.05, uCarNight);
          vec3 pearlTint = mix(vec3(1.0), uPaintTint, uPaintParams.y * pow(1.0 - carDotNV, 2.0) * carPaintMask);
          carAdd += envCol * carF0Tint * pearlTint * fres * carSpecMask
            * uCarAnalytic * uPaintParams.z * envScale * nightBoost * carAo
            * (1.0 + 0.7 * uCarWet * carPaintMask);
          // 拡散側の環境光（半球近似）。黒塗装は黒のまま、樹脂と色付き塗装の階調を守る。
          vec3 hemi = mix(uCarGround, uCarZenith + uCarCityGlow * 0.5, clamp(carNormalW.y * 0.5 + 0.5, 0.0, 1.0));
          carAdd += diffuseColor.rgb * hemi * 0.55 * envScale * carAo * carDiffuseMask;
          // 金属フレークのきらめき（近距離のみ。遠距離・低解像度ではノイズ化を防ぐ）
          float viewDist = length(vViewPosition);
          float nearFade = smoothstep(26.0, 7.0, viewDist) * uCarDetail;
          if (uPaintParams.x > 0.01 && carPaintMask > 0.5 && nearFade > 0.01) {
            vec3 cell = floor(vCarLocalPos * 260.0);
            float h = carHash(cell);
            float glint = step(0.9965, h) * pow(max(dot(refl, vec3(0.0, 1.0, 0.0)), 0.0), 2.0);
            carAdd += vec3(1.0, 0.98, 0.94) * glint * uPaintParams.x * nearFade
              * (0.25 + 0.75 * max(uCarNight, 0.35)) * 0.6;
          }
          // 雨天の水滴（上面のみ・車体ローカル座標。走行風で後方へ流れる）
          if (uCarRain > 0.01 && nearFade > 0.01 && carNormalW.y > 0.45) {
            vec2 duv = vec2(vCarLocalPos.x + uCarDropletFlow, vCarLocalPos.z) * 46.0;
            vec2 cellId = floor(duv);
            float h = carHash(vec3(cellId, 7.0));
            vec2 center = fract(duv) - 0.5;
            float drop = smoothstep(0.3, 0.05, length(center)) * step(0.88, h);
            carAdd += (uCarHorizon + uCarCityGlow) * drop * uCarRain * nearFade * 0.14
              * (carPaintMask + ${opts.kind === 'glass' ? '1.0' : '0.0'});
          }
        }
        ${playerCode}
        outgoingLight += carAdd;
      }
      #include <opaque_fragment>`,
    )
}

/**
 * 粗さへの濡れ・汚れの反映を roughnessmap_fragment の後に足すための
 * 置換文字列（body/glass 共通。呼び出し側で replace する）。
 */
export const CAR_WET_ROUGHNESS_GLSL = `
  // 濡れた塗装・ガラスは粗さが下がり、反射が締まる
  roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.42, uCarWet * 0.85);
`

// ---- CPU ミラー（テスト・比較画像生成用。GLSL と同じ式） ----

/** 解析環境反射の放射輝度（GLSL carEnvRadiance と同じ式） */
export function analyticEnvRadiance(
  dirY: number,
  env: { zenith: readonly number[]; horizon: readonly number[]; ground: readonly number[]; glow: readonly number[] },
): [number, number, number] {
  const t = dirY
  const mixv = (a: readonly number[], b: readonly number[], k: number): [number, number, number] => [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ]
  const col =
    t >= 0
      ? mixv(env.horizon, env.zenith, Math.pow(Math.min(1, t), 0.55))
      : mixv(env.horizon, env.ground, Math.pow(Math.min(1, -t), 0.6))
  const band = Math.exp(-Math.abs(t) * 5.5)
  return [col[0] + env.glow[0] * band, col[1] + env.glow[1] * band, col[2] + env.glow[2] * band]
}

/** 環境状態から解析反射色セットを作る（refreshEnvUniforms と同じ混ぜ方） */
export function analyticEnvColors(state: CarVisualEnvironment): {
  zenith: [number, number, number]
  horizon: [number, number, number]
  ground: [number, number, number]
  glow: [number, number, number]
} {
  const saved = { ...envState }
  Object.assign(envState, state)
  refreshEnvUniforms()
  const u = carVisualSharedUniforms
  const out = {
    zenith: u.uCarZenith.value.toArray() as [number, number, number],
    horizon: u.uCarHorizon.value.toArray() as [number, number, number],
    ground: u.uCarGround.value.toArray() as [number, number, number],
    glow: u.uCarCityGlow.value.toArray() as [number, number, number],
  }
  Object.assign(envState, saved)
  refreshEnvUniforms()
  return out
}

/** フレネル反射率（Schlick） */
export function fresnelSchlick(f0: number, dotNV: number): number {
  return f0 + (1 - f0) * Math.pow(1 - clamp01(dotNV), 5)
}

/**
 * 街灯ハイライトの強さ（GLSL と同じ式の1灯分）。
 * lampLocalX: 車体ローカル座標での街灯の前後位置（0=真横、負=後方）
 */
export function lampHighlight(
  normalLocal: readonly [number, number, number],
  viewLocal: readonly [number, number, number],
  pointLocal: readonly [number, number, number],
  lampLocalX: number,
  sideSign: -1 | 1,
  tunnel = 0,
): number {
  const spacing = LAMP_SPACING_MOTORWAY + (LAMP_SPACING_TUNNEL - LAMP_SPACING_MOTORWAY) * tunnel
  void spacing
  const lamp: [number, number, number] = [
    lampLocalX,
    LAMP_HEIGHT + (5.2 - LAMP_HEIGHT) * tunnel,
    sideSign * (6.0 + (4.6 - 6.0) * tunnel),
  ]
  const to: [number, number, number] = [lamp[0] - pointLocal[0], lamp[1] - pointLocal[1], lamp[2] - pointLocal[2]]
  const dist = Math.hypot(to[0], to[1], to[2])
  const l = to.map((v) => v / Math.max(dist, 0.001)) as [number, number, number]
  const sideGain = sideSign < 0 ? 1 + (0.52 - 1) * tunnel : 0.38 + (0.52 - 0.38) * tunnel
  const atten = sideGain / (1 + 0.014 * dist * dist)
  const hRaw: [number, number, number] = [l[0] + viewLocal[0], l[1] + viewLocal[1], l[2] + viewLocal[2]]
  const hLen = Math.hypot(hRaw[0], hRaw[1], hRaw[2]) || 1
  const ndh = Math.max(0, (normalLocal[0] * hRaw[0] + normalLocal[1] * hRaw[1] + normalLocal[2] * hRaw[2]) / hLen)
  const spec = Math.pow(ndh, 240) * 1.35 + Math.pow(ndh, 28) * 0.16
  const diff = Math.max(0, normalLocal[0] * l[0] + normalLocal[1] * l[1] + normalLocal[2] * l[2])
  return atten * (spec + diff * 0.1)
}

/** 濡れによる粗さ低下（GLSL と同じ式） */
export function wetRoughness(roughness: number, wet: number): number {
  return roughness + (roughness * 0.42 - roughness) * clamp01(wet) * 0.85
}
