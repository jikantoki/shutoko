/**
 * 空・霧・太陽と月の光・地面・映り込み（環境マップ）・信号機。
 * 色や光の強さは DayNight.ts の computeSky() の結果に合わせて毎フレーム変える。
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { groundTexture } from './textures.ts'
import type { SkyState } from './DayNight.ts'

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
  uniform float glow;
  uniform float stars;
  varying vec3 vDir;
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  void main() {
    vec3 d = normalize(vDir);
    float y = max(d.y, 0.0);
    vec3 col = mix(horizon, zenith, pow(y, 0.45));
    // 夜は街明かりで地平線がオレンジに明るい
    col += vec3(0.16, 0.07, 0.03) * exp(-y * 9.0) * glow;
    // 太陽（本体と、まわりのにじみ）
    float s = max(dot(d, sunDir), 0.0);
    col += sunDisc * (pow(s, 900.0) * 30.0 + pow(s, 12.0) * 0.35);
    // 星
    float star = step(0.9975, hash(floor(d * 300.0))) * smoothstep(0.15, 0.5, y);
    col += vec3(star) * 0.6 * stars;
    if (d.y < 0.0) col = horizon * 0.9 + vec3(0.16, 0.07, 0.03) * glow;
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
  private envNight: THREE.Texture
  private envDay: THREE.Texture
  private signals: THREE.InstancedMesh | null = null
  private signalPhase: Float32Array = new Float32Array(0)
  private lastSignalUpdate = -1

  constructor(
    private scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    net: RoadNetwork,
  ) {
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        zenith: { value: new THREE.Color() },
        horizon: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunDisc: { value: new THREE.Color() },
        glow: { value: 1 },
        stars: { value: 1 },
      },
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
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

    // 地面（掘割の部分はステンシルで穴があく）
    const gt = groundTexture()
    gt.repeat.set(30000 / 6, 30000 / 6)
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(30000, 30000),
      new THREE.MeshStandardMaterial({
        map: gt,
        color: 0x9a9ca2,
        roughness: 1,
        stencilWrite: true,
        stencilRef: 1,
        stencilFunc: THREE.NotEqualStencilFunc,
      }),
    )
    this.ground.rotation.x = -Math.PI / 2
    this.ground.position.y = -0.02
    this.ground.renderOrder = -5
    this.ground.receiveShadow = true
    scene.add(this.ground)

    // 車の塗装に映り込む環境マップ（夜の街・昼の空）
    this.envNight = this.makeEnvMap(renderer, false)
    this.envDay = this.makeEnvMap(renderer, true)
    scene.environment = this.envNight
    scene.environmentIntensity = 0.5

    this.buildSignals(net)
  }

  /** 影を出すか（高画質のみ） */
  setShadows(on: boolean, mapSize: number): void {
    this.light.castShadow = on
    if (on && this.light.shadow.mapSize.x !== mapSize) {
      this.light.shadow.mapSize.set(mapSize, mapSize)
      this.light.shadow.map?.dispose()
      this.light.shadow.map = null
    }
  }

  private makeEnvMap(renderer: THREE.WebGLRenderer, day: boolean): THREE.Texture {
    const env = new THREE.Scene()
    env.background = day ? new THREE.Color(0.35, 0.5, 0.75) : new THREE.Color(0.02, 0.022, 0.04)
    const glow = new THREE.Mesh(
      new THREE.CylinderGeometry(40, 40, 6, 32, 1, true),
      new THREE.MeshBasicMaterial({
        color: day ? new THREE.Color(0.75, 0.78, 0.82) : new THREE.Color(0.5, 0.25, 0.12),
        side: THREE.BackSide,
      }),
    )
    glow.position.y = -2
    env.add(glow)
    const box = new THREE.BoxGeometry(1, 1, 1)
    if (day) {
      // 太陽のハイライト
      const sun = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(30, 28, 24) }))
      sun.position.set(0, 25, 18)
      sun.scale.setScalar(3)
      env.add(sun)
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshBasicMaterial({ color: 0x3a3a3c }))
      ground.rotation.x = -Math.PI / 2
      ground.position.y = -4
      env.add(ground)
    } else {
      for (let i = 0; i < 40; i++) {
        const a = (i / 40) * Math.PI * 2
        const warm = i % 3 !== 0
        const m = new THREE.Mesh(
          box,
          new THREE.MeshBasicMaterial({ color: warm ? new THREE.Color(4, 2.6, 1.4) : new THREE.Color(2.5, 3, 4) }),
        )
        m.position.set(Math.cos(a) * 30, 4 + (i % 5) * 2, Math.sin(a) * 30)
        m.scale.set(1.5, 0.4, 1.5)
        env.add(m)
      }
    }
    const pmrem = new THREE.PMREMGenerator(renderer)
    const tex = pmrem.fromScene(env, 0.02).texture
    pmrem.dispose()
    return tex
  }

  /** 信号機（OSM の信号の位置）。色はそれぞれ違うタイミングで切り替わる */
  private buildSignals(net: RoadNetwork): void {
    const pts = net.points.filter((p) => p.kind === 'traffic_signals')
    if (pts.length === 0) return
    const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5)
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    const mesh = new THREE.InstancedMesh(geo, mat, pts.length)
    const m = new THREE.Matrix4()
    this.signalPhase = new Float32Array(pts.length)
    pts.forEach((p, i) => {
      m.makeTranslation(p.x, 5.4, p.z)
      mesh.setMatrixAt(i, m)
      mesh.setColorAt(i, new THREE.Color(0, 2, 1))
      this.signalPhase[i] = (Math.sin(p.x * 12.9898 + p.z * 78.233) * 43758.5453) % 1
    })
    mesh.computeBoundingSphere()
    this.signals = mesh
    this.scene.add(mesh)
  }

  update(camera: THREE.Camera, time: number, viewDistance: number, sky: SkyState, focus: THREE.Vector3): void {
    this.sky.position.copy(camera.position)
    const u = this.skyMat.uniforms
    u.zenith.value.copy(sky.zenith)
    u.horizon.value.copy(sky.horizon)
    u.sunDir.value.copy(sky.sunDir)
    u.sunDisc.value.copy(sky.sunDisc)
    u.glow.value = sky.night
    u.stars.value = sky.night

    // 昼は遠くまで見える。夜は霧で遠くを隠す
    this.fog.color.copy(sky.fog)
    this.fog.density = (1.73 / viewDistance) * (1 - 0.35 * sky.day)

    this.hemi.color.copy(sky.hemiSky)
    this.hemi.groundColor.copy(sky.hemiGround)
    this.hemi.intensity = sky.hemiIntensity
    this.light.color.copy(sky.lightColor)
    this.light.intensity = sky.lightIntensity
    // 影は車の周りだけ（光の向きから車を見下ろす）
    this.light.target.position.copy(focus)
    this.light.position.copy(focus).addScaledVector(sky.lightDir, 400)
    this.light.target.updateMatrixWorld()

    const env = sky.night > 0.5 ? this.envNight : this.envDay
    if (this.scene.environment !== env) this.scene.environment = env
    this.scene.environmentIntensity = 0.5 + 0.3 * sky.day

    if (this.signals && time - this.lastSignalUpdate > 0.5) {
      this.lastSignalUpdate = time
      const c = new THREE.Color()
      for (let i = 0; i < this.signalPhase.length; i++) {
        const t = (time / 60 + Math.abs(this.signalPhase[i])) % 1
        if (t < 0.45) c.setRGB(0.1, 2.2, 1.4) // 青
        else if (t < 0.5) c.setRGB(2.6, 1.6, 0.1) // 黄
        else c.setRGB(2.8, 0.15, 0.1) // 赤
        this.signals.setColorAt(i, c)
      }
      this.signals.instanceColor!.needsUpdate = true
    }
  }
}
