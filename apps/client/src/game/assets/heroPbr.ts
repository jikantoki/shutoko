/**
 * G14: hero-surface（歩道・縁石・コンクリート壁・ガードレール）の
 * CC0 写真 PBR 変調。
 *
 * 方針:
 * - ベースカラーは手続き生成のまま（点字ブロック・縁石の帯・型枠継ぎ目・
 *   ガードレールの汚れ絵を消さない）。写真は detail（輝度を平均 0.5 に
 *   正規化したグレースケール）・法線・粗さの「変調」としてだけ重ねる。
 * - 予算: 合計 6MiB 以内・1枚 1024px 以内（実測 1.52MiB。
 *   tools/assets/build-hero-pbr.py）。KTX2 は Basis トランスコーダが
 *   現行パイプラインに無く、この規模では導入コストに見合わないため
 *   WebP（TextureLoader がそのまま読める）。
 * - 高画質以上（detailRadius >= 1400。低 500・中 900・高 1400・最高 2000）
 *   でのみ遅延読み込みする。未登録・読み込み失敗・低中画質では
 *   手続き生成のまま（フォールバック）。
 * - タイリングは実寸基準: 各面の UV が何 m 分かを uvMetres に持ち、
 *   写真の実寸 tileM で割って repeat を決める。繰り返し感を消すため
 *   detail / rough はスケールと回転の違う2枚目を 35% 混ぜる
 *   （法線は接線の向きを壊さないよう回転させない）。
 * - 濡れ: uHeroWet（0〜1）で粗さを下げて色を沈める。元の
 *   material.roughness は変えず、粗さマップは平均で割った変調として
 *   掛けるので、乾いた状態の平均の粗さは従来どおり。
 */
import * as THREE from 'three'
import type { PbrSet } from './loader.ts'

export type HeroSurface = 'sidewalk' | 'curb' | 'wall' | 'guardrail'

export interface HeroSpec {
  /** 登録キー（registry.ts） */
  key: string
  /** 写真テクスチャの実寸（m 四方。Poly Haven の dimensions） */
  tileM: number
  /** この面の UV 1.0 が何 m 分か [u, v]（ジオメトリ生成側の約束） */
  uvMetres: [number, number]
  /** detail 変調の強さ 0〜1 */
  detailStrength: number
  /** 粗さ変調の強さ 0〜1 */
  roughStrength: number
  /** 加工済み粗さテクスチャの平均値（build-hero-pbr.py の実測） */
  roughMean: number
  /** 法線の強さ（登録簿の normalScale と一致させる） */
  normalScale: number
  /** 2枚目サンプルのスケール倍率（1未満 = 大きいタイルで重ねる） */
  secondScale: number
  /** 2枚目サンプルの回転（度。detail / rough のスカラー場だけ） */
  secondRotDeg: number
  /** 濡れたときの粗さ倍率（wet=1 でこの倍率まで下げる） */
  wetRoughMul: number
  /** 濡れたときの色の沈み（wet=1 でこの割合だけ暗くする） */
  wetDarken: number
}

export const HERO_SPECS: Record<HeroSurface, HeroSpec> = {
  // 歩道上面。UV: u = 距離/2m、v = 歩道幅全体（縁石帯 0.07 ≒ 0.15m から
  // v 1.0 ≒ 2.14m）。写真は brushed_concrete_03（実寸 2.0m）
  sidewalk: {
    key: 'texture/hero-sidewalk', tileM: 2.0, uvMetres: [2, 2.14],
    detailStrength: 0.55, roughStrength: 0.7, roughMean: 0.8558,
    normalScale: 0.35, secondScale: 0.37, secondRotDeg: 24,
    wetRoughMul: 0.55, wetDarken: 0.16,
  },
  // 縁石の面。歩道と同一マテリアル（curbMat）のため detail / rough だけを
  // 面の向き（法線の上向き度）で混ぜ、法線は歩道側を共有する。
  // 写真は granular_concrete（実寸 2.4m）
  curb: {
    key: 'texture/hero-curb', tileM: 2.4, uvMetres: [2, 1.86],
    detailStrength: 0.5, roughStrength: 0.6, roughMean: 0.7535,
    normalScale: 0.35, secondScale: 0.41, secondRotDeg: -31,
    wetRoughMul: 0.55, wetDarken: 0.16,
  },
  // コンクリート壁。UV: 4m 四方で 1.0（concreteTexture と同じ）。
  // 写真は concrete_wall_006（実寸 2.0m。型枠パネルの継ぎ目が弱いもの）
  wall: {
    key: 'texture/hero-wall', tileM: 2.0, uvMetres: [4, 4],
    detailStrength: 0.45, roughStrength: 0.5, roughMean: 0.7703,
    normalScale: 0.3, secondScale: 0.43, secondRotDeg: 17,
    wetRoughMul: 0.6, wetDarken: 0.14,
  },
  // ガードレールの白ビーム。UV: u = 距離/4m、v = ビーム高 0.37m で 1.0。
  // 写真は blue_metal_plate（塗装金属・実寸 2.5m）。色は使わず傷と粗さだけ
  guardrail: {
    key: 'texture/hero-guardrail', tileM: 2.5, uvMetres: [4, 0.37],
    detailStrength: 0.38, roughStrength: 0.8, roughMean: 0.2826,
    normalScale: 0.25, secondScale: 0.53, secondRotDeg: 12,
    wetRoughMul: 0.45, wetDarken: 0.08,
  },
}

