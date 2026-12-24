/**
 * 海・川・運河・池の水面。
 * 形は tools/osm/extract_water.py が OpenStreetMap から作り、2km四方の
 * タイルへ切り分けた水面ポリゴン（島や中州は穴になっている）を三角分割して描く。
 * エリア拡大に備え全域一括読み込みはせず、プレイヤー近傍のタイルだけを
 * 遅延読み込みして常駐させ、離れたタイルは捨てる（2026-12-23 方針。
 * 従来は全域一括の三角分割で約6〜7秒固まっていた）。
 * 水面の高さは標高データ作成時にポリゴンごとに決まる（海は海抜0.1m、
 * 皇居のお堀など高い場所の水はその場所の高さ）。橋や高架は水面の上に来る。
 *
 * 見た目は Unity / Unreal の水に寄せた構成（2026-12-17、万世橋・中央大橋の
 * スクリーンショットで「均一な青い面に波紋テクスチャの繰り返し」と指摘）:
 * - 法線はスケール・向き・流速の違う3枚重ね＋微細波で、繰り返し模様を隠す。
 *   遠くでは法線を寝かせてエイリアシングのきらめきを防ぐ
 * - フレネル（F0=0.02）で、浅い角度では空・対岸を映し、真上からは水の色が見える
 * - 空の映り込みは空シェーダーと同じ色（天頂・地平線・夕焼け・街明かり）を
 *   解析的に計算するので、太陽の位置・時刻・天気と常に対になる
 * - 太陽・月のきらめき（グリッター）を反射方向のローブで足す
 * - 高・最高画質では平面反射（WaterReflection.ts）で対岸のビル・橋・車も映す
 * - 岸際は輪に沿った泡帯（buildShoreRibbon）で、波打ち際の泡と境界のぼかしを出す
 * - 水の色は深い色と浅い色の大規模なまだらで、運河の緑がかった濁りを出す
 * 影（橋の下の暗さ）は標準マテリアルのまま受けるため、onBeforeCompile で
 * 法線と反射だけを差し替える。画質段階は waterShader.ts の WaterTier。
 */
import * as THREE from 'three'
import { waterNormalTexture } from './textures.ts'
import {
  loadWaterLegacy,
  loadWaterManifest,
  loadWaterTile,
  waterTilesInRadius,
  type WaterData,
  type WaterManifest,
} from './waterData.ts'
import {
  buildShoreRibbon,
  buildWaterEdgeGrid,
  clampWaterTier,
  ringSignedArea,
  waterCalmFactor,
  waterNearGrid,
  type WaterTier,
} from './waterShader.ts'
import type { SkyState } from './DayNight.ts'

/** 水の色（昼・夜・夕焼け）。深い色と、浅瀬・濁りの色 */
const DAY_DEEP = new THREE.Color(0x0a2e42)
const DAY_SHALLOW = new THREE.Color(0x1d5a52)
const NIGHT_DEEP = new THREE.Color(0x06141f)
const NIGHT_SHALLOW = new THREE.Color(0x0d2a2c)
const SUNSET_DEEP = new THREE.Color(0x1c2c40)
const SUNSET_SHALLOW = new THREE.Color(0x2c4a4a)
/** 雨の日の水（空の灰色を映して彩度が落ちる） */
const RAIN_DEEP = new THREE.Color(0x1a242c)
const RAIN_SHALLOW = new THREE.Color(0x2a3a3a)
/** ブルーアワーの水（空の深い青を映す） */
const BLUEHOUR_DEEP = new THREE.Color(0x10233c)
const BLUEHOUR_SHALLOW = new THREE.Color(0x1c3a44)

