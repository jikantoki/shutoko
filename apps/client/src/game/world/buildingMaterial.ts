/**
 * ビルの見た目（シェーダー）。
 *
 * 画像は使わず、壁の「横の位置」と「高さ」（m）から窓の格子を計算して描く。
 * 面の向きと位置から窓の位置を求めるので、LOD1（箱）にも LOD2（屋根の形あり）にも同じように使える。
 * 外壁のパターンは6種類あり、建物ごとに乱数で選ぶ（高い建物ほどオフィス・ガラス張りが多い）。
 *
 *   0 オフィス     … 格子状の窓
 *   1 連続窓       … 横一列につながった窓（白いパネル）
 *   2 ガラス張り   … カーテンウォール（ほぼ全面ガラス）
 *   3 マンション   … 縦長の窓＋ベランダの手すり
 *   4 雑居ビル     … カラフルな外壁、夜はネオン色の窓も
 *   5 低層タイル   … 茶色いタイルと小さな窓
 *
 * 夜はランダムに窓の明かりを点け、遠くでは窓が細かくなりすぎてチラつくので平均の色に溶かす。
 */
import * as THREE from 'three'
import type { SkyState } from './DayNight.ts'
import { TERRAIN_GLSL } from './Terrain.ts'

export const FACADE_NAMES = ['オフィス', '連続窓', 'ガラス張り', 'マンション', '雑居ビル', '低層タイル']

const vertexShader = /* glsl */ `
  attribute float seed;
  ${TERRAIN_GLSL}
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vSeed;
  varying float vHeight;
  #include <fog_pars_vertex>
  void main() {
    // seed = 高さ(m) × 256 + 乱数(0〜255)。頂点シェーダーで分けて渡す
    vHeight = floor(seed / 256.0);
    vSeed = (seed - vHeight * 256.0) / 256.0;
    vec4 world = modelMatrix * vec4(position, 1.0);
    // 地形の標高ぶん持ち上げる（足元が少し埋まるよう 0.3m 下げる）
    world.y += terrainHeight(world.xz) - 0.3;
    vWorld = world.xyz;
    vNormal = normal;
    // 窓の位置: 横 = 壁に沿った距離、縦 = 高さ（タイルの原点からの距離で計算して誤差を小さく）
    vec3 lp = (modelMatrix * vec4(position, 1.0)).xyz - modelMatrix[3].xyz;
    vec2 th = normalize(vec2(-normal.z, normal.x) + vec2(1e-4, 0.0));
    vUv = vec2(dot(lp.xz, th), lp.y);
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`