/** 予算（G14）: 合計バイト数と1枚の最大辺 */
export const HERO_BUDGET_BYTES = 6 * 1024 * 1024
export const HERO_MAX_TEXTURE_PX = 1024

/** 高画質以上でのみ有効（detailRadius は低500・中900・高1400・最高2000） */
export function heroGate(detailRadius: number, lite: boolean): boolean {
  return !lite && detailRadius >= 1400
}

/** 実寸基準の repeat（UV 1.0 = uvMetres m を tileM m の写真で割る） */
export function heroRepeat(spec: HeroSpec): [number, number] {
  return [spec.uvMetres[0] / spec.tileM, spec.uvMetres[1] / spec.tileM]
}

/** repeat から逆算したタイル実寸（m）。uvMetres と一致するはず */
export function heroTileMetres(spec: HeroSpec): [number, number] {
  const r = heroRepeat(spec)
  return [spec.uvMetres[0] / r[0], spec.uvMetres[1] / r[1]]
}

/**
 * フォールバック判定（純粋関数）。有効化されていて読み込み済みの面だけ
 * 'hero'、それ以外は 'procedural'（手続き生成のまま）。
 * 歩道マテリアルは縁石セットが欠けても歩道セットだけで成立する。
 */
export function heroSelection(
  enabled: boolean,
  loaded: ReadonlySet<HeroSurface>,
): Record<'curbMat' | 'wallMat' | 'guardBeamMat', 'hero' | 'procedural'> {
  const on = (s: HeroSurface) => enabled && loaded.has(s)
  return {
    curbMat: on('sidewalk') ? 'hero' : 'procedural',
    wallMat: on('wall') ? 'hero' : 'procedural',
    guardBeamMat: on('guardrail') ? 'hero' : 'procedural',
  }
}

// ---------------------------------------------------------------
// マテリアルへの適用
// ---------------------------------------------------------------

interface HeroUniforms {
  uHeroDetail: { value: THREE.Texture | null }
  uHeroRough: { value: THREE.Texture | null }
  uHeroRepeat: { value: THREE.Vector2 }
  uHeroSecond: { value: THREE.Matrix3 }
  uHeroParams: { value: THREE.Vector4 } // detailStrength, roughStrength, roughMean, wetDarken
  uHeroWet: { value: number }
  uHeroWetRoughMul: { value: number }
  uHeroDetail2: { value: THREE.Texture | null }
  uHeroRough2: { value: THREE.Texture | null }
  uHeroRepeat2: { value: THREE.Vector2 }
  uHeroSecond2: { value: THREE.Matrix3 }
  uHeroParams2: { value: THREE.Vector4 }
}

/** 2枚目サンプルの変換（メートル空間で回転・縮小してからタイル座標へ） */
function secondMatrix(spec: HeroSpec): THREE.Matrix3 {
  const a = THREE.MathUtils.degToRad(spec.secondRotDeg)
  const s = spec.secondScale
  const cos = Math.cos(a) * s
  const sin = Math.sin(a) * s
  // uv(タイル) -> メートル -> 回転/縮小 -> タイル。オフセットで位相をずらす
  const [mu, mv] = spec.uvMetres
  return new THREE.Matrix3().set(
    (cos * mu) / spec.tileM, (-sin * mv) / spec.tileM, 0.37,
    (sin * mu) / spec.tileM, (cos * mv) / spec.tileM, 0.61,
    0, 0, 1,
  )
}

