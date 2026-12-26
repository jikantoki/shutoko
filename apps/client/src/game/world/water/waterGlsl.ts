/**
 * 水面シェーダーの GLSL 本体（Water.ts が MeshStandardMaterial へ差し込む）。
 * 式の正は waterOptics.ts の純粋関数で、ここはその写し。
 *
 * 旧シェーダーとの主な違い（格子模様の解消、2026-12-24 Muse 18）:
 * - 法線レイヤーは非整数比スケール 47.3 / 19.7 / 8.31m、回転角も
 *   互いに素に近い値で、長波長ドメインワープで位相を空間的にずらす
 * - 各レイヤーは画面フットプリント（fwidth）と距離で解析的に
 *   フェードし、失われた法線分散は粗さへ移す（specular AA）。
 *   内部解像度0.5倍・斜め視点・遠景でも格子やモアレが出ない
 * - 傾きの振幅は実物の水面（RMS勾配0.05〜0.12）へ抑え、反射色が
 *   地平線と天頂の二値に振れないようにした
 * - フレネルは屈折率1.333の F0、太陽・月は GGX ローブ
 * - 水域種別（湾/港湾運河/大河川/都市河川/池お堀）で色・波・流れを変える
 */


/** 頂点波（P10）の高さ。waterShallow.waveHeight と同じ式。
 * ワールド座標だけの関数なのでタイルの継ぎ目でも同じ高さになる */
const WAVE_GLSL = /* glsl */ `
  float waterWaveHeight(vec2 p, float t, float camDist) {
    float fade = 1.0 - smoothstep(140.0, 360.0, camDist);
    if (fade <= 0.0) return 0.0;
    float h = 0.045 * sin(0.11 * p.x + 0.07 * p.y + 0.9 * t)
      + 0.032 * sin(-0.06 * p.x + 0.13 * p.y - 0.7 * t)
      + 0.018 * sin(0.21 * p.x - 0.17 * p.y + 1.4 * t);
    return h * fade;
  }
`

export const WATER_VERTEX_PARS = /* glsl */ `
  uniform float uWaterTime;
  uniform float uWaveAmpW;
  attribute float aCalm;
  attribute float aKind;
  attribute vec2 aFlow;
  varying vec3 vWaterWorld;
  varying float vWaterCalm;
  varying float vWaterKind;
  varying vec2 vWaterFlow;
` + WAVE_GLSL

/**
 * begin_vertex の後ろへ差し込む頂点波（P10、最高画質のみ）。
 * 変位はワールド座標だけの関数で、カメラから360m超では0。
 * vWaterWorld は変位前の高さで作る（平面反射の投影をずらさない）。
 */
export const WATER_VERTEX_DISPLACE = /* glsl */ `
  float waterBaseY = transformed.y;
  #if WATER_TIER >= 3
    transformed.y += waterWaveHeight(
      (modelMatrix * vec4(transformed, 1.0)).xz, uWaterTime,
      length(cameraPosition.xz - (modelMatrix * vec4(transformed, 1.0)).xz)) * uWaveAmpW;
  #endif
`

export const WATER_VERTEX_MAIN = /* glsl */ `
  vWaterWorld = (modelMatrix * vec4(transformed.x, waterBaseY, transformed.z, 1.0)).xyz;
  vWaterCalm = aCalm;
  vWaterKind = aKind;
  vWaterFlow = aFlow;
`