const WATER_PARS = /* glsl */ `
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
  uniform sampler2D uPlanarTexW;
  uniform mat4 uPlanarMatrixW;
  uniform float uPlanarStrengthW;
  varying vec3 vWaterWorld;
  varying float vWaterCalm;

  float waterHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float waterNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(waterHash(i), waterHash(i + vec2(1.0, 0.0)), u.x),
               mix(waterHash(i + vec2(0.0, 1.0)), waterHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  // 微細波の勾配（向きの違う細かい波の重ね合わせ。太陽のきらめきの粒になる）
  vec2 waterMicroGrad(vec2 p, float t) {
    vec2 g = vec2(0.0);
    g += vec2(0.83, 0.55) * cos(dot(p, vec2(0.83, 0.55)) * 2.4 + t * 2.6) * 0.16;
    g += vec2(-0.45, 0.89) * cos(dot(p, vec2(-0.45, 0.89)) * 3.7 - t * 3.4) * 0.11;
    g += vec2(0.97, -0.24) * cos(dot(p, vec2(0.97, -0.24)) * 6.1 + t * 4.7) * 0.06;
    return g;
  }
  // 空シェーダー（Environment.ts）と同じ色の空を、反射方向で引く
  vec3 waterSkyColor(vec3 dir) {
    float h = clamp(dir.y, 0.0, 1.0);
    vec3 c = mix(uHorizonW, uZenithW, pow(h, 0.5));
    vec2 az = normalize(dir.xz + vec2(1e-5));
    vec2 sunAz = normalize(uSunDirW.xz + vec2(1e-5));
    float towardSun = max(dot(az, sunAz), 0.0);
    // 夕焼け（太陽側の地平線が焼ける）と夜の街明かり
    c += vec3(0.55, 0.20, 0.05) * exp(-h * 7.0) * pow(towardSun, 3.0) * uSunsetW * (1.0 - uCloudW * 0.75);
    c += vec3(0.22, 0.10, 0.16) * exp(-h * 3.2) * uSunsetW * (1.0 - uCloudW * 0.6);
    // ブルーアワーの残照も水面に映る
    c += vec3(0.3, 0.13, 0.08) * exp(-h * 7.0) * pow(towardSun, 2.0)
      * uTwilightW * (1.0 - uCloudW * 0.7);
    c += vec3(0.20, 0.09, 0.035) * exp(-h * 9.0) * uNightW * (1.0 + 0.7 * uCloudW);
    // 夜の街明かりの縦筋: 平面反射のない低・中画質でも、対岸の街灯列が
    // 水面に伸びる夜景の要を解析計算で出す。方位角の帯に、円周上で連続な
    // ノイズ（az そのものを座標にする）を重ねて規則性を消し、地平線際に
    // 限定して上限を弱く保つ（法線で反射方向が揺れるため自然にきらめく。
    // 高・最高では平面反射がこの上に重なる）
    float azAngle = atan(az.y, az.x);
    float streak = 0.5 + 0.5 * sin(azAngle * 23.0 + sin(azAngle * 7.0) * 2.1);
    streak *= 0.5 + 0.5 * sin(azAngle * 41.0 - 1.7 + sin(azAngle * 13.0) * 1.3);
    float streakNoise = waterNoise(az * 5.3 + vec2(0.0, h * 1.5));
    streak *= 0.45 + 0.85 * streakNoise;
    // 暖色（ナトリウム灯）と冷白色（LED・窓明かり）の混ざりも方位で変える
    vec3 streakCol = mix(vec3(0.3, 0.17, 0.06), vec3(0.16, 0.2, 0.3),
      waterNoise(az * 3.1 + 9.0) * 0.7);
    c += streakCol * pow(streak, 3.0) * exp(-h * 11.0)
      * uNightW * (1.0 - uCloudW * 0.55) * 0.2;
    c += vec3(0.1, 0.14, 0.22) * pow(1.0 - streak, 4.0) * exp(-h * 13.0)
      * uNightW * (1.0 - uCloudW * 0.55) * 0.1;
    // 曇りでは空全体が地平線の灰色に寄る
    c = mix(c, uHorizonW, uCloudW * 0.4);
    return c;
  }
`

