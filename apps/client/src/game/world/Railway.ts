/**
 * 鉄道の線路と高架・地下トンネル（私鉄・メトロの地上・高架・地下区間を含む）。
 * 形と高さは tools/osm/extract_rail.py が OpenStreetMap から作った rail.json。
 * 高架には床版・欄干・橋脚、掘割には擁壁と地面の穴、架線区間には電柱と架線を付ける。
 * 地下区間（フラグ32）は地表から見えない深さに側壁と天井のある箱型トンネルとして置き、
 * 地面に穴はあけない。坑口付近で浅くなった部分だけ掘割の形（擁壁＋地面の穴）にする。
 * 道路と同じく 1km タイルごとにまとめ、近くのタイルだけ表示する。
 */
import * as THREE from 'three'
import { showTile } from './frontFilter.ts'
import { loadJsonCached } from './dataCache.ts'
import { GeoBuffer } from './geoBuffer.ts'
import { concreteTexture, railTexture } from './textures.ts'
import { applyPbrToMaterial, cachedPbrSet } from '../assets/loader.ts'
import type { Terrain } from './Terrain.ts'
import type { RoadOccupancy } from './RoadLayout.ts'

interface RailSegment {
  /** 種類: 0 = 鉄道、1 = 新交通（ゆりかもめ等）、2 = モノレール、3 = 路面電車 */
  k: number
  /** 軌間（mm） */
  g: number
  /** フラグ: 1 = 橋・高架、2 = 築堤、4 = 掘割、8 = 架線あり、16 = 側線・基地内、32 = 地下区間 */
  f: number
  /** [x, y, z, x, y, z, ...] ゲーム内座標 */
  pts: number[]
}

interface RailData {
  segments: RailSegment[]
}

const TILE = 1000
/** バラストの幅（m） */
const BALLAST_W = 4.4
/** 橋脚の間隔（m） */
const PILLAR_SPACING = 28
/** 電柱の間隔（m） */
const POLE_SPACING = 45

interface Pt {
  x: number
  y: number
  z: number
  /** 右向きの単位ベクトル */
  rx: number
  rz: number
  /** 区間の始点からの距離 */
  s: number
}

class InstanceList {
  private matrices: number[] = []
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private s = new THREE.Vector3()

  /** yaw は箱の x 軸が向く方向（右ベクトル）から決める */
  add(x: number, y: number, z: number, rx: number, rz: number, sx: number, sy: number, sz: number): void {
    this.e.set(0, Math.atan2(-rz, rx), 0)
    this.q.setFromEuler(this.e)
    this.p.set(x, y, z)
    this.s.set(sx, sy, sz)
    this.m.compose(this.p, this.q, this.s)
    this.matrices.push(...this.m.elements)
  }

  toMesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh | null {
    const n = this.matrices.length / 16
    if (n === 0) return null
    const mesh = new THREE.InstancedMesh(geo, mat, n)
    mesh.instanceMatrix.array.set(this.matrices)
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
    return mesh
  }
}

interface TileParts {
  ballast: Map<number, GeoBuffer>
  concrete: GeoBuffer
  mask: GeoBuffer
  pillars: InstanceList
  poles: InstanceList
  wires: number[]
}

export class Railway {
  readonly root = new THREE.Group()
  private tiles: { cx: number; cz: number; group: THREE.Group }[] = []
  private loading = true
  private parts = new Map<string, TileParts>()
  private ballastMats = new Map<number, THREE.MeshStandardMaterial>()
  private concreteMat: THREE.MeshStandardMaterial
  private poleMat: THREE.MeshStandardMaterial
  private maskMat: THREE.MeshBasicMaterial
  private wireMat: THREE.LineBasicMaterial
  private boxGeo = new THREE.BoxGeometry(1, 1, 1)