export const WATER_FRAGMENT_PARS = /* glsl */ `
  uniform float uWaterTime;
  uniform vec3 uSunDirW;
  uniform vec3 uMoonDirW;
  uniform vec3 uZenithW;
  uniform vec3 uHorizonW;
  uniform vec3 uSunColorW;
  uniform vec3 uDeepColorW;
  uniform vec3 uShallowColorW;
  uniform float uDayW;
  uniform float uNightW;
  uniform float uSunsetW;
  uniform float uTwilightW;
  uniform float uCloudW;
  uniform float uRainW;
  uniform float uMoonW;
  uniform float uReflectStrengthW;
  uniform vec2 uWindW;
  uniform sampler2D uPlanarTexW;
  uniform mat4 uPlanarMatrixW;
  uniform float uPlanarStrengthW;
  varying vec3 vWaterWorld;
  varying float vWaterCalm;
  varying float vWaterKind;
  varying vec2 vWaterFlow;

  float waterHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float waterNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(waterHash(i), waterHash(i + vec2(1.0, 0.0)), u.x),
               mix(waterHash(i + vec2(0.0, 1.0)), waterHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  // 水域種別ごとの係数選択（0湾 1港湾運河 2大河川 3都市河川 4池お堀）
  float waterKindSel(float a, float b, float c, float d, float e) {
    float k = floor(vWaterKind + 0.5);
    float v = a;
    v = mix(v, b, step(0.5, k));
    v = mix(v, c, step(1.5, k));
    v = mix(v, d, step(2.5, k));
    v = mix(v, e, step(3.5, k));
    return v;
  }
  // レイヤーの残り具合（waterOptics.layerFade と同じ式）
  float waterLayerFade(float scaleM, float footprintM, float viewDistM) {
    float r = footprintM * 7.0 / scaleM;
    float byFootprint = 1.0 / (1.0 + r * r * 2.2);
    float halfDist = 90.0 + scaleM * 52.0;
    float rd = viewDistM / halfDist;
    float byDist = 1.0 / (1.0 + rd * rd);
    return byFootprint * (0.25 + 0.75 * byDist);
  }
  // 微細波の勾配（向きの違う細かい波。位相は長波長ノイズでずらす）
  vec2 waterMicroGrad(vec2 p, float t, float phaseWarp) {
    vec2 g = vec2(0.0);
    g += vec2(0.83, 0.55) * cos(dot(p, vec2(0.83, 0.55)) * 1.9 + t * 2.2 + phaseWarp) * 0.10;
    g += vec2(-0.45, 0.89) * cos(dot(p, vec2(-0.45, 0.89)) * 2.9 - t * 2.9 + phaseWarp * 1.7) * 0.07;
    g += vec2(0.97, -0.24) * cos(dot(p, vec2(0.97, -0.24)) * 4.7 + t * 3.9 - phaseWarp) * 0.04;
    return g;
  }
  // 空シェーダーと同じ色の空を反射方向で引く。roughness が大きいほど
  // 地平線の帯を広げてぼかす（反射の粗さぼかしの近似）
  vec3 waterSkyColor(vec3 dir, float rough) {
    float h = clamp(dir.y, 0.0, 1.0);
    vec3 c = mix(uHorizonW, uZenithW, pow(h, mix(0.34, 0.8, rough)));
    vec2 az = normalize(dir.xz + vec2(1e-5));
    vec2 sunAz = normalize(uSunDirW.xz + vec2(1e-5));
    float towardSun = max(dot(az, sunAz), 0.0);
    // 夕焼けは彩度と上限を抑える（水面全体がピンクに二分しないように）
    c += vec3(0.40, 0.18, 0.06) * exp(-h * 5.0) * pow(towardSun, 2.5)
      * uSunsetW * (1.0 - uCloudW * 0.75) * 0.75;
    c += vec3(0.13, 0.08, 0.11) * exp(-h * 2.6) * uSunsetW * (1.0 - uCloudW * 0.6) * 0.6;
    c += vec3(0.24, 0.11, 0.06) * exp(-h * 5.5) * pow(towardSun, 2.0)
      * uTwilightW * (1.0 - uCloudW * 0.7) * 0.7;
    // 夜の街明かりの霞（地平線際だけ、弱く）
    c += vec3(0.11, 0.07, 0.04) * exp(-h * 7.0) * uNightW * (1.0 + 0.5 * uCloudW);
    // 夜の街明かりの縦筋（平面反射のない画質でも対岸の灯列を出す。
    // 方位ノイズで不規則にし、上限は旧実装の1/3以下に抑えた）
    float azAngle = atan(az.y, az.x);
    float streak = 0.5 + 0.5 * sin(azAngle * 23.0 + sin(azAngle * 7.0) * 2.1);
    streak *= 0.5 + 0.5 * sin(azAngle * 41.0 - 1.7 + sin(azAngle * 13.0) * 1.3);
    streak *= 0.4 + 0.9 * waterNoise(az * 5.3 + vec2(0.0, h * 1.5));
    vec3 streakCol = mix(vec3(0.26, 0.15, 0.05), vec3(0.13, 0.17, 0.26),
      waterNoise(az * 3.1 + 9.0) * 0.7);
    c += streakCol * pow(streak, 4.0) * exp(-h * 14.0)
      * uNightW * (1.0 - uCloudW * 0.55) * 0.07;
    c = mix(c, uHorizonW, uCloudW * 0.45);
    return c;
  }
  // GGX グリッター（waterOptics.glitterGgx と同じ式）
  float waterGlitter(vec3 n, vec3 v, vec3 l, float rough) {
    vec3 h = normalize(v + l);
    float cosNH = clamp(dot(n, h), 0.0, 1.0);
    float cosNV = clamp(dot(n, v), 0.0, 1.0);
    float cosNL = clamp(dot(n, l), 0.0, 1.0);
    float cosVH = clamp(dot(v, h), 0.0, 1.0);
    float a = max(0.05, rough);
    a *= a;
    float a2 = a * a;
    float dDen = cosNH * cosNH * (a2 - 1.0) + 1.0;
    float d = a2 / (3.14159265 * dDen * dDen);
    float k = a * 0.5;
    float g = (cosNV / (cosNV * (1.0 - k) + k)) * (cosNL / (cosNL * (1.0 - k) + k));
    float f = 0.0204 + 0.9796 * pow(1.0 - cosVH, 5.0);
    return min(2.2, d * g * f * 0.02 / max(1e-4, 4.0 * cosNV * cosNL));
  }
`

