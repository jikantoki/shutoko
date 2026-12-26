/**
 * アスファルト／街灯プールのシェーダー注入（文字列組み立てのみ、three 非依存）。
 *
 * MeshStandardMaterial の GGX スペキュラ・フレネル・IBL はそのまま使い、
 * map / roughness / normal / emissive の各段に多スケール骨材・濡れ・
 * 標示の質感を差し込む。新しい描画パスやライトは増やさない。
 * 注入アンカーが見つからない場合は例外にせず ok:false を返し、
 * 呼び出し側は従来マテリアルのまま使う（three 更新で真っ黒にしないため）。
 */

import { DECAL_CELL, DECAL_JITTER_M, DECAL_PROB_CAP, DECAL_WET } from './roadDecals.ts'
import { MARKING_WEAR } from '../faceVariation.ts'

/** GLSL へ埋め込む数値（小数点を必ず付ける） */
const gf = (n: number): string => n.toFixed(4)

export interface InjectResult {
  vertexShader: string
  fragmentShader: string
  ok: boolean
  missing: string[]
}

const VERTEX_HEADER = /* glsl */ `
varying vec3 vAsphaltWorld;
varying vec2 vAsphaltUv;
// uv 属性は three の頂点シェーダープレフィックスが常に宣言する
`

const VERTEX_BODY = /* glsl */ `
#include <begin_vertex>
{
  vec4 aspWp = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    aspWp = instanceMatrix * aspWp;
  #endif
  vAsphaltWorld = (modelMatrix * aspWp).xyz;
  vAsphaltUv = uv;
}
`

const ROAD_FRAGMENT_HEADER = /* glsl */ `
uniform sampler2D uAsphaltDetail;
uniform float uAsphaltWet;        // -1 = material.roughness から自動推定
uniform float uAsphaltAutoWet;    // 1 = 自動推定を使う（路面マテリアル）
uniform float uAsphaltRaining;
uniform float uAsphaltDrying;
uniform float uAsphaltNight;
uniform float uAsphaltShelter;    // トンネル内・高架下など雨が当たらない度合い（全体）
uniform float uAsphaltShelterMat; // 同（マテリアル単位。トンネル路面は1）
uniform float uAsphaltDetailLevel; // 1 = フル, 0 = 低画質（粗いスケールのみ）
uniform vec4 uAsphaltType;        // x:骨材の強さ y:汚れ z:轍摩耗 w:標示専用
uniform vec4 uAsphaltType2;       // x:アルベド倍率 y:路肩の埃 z:排水性舗装 w:骨材スケール
uniform vec2 uAsphaltLane;        // x:道路幅(m, 0=不明) y:車線幅(m)
uniform vec3 uAsphaltHeadPos;
uniform vec3 uAsphaltHeadDir;
uniform vec3 uAsphaltHeadColor;
uniform float uAsphaltHeadIntensity; // 0 = 無効（既存SpotLightと二重にしない）
uniform vec4 uDecalQuality;  // G4: x:有効 y:フェード開始(m) z:フェード終了(m) w:密度倍率
uniform vec4 uDecalParams;   // G4: x:マンホール y:排水桝 z:ひび w:パッチ（出現確率）
uniform vec4 uDecalParams2;  // G4: x:汚れ y:このマテリアルで有効（標示専用は0）
varying vec3 vAsphaltWorld;
varying vec2 vAsphaltUv;

// G4 路面デカール: roadDecals.ts の hash01 と同じ整数ハッシュ。
// ワールド座標のセルで決まるため、カメラ移動やタイル出入りで泳がない
float decHash(ivec2 cell, int seed) {
  uint h = uint(cell.x) * 374761393u ^ uint(cell.y) * 668265263u
    ^ uint(seed) * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return float(h ^ (h >> 16u)) * (1.0 / 4294967296.0);
}
float decSegDist(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return length(p - (a + ab * t));
}
float decRoundedRectSd(vec2 p, vec2 halfExt, float corner) {
  vec2 q = abs(p) - halfExt + corner;
  return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - corner;
}

// 画面微分によるバンプ（接線が無くても法線を傾けられる）
vec3 aspPerturbNormal(vec3 surfPos, vec3 surfNormal, vec2 dHdxy) {
  vec3 vSigmaX = dFdx(surfPos);
  vec3 vSigmaY = dFdy(surfPos);
  vec3 R1 = cross(vSigmaY, surfNormal);
  vec3 R2 = cross(surfNormal, vSigmaX);
  float fDet = dot(vSigmaX, R1);
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surfNormal - vGrad);
}
`

