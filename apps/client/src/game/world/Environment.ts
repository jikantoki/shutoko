/**
 * 空・霧・太陽と月の光・地面・海と川の水面・映り込み（環境マップ）・信号機。
 * 色や光の強さは DayNight.ts の computeSky() の結果に合わせて毎フレーム変える。
 * 雲は空のシェーダーでノイズから生成し、風でゆっくり流れる。
 */
import * as THREE from 'three'
import { groundTexture } from './textures.ts'
import { applyPbrToMaterial, cachedPbrSet } from '../assets/loader.ts'
import { Water } from './Water.ts'
import type { WaterTier } from './waterShader.ts'
import { LandUse, type LogisticsQualityLevel } from './LandUse.ts'
import { BACKUP_GROUND_Y } from './groundMask.ts'
import type { Terrain } from './Terrain.ts'
import type { SkyState } from './DayNight.ts'
import { fogDensityFactor, wetGroundStep } from './natureMath.ts'
import { CUMULUS_GLSL, CUMULUS_SAMPLES, cumulusFactor } from './cumulus.ts'
import { SakuraPetals } from './SakuraPetals.ts'
import { setCanopyBacklight } from './Trees.ts'
import {
  createShadowUpdateState,
  recordShadowUpdate,
  shadowBlurRadius,
  shadowDepthBias,
  shadowNormalBias,
  shadowRadiusScale,
  shadowTexelSize,
  shadowUpdateDue,
  snapShadowCamera,
  type ShadowUpdateState,
} from './daynight/shadow.ts'

/**
 * 霧がかからない距離（m）。この距離までは霧（大気散乱）を全くかけず、運転に必要な 500m 先まではくっきり見えるようにする。
 * three.js の霧の計算（fog_fragment）を、距離からこの分を引いてから計算するように差し替える（全部のマテリアルに効く）
 */
export const FOG_CLEAR = 450
THREE.ShaderChunk.fog_fragment = THREE.ShaderChunk.fog_fragment
  .replace('fogDensity * fogDensity * vFogDepth * vFogDepth', `fogDensity * fogDensity * max(vFogDepth - ${FOG_CLEAR.toFixed(1)}, 0.0) * max(vFogDepth - ${FOG_CLEAR.toFixed(1)}, 0.0)`)

const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`
const skyFragment = /* glsl */ `
  uniform vec3 zenith;
  uniform vec3 horizon;
  uniform vec3 sunDir;
  uniform vec3 sunDisc;
  uniform vec3 moonDir;
  uniform float moon;
  uniform float glow;
  uniform float stars;
  uniform float sunset;
  uniform float twilight;
  uniform float day;
  uniform float cloudCover;
  uniform float rain;
  uniform float forwardScatter;
  uniform float cumulus;
  uniform float time;
  uniform vec2 cityDir;
  uniform float cityFocus;
  varying vec3 vDir;

  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x),
               mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  // 雲の濃さ（4オクターブの値ノイズ）
  float cloudNoise(vec2 p) {
    float v = 0.0;
    float amp = 0.55;
    for (int i = 0; i < 4; i++) {
      v += amp * noise(p);
      p = p * 2.13 + vec2(17.3, 9.1);
      amp *= 0.5;
    }
    return v;
  }
  // 細部の2系統目と陰影・歪み用（2オクターブ）。ハッシュ総数を増やさないため、
  // 歪み（ドメインワープ）と陰影はこの軽い系統でまかなう
  float cloudNoise2(vec2 p) {
    return noise(p) * 0.62 + noise(p * 2.13 + vec2(17.3, 9.1)) * 0.31;
  }

