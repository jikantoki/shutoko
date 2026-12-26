/**
 * 面ごとの明度抽選（K7）の three.js 接続。
 *
 * RoadBuilder の既存共有マテリアル（壁・鋼桁・遮音壁・金属パネル）へ
 * onBeforeCompile でシェーダーを差し込むだけです。新規マテリアル・
 * テクスチャ・描画命令は増えません。純粋計算と定数の正は
 * faceVariation.ts で、ここはその定数を GLSL へ埋め込みます。
 *
 * 画質ゲートは G4 路面デカールと同じ状態を共有します:
 * asphalt/asphaltMaterial.ts の setRoadDecalQuality（段階）と
 * setAsphaltQuality（低画質で一時停止）から setFaceVariationQuality /
 * setFaceVariationSuspended が呼ばれます。低画質では強さ0で、
 * シェーダー内の分岐で従来表示と完全一致します。
 *
 * hero PBR（assets/heroPbr.ts）は壁マテリアルへ後から重なることが
 * あります。hero 側が既存の onBeforeCompile を包み、キャッシュキーへ
 * 既存キーを合成するため、K7 の注入とプログラムキャッシュの区別は
 * 両立します（合成しないと、K7 付き壁と K7 無しガードレールで
 * プログラムを取り違える恐れがありました）。
 */
import * as THREE from 'three'
import {
  FACE_OUTLIER_SHARE, FACE_PARAMS, FACE_QUALITY, FACE_SECTION_M, FACE_SIDE_CELL_M,
  type FaceKind, type FaceQualityLevel,
} from './faceVariation.ts'

/** 全対象マテリアルで共有する強さ（1回更新すれば全部に効く） */
const sharedStrength = { value: FACE_QUALITY[1] }

const state: { level: FaceQualityLevel; suspended: boolean } = {
  level: 1,
  suspended: false,
}

function applyStrength(): void {
  sharedStrength.value = state.suspended ? 0 : FACE_QUALITY[state.level]
}

/** 画質段階（0=低・無効、1=中、2=高、3=最高）。G4 デカールと連動 */
export function setFaceVariationQuality(level: FaceQualityLevel): void {
  state.level = level
  applyStrength()
}

/** 低画質（lite）で一時停止し、解除で元の段階へ戻す */
export function setFaceVariationSuspended(suspended: boolean): void {
  state.suspended = suspended
  applyStrength()
}

/** 現在の状態（デバッグ・テスト用） */
export function faceVariationState(): {
  level: FaceQualityLevel; suspended: boolean; strength: number
} {
  return { level: state.level, suspended: state.suspended, strength: sharedStrength.value }
}

/** GLSL へ埋め込む数値（小数点を必ず付ける） */
const gf = (n: number): string => n.toFixed(4)

const VERTEX_HEADER = /* glsl */ `
varying vec3 vFaceWorld;
varying vec3 vFaceNormalW;
varying vec2 vFaceUv;
`

const VERTEX_BODY = /* glsl */ `
#include <begin_vertex>
{
  vec4 faceWp = vec4(transformed, 1.0);
  vec3 faceN = normal;
  #ifdef USE_INSTANCING
    faceWp = instanceMatrix * faceWp;
    faceN = mat3(instanceMatrix) * faceN;
  #endif
  vFaceWorld = (modelMatrix * faceWp).xyz;
  vFaceNormalW = mat3(modelMatrix) * faceN;
  vFaceUv = uv;
}
`

const FRAGMENT_HEADER = /* glsl */ `
uniform float uFaceVariationStrength;
uniform vec4 uFaceParams; // x:パネル/UV1周 y:明度振幅 z:外れ値振幅 w:色味振幅
uniform float uFacePanelLenM;
uniform float uFaceSeed;
uniform float uFaceHorizontalUseV;
varying vec3 vFaceWorld;
varying vec3 vFaceNormalW;
varying vec2 vFaceUv;

// faceVariation.ts の faceHash01 と同じ整数ハッシュ（CPU/GPU で一致）
float k7Hash(int panel, int sectionX, int sectionZ, int sideCell, int seed) {
  uint h = uint(panel) * 374761393u ^ uint(sectionX) * 668265263u
    ^ uint(sectionZ) * 2246822519u ^ uint(sideCell) * 3266489917u
    ^ uint(seed) * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return float(h ^ (h >> 16u)) * (1.0 / 4294967296.0);
}
`

