/**
 * バス停のポール（標柱）と名前入り看板の実位置表示。
 * データは tools/osm/extract_extras.py が作る extras/bus-01.json / bus-02.json 等
 * （バス停4,659件・名前あり4,607件。バス路線715件はここでは読まない）。
 *
 * 全域を一括では読まず、tools/osm/tile_points.py がバス停だけに絞って切った
 * extras/bus-tiles/ の1kmタイルをプレイヤー近傍だけ遅延読み込みし、離れたら
 * 配置ごと捨てる（pointTiles.ts。load には実ファイルの無い extras/bus.json を
 * 渡す）。manifest が無い古いデータでは extras/index.json の bus ファイル一覧から
 * bus-*.json を一括で読む従来フォールバックを疑似タイル1枚として扱う。
 * 低画質ゲート時は load が null を返す。
 *
 * 以前は小物 POI（PoiProps k=19）として名前なしの緑の箱だけが出ていた。
 * こちらが名前・運営会社・屋根の有無まで分かるので、ポール＋看板に置き換え、
 * PoiProps 側のバス停は出さない（二重表示防止。extras が読めなかった場合だけ
 * PoiProps の従来表示にフォールバックする。Game.ts 参照）。
 *
 * 描画は400mタイル単位・半径700m以内（低画質は detailRadius 500m）:
 * - ポールと屋根（shelter=yes の674件）は InstancedMesh
 * - 名前入り看板はタイルごとに1枚のテクスチャアトラスへ描き、
 *   UV を割り当てた板を1メッシュにまとめる（1タイル1描画命令）
 * 向きは一番近い道路の方を向ける（PoiProps / Facilities と同じ）。
 * 同じデータタイルの再追加は置換として扱い（旧形式フォールバックの
 * 疑似タイルだけは複数ファイル分を積み上げる）、構築に失敗したタイルは
 * 完了扱いにせず残件に数えて次回再試行する。
 */
import * as THREE from 'three'
import { loadJsonCached, releaseJsonCache } from './dataCache.ts'
import { liteDataGatingEnabled } from './dataGating.ts'
import { LEGACY_TILE_KEY, PointTileResident, PointTileSource } from './pointTiles.ts'
import type { RoadNetwork } from '@shutoko/shared'
import type { Terrain } from './Terrain.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { inFrontRect, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'
import { atlasLayout } from './textureMemory.ts'

const TILE = 400
const VIEW_DIST = 700
/** 看板アトラスの1コマ（バス停名＋運営会社） */
const CELL_W = 256
const CELL_H = 384
const ATLAS_COLS = 4

interface ExtraItem {
  k: string
  x?: number
  z?: number
  tags?: Record<string, string>
}

interface Stop {
  x: number
  y: number
  z: number
  yaw: number
  /** 道路の進行方向（屋根を道路沿いに置くため） */
  dx: number
  dz: number
  name: string
  operator: string
  shelter: boolean
  /** 由来のデータタイルキー（破棄時に影響分だけ外す） */
  src: string
}

/** 描画用の内部タイル（400m）。データタイルの追加・破棄で items が変わったら作り直す */
interface Tile {
  key: string
  cx: number
  cz: number
  group: THREE.Group
  items: Stop[]
  built: boolean
  texture: THREE.Texture | null
}

interface BusTileData {
  items: ExtraItem[]
}

/** 運営会社ごとの看板の帯の色（実物の代表色。分からない分は緑） */
function bandColor(operator: string): string {
  if (/東京都交通局|都営/.test(operator)) return '#009944'
  if (/東急/.test(operator)) return '#d6000f'
  if (/京王/.test(operator)) return '#00418e'
  if (/小田急/.test(operator)) return '#0085c8'
  if (/京成/.test(operator)) return '#e60012'
  if (/国際興業/.test(operator)) return '#0070b8'
  if (/関東バス/.test(operator)) return '#f39800'
  if (/西武/.test(operator)) return '#009944'
  if (/東武/.test(operator)) return '#00418e'
  if (/コミュニティ/.test(operator)) return '#e87722'
  return '#1d7a4a'
}