  private started = false
  private disposed = false
  constructor(private url: string, private terrain: Terrain | null = null, private occupancy: RoadOccupancy | null = null, defer = false) {
    const concrete = concreteTexture()
    this.concreteMat = new THREE.MeshStandardMaterial({
      map: concrete,
      color: 0xa8a8ac,
      roughness: 0.95,
      side: THREE.DoubleSide,
    })
    const concretePbr = cachedPbrSet('texture/concrete')
    if (concretePbr) applyPbrToMaterial(this.concreteMat, concretePbr)
    this.poleMat = new THREE.MeshStandardMaterial({ color: 0x4c5058, roughness: 0.6, metalness: 0.4 })
    // 掘割の部分だけ地面を消すための型（道路の掘割と同じ仕組み）
    this.maskMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    })
    // 架線は不透明にする（透明パスでの描画順・オーバードローを避ける。色は元の半透明を焼き込んだ濃さ）
    this.wireMat = new THREE.LineBasicMaterial({ color: 0x23252c })
    if (!defer) this.start()
  }

  /** 読み込み開始（defer 時は初回表示後に呼ぶ。rail.json は一都三県で約10MBあり、
   * 全区間のジオメトリ構築も起動直後だと初期表示と競合する） */
  start(): void {
    if (this.started) return
    this.started = true
    void this.load(this.url)
  }

  private async load(url: string): Promise<void> {
    try {
      const data = await loadJsonCached<RailData>(url)
      if (!data) throw new Error('rail.json がありません')
      if (this.disposed) return
      for (const seg of data.segments) this.buildSegment(seg)
      this.finishTiles()
    } catch (e) {
      // 途中まで組み立てた部品を持ち続けない（失敗後に残ると
      // メモリだけ食って表示にも出ない）
      this.parts.clear()
      this.lastTileParts = null
      console.warn('[鉄道] 線路データ（data/rail/rail.json）が読み込めませんでした。npm run data:rail で作成してください。', e)
    } finally {
      this.loading = false
    }
  }

  /** 最終処理ダイアログ用: 線路データの読み込み・組み立て中か */
  get pendingWork(): number {
    return this.loading ? 1 : 0
  }

  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    this.disposed = true
    this.loading = false
    const geos = new Set<THREE.BufferGeometry>()
    const mats = new Set<THREE.Material>()
    for (const t of this.tiles) {
      this.root.remove(t.group)
      t.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
          geos.add(obj.geometry)
          const m = obj.material
          if (Array.isArray(m)) for (const x of m) mats.add(x)
          else mats.add(m)
        }
      })
    }
    this.tiles = []
    this.parts.clear()
    this.lastTileParts = null
    for (const g of geos) g.dispose()
    this.boxGeo.dispose()
    for (const m of mats) m.dispose()
    for (const m of this.ballastMats.values()) m.dispose()
    this.ballastMats.clear()
    this.concreteMat.dispose()
    this.poleMat.dispose()
    this.maskMat.dispose()
    this.wireMat.dispose()
  }

  /** メモリ計測用: 保持しているタイル数（全タイル分を最初に作る） */
  get retainedTileCount(): number {
    return this.tiles.length
  }

  /** 近くのタイルだけ表示する */
  update(x: number, z: number, radius: number): void {
    const r = radius + TILE * 0.71
    for (const t of this.tiles) showTile(this.root, t.group, Math.hypot(t.cx - x, t.cz - z) < r)
  }

  private lastTileKey = ''
  private lastTileParts: TileParts | null = null

  private tileParts(x: number, z: number): TileParts {
    const key = `${Math.floor(x / TILE)}_${Math.floor(z / TILE)}`
    // 架線・小片は連続して同じタイルへ入るため直近を覚える
    if (key === this.lastTileKey && this.lastTileParts) return this.lastTileParts
    let t = this.parts.get(key)
    if (!t) {
      t = {
        ballast: new Map(),
        concrete: new GeoBuffer(),
        mask: new GeoBuffer(),
        pillars: new InstanceList(),
        poles: new InstanceList(),
        wires: [],
      }
      this.parts.set(key, t)
    }
    this.lastTileKey = key
    this.lastTileParts = t
    return t
  }

  private ballastMat(gauge: number): THREE.MeshStandardMaterial {
    let m = this.ballastMats.get(gauge)
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        map: railTexture(gauge),
        roughness: 0.95,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
      this.ballastMats.set(gauge, m)
    }
    return m
  }

  /** 帯（リボン）を1本追加する。offset は中心からの横ずれ、width は幅 */
  private ribbon(
    buf: GeoBuffer,
    pts: Pt[],
    offset: number,
    width: number,
    yOff: number,
    uvScale: number,
    absoluteY?: number,
    yOf?: (p: Pt) => number,
  ): void {
    let prevL = -1
    let prevR = -1
    for (const p of pts) {
      const cx = p.x + p.rx * offset
      const cz = p.z + p.rz * offset
      const hw = width / 2
      const v = p.s / uvScale
      const y = yOf ? yOf(p) + 0.01 : (absoluteY ?? p.y + yOff)
      const L = buf.vertex(cx - p.rx * hw, y, cz - p.rz * hw, 0, 1, 0, 0, v)
      const R = buf.vertex(cx + p.rx * hw, y, cz + p.rz * hw, 0, 1, 0, 1, v)
      if (prevL >= 0) buf.quad(prevL, prevR, L, R)
      prevL = L
      prevR = R
    }
  }

  /** 縦の壁を1枚追加する（offset の位置に、yBottom〜yTop。線路の高さからの相対） */
  private wall(
    buf: GeoBuffer,
    pts: Pt[],
    offset: number,
    yBottom: number | ((p: Pt) => number),
    yTop: number | ((p: Pt) => number),
  ): void {
    let prevB = -1
    let prevT = -1
    for (const p of pts) {
      const x = p.x + p.rx * offset
      const z = p.z + p.rz * offset
      const side = Math.sign(offset) || 1
      const bottom = typeof yBottom === 'function' ? yBottom(p) : p.y + yBottom
      const top = typeof yTop === 'function' ? yTop(p) : p.y + yTop
      const u = p.s / 4
      const B = buf.vertex(x, bottom, z, p.rx * side, 0, p.rz * side, u, bottom / 4)
      const T = buf.vertex(x, top, z, p.rx * side, 0, p.rz * side, u, top / 4)
      if (prevB >= 0) buf.quad(prevB, B, prevT, T)
      prevB = B
      prevT = T
    }
  }

  /** 斜面（法面）を追加する。内側の縁から外側の縁へ */
  private slope(
    buf: GeoBuffer,
    pts: Pt[],
    side: -1 | 1,
    innerOffset: number,
    innerY: number,
    outerOffset: (p: Pt) => number,
    outerY: (p: Pt) => number,
  ): void {
    let prevI = -1
    let prevO = -1
    for (const p of pts) {
      const ix = p.x + p.rx * side * innerOffset
      const iz = p.z + p.rz * side * innerOffset
      const oo = outerOffset(p)
      const ox = p.x + p.rx * side * oo
      const oz = p.z + p.rz * side * oo
      const u = p.s / 4
      const I = buf.vertex(ix, p.y + innerY, iz, p.rx * side * 0.7, 0.7, p.rz * side * 0.7, u, 0)
      const O = buf.vertex(ox, outerY(p), oz, p.rx * side * 0.7, 0.7, p.rz * side * 0.7, u, 1)
      if (prevI >= 0) buf.quad(prevI, prevO, I, O)
      prevI = I
      prevO = O
    }
  }

  private buildSegment(seg: RailSegment): void {
    const raw: { x: number; y: number; z: number }[] = []
    for (let i = 0; i + 2 < seg.pts.length; i += 3) {
      raw.push({ x: seg.pts[i], y: seg.pts[i + 1], z: seg.pts[i + 2] })
    }
    if (raw.length < 2) return
    const pts: Pt[] = []
    let s = 0
    for (let i = 0; i < raw.length; i++) {
      if (i > 0) s += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z)
      const a = raw[Math.max(0, i - 1)]
      const b = raw[Math.min(raw.length - 1, i + 1)]
      const dx = b.x - a.x
      const dz = b.z - a.z
      const len = Math.hypot(dx, dz) || 1
      pts.push({ ...raw[i], rx: -dz / len, rz: dx / len, s })
    }
    const guideway = seg.k === 1 || seg.k === 2
    const bridge = (seg.f & 1) !== 0
    const cutting = (seg.f & 4) !== 0
    const tunnel = (seg.f & 32) !== 0
    // 地下区間には電柱・架線を付けない（第三軌条の路線が主で、天井に当たる）
    const electrified = (seg.f & 8) !== 0 && !guideway && !tunnel

    // 地面の標高は点ごとに1回だけ引く（小片ごとの最大・最小と、
    // 掘割の擁壁・法面の標高で同じ点を何度も引いていた）。
    // ガイドウェイ（ゆりかもめ・モノレール）は標高を使わない
    const ground = guideway ? null : pts.map((p) => this.terrain?.sample(p.x, p.z) ?? 0)

    // 200mごとの小片に分けてタイルへ入れる（地下区間は坑口の浅い部分と深い部分を
    // 分けるため50mごとに切る）
    const pieceLen = tunnel ? 50 : 200
    let start = 0
    while (start < pts.length - 1) {
      let end = start + 1
      while (end < pts.length - 1 && pts[end].s - pts[start].s < pieceLen) end++
      this.buildPiece(
        seg, pts.slice(start, end + 1), guideway, bridge, cutting, tunnel,
        ground ? ground.slice(start, end + 1) : null,
      )
      start = end
    }

    // 橋脚と電柱と架線（区間全体に一定間隔で）
    const total = pts[pts.length - 1].s
    const at = (dist: number): Pt => {
      // pts[i].s >= dist になる最初の i（1〜末尾）。橋脚・電柱は
      // 一定間隔で何度も引くため、先頭からの線形走査だと長い区間で
      // 二乗の手間になる（50km級の区間で実測の主因だった）
      let lo = 1
      let hi = pts.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (pts[mid].s < dist) lo = mid + 1
        else hi = mid
      }
      const i = lo
      const a = pts[i - 1]
      const b = pts[i]
      const t = b.s > a.s ? (dist - a.s) / (b.s - a.s) : 0
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        rz: a.rz + (b.rz - a.rz) * t,
        s: dist,
      }
    }
    for (let d = PILLAR_SPACING / 2; d < total; d += PILLAR_SPACING) {
      const p = at(d)
      const gy = this.terrain?.sample(p.x, p.z) ?? 0
      if (p.y - gy < 3.5) continue
      // 下の道路にぶつかる橋脚は描かない。橋脚の footprint 全体と道路の路面の帯が重なるかで見る
      // （下の路面は地面より少し下にあることが多いので、地面から1.5m下までを対象にする）
      const rl = Math.hypot(p.rx, p.rz) || 1
      const rx = p.rx / rl, rz = p.rz / rl
      const fx = rz, fz = -rx // 線路の進む向き
      if (this.occupancy?.overlaps(p.x, p.z, fx, fz, 0.7, rx, rz, (guideway ? 1.6 : 3.8) / 2, gy - 1.5, p.y - 0.3)) continue
      const tp = this.tileParts(p.x, p.z)
      const top = p.y - 1.2
      // 橋脚（横に広い柱）と、その上の梁（梁は下の道路の車に当たりそうな高さの所では付けない）
      tp.pillars.add(p.x, (top + gy) / 2, p.z, p.rx, p.rz, guideway ? 1.6 : 3.8, top - gy, 1.4)
      const beamBlocked = this.occupancy?.overlaps(
        p.x, p.z, fx, fz, 0.9, rx, rz, (guideway ? 3.4 : 5.4) / 2, top - 4.5, top + 0.7)
      if (!beamBlocked) tp.pillars.add(p.x, top + 0.35, p.z, p.rx, p.rz, guideway ? 3.4 : 5.4, 0.7, 1.8)
    }
    if (electrified) {
      for (let d = POLE_SPACING / 2; d < total; d += POLE_SPACING) {
        const p = at(d)
        const tp = this.tileParts(p.x, p.z)
        const px = p.x + p.rx * 2.7
        const pz = p.z + p.rz * 2.7
        // 道路の路面に刺さる電柱は描かない（腕が道路の上に出る場合も含む）
        if (
          this.occupancy?.inside(px, pz, p.y - 0.5, p.y + 6.2) ||
          this.occupancy?.inside(p.x + p.rx * 1.35, p.z + p.rz * 1.35, p.y + 0.5, p.y + 6.2)
        )
          continue
        // 柱と、線路の上へ伸びる腕
        tp.poles.add(px, p.y + 3.1, pz, p.rx, p.rz, 0.28, 6.2, 0.28)
        tp.poles.add(p.x + p.rx * 1.35, p.y + 6.0, p.z + p.rz * 1.35, p.rx, p.rz, 2.9, 0.18, 0.18)
      }
      // 架線（トロリー線と吊架線の2本）
      for (const h of [5.3, 6.0]) {
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]
          const b = pts[i + 1]
          // 道路の上へ飛び出す架線は描かない（区間を細かく見て、路面から5.5m以内なら消す）
          if (this.occupancy) {
            const segLen = Math.hypot(b.x - a.x, b.z - a.z)
            const steps = Math.max(1, Math.ceil(segLen / 3))
            let blocked = false
            for (let k = 0; k <= steps && !blocked; k++) {
              const t = k / steps
              const wx = a.x + (b.x - a.x) * t
              const wz = a.z + (b.z - a.z) * t
              const wy = a.y + (b.y - a.y) * t + h
              blocked = this.occupancy.inside(wx, wz, wy - 5.5, wy + 0.5)
            }
            if (blocked) continue
          }
          const tp = this.tileParts((a.x + b.x) / 2, (a.z + b.z) / 2)
          tp.wires.push(a.x, a.y + h, a.z, b.x, b.y + h, b.z)
        }
      }
    }
  }

  private buildPiece(
    seg: RailSegment,
    pts: Pt[],
    guideway: boolean,
    bridge: boolean,
    cutting: boolean,
    tunnel = false,
    ground: number[] | null = null,
  ): void {
    const mid = pts[Math.floor(pts.length / 2)]
    const tp = this.tileParts(mid.x, mid.z)
    // 点ごとの地面標高（buildSegment で1回だけ引いたもの）。
    // コールバックは Pt しか受け取らないため、点→標高の対応表にする
    const groundOf = new Map<Pt, number>()
    if (ground) for (let i = 0; i < pts.length; i++) groundOf.set(pts[i], ground[i])
    const groundAt = (p: Pt) => groundOf.get(p) ?? this.terrain?.sample(p.x, p.z) ?? 0
    // 点数比例の spread は引数上限でスタックが溢れるためループで求める
    let maxAbove = -Infinity
    let minAbove = Infinity
    if (!guideway) {
      for (const p of pts) {
        const a = p.y - groundAt(p)
        if (a > maxAbove) maxAbove = a
        if (a < minAbove) minAbove = a
      }
    }
    const elevated = bridge || maxAbove > 2.5

    if (guideway) {
      // ゆりかもめ・モノレールの軌道桁
      this.ribbon(tp.concrete, pts, 0, 3.4, 0, 4)
      for (const side of [-1, 1] as const) {
        this.wall(tp.concrete, pts, side * 1.7, -0.9, 0.85)
      }
      this.ribbon(tp.concrete, pts, 0, 3.4, -0.9, 4)
      return
    }

    let ballast = tp.ballast.get(seg.g)
    if (!ballast) tp.ballast.set(seg.g, (ballast = new GeoBuffer()))
    this.ribbon(ballast, pts, 0, BALLAST_W, 0.12, 6)

    if (tunnel && maxAbove < -5) {
      // 地下トンネル: 側壁と天井のある箱型。地面に穴はあけず、地表からは見えない。
      // 天井はレール面から4.8m（maxAbove < -5 の小片だけなので天井が地表に出ない）
      for (const side of [-1, 1] as const) {
        this.wall(tp.concrete, pts, side * 2.6, -0.2, 4.8)
      }
      this.ribbon(tp.concrete, pts, 0, 5.2, 4.8, 4)
    } else if (elevated) {
      // 床版の側面・裏側と欄干
      for (const side of [-1, 1] as const) {
        this.wall(tp.concrete, pts, side * 2.6, -1.3, 0.1)
        if (bridge || maxAbove > 5) this.wall(tp.concrete, pts, side * 2.55, 0.1, 1.05)
      }
      this.ribbon(tp.concrete, pts, 0, 5.2, -1.3, 4)
    } else if ((cutting || tunnel) && minAbove < -0.5) {
      // 掘割と、坑口付近で浅くなった地下区間: 地面に穴をあけて、擁壁を立てる
      this.ribbon(tp.mask, pts, 0, 6.8, 0, 4, undefined, groundAt)
      for (const side of [-1, 1] as const) {
        this.wall(tp.concrete, pts, side * 3.4, -0.2, (p) => groundAt(p) + 0.6)
        this.slope(tp.concrete, pts, side, BALLAST_W / 2, 0.12, () => 3.4, (p) => p.y - 0.2)
      }
    } else {
      // 地上・築堤: バラストの脇から地面へ法面を下ろす
      for (const side of [-1, 1] as const) {
        this.slope(
          tp.concrete,
          pts,
          side,
          BALLAST_W / 2,
          0.12,
          (p) => BALLAST_W / 2 + 0.7 + Math.max(0, p.y - groundAt(p)) * 0.9,
          (p) => groundAt(p) - 0.05,
        )
      }
    }
  }

  private finishTiles(): void {
    for (const [key, p] of this.parts) {
      const [tx, tz] = key.split('_').map(Number)
      const group = new THREE.Group()
      group.name = `rail_${key}`
      const maskGeo = p.mask.toGeometry()
      if (maskGeo) {
        const m = new THREE.Mesh(maskGeo, this.maskMat)
        m.renderOrder = -10
        group.add(m)
      }
      for (const [gauge, buf] of p.ballast) {
        const geo = buf.toGeometry()
        if (!geo) continue
        const m = new THREE.Mesh(geo, this.ballastMat(gauge))
        m.receiveShadow = true
        group.add(m)
      }
      const concreteGeo = p.concrete.toGeometry()
      if (concreteGeo) {
        const m = new THREE.Mesh(concreteGeo, this.concreteMat)
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const pillars = p.pillars.toMesh(this.boxGeo, this.concreteMat)
      if (pillars) {
        pillars.castShadow = pillars.receiveShadow = true
        group.add(pillars)
      }
      const poles = p.poles.toMesh(this.boxGeo, this.poleMat)
      if (poles) {
        poles.castShadow = true
        group.add(poles)
      }
      if (p.wires.length > 0) {
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(p.wires, 3))
        geo.computeBoundingSphere()
        group.add(new THREE.LineSegments(geo, this.wireMat))
      }
      this.root.add(group)
      this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group })
    }
    this.parts.clear()
    this.lastTileParts = null
  }
}
