/** トンネル内で側面標識を内側へ寄せる量。看板一枚分を基本に、板の外側の縁が
 *  壁（路面端+0.15m）に埋まる場合は縁が壁の0.05m内側に収まるまで寄せる。
 *  offset は通常時の路面端から標識中心までの距離 */
function tunnelShift(size: number, offset: number): number {
  return Math.max(size, offset - 0.1 + size / 2)
}

/**
 * 規制標識（道路の規制から自動で作る）。
 *
 *   最高速度（JARTIC の規制がある道路だけ。法定速度の道路には立てない）
 *   駐車禁止・駐停車禁止・路線バス等専用／優先通行帯・転回禁止（時間帯があれば補助標識「8-20」）
 *   一方通行・車両進入禁止（一方通行の出口側）・止まれ・指定方向外進行禁止（進める向きの矢印）
 *
 * 警戒標識（黄色菱形）も同じ仕組みで立てる: 合流交通あり（一方通行同士の鋭角合流のみ）、
 * 車線数減少・幅員減少（直進継続先で減る所。信号交差点・分岐・右折レーン疑いは除く）、
 * 急カーブ（一般道のみ。首都高は RoadBuilder の壁面菱形が担当し重複させない）、
 * 信号機あり（幹線で信号の手前が屈曲している所のみ）。判定は warningSigns.ts。
 * 横断歩道ありは無信号横断歩道のデータが無いため立てない。
 *
 * 同じ標識は、同じ向きで一定の距離（最高速度 220m、駐車禁止 120m など）をあけて、進む向きの左側に立てる。
 * トンネル内では左脇の位置のままだと壁の外側に出て見えなくなるため、看板一枚分
 * （壁に埋まる分はさらに）内側へ寄せて立てる。首都高の最高速度も同様に寄せ、
 * 柱は壁の上ではなく路面まで伸ばす。
 * 標識の絵は1枚の画像（アトラス）にまとめ、1km 四方ごとに InstancedMesh 2つ（標識・柱）で描く。
 */
import * as THREE from 'three'
import { showTile } from './frontFilter.ts'
import { RoadNetwork, junctionsOf, roadsideBlock, turnType, type Edge } from '@shutoko/shared'
import {
  advanceFor, approachBend, curveEvents, curveThreshold, isMajorKind, kindRank, laneDecision,
  leftAngle, mergeDecision, mergeMainScore, signalDecision, warningSuppressed,
  type Heading, type PlacedWarning,
} from './warningSigns.ts'

const COLS = 16
const CELL = 128
const TILE = 1000

interface SignInst {
  key: string
  x: number
  y: number
  z: number
  /** 標識の面が向く方向（来る車の方） */
  yaw: number
  w: number
  h: number
}

interface PoleInst {
  x: number
  y: number
  z: number
  h: number
}

interface Tile {
  key: string
  cx: number
  cz: number
  group: THREE.Group
}

/** 補助標識の文字（800, 2000 → 「8-20」） */
function timeText(t: [number, number]): string {
  const f = (v: number) => {
    const h = Math.floor(v / 100), m = v % 100
    return m ? `${h}:${String(m).padStart(2, '0')}` : `${h}`
  }
  return `${f(t[0])}-${f(t[1])}`
}