const ROAD_MAP_BODY = /* glsl */ `
#include <map_fragment>
float aspFoot = length(fwidth(vAsphaltWorld.xz)) + 1e-4;
// 画面上のピクセルが骨材より大きい所では細部を消す（モアレ・ちらつき・走行中の暴れ防止）
float aspMicroFade = 1.0 - smoothstep(0.014, 0.10, aspFoot);
float aspMidFade = 1.0 - smoothstep(0.09, 0.65, aspFoot);
float aspAggScale = max(uAsphaltType2.w, 0.2);
// 周期の合わない2スケール（約1.2mと約4.3m、後者は回転）をワールド座標で引く。
// 20m周期の路面テクスチャ・73m周期のオーバーレイと周期が合わないため繰り返しが崩れる
vec2 aspP2 = mat2(0.8, -0.6, 0.6, 0.8) * vAsphaltWorld.xz * (0.23 * aspAggScale) + 17.31;
vec4 aspD2 = texture2D(uAsphaltDetail, aspP2);
vec4 aspD1 = uAsphaltDetailLevel > 0.5
  ? texture2D(uAsphaltDetail, vAsphaltWorld.xz * (0.85 * aspAggScale))
  : aspD2;
// 白線・黄色線・歩道など明るい部分は標示として守る（アスファルトの粒と黒化を弱める）
float aspLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
float aspMarking = max(smoothstep(0.14, 0.34, aspLum), uAsphaltType.w);
// 濡れ: Game側が roughness を下げる既存経路から推定できる（Game.ts を触らない接続）
float aspWetRaw = uAsphaltWet >= 0.0 ? uAsphaltWet
  : (uAsphaltAutoWet > 0.5 ? clamp((1.0 - roughness) / 0.34, 0.0, 1.0) : 0.0);
float aspWet = clamp(aspWetRaw * (1.0 - 0.85 * max(uAsphaltShelter, uAsphaltShelterMat)), 0.0, 1.0);
float aspFilm = smoothstep(0.02, 0.55, aspWet);
// 車線内の横位置から轍（タイヤの通り道）を求める。幅不明（交差点の床等）は轍なし
float aspLat = (vAsphaltUv.x - 0.5) * uAsphaltLane.x;
float aspLaneW = max(uAsphaltLane.y, 2.4);
float aspPhase = fract(aspLat / aspLaneW + 0.5);
float aspRutDist = min(abs(aspPhase - 0.265), abs(aspPhase - 0.735));
float aspRut = uAsphaltLane.x > 0.5
  ? (1.0 - smoothstep(0.03, 0.14, aspRutDist)) * uAsphaltType.z : 0.0;
// 水たまり: 低所（詳細テクスチャB）と轍に寄せ、乾くときは轍から乾く。
// 排水性舗装（首都高）は全面が光らず、水たまりの面積も小さい
float aspLow = aspD2.b * 0.65 + aspD1.b * 0.35;
float aspPuddleTh = 1.28 - aspWet * 0.78 - aspRut * 0.16
  + uAsphaltDrying * aspRut * 0.30 + uAsphaltType2.z * 0.10;
float aspPuddle = smoothstep(aspPuddleTh, aspPuddleTh + 0.26, aspLow)
  * smoothstep(0.28, 0.95, aspWet);
// 骨材の粒（アルベド段階でも残すので低解像度・低画質でもアスファルトらしく見える）
float aspGrain = (aspD1.r - 0.42) * 0.45 * aspMicroFade
  + (aspD2.r - 0.42) * 0.30 * aspMidFade;
float aspMottle = (aspD2.a - 0.5) * 0.20 + (aspD2.b - 0.5) * 0.12;
vec3 aspCol = diffuseColor.rgb * uAsphaltType2.x;
aspCol *= 1.0 + aspGrain * uAsphaltType.x * (1.0 - aspMarking * 0.75)
  + aspMottle * (0.35 + uAsphaltType.y) * (1.0 - aspMarking * 0.6);
// 骨材の色むら（明るい石はやや暖色、暗い石はやや寒色）
aspCol *= mix(vec3(0.97, 0.99, 1.04), vec3(1.05, 1.0, 0.92), aspD1.a * aspMicroFade);
// 空隙（穴）は暗く、骨材頂部は明るく（局所AO）
aspCol *= 1.0 - smoothstep(0.20, 0.02, aspD1.r) * 0.38 * aspMicroFade * (1.0 - aspMarking);
// 舗装の継ぎ目: 車線境界の縦継ぎ目と、約37mごとの横継ぎ目（周期は20mと互いに素）
if (uAsphaltLane.x > 0.5) {
  float seamLat = min(aspPhase, 1.0 - aspPhase) * aspLaneW;
  float seamLon = abs(fract(vAsphaltUv.y * 20.0 / 37.0) - 0.5) * 37.0;
  float seam = (1.0 - smoothstep(0.015, 0.07, seamLat))
    + (1.0 - smoothstep(0.02, 0.09, seamLon)) * 0.7;
  aspCol *= 1.0 - clamp(seam, 0.0, 1.0) * 0.22 * aspMidFade * (1.0 - aspMarking);
  // 路肩の埃（端ほど砂色に寄る）
  float edge = smoothstep(0.40, 0.5, abs(vAsphaltUv.x - 0.5));
  aspCol = mix(aspCol, aspCol * vec3(1.28, 1.16, 0.94) + vec3(0.006, 0.005, 0.003),
    edge * uAsphaltType2.y * aspMidFade * (1.0 - aspMarking));
}
// 濡れの黒化: 水が空隙を満たして拡散反射が落ちる。白線は黒化を弱めて白さを残す
float aspDarken = 1.0 - (0.34 * aspFilm + 0.12 * aspPuddle) * (1.0 - aspMarking * 0.65);
aspCol *= aspDarken;
// 標示の摩耗とタイヤの黒ずみ、ガラスビーズの粒
aspCol *= 1.0 - aspMarking * ((1.0 - aspD1.a) * 0.16 * aspMicroFade + aspRut * 0.22);
// ---- K7 路面標示の摩耗・剥げ（2026-12-26。faceVariation.ts が定数の正）
// 7mセル単位の経年抽選（部分的な塗り直し区間）×骨材詳細のチップ模様で
// 白線・横断歩道・停止線・矢印が場所ごとに剥げる。ゲートは G4 デカールと
// 同じ画質状態（中以上だけ。標示専用マテリアルにも効かせるため
// uDecalParams2.y では止めない）。剥げの混ぜ率と汚れには上限があり、
// 標示輝度は元の ${MARKING_WEAR.legibilityFloor} 倍を下回らない（視認性の下限）。
// emissive（夜間の再帰反射）は触らない
float k7Peel = 0.0;
if (uDecalQuality.x > 0.5 && aspMarking > 0.003) {
  float k7Strength = clamp(0.55 + 0.45 * uDecalQuality.w, 0.0, 1.0);
  ivec2 k7Cell = ivec2(floor(vAsphaltWorld.xz / ${gf(MARKING_WEAR.cellM)}));
  float k7Age = decHash(k7Cell, ${MARKING_WEAR.seed});
  float k7EffAge = clamp(k7Age + aspRut * ${gf(MARKING_WEAR.rutAgeBoost)}, 0.0, 1.0);
  float k7Chip = clamp(aspD1.a * 0.65 + aspD2.b * 0.35 + (aspD1.r - 0.5) * 0.20, 0.0, 1.0);
  float k7Thr = ${gf(MARKING_WEAR.thresholdBase)} - k7EffAge * ${gf(MARKING_WEAR.thresholdSlope)};
  float k7PeelFade = 1.0 - smoothstep(0.03, 0.16, aspFoot);
  k7Peel = smoothstep(k7Thr, k7Thr + 0.10, k7Chip)
    * aspMarking * k7PeelFade * k7Strength;
  float k7Grime = k7EffAge * ${gf(MARKING_WEAR.grimeMax)} * aspMarking * aspMidFade * k7Strength;
  aspCol *= 1.0 - k7Grime;
  aspCol = mix(aspCol,
    vec3(${gf(MARKING_WEAR.asphaltRgb[0])}, ${gf(MARKING_WEAR.asphaltRgb[1])}, ${gf(MARKING_WEAR.asphaltRgb[2])}),
    clamp(k7Peel * ${gf(MARKING_WEAR.peelMaxMix)}, 0.0, 1.0));
}
diffuseColor.rgb = max(aspCol, vec3(0.0));
float aspHeight = aspD1.r * aspMicroFade + aspD2.r * 0.55 * aspMidFade;
// ---- G4 路面近距離デカール（ひび・パッチ・マンホール・排水桝・汚れ筋）
// 別ジオメトリを重ねず路面シェーダー内で描くため、描画命令は増えず
// z-fighting も起きない。配置はワールド座標セル＋決定的ハッシュ
// （roadDecals.ts と同じ式）。中画質以上・近距離だけ、標示の上では抑える
float decManhole = 0.0;
float decManholePattern = 0.0;
float decDrain = 0.0;
float decDrainSlot = 0.0;
float decCrack = 0.0;
float decPatch = 0.0;
float decPatchSeam = 0.0;
float decPatchVariant = 0.5;
float decDirt = 0.0;
float decGate = 0.0;
if (uDecalParams2.y > 0.5 && uDecalQuality.x > 0.5) {
  float decDist = length(cameraPosition - vAsphaltWorld);
  decGate = (1.0 - smoothstep(uDecalQuality.y, uDecalQuality.z, decDist))
    * (1.0 - ${gf(DECAL_WET.markingSuppress)} * aspMarking)
    * clamp(0.75 + 0.25 * uDecalQuality.w, 0.0, 1.0);
  if (decGate > 0.003) {
    float decDetailFade = 1.0 - smoothstep(0.05, 0.14, aspFoot);
    vec2 decP = vAsphaltWorld.xz;
    // 汚れ筋（細長いカプセル＋轍の黒ずみ）
    {
      ivec2 cell = ivec2(floor(decP / ${gf(DECAL_CELL.dirt.sizeM)}));
      if (decHash(cell, ${DECAL_CELL.dirt.seed}) < min(${gf(DECAL_PROB_CAP)}, uDecalParams2.x * uDecalQuality.w)) {
        vec2 c = (vec2(cell) + 0.5) * ${gf(DECAL_CELL.dirt.sizeM)}
          + (vec2(decHash(cell, ${DECAL_CELL.dirt.seed + 1}), decHash(cell, ${DECAL_CELL.dirt.seed + 2})) - 0.5) * 2.0 * ${gf(DECAL_JITTER_M.dirt)};
        float variant = decHash(cell, ${DECAL_CELL.dirt.seed + 3});
        float rot = decHash(cell, ${DECAL_CELL.dirt.seed + 4}) * 6.2831853;
        float size = decHash(cell, ${DECAL_CELL.dirt.seed + 5});
        float halfLen = 1.8 + 2.4 * size;
        float halfWid = 0.22 + 0.38 * variant;
        vec2 dir = vec2(cos(rot), sin(rot));
        float d = decSegDist(decP, c - dir * halfLen, c + dir * halfLen) - halfWid;
        decDirt = (1.0 - smoothstep(-0.1, 0.35, d)) * (0.55 + 0.45 * aspD2.b);
      }
      float rutDirt = aspRut * smoothstep(0.58, 0.85, aspD2.a) * uDecalParams2.x * 0.7;
      decDirt = max(decDirt, rutDirt);
    }
    // 補修パッチ（角丸矩形＋縁のタール継ぎ目）
    {
      ivec2 cell = ivec2(floor(decP / ${gf(DECAL_CELL.patch.sizeM)}));
      if (decHash(cell, ${DECAL_CELL.patch.seed}) < min(${gf(DECAL_PROB_CAP)}, uDecalParams.w * uDecalQuality.w)) {
        vec2 c = (vec2(cell) + 0.5) * ${gf(DECAL_CELL.patch.sizeM)}
          + (vec2(decHash(cell, ${DECAL_CELL.patch.seed + 1}), decHash(cell, ${DECAL_CELL.patch.seed + 2})) - 0.5) * 2.0 * ${gf(DECAL_JITTER_M.patch)};
        float variant = decHash(cell, ${DECAL_CELL.patch.seed + 3});
        float rot = decHash(cell, ${DECAL_CELL.patch.seed + 4}) * 6.2831853;
        float size = decHash(cell, ${DECAL_CELL.patch.seed + 5});
        vec2 halfExt = vec2(0.9 + 1.5 * size, 0.6 + 0.9 * variant);
        vec2 l = decP - c;
        float cs = cos(-rot);
        float sn = sin(-rot);
        vec2 lr = vec2(l.x * cs - l.y * sn, l.x * sn + l.y * cs);
        float sd = decRoundedRectSd(lr, halfExt, 0.18);
        decPatch = 1.0 - smoothstep(-0.03, 0.03, sd);
        decPatchSeam = (1.0 - smoothstep(0.02, 0.09, abs(sd + 0.045))) * decPatch;
        decPatchVariant = variant;
      }
    }
    // ひび割れ（折れ線＋枝。個体によって平行な副ひび）
    {
      ivec2 cell = ivec2(floor(decP / ${gf(DECAL_CELL.crack.sizeM)}));
      if (decHash(cell, ${DECAL_CELL.crack.seed}) < min(${gf(DECAL_PROB_CAP)}, uDecalParams.z * uDecalQuality.w)) {
        vec2 c = (vec2(cell) + 0.5) * ${gf(DECAL_CELL.crack.sizeM)}
          + (vec2(decHash(cell, ${DECAL_CELL.crack.seed + 1}), decHash(cell, ${DECAL_CELL.crack.seed + 2})) - 0.5) * 2.0 * ${gf(DECAL_JITTER_M.crack)};
        float variant = decHash(cell, ${DECAL_CELL.crack.seed + 3});
        float rot = decHash(cell, ${DECAL_CELL.crack.seed + 4}) * 6.2831853;
        float size = decHash(cell, ${DECAL_CELL.crack.seed + 5});
        float l0 = 1.1 + 1.1 * decHash(cell, ${DECAL_CELL.crack.seed + 10});
        float l1 = 1.1 + 1.1 * decHash(cell, ${DECAL_CELL.crack.seed + 11});
        float l2 = 1.1 + 1.1 * decHash(cell, ${DECAL_CELL.crack.seed + 12});
        float ang = rot;
        vec2 pt = c - vec2(cos(ang), sin(ang)) * (l0 + l1 + l2) * 0.5;
        vec2 p0 = pt;
        ang += (decHash(cell, ${DECAL_CELL.crack.seed + 20}) - 0.5) * 0.9;
        pt += vec2(cos(ang), sin(ang)) * l0;
        vec2 p1 = pt;
        ang += (decHash(cell, ${DECAL_CELL.crack.seed + 21}) - 0.5) * 0.9;
        pt += vec2(cos(ang), sin(ang)) * l1;
        vec2 p2 = pt;
        ang += (decHash(cell, ${DECAL_CELL.crack.seed + 22}) - 0.5) * 0.9;
        pt += vec2(cos(ang), sin(ang)) * l2;
        vec2 p3 = pt;
        float d = min(min(decSegDist(decP, p0, p1), decSegDist(decP, p1, p2)),
          decSegDist(decP, p2, p3));
        float branchAng = rot + (variant > 0.5 ? 0.8 : -0.8);
        float branchLen = 0.7 + 0.7 * decHash(cell, ${DECAL_CELL.crack.seed + 30});
        d = min(d, decSegDist(decP, p1,
          p1 + vec2(cos(branchAng), sin(branchAng)) * branchLen));
        if (variant > 0.7) {
          float off = 0.3 + 0.3 * decHash(cell, ${DECAL_CELL.crack.seed + 31});
          vec2 o = vec2(-sin(rot), cos(rot)) * off;
          d = min(d, min(min(decSegDist(decP, p0 + o, p1 + o),
            decSegDist(decP, p1 + o, p2 + o)), decSegDist(decP, p2 + o, p3 + o)));
        }
        float w = 0.016 + 0.028 * size;
        decCrack = (1.0 - smoothstep(w, w + 0.02 + aspFoot * 0.5, d)) * decDetailFade;
      }
    }
    // 排水桝（四角いグレーチング。路肩寄りで強く、蓋・桝は密度倍率なし）
    {
      ivec2 cell = ivec2(floor(decP / ${gf(DECAL_CELL.drain.sizeM)}));
      if (decHash(cell, ${DECAL_CELL.drain.seed}) < uDecalParams.y) {
        vec2 c = (vec2(cell) + 0.5) * ${gf(DECAL_CELL.drain.sizeM)}
          + (vec2(decHash(cell, ${DECAL_CELL.drain.seed + 1}), decHash(cell, ${DECAL_CELL.drain.seed + 2})) - 0.5) * 2.0 * ${gf(DECAL_JITTER_M.drain)};
        float rot = (decHash(cell, ${DECAL_CELL.drain.seed + 4}) - 0.5) * 0.35;
        float size = decHash(cell, ${DECAL_CELL.drain.seed + 5});
        float halfExt = 0.24 + 0.06 * size;
        vec2 l = decP - c;
        float cs = cos(-rot);
        float sn = sin(-rot);
        vec2 lr = vec2(l.x * cs - l.y * sn, l.x * sn + l.y * cs);
        float sd = decRoundedRectSd(lr, vec2(halfExt), 0.04);
        float edgeBoost = uAsphaltLane.x > 0.5
          ? 0.35 + 0.65 * smoothstep(0.30, 0.46, abs(vAsphaltUv.x - 0.5))
          : 1.0;
        decDrain = (1.0 - smoothstep(-0.012, 0.012, sd)) * edgeBoost;
        float slotPhase = abs(fract(lr.x / 0.09) - 0.5);
        float slot = smoothstep(0.16, 0.3, slotPhase)
          * (1.0 - smoothstep(halfExt * 0.66, halfExt * 0.78, abs(lr.y)));
        decDrainSlot = decDrain * slot * decDetailFade;
      }
    }
    // マンホール（鋳鉄蓋。縁リング＋同心円＋滑り止め突起）
    {
      ivec2 cell = ivec2(floor(decP / ${gf(DECAL_CELL.manhole.sizeM)}));
      if (decHash(cell, ${DECAL_CELL.manhole.seed}) < uDecalParams.x) {
        vec2 c = (vec2(cell) + 0.5) * ${gf(DECAL_CELL.manhole.sizeM)}
          + (vec2(decHash(cell, ${DECAL_CELL.manhole.seed + 1}), decHash(cell, ${DECAL_CELL.manhole.seed + 2})) - 0.5) * 2.0 * ${gf(DECAL_JITTER_M.manhole)};
        float variant = decHash(cell, ${DECAL_CELL.manhole.seed + 3});
        float size = decHash(cell, ${DECAL_CELL.manhole.seed + 5});
        float radius = 0.3 + 0.1 * size;
        vec2 l = decP - c;
        float r = length(l);
        decManhole = 1.0 - smoothstep(radius - 0.015, radius + 0.015, r);
        float ring = 0.5 + 0.5 * sin(r * 90.0 + variant * 6.2831853);
        float seg = fract(atan(l.y, l.x) / 6.2831853 * 18.0 + variant);
        float blocks = step(0.5, seg)
          * smoothstep(radius * 0.5, radius * 0.58, r)
          * (1.0 - smoothstep(radius * 0.78, radius * 0.86, r));
        decManholePattern = clamp(ring * 0.45 + blocks * 0.55, 0.0, 1.0) * decManhole;
      }
    }
    decDirt *= decGate * 0.85;
    decPatch *= decGate;
    decPatchSeam *= decGate;
    decCrack *= decGate;
    decDrain *= decGate;
    decDrainSlot *= decGate;
    decManhole *= decGate;
    decManholePattern *= decGate;
    // アルベド: 汚れ→パッチ→ひび→桝→蓋の順（設備が一番上）。
    // 濡れるとどれも沈み、水たまりの下ではさらに暗くなる
    diffuseColor.rgb *= mix(vec3(1.0),
      vec3(mix(${gf(DECAL_WET.dirt.albedoDry)}, ${gf(DECAL_WET.dirt.albedoWet)}, aspFilm)) * vec3(1.04, 0.99, 0.88),
      clamp(decDirt * 0.8, 0.0, 1.0));
    float decPatchMul = mix(mix(1.14, 0.6, decPatchVariant),
      mix(0.82, 0.48, decPatchVariant), aspFilm);
    diffuseColor.rgb *= mix(vec3(1.0), vec3(decPatchMul), clamp(decPatch * 0.9, 0.0, 1.0));
    diffuseColor.rgb *= mix(vec3(1.0),
      vec3(mix(${gf(DECAL_WET.patchSeam.albedoDry)}, ${gf(DECAL_WET.patchSeam.albedoWet)}, aspFilm)),
      clamp(decPatchSeam * 0.85, 0.0, 1.0));
    diffuseColor.rgb *= mix(vec3(1.0),
      vec3(mix(${gf(DECAL_WET.crack.albedoDry)}, ${gf(DECAL_WET.crack.albedoWet)}, aspFilm)),
      clamp(decCrack * 0.9, 0.0, 1.0));
    diffuseColor.rgb *= mix(vec3(1.0),
      vec3(mix(${gf(DECAL_WET.drain.albedoDry)}, ${gf(DECAL_WET.drain.albedoWet)}, aspFilm)) * vec3(0.96, 0.99, 1.05),
      clamp(decDrain * 0.92, 0.0, 1.0));
    diffuseColor.rgb *= mix(vec3(1.0),
      vec3(mix(${gf(DECAL_WET.drainSlot.albedoDry)}, ${gf(DECAL_WET.drainSlot.albedoWet)}, aspFilm)),
      clamp(decDrainSlot * 0.95, 0.0, 1.0));
    diffuseColor.rgb *= mix(vec3(1.0),
      vec3(mix(${gf(DECAL_WET.manhole.albedoDry)}, ${gf(DECAL_WET.manhole.albedoWet)}, aspFilm)
        * (0.85 + 0.35 * decManholePattern)) * vec3(0.95, 0.99, 1.07),
      clamp(decManhole * 0.94, 0.0, 1.0));
    float decCombined = max(max(decManhole, decDrain),
      max(decPatch, max(decCrack, decDirt)));
    diffuseColor.rgb *= 1.0 - 0.18 * aspPuddle * decCombined;
    // 高さ差は既存のマイクロ法線へ足す（蓋の模様は +, ひび・溝は -）
    aspHeight += decCrack * -0.5 + decPatchSeam * -0.35 + decDrainSlot * -0.55
      + decManholePattern * 0.22 - decManhole * 0.1 + decDirt * 0.02;
  }
}
`

