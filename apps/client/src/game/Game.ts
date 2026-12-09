/**
 * ゲーム本体。描画・入力・車・交通・通信をまとめて、毎フレーム動かす。
 * Vue からは start() / dispose() / applySettings() だけを呼ぶ。
 */
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import {
  RoadNetwork,
  rateFromDayMinutes,
  sanitizeCarOptions,
  sanitizePlate,
  signalState,
  type Edge,
  type NetworkData,
  type PlayerState,
} from '@shutoko/shared'
import { QUALITY, type QualityPreset } from './quality.ts'
import { hud, settings, ui, type JumpTarget } from './state.ts'
import { recordViolation } from './violations.ts'
import { Input } from './input/Input.ts'
import { RoadBuilder } from './world/RoadBuilder.ts'
import { Shops } from './world/Shops.ts'
import { Railway } from './world/Railway.ts'
import { Terrain, applyTerrainToNetwork } from './world/Terrain.ts'
import { CarReflection } from './vehicles/CarReflection.ts'
import { BuildingCollider } from './world/BuildingCollider.ts'
import { Signals } from './world/Signals.ts'
import { GuideSigns } from './world/GuideSigns.ts'
import { RegSigns } from './world/RegSigns.ts'
import { setBodyEnvMap } from './vehicles/CarFactory.ts'
import { RoadIndex } from './world/RoadIndex.ts'
import { Buildings } from './world/Buildings.ts'
import { Environment } from './world/Environment.ts'
import { PlayerCar } from './vehicles/PlayerCar.ts'
import { TrafficRenderer } from './vehicles/TrafficRenderer.ts'
import { RemotePlayers } from './vehicles/RemotePlayers.ts'
import { LocalConnection, RemoteConnection, type Connection } from './net/Connection.ts'
import { GameClock, computeSky, createSkyState } from './world/DayNight.ts'
import { applySkyToBuildings } from './world/buildingMaterial.ts'
import { Minimap } from './ui/Minimap.ts'
import { WorldMap } from './ui/WorldMap.ts'
import { JunctionLabels } from './world/JunctionLabels.ts'

const DATA = `${import.meta.env.BASE_URL}data`