const fragmentShader = /* glsl */ `
  uniform vec3 lightDir;
  uniform vec3 lightColor;
  uniform vec3 hemiSky;
  uniform vec3 hemiGround;
  uniform float litRatio;
  uniform float windowGlow;
  uniform float day;
  uniform vec3 skyColor;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vSeed;
  varying float vHeight;
  #include <fog_pars_fragment>

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  // 高さで傾向を変えつつ、乱数で外壁パターンを選ぶ
  int pickStyle(float h, float r) {
    if (h >= 60.0) return r < 0.45 ? 2 : (r < 0.8 ? 0 : 1);
    if (h >= 20.0) return r < 0.3 ? 0 : (r < 0.5 ? 1 : (r < 0.62 ? 2 : 3));
    if (h >= 9.0) return r < 0.4 ? 3 : (r < 0.75 ? 4 : 5);
    return r < 0.45 ? 5 : (r < 0.8 ? 4 : 3);
  }

  void main() {
    vec3 n = normalize(vNormal);
    // LOD2 は面の表裏がそろっていないことがあるので、カメラ側を向くようにそろえる
    if (dot(n, cameraPosition - vWorld) < 0.0) n = -n;
    // 補間でわずかにずれた値が乱数（hash）で大きく増幅されて、窓がザラつくのを防ぐため丸める
    float bh = floor(vHeight + 0.5);                 // 建物の高さ（m）
    float sd = floor(vSeed * 4096.0 + 0.5) / 4096.0; // 建物ごとの乱数
    int style = pickStyle(bh, hash(vec3(sd * 57.0, 2.0, 8.0)));
    float v1 = hash(vec3(sd * 91.0, 1.0, 2.0));
    float v2 = hash(vec3(sd * 17.0, 3.0, 1.0));

    // ---- パターンごとの寸法と色 ----
    float floorH = 3.6;           // 1フロアの高さ
    float bayW = 2.4;             // 窓の間隔
    vec4 win = vec4(0.16, 0.84, 0.24, 0.80);  // 窓の範囲（横の始まり・終わり、縦の始まり・終わり）
    vec3 wallCol = vec3(0.34 + 0.12 * v1);
    vec3 glassCol = vec3(0.02, 0.025, 0.04);
    float shops = 1.0;            // 1階を店舗にするか
    if (style == 1) {
      floorH = 3.8; bayW = 1.6; win = vec4(0.03, 0.97, 0.30, 0.78);
      wallCol = mix(vec3(0.62, 0.62, 0.6), vec3(0.6, 0.57, 0.5), v2);
    } else if (style == 2) {
      floorH = 4.0; bayW = 1.5; win = vec4(0.05, 0.95, 0.10, 0.97);
      wallCol = vec3(0.12, 0.13, 0.15);
      glassCol = mix(vec3(0.03, 0.05, 0.08), vec3(0.04, 0.07, 0.06), v2);
    } else if (style == 3) {
      floorH = 2.9; bayW = 3.4; win = vec4(0.12, 0.58, 0.38, 0.9);
      wallCol = mix(vec3(0.56, 0.5, 0.42), vec3(0.62, 0.6, 0.56), v2) * (0.85 + 0.2 * v1);
      shops = 0.0;
    } else if (style == 4) {
      floorH = 3.2; bayW = 3.0; win = vec4(0.18, 0.82, 0.30, 0.78);
      vec3 a = vec3(0.62, 0.45, 0.48), b = vec3(0.45, 0.58, 0.52), c = vec3(0.62, 0.58, 0.45), d = vec3(0.45, 0.47, 0.52);
      wallCol = v2 < 0.25 ? a : (v2 < 0.5 ? b : (v2 < 0.75 ? c : d));
    } else if (style == 5) {
      floorH = 3.0; bayW = 2.2; win = vec4(0.28, 0.72, 0.32, 0.74);
      wallCol = mix(vec3(0.4, 0.25, 0.17), vec3(0.5, 0.38, 0.28), v2);
      shops = 0.0;
    }

    // 太陽（月）の光＋空からの光
    vec3 ambient = mix(hemiGround, hemiSky, 0.5 + 0.5 * n.y);
    vec3 light = (lightColor * max(dot(n, lightDir), 0.0) + ambient) * 0.42;
    vec3 wall = wallCol * light;
    vec3 col = wall;

    if (n.y < 0.55) {
      vec2 cell = vec2(vUv.x / bayW, vUv.y / floorH);
      vec2 id = floor(cell);
      vec2 f = fract(cell);
      float inWin = step(win.x, f.x) * step(f.x, win.y) * step(win.z, f.y) * step(f.y, win.w);
      float density = litRatio * mix(0.45, 1.3, hash(vec3(sd * 7.0, 5.0, 9.0)));
      if (style == 3) density *= 1.3; // マンションは夜に明かりが多い
      float lit = step(1.0 - density, hash(vec3(id, sd * 113.0)));
      vec3 warm = vec3(1.0, 0.76, 0.45);
      vec3 cool = vec3(0.72, 0.86, 1.0);
      float coolRate = style == 3 ? 0.85 : (style == 0 || style == 2 ? 0.45 : 0.62);
      vec3 wc = mix(warm, cool, step(coolRate, hash(vec3(id.y, sd * 31.0, 7.0))));
      // 雑居ビルは、ときどきネオン色
      if (style == 4) {
        float neon = hash(vec3(id, sd * 3.0));
        if (neon > 0.82) wc = neon > 0.91 ? vec3(1.0, 0.35, 0.65) : vec3(0.35, 0.9, 1.0);
      }
      wc *= (0.45 + 0.75 * hash(vec3(id, 3.0))) * windowGlow;
      // 昼のガラスは空を映して明るく見える（ガラス張りは特に）
      float mirror = style == 2 ? 0.55 : 0.32;
      vec3 glass = mix(glassCol + wallCol * 0.06, skyColor * mirror + light * 0.1, day);
      vec3 w = mix(glass, wc, lit);

      // マンションのベランダ（窓の下の手すり）
      if (style == 3) {
        float rail = step(f.y, 0.34) * step(0.04, f.x) * step(f.x, 0.96);
        w = mix(w, wallCol * 1.25 * light, rail);
        inWin = max(inWin, rail);
      }
      // ガラス張りは、各階の床の位置に暗い帯
      if (style == 2) {
        inWin *= step(0.1, f.y);
      }
      // 1階は店舗（明るい大きな窓）
      if (shops > 0.5 && bh > 8.0 && vUv.y < 4.2) {
        float shop = step(0.45, hash(vec3(floor(vUv.x / 6.0), sd * 5.0, 1.0)));
        float shopWin = step(0.6, vUv.y) * step(vUv.y, 3.4) * step(0.08, fract(vUv.x / 6.0));
        w = mix(glass, vec3(1.0, 0.86, 0.66) * 1.1 * windowGlow, shop);
        inWin = shopWin;
      }

      vec3 pattern = mix(wall, w, inWin);
      // 遠くは平均の色に（チラつき防止）
      vec2 fw = fwidth(cell);
      float fade = 1.0 - smoothstep(0.12, 0.38, max(fw.x, fw.y));
      float area = (win.y - win.x) * (win.w - win.z);
      vec3 avg = mix(wall, mix(glass, wc, density), area);
      col = mix(avg, pattern, fade);
    } else {
      // 屋上
      col = wallCol * (style == 2 ? 0.6 : 0.75) * light;
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`