const ROAD_ROUGHNESS_BODY = /* glsl */ `
#include <roughnessmap_fragment>
{
  float aspRough = roughnessFactor;
  // 粗さのむら（骨材頂部は磨かれて滑らか、空隙は粗い）。均一な粗さのプラスチック感を消す
  aspRough *= mix(1.0, 0.72 + 0.55 * aspD1.g, aspMicroFade * 0.75);
  aspRough *= 1.0 - aspRut * 0.16 * (0.4 + 0.6 * aspFilm);
  // 水膜で粗さが下がる。既存経路でも roughness 自体が下がるため、ここは控えめに。
  // 排水性舗装は下がり幅が小さい。骨材頂部は濡れても鈍いので下限を残す
  float filmRough = mix(0.30, 0.20, uAsphaltType2.z);
  aspRough *= 1.0 - filmRough * aspFilm * (1.0 - aspMarking * 0.5);
  // 水たまりだけ粗さが大きく下がり、街灯・テールランプが縦に伸びる
  aspRough = mix(aspRough, 0.07, aspPuddle * 0.88);
  // G4 デカール: 汚れ・ひびは乾くと粗く、濡れると水が入って滑らかになる。
  // 鋳鉄の蓋・桝は濡れると粗さが下がって少し映る（鏡にはしない）
  if (decGate > 0.003) {
    aspRough = mix(aspRough, mix(${gf(DECAL_WET.dirt.roughDry)}, ${gf(DECAL_WET.dirt.roughWet)}, aspFilm),
      clamp(decDirt * 0.7, 0.0, 1.0));
    aspRough = mix(aspRough,
      mix(mix(0.92, 0.68, decPatchVariant), mix(0.5, 0.3, decPatchVariant), aspFilm),
      clamp(decPatch * 0.85, 0.0, 1.0));
    aspRough = mix(aspRough, mix(${gf(DECAL_WET.patchSeam.roughDry)}, ${gf(DECAL_WET.patchSeam.roughWet)}, aspFilm),
      clamp(decPatchSeam * 0.8, 0.0, 1.0));
    aspRough = mix(aspRough, mix(${gf(DECAL_WET.crack.roughDry)}, ${gf(DECAL_WET.crack.roughWet)}, aspFilm),
      clamp(decCrack * 0.8, 0.0, 1.0));
    aspRough = mix(aspRough, mix(${gf(DECAL_WET.drain.roughDry)}, ${gf(DECAL_WET.drain.roughWet)}, aspFilm),
      clamp(decDrain * 0.9, 0.0, 1.0));
    aspRough = mix(aspRough, mix(${gf(DECAL_WET.drainSlot.roughDry)}, ${gf(DECAL_WET.drainSlot.roughWet)}, aspFilm),
      clamp(decDrainSlot * 0.9, 0.0, 1.0));
    aspRough = mix(aspRough,
      mix(${gf(DECAL_WET.manhole.roughDry)}, ${gf(DECAL_WET.manhole.roughWet)}, aspFilm)
        + 0.06 * decManholePattern,
      clamp(decManhole * 0.92, 0.0, 1.0));
    // 水たまりの下では粗さが水面へ寄る。蓋だけ水面から少し出ている分を残す
    float decCombinedR = max(max(decManhole, decDrain),
      max(decPatch, max(decCrack, decDirt)));
    aspRough = mix(aspRough, ${gf(DECAL_WET.puddleRoughness)},
      aspPuddle * decCombinedR * 0.55 * (1.0 - decManhole * 0.45));
  }
  // 標示塗料の粗さ（アスファルトより滑らかだが、ビーズでむらがある）
  aspRough = mix(aspRough, 0.52 + 0.30 * aspD1.g, aspMarking * 0.65);
  // K7: 剥げた所は塗料が無くアスファルトの粗さへ戻る
  aspRough = mix(aspRough, 0.95, clamp(k7Peel * 0.7, 0.0, 1.0));
  // 細部が見えない距離では法線分散ぶん粗くしてギラつきを抑える
  aspRough += (1.0 - aspMicroFade) * 0.06;
  roughnessFactor = clamp(aspRough, 0.05, 1.0);
}
`

