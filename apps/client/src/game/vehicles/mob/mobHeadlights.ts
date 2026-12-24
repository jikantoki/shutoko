/**
 * MOB のヘッドライトの路面照射（全画質）。
 *
 * SpotLight は増やさず、路面に沿わせた板を車ごとに1枚、全車まとめて描画命令1回（インスタンス描画）で重ねる。
 *  - 配光は 1枚の共有テクスチャ（左右2灯・1灯）。近くは2つの光の筋、先では1つに広がり、距離で弱まる
 *  - 板の高さは、車の前方4か所の路面の高さ（mobPath.ts の道筋）に合わせて曲げる。坂・高架でも浮かず、
 *    深度テストで高架の上下・壁の向こうへは漏れない
 *  - 車道の左右の端（4か所）で光を切る。カーブの外の空中・分離された反対側の道路・壁の外には出ない
 *  - 前の車（自分の車も）の後ろを影にする。車の下を突き抜けて先の路面が明るくなることはない
 *  - 合成はスクリーン合成（結果 = 光 + 路面 × (1 − 光)）。何台重なっても白飛びせず頭打ちになる
 *  - 点灯・消灯・距離の境目は、車ごとの明るさをなだらかに変えて切り替わりを見せない
 */
import * as THREE from 'three'
import { asphaltDetailTexture } from '../../world/asphalt/index.ts'
import type { MobPose } from './mobMotion.ts'
import type { MobSpec } from './mobSpec.ts'
import { evalPath, pathOut, pathY, type MobPath } from './mobPath.ts'

/** 1度に照らす台数の上限（近い車から。あふれたら範囲を縮める） */
export const BEAM_CAPACITY = 192
/** 照射を描く距離（m）と、消え始める割合 */
export const BEAM_RANGE = 150
/** 光の届く長さ（m）と板の半幅（m） */
export const BEAM_REACH = 32
const BEAM_HALF_W = 8
/** 路面の高さ・車道の端を取る位置（車の先端からの距離 m） */
const STATIONS = [3, 9, 18, BEAM_REACH] as const
/** 前の車を探し直す間隔（フレーム） */
const BLOCK_EVERY = 3

/** 配光（0〜1）。d = 先端からの距離、l = 横（プラス = 右）、lamp = 灯具の中心からの横位置（1灯なら 0） */
export function beamPattern(d: number, l: number, lamp: number): number {
  if (d <= 0 || d >= BEAM_REACH) return 0
  // 手前はバンパーの陰、5〜8m 先がいちばん明るく、先へ行くほど弱い
  const near = Math.min(1, Math.max(0, (d - 0.2) / 3.4))
  const along = near * near * (3 - 2 * near) / (1 + Math.pow(d / 11, 2.1))
  const end = 1 - Math.pow(d / BEAM_REACH, 3)
  // 日本の左側通行のすれ違い灯: 光軸はわずかに左（路肩側）へ寄る
  const shift = -0.022 * d
  const w = 0.32 + 0.085 * d
  const lobe = (c: number) => Math.exp(-((l - c - shift) ** 2) / (2 * w * w))
  const core = lamp > 0 ? 0.62 * (lobe(-lamp) + lobe(lamp)) : 0.8 * lobe(0)
  const ww = 1.3 + 0.17 * d
  const wide = 0.3 * Math.exp(-((l - shift) ** 2) / (2 * ww * ww))
  const side = Math.min(1, Math.max(0, (BEAM_HALF_W - Math.abs(l)) / 2.5))
  return Math.min(1, (core + wide) * along * end * side)
}

const TEX_W = 128
const TEX_H = 64
let patternTexture: THREE.DataTexture | null = null
/** 配光テクスチャ（上半分 = 左右2灯、下半分 = 1灯。暗部の段差を抑えるため平方根で入れる） */
function beamTexture(): THREE.DataTexture {
  if (patternTexture) return patternTexture
  const data = new Uint8Array(TEX_W * TEX_H * 2)
  for (let single = 0; single < 2; single++)
    for (let y = 0; y < TEX_H; y++)
      for (let x = 0; x < TEX_W; x++) {
        const d = (x / (TEX_W - 1)) * BEAM_REACH
        const l = ((y / (TEX_H - 1)) * 2 - 1) * BEAM_HALF_W
        data[(single * TEX_H + y) * TEX_W + x] = Math.round(255 * Math.sqrt(beamPattern(d, l, single ? 0 : 0.66)))
      }
  const t = new THREE.DataTexture(data, TEX_W, TEX_H * 2, THREE.RedFormat)
  t.magFilter = t.minFilter = THREE.LinearFilter
  t.colorSpace = THREE.NoColorSpace
  t.needsUpdate = true
  patternTexture = t
  return t
}