const MAP_BODY = /* glsl */ `
#include <map_fragment>
if (uFaceVariationStrength > 0.003) {
  // 遠方では footprint がパネル長に近づくほど平均へ戻す（モザイク防止）
  float k7Foot = length(vec2(length(dFdx(vFaceWorld)), length(dFdy(vFaceWorld))));
  float k7Fade = (1.0 - smoothstep(uFacePanelLenM * 0.10, uFacePanelLenM * 0.40, k7Foot))
    * uFaceVariationStrength;
  if (k7Fade > 0.003) {
    vec3 k7N = normalize(vFaceNormalW);
    // パネル番号は UV の距離座標から（境界が継ぎ目・支柱間隔に一致する）。
    // 壁の水平面（床版裏）だけ v が距離方向
    float k7Coord = (uFaceHorizontalUseV > 0.5 && abs(k7N.y) > 0.7) ? vFaceUv.y : vFaceUv.x;
    int k7Panel = int(floor(k7Coord * uFaceParams.x));
    ivec2 k7Section = ivec2(floor(vFaceWorld.xz / ${gf(FACE_SECTION_M)}));
    // 面の側: 法線を半球へ正準化した符号付き距離（両側の壁で抽選を分ける）
    int k7Side = 0;
    vec2 k7Nh = k7N.xz;
    float k7NhLen = length(k7Nh);
    if (k7NhLen > 0.1) {
      k7Nh /= k7NhLen;
      if (k7Nh.x < 0.0 || (k7Nh.x == 0.0 && k7Nh.y < 0.0)) k7Nh = -k7Nh;
      k7Side = int(floor(dot(vFaceWorld.xz, k7Nh) / ${gf(FACE_SIDE_CELL_M)}));
    }
    int k7Seed = int(uFaceSeed);
    float k7H1 = k7Hash(k7Panel, k7Section.x, k7Section.y, k7Side, k7Seed);
    float k7H2 = k7Hash(k7Panel, k7Section.x, k7Section.y, k7Side, k7Seed + 101);
    float k7H3 = k7Hash(k7Panel, k7Section.x, k7Section.y, k7Side, k7Seed + 202);
    float k7H4 = k7Hash(k7Panel, k7Section.x, k7Section.y, k7Side, k7Seed + 303);
    float k7H5 = k7Hash(k7Panel, k7Section.x, k7Section.y, k7Side, k7Seed + 404);
    float k7H6 = k7Hash(k7Panel, k7Section.x, k7Section.y, k7Side, k7Seed + 505);
    float k7Bright = 1.0 + ((k7H1 + k7H2) * 0.5 - 0.5) * 2.0 * uFaceParams.y;
    if (k7H3 < ${gf(FACE_OUTLIER_SHARE)}) {
      k7Bright += (k7H4 < 0.5 ? -1.0 : 1.0) * uFaceParams.z * (0.5 + 0.5 * k7H5);
    }
    float k7Warm = (k7H6 - 0.5) * 2.0 * uFaceParams.w;
    vec3 k7Mul = k7Bright * vec3(1.0 + k7Warm, 1.0 + k7Warm * 0.35, 1.0 - k7Warm);
    diffuseColor.rgb *= mix(vec3(1.0), k7Mul, k7Fade);
  }
}
`

const enhanced = new WeakSet<THREE.Material>()
let warned = false

/**
 * 既存共有マテリアルへ面ごとの明度抽選を付ける（同じマテリアルへの
 * 二重適用はしない）。注入アンカーが無ければ従来表示のままにします。
 */
export function enhanceFaceVariationMaterial(
  mat: THREE.MeshStandardMaterial, kind: FaceKind,
): void {
  if (enhanced.has(mat)) return
  enhanced.add(mat)
  const p = FACE_PARAMS[kind]
  const params = new THREE.Vector4(4 / p.panelLenM, p.amp, p.outlierAmp, p.tintAmp)
  const prev = mat.onBeforeCompile
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer)
    if (!shader.vertexShader.includes('#include <begin_vertex>')
      || !shader.fragmentShader.includes('#include <map_fragment>')) {
      if (!warned) {
        warned = true
        console.warn('[face-variation] shader injection skipped: anchor missing')
      }
      return
    }
    shader.vertexShader = VERTEX_HEADER
      + shader.vertexShader.replace('#include <begin_vertex>', VERTEX_BODY)
    shader.fragmentShader = FRAGMENT_HEADER
      + shader.fragmentShader.replace('#include <map_fragment>', MAP_BODY)
    Object.assign(shader.uniforms, {
      uFaceVariationStrength: sharedStrength,
      uFaceParams: { value: params },
      uFacePanelLenM: { value: p.panelLenM },
      uFaceSeed: { value: p.seed },
      uFaceHorizontalUseV: { value: p.horizontalUseV ? 1 : 0 },
    })
  }
  const prevKey = mat.customProgramCacheKey
  mat.customProgramCacheKey = () => `k7-face-${kind}|${prevKey.call(mat)}`
}

/** シェーダー文字列の静的チェック（テスト用） */
export function faceVariationShaderStats(): { fragmentChars: number; hashCalls: number } {
  return {
    fragmentChars: FRAGMENT_HEADER.length + MAP_BODY.length,
    hashCalls: (MAP_BODY.match(/k7Hash\(/g) ?? []).length,
  }
}