const ROAD_METALNESS_BODY = /* glsl */ `
#include <metalnessmap_fragment>
{
  // G4: 鋳鉄の蓋・排水桝だけ金属。濡れると少し上がり、環境反射が乗る
  if (decGate > 0.003) {
    metalnessFactor = mix(metalnessFactor,
      mix(${gf(DECAL_WET.drain.metalDry)}, ${gf(DECAL_WET.drain.metalWet)}, aspFilm),
      clamp(decDrain * 0.9, 0.0, 1.0));
    metalnessFactor = mix(metalnessFactor,
      mix(${gf(DECAL_WET.manhole.metalDry)}, ${gf(DECAL_WET.manhole.metalWet)}, aspFilm),
      clamp(decManhole * 0.92, 0.0, 1.0));
  }
}
`

const ROAD_NORMAL_BODY = /* glsl */ `
#include <normal_fragment_maps>
{
  // マイクロ法線: 骨材の凹凸と、白線の塗料の厚み（標示の縁）で法線を傾ける。
  // 昼の日光でギラつかないよう強さは控えめで、距離と低画質で消える
  vec2 aspGrad = vec2(dFdx(aspHeight), dFdy(aspHeight)) * (0.55 * uAsphaltType.x)
    + vec2(dFdx(aspMarking), dFdy(aspMarking)) * 0.35;
  normal = aspPerturbNormal(-vViewPosition, normal, aspGrad * (0.35 + 0.65 * uAsphaltDetailLevel));
}
`