const VERT = /* glsl */ `
attribute vec4 iPos;
attribute vec4 iDir;
attribute vec4 iHeight;
attribute vec4 iLeft;
attribute vec4 iRight;
attribute vec4 iColor;
varying vec2 vBeam;
varying vec2 vEdge;
varying vec3 vLight;
varying vec2 vWorld;
varying vec3 vClip;
varying float vSingle;
float station(vec4 v, float d) {
  return d < 9.0 ? mix(v.x, v.y, (d - 3.0) / 6.0) : d < 18.0 ? mix(v.y, v.z, (d - 9.0) / 9.0) : mix(v.z, v.w, (d - 18.0) / ${(BEAM_REACH - 18).toFixed(1)});
}
void main() {
  float d = position.x * ${BEAM_REACH.toFixed(1)};
  float l = position.z * min(${BEAM_HALF_W.toFixed(1)}, 2.4 + d * 0.42);
  vec3 p = vec3(iPos.x + iDir.x * d - iDir.y * l, iPos.y + (d < 3.0 ? iHeight.x * d / 3.0 : station(iHeight, d)) + 0.05, iPos.z + iDir.y * d + iDir.x * l);
  vBeam = vec2(d, l);
  float e = max(d, 3.0);
  vEdge = vec2(station(iLeft, e), station(iRight, e));
  vLight = iColor.rgb * iPos.w;
  vClip = vec3(iDir.z, iColor.a, floor(iDir.w * 0.5));
  vSingle = mod(iDir.w, 2.0);
  // 舗装の粒は世界座標に固定する（車と一緒に動かない）。桁落ちを避けるため、整数分は車ごとに引いておく
  vWorld = p.xz * 0.37 - floor(iPos.xz * 0.37);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

const FRAG = /* glsl */ `
uniform sampler2D uPattern;
uniform sampler2D uDetail;
uniform float uGain;
uniform float uWet;
varying vec2 vBeam;
varying vec2 vEdge;
varying vec3 vLight;
varying vec2 vWorld;
varying vec3 vClip;
varying float vSingle;
void main() {
  float v = (clamp(vBeam.y / ${(BEAM_HALF_W * 2).toFixed(1)} + 0.5, 0.01, 0.99) + vSingle) * 0.5;
  float e = texture2D(uPattern, vec2(vBeam.x / ${BEAM_REACH.toFixed(1)}, v)).r;
  e *= e;
  // 車道の端で切る。先へ行くほど広い幅でぼかす（交差点で道筋が曲がる所に硬い境目を出さない）
  float soft = 0.6 + vBeam.x * 0.12;
  e *= smoothstep(-vEdge.x - 0.2, -vEdge.x - 0.2 + soft, vBeam.y) * (1.0 - smoothstep(vEdge.y + 0.2 - soft, vEdge.y + 0.2, vBeam.y));
  // 前の車の影: 前の車の後ろの面より先で、灯具から見て車体に隠れる幅だけを暗くする（車の脇を抜けた光は先へ届く）。
  // vClip = (さえぎられる距離, 相手の横位置, 1 = 経路の終わりなので全幅で切る)
  float behind = smoothstep(vClip.x - 0.8, vClip.x + 1.2, vBeam.x);
  float hid = 1.0 - smoothstep(1.0, 1.7, abs(vBeam.y * vClip.x / max(vBeam.x, 0.1) - vClip.y));
  e *= 1.0 - behind * max(hid, vClip.z);
  // 舗装の粒（街灯の光だまりと同じ詳細テクスチャ）で光にも粗さを出す
  float grain = texture2D(uDetail, vWorld).r;
  e *= mix(0.78 + 0.44 * grain, 0.62, uWet);
  vec3 c = vLight * e * uGain;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

const TINT = {
  white: [0.93, 0.97, 1.0],
  halogen: [1.0, 0.86, 0.62],
  yellow: [1.0, 0.8, 0.36],
} as const
export type BeamTint = keyof typeof TINT

export class MobHeadlights {
  readonly mesh: THREE.Mesh
  private geo = new THREE.InstancedBufferGeometry()
  private attrs: THREE.InstancedBufferAttribute[] = []
  private mat: THREE.ShaderMaterial
  private count = 0
  private range = BEAM_RANGE
  private over = false
  private frame = 0
  /** 自分の車の足元の高さ */
  private groundY = 0
  /** スロットごとの明るさ・光の止まる距離と、その持ち主の番号 */
  private level = new Float32Array(0)
  private clip = new Float32Array(0)
  private clipTo = new Float32Array(0)
  private clipLat = new Float32Array(0)
  private foundLat = 0
  private owner = new Float64Array(0)
  /** 光をさえぎる車（中心・向き・半分の長さ・半分の幅） */
  private blockers = new Float32Array(512 * 6)
  private blockN = 0
  private prevBlockN = 0
  private prevBlockers = new Float32Array(512 * 6)

  constructor() {
    const cols = 12, rows = 6
    const pos: number[] = [], idx: number[] = []
    for (let i = 0; i <= cols; i++) {
      const u = i / cols
      for (let j = 0; j <= rows; j++) pos.push(u * u * 0.45 + u * 0.55, 0, (j / rows) * 2 - 1)
    }
    for (let i = 0; i < cols; i++)
      for (let j = 0; j < rows; j++) {
        const a = i * (rows + 1) + j, b = a + rows + 1
        idx.push(a, a + 1, b, b, a + 1, b + 1)
      }
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    this.geo.setIndex(idx)
    for (const name of ['iPos', 'iDir', 'iHeight', 'iLeft', 'iRight', 'iColor']) {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(BEAM_CAPACITY * 4), 4)
      a.setUsage(THREE.DynamicDrawUsage)
      this.geo.setAttribute(name, a)
      this.attrs.push(a)
    }
    this.geo.instanceCount = 0
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uPattern: { value: beamTexture() },
        uDetail: { value: asphaltDetailTexture() },
        uGain: { value: 1 },
        uWet: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      // 坂の頂上などで裏から見えることがあるので両面
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcColorFactor,
      polygonOffset: true,
      // 街灯の光だまり（-10）と同じく、交差点の床・横断歩道（-6〜-9）より手前
      polygonOffsetFactor: -10,
      polygonOffsetUnits: -10,
    })
    this.mesh = new THREE.Mesh(this.geo, this.mat)
    this.mesh.name = 'mob-beams'
    this.mesh.renderOrder = 6
    this.mesh.visible = false
    this.mesh.onBeforeRender = (renderer, _scene, camera) => {
      // 低・中画質は画面へ直接描く（トーンマップ・sRGB 変換の後で合成される）ので、線形の描画先より弱い値で同じ見た目になる
      const direct = renderer.getRenderTarget() === null
      // 路面・水面の映り込み（路面の下から見上げるカメラ）には写さない。板を裏から見ると、路面全体が光って見えるため
      const mirrored = camera.matrixWorld.elements[13] < this.groundY - 0.3
      this.mat.uniforms.uGain.value = mirrored ? 0 : direct ? 0.46 : 0.3
      this.mat.uniformsNeedUpdate = true
    }
  }

  setWet(wet: number): void {
    this.mat.uniforms.uWet.value = Math.min(1, Math.max(0, wet)) * 0.7
  }

  begin(): void {
    this.frame++
    this.count = 0
    this.over = false
    // 前のフレームの車の並びで、光をさえぎる車を探す（1フレーム遅れは見えない）
    const t = this.prevBlockers
    this.prevBlockers = this.blockers
    this.blockers = t
    this.prevBlockN = this.blockN
    this.blockN = 0
  }

  /** 光をさえぎる車（自分の車を含む）を登録する */
  block(x: number, z: number, dx: number, dz: number, halfLen: number, halfWidth: number): void {
    if (this.blockN >= 512) return
    const o = this.blockN++ * 6
    const b = this.blockers
    b[o] = x; b[o + 1] = z; b[o + 2] = dx; b[o + 3] = dz; b[o + 4] = halfLen; b[o + 5] = halfWidth
  }

  private findClip(x: number, z: number, dx: number, dz: number): number {
    let best = BEAM_REACH + 2
    this.foundLat = 0
    const b = this.prevBlockers
    for (let i = 0; i < this.prevBlockN; i++) {
      const o = i * 6
      const rx = b[o] - x, rz = b[o + 1] - z
      const f = rx * dx + rz * dz
      if (f < 0.6 || f > BEAM_REACH + 8) continue
      const side = rz * dx - rx * dz
      // 斜め・横向きの車は、光の向きから見た前後と左右の長さで比べる
      const c = Math.abs(b[o + 2] * dx + b[o + 3] * dz), n = Math.abs(b[o + 2] * dz - b[o + 3] * dx)
      if (Math.abs(side) > c * b[o + 5] + n * b[o + 4] + 0.6) continue
      const near = Math.max(0.4, f - (c * b[o + 4] + n * b[o + 5]) * 0.94)
      if (near < best) { best = near; this.foundLat = side }
    }
    return best
  }

  /** 1台分を入れる。on はライトが点いているか、dist は自分の車からの距離 */
  add(slot: number, id: number, dt: number, on: boolean, dist: number, pose: MobPose, path: MobPath, sf: number, spec: MobSpec, tint: BeamTint, power: number): void {
    if (slot >= this.level.length) {
      const n = Math.max(256, slot + 1, this.level.length * 2)
      const g = (a: Float32Array) => { const b = new Float32Array(n); b.set(a); return b }
      this.level = g(this.level); this.clip = g(this.clip); this.clipTo = g(this.clipTo); this.clipLat = g(this.clipLat)
      const o = new Float64Array(n).fill(-1)
      o.set(this.owner)
      this.owner = o
    }
    const fade = Math.min(1, Math.max(0, (this.range - dist) / (this.range * 0.25)))
    const target = on ? 1 : 0
    const fresh = this.owner[slot] !== id
    if (fresh) {
      this.owner[slot] = id
      this.level[slot] = 0
    }
    const step = dt / 0.45
    const d = target - this.level[slot]
    this.level[slot] += Math.max(-step, Math.min(step, d))
    const level = this.level[slot] * fade * power
    if (level <= 0.002) return
    if (this.count >= BEAM_CAPACITY) { this.over = true; return }
    const half = spec.length / 2
    const x = pose.x + pose.dx * half, z = pose.z + pose.dz * half
    if (fresh || (this.frame + slot) % BLOCK_EVERY === 0) {
      this.clipTo[slot] = this.findClip(x, z, pose.dx, pose.dz)
      this.clipLat[slot] = this.foundLat
    }
    if (fresh) this.clip[slot] = this.clipTo[slot]
    else this.clip[slot] += (this.clipTo[slot] - this.clip[slot]) * (1 - Math.exp(-dt / 0.05))
    const i = this.count++ * 4
    const [aPos, aDir, aH, aL, aR, aC] = this.attrs
    const s = sf + spec.frontOverhang
    const y = pose.y + pose.grade * half
    const P = aPos.array as Float32Array, D = aDir.array as Float32Array, H = aH.array as Float32Array
    const L = aL.array as Float32Array, R = aR.array as Float32Array, C = aC.array as Float32Array
    P[i] = x; P[i + 1] = y; P[i + 2] = z; P[i + 3] = level
    D[i] = pose.dx; D[i + 1] = pose.dz
    const end = Math.max(0.5, path.end - s + 1)
    D[i + 2] = Math.min(this.clip[slot], end)
    // 1 の位 = 1灯か、2 の位 = 経路の終わりで切るか
    D[i + 3] = (spec.track > 0 ? 0 : 1) + (end < this.clip[slot] ? 2 : 0)
    for (let k = 0; k < 4; k++) {
      const d1 = STATIONS[k]
      evalPath(path, s + d1)
      H[i + k] = pathY(path, s + d1) - y
      // 光の軸が道筋から右へどれだけ外れているか
      const w = -(x + pose.dx * d1 - pathOut.x) * pathOut.dz + (z + pose.dz * d1 - pathOut.z) * pathOut.dx
      const j = Math.min(path.left.length - 1, Math.max(0, Math.round(s + d1 - path.s0)))
      L[i + k] = path.left[j] + w
      R[i + k] = path.right[j] - w
    }
    const c = TINT[tint]
    C[i] = c[0]; C[i + 1] = c[1]; C[i + 2] = c[2]; C[i + 3] = this.clipLat[slot]
  }

  /** このフレームの分を確定する（cx・cz は自分の車の位置） */
  finish(cx: number, cy: number, cz: number, dt: number): void {
    // 台数があふれたら、遠い車から消えるように照らす範囲をゆっくり縮める（空いたらゆっくり戻す）
    const want = this.over ? 40 : this.count > BEAM_CAPACITY * 0.85 ? this.range : BEAM_RANGE
    this.range += (want - this.range) * (1 - Math.exp(-dt / (this.over ? 0.5 : 3)))
    this.groundY = cy
    this.geo.instanceCount = this.count
    this.mesh.visible = this.count > 0
    if (this.count === 0) return
    this.geo.boundingSphere!.center.set(cx, cy, cz)
    this.geo.boundingSphere!.radius = BEAM_RANGE + BEAM_REACH + 10
    for (const a of this.attrs) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, this.count * 4)
      a.needsUpdate = true
    }
  }

  get beamCount(): number {
    return this.count
  }

  dispose(): void {
    this.geo.dispose()
    this.mat.dispose()
  }
}
