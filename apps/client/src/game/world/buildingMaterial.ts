/**
 * ビルの見た目（シェーダー）。
 *
 * 画像は使わず、壁の「横の位置」と「高さ」（m）から窓の格子を計算して描く。
 * 面の向きと位置から窓の位置を求めるので、LOD1（箱）にも LOD2（屋根の形あり）にも同じように使える。
 * 外壁のパターンは7種類あり、PLATEAU の用途クラス（seed の下位4bit）で選ぶ。
 * 用途が不明な建物は高さと乱数で選ぶ（高い建物ほどオフィス・ガラス張りが多い）。
 *   用途: 1 住宅→5 / 2 共同住宅→3 / 3 店舗→4 / 4 業務→0・1・2 / 5 宿泊→0・1 /
 *         6 文化厚生・7 教育・8 官公庁→0・1 / 9 運輸倉庫・10 工場→6
 *
 *   0 オフィス     … 格子状の窓
 *   1 連続窓       … 横一列につながった窓（白いパネル）
 *   2 ガラス張り   … カーテンウォール（ほぼ全面ガラス）
 *   3 マンション   … 縦長の窓＋ベランダの手すり
 *   4 雑居ビル     … カラフルな外壁、夜はネオン色の窓も
 *   5 低層タイル   … 茶色いタイルと小さな窓
 *   6 工場・倉庫   … 窓の少ない大きな壁
 *
 * 夜はランダムに窓の明かりを点け、遠くでは窓が細かくなりすぎてチラつくので平均の色に溶かす。
 * 明かりの窓はインテリアマッピングで部屋の奥行き（天井・床・奥の壁・ブラインド）を描くので、
 * 視点が動くと窓の向こうに立体感が出る。1階は店舗・看板帯・シャッターを描き分ける。
 */
import * as THREE from 'three'
import type { SkyState } from './DayNight.ts'
import { TERRAIN_GLSL } from './Terrain.ts'

export const FACADE_NAMES = ['オフィス', '連続窓', 'ガラス張り', 'マンション', '雑居ビル', '低層タイル', '工場・倉庫']