const ROAD_EMISSIVE_BODY = /* glsl */ `
#include <emissivemap_fragment>
if (uAsphaltHeadIntensity > 0.001) {
  // ヘッドライト接続API（既定0。既存SpotLightと二重にしないための任意接続）。
  // 白線の再帰反射と、濡れた路面での光の伸びだけを足す
  vec3 aspToFrag = vAsphaltWorld - uAsphaltHeadPos;
  float aspDist = length(aspToFrag);
  vec3 aspLightDir = aspToFrag / max(aspDist, 1e-3);
  float aspAlong = dot(aspToFrag, uAsphaltHeadDir);
  vec3 aspRight = normalize(cross(vec3(0.0, 1.0, 0.0), uAsphaltHeadDir));
  float aspLateral = dot(aspToFrag, aspRight); // + = 左（路肩側、日本の左側通行）
  float aspSpread = 2.2 + max(aspAlong, 0.0) * 0.16;
  float aspBeam = exp(-pow(aspLateral / aspSpread, 2.0) * 1.6)
    * exp(-max(aspAlong, 0.0) / 62.0) * smoothstep(0.5, 4.5, aspAlong);
  float aspCutoff = 1.0 - smoothstep(36.0, 45.0, aspAlong) * step(aspLateral, 0.0) * 0.9;
  aspBeam *= aspCutoff * step(0.0, aspAlong);
  vec3 aspCamDir = normalize(cameraPosition - vAsphaltWorld);
  float aspRetro = pow(max(dot(aspCamDir, -aspLightDir), 0.0), 10.0);
  float aspStreak = aspPuddle * pow(1.0 - max(aspCamDir.y, 0.0), 3.0);
  totalEmissiveRadiance += uAsphaltHeadColor * uAsphaltHeadIntensity * aspBeam
    * (aspMarking * aspRetro * 0.5 + aspStreak * 0.35);
}
`

