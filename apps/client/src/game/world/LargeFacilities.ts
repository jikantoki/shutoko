/**
 * 大型施設（ドン・キホーテ・イオン・イトーヨーカドー等の大型チェーン）の
 * 建物全体の外装。対象建物は tools/plateau/large-facilities.ts が店名パターンと
 * PLATEAU 建物ポリゴンの対応付けで決め、facilities/large.json に焼き込む
 * （系列ID・名前・足元ポリゴン・高さ）。
 *
 * 読み込みは全域一括ではなく、1kmデータタイル（facilities/large-tiles/、
 * 代表点はポリゴン重心）をプレイヤー近傍だけ取得して配置し、離れたら捨てる
 * （pointTiles.ts）。manifest が無い古いデータでは全域JSONを疑似タイル1枚
 * として読む。外装ジオメトリは表示範囲に入った建物だけ作り、離れたら捨てる。
 *
 * 描画は建物の足元ポリゴンを少し外側へ膨らませた壁シェルで、系列ごとに共有する
 * 壁テクスチャ1枚を建物サイズに合わせて繰り返し貼る（切り貼り）。看板は
 * 一番長い辺2つまでの壁面上部（低層なら屋上）に、系列共有の看板テクスチャで置く。
 * 複数系列が同居する棟（池袋西武／ヨドバシ等59棟）は、壁面を周長で等分して
 * 系列ごとに色と看板を分ける（面分割。largeChain.ts の splitPerimeterSegments）。
 * 実物の同居棟も面で分かれているため、1系列の色にも汎用にもしない。
 * 建物ごとの個別テクスチャは作らないので、対象が100棟規模でもテクスチャは
 * 系列数×2枚で済む。表示は距離で出し入れする（遠くからでも看板が見えるよう
 * 1500m まで）。
 *
 * 車道に 1m より深くかかる建物は、道路側を切った形（landmarkFit.ts の LARGE_FIT）で覆い、
 * 元の建物は隠す。切りきれない（道路をまたぐ）建物には外装を付けない。
 * 同じデータタイルの再追加は置換として扱う。形状が不正で構築できない棟は
 * 終端状態として確定させ（再試行も残件計上もしない）、構築中の例外は
 * 未構築のまま残件に数えて次回再試行する。
 */