function makeUniforms(
  primary: PbrSet, spec: HeroSpec,
  secondary?: { set: PbrSet; spec: HeroSpec },
): HeroUniforms {
  const params = (sp: HeroSpec) =>
    new THREE.Vector4(sp.detailStrength, sp.roughStrength, sp.roughMean, sp.wetDarken)
  return {
    uHeroDetail: { value: primary.detailMap ?? null },
    uHeroRough: { value: primary.roughnessMap ?? null },
    uHeroRepeat: { value: new THREE.Vector2(...heroRepeat(spec)) },
    uHeroSecond: { value: secondMatrix(spec) },
    uHeroParams: { value: params(spec) },
    uHeroWet: { value: 0 },
    uHeroWetRoughMul: { value: spec.wetRoughMul },
    uHeroDetail2: { value: secondary?.set.detailMap ?? null },
    uHeroRough2: { value: secondary?.set.roughnessMap ?? null },
    uHeroRepeat2: { value: new THREE.Vector2(...(secondary ? heroRepeat(secondary.spec) : [1, 1])) },
    uHeroSecond2: { value: secondary ? secondMatrix(secondary.spec) : new THREE.Matrix3() },
    uHeroParams2: { value: secondary ? params(secondary.spec) : params(spec) },
  }
}

const HERO_GLSL_HEAD = /* glsl */ `
uniform sampler2D uHeroDetail;
uniform sampler2D uHeroRough;
uniform vec2 uHeroRepeat;
uniform mat3 uHeroSecond;
uniform vec4 uHeroParams;
uniform float uHeroWet;
uniform float uHeroWetRoughMul;
#ifdef HERO_SECONDARY
uniform sampler2D uHeroDetail2;
uniform sampler2D uHeroRough2;
uniform vec2 uHeroRepeat2;
uniform mat3 uHeroSecond2;
uniform vec4 uHeroParams2;
varying vec3 vHeroWorldNormal;
#endif
vec2 heroSample(sampler2D detailTex, sampler2D roughTex, vec2 uv, vec2 repeat, mat3 second) {
  vec2 a = vec2(texture2D(detailTex, uv * repeat).r, texture2D(roughTex, uv * repeat).r);
  vec2 uv2 = (second * vec3(uv, 1.0)).xy;
  vec2 b = vec2(texture2D(detailTex, uv2).r, texture2D(roughTex, uv2).r);
  return mix(a, b, 0.35);
}
`

/** シェーダー注入（テストからも文字列として検証できるよう分離） */
export function injectHeroShader(
  shader: { vertexShader: string; fragmentShader: string },
  secondary: boolean,
): void {
  if (secondary) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHeroWorldNormal;')
      .replace(
        '#include <defaultnormal_vertex>',
        '#include <defaultnormal_vertex>\n'
        + 'vHeroWorldNormal = normalize(mat3(modelMatrix) * objectNormal);',
      )
  }
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${HERO_GLSL_HEAD}`)
    .replace(
      '#include <map_fragment>',
      /* glsl */ `#include <map_fragment>
      #ifdef HERO_PBR
      {
        vec2 hero = heroSample(uHeroDetail, uHeroRough, vMapUv, uHeroRepeat, uHeroSecond);
        vec4 heroParams = uHeroParams;
        #ifdef HERO_SECONDARY
        // 縁石の面（横向き）では縁石セット、上面では歩道セットを使う
        float heroSide = 1.0 - smoothstep(0.35, 0.75, abs(normalize(vHeroWorldNormal).y));
        vec2 hero2 = heroSample(uHeroDetail2, uHeroRough2, vMapUv, uHeroRepeat2, uHeroSecond2);
        hero = mix(hero, hero2, heroSide);
        heroParams = mix(uHeroParams, uHeroParams2, heroSide);
        #endif
        // detail は平均 0.5。手続き生成の色へ変調として掛ける（置き換えない）
        float heroDetailMul = 1.0 + (hero.x - 0.5) * 2.0 * heroParams.x;
        diffuseColor.rgb *= heroDetailMul * (1.0 - heroParams.w * uHeroWet);
        // 粗さは平均で割った変調。元の material.roughness の平均は保たれる
        float heroRoughMul = mix(1.0, hero.y / max(heroParams.z, 0.05), heroParams.y);
        heroRoughMul *= mix(1.0, uHeroWetRoughMul, uHeroWet);
        // roughnessmap_fragment 側で使うためグローバルへ退避
        heroRoughMulGlobal = heroRoughMul;
      }
      #endif`,
    )
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      #ifdef HERO_PBR
      roughnessFactor = clamp(roughnessFactor * heroRoughMulGlobal, 0.03, 1.0);
      #endif`,
    )
  // map_fragment より前にグローバルを宣言する
  shader.fragmentShader = shader.fragmentShader.replace(
    'vec2 heroSample(',
    'float heroRoughMulGlobal = 1.0;\nvec2 heroSample(',
  )
}