function inject(
  vertexShader: string,
  fragmentShader: string,
  fragmentHeader: string,
  replacements: [string, string][],
): InjectResult {
  const missing: string[] = []
  let vs = vertexShader
  let fs = fragmentShader
  if (!vs.includes('#include <begin_vertex>')) missing.push('begin_vertex')
  else vs = VERTEX_HEADER + vs.replace('#include <begin_vertex>', VERTEX_BODY)
  for (const [anchor, body] of replacements) {
    if (!fs.includes(anchor)) missing.push(anchor)
    else fs = fs.replace(anchor, body)
  }
  if (missing.length === 0) fs = fragmentHeader + fs
  return { vertexShader: vs, fragmentShader: fs, ok: missing.length === 0, missing }
}

/** 路面（MeshStandardMaterial）へアスファルト質感を注入する */
export function injectRoadShader(vertexShader: string, fragmentShader: string): InjectResult {
  // 金属度アンカーだけは任意（G4 の蓋・桝の金属感）。欠けても
  // アスファルト質感全体を落とさず、その分だけ静かに諦める
  const metalness: [string, string][] = fragmentShader.includes('#include <metalnessmap_fragment>')
    ? [['#include <metalnessmap_fragment>', ROAD_METALNESS_BODY]]
    : []
  return inject(vertexShader, fragmentShader, ROAD_FRAGMENT_HEADER, [
    ['#include <map_fragment>', ROAD_MAP_BODY],
    ['#include <roughnessmap_fragment>', ROAD_ROUGHNESS_BODY],
    ...metalness,
    ['#include <normal_fragment_maps>', ROAD_NORMAL_BODY],
    ['#include <emissivemap_fragment>', ROAD_EMISSIVE_BODY],
  ])
}