function buildGeometry(data: WaterData): THREE.BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const calm: number[] = []
  const indices: number[] = []

  const ring = (flat: number[]): THREE.Vector2[] => {
    const pts: THREE.Vector2[] = []
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const v = new THREE.Vector2(flat[i], flat[i + 1])
      if (pts.length === 0 || !pts[pts.length - 1].equals(v)) pts.push(v)
    }
    return pts
  }
  const ringArea = (pts: THREE.Vector2[]): number => {
    let a = 0
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const q = pts[(i + 1) % pts.length]
      a += p.x * q.y - q.x * p.y
    }
    return Math.abs(a / 2)
  }

  for (const poly of data.polygons) {
    const contour = ring(poly.outer)
    // 小さく細長い穴（桟橋など）があると三角分割が壊れるので除く
    const holes = poly.holes.map(ring).filter((h) => h.length >= 3 && ringArea(h) >= 500)
    if (contour.length < 3) continue
    // triangulateShape は外側が時計回り・穴が反時計回りの前提（逆だと穴が埋まる）
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    for (const hole of holes) if (THREE.ShapeUtils.isClockWise(hole)) hole.reverse()
    const verts = [...contour, ...holes.flat()]
    const base = positions.length / 3
    const y = poly.y ?? 0.1
    const calmFactor = waterCalmFactor(poly.area ?? Math.abs(ringSignedArea(poly.outer)), y)
    for (const v of verts) {
      positions.push(v.x, y, v.y)
      normals.push(0, 1, 0)
      uvs.push(v.x / 28, v.y / 28)
      calm.push(calmFactor)
    }
    for (const face of THREE.ShapeUtils.triangulateShape(contour, holes)) {
      const [a, b, c] = face.map((i) => verts[i])
      // 上向き（法線が +y）になるように頂点の順をそろえる
      const crossY = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) indices.push(base + face[0], base + face[1], base + face[2])
      else indices.push(base + face[0], base + face[2], base + face[1])
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setAttribute('aCalm', new THREE.Float32BufferAttribute(calm, 1))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

export class Water {
  /** 水面本体＋岸際の泡帯 */
  readonly mesh: THREE.Group
  private material: THREE.MeshStandardMaterial
  private foamMaterial: THREE.ShaderMaterial
  private tier: WaterTier = 1
  /** 常駐タイル（キー -> メッシュ群と近傍判定グリッド） */
  private tiles = new Map<string, { group: THREE.Group; edgeGrid: Set<string> }>()
  /** 取得中・構築待ちのタイルキー（旧形式の全域分は '__legacy'） */
  private pending = new Set<string>()
  private buildQueue: { key: string; data: WaterData }[] = []
  /** 取得・構築に失敗したタイルの再試行時刻（毎フレーム叩かない） */
  private failedTiles = new Map<string, number>()
  private disposed = false
  private tileSet: ReadonlySet<string>
  private lastFocus: { x: number; z: number; radius: number } | null = null
  /** 水面シェーダーと泡帯で共有する uniform（同じオブジェクトを両方に渡す） */
  private uniforms = {
    uWaterTime: { value: 0 },
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uMoonDirW: { value: new THREE.Vector3(0, 1, 0) },
    uZenithW: { value: new THREE.Color() },
    uHorizonW: { value: new THREE.Color() },
    uSunColorW: { value: new THREE.Color() },
    uDeepColorW: { value: NIGHT_DEEP.clone() },
    uShallowColorW: { value: NIGHT_SHALLOW.clone() },
    uDayW: { value: 0 },
    uNightW: { value: 1 },
    uSunsetW: { value: 0 },
    uTwilightW: { value: 0 },
    uCloudW: { value: 0 },
    uRainW: { value: 0 },
    uMoonW: { value: 0 },
    uReflectStrengthW: { value: 1 },
    uPlanarTexW: { value: null as THREE.Texture | null },
    uPlanarMatrixW: { value: new THREE.Matrix4() },
    uPlanarStrengthW: { value: 0 },
  }

  private constructor(
    private baseUrl: string,
    private manifest: WaterManifest | null,
    legacyData: WaterData | null,
  ) {
    this.tileSet = new Set(manifest?.tiles ?? [])
    this.mesh = new THREE.Group()
    const uniforms = this.uniforms
    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      // つるつるに近い面。映り込みの主役は下の解析反射＋平面反射で、
      // 環境マップは夜の街明かりの補助として弱く残す
      roughness: 0.12,
      metalness: 0,
      normalMap: waterNormalTexture(),
      normalScale: new THREE.Vector2(1, 1),
      envMapIntensity: 0.35,
      // 地形と近いので、遠くでちらつかないように手前に寄せる
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      // 掘割（地面に開いた穴）の部分では水面も描かない（地面と同じステンシル）
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
    })
    this.material.defines = { WATER_TIER: this.tier }
    this.material.customProgramCacheKey = () => `water-${this.tier}`
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute float aCalm;
           varying vec3 vWaterWorld;
           varying float vWaterCalm;`,
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vWaterWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vWaterCalm = aCalm;`,
        )
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${WATER_PARS}`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float waterViewDist = length(vViewPosition);
           vec3 waterWorldNormal = vec3(0.0, 1.0, 0.0);
           {
             // 深い色と浅い・濁った色の大規模なまだら（運河の緑がかった水）
             // patch は GLSL の予約語（テッセレーション）なので変数名に使えない
             float bodyPatch = waterNoise(vWaterWorld.xz / 170.0 + uWaterTime * 0.0015);
             float bodyPatch2 = waterNoise(vWaterWorld.xz / 43.0 - uWaterTime * 0.003);
             // 流れの筋: 流向に引き伸ばしたノイズがゆっくり移動し、
             // 川・運河の水が止まって見えないようにする（海では弱める）
             vec2 flowUv = vec2(
               dot(vWaterWorld.xz, vec2(0.82, 0.57)) / 90.0 - uWaterTime * 0.004,
               dot(vWaterWorld.xz, vec2(-0.57, 0.82)) / 16.0);
             float currentStreak = (waterNoise(flowUv) - 0.5) * 2.0 * (0.35 + 0.65 * vWaterCalm);
             // 混ぜ具合の決め方は natureMath.waterBodyMix と同じ式
             vec3 body = mix(uDeepColorW, uShallowColorW,
               clamp(bodyPatch * 0.42 + bodyPatch2 * 0.18 + vWaterCalm * 0.34
                 + currentStreak * 0.07, 0.0, 1.0));
             // 水中の散乱ぶんだけ拡散光を受ける（面全体が太陽で明るくならないように）
             diffuseColor.rgb = body * 0.42;
           }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           // 遠く・雨・曇りでは映り込みが散って粗く見える。夕方は鏡に近づく
           roughnessFactor = clamp(
             roughnessFactor + 0.10 * uCloudW + 0.08 * uRainW - 0.03 * uSunsetW
               + 0.10 * smoothstep(300.0, 2200.0, waterViewDist),
             0.05, 0.6);`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `{
             vec2 wp = vWaterWorld.xz;
             float t = uWaterTime;
             // 池・お堀は穏やかに、海・川は波立たせる。雨粒で細かく波立つ
             float waveAmp = mix(1.0, 0.32, vWaterCalm) * (1.0 + 0.65 * uRainW);
             // 遠くでは細かい法線を寝かせる（繰り返し模様とエイリアシングのきらめき防止）
             float fadeNear = exp(-waterViewDist / 620.0);
             float fadeFar = exp(-waterViewDist / 2600.0);
             vec2 flow = vec2(0.82, 0.57);
             vec3 n1 = texture2D(normalMap, wp / 34.0 + flow * t * 0.0075).xyz * 2.0 - 1.0;
             vec3 n2 = texture2D(normalMap, mat2(0.8, -0.6, 0.6, 0.8) * wp / 13.0 - flow * t * 0.0125 + 0.37).xyz * 2.0 - 1.0;
             vec2 grad = n1.xy * 0.5 + n2.xy * 0.72;
             #if WATER_TIER >= 1
               vec3 n3 = texture2D(normalMap, mat2(0.28, 0.96, -0.96, 0.28) * wp / 5.2 + vec2(-0.31, 0.95) * t * 0.02 + 0.71).xyz * 2.0 - 1.0;
               grad += n3.xy * (0.5 * fadeNear + 0.1);
             #endif
             #if WATER_TIER >= 2
               grad += waterMicroGrad(wp, t) * 0.55 * fadeNear;
             #endif
             // 大きいうねり（東京湾の波長20〜40m級）。穏やかな池・お堀では消す。
             // 法線だけを傾けるので水面の高さや岸との位置関係は変わらない
             float swellAmp = (1.0 - vWaterCalm) * (0.35 + 0.65 * fadeFar);
             grad += vec2(0.82, 0.57)
               * cos(dot(wp, vec2(0.82, 0.57)) * 0.21 + t * 0.85) * 0.085 * swellAmp;
             grad += vec2(-0.57, 0.82)
               * cos(dot(wp, vec2(-0.57, 0.82)) * 0.13 - t * 0.62) * 0.055 * swellAmp;
             #if WATER_TIER >= 1
               // 雨粒の波紋（セルごとのリング）。雨のときだけ、近くでだけ効かせる
               if (uRainW > 0.03) {
                 vec2 rainCellP = wp * 1.9;
                 vec2 rainCellId = floor(rainCellP);
                 float rainH = waterHash(rainCellId);
                 vec2 rainC = rainCellId + 0.5
                   + (vec2(rainH, fract(rainH * 7.31)) - 0.5) * 0.6;
                 vec2 rainD = rainCellP - rainC;
                 float rainR = fract(t * (0.5 + rainH * 0.35) + rainH * 3.7);
                 float rainRing = smoothstep(0.06, 0.0, abs(length(rainD) - rainR * 0.46))
                   * (1.0 - rainR);
                 grad += normalize(rainD + vec2(1e-4)) * rainRing
                   * 0.16 * uRainW * fadeNear;
               }
             #endif
             grad *= waveAmp * (0.3 + 0.7 * fadeFar);
             vec3 mapN = normalize(vec3(grad, 1.0));
             normal = normalize(tbn * mapN);
             waterWorldNormal = transformNormalByInverseViewMatrix(normal, viewMatrix);
           }`,
        )
        .replace(
          '#include <opaque_fragment>',
          `{
             vec3 viewDirW = normalize(cameraPosition - vWaterWorld);
             float cosT = clamp(dot(viewDirW, waterWorldNormal), 0.0, 1.0);
             // フレネル: 浅い角度ではほぼ鏡、真上からは水の色
             float fres = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
             vec3 reflDir = reflect(-viewDirW, waterWorldNormal);
             reflDir.y = max(reflDir.y, 0.015);
             reflDir = normalize(reflDir);
             vec3 refl = waterSkyColor(reflDir);
             // 太陽・月のきらめき（反射方向の鋭いローブ＋広いにじみ）。
             // 芯の上限を下げて裾を広げ、白飛びで対岸の標識・信号が潰れないようにする
             // 遠くでは波の細部が潰れるので、きらめきの芯を広げて裾へ移し、
             // 遠距離のちらつきを抑える（指数の決め方は natureMath.glitterExponent）
             float glitterFade = smoothstep(250.0, 2400.0, waterViewDist);
             float sunAmt = max(dot(reflDir, uSunDirW), 0.0);
             refl += uSunColorW * (pow(sunAmt, 720.0 * (1.0 - 0.72 * glitterFade)) * 1.6
               + pow(sunAmt, 90.0) * (0.28 + 0.1 * glitterFade));
             float moonAmt = max(dot(reflDir, uMoonDirW), 0.0);
             refl += vec3(0.55, 0.62, 0.8) * uMoonW
               * (pow(moonAmt, 520.0 * (1.0 - 0.72 * glitterFade)) * 0.9
                 + pow(moonAmt, 70.0) * 0.08);
             #if WATER_TIER >= 2
               // 平面反射（対岸のビル・橋・車）。海・大きな川の高さの水面だけに貼る
               if (uPlanarStrengthW > 0.001 && abs(vWaterWorld.y - 0.1) < 0.35) {
                 vec4 proj = uPlanarMatrixW * vec4(vWaterWorld, 1.0);
                 if (proj.w > 0.0) {
                   // 穏やかな水ほど映り込みの歪みを小さくする
                   vec2 puv = proj.xy / proj.w
                     + waterWorldNormal.xz * (0.05 * clamp(55.0 / max(waterViewDist, 18.0), 0.22, 1.5))
                       * (1.15 - 0.65 * vWaterCalm);
                   vec4 pc = texture2D(uPlanarTexW, clamp(puv, 0.001, 0.999));
                   #if WATER_TIER >= 3
                     // 縦方向ににじませて、映り込みが水面で縦に伸びる感じにする
                     pc = pc * 0.5
                       + texture2D(uPlanarTexW, clamp(puv + vec2(0.0, 0.007), 0.001, 0.999)) * 0.25
                       + texture2D(uPlanarTexW, clamp(puv - vec2(0.0, 0.007), 0.001, 0.999)) * 0.25;
                   #endif
                   float edge = smoothstep(0.0, 0.05, puv.x) * (1.0 - smoothstep(0.95, 1.0, puv.x))
                     * smoothstep(0.0, 0.05, puv.y) * (1.0 - smoothstep(0.95, 1.0, puv.y));
                   float distFade = 1.0 - smoothstep(650.0, 1500.0, waterViewDist);
                   float pa = clamp(pc.a * edge * distFade * uPlanarStrengthW, 0.0, 1.0);
                   refl = mix(refl, pc.rgb, pa);
                 }
               }
             #endif
             float reflWeight = clamp(fres * 1.18 + 0.035, 0.0, 0.96) * uReflectStrengthW;
             outgoingLight = mix(outgoingLight, refl, reflWeight);
             // 波の向こう側から透ける光（太陽に向かって見たときの浅い色）
             vec2 sunAz = normalize(uSunDirW.xz + vec2(1e-5));
             float sss = pow(max(dot(normalize(viewDirW.xz + vec2(1e-5)), -sunAz), 0.0), 3.0)
               * uDayW * (1.0 - uCloudW);
             outgoingLight += uShallowColorW * sss * 0.10 * (1.0 - fres);
           }
           #include <opaque_fragment>`,
        )
    }

    this.foamMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
      uniforms: {
        fogColor: { value: new THREE.Color() },
        fogDensity: { value: 0 },
        uWaterTime: uniforms.uWaterTime,
        uDayW: uniforms.uDayW,
        uNightW: uniforms.uNightW,
        uSunsetW: uniforms.uSunsetW,
        uTwilightW: uniforms.uTwilightW,
        uHorizonW: uniforms.uHorizonW,
        uRainW: uniforms.uRainW,
      },
      vertexShader: /* glsl */ `
        attribute float aShore;
        varying float vShore;
        varying vec3 vFoamWorld;
        varying float vFogDepth;
        void main() {
          vShore = aShore;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vFoamWorld = wp.xyz;
          vec4 mvPosition = viewMatrix * wp;
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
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
        float foamHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float foamNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(foamHash(i), foamHash(i + vec2(1.0, 0.0)), u.x),
                     mix(foamHash(i + vec2(0.0, 1.0)), foamHash(i + vec2(1.0, 1.0)), u.x), u.y);
        }
        void main() {
          float dist = length(cameraPosition - vFoamWorld);
          float n = foamNoise(vFoamWorld.xz / 1.7 + uWaterTime * 0.12);
          float n2 = foamNoise(vFoamWorld.xz / 0.55 - uWaterTime * 0.2);
          // 岸へ寄せる波の帯（時間で岸側へ移動し、ノイズで途切れる）
          float lap = sin(vShore * 13.0 - uWaterTime * 1.7 + n * 5.0) * 0.5 + 0.5;
          float edge = 1.0 - smoothstep(0.0, 0.3, vShore);
          float foam = edge * 0.6 + lap * (1.0 - vShore) * 0.4;
          foam *= smoothstep(0.32, 0.78, n * 0.65 + n2 * 0.45);
          foam *= 1.0 - smoothstep(0.7, 1.0, vShore);
          // 雨では水面が荒れて泡の輪郭が崩れるので弱める
          foam *= 1.0 - 0.4 * uRainW;
          // 遠くでは泡は見えないので消して、ちらつきを防ぐ
          foam *= 1.0 - smoothstep(420.0, 1100.0, dist);
          // 岸際の濡れた帯: 泡の外側（岸に接する所）は水で暗く湿って見える
          float wetEdge = (1.0 - smoothstep(0.0, 0.16, vShore))
            * (1.0 - smoothstep(420.0, 1100.0, dist));
          float alpha = max(clamp(foam, 0.0, 1.0) * 0.8, wetEdge * 0.32);
          if (alpha < 0.012) discard;
          vec3 foamCol = mix(vec3(0.03, 0.04, 0.05), vec3(0.72, 0.78, 0.8), uDayW)
            + uHorizonW * 0.25 + vec3(0.05, 0.03, 0.01) * uNightW
            + vec3(0.3, 0.13, 0.05) * uSunsetW + vec3(0.1, 0.08, 0.14) * uTwilightW;
          // 泡が薄い所は濡れた岸の暗色に寄せる
          foamCol = mix(vec3(0.05, 0.055, 0.05), foamCol,
            clamp(foam * 1.6, 0.0, 1.0));
          gl_FragColor = vec4(foamCol, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `,
    })
    // 旧形式（manifest 無し）では全域分を1タイルとして構築キューへ入れる。
    // 新規データでは近傍タイルだけを update で読み込む
    if (legacyData) {
      this.pending.add('__legacy')
      this.buildQueue.push({ key: '__legacy', data: legacyData })
    }
  }

  /** タイル1枚分の水面＋泡帯メッシュを作って常駐させる */
  private buildTile(key: string, data: WaterData): void {
    if (this.tiles.has(key)) return
    const group = new THREE.Group()
    const surface = new THREE.Mesh(buildGeometry(data), this.material)
    surface.renderOrder = -4
    surface.receiveShadow = true
    group.add(surface)
    // 岸際の泡帯（タイル境界の人工の切断面には張らない）
    const ribbon = buildShoreRibbon(data.polygons, 2.4, this.manifest?.cell ?? 0)
    if (ribbon.indices.length > 0) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(ribbon.positions, 3))
      geo.setAttribute('aShore', new THREE.Float32BufferAttribute(ribbon.shore, 1))
      geo.setIndex(ribbon.indices)
      geo.computeBoundingSphere()
      const foam = new THREE.Mesh(geo, this.foamMaterial)
      foam.renderOrder = -3
      group.add(foam)
    }
    this.mesh.add(group)
    this.tiles.set(key, { group, edgeGrid: buildWaterEdgeGrid(data.polygons) })
  }

  private dropTile(key: string): void {
    const tile = this.tiles.get(key)
    if (!tile) return
    this.mesh.remove(tile.group)
    tile.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose()
    })
    this.tiles.delete(key)
  }

  /**
   * プレイヤー近傍のタイルを常駐させる。中心がセル半分以上動いたときだけ
   * 必要なタイルを洗い直し、離れたタイルは捨てる。構築は1フレームの
   * 予算（約8ms）内で少しずつ行い、読み込みで固まらないようにする。
   */
  private updateTiles(focus: THREE.Vector3, viewDistance: number): void {
    // 構築キューを予算内で消化する（最低1枚は進める）
    const deadline = performance.now() + 8
    while (this.buildQueue.length > 0) {
      const item = this.buildQueue.shift()!
      this.pending.delete(item.key)
      try {
        this.buildTile(item.key, item.data)
        this.failedTiles.delete(item.key)
      } catch (e) {
        // 構築に失敗したタイルは少し待ってから取得し直す（例外を
        // update の外へ漏らすと残りのキューもそのフレームで止まる）
        console.warn(`[水面] タイル ${item.key} の構築に失敗しました。後で再試行します。`, e)
        this.failedTiles.set(item.key, Date.now() + 10_000)
      }
      if (performance.now() >= deadline) break
    }
    if (!this.manifest) return
    const cell = this.manifest.cell
    // 海の水平線が途切れないよう、視距離より広め・最低6kmを常駐させる
    const radius = Math.max(6000, viewDistance + cell)
    const last = this.lastFocus
    // 失敗タイルの再試行時刻が来ていたら、中心が動いていなくても洗い直す
    const retryDue = [...this.failedTiles.values()].some((t) => t <= Date.now())
    if (last && !retryDue && Math.hypot(focus.x - last.x, focus.z - last.z) < cell / 2 &&
        Math.abs(radius - last.radius) < 1) return
    this.lastFocus = { x: focus.x, z: focus.z, radius }
    const now = Date.now()
    const wanted = new Set(waterTilesInRadius(this.manifest, this.tileSet, focus.x, focus.z, radius))
    for (const key of wanted) {
      if (this.tiles.has(key) || this.pending.has(key)) continue
      if ((this.failedTiles.get(key) ?? 0) > now) continue
      this.pending.add(key)
      void loadWaterTile(this.baseUrl, key).then((data) => {
        if (this.disposed) {
          this.pending.delete(key)
          return
        }
        if (!data) {
          this.pending.delete(key)
          this.failedTiles.set(key, Date.now() + 10_000)
          return
        }
        this.failedTiles.delete(key)
        // 取得中に常駐範囲の外へ出ていたら構築しない（戻ったら
        // waterData のキャッシュからすぐ組み直せる）
        if (!this.inKeepRange(key)) {
          this.pending.delete(key)
          return
        }
        this.buildQueue.push({ key, data })
      })
    }
    // 常駐範囲＋1セル分より外のタイルは捨てる（境界での出入りを繰り返さない）
    const keep = new Set(
      waterTilesInRadius(this.manifest, this.tileSet, focus.x, focus.z, radius + cell),
    )
    for (const key of [...this.tiles.keys()]) {
      if (!keep.has(key)) this.dropTile(key)
    }
    // 構築待ちのまま範囲外になった分も捨てる。pending からも必ず外す
    // （外し忘れると、そのタイルは二度と取得されず水面が欠けたままになる）
    this.buildQueue = this.buildQueue.filter((item) => {
      if (keep.has(item.key)) return true
      this.pending.delete(item.key)
      return false
    })
  }

  /** タイルが現在の常駐範囲（取得半径＋1セル）に入っているか */
  private inKeepRange(key: string): boolean {
    if (!this.manifest || !this.lastFocus) return true
    const cell = this.manifest.cell
    const [tx, tz] = key.split('_').map(Number)
    const nx = Math.max(tx * cell, Math.min(this.lastFocus.x, (tx + 1) * cell))
    const nz = Math.max(tz * cell, Math.min(this.lastFocus.z, (tz + 1) * cell))
    return Math.hypot(nx - this.lastFocus.x, nz - this.lastFocus.z) <= this.lastFocus.radius + cell
  }

  /**
   * 水面データを開く。manifest（タイル形式）があればそれだけ読み、
   * タイル本体は近傍だけ遅延読み込みする。無ければ旧 water.json へ
   * フォールバックする。どちらも無ければ null（水面なしでゲームは動く）。
   */
  static async load(baseUrl: string): Promise<Water | null> {
    const manifest = await loadWaterManifest(baseUrl)
    if (manifest) return new Water(baseUrl, manifest, null)
    const legacy = await loadWaterLegacy(baseUrl)
    return legacy ? new Water(baseUrl, null, legacy) : null
  }

  /** 最終処理ダイアログ用: 取得中・構築待ちの水面タイル数 */
  get pendingWork(): number {
    return this.pending.size
  }

  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    this.disposed = true
    for (const key of [...this.tiles.keys()]) this.dropTile(key)
    this.buildQueue = []
    this.pending.clear()
    this.failedTiles.clear()
    // 法線テクスチャは textures.ts の共有キャッシュなので捨てない
    this.material.dispose()
    this.foamMaterial.dispose()
  }

  /** 画質段階（0=低〜3=最高）。変わったときだけシェーダーを作り直す */
  setTier(tier: WaterTier): void {
    const t = clampWaterTier(tier)
    if (t === this.tier) return
    this.tier = t
    this.material.defines = { WATER_TIER: t }
    this.material.needsUpdate = true
  }

  /** 平面反射の画像と行列・濃さを渡す（null / 0 で解析反射だけに戻る） */
  setPlanar(texture: THREE.Texture | null, matrix: THREE.Matrix4 | null, strength: number): void {
    this.uniforms.uPlanarTexW.value = texture
    if (matrix) this.uniforms.uPlanarMatrixW.value.copy(matrix)
    this.uniforms.uPlanarStrengthW.value = texture ? strength : 0
  }

  /** (x,z) の近くに水面があるか（平面反射を撮るかの判定） */
  nearWater(x: number, z: number, radiusM: number): boolean {
    for (const tile of this.tiles.values()) {
      if (waterNearGrid(tile.edgeGrid, x, z, radiusM)) return true
    }
    return false
  }

  update(time: number, sky: SkyState, focus?: THREE.Vector3, viewDistance = 2600): void {
    if (this.disposed) return
    if (focus) this.updateTiles(focus, viewDistance)
    else if (this.buildQueue.length > 0) this.updateTiles(new THREE.Vector3(), viewDistance)
    const u = this.uniforms
    u.uWaterTime.value = time
    u.uSunDirW.value.copy(sky.sunDir)
    u.uMoonDirW.value.copy(sky.moonDir)
    u.uZenithW.value.copy(sky.zenith)
    u.uHorizonW.value.copy(sky.horizon)
    // 太陽のきらめきは雲で弱まる（sunDisc 自体も雲で弱めてある）
    u.uSunColorW.value.copy(sky.sunDisc)
    u.uDayW.value = sky.day
    u.uNightW.value = sky.night
    u.uSunsetW.value = sky.sunset
    u.uTwilightW.value = sky.twilight
    u.uCloudW.value = sky.cloud
    u.uRainW.value = sky.rain
    u.uMoonW.value = sky.moon
    u.uDeepColorW.value
      .copy(NIGHT_DEEP)
      .lerp(DAY_DEEP, sky.day)
      .lerp(SUNSET_DEEP, sky.sunset * 0.55)
      .lerp(BLUEHOUR_DEEP, sky.twilight * 0.6)
      .lerp(RAIN_DEEP, sky.rain * 0.7)
    u.uShallowColorW.value
      .copy(NIGHT_SHALLOW)
      .lerp(DAY_SHALLOW, sky.day)
      .lerp(SUNSET_SHALLOW, sky.sunset * 0.55)
      .lerp(BLUEHOUR_SHALLOW, sky.twilight * 0.6)
      .lerp(RAIN_SHALLOW, sky.rain * 0.7)
    // 夜でも真っ黒にならないよう、色の分だけほんのり光らせる
    this.material.emissive.copy(u.uDeepColorW.value).multiplyScalar(0.1)
    this.material.emissive.r += 0.05 * sky.sunset + 0.015 * sky.night
    this.material.emissive.g += 0.02 * sky.sunset + 0.008 * sky.night
    this.material.envMapIntensity = 0.35 - 0.15 * sky.cloud + 0.1 * sky.sunset
  }
}
