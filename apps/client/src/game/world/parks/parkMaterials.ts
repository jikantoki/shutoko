/**
 * 公園用マテリアル（全タイル共有）。
 *
 * 地面は MeshStandardMaterial に手続きシェーダーを差し込み、ワールド座標の
 * 多スケールノイズで芝・土・舗装・コート・砂・白線・人工芝を描き分ける。
 * テクスチャの繰り返し（従来の24mタイル＋大きな円形むら＝迷彩柄）を避け、
 * 近距離の繊維感・中距離の密度差と刈り込み方向・遠距離の広域色調を
 * ノイズのオクターブで分担する。夜間は通常の照明（太陽/月・半球光）に
 * 従い、公園灯の光だまりは別メッシュの加算合成で足す（PointLight は使わない）。
 */
import * as THREE from 'three'
import { applyTreeWindSway } from '../Trees.ts'

export const parkUniforms = {
  uParkTime: { value: 0 },
  /** 夜の度合い 0〜1（公園灯・光だまりの強さ） */
  uParkNight: { value: 0 },
  /** 地面の濡れ 0〜1（雨で暗く、反射を少し上げる） */
  uParkWet: { value: 0 },
  /** 風の強さ（立体草の揺れ） */
  uParkWind: { value: 1 },
}

const NOISE_GLSL = /* glsl */ `
  float parkHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float parkNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(parkHash(i), parkHash(i + vec2(1.0, 0.0)), u.x),
               mix(parkHash(i + vec2(0.0, 1.0)), parkHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float parkFbm(vec2 p) {
    float v = 0.0;
    float a = 0.55;
    for (int i = 0; i < 4; i++) {
      v += a * parkNoise(p);
      p = p * 2.13 + vec2(17.3, 9.1);
      a *= 0.5;
    }
    return v;
  }
`

let groundMat: THREE.MeshStandardMaterial | null = null