/**
 * 仕上げ（実写のカメラっぽさ）: 周辺減光と、夜だけ少しの粒子感。
 * トーンマッピング後の色に対してかけるので、OutputPass の後ろに置く。
 */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    time: { value: 0 },
    night: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float time;
    uniform float night;
    varying vec2 vUv;
    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }
    void main() {
      vec4 col = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      // 周辺減光（レンズの自然な落ち込み）
      col.rgb *= 1.0 - dot(d, d) * 0.42;
      // 暗部だけ、わずかに青へ寄せる（夜の空気感）
      float lum = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
      col.rgb += vec3(-0.004, 0.0, 0.010) * night * (1.0 - smoothstep(0.0, 0.35, lum));
      // 粒子感（夜のセンサー感度。明るい所では目立たせない）
      float grain = hash(vUv * vec2(1920.0, 1080.0) + fract(time) * 371.0) - 0.5;
      col.rgb += grain * 0.016 * (0.35 + 0.65 * night) * (1.0 - lum * 0.7);
      gl_FragColor = col;
    }
  `,
}
const PHYSICS_STEP = 1 / 120
const CAMERA_MODES = ['chase', 'far', 'hood'] as const

export class Game {
  private renderer!: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  // near を少し大きくして、遠くの建物の重なりのチラつき（奥行きの精度不足）を減らす
  private camera = new THREE.PerspectiveCamera(65, 1, 0.5, 10000)
  private composer: EffectComposer | null = null
  private bloom: UnrealBloomPass | null = null
  private grade: ShaderPass | null = null
  private quality!: QualityPreset
  private net!: RoadNetwork
  private index!: RoadIndex
  private roads!: RoadBuilder
  private railway!: Railway
  private terrain: Terrain | null = null
  /** 一般道の信号機（MOB と同じタイミングで変わる） */
  private signals!: Signals
  /** 案内標識（青・緑） */
  private guideSigns!: GuideSigns
  /** 規制標識（道路の規制から自動で立てる） */
  private regSigns!: RegSigns
  /** 信号無視・一時不停止の検知用（今いる一般道のエッジと、停止線の手前の最低速度） */
  private lastGround: { edge: Edge; minV: number; s: number } | null = null
  /** 建物の当たり判定 */
  private buildingCollider!: BuildingCollider
  /** 車のボディに映る景色 */
  private reflection: CarReflection | null = null
  private reflectPos = new THREE.Vector3()
  private buildings!: Buildings
  private env!: Environment
  private player!: PlayerCar
  private traffic!: TrafficRenderer
  private remotes = new RemotePlayers()
  private input = new Input()
  private conn: Connection | null = null
  private timer = new THREE.Timer()
  private accum = 0
  private time = 0
  private raf = 0
  private stats = { frames: 0, last: 0 }
  private lastSend = 0
  private lastStream = -10
  private camPos = new THREE.Vector3()
  private camLook = new THREE.Vector3()
  private overSince = 0
  private resizeObserver: ResizeObserver | null = null
  private clock = new GameClock()
  private sky = createSkyState()
  private minimap!: Minimap
  private lastMinimap = 0
  private junctions!: JunctionLabels
  // ドラッグで回した視点（離して少しすると戻る）
  private camYaw = 0
  private camPitch = 0
  private dragId = -1
  private dragX = 0
  /** マウスは逆向き（右にドラッグ = 右を向く）。タッチは画面をつかんで動かす向きのまま */
  private dragSign = 1
  /** フレームの番号（映り込みを1フレームおきに撮るため） */
  private frameNo = 0
  private dragY = 0
  private lastDragAt = -10
  private disposed = false

  constructor(private container: HTMLElement) {}

  async start(): Promise<void> {
    this.quality = QUALITY[settings.quality]
    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality.antialias,
      powerPreference: 'high-performance',
      stencil: true,
    })
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.info.autoReset = false
    // 影の仕組みは常に有効にしておき、影を落とすかどうかは光の側で切り替える
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    // シェーダーが GPU で動かなかったとき：理由をコンソールに出し、ビルなら単色に切り替える
    this.renderer.debug.onShaderError = (gl, _program, vs, fs) => {
      const log = `${gl.getShaderInfoLog(vs) ?? ''}\n${gl.getShaderInfoLog(fs) ?? ''}`.trim()
      console.error('[シェーダー] コンパイルに失敗しました:', log)
      if (gl.getShaderSource(fs)?.includes('pickStyle')) this.buildings?.useFallbackMaterial(log)
    }
    this.container.appendChild(this.renderer.domElement)
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.touchAction = 'none'
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.onPointerUp)

    hud.loading = '道路データを読み込み中…'
    const res = await fetch(`${DATA}/road/network.json`)
    if (!res.ok) {
      hud.loading = '道路データがありません（npm run data で作成してください）'
      return
    }
    const data = (await res.json()) as NetworkData
    if (this.disposed) return
    hud.loading = '地形を読み込み中…'
    this.terrain = await Terrain.load(`${DATA}/terrain`)
    this.net = new RoadNetwork(data)
    // 道路の高さに地形の標高を足す（路面・物理・MOB の描画がすべて合う）。
    // データ作成時に標高込みで高さを決めてある（data.terrain がある）ときは足さない
    if (this.terrain && !data.terrain) applyTerrainToNetwork(this.net, this.terrain)
    this.index = new RoadIndex(this.net)

    hud.loading = '道路を組み立て中…'
    await new Promise((r) => setTimeout(r, 0))
    const waterUrl = `${DATA}/water/water.json`
    this.env = new Environment(this.scene, this.renderer, waterUrl, this.terrain, `${DATA}/landuse/landuse.json`)
    this.env.setShadows(this.quality.shadows, this.quality.shadowMapSize)
    this.minimap = new Minimap(this.net, waterUrl, `${DATA}/rail/rail.json`, `${DATA}/rail/stations.json`, `${DATA}/landuse/landuse.json`)
    this.junctions = new JunctionLabels(this.net, this.index)
    this.scene.add(this.junctions.root)
    ui.worldMap = new WorldMap(this.net, waterUrl, `${DATA}/rail/rail.json`, `${DATA}/rail/stations.json`, `${DATA}/landuse/landuse.json`)
    // 店の看板・店先（読み込みを待たずに始める）
    void Shops.load(`${DATA}/shops/shops.json`, this.net, this.terrain).then((shops) => {
      if (shops) this.scene.add(shops.group)
    })
    this.roads = new RoadBuilder(this.net, { lightPools: this.quality.lightPools, terrain: this.terrain })
    this.scene.add(this.roads.root)
    this.railway = new Railway(`${DATA}/rail/rail.json`, this.terrain, this.roads.layout.occupancy)
    this.scene.add(this.railway.root)

    this.buildings = new Buildings(`${DATA}/bldg`, this.terrain)
    await this.buildings.init()
    this.scene.add(this.buildings.root)
    this.buildingCollider = new BuildingCollider(`${DATA}/bldg`, () => this.buildings.index, this.buildings.tileSizeM)

    this.traffic = new TrafficRenderer(this.net)
    this.scene.add(this.traffic.root, this.remotes.root)
    this.signals = new Signals(this.net)
    this.scene.add(this.signals.root)
    this.guideSigns = new GuideSigns(this.net, this.roads.layout)
    this.scene.add(this.guideSigns.root)
    this.regSigns = new RegSigns(this.net)
    this.scene.add(this.regSigns.root)

    settings.plate = sanitizePlate(settings.plate)
    this.player = new PlayerCar(
      this.index,
      this.roads.layout,
      settings.carModel,
      settings.carColor,
      settings.plate,
      sanitizeCarOptions(settings.carOptions, settings.carModel),
    )
    if (this.terrain) {
      const terrain = this.terrain
      this.player.groundHeight = (x, z) => terrain.sample(x, z)
    }
    this.scene.add(this.player.object)
    this.player.buildings = this.buildingCollider
    this.spawn()

    ui.mapLive = () => ({
      x: this.player.position.x,
      z: this.player.position.z,
      fx: this.player.forwardX,
      fz: this.player.forwardZ,
      mob: this.traffic.positions,
      mobCount: this.traffic.visibleCount,
      others: this.remotes.positions,
    })
    ui.findJump = (x, z) => this.findJump(x, z)
    ui.jumpTo = (t) => this.jumpTo(t)
    this.applyCarDetail()

    this.input.onReset = () => this.player.reset()
    this.input.onMap = () => (hud.mapOpen = !hud.mapOpen)
    this.input.onLights = () => this.player.toggleLights()
    this.input.onCamera = () => {
      const i = CAMERA_MODES.indexOf(hud.camera)
      hud.camera = CAMERA_MODES[(i + 1) % CAMERA_MODES.length]
    }

    // タブを閉じる・切り替える直前にも現在地を保存する
    window.addEventListener('pagehide', this.savePosition)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.setupPostprocessing()
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(this.container)
    this.resize()
    this.connect()
    hud.loading = ''
    // 開発用：ブラウザのコンソールから window.__game で中身を見られるようにする
    ;(globalThis as { __game?: Game }).__game = this
    this.loop()
  }

  /**
   * 信号無視・一時不停止の検知。
   * 一般道のエッジの終点（交差点）を前向きに通り抜けたときに、その瞬間の信号が赤なら信号無視、
   * 一時停止の交差点で停止線の手前 15m の間に一度も止まらなかった（時速5km以上のまま）なら一時不停止。
   */
  private checkSignals(simTime: number): void {
    const hit = this.player.hit
    let edge: Edge | null = null
    let s = 0
    if (hit && hit.edge.sim && hit.edge.kind !== 'motorway') {
      const along = this.player.forwardX * hit.dx + this.player.forwardZ * hit.dz
      edge = hit.edge
      s = hit.s
      if (!edge.oneway && along < 0 && edge.reverseId >= 0) {
        edge = this.net.allEdges[edge.reverseId]
        s = edge.length - s
      } else if (along < 0) {
        // 一方通行の道路を逆向きに走っている
        if (edge.oneway && Math.abs(this.player.speed) > 2 && this.wrongWayEdge !== edge.id) {
          this.wrongWayEdge = edge.id
          this.addViolation('通行禁止違反（一方通行の逆走）')
        }
        edge = null
      }
    }
    if (!hit || hit.edge.id !== this.wrongWayEdge) {
      // 一方通行の道路から出たら、次の逆走をまた数える
      if (hit && hit.edge.id !== this.wrongWayEdge) this.wrongWayEdge = -1
    }
    const prev = this.lastGround
    if (prev && edge !== prev.edge) {
      // 前のエッジの終点を通り抜けた（終点の近くから、つながっている先へ）
      const passedEnd = prev.edge.length - prev.s < 12 && (!edge || prev.edge.next.includes(edge.id))
      if (passedEnd && Math.abs(this.player.speed) > 1) {
        if (prev.edge.signal >= 0 && signalState(prev.edge, simTime) === 2) this.addViolation('信号無視')
        else if (prev.edge.stopSign && prev.minV > 1.4) this.addViolation('一時不停止')
        else if (edge && prev.edge.banned(edge.id, this.clock.hour)) this.addViolation('指定方向外進行禁止')
      }
    }
    if (edge) {
      const same = prev && prev.edge === edge
      const remain = edge.length - s
      const minV = same ? prev.minV : Infinity
      this.lastGround = { edge, s, minV: remain < 15 ? Math.min(minV, Math.abs(this.player.speed)) : minV }
    } else {
      this.lastGround = null
    }
  }

  private addViolation(kind: string): void {
    hud.violations++
    recordViolation(kind, hud.roadName)
    hud.violationText = kind
    this.violationUntil = this.time + 3
  }

  private violationUntil = 0
  /** 逆走を数えた一方通行のエッジ（同じ道路で何度も数えないため） */
  private wrongWayEdge = -1

  /**
   * 地図でクリックした (x, z) の近くにある道路を探す（半径 300m 以内で一番近いもの）。
   * 高架と下の一般道が重なっているときは、少しだけ首都高を優先する。
   */
  private findJump(x: number, z: number): JumpTarget | null {
    let best: JumpTarget | null = null
    let bestScore = Infinity
    for (const e of this.net.edges) {
      if (Math.hypot(e.cx - x, e.cz - z) - e.radius > 300) continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i]
        const sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        const px = ax + sx * t, pz = az + sz * t
        const d = Math.hypot(x - px, z - pz)
        const score = d - (e.kind === 'motorway' ? 6 : 0) - (e.kind === 'service' ? -4 : 0)
        if (d > 300 || score >= bestScore) continue
        bestScore = score
        const name = e.name || e.ref || (e.kind === 'motorway' ? '首都高速' : '一般道')
        best = { edgeId: e.id, s: e.cum[i] + Math.sqrt(l2) * t, x: px, z: pz, name, distance: d }
      }
    }
    return best
  }

  /** ジャンプ先の道路へ車を移す（止まった状態で、道路の向きに合わせて置く） */
  private jumpTo(t: JumpTarget): void {
    const e = this.net.edges[t.edgeId]
    if (!e) return
    // 一方通行は一番左の車線、対面通行は左側（日本は左側通行）
    const lateral = e.oneway ? RoadNetwork.laneOffset(e, 0) : -e.width / 4
    this.player.placeOn(e, Math.min(Math.max(t.s, 1), e.length - 1), lateral)
    // カメラもすぐ車の後ろへ（遠くから飛んでこないように）
    this.camPos.set(
      this.player.position.x - this.player.forwardX * 8,
      this.player.position.y + 3,
      this.player.position.z - this.player.forwardZ * 8,
    )
    this.lastStream = -1
  }

  /** 現在地と向きの保存先（再読み込みしても最後にいた場所から始めるため） */
  private static readonly POS_KEY = 'shutoko.position.v1'
  private lastPosSave = 0

  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.savePosition()
  }

  private savePosition = (): void => {
    try {
      const p = this.player.position
      localStorage.setItem(
        Game.POS_KEY,
        JSON.stringify({ x: p.x, y: p.y, z: p.z, h: this.player.heading }),
      )
    } catch {
      // 保存できなくても遊べるようにする
    }
  }

  /** 保存していた位置があればそこへ。なければ都心環状線の一番長い区間からスタート */
  private spawn(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(Game.POS_KEY) ?? 'null')
      if (
        saved &&
        [saved.x, saved.y, saved.z, saved.h].every((v) => Number.isFinite(v)) &&
        Math.abs(saved.x) < 20000 &&
        Math.abs(saved.z) < 20000 &&
        saved.y > -10 &&
        saved.y < 200
      ) {
        this.player.placeAt(saved.x, saved.y, saved.z, saved.h)
        this.camPos.set(
          saved.x - this.player.forwardX * 8,
          saved.y + 3,
          saved.z - this.player.forwardZ * 8,
        )
        return
      }
    } catch {
      // 壊れた保存は無視して通常のスタート位置へ
    }
    const c1 = this.net.edges
      .filter((e) => e.sim && !e.link && e.name.includes('都心環状線'))
      .sort((a, b) => b.length - a.length)[0]
    const e = c1 ?? this.net.simEdges[0] ?? this.net.edges[0]
    this.player.placeOn(e, Math.min(40, e.length / 2), RoadNetwork.laneOffset(e, 0))
    this.camPos.copy(this.player.position).add(new THREE.Vector3(-8, 3, 0))
  }

  private setupPostprocessing(): void {
    this.composer?.dispose()
    this.composer = null
    this.bloom = null
    this.grade = null
    if (!this.quality.bloom) return
    const size = this.renderer.getSize(new THREE.Vector2())
    // 環境遮蔽（GTAO）は、本番の描画の深度をそのまま使う（シーンをもう一度描かずに済む）
    let depthTexture: THREE.DepthTexture | undefined
    if (this.quality.ao) {
      depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedInt248Type)
      depthTexture.format = THREE.DepthStencilFormat
    }
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      stencilBuffer: true,
      depthBuffer: true,
      // undefined を渡すと three.js が落ちるので、使うときだけ指定する
      ...(depthTexture ? { depthTexture } : {}),
      // ポストプロセスを通すと通常のアンチエイリアスが効かないので、ここで効かせる
      samples: this.quality.msaa,
    })
    this.composer = new EffectComposer(this.renderer, target)
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    if (this.quality.ao) {
      // 接地感（タイヤと路面、壁と地面の境目の暗がり）
      // 法線は深度から求める（法線を描くためにシーン全体をもう一度描くと、描画命令が倍になって重い）
      const ao = new GTAOPass(this.scene, this.camera, size.x, size.y, { depthTexture })
      // 描画先は2枚を交互に使うので、そのフレームで描いた方の深度を渡す
      type AoMats = { gtaoMaterial: THREE.ShaderMaterial; pdMaterial: THREE.ShaderMaterial; depthRenderMaterial: THREE.ShaderMaterial }
      const aoRender = ao.render.bind(ao)
      ao.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
        const d = readBuffer.depthTexture
        if (d && ao.depthTexture !== d) {
          ao.depthTexture = d
          const m = ao as unknown as AoMats
          m.gtaoMaterial.uniforms.tDepth.value = d
          m.pdMaterial.uniforms.tDepth.value = d
          m.depthRenderMaterial.uniforms.tDepth.value = d
        }
        aoRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive)
      }
      // 暗がりはぼんやりしたものなので、半分の解像度で計算する（WQHD・4K で GPU の負担が大きいため）
      const aoSetSize = ao.setSize.bind(ao)
      ao.setSize = (w, h) => aoSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)))
      ao.blendIntensity = 0.85
      ao.updateGtaoMaterial({ radius: 2.2, distanceExponent: 1.2, thickness: 1.2, scale: 1.0, samples: 16 })
      this.composer.addPass(ao)
    }
    // にじむのは本当に強い光源（ヘッドライトの芯・街灯）だけに絞る
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.55, 0.35, 1.0)
    this.composer.addPass(this.bloom)
    this.composer.addPass(new OutputPass())
    this.grade = new ShaderPass(GradeShader)
    this.composer.addPass(this.grade)
  }

  private connect(): void {
    this.conn?.close()
    const url = settings.serverUrl.trim()
    const conn: Connection = url
      ? new RemoteConnection(url, settings.playerName, settings.carModel, settings.plate, settings.carColor, settings.carOptions)
      : new LocalConnection(`${DATA}/road/network.json`, settings.offlineTraffic)
    conn.onTraffic = (snap) => this.traffic.setSnapshot(snap, this.time)
    conn.onPlayers = (list) => {
      this.remotes.setList(list, this.time)
      hud.players = list.length
    }
    // 時刻：オンラインはサーバーに合わせる。オフラインは設定の時刻から
    if (!url) {
      this.clock.hour = settings.offlineHour
      this.clock.rate = rateFromDayMinutes(settings.offlineDayMinutes)
    }
    conn.onTime = (hour, rate) => this.clock.sync(hour, rate)
    conn.onStatus = (status, myId) => {
      hud.mode = status
      if (myId !== undefined) this.remotes.myId = myId
    }
    this.conn = conn
  }

  /** 設定画面で変更されたときに呼ぶ */
  applySettings(what: 'quality' | 'server' | 'plate' | 'traffic' | 'time'): void {
    if (!this.player) return
    if (what === 'time') {
      // サーバーにつないでいるときはサーバーの時刻が優先
      if (this.conn?.mode === 'offline') {
        this.clock.hour = settings.offlineHour
        this.clock.rate = rateFromDayMinutes(settings.offlineDayMinutes)
      }
    } else if (what === 'quality') {
      this.quality = QUALITY[settings.quality]
      this.roads.setLightPools(this.quality.lightPools)
      this.env.setShadows(this.quality.shadows, this.quality.shadowMapSize)
      this.applyCarDetail()
      this.setupPostprocessing()
      this.resize()
    } else if (what === 'server') {
      this.connect()
    } else if (what === 'plate') {
      settings.plate = sanitizePlate(settings.plate)
      this.player.setModel(settings.carModel)
      this.player.setPlate(settings.plate)
      this.player.setColor(settings.carColor)
      settings.carOptions = sanitizeCarOptions(settings.carOptions, settings.carModel)
      this.player.setOptions(settings.carOptions)
      this.conn?.sendPlate(settings.playerName, settings.carModel, settings.plate, settings.carColor, settings.carOptions)
    } else if (what === 'traffic') {
      this.conn?.setTrafficCount(settings.offlineTraffic)
    }
  }

  /** 高画質のときだけ: ガラスの透過・MOB のナンバー。中・高: ボディに景色が映る */
  private applyCarDetail(): void {
    const on = this.quality.carDetail
    this.traffic.setHighDetail(on)
    this.player.setGlassTransparent(on)
    this.remotes.setGlassTransparent(on)
    // 低画質ではホイールの描画とタイヤの回転を省略
    this.traffic.setWheelsEnabled(this.quality.wheels)
    this.player.setWheelsEnabled(this.quality.wheels)
    this.remotes.setWheelsEnabled(this.quality.wheels)
    this.reflection?.dispose()
    this.reflection = null
    setBodyEnvMap(null)
    if (this.quality.reflectionSize > 0) {
      this.reflection = new CarReflection(this.quality.reflectionSize, this.quality.reflectionFaces)
    }
  }

  // ---- ドラッグで視点を回す ----
  private onPointerDown = (e: PointerEvent): void => {
    if (this.dragId !== -1) return
    this.dragId = e.pointerId
    this.dragSign = e.pointerType === 'mouse' ? -1 : 1
    this.dragX = e.clientX
    this.dragY = e.clientY
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.dragId) return
    const dx = e.clientX - this.dragX
    const dy = e.clientY - this.dragY
    this.dragX = e.clientX
    this.dragY = e.clientY
    this.camYaw -= dx * 0.006 * this.dragSign
    // タッチ: 上にドラッグすると上から見下ろす。マウス: 下にドラッグすると上から見下ろす
    this.camPitch = Math.min(0.9, Math.max(-0.25, this.camPitch - dy * 0.004 * this.dragSign))
    this.lastDragAt = this.time
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId === this.dragId) this.dragId = -1
  }

  private resize(): void {
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    this.renderer.setPixelRatio(this.quality.pixelRatio)
    this.renderer.setSize(w, h, false)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    if (this.composer) {
      this.composer.setPixelRatio(this.quality.pixelRatio)
      this.composer.setSize(w, h)
    }
  }

  private loop = (timestamp?: number): void => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.loop)
    this.timer.update(timestamp)
    const dt = Math.min(this.timer.getDelta(), 0.1)
    this.time += dt
    const input = this.input.update()

    // 物理は細かい一定の刻みで進める（速度が上がっても安定するように）
    this.accum += dt
    while (this.accum >= PHYSICS_STEP) {
      this.player.update(PHYSICS_STEP, input, this.traffic.obstacles)
      this.accum -= PHYSICS_STEP
    }

    const p = this.player.position
    // 現在地と向きを保存（1秒ごと。再読み込みでここから再開できる）
    if (this.time - this.lastPosSave > 1) {
      this.lastPosSave = this.time
      this.savePosition()
    }
    // 周りの読み込み（0.5秒ごと）
    if (this.time - this.lastStream > 0.5) {
      this.lastStream = this.time
      this.roads.update(p.x, p.z, this.quality.roadRadius)
      this.railway.update(p.x, p.z, this.quality.roadRadius)
      this.terrain?.update(p.x, p.z, this.quality.roadRadius)
      this.buildings.update(p.x, p.z, this.quality.buildingRadius, this.quality.lod2Radius)
      this.buildingCollider.update(p.x, p.z)
      this.guideSigns.update(p.x, p.z)
      this.regSigns.update(p.x, p.z, Math.min(900, this.quality.roadRadius))
    }
    this.traffic.update(this.time, p.x, p.y, p.z, Math.min(this.quality.viewDistance, 1500))
    this.remotes.update(dt, this.time)
    this.buildings.tick(this.time)

    // 位置をサーバー（または Worker）に送る（10回/秒）
    if (this.time - this.lastSend > 0.1 && this.conn) {
      this.lastSend = this.time
      const st: PlayerState = {
        x: p.x, y: p.y, z: p.z, h: this.player.heading, v: this.player.speed,
        lights: this.player.lightsOn, brake: this.player.braking,
      }
      const hit = this.player.hit
      if (hit && hit.edge.sim) {
        // 先頭の位置（車の長さの半分だけ前）と、車線の番号（小数）
        const along = this.player.forwardX * hit.dx + this.player.forwardZ * hit.dz
        let edge = hit.edge
        let s = hit.s
        let lateral = hit.lateral
        // 対面通行の道路を逆向きに走っているときは、逆向きのエッジの上にいることにする
        if (!edge.oneway && along < 0 && edge.reverseId >= 0) {
          edge = this.net.allEdges[edge.reverseId]
          s = edge.length - s
          lateral = -lateral
        }
        const forward = edge === hit.edge ? Math.sign(along || 1) : 1
        st.e = edge.id
        st.s = s + 2.35 * forward
        st.l = RoadNetwork.lanePosOf(edge, lateral)
      }
      this.conn.sendState(st)
    }

    // 時刻と明るさ
    this.clock.update(dt)
    const sky = computeSky(this.clock.hour, this.sky)
    this.roads.setNight(sky.night)
    this.traffic.setNight(sky.night)
    this.player.setNight(sky.night)
    this.remotes.setNight(sky.night)
    this.guideSigns.setNight(sky.night)
    this.regSigns.setNight(sky.night)
    applySkyToBuildings(this.buildings.material, sky)
    if (this.bloom) {
      // 昼は白線などが光ってしまうので、にじむのは本当に明るいものだけにする
      this.bloom.threshold = 1.0 + 2.5 * sky.day
      this.bloom.strength = 0.55 - 0.38 * sky.day
    }

    if (this.grade) {
      this.grade.uniforms.time.value = this.time
      this.grade.uniforms.night.value = sky.night
    }
    this.updateCamera(dt)
    this.env.update(this.camera, this.time, this.quality.viewDistance, sky, this.player.position)
    const simTime = this.traffic.simTime(this.time)
    this.signals.update(simTime)
    this.checkSignals(simTime)
    this.junctions.update(this.camera)

    // ミニマップ（1秒に15回）
    if (ui.minimap && this.time - this.lastMinimap > 1 / 15) {
      this.lastMinimap = this.time
      this.minimap.draw(
        ui.minimap,
        {
          x: p.x,
          z: p.z,
          fx: this.player.forwardX,
          fz: this.player.forwardZ,
          speed: this.player.speed,
          range: settings.minimapRange,
        },
        this.traffic.positions,
        this.traffic.visibleCount,
        this.remotes.positions,
      )
    }

    // 車のボディに映る景色（自分の車の少し上から、2フレームに1方向ずつ撮る）。
    // 近くの建物・道路・空だけを写す（看板・MOB・遠くの道路まで写すと、シーンをもう一度丸ごと描くことになり重い）
    if (this.reflection && (this.frameNo++ & 1) === 0) {
      this.reflectPos.set(p.x, p.y + 1.2, p.z)
      this.roads.setReflectionView(true, p.x, p.z)
      this.reflection.update(this.renderer, this.scene, this.reflectPos, [
        this.player.object,
        this.junctions.root,
        this.guideSigns.root,
        this.regSigns.root,
        this.signals.root,
        this.railway.root,
        this.traffic.root,
      ])
      this.roads.setReflectionView(false)
      setBodyEnvMap(this.reflection.texture)
    }

    this.renderer.info.reset()
    if (this.composer) this.composer.render(dt)
    else this.renderer.render(this.scene, this.camera)

    this.updateHud()
  }

  private updateCamera(dt: number): void {
    const p = this.player.position
    const fx = this.player.forwardX
    const fz = this.player.forwardZ
    const speed = Math.abs(this.player.speed)
    const mode = hud.camera
    // ドラッグをやめて 1.5秒たったら、視点を少しずつ後ろに戻す
    const dragging = this.dragId !== -1
    if (!dragging && this.time - this.lastDragAt > 1.5) {
      const k = Math.exp(-dt * 2.5)
      this.camYaw = Math.atan2(Math.sin(this.camYaw), Math.cos(this.camYaw)) * k
      this.camPitch *= k
    }
    const cy = Math.cos(this.camYaw), sy = Math.sin(this.camYaw)
    // 回した後の「前」方向
    const lx = fx * cy - fz * sy
    const lz = fx * sy + fz * cy
    if (mode === 'hood') {
      this.camera.position.set(p.x + fx * 1.7, p.y + 1.15, p.z + fz * 1.7)
      this.camLook.set(this.camera.position.x + lx * 30, p.y + 1.0 - this.camPitch * 25, this.camera.position.z + lz * 30)
      this.camPos.copy(this.camera.position)
    } else {
      const dist = mode === 'far' ? 11 : 6.2
      const height = (mode === 'far' ? 4 : 2.1) + this.camPitch * dist
      const want = new THREE.Vector3(p.x - lx * dist, p.y + height, p.z - lz * dist)
      // 少し遅れて追いかける（ドラッグ中はすぐに）
      this.camPos.lerp(want, dragging ? 1 : 1 - Math.exp(-dt * 6))
      // トンネルの天井・高架の床をすり抜けないよう、車より極端に高く／低くしない
      // 横から見るときは、高架の壁（約1m）に隠れないように少し高くする
      const minY = p.y + 0.8 + 1.2 * Math.abs(Math.sin(this.camYaw))
      this.camPos.y = Math.min(Math.max(this.camPos.y, minY), p.y + Math.max(height, minY - p.y) + 1)
      this.camera.position.copy(this.camPos)
      this.camLook.set(p.x + lx * 4, p.y + 1.1, p.z + lz * 4)
    }
    // ぶつかったときの揺れ
    if (this.player.crashed > 0) {
      const a = this.player.crashed * 0.25
      this.camera.position.x += (Math.random() - 0.5) * a
      this.camera.position.y += (Math.random() - 0.5) * a
    }
    this.camera.lookAt(this.camLook)
    // スピード感（速いほど視野を広く）
    const fov = 62 + Math.min(18, speed * 0.22)
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * Math.min(1, dt * 3)
      this.camera.updateProjectionMatrix()
    }
  }

  private updateHud(): void {
    this.stats.frames++
    const now = this.time
    if (now - this.stats.last < 0.25) return
    const elapsed = now - this.stats.last
    hud.fps = Math.round(this.stats.frames / elapsed)
    this.stats.frames = 0
    this.stats.last = now
    const info = this.renderer.info.render
    hud.drawCalls = info.calls
    hud.triangles = info.triangles
    hud.mobVisible = this.traffic.visibleCount
    hud.buildings = this.buildings.buildingCount
    hud.lod2 = this.buildings.lod2Count
    hud.problem = this.buildings.problem
    hud.clock = this.clock.label

    const kmh = this.player.speed * 3.6
    hud.speedKmh = Math.round(Math.abs(kmh))
    hud.gear = kmh < -1 ? 'R' : 'D'
    const e = this.player.edge
    hud.limit = e ? e.limit : 0
    hud.roadName = e ? e.name || e.ref || (e.kind === 'motorway' ? '首都高速' : '一般道') : '道路外'
    // 速度超過の検知（制限 +0km/h を超えたら警告、1回の超過を1件と数える）
    const over = !!e && Math.abs(kmh) > e.limit
    if (over && !hud.overSpeed && now - this.overSince > 2) {
      hud.violations++
      recordViolation('速度超過', `${hud.roadName}（制限${e!.limit}km/h・${hud.speedKmh}km/h）`)
    }
    if (!over && hud.overSpeed) this.overSince = now
    hud.overSpeed = over
    if (hud.violationText && this.time > this.violationUntil) hud.violationText = ''
  }

  dispose(): void {
    this.savePosition()
    window.removeEventListener('pagehide', this.savePosition)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.reflection?.dispose()
    setBodyEnvMap(null)
    this.resizeObserver?.disconnect()
    this.input.dispose()
    this.renderer?.domElement.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.onPointerUp)
    this.buildings?.dispose()
    ui.worldMap = null
    ui.mapLive = null
    ui.findJump = null
    ui.jumpTo = null
    hud.mapOpen = false
    this.conn?.close()
    this.composer?.dispose()
    this.renderer?.dispose()
    this.renderer?.domElement.remove()
  }
}