export class RegSigns {
  readonly root = new THREE.Group()
  readonly counts: Record<string, number> = {}
  /** トンネル内で壁の内側へ寄せた標識の数 */
  tunnelCount = 0
  private tiles: Tile[] = []
  private keys = new Map<string, number>()
  private signs: SignInst[] = []
  private poles: PoleInst[] = []
  /** 同じ標識を近くに重ねないための升目（key → 置いた場所） */
  private placed = new Map<string, Map<number, { x: number; z: number; fx: number; fz: number }[]>>()
  /** 警戒標識の設置場所（種類を問わず近接で重ねないため） */
  private warnPlaced: PlacedWarning[] = []
  private material: THREE.MeshStandardMaterial
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.5, metalness: 0.6 })
  private glow = { value: 0.15 }
  private smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
  private plannedGround = new Set<number>()
  private plannedEdges = new Set<number>()
  private registered = new Set<number>()
  private degree = new Map<number, number>()
  private onewayFrom = new Map<number, Edge[]>()
  private atlasRows = 1

  constructor(private net: RoadNetwork) {
    this.collect()
    const atlas = this.drawAtlas()
    this.material = new THREE.MeshStandardMaterial({
      map: atlas,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.55,
    })
    const rows = Math.max(1, Math.ceil(this.keys.size / COLS))
    this.atlasRows = rows
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uGlow = this.glow
      shader.vertexShader = 'attribute float aCell;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        float sc = mod(aCell, ${COLS}.0);
        float sr = floor(aCell / ${COLS}.0);
        vMapUv = vec2((sc + uv.x) / ${COLS}.0, 1.0 - (sr + 1.0 - uv.y) / ${rows}.0);`,
      )
      shader.fragmentShader = 'uniform float uGlow;\n' + shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // 裏は灰色の板。表は夜に少し光って見える（反射材）
        if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.4);
        else totalEmissiveRadiance += diffuseColor.rgb * uGlow;`,
      )
    }
    this.buildMeshes()
  }

  get total(): number {
    return this.signs.length
  }

  /** メモリ計測用: 保持しているタイル数（全タイル分を最初に作る） */
  get retainedTileCount(): number {
    return this.tiles.length
  }

  // ---------------------------------------------------------------
  // どこにどの標識を立てるか
  // ---------------------------------------------------------------
  private collect(onlyGround?: Edge[], onlyEdges?: Edge[]): void {
    const net = this.net
    for (const e of onlyGround ?? net.groundEdges) {
      if (this.plannedGround.has(e.id)) continue
      this.plannedGround.add(e.id)
      if (e.length < 10) continue
      // 最高速度（規制がある道路だけ）
      if (e.limitSrc > 0) this.along(e, `speed:${e.limit}`, 220, Math.min(15, e.length / 2), 0.62)
      // 駐車禁止・駐停車禁止
      if (e.noParking) {
        this.along(e, e.noParking === 2 ? 'nostop' : 'nopark', 120, Math.min(25, e.length / 2), 0.6, e.noParkingTime)
      }
      // 路線バス等専用・優先通行帯
      if (e.busLane) this.along(e, e.busLane === 1 ? 'bus' : 'busP', 150, Math.min(20, e.length / 2), 0.62, e.busTime, 0.75)
      // 転回禁止
      if (e.noUturn) this.along(e, 'nouturn', 250, Math.min(35, e.length / 2), 0.6)
      // 一方通行（入口の近く）
      if (e.oneway && e.reverseOf < 0) this.along(e, 'oneway', 100, Math.min(8, e.length / 2), 0.6)
      // 止まれ（停止線の手前）
      if (e.stopSign) this.place(e, Math.max(0, e.length - 3), 'stop', 15, 0.8)
      // 指定方向外進行禁止（進める向きの矢印）
      if (e.turnBans.length && e.length > 15) {
        const allowed = new Set<string>()
        for (const id of e.next) {
          if (e.turnBans.some((b) => b.to === id)) continue
          const ne = net.allEdgeById(id)
          if (!ne) continue
          const t = turnType(e, ne)
          if (t !== 'U') allowed.add(t)
        }
        const k = ['L', 'S', 'R'].filter((c) => allowed.has(c)).join('')
        const time = e.turnBans.find((b) => b.t)?.t
        if (k) this.place(e, Math.max(0, e.length - 12), `turn:${k}`, 20, 0.62, time)
      }
      // 警戒標識（合流・車線減少・急カーブ・信号機あり）
      this.warnings(e)
    }
    // 車両進入禁止: 一方通行の出口（逆向きに入ろうとする車に見える向き）
    if (!onlyEdges) {
      for (const e of net.edges) this.registerEdge(e)
    }
    const degree = this.degree
    const onewayFrom = this.onewayFrom
    const dir = (e: Edge, end: boolean) => {
      const i = end ? e.pointCount - 2 : 0
      return Math.atan2(e.zs[i + 1] - e.zs[i], e.xs[i + 1] - e.xs[i])
    }
    for (const e of onlyEdges ?? net.edges) {
      if (this.plannedEdges.has(e.id)) continue
      this.plannedEdges.add(e.id)
      // 交差点（3本以上の道路が集まる所）だけ
      if (e.kind === 'motorway' || !e.oneway || e.length < 12 || (degree.get(e.to) ?? 0) < 3) continue
      const a = dir(e, true)
      if ((onewayFrom.get(e.to) ?? []).some((f) => Math.cos(dir(f, false) - a) > 0.8)) continue
      // トンネル内では壁の外側に出ないよう内側へ寄せる（右側に立つので符号は逆）
      const shift = e.tunnel ? tunnelShift(0.62, 0.7) : 0
      // 右側が中央分離帯や交差点の中になる所は、反対側の歩道に立てる（そこも駄目なら立てない）
      const lat = e.width / 2 + 0.7 - shift
      if (!this.findClear(e, e.length - 4, lat) && !this.findClear(e, e.length - 4, -lat)) continue
      // 逆向きに来る車から見て左側・こちら向き
      this.add('noentry', this.smp.x, this.smp.y, this.smp.z, -this.smp.dx, -this.smp.dz, 0.62, 25, undefined, 2.45, 1, e.tunnel)
    }
    // 首都高の最高速度（左の壁の上。トンネル内は看板一枚分内側へ寄せ、柱は路面まで伸ばす）
    for (const e of onlyEdges ? onlyEdges.filter((v) => v.kind === 'motorway') : net.simEdges) {
      if (e.limitSrc === 0 || e.length < 30) continue
      for (let s = Math.min(30, e.length / 2); s < e.length; s += 400) {
        const shift = e.tunnel ? tunnelShift(1.1, 0.25) : 0
        net.sample(e, s, -(e.width / 2 + 0.25 - shift), this.smp)
        if (e.tunnel) {
          this.add(`speed:${e.limit}`, this.smp.x, this.smp.y, this.smp.z, this.smp.dx, this.smp.dz, 1.1, 650, undefined, 3.4, 1, true)
        } else {
          this.add(`speed:${e.limit}`, this.smp.x, this.smp.y + 1.0, this.smp.z, this.smp.dx, this.smp.dz, 1.1, 650, undefined, 2.4)
        }
      }
    }
  }

  private registerEdge(e: Edge): void {
    if (e.kind === 'motorway' || this.registered.has(e.id)) return
    this.registered.add(e.id)
    this.degree.set(e.from, (this.degree.get(e.from) ?? 0) + 1)
    this.degree.set(e.to, (this.degree.get(e.to) ?? 0) + 1)
    if (e.oneway) {
      const l = this.onewayFrom.get(e.from)
      if (l) l.push(e)
      else this.onewayFrom.set(e.from, [e])
    }
  }

  private unregisterEdge(e: Edge): void {
    if (e.kind === 'motorway' || !this.registered.delete(e.id)) return
    for (const node of [e.from, e.to]) {
      const v = (this.degree.get(node) ?? 1) - 1
      if (v > 0) this.degree.set(node, v)
      else this.degree.delete(node)
    }
    if (e.oneway) {
      const l = this.onewayFrom.get(e.from)
      if (l) {
        const kept = l.filter((f) => f.id !== e.id)
        if (kept.length) this.onewayFrom.set(e.from, kept)
        else this.onewayFrom.delete(e.from)
      }
    }
  }

  /** 走行中に常駐した詳細エッジ分の規制標識を足す */
  addEdges(added: Edge[], addedGround: Edge[]): void {
    if (!added.length && !addedGround.length) return
    for (const e of added) if (!this.plannedEdges.has(e.id)) this.registerEdge(e)
    const signFrom = this.signs.length
    const poleFrom = this.poles.length
    const keyFrom = this.keys.size
    this.collect(addedGround, added)
    if (this.signs.length === signFrom && this.poles.length === poleFrom) return
    if (this.keys.size !== keyFrom) this.refreshAtlas()
    const dirty = new Set<string>()
    for (let i = signFrom; i < this.signs.length; i++) dirty.add(`${Math.floor(this.signs[i].x / TILE)}_${Math.floor(this.signs[i].z / TILE)}`)
    for (let i = poleFrom; i < this.poles.length; i++) dirty.add(`${Math.floor(this.poles[i].x / TILE)}_${Math.floor(this.poles[i].z / TILE)}`)
    this.buildMeshes(dirty)
  }

  /** 遠ざかった規制標識を捨てる。首都高分は粗グラフとして残る位置でも、表示タイルは距離で消える */
  evictFar(x: number, z: number, keepRadius: number, evicted: Edge[]): void {
    for (const e of evicted) {
      this.plannedEdges.delete(e.id)
      this.unregisterEdge(e)
    }
    for (const e of evicted) {
      this.plannedGround.delete(e.id)
      if (e.reverseId >= 0) this.plannedGround.delete(e.reverseId)
    }
    const keep = keepRadius + 1000
    for (const e of this.net.edges) {
      if (Math.hypot(e.cx - x, e.cz - z) - e.radius > keep) {
        this.plannedEdges.delete(e.id)
        this.plannedGround.delete(e.id)
        if (e.reverseId >= 0) this.plannedGround.delete(e.reverseId)
      }
    }
    for (const e of this.net.groundEdges) {
      if (Math.hypot(e.cx - x, e.cz - z) - e.radius > keep) this.plannedGround.delete(e.id)
    }
    const before = this.signs.length + this.poles.length
    this.signs = this.signs.filter((v) => Math.hypot(v.x - x, v.z - z) <= keep)
    this.poles = this.poles.filter((v) => Math.hypot(v.x - x, v.z - z) <= keep)
    this.warnPlaced = this.warnPlaced.filter((v) => Math.hypot(v.x - x, v.z - z) <= keep)
    for (const [key, m] of this.placed) {
      for (const [cell, list] of m) {
        const kept = list.filter((v) => Math.hypot(v.x - x, v.z - z) <= keep)
        if (kept.length) m.set(cell, kept)
        else m.delete(cell)
      }
      if (!m.size) this.placed.delete(key)
    }
    if (this.signs.length + this.poles.length === before) return
    const dirty = new Set<string>()
    for (const t of this.tiles) if (Math.hypot(t.cx - x, t.cz - z) > keep) dirty.add(t.key)
    // 残るタイルのうち、捨てた標識を含んでいた境界タイルも作り直す
    for (const t of this.tiles) if (Math.hypot(t.cx - x, t.cz - z) <= keep + TILE) dirty.add(t.key)
    this.buildMeshes(dirty)
  }

  private refreshAtlas(): void {
    const rows = Math.max(1, Math.ceil(this.keys.size / COLS))
    const atlas = this.drawAtlas()
    if (rows === this.atlasRows) {
      const old = this.material.map
      this.material.map = atlas
      this.material.needsUpdate = true
      old?.dispose()
      return
    }
    this.atlasRows = rows
    const oldMat = this.material
    this.material = new THREE.MeshStandardMaterial({ map: atlas, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.55 })
    const glow = this.glow
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uGlow = glow
      shader.vertexShader = 'attribute float aCell;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        float sc = mod(aCell, ${COLS}.0);
        float sr = floor(aCell / ${COLS}.0);
        vMapUv = vec2((sc + uv.x) / ${COLS}.0, 1.0 - (sr + 1.0 - uv.y) / ${rows}.0);`,
      )
      shader.fragmentShader = 'uniform float uGlow;\n' + shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.4);
        else totalEmissiveRadiance += diffuseColor.rgb * uGlow;`,
      )
    }
    // rows はシェーダー文字列に埋め込まれるが、three の既定キャッシュキーは
    // onBeforeCompile のソース文字列のため行数が違っても同一プログラムが
    // 再利用され標識がずれる。行数をキーに含める
    this.material.customProgramCacheKey = () => `reg-signs-${rows}`
    oldMat.map?.dispose()
    oldMat.dispose()
    this.buildMeshes(new Set(this.tiles.map((t) => t.key)))
  }

  /** エッジに沿って、間隔 gap をあけて立てる */
  private along(e: Edge, key: string, gap: number, first: number, size: number, time?: [number, number], hFactor = 1): void {
    for (let s = first; s < e.length; s += gap) this.place(e, s, key, gap * 0.85, size, time, hFactor)
  }

  /** smp の位置に立ててよいか（交差点の床・横断歩道・車道の上・中央分離帯の中は不可。橋とトンネルは平面で判定できないので見ない） */
  private clear(e: Edge): boolean {
    if (e.bridge || e.tunnel) return true
    return !junctionsOf(this.net).contains(this.smp.x, this.smp.z) && !roadsideBlock(this.net, this.smp.x, this.smp.z)
  }

  /** 距離 s・横位置 lat から前後 15m の範囲で、立ててよい一番近い所を smp に入れる（なければ false） */
  private findClear(e: Edge, s: number, lat: number): boolean {
    for (let d = 0; d <= 15; d += 1.5) {
      for (const at of d ? [s - d, s + d] : [s]) {
        if (at < 0 || at > e.length) continue
        this.net.sample(e, at, lat, this.smp)
        if (this.clear(e)) return true
      }
    }
    return false
  }

  /** 進む向きの左側（歩道の上。トンネル内は壁の内側）に立てる。前後 15m に立てられる所がなければ立てない */
  private place(e: Edge, s: number, key: string, gap: number, size: number, time?: [number, number], hFactor = 1): void {
    const shift = e.tunnel ? tunnelShift(size, 0.7) : 0
    if (!this.findClear(e, s, -(e.width / 2 + 0.7 - shift))) return
    this.add(key, this.smp.x, this.smp.y, this.smp.z, this.smp.dx, this.smp.dz, size, gap, time, 2.45, hFactor, e.tunnel)
  }

  // ---------------------------------------------------------------
  // 警戒標識（判定は warningSigns.ts。ここは事実集めと配置だけ）
  // ---------------------------------------------------------------

  /** エッジの始点・終点での向き（長さ0の区間は飛ばす） */
  private endHeading(e: Edge, end: boolean): Heading {
    const n = e.pointCount
    for (let k = 0; k < n - 1; k++) {
      const i = end ? n - 2 - k : k
      const dx = e.xs[i + 1] - e.xs[i]
      const dz = e.zs[i + 1] - e.zs[i]
      const l = Math.hypot(dx, dz)
      if (l > 0.01) return { dx: dx / l, dz: dz / l }
    }
    return { dx: 1, dz: 0 }
  }

  private headingAtS(e: Edge, s: number): Heading {
    this.net.sample(e, Math.max(0, Math.min(e.length, s)), 0, this.smp)
    const l = Math.hypot(this.smp.dx, this.smp.dz)
    return l > 0.01 ? { dx: this.smp.dx / l, dz: this.smp.dz / l } : this.endHeading(e, s > e.length / 2)
  }

  private pointAtS(e: Edge, s: number): { x: number; z: number } {
    this.net.sample(e, Math.max(0, Math.min(e.length, s)), 0, this.smp)
    return { x: this.smp.x, z: this.smp.z }
  }

  /** 警戒標識を左側に立てる。同じ向きで25m以内に別の警戒標識があれば重ねない */
  private placeWarn(e: Edge, s: number, key: string, gap: number): void {
    const size = 0.72
    const shift = e.tunnel ? tunnelShift(size, 0.7) : 0
    if (!this.findClear(e, s, -(e.width / 2 + 0.7 - shift))) return
    const { x, y, z, dx, dz } = this.smp
    if (this.nearPlaced(key, x, z, dx, dz, gap)) return
    if (warningSuppressed(this.warnPlaced, x, z, dx, dz)) return
    this.warnPlaced.push({ x, z, fx: dx, fz: dz })
    this.add(key, x, y, z, dx, dz, size, gap, undefined, 2.45, 1, e.tunnel)
  }

  private warnings(e: Edge): void {
    if (!isMajorKind(e.kind)) return
    // 優先順: 合流 → 車線減少 → 急カーブ → 信号機あり（近接時は先に置いた方を残す）
    this.mergeAsMain(e)
    this.mergeAsOutgoing(e)
    this.laneFrom(e)
    this.laneInto(e)
    this.curveWarn(e)
    this.signalWarn(e)
  }

  /** e を本線候補として、合流点の手前に合流交通ありを立てる */
  private mergeAsMain(e: Edge): void {
    if (!e.oneway || e.length < 45 || e.signal >= 0 || e.stopSign) return
    const net = this.net
    const eh = this.endHeading(e, true)
    // 直進継続先と、交差する流出の有無
    let out: Edge | undefined
    let outAngle = Infinity
    for (const id of e.next) {
      const f = net.allEdgeById(id)
      if (!f || f.kind === 'motorway') continue
      const a = leftAngle(eh, this.endHeading(f, false))
      if (isMajorKind(f.kind) && Math.abs(a) > 1.15) return // 交差点
      if (f.oneway && isMajorKind(f.kind) && f.length >= 25 && Math.abs(a) < Math.abs(outAngle)) {
        out = f
        outAngle = a
      }
    }
    if (!out || Math.abs(outAngle) > 0.5) return
    const oh = this.endHeading(out, false)
    const mainScore = mergeMainScore(e.simLanes, kindRank(e.kind), outAngle)
    const mainPt = this.pointAtS(e, e.length - Math.min(25, e.length / 2))
    // 合流相手は継続先への流入（e 以外）。格の高い相手から見る
    const others: Edge[] = []
    for (const id of out.prev) {
      if (id === e.id) continue
      const o = net.allEdgeById(id)
      if (o && o.kind !== 'motorway') others.push(o)
    }
    others.sort((a, b) => kindRank(b.kind) - kindRank(a.kind) || b.simLanes - a.simLanes)
    for (const o of others) {
      if (!isMajorKind(o.kind)) continue // 細い道の出入りは合流標識の対象にしない
      if (o.signal >= 0 || o.stopSign) return // 制御された交差点
      if (!o.oneway || o.length < 25) continue
      const oeh = this.endHeading(o, true)
      if (Math.abs(leftAngle(eh, oeh)) > 1.15) return // 交差交通がある = 交差点
      const otherScore = mergeMainScore(o.simLanes, kindRank(o.kind), leftAngle(oeh, oh))
      const oPt = this.pointAtS(o, o.length - Math.min(25, o.length / 2))
      // 本線の右方向 (-dz, dx) への射影が正なら、合流側は右にいる
      const lateral = (oPt.x - mainPt.x) * -eh.dz + (oPt.z - mainPt.z) * eh.dx
      const side = mergeDecision({
        mainHeading: eh,
        otherHeading: oeh,
        otherLateral: lateral,
        mainToOutAngle: outAngle,
        otherToOutAngle: leftAngle(oeh, oh),
        crossTraffic: false,
        crossOutgoing: false,
        controlled: false,
        designatedMain: mainScore > otherScore || (mainScore === otherScore && e.id < o.id),
      })
      if (!side) continue
      this.placeWarn(e, Math.max(15, e.length - advanceFor(e.limit)), `warnMerge:${side}`, 80)
      return
    }
  }

  /** e が合流先の継続路のとき、流入側を本線候補として評価し直す（タイル追加で継続路が後から来た場合） */
  private mergeAsOutgoing(e: Edge): void {
    if (!e.oneway || e.length < 25) return
    for (const id of e.prev) {
      const p = this.net.allEdgeById(id)
      if (p && isMajorKind(p.kind)) this.mergeAsMain(p)
    }
  }

  /** e から直進継続先への車線減少・幅員減少 */
  private laneFrom(e: Edge): void {
    const eh = this.endHeading(e, true)
    let best: Edge | undefined
    let bestAngle = Infinity
    for (const id of e.next) {
      const f = this.net.allEdgeById(id)
      if (!f || !isMajorKind(f.kind)) continue
      const a = Math.abs(leftAngle(eh, this.endHeading(f, false)))
      if (a < bestAngle) {
        bestAngle = a
        best = f
      }
    }
    if (best && bestAngle <= 0.35) this.laneTransition(e, best)
  }

  /** e へ入ってくる側からの車線減少・幅員減少（タイル追加で先が後から来た場合） */
  private laneInto(e: Edge): void {
    for (const id of e.prev) {
      const p = this.net.allEdgeById(id)
      if (p && isMajorKind(p.kind)) this.laneTransition(p, e)
    }
  }

  private laneTransition(p: Edge, f: Edge): void {
    if (p.signal >= 0 || p.stopSign || p.length < 40 || f.length < 40) return
    const ph = this.endHeading(p, true)
    const straightAngle = leftAngle(ph, this.endHeading(f, false))
    if (Math.abs(straightAngle) > 0.35) return
    // ほかに直進に近い流出があれば分岐（車線が分かれるだけ）
    let fork = false
    for (const id of p.next) {
      if (id === f.id) continue
      const o = this.net.allEdgeById(id)
      if (o && isMajorKind(o.kind) && Math.abs(leftAngle(ph, this.endHeading(o, false))) <= 0.5) fork = true
    }
    // 中心線の横ずれ（前後30m地点で測る。前後が曲がっている所では測れないものとする）
    let centerShift: number | null = null
    const bendP = Math.abs(leftAngle(this.headingAtS(p, p.length - 30), ph))
    const bendF = Math.abs(leftAngle(this.endHeading(f, false), this.headingAtS(f, 30)))
    if (Math.abs(straightAngle) <= 0.2 && bendP <= 0.25 && bendF <= 0.25) {
      const pp = this.pointAtS(p, p.length - 30)
      const fp = this.pointAtS(f, 30)
      centerShift = (fp.x - pp.x) * -ph.dz + (fp.z - pp.z) * ph.dx
    }
    const dirWidth = (v: Edge) => (v.oneway ? v.width : v.width / 2)
    const d = laneDecision({
      fromSimLanes: p.simLanes,
      toSimLanes: f.simLanes,
      fromDirWidth: dirWidth(p),
      toDirWidth: dirWidth(f),
      centerShift,
      straightAngle,
      signalized: false,
      sameOneway: p.oneway === f.oneway,
      sameRoad: p.kind === f.kind || (!!p.name && p.name === f.name) || (!!p.ref && p.ref === f.ref),
      oddLanes: !p.oneway && (p.lanes % 2 === 1 || f.lanes % 2 === 1),
      fork,
      fromLength: p.length,
      toLength: f.length,
    })
    if (!d) return
    const key = d.type === 'lane' ? `warnLane:${d.side}` : 'warnNarrow'
    this.placeWarn(p, Math.max(15, p.length - advanceFor(p.limit)), key, 80)
  }

  /** 一般道の急カーブ（首都高は RoadBuilder の壁面菱形・シェブロンが担当） */
  private curveWarn(e: Edge): void {
    if (e.length < 90 || e.limit < 30 || e.pointCount < 3) return
    for (const ev of curveEvents(e.xs, e.zs, e.cum, e.length, curveThreshold(e.limit))) {
      // エッジ端の屈曲は前後の交差点での曲がりと区別できないため立てない
      if (ev.sCenter < 25 || ev.sCenter > e.length - 25) continue
      if (e.signal >= 0 && ev.sStart > e.length - 60) continue
      const s = ev.sStart - advanceFor(e.limit)
      if (s < 12 && ev.sStart - 12 < 25) continue // カーブの手前に置く場所が無い
      this.placeWarn(e, Math.max(12, s), `warnCurve:${ev.dir}`, 150)
    }
  }

  /** 信号機あり（幹線で、信号の手前が屈曲している所のみ） */
  private signalWarn(e: Edge): void {
    if (e.signal < 0 || e.innerSignal || e.length < 110 || e.limit < 40) return
    const bend = approachBend(e.xs, e.zs, e.cum, e.length)
    if (!signalDecision({
      kind: e.kind, limit: e.limit, length: e.length,
      bendAngle: bend.angle, bendFromEnd: e.length - bend.sPeak,
    })) return
    // 屈曲の手前、かつ信号の55m以上手前に立てる
    const s = Math.max(12, Math.min(e.length - 55, bend.sPeak - 40))
    this.placeWarn(e, s, 'warnSignal', 250)
  }

  /** 同じ標識が、同じ向きで gap 以内にあるか */
  private nearPlaced(key: string, x: number, z: number, fx: number, fz: number, gap: number): boolean {
    const m = this.placed.get(key)
    if (!m) return false
    const g = Math.max(20, gap)
    const cx = Math.floor(x / g), cz = Math.floor(z / g)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const p of m.get((cx + dx + 32768) * 65536 + (cz + dz + 32768)) ?? []) {
          if (p.fx * fx + p.fz * fz > 0.6 && Math.hypot(p.x - x, p.z - z) < gap) return true
        }
      }
    }
    return false
  }

  private add(
    key: string, x: number, y: number, z: number, fx: number, fz: number, size: number, gap: number,
    time?: [number, number], height = 2.45, hFactor = 1, tunnel = false,
  ): void {
    // 同じ標識が、同じ向きで近くにあれば立てない
    if (this.nearPlaced(key, x, z, fx, fz, gap)) return
    const g = Math.max(20, gap)
    let m = this.placed.get(key)
    if (!m) this.placed.set(key, (m = new Map()))
    const cx = Math.floor(x / g), cz = Math.floor(z / g)
    const k = (cx + 32768) * 65536 + (cz + 32768)
    let l = m.get(k)
    if (!l) m.set(k, (l = []))
    l.push({ x, z, fx, fz })

    const yaw = Math.atan2(-fx, -fz)
    const h = size * hFactor
    this.sign(key, x, y + height, z, yaw, size, h)
    let top = height + h / 2
    let bottom = height - h / 2
    if (time) {
      // 補助標識（時間帯）
      const tk = `time:${timeText(time)}`
      this.sign(tk, x, y + bottom - 0.2, z, yaw, size * 0.95, size * 0.36)
      bottom -= 0.42
    }
    void bottom
    top = Math.max(top, height + 0.1)
    // 柱は標識の少し後ろ
    this.poles.push({ x: x + fx * 0.06, y, z: z + fz * 0.06, h: top })
    const name = key.split(':')[0]
    this.counts[name] = (this.counts[name] ?? 0) + 1
    if (tunnel) this.tunnelCount++
  }

  private sign(key: string, x: number, y: number, z: number, yaw: number, w: number, h: number): void {
    if (!this.keys.has(key)) this.keys.set(key, this.keys.size)
    this.signs.push({ key, x, y, z, yaw, w, h })
  }

  // ---------------------------------------------------------------
  // 標識の絵（アトラス）
  // ---------------------------------------------------------------
  private drawAtlas(): THREE.CanvasTexture {
    const rows = Math.max(1, Math.ceil(this.keys.size / COLS))
    const c = document.createElement('canvas')
    c.width = COLS * CELL
    c.height = rows * CELL
    const ctx = c.getContext('2d')!
    for (const [key, i] of this.keys) {
      ctx.save()
      ctx.translate((i % COLS) * CELL, Math.floor(i / COLS) * CELL)
      drawSign(ctx, key)
      ctx.restore()
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    return tex
  }

  // ---------------------------------------------------------------
  // 1km 四方ごとに InstancedMesh
  // ---------------------------------------------------------------
  private buildMeshes(onlyKeys?: Set<string>): void {
    const byTile = new Map<string, { signs: SignInst[]; poles: PoleInst[] }>()
    const tileOf = (x: number, z: number) => {
      const k = `${Math.floor(x / TILE)}_${Math.floor(z / TILE)}`
      let t = byTile.get(k)
      if (!t) byTile.set(k, (t = { signs: [], poles: [] }))
      return t
    }
    if (onlyKeys) {
      const kept: Tile[] = []
      for (const t of this.tiles) {
        if (!onlyKeys.has(t.key)) { kept.push(t); continue }
        t.group.traverse((o) => { (o as THREE.Mesh).geometry?.dispose?.(); (o as THREE.InstancedMesh).dispose?.() })
        this.root.remove(t.group)
      }
      this.tiles = kept
    }
    for (const s of this.signs) {
      const k = `${Math.floor(s.x / TILE)}_${Math.floor(s.z / TILE)}`
      if (!onlyKeys || onlyKeys.has(k)) tileOf(s.x, s.z).signs.push(s)
    }
    for (const p of this.poles) {
      const k = `${Math.floor(p.x / TILE)}_${Math.floor(p.z / TILE)}`
      if (!onlyKeys || onlyKeys.has(k)) tileOf(p.x, p.z).poles.push(p)
    }
    const plane = new THREE.PlaneGeometry(1, 1)
    const box = new THREE.BoxGeometry(1, 1, 1)
    box.translate(0, 0.5, 0)
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    for (const [k, t] of byTile) {
      const [tx, tz] = k.split('_').map(Number)
      const group = new THREE.Group()
      if (t.signs.length) {
        const geo = plane.clone()
        const cells = new Float32Array(t.signs.length)
        const mesh = new THREE.InstancedMesh(geo, this.material, t.signs.length)
        t.signs.forEach((s, i) => {
          e.set(0, s.yaw, 0)
          q.setFromEuler(e)
          p.set(s.x, s.y, s.z)
          sc.set(s.w, s.h, 1)
          m.compose(p, q, sc)
          mesh.setMatrixAt(i, m)
          cells[i] = this.keys.get(s.key)!
        })
        geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 1))
        mesh.computeBoundingSphere()
        group.add(mesh)
      }
      if (t.poles.length) {
        const mesh = new THREE.InstancedMesh(box, this.poleMat, t.poles.length)
        t.poles.forEach((s, i) => {
          m.compose(p.set(s.x, s.y, s.z), q.identity(), sc.set(0.07, s.h, 0.07))
          mesh.setMatrixAt(i, m)
        })
        mesh.computeBoundingSphere()
        mesh.castShadow = true
        group.add(mesh)
      }
      this.root.add(group)
      this.tiles.push({ key: k, cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group })
    }
    // placed は走行中の追加で重複を避けるため保持し、evictFar で遠方分を捨てる
  }

  /** 近くのタイルだけ表示する */
  update(x: number, z: number, radius: number): void {
    const r = radius + TILE * 0.71
    for (const t of this.tiles) showTile(this.root, t.group, Math.hypot(t.cx - x, t.cz - z) < r)
  }

  setNight(night: number): void {
    this.glow.value = 0.12 + 0.5 * night
  }
}