// ---------------------------------------------------------------- 街灯プール

const POOL_FRAGMENT_HEADER = /* glsl */ `
uniform sampler2D uAsphaltDetail;
uniform float uAsphaltWet;
uniform float uAsphaltDetailLevel;
uniform float uPoolHeight;    // 灯具の高さ(m)
uniform float uPoolAlongHalf; // プールの進行方向の半分の長さ(m、代表値)
uniform float uPoolAcrossHalf;
uniform float uPoolProBeam;   // 進行方向への投光の偏り
uniform float uPoolWhiten;    // 色を白へ寄せる量（トンネル本線は白色）
uniform float uPoolGain;
varying vec3 vAsphaltWorld;
varying vec2 vAsphaltUv;
`

const POOL_COLOR_BODY = /* glsl */ `
#include <color_fragment>
{
  // 平面的な単色グラデーションをやめ、灯具高さ・入射角・距離減衰の解析配光にする
  vec2 p = (vAsphaltUv - 0.5) * 2.0;
  float wet = clamp(uAsphaltWet, 0.0, 1.0);
  // 濡れた路面では光が進行方向へ伸びる
  float along = p.x * uPoolAlongHalf / (1.0 + wet * 0.4);
  float across = p.y * uPoolAcrossHalf;
  float h = max(uPoolHeight, 2.5);
  float cx = along - uPoolProBeam * h * 0.55;
  float d2 = cx * cx + across * across + h * h;
  float cosInc = h / sqrt(d2);
  float irr = pow(cosInc, 3.4);
  float r = length(vec2(cx, across)) / (h * 2.6);
  irr *= 1.0 - smoothstep(0.70, 1.0, r);
  // プールの矩形端で光が切れて見えないよう、UV端でもゼロへ落とす（壁の向こうへ漏らさない）
  vec2 edge = smoothstep(0.0, 0.10, vAsphaltUv) * smoothstep(1.0, 0.90, vAsphaltUv);
  irr *= edge.x * edge.y;
  // 光の下でもアスファルトの粒が残るよう、骨材で照度を変調する
  float foot = length(fwidth(vAsphaltWorld.xz)) + 1e-4;
  float microFade = 1.0 - smoothstep(0.014, 0.10, foot);
  vec4 det = texture2D(uAsphaltDetail, vAsphaltWorld.xz * 0.85);
  irr *= mix(1.0, 0.78 + 0.5 * det.r, microFade * uAsphaltDetailLevel);
  // 濡れた路面の縦の伸び: 視線と道路方向が揃うほど中心線が光る
  vec3 camDir = normalize(cameraPosition - vAsphaltWorld);
  float streak = wet * pow(1.0 - max(camDir.y, 0.0), 2.0)
    * exp(-pow(across / max(h * 0.55, 1.0), 2.0));
  irr *= 1.0 + streak * 0.8;
  // 色: 橙一色に染めず、白線の白さが残るよう少し脱色する。
  // トンネル本線は白色照明（山手トンネル）なので強く白へ寄せる
  float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum) * vec3(0.92, 0.97, 1.06), uPoolWhiten);
  // material.opacity は diffuseColor.a に入っている。従来テクスチャの
  // アルファで割って opacity だけを取り出し、解析配光と置き換える
  float baseOpacity = diffuseColor.a / max(aspPoolMapA, 1e-3);
  diffuseColor.a = clamp(baseOpacity * irr * uPoolGain, 0.0, 1.0);
}
`