#ifndef LITE
${CUMULUS_GLSL}
#endif
  void main() {
    vec3 d = normalize(vDir);
    float y = max(d.y, 0.0);
    float s = max(dot(d, sunDir), 0.0);
    vec2 flatD = normalize(d.xz + vec2(1e-5));
    // 基本のグラデーションは地平線・中空・天頂の3段。地平線では霧色と
    // 同じ horizon に一致させ、遠景と空の境界線を出さない
    vec3 midSky = mix(horizon, zenith, 0.52);
    vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.2, y));
    col = mix(col, zenith, smoothstep(0.08, 0.62, y));
    // 昼の地平線際はエアロゾルで白く霞む（東京の空らしい淡い帯）
    col = mix(col, horizon * 1.05 + vec3(0.018, 0.016, 0.012),
      exp(-y * 15.0) * 0.42 * day * (1.0 - sunset) * (1.0 - cloudCover * 0.5));
    float horizonBand = exp(-y * 7.0);
    // 夕焼け: 太陽側の地平線が焼け、少し上は紫がかる
    col += vec3(0.55, 0.20, 0.05) * horizonBand * pow(s, 3.0) * sunset * (1.0 - cloudCover * 0.75);
    col += vec3(0.22, 0.10, 0.16) * exp(-y * 3.2) * sunset * (1.0 - cloudCover * 0.6);
    // ブルーアワーの残照（沈んだ太陽の側に残る橙）と、反対側の地球影の青紫。
    // 地球影の上端は薄桃色の帯（ビーナスベルト）になる
    col += vec3(0.34, 0.15, 0.09) * horizonBand * pow(s, 2.0) * twilight * (1.0 - cloudCover * 0.7);
    float anti = max(dot(flatD, normalize(-sunDir.xz + vec2(1e-5))), 0.0);
    col += vec3(0.03, 0.035, 0.09) * horizonBand * pow(anti, 2.0) * max(sunset, twilight);
    col += vec3(0.13, 0.05, 0.09) * exp(-abs(y - 0.07) * 16.0) * pow(anti, 2.0)
      * twilight * (1.0 - cloudCover * 0.7);
    // 夜は街明かりで地平線がオレンジに明るい（雨・曇りでは雲底に反射して強まる）。
    // 都市中心（原点方向）へ寄せ、郊外では中心方向だけが強く光る。
    // 方位のむらは円周上で連続な座標で引くので継ぎ目が出ない
    float cityGlow = glow * (1.0 + 0.7 * cloudCover);
    float towardCity = 0.5 + 0.5 * dot(flatD, cityDir);
    float cityBias = mix(1.0, 0.42 + 1.2 * pow(towardCity, 2.0), cityFocus);
    float cityMottle = 0.82 + 0.36 * noise(flatD * 2.7 + 5.0);
    col += vec3(0.20, 0.09, 0.035) * exp(-y * 9.0) * cityGlow * cityBias * cityMottle;
    col += vec3(0.10, 0.075, 0.05) * exp(-y * 22.0) * cityGlow * cityBias;
    // 遠景スカイラインの窓明かり（方位セルごとの高さと点々。薄く、霧の代わり）
    float az = atan(d.z, d.x);
    float skyCell = floor(az * 90.0);
    float skyH = 0.012 + 0.03 * hash2(vec2(skyCell, 7.0)) * (0.4 + 0.6 * towardCity);
    float skyline = (1.0 - smoothstep(skyH * 0.7, skyH, y)) * step(0.35, hash2(vec2(skyCell, 13.0)));
    float winDots = step(0.82, hash2(vec2(skyCell * 3.0 + floor(y * 260.0), floor(az * 270.0))));
    col += vec3(1.0, 0.72, 0.42) * skyline * winDots * 0.16 * cityGlow * cityBias;
    // 太陽（本体と、まわりのにじみ）。曇りでは雲の後ろのぼんやりした明るさだけ残る。
    // 芯を強くしすぎると夕方に太陽へ向かう区間で白飛びし標識が読めなくなるため、
    // 芯の上限を下げて中間のハローで豪華さを補う（グレア上限。docs/visual-improvements.md）。
    // 前方散乱の広い明るさだけ少し足し、太陽側の空全体が自然に明るくなるようにする
    col += sunDisc * (pow(s, 900.0) * 14.0 + pow(s, 90.0) * 0.25 + pow(s, 12.0) * 0.35);
    // Mie 前方散乱の近似: 太陽方向の空全体が淡く明るくなる。
    // 強さは CPU 側（太陽高度・雲量）で決め、シェーダーは解析式だけ
    col += vec3(0.62, 0.52, 0.4) * pow(s, 5.0) * forwardScatter;
    col += zenith * pow(s, 2.0) * 0.16 * day * (1.0 - cloudCover * 0.7);
    col += vec3(0.55, 0.48, 0.4) * pow(s, 3.0) * 0.07 * day * (1.0 - cloudCover * 0.8);
    col += vec3(0.9, 0.75, 0.55) * pow(s, 6.0) * 0.10 * cloudCover * day;
    // 月（円盤とにじみ）。欠けの明暗と海（暗い模様）を薄く付け、
    // 均一な白丸に見えないようにする
    float m = max(dot(d, moonDir), 0.0);
    float moonDisc = smoothstep(0.9993, 0.9997, m);
    if (moonDisc > 0.001 && moon > 0.001) {
      vec3 moonSide = normalize(cross(moonDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5));
      vec3 moonUp = cross(moonSide, moonDir);
      vec2 moonUv = vec2(dot(d, moonSide), dot(d, moonUp)) / 0.037;
      float phaseShade = 0.62 + 0.38 * smoothstep(-0.9, 0.35, moonUv.x);
      float maria = 0.82 + 0.18 * noise(moonUv * 3.1 + 4.0);
      float limb = 1.0 - 0.25 * clamp(dot(moonUv, moonUv), 0.0, 1.0);
      col += vec3(0.75, 0.82, 1.0) * moonDisc * 1.6 * moon * phaseShade * maria * limb;
    }
    col += vec3(0.35, 0.42, 0.65) * pow(m, 90.0) * 0.22 * moon;
    #ifndef LITE
    // 星（雲があると隠れる）。セル全体を光らせると大きなぼんやりした点になるので、
    // セル内のランダムな位置に、画面のピクセル幅に合わせた半径の小さな点として描く。
    // 解像度や動的解像度が変わっても直径はおよそ1ピクセル前後に保たれ、ぼやけない。
    // 色は青白い星と暖色の星を混ぜ、地平線際は光害と大気で消える
    vec3 starP = d * 300.0;
    vec3 starCell = floor(starP);
    float starHash = hash(starCell);
    vec3 starCenter = starCell + 0.5 + (vec3(
      hash(starCell + 11.1), hash(starCell + 27.7), hash(starCell + 43.3)) - 0.5) * 0.5;
    float starPx = length(fwidth(starP));
    float starR = clamp(starPx * 0.45, 0.06, 0.22);
    float starDist = length(starP - starCenter);
    float starCore = 1.0 - smoothstep(starR * 0.25, starR, starDist);
    float starBright = 0.3 + 0.65 * pow(clamp((starHash - 0.9975) / 0.0025, 0.0, 1.0), 1.6);
    float extinction = smoothstep(0.1, 0.55, y) * (1.0 - 0.55 * exp(-y * 6.0) * glow);
    float star = step(0.9975, starHash) * starCore * extinction;
    float twinkle = 0.85 + 0.15 * sin(time * 2.0 + starHash * 80.0);
    vec3 starCol = mix(vec3(1.0, 0.85, 0.7), vec3(0.8, 0.88, 1.0), fract(starHash * 7.31));
    col += starCol * star * starBright * stars * twinkle;

    // ---- 雲 ----
    // 空を平面に投影してノイズを引く（地平線近くは遠くの雲として潰れる）。
    // 低周波の歪み（ドメインワープ）で座標自体を曲げ、ノイズの繰り返し感を消す
    if (d.y > 0.005) {
      vec2 cuv = d.xz / (d.y + 0.14);
      vec2 drift = vec2(time * 0.006, time * 0.0022);
      vec2 warp = vec2(
        cloudNoise2(cuv * 0.21 + drift * 0.6),
        cloudNoise2(cuv * 0.21 - drift * 0.45 + 7.3)) - 0.5;
      vec2 cuvW = cuv + warp * 0.6 * (1.0 - cloudCover * 0.45);
      float n = cloudNoise(cuvW * 0.55 + drift);
      float n2 = cloudNoise2(cuvW * 1.7 - drift * 1.6 + 31.0);
      float density = n * 0.78 + n2 * 0.36;
      // 太陽方向へ少しずらした密度との差で雲の厚みを出す（太陽側の縁が明るく、
      // 反対側が暗い）。ずらしはUV空間で小さく、二重像にならない範囲に留める
      vec2 sunUv = normalize(sunDir.xz + vec2(1e-5)) * 0.018;
      float densitySun = cloudNoise2((cuvW + sunUv) * 0.55 + drift) * 1.11;
      float cloudShade = clamp((densitySun - n) * 1.2, -0.2, 0.2);
      // 快晴でも少しだけ浮かぶ。曇り・雨では全面を覆う
      float cover = mix(0.3, 0.98, cloudCover);
      float cloudA = smoothstep(1.02 - cover, 1.28 - cover, density);
      // 積雲の形（K5）: 雲層を底・中・頂の3高度でサンプルし、密度の
      // 鉛直分布（cumulusProfile）で重み付けする。底は低い閾値を鋭い縁で
      // 切って平らにそろえ、頂は高い閾値を広い縁で切って強い柱だけを
      // 盛り上がらせる。高い高度ほど投影UVを天頂側へ寄せる視差付き。
      // cumulus uniform（夏の昼で最大、cumulus.ts）が0なら従来どおり。
      // 追加サンプルは2オクターブ2系統だけで、パス・テクスチャは増えない
      float cumulusTopFrac = 0.0;
      if (cumulus > 0.001) {
        float densityBase = cloudNoise2(cuvW * ${(CUMULUS_SAMPLES.baseUvScale * 0.55).toFixed(3)} + drift) * 0.866 + n2 * 0.36;
        float densityTop = cloudNoise2(cuvW * ${(CUMULUS_SAMPLES.topUvScale * 0.55).toFixed(3)} + drift) * 0.866 + n2 * 0.36;
        float aBase = smoothstep(0.96 - cover, 1.03 - cover, densityBase);
        float aTop = smoothstep(1.10 - cover, 1.32 - cover, densityTop);
        float wBase = cumulusProfile(${CUMULUS_SAMPLES.baseH.toFixed(2)});
        float wMid = cumulusProfile(${CUMULUS_SAMPLES.midH.toFixed(2)});
        float wTop = cumulusProfile(${CUMULUS_SAMPLES.topH.toFixed(2)});
        float cumulusA = clamp(
          (wBase * aBase + wMid * cloudA + wTop * aTop) / (wBase + wMid + wTop) * 1.08,
          0.0, 1.0);
        cumulusTopFrac = (wTop * aTop) / max(wBase * aBase + wMid * cloudA + wTop * aTop, 0.0001);
        cloudA = mix(cloudA, cumulusA, cumulus);
      }
      // 地平線のすぐ上は霧に溶け込ませる
      cloudA *= smoothstep(0.005, 0.09, d.y);
      if (cloudA > 0.001) {
        // 雲の色: 昼は白、夕方は太陽側が橙に染まり、夜は街明かりで下が明るい
        vec3 cloudCol = mix(vec3(0.035, 0.04, 0.06), vec3(0.92, 0.94, 0.97), day);
        cloudCol = mix(cloudCol, vec3(0.42, 0.45, 0.5), cloudCover * day * 0.55);
        cloudCol = mix(cloudCol, vec3(0.3, 0.33, 0.38), rain * day * 0.6);
        // 濃い部分ほど暗い（雨雲の底）。頭上では雲底が見えるので少し暗く、
        // 地平線際では側面が光を受けるので明るくする
        cloudCol *= 1.0 - 0.44 * smoothstep(0.32, 0.95, density) * (0.35 + 0.65 * cloudCover);
        // 細部の濃淡（曇天でも雲の塊が見えるように）
        cloudCol *= 0.9 + 0.2 * n2;
        cloudCol *= mix(1.04, 0.86, smoothstep(0.04, 0.5, y) * (0.4 + 0.6 * day));
        // 厚みの陰影（昼と夕方だけ。夜は街明かりの下照りが主役）
        cloudCol *= 1.0 + cloudShade * (0.35 + 0.65 * day) * (1.0 - cloudCover * 0.5);
        // 積雲の鉛直陰影（K5）: 頂の寄与が大きい所は白く光り、
        // 底だけの所は平らな雲底として少し暗い灰青色に沈む
        cloudCol *= mix(1.0, mix(0.84, 1.14, clamp(cumulusTopFrac * 2.2, 0.0, 1.0)),
          cumulus * day);
        // 太陽に近い縁が光る（銀の縁）と、夕焼け・残照の染まり。
        // 雲底は地平線に近いほど橙〜桃色に染まる
        cloudCol += vec3(1.0, 0.85, 0.65) * pow(s, 5.0) * 0.35 * day * (1.0 - cloudCover * 0.7);
        cloudCol += vec3(0.85, 0.32, 0.1) * pow(s, 2.0) * sunset * 0.55;
        cloudCol += vec3(0.5, 0.2, 0.16) * pow(s, 1.5) * twilight * 0.4 * exp(-y * 3.0);
        cloudCol += vec3(0.16, 0.08, 0.03) * exp(-y * 6.0) * cityGlow * cityBias;
        cloudCol += vec3(0.3, 0.36, 0.55) * pow(m, 8.0) * 0.25 * moon;
        col = mix(col, cloudCol, cloudA * mix(0.75, 0.97, cloudCover));
      }
      // 高層の巻雲（細い筋）。主雲より速く流れ、快晴〜薄曇りでだけ見える。
      // 異方性の座標で引き伸ばして筋状にし、夕方は桃色に染まる
      if (cloudCover < 0.85) {
        vec2 cirUv = vec2(
          dot(cuv, vec2(0.8, 0.6)) * 0.3,
          dot(cuv, vec2(-0.6, 0.8)) * 1.55);
        float cir = noise(cirUv + drift * 2.4 + warp * 0.8);
        float cirA = smoothstep(0.58, 0.86, cir) * 0.17 * (1.0 - cloudCover)
          * smoothstep(0.01, 0.12, d.y);
        vec3 cirCol = mix(vec3(0.05, 0.055, 0.08), vec3(0.95, 0.96, 0.98), day);
        cirCol += vec3(0.8, 0.35, 0.2) * max(sunset, twilight * 0.8) * 0.45;
        col = mix(col, cirCol, cirA);
      }
    }
    #else
    // 軽量版（低画質・スマホ）: 2オクターブの単系統ノイズで雲と簡易な星を描き、
    // 低画質でも空の景観を保つ。2系統目は異方性にして筋状の変化を付ける。
    // 曇りは従来どおり空全体を灰色に寄せる下地も併用する
    col = mix(col, vec3(0.32, 0.34, 0.38) * (0.15 + 0.85 * day), cloudCover * 0.55 * smoothstep(0.0, 0.25, y));
    if (d.y > 0.005) {
      vec2 cuv = d.xz / (d.y + 0.14);
      vec2 drift = vec2(time * 0.006, time * 0.0022);
      float liteDensity = noise(cuv * 0.55 + drift) * 0.72
        + noise(vec2(cuv.x * 0.7 + cuv.y * 0.25, cuv.y * 1.5 - cuv.x * 0.2) - drift * 1.6 + 31.0) * 0.34;
      float liteCover = mix(0.3, 0.98, cloudCover);
      float liteCloudA = smoothstep(1.02 - liteCover, 1.30 - liteCover, liteDensity)
        * smoothstep(0.005, 0.09, d.y);
      if (liteCloudA > 0.001) {
        vec3 liteCloudCol = mix(vec3(0.035, 0.04, 0.06), vec3(0.92, 0.94, 0.97), day);
        liteCloudCol = mix(liteCloudCol, vec3(0.42, 0.45, 0.5), cloudCover * day * 0.55);
        liteCloudCol = mix(liteCloudCol, vec3(0.3, 0.33, 0.38), rain * day * 0.6);
        liteCloudCol *= 1.0 - 0.4 * smoothstep(0.32, 0.95, liteDensity) * (0.35 + 0.65 * cloudCover);
        liteCloudCol += vec3(1.0, 0.85, 0.65) * pow(s, 5.0) * 0.30 * day * (1.0 - cloudCover * 0.7);
        liteCloudCol += vec3(0.85, 0.32, 0.1) * pow(s, 2.0) * sunset * 0.5;
        liteCloudCol += vec3(0.5, 0.2, 0.16) * pow(s, 1.5) * twilight * 0.35 * exp(-y * 3.0);
        liteCloudCol += vec3(0.16, 0.08, 0.03) * exp(-y * 6.0) * cityGlow * cityBias;
        col = mix(col, liteCloudCol, liteCloudA * mix(0.62, 0.92, cloudCover));
      }
    }
    // 簡易な星（hash 1回＋step。twinkleなし。雲と地平線の街明かりで隠れる）
    vec3 liteStarCell = floor(d * 220.0);
    float liteStarHash = hash(liteStarCell);
    col += vec3(0.85, 0.9, 1.0) * step(0.9985, liteStarHash)
      * smoothstep(0.18, 0.5, y) * stars * 0.55;
    #endif
    // 雨の空気感: 地平線際が雨で白く霞む（雨脚の向こうの遠景が溶ける）
    col = mix(col, horizon * 1.02 + vec3(0.02, 0.022, 0.025),
      rain * exp(-y * 4.5) * 0.3 * (0.35 + 0.65 * day));
    // 地平線より下は地面の色へ滑らかに落とす（境界線を出さない）
    if (d.y < 0.0) {
      vec3 below = horizon * 0.85 + vec3(0.16, 0.07, 0.03) * cityGlow * cityBias;
      col = mix(col, below, smoothstep(0.0, -0.09, d.y));
    }
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