/** color_fragment の後ろへ差し込む水の色（濁り・水深推定・種別） */
export const WATER_COLOR_MAIN = /* glsl */ `
  float waterViewDist = length(vViewPosition);
  vec3 waterWorldNormal = vec3(0.0, 1.0, 0.0);
  // 1ピクセルが覆う水面の大きさ（m）。低内部解像度・斜め視点・遠景で
  // 大きくなり、各波レイヤーのフェードに使う（モアレ対策の核）
  float waterFootprint = length(fwidth(vWaterWorld.xz));
  float waterSlope = 0.0;
  float waterMask = 0.5;
  vec3 waterBody = uDeepColorW;
  {
    vec2 wp = vWaterWorld.xz;
    // 大規模なまだら（回転座標＋低コントラスト。軸平行の格子を出さない）
    mat2 rotP = mat2(0.83, -0.55, 0.55, 0.83);
    float patchA = waterNoise(rotP * wp / 173.0 + uWaterTime * 0.0012);
    float patchB = waterNoise(rotP * wp / 47.0 - uWaterTime * 0.0024 + 13.7);
    // 川の流れの筋（主軸方向へ引き伸ばしたノイズが流れる）
    float flowAmt = waterKindSel(0.15, 0.35, 1.0, 0.8, 0.1);
    vec2 flowDir = length(vWaterFlow) > 0.01 ? normalize(vWaterFlow) : vec2(0.82, 0.57);
    vec2 flowUv = vec2(dot(wp, flowDir) / 85.0 - uWaterTime * 0.006 * flowAmt,
                       dot(wp, vec2(-flowDir.y, flowDir.x)) / 15.0);
    float currentStreak = (waterNoise(flowUv) - 0.5) * flowAmt;
    // 種別ごとの浅い色への寄りと色味（湾=青緑、港湾=暗い緑、
    // 大河川=緑褐色の濁り、都市河川=落ち着いた暗色、池=緑）
    float shallowBias = waterKindSel(0.0, 0.18, 0.34, 0.22, 0.42);
    vec3 kindTint = vec3(
      waterKindSel(0.92, 0.82, 1.08, 0.88, 0.85),
      waterKindSel(1.02, 1.0, 1.02, 0.96, 1.08),
      waterKindSel(1.1, 0.92, 0.78, 1.02, 0.82));
    float mixF = clamp(0.30 + patchA * 0.26 + patchB * 0.12
      + vWaterCalm * 0.20 + shallowBias + currentStreak * 0.08, 0.0, 1.0);
    waterBody = mix(uDeepColorW, uShallowColorW, mixF) * kindTint;
    // 水深の推定による吸収（Beer-Lambert 近似。実測水深は無い推定値。
    // 深い場所ほど赤が吸われて紺に、浅い場所は濁りの色が残る）
    float estDepth = waterKindSel(14.0, 6.0, 5.0, 3.2, 1.6) * (1.0 - 0.35 * vWaterCalm);
    vec3 transmit = exp(-vec3(0.42, 0.16, 0.10) * estDepth * 0.14);
    waterBody *= mix(vec3(0.62, 0.78, 0.88), vec3(1.0), transmit);
    // 水中散乱ぶんだけ拡散光を受ける
    diffuseColor.rgb = waterBody * 0.5;
  }
`

