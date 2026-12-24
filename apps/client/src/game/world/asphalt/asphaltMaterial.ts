/**
 * アスファルト質感の three.js 接続。
 *
 * 既存の路面マテリアル（MeshStandardMaterial）と街灯プール
 * （MeshBasicMaterial・加算）へ onBeforeCompile でシェーダーを差し込む。
 * ライト・描画パス・ドローコールは増やさず、詳細テクスチャは
 * チャンネルパッキングした256pxを1枚だけ全路面で共有する。
 *
 * 接続API（Game.ts 側は任意。呼ばなくても既存経路で動く）:
 *   setAsphaltEnvironment({ wet, raining, drying, night, shelter })
 *     wet を渡さない場合は material.roughness の低下から自動推定する
 *     （既存の wetRoadParams 経路）。shelter はトンネル内・高架下など
 *     雨が直接当たらない度合い。
 *   setAsphaltHeadlight({ position, direction, color, intensity })
 *     既存SpotLightと二重にしないため既定 intensity=0。
 *     白線の再帰反射と濡れた路面の光の伸びだけを足したい場合に使う。
 *   setAsphaltQuality(lite)  低画質では粗いスケールのみ（粒はアルベドに残る）
 */
import * as THREE from 'three'
import { generateDetailData, roadTypeParams, type RoadKind } from './asphaltCore.ts'
import { injectPoolShader, injectRoadShader } from './asphaltShader.ts'

interface Uniform<T> { value: T }

/** 全路面で共有するユニフォーム（1回更新すれば全マテリアルに効く） */
const shared = {
  uAsphaltWet: { value: -1 } as Uniform<number>,
  uAsphaltRaining: { value: 0 } as Uniform<number>,
  uAsphaltDrying: { value: 0 } as Uniform<number>,
  uAsphaltNight: { value: 0 } as Uniform<number>,
  uAsphaltShelter: { value: 0 } as Uniform<number>,
  uAsphaltDetailLevel: { value: 1 } as Uniform<number>,
  uAsphaltHeadPos: { value: new THREE.Vector3() } as Uniform<THREE.Vector3>,
  uAsphaltHeadDir: { value: new THREE.Vector3(1, 0, 0) } as Uniform<THREE.Vector3>,
  uAsphaltHeadColor: { value: new THREE.Color(1, 0.95, 0.85) } as Uniform<THREE.Color>,
  uAsphaltHeadIntensity: { value: 0 } as Uniform<number>,
}

let detailTexture: THREE.DataTexture | null = null

/** 詳細テクスチャ（遅延生成・1枚だけ。R=骨材高さ G=粗さむら B=低所 A=色むら） */
export function asphaltDetailTexture(): THREE.DataTexture {
  if (detailTexture) return detailTexture
  const { size, data } = generateDetailData(256)
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  // 浅い角度で見る路面のモアレ対策。実上限は three がクランプする
  tex.anisotropy = 8
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  detailTexture = tex
  return tex
}

export interface RoadMaterialOptions {
  kind?: RoadKind
  tunnel?: boolean
  bridge?: boolean
  /** 道路幅（m）。轍・継ぎ目・路肩の位置に使う。不明なら0 */
  widthM?: number
  lanes?: number
  /** 標示専用マテリアル（白線・横断歩道など） */
  markingOnly?: boolean
  /** 濡れを material.roughness から自動推定するか（路面は true） */
  autoWet?: boolean
}

const enhanced = new WeakSet<THREE.Material>()

/**
 * 路面マテリアルへアスファルト質感を付ける。同じマテリアルへの二重適用はしない。
 * 注入に失敗した場合は従来表示のまま（コンソールに1回だけ警告）。
 */
export function enhanceRoadMaterial(mat: THREE.MeshStandardMaterial, opts: RoadMaterialOptions = {}): void {
  if (enhanced.has(mat)) return
  enhanced.add(mat)
  const kind = opts.kind ?? 'primary'
  const p = roadTypeParams(kind, { tunnel: opts.tunnel, bridge: opts.bridge })
  const laneW = opts.widthM && opts.lanes ? Math.min(3.6, Math.max(2.6, opts.widthM / Math.max(1, opts.lanes))) : 3.4
  const type = new THREE.Vector4(
    opts.markingOnly ? 0.35 : 1.0, // 骨材の強さ
    p.grime,
    p.rutWear,
    opts.markingOnly ? 1 : 0,
  )
  const type2 = new THREE.Vector4(p.albedoScale, p.shoulderDust, p.porous ? 1 : 0, p.aggregateScale)
  const lane = new THREE.Vector2(opts.widthM ?? 0, laneW)
  const shelterMat = opts.tunnel ? 1 : 0
  const prev = mat.onBeforeCompile
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer)
    const result = injectRoadShader(shader.vertexShader, shader.fragmentShader)
    if (!result.ok) {
      console.warn('[asphalt] shader injection skipped:', result.missing.join(','))
      return
    }
    shader.vertexShader = result.vertexShader
    shader.fragmentShader = result.fragmentShader
    Object.assign(shader.uniforms, shared, {
      uAsphaltDetail: { value: asphaltDetailTexture() },
      uAsphaltAutoWet: { value: opts.autoWet === false ? 0 : 1 },
      uAsphaltShelterMat: { value: shelterMat },
      uAsphaltType: { value: type },
      uAsphaltType2: { value: type2 },
      uAsphaltLane: { value: lane },
    })
  }
  mat.customProgramCacheKey = () => 'r2-asphalt-road-v1'
}