export class Environment {
  readonly sky: THREE.Mesh
  readonly ground: THREE.Mesh
  readonly fog: THREE.FogExp2
  /** 太陽（夜は月）の光。高画質では影を落とす */
  readonly light: THREE.DirectionalLight
  readonly hemi: THREE.HemisphereLight
  private skyMat: THREE.ShaderMaterial
  /** 海・川の水面（読み込みが終わるまでは null） */
  private water: Water | null = null
  /** 水面の画質段階（読み込み前に設定されたら読み込み後に当てる） */
  private waterTier: WaterTier = 1
  private pendingLoads = 0
  private landTerrain: Terrain | null = null
  private landUse: LandUse | null = null
  private landUseStarted = false
  /** K10 物流配置の画質（土地利用の読み込み前に設定されたら読み込み後に当てる） */
  private logisticsLevel: LogisticsQualityLevel = 'mid'
  private logisticsLite = false
  private disposed = false
  private envNight: THREE.Texture
  private envDay: THREE.Texture
  private envSunset: THREE.Texture
  private envSize: number
  /** 低画質の軽量表示（環境マップ反射なし・空のノイズなし） */
  private lite = false
  /** 桜の花びら（開花期だけ。Environment が所有し update で駆動する） */
  private petals = new SakuraPetals()
  private shadowRadius = 200
  private groundMat: THREE.MeshStandardMaterial
  /** 地面の元の色（濡れると暗くする基準） */
  private groundBaseColor = new THREE.Color(1, 1, 1)
  /** 地面の濡れ具合 0〜1（雨で速く濡れ、雨上がりはゆっくり乾く） */
  private wetGround = 0
  /** 霧の濃さの平滑値（画質・視距離の切替で遠景が跳ばないようにする） */
  private fogDensitySmooth = -1
  private lastTime = -1
  /** 影カメラの基本半径（画質設定）と、低い太陽で広げた実効半径 */
  private shadowMapSize = 1024
  private shadowRadiusScaleApplied = 1
  /** Texel Snapping 済みの影カメラ注視点・光源位置（割り当てなしで再利用） */
  private shadowTarget = new THREE.Vector3()
  private shadowLightPos = new THREE.Vector3()
  private shadowState: ShadowUpdateState = createShadowUpdateState()
  private lastLightDir = new THREE.Vector3(0, 1, 0)
  private lastShadowStrength = 0
  /** 環境マップの現在の段（ヒステリシスで切替の往復を防ぐ） */
  private envMode: 'day' | 'sunset' | 'night' = 'night'

