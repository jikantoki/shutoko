/**
 * 夜の空・霧・月明かり・地面・映り込み（環境マップ）・信号機。
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { groundTexture } from './textures.ts'

const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`
const skyFragment = /* glsl */ `
  varying vec3 vDir;
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  void main() {
    float y = max(vDir.y, 0.0);
    vec3 zenith = vec3(0.004, 0.006, 0.018);
    vec3 horizon = vec3(0.05, 0.04, 0.075);
    vec3 col = mix(horizon, zenith, pow(y, 0.45));
    // 街明かりで地平線がオレンジに明るい
    col += vec3(0.16, 0.07, 0.03) * exp(-y * 9.0);
    // 星（少しだけ）
    vec3 cell = floor(vDir * 300.0);
    float star = step(0.9975, hash(cell)) * smoothstep(0.15, 0.5, y);
    col += vec3(star) * 0.6;
    if (vDir.y < 0.0) col = horizon + vec3(0.16, 0.07, 0.03);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

export class Environment {
  readonly sky: THREE.Mesh
  readonly ground: THREE.Mesh
  readonly fog: THREE.FogExp2
  private signals: THREE.InstancedMesh | null = null
  private signalPhase: Float32Array = new Float32Array(0)
  private lastSignalUpdate = -1

  constructor(
    private scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    net: RoadNetwork,
  ) {
    // 空
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(9000, 32, 16),
      new THREE.ShaderMaterial({ vertexShader: skyVertex, fragmentShader: skyFragment, side: THREE.BackSide, depthWrite: false }),
    )
    this.sky.renderOrder = -100
    this.sky.frustumCulled = false
    scene.add(this.sky)

    // 霧（遠くを隠す）
    this.fog = new THREE.FogExp2(new THREE.Color(0.05, 0.042, 0.07), 0.0009)
    scene.fog = this.fog

    // 月明かりと全体の明るさ
    scene.add(new THREE.HemisphereLight(0x4a5a88, 0x241a12, 0.9))
    const moon = new THREE.DirectionalLight(0xaabbff, 0.6)
    moon.position.set(400, 800, 300)
    scene.add(moon)

    // 地面（掘割の部分はステンシルで穴があく）
    const gt = groundTexture()
    gt.repeat.set(30000 / 6, 30000 / 6)
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(30000, 30000),
      new THREE.MeshStandardMaterial({
        map: gt,
        color: 0x8a8d96,
        roughness: 1,
        stencilWrite: true,
        stencilRef: 1,
        stencilFunc: THREE.NotEqualStencilFunc,
      }),
    )
    this.ground.rotation.x = -Math.PI / 2
    this.ground.position.y = -0.02
    this.ground.renderOrder = -5
    scene.add(this.ground)

    // 車の塗装に映り込む「夜の街」の環境マップ
    scene.environment = this.makeEnvMap(renderer)
    scene.environmentIntensity = 0.5

    this.buildSignals(net)
  }

  private makeEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture {
    const env = new THREE.Scene()
    env.background = new THREE.Color(0.02, 0.022, 0.04)
    const glow = new THREE.Mesh(
      new THREE.CylinderGeometry(40, 40, 6, 32, 1, true),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 0.25, 0.12), side: THREE.BackSide }),
    )
    glow.position.y = -2
    env.add(glow)
    const box = new THREE.BoxGeometry(1, 1, 1)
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

  update(camera: THREE.Camera, time: number, viewDistance: number): void {
    this.sky.position.copy(camera.position)
    // viewDistance で霧がほぼ真っ白（95%）になるように
    this.fog.density = 1.73 / viewDistance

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