// ---------------------------------------------------------------
// 標識の絵（1マス 128px）
// ---------------------------------------------------------------
const RED = '#d0202a'
const BLUE = '#1f4fa8'

function disk(ctx: CanvasRenderingContext2D, color: string, ring?: string) {
  const c = CELL / 2
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(c, c, c - 3, 0, Math.PI * 2)
  ctx.fill()
  if (ring) {
    ctx.fillStyle = ring
    ctx.beginPath()
    ctx.arc(c, c, c - 6, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(c, c, ring ? c - 19 : c - 6, 0, Math.PI * 2)
  ctx.fill()
}

function arrow(ctx: CanvasRenderingContext2D, dir: 'S' | 'L' | 'R', color = '#ffffff') {
  const c = CELL / 2
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = 11
  ctx.lineCap = 'butt'
  ctx.beginPath()
  if (dir === 'S') {
    ctx.moveTo(c, c + 38)
    ctx.lineTo(c, c - 18)
    ctx.stroke()
    head(ctx, c, c - 40, -Math.PI / 2)
  } else {
    const s = dir === 'L' ? -1 : 1
    ctx.moveTo(c, c + 38)
    ctx.lineTo(c, c + 2)
    ctx.quadraticCurveTo(c, c - 12, c + s * 14, c - 12)
    ctx.lineTo(c + s * 22, c - 12)
    ctx.stroke()
    head(ctx, c + s * 40, c - 12, s < 0 ? Math.PI : 0)
  }
}

function head(ctx: CanvasRenderingContext2D, x: number, y: number, ang: number) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(ang)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(-22, -15)
  ctx.lineTo(-22, 15)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function text(ctx: CanvasRenderingContext2D, s: string, y: number, px: number, color: string, maxW = CELL - 20) {
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  let size = px
  const font = (v: number) => `bold ${v}px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif`
  ctx.font = font(size)
  while (ctx.measureText(s).width > maxW && size > 8) ctx.font = font((size -= 2))
  ctx.fillText(s, CELL / 2, y)
}

const WARN_YELLOW = '#f5c400'
const INK = '#151515'

/** 警戒標識の黄色菱形（白縁・黒枠） */
function diamond(ctx: CanvasRenderingContext2D) {
  const c = CELL / 2
  const path = (r: number) => {
    ctx.beginPath()
    ctx.moveTo(c, c - r)
    ctx.lineTo(c + r, c)
    ctx.lineTo(c, c + r)
    ctx.lineTo(c - r, c)
    ctx.closePath()
  }
  ctx.fillStyle = '#ffffff'
  path(c - 3)
  ctx.fill()
  ctx.fillStyle = WARN_YELLOW
  path(c - 8)
  ctx.fill()
  ctx.strokeStyle = INK
  ctx.lineWidth = 5
  path(c - 11)
  ctx.stroke()
}

function drawSign(ctx: CanvasRenderingContext2D, key: string): void {
  const c = CELL / 2
  const i = key.indexOf(':')
  const name = i < 0 ? key : key.slice(0, i)
  const arg = i < 0 ? '' : key.slice(i + 1)
  switch (name) {
    case 'speed':
      disk(ctx, '#ffffff', RED)
      text(ctx, arg, c + 3, 58, BLUE, 80)
      break
    case 'nopark':
    case 'nostop':
      disk(ctx, BLUE, RED)
      ctx.strokeStyle = RED
      ctx.lineWidth = 12
      ctx.beginPath()
      ctx.moveTo(c - 32, c - 32)
      ctx.lineTo(c + 32, c + 32)
      if (name === 'nostop') {
        ctx.moveTo(c + 32, c - 32)
        ctx.lineTo(c - 32, c + 32)
      }
      ctx.stroke()
      break
    case 'noentry':
      disk(ctx, RED)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(c - 40, c - 9, 80, 18)
      break
    case 'nouturn':
      disk(ctx, BLUE, RED)
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 9
      ctx.beginPath()
      ctx.moveTo(c + 14, c + 34)
      ctx.lineTo(c + 14, c - 6)
      ctx.arc(c, c - 6, 14, 0, Math.PI, true)
      ctx.lineTo(c - 14, c + 16)
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      head(ctx, c - 14, c + 30, Math.PI / 2)
      ctx.strokeStyle = RED
      ctx.lineWidth = 10
      ctx.beginPath()
      ctx.moveTo(c - 34, c - 34)
      ctx.lineTo(c + 34, c + 34)
      ctx.stroke()
      break
    case 'stop':
      // 逆三角形「止まれ」
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.moveTo(4, 12)
      ctx.lineTo(CELL - 4, 12)
      ctx.lineTo(c, CELL - 6)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = RED
      ctx.beginPath()
      ctx.moveTo(14, 18)
      ctx.lineTo(CELL - 14, 18)
      ctx.lineTo(c, CELL - 18)
      ctx.closePath()
      ctx.fill()
      text(ctx, '止まれ', 44, 24, '#ffffff', 58)
      break
    case 'oneway':
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(14, 4, CELL - 28, CELL - 8)
      ctx.fillStyle = BLUE
      ctx.fillRect(18, 8, CELL - 36, CELL - 16)
      arrow(ctx, 'S')
      text(ctx, '一方通行', CELL - 22, 15, '#ffffff', 80)
      break
    case 'bus':
    case 'busP':
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(4, 4, CELL - 8, CELL - 8)
      ctx.fillStyle = BLUE
      ctx.fillRect(8, 8, CELL - 16, CELL - 16)
      text(ctx, 'バス', c - 18, 30, '#ffffff')
      text(ctx, name === 'bus' ? '専用' : '優先', c + 22, 30, '#ffffff')
      break
    case 'turn':
      disk(ctx, BLUE)
      for (const d of arg as string) arrow(ctx, d as 'S' | 'L' | 'R')
      break
    case 'warnMerge': {
      // 合流交通あり: 本線（縦線）へ、合流側（arg=L/R）の下から枝線が寄る
      diamond(ctx)
      const s = arg === 'L' ? -1 : 1
      ctx.strokeStyle = INK
      ctx.lineCap = 'butt'
      ctx.lineWidth = 10
      ctx.beginPath()
      ctx.moveTo(c - s * 12, c + 42)
      ctx.lineTo(c - s * 12, c - 42)
      ctx.stroke()
      ctx.lineWidth = 8
      ctx.beginPath()
      ctx.moveTo(c + s * 34, c + 40)
      ctx.quadraticCurveTo(c + s * 16, c + 16, c - s * 12, c - 4)
      ctx.stroke()
      break
    }
    case 'warnLane': {
      // 車線数減少: arg 側の車線が消え、そちら側の線が内側へ寄る
      diamond(ctx)
      const s = arg === 'L' ? -1 : 1
      ctx.strokeStyle = INK
      ctx.lineCap = 'butt'
      ctx.lineWidth = 8
      ctx.beginPath()
      // 消えない側の線
      ctx.moveTo(c - s * 26, c + 42)
      ctx.lineTo(c - s * 26, c - 42)
      // 消える側の線（下は外側、上は内側へ）
      ctx.moveTo(c + s * 26, c + 42)
      ctx.lineTo(c + s * 26, c + 8)
      ctx.lineTo(c + s * 2, c - 42)
      ctx.stroke()
      break
    }
    case 'warnNarrow': {
      // 幅員減少: 両側の線が内側へ寄る
      diamond(ctx)
      ctx.strokeStyle = INK
      ctx.lineCap = 'butt'
      ctx.lineWidth = 8
      ctx.beginPath()
      for (const s of [-1, 1]) {
        ctx.moveTo(c + s * 28, c + 42)
        ctx.lineTo(c + s * 28, c + 8)
        ctx.lineTo(c + s * 14, c - 42)
      }
      ctx.stroke()
      break
    }
    case 'warnCurve': {
      // 急カーブ: arg の向きへ曲がる太い矢印
      diamond(ctx)
      const s = arg === 'L' ? -1 : 1
      ctx.strokeStyle = INK
      ctx.fillStyle = INK
      ctx.lineCap = 'butt'
      ctx.lineWidth = 11
      ctx.beginPath()
      ctx.moveTo(c - s * 10, c + 42)
      ctx.lineTo(c - s * 10, c + 4)
      ctx.quadraticCurveTo(c - s * 10, c - 24, c + s * 14, c - 24)
      ctx.stroke()
      head(ctx, c + s * 38, c - 24, s < 0 ? Math.PI : 0)
      break
    }
    case 'warnSignal': {
      // 信号機あり: 縦型信号機の絵文字（実物どおり白黒）
      diamond(ctx)
      ctx.fillStyle = INK
      ctx.beginPath()
      ctx.roundRect(c - 15, c - 36, 30, 72, 7)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      for (const dy of [-22, 0, 22]) {
        ctx.beginPath()
        ctx.arc(c, c + dy, 7, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }
    case 'time':
      // 補助標識（白地に黒字）。板は横長なので、縦に伸ばして描いておく
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(2, 2, CELL - 4, CELL - 4)
      ctx.strokeStyle = '#222'
      ctx.lineWidth = 4
      ctx.strokeRect(6, 6, CELL - 12, CELL - 12)
      ctx.save()
      ctx.translate(0, c)
      ctx.scale(1, 2.4)
      ctx.translate(0, -c)
      text(ctx, arg, c + 1, 26, '#111', CELL - 24)
      ctx.restore()
      break
  }
}