/** 公園地面（芝・土・舗装・コート・砂・白線・人工芝を aKind で切替） */
export function parkGroundMaterial(): THREE.MeshStandardMaterial {
  if (groundMat) return groundMat
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    stencilWrite: true,
    stencilRef: 1,
    stencilFunc: THREE.NotEqualStencilFunc,
  })
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, parkUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aKind;
        varying float vParkKind;
        varying vec3 vParkWorld;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vParkKind = aKind;
        vParkWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uParkWet;
        varying float vParkKind;
        varying vec3 vParkWorld;
        ${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 wp = vParkWorld.xz;
          float kind = vParkKind;
          // 広域の色調変化（遠距離）と中距離の密度差
          float broad = parkFbm(wp * 0.012);
          float mid = parkFbm(wp * 0.11 + 31.0);
          float fine = parkNoise(wp * 2.6);
          float micro = parkHash(floor(wp * 14.0));
          vec3 col = diffuseColor.rgb;
          if (kind < 0.5 || kind > 5.5) {
            // 芝（0）/ 人工芝（6）: 黄緑・深緑・乾燥した茶緑の混在
            float dry = smoothstep(0.55, 0.85, parkFbm(wp * 0.02 + 77.0));
            vec3 deep = col * vec3(0.68, 0.84, 0.60);
            vec3 fresh = col * vec3(1.10, 1.16, 0.84);
            vec3 dryCol = col * vec3(1.24, 1.06, 0.62);
            col = mix(deep, fresh, smoothstep(0.25, 0.75, mid));
            col = mix(col, dryCol, dry * 0.55);
            // 刈り込み方向（場所ごとにゆるく変わる向きの帯）
            float ang = parkNoise(floor(wp / 90.0)) * 3.14159;
            vec2 dir = vec2(cos(ang), sin(ang));
            float stripe = sin(dot(wp, dir) * 1.05) * 0.5 + 0.5;
            col *= 0.94 + stripe * 0.10;
            // 近距離の繊維感と密度の粒
            col *= 0.82 + fine * 0.30 + micro * 0.14;
            // 土が透ける薄い部分（人の通行・乾燥）
            float worn = smoothstep(0.72, 0.92, parkFbm(wp * 0.045 + 13.0));
            col = mix(col, vec3(0.32, 0.25, 0.16), worn * 0.38);
            if (kind > 5.5) col = mix(col, diffuseColor.rgb * 1.05, 0.55); // 人工芝は均一寄り
          } else if (kind < 1.5) {
            // 土: 砂質・赤土・踏み固め・小石
            float dirtPatch = parkFbm(wp * 0.06 + 51.0);
            col *= 0.78 + dirtPatch * 0.5;
            col = mix(col, col * vec3(1.18, 0.88, 0.72),
              smoothstep(0.5, 0.85, parkFbm(wp * 0.03 + 91.0)) * 0.6);
            col *= 0.85 + fine * 0.28;
            float pebble = step(0.965, parkHash(floor(wp * 9.0)));
            col = mix(col, vec3(0.55, 0.52, 0.48), pebble * 0.5);
            // 踏み固められた明るい帯状のむら
            col *= 0.94 + smoothstep(0.4, 0.8, parkNoise(wp * vec2(0.35, 0.05))) * 0.12;
          } else if (kind < 2.5) {
            // 舗装（園路）: 目地と色むら、縁の摩耗は頂点色側
            col *= 0.86 + mid * 0.28 + fine * 0.10;
            vec2 cell = abs(fract(wp / 1.5) - 0.5);
            float joint = smoothstep(0.47, 0.5, max(cell.x, cell.y));
            col *= 1.0 - joint * 0.22;
          } else if (kind < 3.5) {
            // コート面: ほぼ均一＋わずかな摩耗
            col *= 0.92 + mid * 0.14 + fine * 0.05;
          } else if (kind < 4.5) {
            // 砂・砂利
            col *= 0.8 + fine * 0.35 + micro * 0.18;
          } else {
            // 白線: わずかな汚れと欠け
            col *= 0.88 + fine * 0.16;
            col = mix(col, vec3(0.45, 0.42, 0.36),
              smoothstep(0.75, 0.95, parkNoise(wp * 1.4 + 7.0)) * 0.35);
          }
          col *= 0.9 + broad * 0.22;
          // 濡れると暗くなる（雨・雨上がり）
          col *= 1.0 - uParkWet * 0.32;
          diffuseColor.rgb = col;
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.55, uParkWet * 0.7);`)
  }
  mat.customProgramCacheKey = () => 'park-ground'
  groundMat = mat
  return mat
}

let solidMat: THREE.MeshStandardMaterial | null = null

/** 設備・フェンス支柱・ゴール等の合体メッシュ（頂点色） */
export function parkSolidMaterial(): THREE.MeshStandardMaterial {
  if (solidMat) return solidMat
  solidMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.72, metalness: 0.25, envMapIntensity: 0.5,
  })
  return solidMat
}

let leafMat: THREE.MeshStandardMaterial | null = null

/** 樹木・低木（Trees.ts のジオメトリ。風の揺れつき） */
export function parkLeafMaterial(): THREE.MeshStandardMaterial {
  if (leafMat) return leafMat
  leafMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, metalness: 0,
  })
  applyTreeWindSway(leafMat)
  return leafMat
}

let netMat: THREE.MeshStandardMaterial | null = null

/**
 * 防球ネット・フェンス網。
 * 網目はシェーダーで描き、距離で薄くして遠方で黒い壁・モアレにしない。
 * alphaTest で深度を書き、透明レイヤーの重なり問題を避ける。
 */
export function parkNetMaterial(): THREE.MeshStandardMaterial {
  if (netMat) return netMat
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.6,
    metalness: 0.3,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  })
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec2 vNetUv;
        varying float vNetDist;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vNetUv = uv;
        vec4 netWorld = modelMatrix * vec4(transformed, 1.0);
        vNetDist = distance(netWorld.xyz, cameraPosition);`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vNetUv;
        varying float vNetDist;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          // 菱形網目（防球ネット）。近距離は網目、遠距離は薄い面として残す
          vec2 g = vec2(vNetUv.x + vNetUv.y, vNetUv.x - vNetUv.y) * 6.5;
          vec2 f = abs(fract(g) - 0.5);
          float line = smoothstep(0.40, 0.5, max(f.x, f.y));
          float nearFade = 1.0 - smoothstep(32.0, 150.0, vNetDist);
          float alpha = mix(0.24, 0.08 + line * 0.48, nearFade);
          // 上端・下端のワイヤーは少し濃く
          alpha = max(alpha, smoothstep(0.25, 0.0, vNetUv.y) * 0.7);
          diffuseColor.a = alpha;
          // 遠方では少し明るくして黒壁化を防ぐ（空の明るさを拾う近似）
          diffuseColor.rgb *= 1.15 + (1.0 - nearFade) * 0.45;
        }`)
  }
  mat.customProgramCacheKey = () => 'park-net'
  netMat = mat
  return mat
}

let grassMat: THREE.MeshStandardMaterial | null = null

/**
 * 立体草（クロスカード）。頂点色で根元→先端のグラデーション、
 * インスタンス位置から位相を作って風で揺らす。alphaTest で抜く。
 */
export function parkGrassMaterial(): THREE.MeshStandardMaterial {
  if (grassMat) return grassMat
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    side: THREE.DoubleSide,
    alphaTest: 0.45,
  })
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, parkUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uParkTime;
        uniform float uParkWind;
        varying vec2 vGrassUv;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vGrassUv = uv;
        {
          vec2 phasePos = vec2(0.0);
          #ifdef USE_INSTANCING
            phasePos = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
          #endif
          float phase = dot(phasePos, vec2(0.53, 0.71));
          float sway = sin(uParkTime * 1.9 + phase) + 0.5 * sin(uParkTime * 3.7 + phase * 1.6);
          float h = clamp(transformed.y / 0.45, 0.0, 1.0);
          transformed.xz += vec2(0.82, 0.57) * sway * 0.035 * uParkWind * h * h;
        }`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vGrassUv;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          // 草束のシルエット: 下は広く、上は細い葉の筋に分かれる
          float x = abs(vGrassUv.x - 0.5) * 2.0;
          float blades = sin(vGrassUv.x * 40.0) * 0.5 + 0.5;
          float width = mix(1.0, 0.25 + blades * 0.55, vGrassUv.y);
          if (x > width) discard;
        }`)
  }
  mat.customProgramCacheKey = () => 'park-grass'
  grassMat = mat
  return mat
}

let glowMat: THREE.MeshBasicMaterial | null = null

/** 公園灯の発光部・光だまり（加算合成。夜だけ不透明度を上げる） */
export function parkGlowMaterial(): THREE.MeshBasicMaterial {
  if (glowMat) return glowMat
  glowMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  })
  return glowMat
}

/** 毎フレームの uniform 更新（割り当てなし） */
export function updateParkUniforms(time: number, night: number, wet: number, wind: number): void {
  parkUniforms.uParkTime.value = time
  parkUniforms.uParkNight.value = night
  parkUniforms.uParkWet.value = wet
  parkUniforms.uParkWind.value = wind
  if (glowMat) glowMat.opacity = night * 0.85
}