interface HeroState {
  uniforms: HeroUniforms
  normalMap: THREE.Texture | null
  normalScale: number
  origNormalMap: THREE.Texture | null
  origBumpMap: THREE.Texture | null
  origBumpScale: number
  origNormalScale: THREE.Vector2
}

/**
 * マテリアルへ hero 変調を取り付ける（1回だけ。2回目以降は何もしない）。
 * secondary は縁石のように同一マテリアルで面ごとに混ぜる場合だけ渡す。
 */
export function applyHeroPbr(
  mat: THREE.MeshStandardMaterial,
  primary: PbrSet,
  spec: HeroSpec,
  secondary?: { set: PbrSet; spec: HeroSpec },
): boolean {
  if (mat.userData.heroPbr || !primary.detailMap || !primary.roughnessMap) return false
  const uniforms = makeUniforms(primary, spec, secondary)
  const state: HeroState = {
    uniforms,
    normalMap: primary.normalMap ?? null,
    normalScale: spec.normalScale,
    origNormalMap: mat.normalMap,
    origBumpMap: mat.bumpMap,
    origBumpScale: mat.bumpScale,
    origNormalScale: mat.normalScale.clone(),
  }
  mat.userData.heroPbr = state
  const prevCompile = mat.onBeforeCompile
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.call(mat, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    injectHeroShader(shader, !!secondary)
  }
  // 既存の注入（K7 面ごとの明度抽選等）がある場合、そのキャッシュキーも
  // 合成する。合成しないと、注入付きマテリアルと注入無しマテリアルで
  // プログラムを取り違える恐れがある（2026-12-26、K7）
  const prevKey = mat.customProgramCacheKey
  mat.customProgramCacheKey = () =>
    `hero-pbr-v1${secondary ? '-secondary' : ''}|${prevKey.call(mat)}`
  if (secondary) mat.defines = { ...(mat.defines ?? {}), HERO_SECONDARY: 1 }
  setHeroEnabled(mat, true)
  return true
}

/** hero 変調の有効/無効。無効時は法線・バンプも元の手続き生成へ戻す */
export function setHeroEnabled(mat: THREE.MeshStandardMaterial, on: boolean): void {
  const state = mat.userData.heroPbr as HeroState | undefined
  if (!state) return
  mat.defines = { ...(mat.defines ?? {}), ...(on ? { HERO_PBR: 1 } : {}) }
  if (!on) delete mat.defines.HERO_PBR
  if (on) {
    if (state.normalMap) {
      mat.normalMap = state.normalMap
      mat.normalScale.setScalar(state.normalScale)
      mat.bumpMap = null // 法線とバンプの二重掛けを避ける
    }
  } else {
    mat.normalMap = state.origNormalMap
    mat.normalScale.copy(state.origNormalScale)
    mat.bumpMap = state.origBumpMap
    mat.bumpScale = state.origBumpScale
  }
  mat.needsUpdate = true
}

/** 濡れ具合 0〜1（雨・雨上がり）。未適用マテリアルでは何もしない */
export function setHeroWet(mat: THREE.MeshStandardMaterial, wet: number): void {
  const state = mat.userData.heroPbr as HeroState | undefined
  if (state) state.uniforms.uHeroWet.value = THREE.MathUtils.clamp(wet, 0, 1)
}

/** hero 変調が取り付いているか */
export function heroApplied(mat: THREE.MeshStandardMaterial): boolean {
  return !!mat.userData.heroPbr
}