/** roughnessmap_fragment の後ろ（天候・距離による粗さ） */
export const WATER_ROUGHNESS_MAIN = /* glsl */ `
  roughnessFactor = clamp(
    roughnessFactor + 0.16 * uCloudW + 0.22 * uRainW - 0.02 * uSunsetW
      + 0.18 * smoothstep(250.0, 2400.0, waterViewDist),
    0.05, 0.7);
`

/** normal_fragment_maps の置き換え（多層法線＋フットプリントフィルタ） */
export const WATER_NORMAL_MAIN = /* glsl */ `
  {
    vec2 wp = vWaterWorld.xz;
    float t = uWaterTime;
    float windSpeed = length(uWindW);
    vec2 windDir = windSpeed > 0.05 ? uWindW / windSpeed : vec2(0.82, 0.57);
    float windAmp = clamp(0.45 + windSpeed * 0.11, 0.45, 1.6);
    float kindAmp = waterKindSel(1.0, 0.62, 0.8, 0.68, 0.34);
    float ampScale = kindAmp * mix(1.0, 0.42, vWaterCalm) * windAmp
      * (1.0 + 0.3 * uRainW) * (1.0 - 0.25 * uCloudW);
    // 流れ: 風の吹送流＋川の流れ（種別で強さが変わる）
    float flowSpeed = waterKindSel(0.0, 0.25, 1.0, 0.7, 0.0);
    vec2 flowDir = length(vWaterFlow) > 0.01 ? normalize(vWaterFlow) : vec2(0.82, 0.57);
    vec2 drift = windDir * (0.006 + windSpeed * 0.0022) + flowDir * flowSpeed * 0.012;
    // 長波長ドメインワープ（位相を空間的にずらし、繰り返しの格子を壊す）
    vec2 warp = vec2(
      sin(dot(wp, vec2(0.021, 0.013)) + t * 0.045),
      sin(dot(wp, vec2(-0.016, 0.024)) - t * 0.038)) * 5.5
      + vec2(sin(dot(wp, vec2(0.006, -0.009)) - t * 0.02),
             sin(dot(wp, vec2(0.008, 0.005)) + t * 0.017)) * 11.0;
    vec2 wpw = wp + warp * (0.35 + 0.65 * (1.0 - vWaterCalm));
    // 非整数比スケール・回転・流速の違うレイヤー。
    // 振幅は実物の RMS 勾配に合わせ、旧実装の約1/4に抑えた
    mat2 rot1 = mat2(0.93, -0.36, 0.36, 0.93);
    mat2 rot2 = mat2(0.43, 0.90, -0.90, 0.43);
    vec4 s1 = texture2D(normalMap, rot1 * wpw / 47.3 + drift * t * 0.5 + vec2(0.173, 0.731));
    vec4 s2 = texture2D(normalMap, rot2 * wpw / 19.7 - drift * t * 0.83 + vec2(0.617, 0.289));
    float fade1 = waterLayerFade(47.3, waterFootprint, waterViewDist);
    float fade2 = waterLayerFade(19.7, waterFootprint, waterViewDist);
    vec2 grad = transpose(rot1) * (s1.rg * 2.0 - 1.0) * (0.16 * fade1)
              + transpose(rot2) * (s2.rg * 2.0 - 1.0) * (0.13 * fade2);
    // 失われた法線分散（法線マップの RMS 勾配0.42前提）
    float variance = 0.176 * (0.0256 * (1.0 - fade1 * fade1)
                             + 0.0169 * (1.0 - fade2 * fade2));
    waterMask = s1.a * 0.6 + s2.a * 0.4;
    #if WATER_TIER >= 1
      mat2 rot3 = mat2(-0.60, -0.80, 0.80, -0.60);
      vec4 s3 = texture2D(normalMap, rot3 * wpw / 8.31 + vec2(-windDir.y, windDir.x) * t * 0.011
        + drift * t * 1.31 + vec2(0.941, 0.457));
      float fade3 = waterLayerFade(8.31, waterFootprint, waterViewDist);
      grad += transpose(rot3) * (s3.rg * 2.0 - 1.0) * (0.085 * fade3);
      variance += 0.176 * 0.0072 * (1.0 - fade3 * fade3);
      waterMask = waterMask * 0.7 + s3.a * 0.3;
    #endif
    #if WATER_TIER >= 2
      float fadeMicro = waterLayerFade(3.4, waterFootprint, waterViewDist);
      grad += waterMicroGrad(wpw, t, (waterMask - 0.5) * 5.0) * (0.32 * fadeMicro);
      variance += 0.004 * (1.0 - fadeMicro * fadeMicro);
    #endif
    // 大きいうねり（位相はマスクでずらして縞にしない。池では消す）
    float swellAmp = waterKindSel(1.0, 0.35, 0.45, 0.25, 0.0)
      * waterLayerFade(90.0, waterFootprint, waterViewDist);
    float swellPhase = (waterMask - 0.5) * 3.2;
    grad += windDir * cos(dot(wp, windDir) * 0.145 + t * 0.72 + swellPhase)
      * 0.026 * swellAmp;
    grad += vec2(-windDir.y, windDir.x)
      * cos(dot(wp, vec2(-windDir.y, windDir.x)) * 0.093 - t * 0.51 - swellPhase)
      * 0.017 * swellAmp;
    #if WATER_TIER >= 1
      // 雨粒の波紋（近くでだけ。強い雨では粗さ側でも鏡面が崩れる）
      if (uRainW > 0.03) {
        float rainFade = waterLayerFade(2.2, waterFootprint, waterViewDist);
        vec2 rainCellP = wp * 1.7;
        vec2 rainCellId = floor(rainCellP);
        float rainH = waterHash(rainCellId);
        vec2 rainC = rainCellId + 0.5 + (vec2(rainH, fract(rainH * 7.31)) - 0.5) * 0.6;
        vec2 rainD = rainCellP - rainC;
        float rainR = fract(t * (0.5 + rainH * 0.35) + rainH * 3.7);
        float rainRing = smoothstep(0.07, 0.0, abs(length(rainD) - rainR * 0.46))
          * (1.0 - rainR);
        grad += normalize(rainD + vec2(1e-4)) * rainRing * 0.05 * uRainW * rainFade;
      }
    #endif
    grad *= ampScale;
    // 傾きの上限（soft clamp。反射方向が二値に振れるのを防ぐ）
    grad *= 1.0 / (1.0 + length(grad) * 1.5);
    waterSlope = length(grad);
    // フィルタで寝かせた分散を粗さへ移す（specular AA）
    roughnessFactor = clamp(
      sqrt(roughnessFactor * roughnessFactor + variance * ampScale * ampScale * 0.55),
      0.04, 0.85);
    vec3 mapN = normalize(vec3(grad, 1.0));
    normal = normalize(tbn * mapN);
    waterWorldNormal = transformNormalByInverseViewMatrix(normal, viewMatrix);
  }
`

