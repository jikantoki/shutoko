/**
 * 桜の花びら（舞う花びら＋地面に積もった花びら。2026-12-26 P4）。
 *
 * Weather.ts（雨粒）と同じ「カメラ周りの箱」方式だが、こちらは
 * インスタンシング＋頂点シェーダーの時間関数で全部GPU側で動かす。
 * CPUは毎フレーム uniform（時刻・中心・風の位相・開花度・明るさ）を
 * 書くだけで、花びら1枚ごとの計算はしない。
 *
 * - 舞う花びら: 小さい四角形をインスタンス描画（1描画命令）。
 *   落下・横揺れ・風の流れ・回転（はためき）はすべて種（seed）と
 *   時刻の関数。箱の外へ出たら反対側へ回り込む（mod）ので、
 *   車が動いても箱がついてくる。
 * - 積もった花びら: 地面に寝た四角形を同じ箱に静的に散らす（1描画命令）。
 *   実際のサクラの位置は持っていないため、8m格子のノイズで斑にして
 *   「木の下に積もっている」感じに寄せる（均一に敷かない）。
 * - 数は画質の petalParticles（低0・中1500・高6000・最高16000）が上限で、
 *   開花度に比例して instanceCount を絞る。開花期以外・上限0では
 *   ジオメトリ自体を作らず、描画命令も出ない（起動・通常時の負荷ゼロ）。
 * - ジオメトリは最初に必要になったときに上限分だけ1回作る
 *   （最大20000枚×2種。頂点は四角形4点のインスタンシング）。
 */
import * as THREE from 'three'

/** 花びらが舞う箱（中心から±、m） */
const BOX_XZ = 64
/** 落下の上限高さ（地面から、m） */
const BOX_Y = 20
/** 積もった花びらの上限（舞う分の半分まで） */
const MAX_FALLEN = 6000
/** 割り当ての上限（quality.sanitizeQuality の petalParticles 上限と合わせる） */
export const MAX_PETALS = 20000

const petalVertex = /* glsl */ `
  attribute vec4 aSeed; // xz: 箱内の位置(-0.5..0.5), y: 位相, w: 個体差
  uniform float uTime;
  uniform vec3 uCenter; // 箱の中心（x,z）と地面の高さ（y）
  uniform vec2 uWindPhase; // 風で流れた距離（箱の幅で割った余り。CPU側で丸める）
  uniform float uBoxXZ;
  uniform float uBoxY;
  varying vec2 vUv;
  varying float vShade;
  varying float vFade;

  void main() {
    vUv = uv;
    float rand = aSeed.w;
    float phase = aSeed.y;
    // 落下: 位相から周期的に下りる（速さは個体差 0.55〜1.05 m/s 程度）
    float fallSpeed = 0.55 + rand * 0.5;
    float cycle = uBoxY / fallSpeed;
    float t = mod(uTime + phase * cycle, cycle);
    float y = uBoxY - t * fallSpeed;
    // 横揺れ（舞い落ちる花びらの左右の振れ）と風の流れを箱で回り込ませる
    vec2 sway = vec2(
      sin(uTime * (0.9 + rand * 0.7) + phase * 39.0),
      cos(uTime * (0.7 + rand * 0.6) + phase * 27.0)
    ) * (0.55 + rand * 0.5);
    // ワールド固定の格子に置き、中心（車）からの相対位置を箱で回り込ませる。
    // 車が進んでも花びらが一緒に滑らず、箱の反対側へ回って前方に現れる
    vec2 offset = aSeed.xz * uBoxXZ + sway + uWindPhase - uCenter.xz;
    offset = mod(offset + uBoxXZ * 0.5, uBoxXZ) - uBoxXZ * 0.5;
    vec3 world = vec3(uCenter.x + offset.x, uCenter.y + 0.15 + y, uCenter.z + offset.y);

    // はためき: カメラ向きの面を軸回転で潰して回転らしく見せる
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float spin = uTime * (1.6 + rand * 2.2) + phase * 6.2831;
    float size = 0.055 + rand * 0.05; // 花びら 5.5〜10.5cm（少し大きめで見えるように）
    vec2 local = position.xy * size;
    world += camRight * (local.x * cos(spin)) + camUp * (local.y * (0.55 + 0.45 * sin(spin * 0.83)));
    vShade = 0.72 + 0.28 * abs(sin(spin));
    // 箱の縁とカメラ至近で薄くする（縁での出現・巨大な1枚を防ぐ）
    float edge = 1.0 - smoothstep(uBoxXZ * 0.36, uBoxXZ * 0.5, max(abs(offset.x), abs(offset.y)));
    float dist = distance(world, cameraPosition);
    vFade = edge * smoothstep(0.7, 2.2, dist) * smoothstep(0.0, 1.2, y);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`