export interface PoolMaterialOptions {
  tunnel?: boolean
  /** 灯具の高さ（m） */
  heightM?: number
  alongHalfM?: number
  acrossHalfM?: number
}

/** 街灯プールへ解析配光を付ける。トンネル本線は白色寄り（山手トンネル） */
export function enhancePoolMaterial(mat: THREE.MeshBasicMaterial, opts: PoolMaterialOptions = {}): void {
  if (enhanced.has(mat)) return
  enhanced.add(mat)
  const height = opts.heightM ?? (opts.tunnel ? 5.0 : 8.5)
  const prev = mat.onBeforeCompile
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer)
    const result = injectPoolShader(shader.vertexShader, shader.fragmentShader)
    if (!result.ok) {
      console.warn('[asphalt] pool shader injection skipped:', result.missing.join(','))
      return
    }
    shader.vertexShader = result.vertexShader
    shader.fragmentShader = result.fragmentShader
    Object.assign(shader.uniforms, {
      uAsphaltDetail: { value: asphaltDetailTexture() },
      uAsphaltWet: shared.uAsphaltWet,
      uAsphaltDetailLevel: shared.uAsphaltDetailLevel,
      uPoolHeight: { value: height },
      uPoolAlongHalf: { value: opts.alongHalfM ?? (opts.tunnel ? 7 : 18) },
      uPoolAcrossHalf: { value: opts.acrossHalfM ?? (opts.tunnel ? 5 : 9) },
      uPoolProBeam: { value: opts.tunnel ? 0.55 : 0.3 },
      uPoolWhiten: { value: opts.tunnel ? 0.6 : 0.16 },
      uPoolGain: { value: 1.0 },
    })
  }
  mat.customProgramCacheKey = () => 'r2-asphalt-pool-v1'
}

// ---------------------------------------------------------------- 接続API

export interface AsphaltEnvironment {
  /** 路面の濡れ 0〜1。省略時は自動推定に戻す */
  wet?: number
  /** 今降っている強さ 0〜1 */
  raining?: number
  /** 雨上がりの乾き具合 0〜1 */
  drying?: number
  night?: number
  /** 雨が直接当たらない度合い 0〜1（トンネル内・高架下） */
  shelter?: number
}

export function setAsphaltEnvironment(env: AsphaltEnvironment): void {
  if (env.wet !== undefined) shared.uAsphaltWet.value = Math.min(1, Math.max(0, env.wet))
  if (env.raining !== undefined) shared.uAsphaltRaining.value = Math.min(1, Math.max(0, env.raining))
  if (env.drying !== undefined) shared.uAsphaltDrying.value = Math.min(1, Math.max(0, env.drying))
  if (env.night !== undefined) shared.uAsphaltNight.value = Math.min(1, Math.max(0, env.night))
  if (env.shelter !== undefined) shared.uAsphaltShelter.value = Math.min(1, Math.max(0, env.shelter))
}

/** 濡れの自動推定に戻す（material.roughness から読む） */
export function clearAsphaltWetOverride(): void {
  shared.uAsphaltWet.value = -1
}

export interface AsphaltHeadlight {
  position: { x: number; y: number; z: number }
  /** 進行方向（正規化不要） */
  direction: { x: number; y: number; z: number }
  color?: { r: number; g: number; b: number }
  /** 0で無効。再帰反射と濡れの伸びだけなので 0.5〜1.5 程度 */
  intensity: number
}

export function setAsphaltHeadlight(h: AsphaltHeadlight): void {
  shared.uAsphaltHeadPos.value.set(h.position.x, h.position.y, h.position.z)
  shared.uAsphaltHeadDir.value.set(h.direction.x, h.direction.y, h.direction.z).normalize()
  if (h.color) shared.uAsphaltHeadColor.value.setRGB(h.color.r, h.color.g, h.color.b)
  shared.uAsphaltHeadIntensity.value = Math.max(0, h.intensity)
}

/** 低画質では粗いスケールのみ引く（骨材の粒はアルベド側に残る） */
export function setAsphaltQuality(lite: boolean): void {
  shared.uAsphaltDetailLevel.value = lite ? 0 : 1
}

/** 現在の共有状態（デバッグ・テスト用） */
export function asphaltEnvironmentState(): Required<AsphaltEnvironment> & { detailLevel: number; headlightIntensity: number } {
  return {
    wet: shared.uAsphaltWet.value,
    raining: shared.uAsphaltRaining.value,
    drying: shared.uAsphaltDrying.value,
    night: shared.uAsphaltNight.value,
    shelter: shared.uAsphaltShelter.value,
    detailLevel: shared.uAsphaltDetailLevel.value,
    headlightIntensity: shared.uAsphaltHeadIntensity.value,
  }
}