/** opaque_fragment の前（フレネル反射・グリッター・平面反射・白波） */
export const WATER_REFLECTION_MAIN = /* glsl */ `
  {
    vec3 viewDirW = normalize(cameraPosition - vWaterWorld);
    float cosT = clamp(dot(viewDirW, waterWorldNormal), 0.0, 1.0);
    // フレネル（屈折率1.333、F0=0.0204）
    float fres = 0.0204 + 0.9796 * pow(1.0 - cosT, 5.0);
    vec3 reflDir = reflect(-viewDirW, waterWorldNormal);
    reflDir.y = max(reflDir.y, 0.02);
    reflDir = normalize(reflDir);
    vec3 refl = waterSkyColor(reflDir, roughnessFactor);
    #if WATER_TIER >= 2
      if (uPlanarStrengthW > 0.001 && abs(vWaterWorld.y - 0.1) < 0.35) {
        vec4 proj = uPlanarMatrixW * vec4(vWaterWorld, 1.0);
        if (proj.w > 0.0) {
          // 歪みはフィルタ済み法線から。遠く・雨・穏やかな水では小さく
          vec2 puv = proj.xy / proj.w
            + waterWorldNormal.xz * (0.035 * clamp(40.0 / max(waterViewDist, 20.0), 0.15, 1.2))
              * (1.1 - 0.6 * vWaterCalm) * (1.0 - 0.35 * uRainW);
          // 縦方向のぼかしタップ（粗さで幅が変わる。映り込みの縦伸びと
          // 平面反射テクスチャのエイリアシング緩和を兼ねる）
          float tapStep = 0.004 + roughnessFactor * 0.012;
          vec4 pc = texture2D(uPlanarTexW, clamp(puv, 0.001, 0.999)) * 0.4;
          pc += texture2D(uPlanarTexW, clamp(puv + vec2(0.0, tapStep), 0.001, 0.999)) * 0.2;
          pc += texture2D(uPlanarTexW, clamp(puv - vec2(0.0, tapStep), 0.001, 0.999)) * 0.2;
          #if WATER_TIER >= 3
            pc += texture2D(uPlanarTexW, clamp(puv + vec2(0.0, tapStep * 2.3), 0.001, 0.999)) * 0.1;
            pc += texture2D(uPlanarTexW, clamp(puv - vec2(0.0, tapStep * 2.3), 0.001, 0.999)) * 0.1;
          #else
            pc *= 1.25;
          #endif
          float edge = smoothstep(0.0, 0.08, puv.x) * (1.0 - smoothstep(0.92, 1.0, puv.x))
            * smoothstep(0.0, 0.08, puv.y) * (1.0 - smoothstep(0.92, 1.0, puv.y));
          float distFade = 1.0 - smoothstep(900.0, 2200.0, waterViewDist);
          float pa = clamp(pc.a * edge * distFade * uPlanarStrengthW
            * (1.0 - 0.35 * uRainW), 0.0, 1.0);
          refl = mix(refl, pc.rgb, pa);
        }
      }
    #endif
    // エネルギー保存を意識し、反射はフレネル分だけ混ぜる
    float reflWeight = clamp(fres * 0.92 + 0.02, 0.0, 0.94) * uReflectStrengthW;
    outgoingLight = mix(outgoingLight, refl, reflWeight);
    // 太陽・月の光の筋（GGX。マスクで断続的に切れ、夕日・月光が伸びる）
    vec2 sunAz = normalize(uSunDirW.xz + vec2(1e-5));
    vec2 pathUv = vec2(dot(vWaterWorld.xz, vec2(-sunAz.y, sunAz.x)) / 17.0,
                       dot(vWaterWorld.xz, sunAz) / 150.0 - uWaterTime * 0.008);
    float pathMask = 0.5 + 0.6 * waterNoise(pathUv);
    float sunGlitter = waterGlitter(waterWorldNormal, viewDirW, uSunDirW, roughnessFactor);
    outgoingLight += uSunColorW * sunGlitter * pathMask
      * (0.3 + 0.7 * fres) * (1.0 - uCloudW * 0.85);
    float moonGlitter = waterGlitter(waterWorldNormal, viewDirW, uMoonDirW,
      max(roughnessFactor, 0.09));
    outgoingLight += vec3(0.5, 0.58, 0.78) * uMoonW * moonGlitter * pathMask
      * (0.3 + 0.7 * fres);
    // 波の向こうから透ける浅い色（太陽へ向かって見たとき）
    float sss = pow(max(dot(normalize(viewDirW.xz + vec2(1e-5)), -sunAz), 0.0), 3.0)
      * uDayW * (1.0 - uCloudW);
    outgoingLight += uShallowColorW * sss * 0.07 * (1.0 - fres);
    // 白波（強風の湾・海だけ。マスクと傾きで途切れる）
    float windSpeed2 = length(uWindW);
    float whitecap = smoothstep(0.68, 0.92, waterMask)
      * clamp((windSpeed2 - 7.0) / 9.0, 0.0, 1.0)
      * (1.0 - vWaterCalm) * (1.0 - 0.5 * uRainW)
      * waterLayerFade(19.7, waterFootprint, waterViewDist);
    outgoingLight += vec3(0.55, 0.6, 0.62) * whitecap
      * (0.25 * uDayW + 0.05 * uNightW + 0.12 * uSunsetW);
    // 夜の黒潰れ防止（深い紺と微細な空の映り込みを残す。ピンクには寄せない）
    outgoingLight += uDeepColorW * uNightW * 0.10
      + vec3(0.012, 0.02, 0.04) * uNightW * fres;
  }
`