const vertexShader = /* glsl */ `
  attribute float seed;
  ${TERRAIN_GLSL}
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec2 vUv;
  varying float vSeed;
  varying float vHeight;
  varying float vUsage;
  #include <fog_pars_vertex>
  void main() {
    // seed = 高さ(m) × 256 + 乱数上位4bit × 16 + 用途クラス。頂点シェーダーで分けて渡す
    vHeight = floor(seed / 256.0);
    float low = seed - vHeight * 256.0;
    vUsage = mod(low, 16.0);
    vSeed = floor(low / 16.0) / 16.0;
    vec4 world = modelMatrix * vec4(position, 1.0);
    // 地形の標高ぶん持ち上げる（足元が少し埋まるよう 0.3m 下げる）
    world.y += terrainHeight(world.xz) - 0.3;
    vWorld = world.xyz;
    vNormal = normal;
    // 窓の位置: 横 = 壁に沿った距離、縦 = 高さ（タイルの原点からの距離で計算して誤差を小さく）
    vec3 lp = (modelMatrix * vec4(position, 1.0)).xyz - modelMatrix[3].xyz;
    vec2 th = normalize(vec2(-normal.z, normal.x) + vec2(1e-4, 0.0));
    vTangent = vec3(th.x, 0.0, th.y);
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
  varying vec3 vTangent;
  varying vec2 vUv;
  varying float vSeed;
  varying float vHeight;
  varying float vUsage;
  #include <fog_pars_fragment>

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  // 用途クラスで外壁パターンを選ぶ（不明なときは高さと乱数）
  int pickStyle(float h, float r, float usage) {
    int u = int(usage + 0.5);
    if (u == 1) return 5;                          // 住宅
    if (u == 2) return 3;                          // 共同住宅
    if (u == 3) return 4;                          // 店舗
    if (u == 4) return h >= 40.0 ? (r < 0.5 ? 2 : 0) : (r < 0.6 ? 0 : 1); // 業務
    if (u == 5) return r < 0.6 ? 1 : 0;            // 宿泊
    if (u == 6 || u == 7 || u == 8) return r < 0.65 ? 1 : 0; // 文化厚生・教育・官公庁
    if (u == 9 || u == 10) return 6;               // 運輸倉庫・工場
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
    int style = pickStyle(bh, hash(vec3(sd * 57.0, 2.0, 8.0)), vUsage);
    float v1 = hash(vec3(sd * 91.0, 1.0, 2.0));
    float v2 = hash(vec3(sd * 17.0, 3.0, 1.0));

    // ---- パターンごとの寸法と色 ----
    float floorH = 3.6;           // 1フロアの高さ
    float bayW = 2.4;             // 窓の間隔
    vec4 win = vec4(0.16, 0.84, 0.24, 0.80);  // 窓の範囲（横の始まり・終わり、縦の始まり・終わり）
    vec3 wallCol = mix(vec3(0.3, 0.31, 0.34), vec3(0.42, 0.38, 0.32), v2) * (0.85 + 0.3 * v1);
    vec3 glassCol = vec3(0.015, 0.03, 0.055);
    float shops = 1.0;            // 1階を店舗にするか
    if (style == 1) {
      floorH = 3.8; bayW = 1.6; win = vec4(0.03, 0.97, 0.30, 0.78);
      wallCol = mix(vec3(0.48, 0.48, 0.47), vec3(0.5, 0.45, 0.38), v2);
    } else if (style == 2) {
      floorH = 4.0; bayW = 1.5; win = vec4(0.05, 0.95, 0.10, 0.97);
      wallCol = vec3(0.12, 0.13, 0.15);
      glassCol = mix(vec3(0.02, 0.045, 0.085), vec3(0.025, 0.06, 0.07), v2);
    } else if (style == 3) {
      floorH = 2.9; bayW = 3.4; win = vec4(0.12, 0.58, 0.38, 0.9);
      wallCol = mix(vec3(0.46, 0.39, 0.31), vec3(0.5, 0.47, 0.42), v2) * (0.85 + 0.2 * v1);
      shops = 0.0;
    } else if (style == 4) {
      floorH = 3.2; bayW = 3.0; win = vec4(0.18, 0.82, 0.30, 0.78);
      vec3 a = vec3(0.5, 0.34, 0.36), b = vec3(0.34, 0.46, 0.4), c = vec3(0.5, 0.45, 0.33), d = vec3(0.35, 0.38, 0.44);
      wallCol = v2 < 0.25 ? a : (v2 < 0.5 ? b : (v2 < 0.75 ? c : d));
    } else if (style == 5) {
      floorH = 3.0; bayW = 2.2; win = vec4(0.28, 0.72, 0.32, 0.74);
      wallCol = mix(vec3(0.4, 0.25, 0.17), vec3(0.5, 0.38, 0.28), v2);
      shops = 0.0;
    } else if (style == 6) {
      // 工場・倉庫: 大きな壁に小さな窓がまばらに付く
      floorH = 4.6; bayW = 4.2; win = vec4(0.3, 0.7, 0.55, 0.85);
      wallCol = mix(vec3(0.42, 0.4, 0.36), vec3(0.36, 0.38, 0.4), v2);
      shops = 0.0;
    }

    // 太陽（月）の光＋空からの光
    vec3 ambient = mix(hemiGround, hemiSky, 0.5 + 0.5 * n.y);
    vec3 light = (lightColor * max(dot(n, lightDir), 0.0) + ambient) * 0.34;
    vec3 wall = wallCol * light;
    // 外壁の質感: 雨だれの筋、パネルの目地、階ごとのスラブの影
    if (n.y < 0.55) {
      float streak = hash(vec3(floor(vUv.x * 1.7), sd * 13.0, 4.0));
      wall *= 1.0 - 0.16 * smoothstep(0.72, 1.0, streak) * (0.4 + 0.6 * hash(vec3(floor(vUv.y * 0.35), floor(vUv.x * 1.7), sd)));
      float seam = 1.0 - smoothstep(0.0, 0.015, abs(fract(vUv.x / 3.6) - 0.5) - 0.485);
      wall *= 1.0 - 0.18 * seam;
      float slab = 1.0 - smoothstep(0.0, 0.10, fract(vUv.y / floorH));
      wall *= 1.0 - 0.22 * slab;
      // 足元の汚れ
      wall *= 0.72 + 0.28 * smoothstep(0.0, 1.6, vUv.y);
    }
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
      float mirror = style == 2 ? 0.3 : 0.15;
      vec3 viewDir = normalize(cameraPosition - vWorld);
      // 斜めから見たガラスほど空を映す（フレネル）
      float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
      vec3 glass = mix(glassCol + wallCol * 0.06, skyColor * mirror + light * 0.1, day);
      glass *= 0.72 + 0.55 * hash(vec3(id, sd * 61.0));
      glass += skyColor * fres * (0.15 + 0.35 * day);
      // インテリアマッピング: 明かりの窓の向こうに部屋の奥行きを描く
      vec2 roomUv = vec2((f.x - win.x) / max(win.y - win.x, 0.01), (f.y - win.z) / max(win.w - win.z, 0.01));
      vec3 tan3 = normalize(vTangent - n * dot(vTangent, n) + vec3(1e-4, 0.0, 0.0));
      float vz = max(dot(viewDir, n), 0.18);
      vec2 par = vec2(dot(viewDir, tan3), viewDir.y) / vz;
      float depth = 0.55 + 0.45 * hash(vec3(id, sd * 41.0));
      vec2 ruv = roomUv - par * 0.16 * depth;
      vec3 room = wc * (0.82 + 0.3 * hash(vec3(id, 6.0)));
      // 天井（明るい）と床（暗い）と左右の壁
      room = mix(room, wc * 1.35, smoothstep(0.80, 0.97, ruv.y));
      room = mix(room, wc * 0.38, 1.0 - smoothstep(0.02, 0.20, ruv.y));
      room *= 0.72 + 0.28 * smoothstep(0.0, 0.22, ruv.x) * (1.0 - smoothstep(0.78, 1.0, ruv.x));
      // 奥の壁の家具・間仕切りの影
      float furn = step(0.55, hash(vec3(id, sd * 23.0))) *
        step(0.25, ruv.x) * step(ruv.x, 0.72) * step(ruv.y, 0.42);
      room = mix(room, wc * 0.45, furn * 0.8);
      // ブラインド（横縞）が半分だけ下りている部屋
      float blind = step(0.62, hash(vec3(id, sd * 29.0)));
      float blindY = 0.45 + 0.5 * hash(vec3(id, 8.0));
      room *= 1.0 - blind * step(blindY, roomUv.y) * (0.35 + 0.3 * step(0.5, fract(roomUv.y * 22.0)));
      // 窓の外側に出た分は壁の暗がりに
      float insideRoom = step(0.0, ruv.x) * step(ruv.x, 1.0) * step(0.0, ruv.y) * step(ruv.y, 1.0);
      room = mix(wc * 0.30, room, insideRoom);
      vec3 w = mix(glass, room, lit);
      // サッシ（窓枠）と中桟
      vec2 edgeD = min(roomUv, 1.0 - roomUv);
      float frame = 1.0 - smoothstep(0.015, 0.045, min(edgeD.x, edgeD.y));
      float mullion = (1.0 - smoothstep(0.008, 0.03, abs(roomUv.x - 0.5))) * step(0.5, hash(vec3(id, sd * 37.0)));
      w = mix(w, wallCol * 0.35 * light + vec3(0.015), max(frame, mullion * 0.8));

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
      // 1階は店舗・看板帯・シャッター・入口を描き分ける（目線の高さの情報量）
      if (shops > 0.5 && bh > 8.0 && vUv.y < 4.2) {
        float unit = floor(vUv.x / 6.0);
        float uf = fract(vUv.x / 6.0);
        float shop = step(0.4, hash(vec3(unit, sd * 5.0, 1.0)));
        float shopWin = step(0.45, vUv.y) * step(vUv.y, 3.1) * step(0.06, uf) * step(uf, 0.94);
        // 店内（棚の影で奥行きを出す）
        vec3 interior = vec3(1.0, 0.86, 0.66) * (0.85 + 0.5 * windowGlow);
        interior *= 0.75 + 0.25 * step(0.5, fract(uf * 7.0 + hash(vec3(unit, sd, 2.0))));
        interior = mix(interior, interior * 0.45, step(vUv.y, 0.9) * 0.55);
        // シャッター（横の筋）
        vec3 shutter = wallCol * 0.8 * light * (0.82 + 0.18 * step(0.5, fract(vUv.y * 9.0)));
        w = mix(shutter, interior, shop);
        inWin = shopWin;
        // 看板帯（店ごとに色が違う。夜は光る）
        float signBand = step(3.25, vUv.y) * step(vUv.y, 4.05) * step(0.04, uf) * step(uf, 0.96);
        float sh = hash(vec3(unit, sd * 11.0, 3.0));
        vec3 signCol = sh < 0.3 ? vec3(0.95, 0.25, 0.18) : sh < 0.55 ? vec3(0.15, 0.45, 0.95)
          : sh < 0.8 ? vec3(0.98, 0.8, 0.25) : vec3(0.92, 0.92, 0.9);
        w = mix(w, signCol * (0.35 * day + 1.25 * windowGlow) * shop, signBand * shop);
        inWin = max(inWin, signBand * shop);
        // 入口（暗い開口）
        float door = step(0.42, uf) * step(uf, 0.58) * step(vUv.y, 2.5) * (1.0 - shop);
        w = mix(w, vec3(0.02, 0.025, 0.03) + skyColor * 0.08 * day, door);
        inWin = max(inWin, door);
      }

      vec3 pattern = mix(wall, w, inWin);
      // 遠くは平均の色に（チラつき防止）
      vec2 fw = fwidth(cell);
      float fade = 1.0 - smoothstep(0.12, 0.38, max(fw.x, fw.y));
      float area = (win.y - win.x) * (win.w - win.z);
      vec3 avg = mix(wall, mix(glass, wc, density), area);
      col = mix(avg, pattern, fade);
    } else {
      // 屋上: 防水シートの継ぎ目とまだら、設備の影っぽい四角
      col = wallCol * (style == 2 ? 0.6 : 0.75) * light;
      vec2 rp = vWorld.xz;
      float seamR = max(
        (1.0 - smoothstep(0.0, 0.06, abs(fract(rp.x / 4.5) - 0.5) - 0.47)),
        (1.0 - smoothstep(0.0, 0.06, abs(fract(rp.y / 4.5) - 0.5) - 0.47)));
      col *= 1.0 - 0.22 * seamR;
      col *= 0.88 + 0.24 * hash(vec3(floor(rp.x / 7.0), floor(rp.y / 7.0), sd * 19.0));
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