export class BusStops {
  readonly group = new THREE.Group()
  private tiles = new Map<string, Tile>()
  /** データタイルキー → そのデータが入っている内部タイルキー */
  private byDataTile = new Map<string, Set<string>>()
  private pendingWorkCount = 0
  private roads: NearestRoadIndex
  private terrain: Terrain | null
  /** タイル形式のときだけ使う常駐管理（旧形式フォールバックでは null） */
  private resident: PointTileResident<BusTileData> | null
  private poleGeo = new THREE.CylinderGeometry(0.035, 0.035, 2.7, 8).translate(0, 1.35, 0)
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x8a929c, roughness: 0.5, metalness: 0.6 })
  private roofGeo = new THREE.BoxGeometry(3.2, 0.08, 1.4)
  private roofMat = new THREE.MeshStandardMaterial({ color: 0x44506a, roughness: 0.7 })
  private benchGeo = new THREE.BoxGeometry(2.4, 0.08, 0.45).translate(0, 0.45, 0)
  private benchMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.8 })

  private constructor(source: PointTileSource, tiled: boolean, net: RoadNetwork, terrain: Terrain | null) {
    this.roads = new NearestRoadIndex(net)
    this.terrain = terrain
    this.resident = tiled
      ? new PointTileResident<BusTileData>(
          source,
          (key, data) => {
            this.planDataTile(key, data)
          },
          (key) => this.removeDataTile(key),
        )
      : null
  }

  /**
   * データタイル1枚分のバス停を内部タイルへ配置し、配置した件数を返す。
   * 向きは一番近い道路の方を向ける。旧形式フォールバックでも同じ経路を通す
   * （key は疑似タイルキーで、複数ファイル分を積み上げる）。
   */
  private planDataTile(key: string, data: BusTileData): number {
    // 同じデータタイルの再追加は置換（疑似タイルは複数ファイルの積み上げなので除く）
    if (key !== LEGACY_TILE_KEY && this.byDataTile.has(key)) this.removeDataTile(key)
    const items = Array.isArray(data?.items) ? data.items : []
    let touched = this.byDataTile.get(key)
    if (!touched) this.byDataTile.set(key, (touched = new Set()))
    let planned = 0
    for (const it of items) {
      if (it.k !== 'bus_stop' || it.x === undefined || it.z === undefined) continue
      const road = this.roads.query(it.x, it.z)
      const yaw = road && road.dist > 0.5 ? Math.atan2(road.x - it.x, road.z - it.z) : 0
      const tx = Math.floor(it.x / TILE)
      const tz = Math.floor(it.z / TILE)
      const tkey = `${tx}_${tz}`
      let tile = this.tiles.get(tkey)
      if (!tile) {
        const group = new THREE.Group()
        group.visible = false
        tile = {
          key: tkey,
          cx: (tx + 0.5) * TILE,
          cz: (tz + 0.5) * TILE,
          group,
          items: [],
          built: false,
          texture: null,
        }
        this.tiles.set(tkey, tile)
      }
      tile.items.push({
        x: it.x,
        y: this.terrain?.sample(it.x, it.z) ?? 0,
        z: it.z,
        yaw,
        dx: road?.dx ?? 1,
        dz: road?.dz ?? 0,
        name: it.tags?.name || 'バス停',
        operator: (it.tags?.operator || '').split(';')[0],
        shelter: it.tags?.shelter === 'yes',
        src: key,
      })
      touched.add(tkey)
      planned++
    }
    // 形を作ってある内部タイルは捨てて再構築対象に戻す
    for (const tkey of touched) {
      const tile = this.tiles.get(tkey)
      if (tile?.built) this.disposeTile(tile)
    }
    return planned
  }

  /** データタイル1枚分の配置を外す。空になった内部タイルは捨てる */
  private removeDataTile(key: string): void {
    const touched = this.byDataTile.get(key)
    this.byDataTile.delete(key)
    if (!touched) return
    for (const tkey of touched) {
      const tile = this.tiles.get(tkey)
      if (!tile) continue
      tile.items = tile.items.filter((it) => it.src !== key)
      if (tile.built) this.disposeTile(tile)
      if (tile.items.length === 0) {
        this.group.remove(tile.group)
        this.tiles.delete(tkey)
      }
    }
  }