/** 街灯の光だまり（MeshBasicMaterial・加算）へ解析配光を注入する */
export function injectPoolShader(vertexShader: string, fragmentShader: string): InjectResult {
  return inject(vertexShader, fragmentShader, POOL_FRAGMENT_HEADER, [
    ['#include <map_fragment>', `#include <map_fragment>
float aspPoolMapA = 1.0;
#ifdef USE_MAP
  aspPoolMapA = sampledDiffuseColor.a;
#endif
`],
    ['#include <color_fragment>', POOL_COLOR_BODY],
  ])
}

/** シェーダー文字列の静的チェック（テスト用） */
export function shaderStats(): { roadFragmentChars: number; poolFragmentChars: number; detailFetchesRoad: number } {
  return {
    roadFragmentChars: ROAD_FRAGMENT_HEADER.length + ROAD_MAP_BODY.length
      + ROAD_ROUGHNESS_BODY.length + ROAD_METALNESS_BODY.length
      + ROAD_NORMAL_BODY.length + ROAD_EMISSIVE_BODY.length,
    poolFragmentChars: POOL_FRAGMENT_HEADER.length + POOL_COLOR_BODY.length,
    detailFetchesRoad: (ROAD_MAP_BODY.match(/texture2D\(uAsphaltDetail/g) ?? []).length,
  }
}