/** 時刻に合わせて、光と窓の明かりを変える */
export function applySkyToBuildings(mat: THREE.ShaderMaterial, sky: SkyState): void {
  const u = mat.uniforms
  u.lightDir.value.copy(sky.lightDir)
  u.lightColor.value.copy(sky.lightColor).multiplyScalar(sky.lightIntensity)
  u.hemiSky.value.copy(sky.hemiSky).multiplyScalar(sky.hemiIntensity)
  u.hemiGround.value.copy(sky.hemiGround).multiplyScalar(sky.hemiIntensity)
  // 夜は3割ほどの窓に明かり、昼はまばらで暗め
  u.litRatio.value = 0.1 + 0.22 * sky.night
  u.windowGlow.value = 0.25 + 0.75 * sky.night
  u.day.value = sky.day
  u.skyColor.value.copy(sky.horizon)
}

export function createBuildingMaterial(
  terrainUniforms?: Record<string, THREE.IUniform>,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        lightDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
        lightColor: { value: new THREE.Color(0.3, 0.33, 0.45) },
        hemiSky: { value: new THREE.Color(0.26, 0.31, 0.48) },
        hemiGround: { value: new THREE.Color(0.12, 0.09, 0.06) },
        litRatio: { value: 0.32 },
        windowGlow: { value: 1 },
        day: { value: 0 },
        skyColor: { value: new THREE.Color(0.5, 0.6, 0.75) },
      },
    ]),
    vertexShader,
    fragmentShader,
    fog: true,
    // LOD2 の面は向きがそろっていないことがあるので、両面を描く
    side: THREE.DoubleSide,
  })
  Object.assign(mat.uniforms, terrainUniforms ?? dummyTerrainUniforms())
  return mat
}

/** 地形データがないとき用（どこでも標高0） */
export function dummyTerrainUniforms(): Record<string, THREE.IUniform> {
  const tex = new THREE.DataTexture(new Uint8Array([5]), 1, 1, THREE.RedFormat)
  tex.needsUpdate = true
  return {
    terrainMap: { value: tex },
    terrainOrigin: { value: new THREE.Vector2(-1e7, -1e7) },
    terrainSize: { value: new THREE.Vector2(1, 1) },
  }
}

/**
 * 標準マテリアル（単色表示・影用）にも、建物シェーダーと同じ地形の持ち上げを足す。
 */
export function applyTerrainDisplacement(
  mat: THREE.Material,
  terrainUniforms?: Record<string, THREE.IUniform>,
): void {
  const uniforms = terrainUniforms ?? dummyTerrainUniforms()
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_GLSL}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         transformed.y += terrainHeight((modelMatrix * vec4(position, 1.0)).xz) - 0.3;`,
      )
  }
}