/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount + (this.resident?.pendingWork ?? 0)
  }

  /** メモリ計測用: 形を作って保持しているタイル数 */
  get retainedTileCount(): number {
    let n = 0
    for (const t of this.tiles.values()) if (t.built) n++
    return n
  }

  /** メモリ計測用: 保持している名前入り看板のアトラス枚数 */
  get nameAtlasCount(): number {
    let n = 0
    for (const t of this.tiles.values()) if (t.texture !== null) n++
    return n
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(radius, VIEW_DIST)
    // データタイルは表示半径＋余裕で取得し、取得半径＋600m まで配置を保持する
    const fetchRadius = view + 400
    this.resident?.update(x, z, fetchRadius, fetchRadius + 600)
    let budget = 6
    this.pendingWorkCount = 0
    const sorted = sortByDistance([...this.tiles.values()], x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        showTile(this.group, t.group, inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250))
        if (!t.built && budget > 0) {
          this.buildTile(t)
          budget--
          if (!t.built) this.pendingWorkCount++
        } else if (!t.built) {
          this.pendingWorkCount++
        }
      } else {
        showTile(this.group, t.group, false)
        if (t.built && d > view + 500) this.disposeTile(t)
      }
    }
  }

  private buildTile(tile: Tile): void {
    try {
      this.buildTileInner(tile)
      tile.built = true
    } catch (e) {
      // 部分構築を捨てて未構築に戻す（完了扱いにせず次回再試行する）
      console.warn('[バス停] タイルの構築に失敗', e)
      this.disposeTile(tile)
    }
  }

  private buildTileInner(tile: Tile): void {
    const items = tile.items
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3(1, 1, 1)

    // ポール（全件インスタンス）
    const poles = new THREE.InstancedMesh(this.poleGeo, this.poleMat, items.length)
    items.forEach((it, i) => {
      pos.set(it.x, it.y, it.z)
      m.compose(pos, q.identity(), scl)
      poles.setMatrixAt(i, m)
    })
    poles.instanceMatrix.needsUpdate = true
    poles.computeBoundingSphere()
    tile.group.add(poles)

    // 屋根とベンチ（shelter=yes の分だけ。道路沿いに置く）
    const sheltered = items.filter((it) => it.shelter)
    if (sheltered.length) {
      const roofs = new THREE.InstancedMesh(this.roofGeo, this.roofMat, sheltered.length)
      const benches = new THREE.InstancedMesh(this.benchGeo, this.benchMat, sheltered.length)
      sheltered.forEach((it, i) => {
        // 屋根の長辺を道路の進行方向に合わせ、ポールから少し離して置く
        const yaw = Math.atan2(it.dx, it.dz) + Math.PI / 2
        e.set(0, yaw, 0)
        q.setFromEuler(e)
        const ox = -it.dz * 0.7
        const oz = it.dx * 0.7
        // 道路と反対側（歩道側）へ寄せる
        const side = Math.sign(Math.sin(it.yaw) * ox + Math.cos(it.yaw) * oz) || 1
        pos.set(it.x - ox * side, it.y + 2.45, it.z - oz * side)
        m.compose(pos, q, scl)
        roofs.setMatrixAt(i, m)
        pos.y = it.y
        m.compose(pos, q, scl)
        benches.setMatrixAt(i, m)
      })
      roofs.instanceMatrix.needsUpdate = true
      roofs.computeBoundingSphere()
      benches.instanceMatrix.needsUpdate = true
      benches.computeBoundingSphere()
      tile.group.add(roofs, benches)
    }

    // 名前入り看板（アトラス1枚＋板を1メッシュにまとめる。表裏とも読める。
    // 行数は実件数どおり、低画質は半解像度で描く）
    const layout = atlasLayout(items.length, ATLAS_COLS, Number.MAX_SAFE_INTEGER, CELL_W, CELL_H)
    const rows = layout.rows
    const canvas = document.createElement('canvas')
    canvas.width = layout.width
    canvas.height = layout.height
    const ctx = canvas.getContext('2d')!
    ctx.scale(layout.factor, layout.factor)
    items.forEach((it, i) => {
      const cx = (i % ATLAS_COLS) * CELL_W
      const cy = Math.floor(i / ATLAS_COLS) * CELL_H
      ctx.fillStyle = '#f7f8f5'
      ctx.fillRect(cx, cy, CELL_W, CELL_H)
      ctx.fillStyle = bandColor(it.operator)
      ctx.fillRect(cx, cy, CELL_W, 64)
      ctx.fillStyle = '#ffffff'
      ctx.font = 'bold 36px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('バス停', cx + CELL_W / 2, cy + 34)
      // 停留所名（長い名前は縮小して収める）
      ctx.fillStyle = '#17202a'
      let size = 52
      ctx.font = `bold ${size}px system-ui, sans-serif`
      while (size > 20 && ctx.measureText(it.name).width > CELL_W - 24) {
        size -= 4
        ctx.font = `bold ${size}px system-ui, sans-serif`
      }
      // 2行に折る（収まらない分は省略）
      const lines: string[] = []
      let rest = it.name
      while (rest && lines.length < 3) {
        let cut = rest.length
        while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > CELL_W - 24) cut--
        lines.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      if (rest && lines.length) lines[lines.length - 1] += '…'
      lines.forEach((line, j) => {
        ctx.fillText(line, cx + CELL_W / 2, cy + 150 + j * (size + 10))
      })
      if (it.operator) {
        ctx.fillStyle = '#5a6572'
        ctx.font = '26px system-ui, sans-serif'
        let op = it.operator
        while (op.length > 2 && ctx.measureText(op).width > CELL_W - 24) op = op.slice(0, -1)
        ctx.fillText(op, cx + CELL_W / 2, cy + CELL_H - 34)
      }
      ctx.strokeStyle = '#9aa4ae'
      ctx.lineWidth = 4
      ctx.strokeRect(cx + 2, cy + 2, CELL_W - 4, CELL_H - 4)
    })
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    tile.texture = tex

    // 板（幅0.55m・高さ0.82m、上端2.62m）の表裏を1ジオメトリに
    const W = 0.55 / 2
    const y0 = 1.8
    const y1 = 2.62
    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    items.forEach((it, i) => {
      const u0 = (i % ATLAS_COLS) / ATLAS_COLS
      const u1 = u0 + 1 / ATLAS_COLS
      const v1 = 1 - Math.floor(i / ATLAS_COLS) / rows
      const v0 = v1 - 1 / rows
      const sin = Math.sin(it.yaw)
      const cos = Math.cos(it.yaw)
      // 板の右方向（道路を向いたときの右）
      const rx = cos
      const rz = -sin
      for (const flip of [1, -1]) {
        const base = positions.length / 3
        const corners: [number, number, number, number][] = [
          [-W, y0, u0, v0],
          [W, y0, u1, v0],
          [W, y1, u1, v1],
          [-W, y1, u0, v1],
        ]
        for (const [along, y, u, v] of corners) {
          positions.push(it.x + rx * along * flip, it.y + y, it.z + rz * along * flip)
          uvs.push(u, v)
        }
        if (flip > 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
        else indices.push(base + 1, base, base + 3, base + 1, base + 3, base + 2)
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.25,
      side: THREE.DoubleSide,
    })
    const boards = new THREE.Mesh(geo, mat)
    tile.group.add(boards)
  }

  private disposeTile(tile: Tile): void {
    tile.built = false
    for (const child of [...tile.group.children]) {
      tile.group.remove(child)
      const mesh = child as THREE.Mesh
      // 共有ジオメトリ・マテリアル（ポール・屋根・ベンチ）は捨てない
      if (mesh.geometry !== this.poleGeo && mesh.geometry !== this.roofGeo && mesh.geometry !== this.benchGeo) {
        mesh.geometry?.dispose()
      }
      const mat = mesh.material as THREE.MeshStandardMaterial
      if (mat && mat !== this.poleMat && mat !== this.roofMat && mat !== this.benchMat) mat.dispose()
      // InstancedMesh（ポール・屋根・ベンチ）のインスタンス行列バッファを解放する
      if (child instanceof THREE.InstancedMesh) child.dispose()
    }
    tile.texture?.dispose()
    tile.texture = null
  }

  /**
   * url は実ファイルの無い extras/bus.json（タイルは extras/bus-tiles/）。
   * タイル形式では近傍タイルが空でもインスタンスを返す（配置は update で進む）。
   * 低画質ゲート時は null。manifest が無い旧形式では extras/index.json の
   * bus ファイル一覧（無ければ bus-01/02）から bus-*.json を一括で読み、
   * 疑似タイルとして配置する。読めない・0件なら従来どおり null
   * （PoiProps 側のバス停表示にフォールバックさせるため）。
   */
  static async load(url: string, net: RoadNetwork, terrain: Terrain | null): Promise<BusStops | null> {
    // バス停は低画質ゲート対象（dataGating.ts。旧形式の bus-*.json も含む）
    if (liteDataGatingEnabled()) return null
    const source = PointTileSource.for(url)
    if (source.gated) return null
    try {
      const manifest = await source.init()
      const self = new BusStops(source, manifest !== null, net, terrain)
      if (manifest) return self
      const indexUrl = url.replace(/[^/]+$/, 'index.json')
      const extrasIndex = await loadJsonCached<{
        categories?: Record<string, { files?: string[] }>
      }>(indexUrl)
      const busFiles = extrasIndex?.categories?.bus?.files
      const busUrls = busFiles?.length
        ? busFiles.map((f) => url.replace(/[^/]+$/, f))
        : [url.replace(/[^/]+$/, 'bus-01.json'), url.replace(/[^/]+$/, 'bus-02.json')]
      let planned = 0
      for (const busUrl of busUrls) {
        const data = await loadJsonCached<BusTileData>(busUrl)
        if (data) planned += self.planDataTile(LEGACY_TILE_KEY, data)
      }
      // 配置済みデータは Stop に写してあるので、解析済みJSONはキャッシュから外す
      releaseJsonCache([indexUrl, ...busUrls])
      return planned ? self : null
    } catch {
      return null
    }
  }
}