export const WATER_FOAM_VERTEX = /* glsl */ `
  uniform float uWaterTime;
  uniform float uWaveAmpW;
  attribute float aShore;
  varying float vShore;
  varying vec3 vFoamWorld;
  varying float vFogDepth;
` + WAVE_GLSL + /* glsl */ `
  void main() {
    vShore = aShore;
    vec3 pos = position;
    pos.y += waterWaveHeight((modelMatrix * vec4(position, 1.0)).xz, uWaterTime,
      length(cameraPosition.xz - (modelMatrix * vec4(position, 1.0)).xz)) * uWaveAmpW;
    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vFoamWorld = wp.xyz;
    vec4 mvPosition = viewMatrix * wp;
    vFogDepth = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
  }
`

export const WATER_FOAM_FRAGMENT = /* glsl */ `
  #include <fog_pars_fragment>
  uniform float uWaterTime;
  uniform float uDayW;
  uniform float uNightW;
  uniform float uSunsetW;
  uniform float uTwilightW;
  uniform vec3 uHorizonW;
  uniform float uRainW;
  varying float vShore;
  varying vec3 vFoamWorld;
  float foamHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float foamNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(foamHash(i), foamHash(i + vec2(1.0, 0.0)), u.x),
               mix(foamHash(i + vec2(0.0, 1.0)), foamHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  void main() {
    float dist = length(cameraPosition - vFoamWorld);
    // 回転座標のノイズで軸平行の格子を出さず、波で途切れる泡にする
    mat2 rotF = mat2(0.83, -0.55, 0.55, 0.83);
    float n = foamNoise(rotF * vFoamWorld.xz / 1.9 + uWaterTime * 0.1);
    float n2 = foamNoise(rotF * vFoamWorld.xz / 0.63 - uWaterTime * 0.17 + 7.3);
    float lap = sin(vShore * 11.0 - uWaterTime * 1.5 + n * 6.5) * 0.5 + 0.5;
    float edge = 1.0 - smoothstep(0.0, 0.32, vShore);
    float foam = edge * 0.5 + lap * (1.0 - vShore) * 0.34;
    foam *= smoothstep(0.38, 0.82, n * 0.62 + n2 * 0.48);
    foam *= 1.0 - smoothstep(0.65, 1.0, vShore);
    foam *= 1.0 - 0.45 * uRainW;
    // 遠くでは消す（白い縁取りとちらつきの防止。旧実装より手前から）
    float distFade = 1.0 - smoothstep(300.0, 850.0, dist);
    foam *= distFade;
    // 岸際の濡れた帯・護岸直下の暗さ
    float wetEdge = (1.0 - smoothstep(0.0, 0.18, vShore)) * distFade;
    float alpha = max(clamp(foam, 0.0, 1.0) * 0.62, wetEdge * 0.3);
    if (alpha < 0.012) discard;
    vec3 foamCol = mix(vec3(0.035, 0.045, 0.055), vec3(0.66, 0.72, 0.74), uDayW)
      + uHorizonW * 0.2 + vec3(0.04, 0.03, 0.015) * uNightW
      + vec3(0.24, 0.11, 0.05) * uSunsetW + vec3(0.08, 0.07, 0.12) * uTwilightW;
    foamCol = mix(vec3(0.045, 0.05, 0.045), foamCol, clamp(foam * 1.7, 0.0, 1.0));
    gl_FragColor = vec4(foamCol, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`