  constructor(
    private scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    waterUrl: string,
    terrain: Terrain | null = null,
    landuseUrl = '',
    envSize = 128,
  ) {
    this.envSize = envSize
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        zenith: { value: new THREE.Color() },
        horizon: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunDisc: { value: new THREE.Color() },
        moonDir: { value: new THREE.Vector3(0, 1, 0) },
        moon: { value: 0 },
        glow: { value: 1 },
        stars: { value: 1 },
        sunset: { value: 0 },
        twilight: { value: 0 },
        day: { value: 0 },
        cloudCover: { value: 0 },
        rain: { value: 0 },
        forwardScatter: { value: 0 },
        cumulus: { value: 0 },
        time: { value: 0 },
        cityDir: { value: new THREE.Vector2(0, 1) },
        cityFocus: { value: 0 },
      },
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    })
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(9000, 32, 16), this.skyMat)
    this.sky.renderOrder = -100
    this.sky.frustumCulled = false
    scene.add(this.sky)

    this.fog = new THREE.FogExp2(new THREE.Color(0.05, 0.042, 0.07), 0.0009)
    scene.fog = this.fog

    this.hemi = new THREE.HemisphereLight(0x4a5a88, 0x241a12, 0.9)
    scene.add(this.hemi)
    this.light = new THREE.DirectionalLight(0xffffff, 1)
    this.light.shadow.camera.left = -110
    this.light.shadow.camera.right = 110
    this.light.shadow.camera.top = 110
    this.light.shadow.camera.bottom = -110
    this.light.shadow.camera.near = 1
    this.light.shadow.camera.far = 900
    this.light.shadow.bias = -0.0004
    this.light.shadow.normalBias = 0.6
    scene.add(this.light, this.light.target)
    scene.add(this.petals.root)

    if (terrain) {
      // 地面は標高グリッドの地形メッシュ。その下と外側は大きな平面でふさぐ。
      // 平面は地形の最低標高（-2m）より下に置き、型（ステンシル）の対象にもする。
      // 以前は -1.6m で型の対象外だったため、路面がそれより低い
      // 区間では平面が道路とは別に表示されて車を埋めていた（groundMask.ts）。
      // 平面は値0の所だけ描く。値1（半地下・掘割）でも、値2（平面が箱の中を
      // 横切るトンネル）でも消える。地形・土地利用・水面は「値1でない所」を
      // 描くため、値2の上にあるトンネルの上の地面は消えない
      scene.add(terrain.root)
      this.groundMat = new THREE.MeshStandardMaterial({
        color: 0x55565c,
        roughness: 1,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.EqualStencilFunc,
      })
      this.ground = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000), this.groundMat)
      this.ground.rotation.x = -Math.PI / 2
      this.ground.position.y = BACKUP_GROUND_Y
      this.ground.renderOrder = -6
      scene.add(this.ground)
    } else {
      // 地形データがないときは平らな地面（掘割の部分はステンシルで穴があく）
      const gt = groundTexture()
      // 外部PBRの繰り返しは登録簿の repeat が正なので、手続き生成のときだけ合わせる
      if (gt instanceof THREE.CanvasTexture) gt.repeat.set(30000 / 6, 30000 / 6)
      this.groundMat = new THREE.MeshStandardMaterial({
        map: gt,
        color: 0x9a9ca2,
        roughness: 1,
        stencilWrite: true,
        stencilRef: 1,
        stencilFunc: THREE.NotEqualStencilFunc,
      })
      const groundPbr = cachedPbrSet('texture/ground')
      if (groundPbr) applyPbrToMaterial(this.groundMat, groundPbr)
      this.ground = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000), this.groundMat)
      this.ground.rotation.x = -Math.PI / 2
      this.ground.position.y = -0.02
      this.ground.renderOrder = -5
      this.ground.receiveShadow = true
      scene.add(this.ground)
    }

    // 海・川の水面（地面の上に重ねる。読み込みを待たずにゲームを始める）
    // 土地利用（公園・農地など）の色分け面。landuse.json は一都三県で約35MBあり、
    // 起動直後に読むと取得・JSON解析・三角分割が初期表示と競合するため、
    // プレイ画面では landuseUrl を空にして初回表示後に loadLandUse で読む
    this.landTerrain = terrain
    if (landuseUrl) this.loadLandUse(landuseUrl)
    this.pendingLoads++
    void Water.load(waterUrl)
      .then((water) => {
        if (!water) return
        if (this.disposed) {
          water.dispose()
          return
        }
        this.water = water
        water.setTier(this.waterTier)
        scene.add(water.mesh)
      })
      .catch((e) => console.warn('[水面] 読み込みに失敗しました。水面なしで続けます。', e))
      .finally(() => this.pendingLoads--)

    // 車の塗装に映り込む環境マップ（夜の街・昼の空）
    this.envNight = this.makeEnvMap('night', envSize)
    this.envDay = this.makeEnvMap('day', envSize)
    this.envSunset = this.makeEnvMap('sunset', envSize)
    scene.environment = this.envNight
    scene.environmentIntensity = 0.5
    this.groundBaseColor.copy(this.groundMat.color)
    void renderer
  }

  /**
   * 影を出すかと、その範囲・解像度（画質プリセットの shadowRadius / shadowMapSize）。
   * 範囲を広げるほど1テクセルが粗くなるので、にじみ防止のオフセットも合わせる。
   */
  /** 土地利用（公園・農地など）の色分け面を読み込む（初回表示後の遅延読み込み用） */
  loadLandUse(url: string): void {
    if (this.landUseStarted || !url || this.disposed) return
    this.landUseStarted = true
    this.pendingLoads++
    void LandUse.load(url, this.landTerrain)
      .then((landuse) => {
        if (!landuse) return
        if (this.disposed) {
          landuse.dispose()
          return
        }
        this.landUse = landuse
        landuse.setQuality(this.logisticsLevel, this.logisticsLite)
        this.scene.add(landuse.group)
      })
      .catch((e) => console.warn('[土地利用] 読み込みに失敗しました。土地利用なしで続けます。', e))
      .finally(() => this.pendingLoads--)
  }

  /** K10 物流密度の画質（中以上で前面整列配置。Game の画質反映から呼ぶ） */
  setLogisticsQuality(level: LogisticsQualityLevel, lite = false): void {
    this.logisticsLevel = level
    this.logisticsLite = lite
    this.landUse?.setQuality(level, lite)
  }

  /**
   * 最終処理ダイアログ用: 水面・土地利用の読み込みが残っている件数。
   * 水面は manifest を読んだ後も近傍タイルの取得・構築が続くため、
   * その分も数える（数えないと水面が揃う前に「完了」扱いになる）。
   */
  get pendingWork(): number {
    return this.pendingLoads + (this.water?.pendingWork ?? 0)
  }

  setShadows(on: boolean, mapSize: number, radius = this.shadowRadius): void {
    this.light.castShadow = on
    this.shadowRadius = radius
    this.shadowMapSize = mapSize
    if (on && this.light.shadow.mapSize.x !== mapSize) {
      this.light.shadow.mapSize.set(mapSize, mapSize)
      this.light.shadow.map?.dispose()
      this.light.shadow.map = null
      this.shadowState.frame = -1
    }
    this.applyShadowCamera(this.shadowRadiusScaleApplied)
  }

  /** 実効半径（基本半径×低い太陽での拡大率） */
  private effectiveShadowRadius(): number {
    return this.shadowRadius * this.shadowRadiusScaleApplied
  }

  /**
   * 影カメラの範囲・Near/Far・バイアスを実効半径に合わせる。
   * 光源距離は半径に比例させ、深度範囲を必要最小限にして精度を稼ぐ。
   */
  private applyShadowCamera(scale: number): void {
    this.shadowRadiusScaleApplied = scale
    const radius = this.effectiveShadowRadius()
    const cam = this.light.shadow.camera
    if (cam.right !== radius) {
      cam.left = -radius
      cam.right = radius
      cam.top = radius
      cam.bottom = -radius
      const distance = radius * 1.7 + 250
      cam.near = Math.max(1, distance - radius * 2.2)
      cam.far = distance + radius * 1.4
      cam.updateProjectionMatrix()
      this.shadowState.frame = -1
    }
    const texel = shadowTexelSize(radius, this.shadowMapSize)
    this.light.shadow.normalBias = shadowNormalBias(texel, 45)
    this.light.shadow.bias = shadowDepthBias(texel)
    this.light.shadow.radius = shadowBlurRadius(texel)
  }

  /**
   * 影マップを描き直すべきか（Game が毎フレーム聞く）。
   * 太陽・月の角度変化と注視点の移動で判断し、画質設定の更新間隔は
   * 最小間隔として守る。描く場合は状態を記録して true を返す。
   */
  consumeShadowUpdate(frame: number, minInterval: number): boolean {
    if (!this.light.castShadow) return false
    const radius = this.effectiveShadowRadius()
    const texel = shadowTexelSize(radius, this.shadowMapSize)
    const due = shadowUpdateDue(
      this.shadowState,
      this.lastLightDir,
      this.shadowTarget,
      this.lastShadowStrength,
      radius,
      texel,
      frame,
      minInterval,
    )
    if (due) {
      recordShadowUpdate(
        this.shadowState,
        this.lastLightDir,
        this.shadowTarget,
        this.lastShadowStrength,
        frame,
      )
    }
    return due
  }

  /**
   * 低画質の軽量表示。環境マップ（反射・IBL）を外して標準マテリアルの
   * 反射計算自体をなくし、空の雲・星のノイズも計算しない。
   * 影は Game 側で shadowMap ごと切る。
   */
  setLite(on: boolean): void {
    if (this.lite === on) return
    this.lite = on
    if (on) {
      this.skyMat.defines = { LITE: 1 }
      this.scene.environment = null
    } else {
      delete this.skyMat.defines.LITE
      this.scene.environment = this.envNight
    }
    this.skyMat.needsUpdate = true
  }

  /** 桜の花びらの上限を画質に合わせる（quality.petalParticles。低画質は0） */
  setPetalCount(count: number): void {
    this.petals.setCap(count)
  }

  /** 環境マップの解像度を画質に合わせる（変わったときだけ作り直す） */
  setEnvSize(size: number): void {
    if (size === this.envSize) return
    this.envSize = size
    const night = this.makeEnvMap('night', size)
    const day = this.makeEnvMap('day', size)
    const sunset = this.makeEnvMap('sunset', size)
    if (this.scene.environment === this.envNight) this.scene.environment = night
    else if (this.scene.environment === this.envDay) this.scene.environment = day
    else if (this.scene.environment === this.envSunset) this.scene.environment = sunset
    this.envNight.dispose()
    this.envDay.dispose()
    this.envSunset.dispose()
    this.envNight = night
    this.envDay = day
    this.envSunset = sunset
  }

  /** 水面の画質段階（0=低〜3=最高。平面反射は2以上で Game が撮る） */
  setWaterTier(tier: WaterTier): void {
    this.waterTier = tier
    this.water?.setTier(tier)
  }

  /** 水面の平面反射の画像と行列・濃さ（null / 0 で解析的な空反射だけに戻る） */
  setWaterPlanar(texture: THREE.Texture | null, matrix: THREE.Matrix4 | null, strength: number): void {
    this.water?.setPlanar(texture, matrix, strength)
  }

  /** (x,z) の近くに水面があるか（平面反射を撮るかの判定。水面未読み込みなら false） */
  waterNear(x: number, z: number, radiusM: number): boolean {
    return this.water?.nearWater(x, z, radiusM) ?? false
  }

  /**
   * 環境マップ（全天の絵を横長に描いたもの。横 = envSize*2、縦 = envSize）。
   * 昼は空と太陽と地平線の街並み、夕方は橙の空と低い太陽・点き始めた窓明かり、
   * 夜はビルのシルエットと街灯の列。塗装やガラス、水面に映ると
   * 「街の中にいる」感じが出る。夕方専用を足す前は昼/夜の二値切替で、
   * 夕方の映り込みに橙が一切出ず切替でポップしていた。
   */
  private makeEnvMap(mode: 'day' | 'sunset' | 'night', size: number): THREE.Texture {
    const day = mode === 'day'
    const sunset = mode === 'sunset'
    const W = Math.max(64, size * 2)
    const H = Math.max(32, size)
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    // 空のグラデーション（上 = 天頂、真ん中 = 地平線、下 = 地面）
    const grad = ctx.createLinearGradient(0, 0, 0, H)
    if (day) {
      grad.addColorStop(0, '#2c5aa8')
      grad.addColorStop(0.38, '#6f9fd4')
      grad.addColorStop(0.5, '#c3d4e4')
      grad.addColorStop(0.52, '#8a8d90')
      grad.addColorStop(1, '#3c3d40')
    } else if (sunset) {
      grad.addColorStop(0, '#2a3560')
      grad.addColorStop(0.34, '#6a4a72')
      grad.addColorStop(0.47, '#d96a34')
      grad.addColorStop(0.5, '#f2a04a')
      grad.addColorStop(0.53, '#4a3430')
      grad.addColorStop(1, '#1c1414')
    } else {
      grad.addColorStop(0, '#05070f')
      grad.addColorStop(0.36, '#0a0e1c')
      grad.addColorStop(0.5, '#2a1c12')
      grad.addColorStop(0.53, '#141114')
      grad.addColorStop(1, '#060606')
    }
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, W, H)
    const horizonY = H * 0.5
    if (day || sunset) {
      // 太陽（塗装のハイライトの芯。夕方は地平線近くに低く置く）
      const sx = W * 0.3
      const sy = sunset ? H * 0.44 : H * 0.2
      const sun = ctx.createRadialGradient(sx, sy, 0, sx, sy, H * 0.22)
      sun.addColorStop(0, 'rgba(255,252,240,1)')
      sun.addColorStop(0.12, 'rgba(255,244,210,0.95)')
      sun.addColorStop(1, 'rgba(255,240,200,0)')
      ctx.fillStyle = sun
      ctx.fillRect(sx - H * 0.22, sy - H * 0.22, H * 0.44, H * 0.44)
      // 雲の帯
      ctx.fillStyle = sunset ? 'rgba(255,170,120,0.45)' : 'rgba(255,255,255,0.5)'
      for (let i = 0; i < 26; i++) {
        const x = ((i * 137) % W) + Math.sin(i * 7.3) * 8
        const y = H * (0.16 + ((i * 29) % 20) / 100)
        const w = W * (0.05 + ((i * 11) % 7) / 100)
        ctx.beginPath()
        ctx.ellipse(x, y, w, H * 0.016, 0, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    // ビルのシルエット（地平線の帯）
    const buildings = day ? 90 : 110
    for (let i = 0; i < buildings; i++) {
      const x = (i / buildings) * W + Math.sin(i * 12.9898) * W * 0.004
      const w = W * (0.008 + ((i * 37) % 10) / 900)
      const h = H * (0.03 + ((i * 53) % 17) / 100)
      ctx.fillStyle = day ? 'rgba(88,96,110,0.9)' : sunset ? 'rgba(28,22,30,0.96)' : 'rgba(4,5,9,0.96)'
      ctx.fillRect(x, horizonY - h, w, h + H * 0.02)
      if (!day) {
        // 窓の明かり
        for (let wy = 0; wy < h - 2; wy += Math.max(2, H * 0.012)) {
          for (let wx = 1; wx < w - 1; wx += Math.max(2, W * 0.004)) {
            if ((i * 31 + wy * 7 + wx * 13) % 5 !== 0) continue
            ctx.fillStyle = (wx + wy) % 3 === 0 ? 'rgba(190,215,255,0.95)' : 'rgba(255,196,120,0.95)'
            ctx.fillRect(x + wx, horizonY - h + wy, Math.max(1, W * 0.002), Math.max(1, H * 0.006))
          }
        }
      }
    }
    if (!day) {
      // 街灯の列（地平線の少し下に暖色の点が並ぶ）
      for (let i = 0; i < 64; i++) {
        const x = (i / 64) * W
        const y = horizonY + H * 0.015 + ((i * 17) % 3) * H * 0.008
        const warm = i % 3 !== 0
        const g = ctx.createRadialGradient(x, y, 0, x, y, H * 0.035)
        g.addColorStop(0, warm ? 'rgba(255,190,110,1)' : 'rgba(180,210,255,1)')
        g.addColorStop(1, 'rgba(255,180,100,0)')
        ctx.fillStyle = g
        ctx.fillRect(x - H * 0.035, y - H * 0.035, H * 0.07, H * 0.07)
      }
    }
    const tex = new THREE.CanvasTexture(c)
    tex.mapping = THREE.EquirectangularReflectionMapping
    tex.colorSpace = THREE.SRGBColorSpace
    return tex
  }

  update(camera: THREE.Camera, time: number, viewDistance: number, sky: SkyState, focus: THREE.Vector3): void {
    // 土地利用タイルの取得・破棄は、反射も含めた描画が始まる前に済ませる
    this.landUse?.tick(camera.position.x, camera.position.z)
    this.sky.position.copy(camera.position)
    const u = this.skyMat.uniforms
    u.zenith.value.copy(sky.zenith)
    u.horizon.value.copy(sky.horizon)
    u.sunDir.value.copy(sky.sunDir)
    u.sunDisc.value.copy(sky.sunDisc)
    u.moonDir.value.copy(sky.moonDir)
    u.moon.value = sky.moon
    // 街明かりは夜係数ではなく点灯度合いに合わせる（日没前から点き始める）
    u.glow.value = sky.cityLights
    u.stars.value = sky.stars
    u.sunset.value = sky.sunset
    u.twilight.value = sky.twilight
    u.day.value = sky.day
    u.cloudCover.value = sky.cloud
    u.rain.value = sky.rain
    // 前方散乱は太陽が低いほど・雲が薄いほど強い（夕方の空の明るさの偏り）
    u.forwardScatter.value =
      0.1 * sky.day * (1 - sky.cloud * 0.8) + 0.16 * sky.sunset * (1 - sky.cloud * 0.7)
    // 積雲の形（K5）は夏の昼・快晴で最大。低画質（LITE）はシェーダー側で
    // 計算自体が外れているので、ここでは画質によらず値を渡すだけ
    u.cumulus.value = cumulusFactor({
      dayOfYear: sky.dayOfYear,
      sunElevationDeg: sky.sunElevationDeg,
      cloud: sky.cloud,
      rain: sky.rain,
    })
    u.time.value = time
    // 街明かりは都市中心（原点）方向へ寄せる。都心では全周が明るく、
    // 郊外では中心方向の地平線だけが強く光る
    const distOrigin = Math.hypot(focus.x, focus.z)
    if (distOrigin > 1) u.cityDir.value.set(-focus.x / distOrigin, -focus.z / distOrigin)
    u.cityFocus.value = Math.min(Math.max((distOrigin - 2500) / 9000, 0), 1)

    // 前フレームからの経過（タブ復帰などの大きな跳びは丸める）
    const dt = this.lastTime < 0 ? 0 : Math.min(Math.max(time - this.lastTime, 0), 0.25)
    this.lastTime = time
    // 地面の濡れは雨量そのものではなく履歴で決まる（雨上がりに乾くまで残る）
    this.wetGround = wetGroundStep(this.wetGround, sky.rain, dt)

    // 昼は遠くまで見える。夜・曇り・雨は霧で遠くを隠す（大気散乱）。
    // 霧は FOG_CLEAR より先にだけかかるので、描く最大距離で同じ濃さになるよう、その分だけ濃くする。
    // 濃さは平滑化し、画質切替や高速移動で視距離が変わっても遠景が跳ばないようにする
    this.fog.color.copy(sky.fog)
    const fogTarget =
      (1.73 / Math.max(200, viewDistance - FOG_CLEAR)) *
      fogDensityFactor({
        day: sky.day, night: sky.night, cloud: sky.cloud,
        rain: sky.rain, twilight: sky.twilight,
      })
    if (this.fogDensitySmooth < 0 || dt === 0) this.fogDensitySmooth = fogTarget
    else this.fogDensitySmooth += (fogTarget - this.fogDensitySmooth) * (1 - Math.exp(-dt * 2.2))
    this.fog.density = this.fogDensitySmooth

    this.hemi.color.copy(sky.hemiSky)
    this.hemi.groundColor.copy(sky.hemiGround)
    this.hemi.intensity = sky.hemiIntensity
    this.light.color.copy(sky.lightColor)
    this.light.intensity = sky.lightIntensity
    // 低い太陽では影が長く伸びるぶん影カメラを段階的に広げる
    // （0.1刻みの量子化＋ヒステリシスで、テクセル大きさの泳ぎを防ぐ）
    const desiredScale = shadowRadiusScale(
      sky.sunIntensity >= sky.moonIntensity ? sky.sunElevationDeg : sky.moonElevationDeg,
    )
    if (Math.abs(desiredScale - this.shadowRadiusScaleApplied) >= 0.15) {
      this.applyShadowCamera(desiredScale)
    }
    // 影カメラ中心をテクセル格子へ丸める（移動時の影のちらつき防止）。
    // 光源方向は毎フレームの sky.lightDir そのものなので、影の向きは
    // 太陽・月の位置と常に一致する（影だけ先行・固定になることはない）
    const effRadius = this.effectiveShadowRadius()
    const texel = shadowTexelSize(effRadius, this.shadowMapSize)
    snapShadowCamera(
      focus,
      sky.lightDir,
      texel,
      effRadius * 1.7 + 250,
      this.shadowTarget,
      this.shadowLightPos,
    )
    this.light.target.position.copy(this.shadowTarget)
    this.light.position.copy(this.shadowLightPos)
    this.light.target.updateMatrixWorld()
    // バイアスは光源高度で連続に調整（低い太陽のアクネ対策、上限付き）
    const lightElevation =
      sky.sunIntensity >= sky.moonIntensity ? sky.sunElevationDeg : sky.moonElevationDeg
    this.light.shadow.normalBias = shadowNormalBias(texel, lightElevation)
    this.light.shadow.bias = shadowDepthBias(texel)
    this.lastLightDir.copy(sky.lightDir)
    this.lastShadowStrength = sky.shadowStrength

    this.water?.update(time, sky, focus, viewDistance)

    // 地面が濡れると暗く、空を映して光る（低画質は反射しない）。
    // 雨量ではなく濡れの履歴を使うので、雨上がりも乾くまで質感が残る
    this.groundMat.roughness = this.lite ? 1 : 1 - 0.55 * this.wetGround
    this.groundMat.envMapIntensity = this.lite ? 0 : 0.4 + 1.1 * this.wetGround
    this.groundMat.color.copy(this.groundBaseColor).multiplyScalar(1 - 0.2 * this.wetGround)

    // 環境マップは昼/夕/夜の3枚を太陽高度のヒステリシスで切り替える。
    // 従来は係数のしきい値だけで、境界付近で往復すると映り込みが
    // ポップしていた。切替点は色差の小さい薄明・夕方に寄せ、
    // 強さ自体は連続量なので明るさは跳ばない（PMREM 再生成はしない）
    const el = sky.sunElevationDeg
    if (this.envMode === 'day' && el < 14) this.envMode = el < -7 ? 'night' : 'sunset'
    else if (this.envMode === 'sunset' && el > 17) this.envMode = 'day'
    else if (this.envMode === 'sunset' && el < -7) this.envMode = 'night'
    else if (this.envMode === 'night' && el > -5) this.envMode = el > 17 ? 'day' : 'sunset'
    const env = this.lite ? null
      : this.envMode === 'sunset' ? this.envSunset
      : this.envMode === 'night' ? this.envNight : this.envDay
    if (this.scene.environment !== env) this.scene.environment = env
    // 曇り・雨は映り込みが弱く、濡れた面では逆に強く出る
    this.scene.environmentIntensity =
      (0.45 + 0.35 * sky.day + 0.15 * sky.sunset) * (1 - 0.3 * sky.cloud) +
      0.18 * this.wetGround

    // 樹冠の逆光透過（P2）: 太陽光の強さに比例。低画質（LITE）・夜・曇天では0。
    // sunIntensity は雲・雨で既に弱まっているので二重に落とさない
    setCanopyBacklight(
      sky.sunDir,
      sky.lightColor,
      this.lite ? 0 : Math.min(1, sky.sunIntensity / 2.6) * 0.5,
    )
    // 桜の花びら（P4）: 開花度×画質上限。夜は街灯でうっすら見える程度に落とす
    this.petals.update(time, focus, sky.bloom, 0.12 + 0.88 * sky.day + 0.25 * sky.cityLights * sky.night)
  }
  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    this.disposed = true
    this.scene.remove(this.petals.root)
    this.petals.dispose()
    setCanopyBacklight(new THREE.Vector3(0, 1, 0), new THREE.Color(1, 1, 1), 0)
    if (this.water) {
      this.scene.remove(this.water.mesh)
      this.water.dispose()
      this.water = null
    }
    if (this.landUse) {
      this.scene.remove(this.landUse.group)
      this.landUse.dispose()
      this.landUse = null
    }
    this.sky.geometry.dispose()
    this.skyMat.dispose()
    this.ground.geometry.dispose()
    this.groundMat.dispose()
    this.envNight.dispose()
    this.envDay.dispose()
    this.envSunset.dispose()
    if (this.scene.environment === this.envNight ||
        this.scene.environment === this.envDay ||
        this.scene.environment === this.envSunset) {
      this.scene.environment = null
    }
  }
}