const fallenVertex = /* glsl */ `
  attribute vec4 aSeed;
  uniform vec3 uCenter;
  uniform float uBoxXZ;
  varying vec2 vUv;
  varying float vShade;
  varying float vFade;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    vUv = uv;
    vec2 offset = mod(aSeed.xz * uBoxXZ - uCenter.xz + uBoxXZ * 0.5, uBoxXZ) - uBoxXZ * 0.5;
    vec2 worldXZ = uCenter.xz + offset;
    // 8m格子の斑（木の下だけに積もる感じ。格子はワールド固定で泳がない）
    vec2 cell = floor(worldXZ / 8.0);
    float patch = smoothstep(0.45, 0.85, hash(cell) * 0.65 + hash(cell + 7.0) * 0.35);
    float yaw = aSeed.y * 6.2831;
    float size = 0.07 + aSeed.w * 0.07;
    vec2 local = position.xy * size;
    vec2 rotated = vec2(
      local.x * cos(yaw) - local.y * sin(yaw),
      local.x * sin(yaw) + local.y * cos(yaw)
    );
    vec3 world = vec3(worldXZ.x + rotated.x, uCenter.y + 0.03 + aSeed.w * 0.02, worldXZ.y + rotated.y);
    vShade = 0.8 + aSeed.w * 0.2;
    float edge = 1.0 - smoothstep(uBoxXZ * 0.36, uBoxXZ * 0.5, max(abs(offset.x), abs(offset.y)));
    vFade = edge * patch;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`

const petalFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying float vShade;
  varying float vFade;

  void main() {
    // 花びらの形: 先が少し欠けた楕円（uv中心からの距離で切る）
    vec2 p = vUv - 0.5;
    p.x *= 1.35;
    float d = length(p) + smoothstep(0.18, 0.5, vUv.y) * 0.08;
    float alpha = (1.0 - smoothstep(0.34, 0.48, d)) * uOpacity * vFade;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor * vShade, alpha);
    #include <colorspace_fragment>
  }