import * as THREE from 'three'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import { largeFacilityDesign } from './textures.ts'
import { largeFacilityChains, remapGenericChain, splitPerimeterSegments } from './largeChain.ts'
import { LARGE_FIT } from './landmarkFit.ts'
import type { Terrain } from './Terrain.ts'
import { inFront, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'

interface LargeBuilding {
  chain: string
  /** 複数系列が同居する棟の系列一覧（生成側が焼き込む。面分割に使う） */
  chains?: string[]
  name: string
  h: number
  /** 外装シェルの高さ（高層タワー下層の商業部分だけ覆う場合。省略時は h） */
  shellH?: number
  /** 足元ポリゴン [x, z, x, z, ...] */
  poly: number[]
}

const VIEW_DIST = 1500
/** データタイルの取得は表示半径＋この余裕、保持は取得半径＋600m */
const FETCH_MARGIN = 300
const RETAIN_MARGIN = 600
/** 壁テクスチャ1枚が何m分か（横24m×縦15m。textures.ts の描画と合わせる） */
const WALL_TEX_W = 24
const WALL_TEX_H = 15

interface Placed {
  /** 由来データタイルキー（破棄時にこの分だけ外す） */
  dataKey: string
  /** 配置計画済みの建物（landmarkFit の切り取り適用後） */
  building: LargeBuilding
  /** 構築済みのときだけ持つ（表示範囲外では捨てる） */
  group: THREE.Group | null
  cx: number
  cz: number
  /** 形状不正で構築できないことが確定した棟（終端状態。再試行しない） */
  unbuildable: boolean
}

export class LargeFacilities {
  readonly group = new THREE.Group()
  private placed: Placed[] = []
  private terrain: Terrain | null
  private resident: PointTileResident<{ buildings: LargeBuilding[] }>
  /** 配置済みの由来データタイルキー（再追加を置換にするため） */
  private dataKeys = new Set<string>()
  private pendingBuildCount = 0
  private wallMats = new Map<string, THREE.MeshStandardMaterial>()
  private signMats = new Map<string, THREE.MeshStandardMaterial>()
  private roofMats = new Map<string, THREE.MeshStandardMaterial>()

  private constructor(source: PointTileSource, terrain: Terrain | null) {
    this.terrain = terrain
    this.resident = new PointTileResident<{ buildings: LargeBuilding[] }>(
      source,
      (key, data) => this.addDataTile(key, data),
      (key) => this.removeDataTile(key),
    )
  }

  /** データタイル1枚分を配置計画する（ジオメトリは表示範囲に入ってから。再追加は置換） */
  private addDataTile(key: string, data: { buildings: LargeBuilding[] }): void {
    if (this.dataKeys.has(key)) this.removeDataTile(key)
    this.dataKeys.add(key)
    for (const src of data?.buildings ?? []) {
      if (!src.poly || src.poly.length < 6 || src.poly.length % 2 !== 0 || src.h < 3) continue
      if (!src.poly.every((v) => Number.isFinite(v)) || !Number.isFinite(src.h)) continue
      const fit = LARGE_FIT.find((f) => Math.abs(f.x - src.poly[0]) < 0.05 && Math.abs(f.z - src.poly[1]) < 0.05)
      if (fit && !fit.poly) continue
      const fitted = fit?.poly ? { ...src, poly: fit.poly } : src
      const b = remapGenericChain(fitted)
      let cx = 0
      let cz = 0
      const n = b.poly.length / 2
      for (let i = 0; i < n; i++) {
        cx += b.poly[i * 2]
        cz += b.poly[i * 2 + 1]
      }
      this.placed.push({ dataKey: key, building: b, group: null, cx: cx / n, cz: cz / n, unbuildable: false })
    }
  }

  /** データタイル1枚分の配置を外す（構築済みならジオメトリも捨てる） */
  private removeDataTile(key: string): void {
    this.dataKeys.delete(key)
    const kept: Placed[] = []
    for (const p of this.placed) {
      if (p.dataKey === key) this.disposePlaced(p)
      else kept.push(p)
    }
    this.placed = kept
  }

  private disposePlaced(p: Placed): void {
    if (!p.group) return
    this.group.remove(p.group)
    // マテリアルは系列ごとに共有しているので捨てず、形状だけ捨てる
    p.group.traverse((child) => {
      if (child instanceof THREE.Mesh) child.geometry.dispose()
    })
    p.group = null
  }

  private wallMat(chain: string): THREE.MeshStandardMaterial {
    let mat = this.wallMats.get(chain)
    if (!mat) {
      const design = largeFacilityDesign(chain)
      mat = new THREE.MeshStandardMaterial({
        map: design.wall,
        roughness: 0.85,
        emissive: 0xffffff,
        emissiveMap: design.wall,
        emissiveIntensity: 0.18,
      })
      this.wallMats.set(chain, mat)
    }
    return mat
  }

  private signMat(chain: string): THREE.MeshStandardMaterial {
    let mat = this.signMats.get(chain)
    if (!mat) {
      const design = largeFacilityDesign(chain)
      mat = new THREE.MeshStandardMaterial({
        map: design.sign,
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveMap: design.sign,
        emissiveIntensity: 0.45,
        side: THREE.DoubleSide,
      })
      this.signMats.set(chain, mat)
    }
    return mat
  }

  private roofMat(chain: string): THREE.MeshStandardMaterial {
    let mat = this.roofMats.get(chain)
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: largeFacilityDesign(chain).roof,
        roughness: 0.95,
      })
      this.roofMats.set(chain, mat)
    }
    return mat
  }

  private buildOne(b: LargeBuilding, terrain: Terrain | null): THREE.Group | null {
    const n = b.poly.length / 2
    if (n < 3 || b.h < 3) return null
    const pts: [number, number][] = []
    for (let i = 0; i < n; i++) pts.push([b.poly[i * 2], b.poly[i * 2 + 1]])
    let cx = 0
    let cz = 0
    for (const [x, z] of pts) {
      cx += x
      cz += z
    }
    cx /= n
    cz /= n
    const baseY = (terrain?.sample(cx, cz) ?? 0) - 0.5
    const shellH = Math.min(b.h, b.shellH ?? b.h)
    const topY = baseY + 0.5 + shellH
    // 向き（符号付き面積）から外向き法線を決める
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const [x1, z1] = pts[i]
      const [x2, z2] = pts[(i + 1) % n]
      area2 += x1 * z2 - x2 * z1
    }
    const sign = area2 >= 0 ? 1 : -1
    // 頂点を外側へ少し膨らませる（元の建物壁と重なってチラつかないように。
    // 隣り合う辺の外向き法線の平均方向へ 0.22m）
    const out: [number, number][] = pts.map(([x, z], i) => {
      const [px, pz] = pts[(i + n - 1) % n]
      const [qx, qz] = pts[(i + 1) % n]
      const e1x = x - px
      const e1z = z - pz
      const e2x = qx - x
      const e2z = qz - z
      const l1 = Math.hypot(e1x, e1z) || 1
      const l2 = Math.hypot(e2x, e2z) || 1
      // 辺の外向き法線（sign で向きをそろえる）
      let nx = (sign * e1z) / l1 + (sign * e2z) / l2
      let nz = (-sign * e1x) / l1 + (-sign * e2x) / l2
      const nl = Math.hypot(nx, nz)
      if (nl < 0.2) {
        nx = x - cx
        nz = z - cz
        const cl = Math.hypot(nx, nz) || 1
        nx /= cl
        nz /= cl
      } else {
        nx /= nl
        nz /= nl
      }
      return [x + nx * 0.22, z + nz * 0.22]
    })
    const group = new THREE.Group()
    // 同居棟は系列一覧（2系列以上）、単独・汎用は1要素
    const chains = largeFacilityChains(b)
    const edgeLens = out.map(([x1, z1], i) => {
      const [x2, z2] = out[(i + 1) % n]
      return Math.hypot(x2 - x1, z2 - z1)
    })
    const pieces = splitPerimeterSegments(edgeLens, chains.length)
    // ---- 壁シェル（同居棟は面分割して系列ごとに分ける） ----
    {
      const perChain = chains.map(() => ({ pos: [] as number[], uv: [] as number[], idx: [] as number[] }))
      const share = edgeLens.reduce((a, c) => a + c, 0) / chains.length
      let perim = 0
      const edgeStart: number[] = []
      for (const len of edgeLens) {
        edgeStart.push(perim)
        perim += len
      }
      for (const piece of pieces) {
        const [x1, z1] = out[piece.edge]
        const [x2, z2] = out[(piece.edge + 1) % n]
        const len = edgeLens[piece.edge] || 1
        const t0 = piece.from / len
        const t1 = piece.to / len
        const ax = x1 + (x2 - x1) * t0
        const az = z1 + (z2 - z1) * t0
        const bx = x1 + (x2 - x1) * t1
        const bz = z1 + (z2 - z1) * t1
        const g = perChain[piece.chainIndex]
        const base = g.pos.length / 3
        g.pos.push(ax, baseY, az, bx, baseY, bz, bx, topY, bz, ax, topY, az)
        // テクスチャは系列の面の始まりから貼り直す（面の境目で模様が切れる）
        const segStart = piece.chainIndex * share
        const u0 = (edgeStart[piece.edge] + piece.from - segStart) / WALL_TEX_W
        const u1 = (edgeStart[piece.edge] + piece.to - segStart) / WALL_TEX_W
        const v1 = (topY - baseY) / WALL_TEX_H
        g.uv.push(u0, 0, u1, 0, u1, v1, u0, v1)
        // x=東・z=南の座標系では、足元ポリゴンの符号付き面積が正のとき
        // 三角形の巻き方向を逆にしないと法線が建物内側を向き、壁シェルが
        // 外側から見えなくなる（看板だけ出て元のオフィスビルが見える不具合）。
        if (sign > 0) g.idx.push(base, base + 2, base + 1, base, base + 3, base + 2)
        else g.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
      }
      perChain.forEach((g, i) => {
        if (!g.pos.length) return
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3))
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.uv, 2))
        geo.setIndex(g.idx)
        geo.computeVertexNormals()
        geo.computeBoundingSphere()
        group.add(new THREE.Mesh(geo, this.wallMat(chains[i])))
      })
    }
    // ---- 屋根 ----
    {
      const shape = out.map(([x, z]) => new THREE.Vector2(x, z))
      let faces: number[][] = []
      try {
        faces = THREE.ShapeUtils.triangulateShape(shape, [])
      } catch {
        faces = []
      }
      if (faces.length) {
        const pos: number[] = []
        const idx: number[] = []
        for (const [x, z] of out) pos.push(x, topY, z)
        for (const f of faces) {
          const [ax, az] = out[f[0]]
          const [bx, bz] = out[f[1]]
          const [cx2, cz2] = out[f[2]]
          const cross = (bx - ax) * (cz2 - az) - (bz - az) * (cx2 - ax)
          if (cross > 0) idx.push(f[0], f[2], f[1])
          else idx.push(f[0], f[1], f[2])
        }
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
        geo.setIndex(idx)
        geo.computeVertexNormals()
        geo.computeBoundingSphere()
        group.add(new THREE.Mesh(geo, this.roofMat(chains[0])))
      }
    }
    // ---- 看板（壁面上部、低層なら屋上） ----
    // 単独系列は一番長い辺2つまで。同居棟は系列ごとに、その系列の面の中で
    // 一番長い部分へ1枚ずつ出す。汎用（系列不明）の建物は1系列の看板を
    // 出すと嘘になるため、壁面だけを大型商業施設らしくし、名前は既存の
    // 店看板・建物名看板に任せる。
    if (chains.length === 1 && chains[0].startsWith('generic-')) {
      group.visible = false
      return group
    }
    interface SignEdge {
      x1: number
      z1: number
      x2: number
      z2: number
      len: number
      chain: string
    }
    const signEdges: SignEdge[] = []
    if (chains.length >= 2) {
      // 系列ごとに一番長い面の部分を選ぶ（看板が隣の系列の面へはみ出さない）
      chains.forEach((chain, chainIndex) => {
        let best: SignEdge | null = null
        for (const piece of pieces) {
          if (piece.chainIndex !== chainIndex) continue
          const [x1, z1] = out[piece.edge]
          const [x2, z2] = out[(piece.edge + 1) % n]
          const len = edgeLens[piece.edge] || 1
          const t0 = piece.from / len
          const t1 = piece.to / len
          const e: SignEdge = {
            x1: x1 + (x2 - x1) * t0,
            z1: z1 + (z2 - z1) * t0,
            x2: x1 + (x2 - x1) * t1,
            z2: z1 + (z2 - z1) * t1,
            len: piece.to - piece.from,
            chain,
          }
          if (!best || e.len > best.len) best = e
        }
        if (best && best.len >= 6) signEdges.push(best)
      })
    } else {
      for (const e of out
        .map(([x1, z1], i) => {
          const [x2, z2] = out[(i + 1) % n]
          return { x1, z1, x2, z2, len: Math.hypot(x2 - x1, z2 - z1), chain: chains[0] }
        })
        .filter((e) => e.len >= 12)
        .sort((a, b2) => b2.len - a.len)
        .slice(0, 2)) {
        signEdges.push(e)
      }
    }
    for (const e of signEdges) {
      const w = Math.min(e.len * (chains.length >= 2 ? 0.85 : 0.72), 34)
      const h = Math.max(1.8, Math.min(5, w / 6))
      const mx = (e.x1 + e.x2) / 2
      const mz = (e.z1 + e.z2) / 2
      // 外向き法線
      let nx = (sign * (e.z2 - e.z1)) / e.len
      let nz = (-sign * (e.x2 - e.x1)) / e.len
      if ((mx - cx) * nx + (mz - cz) * nz < 0) {
        nx = -nx
        nz = -nz
      }
      const onRoof = shellH < h + 4
      const y = onRoof ? topY + h / 2 + 0.3 : topY - h / 2 - 0.6
      const board = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.signMat(e.chain))
      board.position.set(mx + nx * 0.35, y, mz + nz * 0.35)
      board.rotation.y = Math.atan2(nx, nz)
      group.add(board)
    }
    group.visible = false
    return group
  }

  /** メモリ計測用: 形を作って保持している大型施設の数 */
  get retainedCount(): number {
    return this.placed.filter((p) => p.group !== null).length
  }

  /** 最終処理ダイアログ用: タイル取得中＋表示範囲内の未構築棟数 */
  get pendingWork(): number {
    return this.pendingBuildCount + this.resident.pendingWork
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    // 表示は radius が小さくても900mまで、大きくても1500mまで。
    // 取得半径もこの実表示半径を基準にする（radius そのままでは
    // 低画質で900m先の看板が読めず、高画質で無駄に広く読む）
    const view = Math.min(Math.max(radius, 900), VIEW_DIST)
    this.resident.update(x, z, view + FETCH_MARGIN, view + FETCH_MARGIN + RETAIN_MARGIN)
    let budget = 8
    this.pendingBuildCount = 0
    for (const p of sortByDistance(this.placed, x, z)) {
      const d = Math.hypot(p.cx - x, p.cz - z)
      const visible = d < view && inFront(p.cx, p.cz, x, z, front, 350)
      if (visible && !p.group && !p.unbuildable && budget > 0) {
        budget--
        try {
          p.group = this.buildOne(p.building, this.terrain)
          // 形状不正で構築できない棟は終端状態として確定させる
          // （未完了なのに残件0にも、収束しない再試行にもしない）
          if (!p.group) p.unbuildable = true
        } catch (e) {
          // 例外は未構築のまま残件に数え、次の update で再試行する
          console.warn('[大型施設] 外装の構築に失敗', e)
          this.pendingBuildCount++
        }
      } else if (visible && !p.group && !p.unbuildable) {
        this.pendingBuildCount++
      }
      if (p.group) showTile(this.group, p.group, visible)
      if (p.group && d > view + 500) this.disposePlaced(p)
    }
  }

  static async load(url: string, terrain: Terrain | null): Promise<LargeFacilities | null> {
    try {
      const source = PointTileSource.for(url)
      if (source.gated) return null
      // manifest だけ先に読む（タイル本体は update で近傍分だけ取得する。
      // manifest が無い旧形式は疑似タイルとして update 時に読む）。
      // 近傍にデータが無くてもインスタンスは返し、移動先で配置される
      await source.init()
      return new LargeFacilities(source, terrain)
    } catch {
      return null
    }
  }
}