/**
 * 浅瀬コースティクス帯（P9）。岸から12mだけ水側へ入る帯ジオメトリ
 * （aShore = 岸からの割合）に、格子屈折近似の光の網を加算で描く。
 * 帯の外では幾何的に存在しないため深水では必ず0。
 * 式は waterShallow.ts（causticField / causticShoreFade）の写し。
 */
export const WATER_CAUSTIC_VERTEX = /* glsl */ `
  uniform float uWaterTime;
  uniform float uWaveAmpW;
  attribute float aShore;
  varying float vShore;
  varying vec3 vCausticWorld;
  varying float vFogDepth;
` + WAVE_GLSL + /* glsl */ `
  void main() {
    vShore = aShore;
    vec3 pos = position;
    pos.y += waterWaveHeight((modelMatrix * vec4(position, 1.0)).xz, uWaterTime,
      length(cameraPosition.xz - (modelMatrix * vec4(position, 1.0)).xz)) * uWaveAmpW;
    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vCausticWorld = wp.xyz;
    vec4 mvPosition = viewMatrix * wp;
    vFogDepth = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
  }
`

export const WATER_CAUSTIC_FRAGMENT = /* glsl */ `
  uniform float uWaterTime;
  uniform float uDayW;
  uniform float uNightW;
  uniform float uSunsetW;
  uniform float uCloudW;
  uniform float uRainW;
  uniform float uCausticStrengthW;
  uniform float uCausticOctavesW;
  uniform vec3 uShallowColorW;
  varying float vShore;
  varying vec3 vCausticWorld;

  // 格子屈折近似: 座標を波で歪ませ、ヤコビアン行列式の逆数
  // （面積の圧縮率）で明るさを決める。圧縮される所ほど明るい
  float causticField(vec2 p, float t, float octaves) {
    float sum = 0.0;
    vec2 q = p;
    float tt = t;
    float weight = 1.0;
    for (int o = 0; o < 2; o++) {
      if (float(o) >= octaves) break;
      float a1 = 0.9 * q.y + 1.3 * tt;
      float a2 = 1.7 * q.x - 0.9 * tt + 1.7;
      float b1 = 0.8 * q.x - 1.1 * tt + 0.6;
      float b2 = 1.9 * q.y + 0.8 * tt + 4.1;
      vec2 w = q + vec2(0.35 * sin(a1) + 0.21 * sin(a2),
                        0.35 * sin(b1) + 0.21 * sin(b2));
      float det = (1.0 + 0.357 * cos(a2)) * (1.0 + 0.399 * cos(b2))
        - (0.315 * cos(a1)) * (0.28 * cos(b1));
      float compression = clamp(1.0 / max(0.35, det), 0.45, 2.4);
      vec2 g = vec2(w.x * 0.83 - w.y * 0.55, w.x * 0.55 + w.y * 0.83) * 2.4;
      float ridge = pow(max(1.0 - abs(sin(g.x)), 1.0 - abs(sin(g.y))), 6.0);
      sum += ridge * compression * weight;
      q = vec2(p.x * 0.6 - p.y * 0.8, p.x * 0.8 + p.y * 0.6) * 2.3;
      tt = t * 1.31 + 7.3;
      weight = 0.5;
    }
    return sum;
  }

  void main() {
    // aShore は帯幅12mに対する割合（マイターで多少前後する近似）
    float shoreDist = vShore * 12.0;
    float shoreFade = smoothstep(0.0, 0.6, shoreDist)
      * (1.0 - smoothstep(2.0, 12.0, shoreDist));
    if (shoreFade <= 0.001 || uCausticStrengthW <= 0.001) discard;
    float dist = length(cameraPosition - vCausticWorld);
    float distFade = 1.0 - smoothstep(500.0, 1100.0, dist);
    // 1ピクセルが格子より粗くなったら消す（モアレ防止）
    float footprint = length(fwidth(vCausticWorld.xz));
    float fpFade = 1.0 - smoothstep(0.18, 0.45, footprint);
    if (distFade * fpFade <= 0.001) discard;
    float field = causticField(vCausticWorld.xz, uWaterTime, uCausticOctavesW);
    // 日差しが主役。曇り・雨で弱まり、夜は月明かり程度に残る
    float light = (0.08 + 0.92 * uDayW + 0.35 * uSunsetW)
      * (1.0 - 0.75 * uCloudW) * (1.0 - 0.6 * uRainW)
      + 0.05 * uNightW;
    // 浅い色の勾配（岸際ほど明るい浅瀬色。光の網の間も浅く見せる）
    float shallowGrad = clamp(1.0 - shoreDist / 12.0, 0.0, 1.0);
    vec3 col = uShallowColorW * 1.6 + vec3(0.55, 0.62, 0.58) * uDayW;
    float alpha = (field * 0.34 + shallowGrad * shallowGrad * 0.10)
      * shoreFade * distFade * fpFade * light * uCausticStrengthW;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`