`

function makeInstancedQuad(count: number): THREE.InstancedBufferGeometry {
  const base = new THREE.PlaneGeometry(1, 1)
  const geo = new THREE.InstancedBufferGeometry()
  geo.index = base.index
  geo.setAttribute('position', base.attributes.position)
  geo.setAttribute('uv', base.attributes.uv)
  const seeds = new Float32Array(count * 4)
  // 決定的な疑似乱数（毎回同じ散らばり方。再読み込みで見た目が変わらない）
  let a = 20261226 >>> 0
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  for (let i = 0; i < count; i++) {
    seeds[i * 4] = rand() - 0.5
    seeds[i * 4 + 1] = rand()
    seeds[i * 4 + 2] = rand() - 0.5
    seeds[i * 4 + 3] = rand()
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4))
  geo.instanceCount = 0
  return geo
}

export class SakuraPetals {
  readonly root = new THREE.Group()
  private falling: THREE.Mesh | null = null
  private fallen: THREE.Mesh | null = null
  private fallingMat: THREE.ShaderMaterial | null = null
  private fallenMat: THREE.ShaderMaterial | null = null
  /** 画質による上限（0 = 描かない） */
  private cap = 0
  /** 風で流れた距離（箱幅で丸めて保持。float精度のため） */
  private windPhaseX = 0
  private windPhaseZ = 0
  private lastTime = -1

  constructor() {
    this.root.frustumCulled = false
    this.root.visible = false
  }

  /** 画質に合わせた上限（quality.petalParticles）。変わっても作り直さない */
  setCap(cap: number): void {
    this.cap = Math.min(MAX_PETALS, Math.max(0, Math.floor(Number.isFinite(cap) ? cap : 0)))
  }

  get capCount(): number {
    return this.cap
  }

  /** 今描いている舞う花びらの数（検証・診断用） */
  get activeCount(): number {
    return this.falling ? (this.falling.geometry as THREE.InstancedBufferGeometry).instanceCount : 0
  }

  /** 描画命令数（舞う＋積もる。最大2、開花期以外は0） */
  get drawCalls(): number {
    return this.root.visible ? (this.falling?.visible ? 1 : 0) + (this.fallen?.visible ? 1 : 0) : 0
  }

  private ensureBuilt(): void {
    if (this.falling) return
    const shared = {
      uCenter: { value: new THREE.Vector3() },
      uBoxXZ: { value: BOX_XZ },
      uColor: { value: new THREE.Color(0.93, 0.6, 0.67) },
      uOpacity: { value: 0 },
    }
    this.fallingMat = new THREE.ShaderMaterial({
      uniforms: {
        ...shared,
        uTime: { value: 0 },
        uWindPhase: { value: new THREE.Vector2() },
        uBoxY: { value: BOX_Y },
      },
      vertexShader: petalVertex,
      fragmentShader: petalFragment,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    })
    this.falling = new THREE.Mesh(makeInstancedQuad(MAX_PETALS), this.fallingMat)
    this.falling.frustumCulled = false
    this.falling.renderOrder = 21
    this.fallenMat = new THREE.ShaderMaterial({
      uniforms: { ...shared, uOpacity: { value: 0 } },
      vertexShader: fallenVertex,
      fragmentShader: petalFragment,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    })
    // uCenter / uColor は2マテリアルで共有（同じ uniform オブジェクト）
    this.fallenMat.uniforms.uCenter = this.fallingMat.uniforms.uCenter
    this.fallenMat.uniforms.uColor = this.fallingMat.uniforms.uColor
    this.fallen = new THREE.Mesh(makeInstancedQuad(MAX_FALLEN), this.fallenMat)
    this.fallen.frustumCulled = false
    this.fallen.renderOrder = 2
    this.root.add(this.fallen, this.falling)
  }

  /**
   * 毎フレーム更新（uniformを書くだけ）。
   * center: プレイヤー位置（箱の中心・地面高さの目安）
   * bloom: 開花度0〜1、light: 明るさ0〜1（昼1・夜は街灯分だけ）
   * windX/Z: 風（吹いていく向き×速さ m/s。省略時はそよ風）
   */
  update(
    time: number,
    center: THREE.Vector3,
    bloom: number,
    light: number,
    windX = 0.7,
    windZ = 0.45,
  ): void {
    const active = Math.floor(this.cap * Math.min(1, Math.max(0, bloom)))
    if (active <= 0) {
      this.root.visible = false
      if (this.falling) this.falling.visible = false
      if (this.fallen) this.fallen.visible = false
      this.lastTime = time
      return
    }
    this.ensureBuilt()
    const dt = this.lastTime < 0 ? 0 : Math.min(Math.max(time - this.lastTime, 0), 0.25)
    this.lastTime = time
    // 風の流れは位相だけ積算し、箱幅で丸める（シェーダーのmodと合わせる）
    this.windPhaseX = (this.windPhaseX + windX * dt) % BOX_XZ
    this.windPhaseZ = (this.windPhaseZ + windZ * dt) % BOX_XZ

    const fallingGeo = this.falling!.geometry as THREE.InstancedBufferGeometry
    const fallenGeo = this.fallen!.geometry as THREE.InstancedBufferGeometry
    fallingGeo.instanceCount = active
    fallenGeo.instanceCount = Math.min(MAX_FALLEN, Math.floor(active / 2))
    this.falling!.visible = active > 0
    this.fallen!.visible = fallenGeo.instanceCount > 0
    this.root.visible = true

    const u = this.fallingMat!.uniforms
    u.uTime.value = time % 3600 // 1時間で丸める（float精度。位相の跳びは年1回級の頻度で許容）
    ;(u.uCenter.value as THREE.Vector3).set(center.x, center.y, center.z)
    ;(u.uWindPhase.value as THREE.Vector2).set(this.windPhaseX, this.windPhaseZ)
    const l = Math.min(1, Math.max(0.06, light))
    ;// リニア値（colorspace_fragment で表示色へ変換される。表示では淡い桃色）
    ;(u.uColor.value as THREE.Color).setRGB(0.93 * l, 0.6 * l, 0.67 * l)
    u.uOpacity.value = 0.92
    this.fallenMat!.uniforms.uOpacity.value = 0.55
  }

  dispose(): void {
    for (const mesh of [this.falling, this.fallen]) {
      if (!mesh) continue
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    this.falling = null
    this.fallen = null
    this.fallingMat = null
    this.fallenMat = null
    this.root.clear()
  }
}
