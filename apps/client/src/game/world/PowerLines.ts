/**
 * 送電鉄塔・送電線（K9、2026-12-26）の描画。配置計画は powerPlan.ts。
 *
 * データ: extras/power-tiles/ の1kmタイル（tools/osm/tile_points.py が
 * extras/power*.json から tower/line/minor_line だけに絞り、線はタイル
 * 境界で切って入れる）をプレイヤー近傍だけ遅延読み込みし、離れたら
 * 捨てる（pointTiles.ts、Barriers.ts と同じ流儀。load には実ファイルの
 * 無い extras/power.json を渡す）。中画質以上だけ有効（powerGate）。
 * 鉄塔はラチス構造の単位ジオメトリを InstancedMesh で、導体は弛度付き
 * 折れ線を LineSegments で描く（500m内部タイルあたり最大2描画命令）。
 *
 * データ不在時の扱い（重要）: power の抽出自体は extract_extras.py に
 * 既にある（tower 140件）が、タイル化は K9 で足したばかりで、生成済み
 * データに power-tiles/ が在るかはこの環境では確認できていない
 * （sparse コピーで public/data が無い）。manifest が無ければ
 * available=false のまま何も描かず、エラーにもしない。全域 power.json の
 * 一括読み込みへは落とさない。再生成（ユーザー側、データのある環境で）:
 *   python3 tools/osm/tile_points.py apps/client/public/data/extras
 * （power*.json 自体が無い場合だけ先に
 *  python3 tools/osm/extract_extras.py apps/client/public/data/extras --only power）
 *
 * 接続（Game.ts）:
 * - 生成: `const power = await PowerLines.load(`${DATA}/extras/power.json`,
 *   this.terrain, qualityLevel)` して `scene.add(power.group)`。
 *   データが無くてもインスタンスは返る（available=false）ので分岐不要。
 * - 更新: ストリーム更新で `power.update(streamCx, streamCz, detail(), front)`
 * - 画質変更: `power.setQuality(level, lite)`（作ったタイルは作り直す）
 * - 破棄: `power.dispose()`（group は呼び出し側で scene から外す）
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  conductorOffsets,
  conductorPoint,
  filterPowerByGate,
  planPower,
  powerGate,
  powerGateForDensity,
  powerTileKey,
  POWER_TILE,
  type PowerGate,
  type PowerQualityLevel,
  type PowerSpan,
  type PowerTower,
} from './powerPlan.ts'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import { inFrontRect, showTile, sortByDistance, type FrontDir } from './frontFilter.ts'
import type { Terrain } from './Terrain.ts'

export type { PowerQualityLevel } from './powerPlan.ts'

const MAX_BUILDS_PER_UPDATE = 3

interface PlacedTower extends PowerTower {
  y: number
  src: string
}

interface PlacedSpan extends PowerSpan {
  /** 両端の地面標高（導体の y に足す） */
  ya: number
  yb: number
  src: string
}

interface Tile {
  key: string
  cx: number
  cz: number
  group: THREE.Group
  towers: PlacedTower[]
  spans: PlacedSpan[]
  built: boolean
  meshes: THREE.Object3D[]
}

/** 2点間を結ぶ角材（単位鉄塔の部材用） */
function beam(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  thick: number,
): THREE.BufferGeometry {
  const dir = new THREE.Vector3(bx - ax, by - ay, bz - az)
  const len = dir.length()
  const geo = new THREE.BoxGeometry(thick, len, thick)
  const q = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.normalize(),
  )
  geo.applyQuaternion(q)
  geo.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2)
  return geo
}

/**
 * 単位鉄塔ジオメトリ（高さ1、腕金は X 方向・両側3段、脚の半幅0.5）。
 * インスタンス側で scale=(height*0.15, height, height*0.15) とし、
 * 腕金の実長はジオメトリ側の半幅0.85×scale で決まる（電圧で腕金が
 * 長い鉄塔は scale.x だけ伸ばす）。部材は角材の集合で、遠目に
 * ラチスの透け感が出る程度の本数に抑える。
 */
export function buildTowerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const levels = [0, 0.22, 0.44, 0.64, 0.8]
  const halfAt = (y: number): number => 0.5 + (0.13 - 0.5) * Math.min(1, y / 0.8)
  const corners = (y: number): Array<[number, number]> => {
    const h = halfAt(y)
    return [[-h, -h], [h, -h], [h, h], [-h, h]]
  }
  // 脚（4本を段ごとに継ぐ）
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i + 1 < levels.length; i++) {
      const [ax, az] = corners(levels[i])[c]
      const [bx, bz] = corners(levels[i + 1])[c]
      parts.push(beam(ax, levels[i], az, bx, levels[i + 1], bz, 0.045))
    }
  }
  // 水平材＋斜材（4面×各段）
  for (let i = 0; i + 1 < levels.length; i++) {
    const lo = corners(levels[i])
    const hi = corners(levels[i + 1])
    for (let c = 0; c < 4; c++) {
      const n = (c + 1) % 4
      parts.push(beam(lo[c][0], levels[i + 1], lo[c][1], lo[n][0], levels[i + 1], lo[n][1], 0.03))
      parts.push(beam(lo[c][0], levels[i], lo[c][1], hi[n][0], levels[i + 1], hi[n][1], 0.025))
      parts.push(beam(lo[n][0], levels[i], lo[n][1], hi[c][0], levels[i + 1], hi[c][1], 0.025))
    }
  }
  // 塔体上部（腕金段の背骨）と頂部
  parts.push(beam(0, 0.8, 0, 0, 1.04, 0, 0.07))
  for (const y of [0.81, 0.89, 0.97]) {
    // 腕金（両側へ張り出し、先端へ少し上がる）と斜め支え
    for (const side of [-1, 1]) {
      parts.push(beam(0, y, 0, side * 0.85, y + 0.015, 0, 0.04))
      parts.push(beam(0, y - 0.09, 0, side * 0.8, y + 0.01, 0, 0.025))
      // 碍子（腕金先端から垂れる短い棒）
      parts.push(beam(side * 0.85, y + 0.015, 0, side * 0.85, y - 0.035, 0, 0.02))
    }
    parts.push(beam(-0.16, y, -0.16, 0.16, y, 0.16, 0.025))
    parts.push(beam(-0.16, y, 0.16, 0.16, y, -0.16, 0.025))
  }
  const merged = mergeGeometries(parts)
  for (const p of parts) p.dispose()
  if (!merged) throw new Error('鉄塔ジオメトリの統合に失敗')
  return merged
}

export class PowerLines {
  readonly group = new THREE.Group()
  /** power-tiles/manifest.json が読めたか。false なら何も描かない（不在フォールバック） */
  readonly available: boolean
  private tiles = new Map<string, Tile>()
  private byDataTile = new Map<string, Set<string>>()
  private resident: PointTileResident<unknown> | null
  private terrain: Terrain | null
  private gate: PowerGate
  private towerGeo: THREE.BufferGeometry | null = null
  private towerMat: THREE.Material | null = null
  private wireMat: THREE.Material | null = null
  private pendingBuilds = 0
  private lastX = 0
  private lastZ = 0
  private hasUpdated = false
  private disposed = false

  private constructor(
    source: PointTileSource | null,
    terrain: Terrain | null,
    gate: PowerGate,
  ) {
    this.available = source !== null
    this.terrain = terrain
    this.gate = gate
    this.resident = source
      ? new PointTileResident<unknown>(
          source,
          (key, data) => { this.planDataTile(key, data) },
          (key) => this.removeDataTile(key),
        )
      : null
  }

  /**
   * url は実ファイルの無い extras/power.json（タイルは extras/power-tiles/）。
   * manifest が無い・読めない場合は available=false のインスタンスを返す
   * （例外を投げない。低画質でも manifest だけは確認し、画質を上げたときに
   * setQuality から有効化できるようにする）。
   */
  static async load(
    url: string,
    terrain: Terrain | null,
    quality: PowerQualityLevel | { treeDensity: number; lite?: boolean } = 'mid',
  ): Promise<PowerLines> {
    const gate = typeof quality === 'string'
      ? powerGate(quality)
      : powerGateForDensity(quality.treeDensity, quality.lite ?? false)
    try {
      const source = PointTileSource.for(url)
      const manifest = await source.init()
      return new PowerLines(manifest ? source : null, terrain, gate)
    } catch {
      return new PowerLines(null, terrain, gate)
    }
  }

  /** 配置済み鉄塔・径間数（計測・検証用） */
  get counts(): { towers: number; spans: number } {
    let towers = 0
    let spans = 0
    for (const t of this.tiles.values()) {
      towers += t.towers.length
      spans += t.spans.length
    }
    return { towers, spans }
  }

  get pendingWork(): number {
    return this.pendingBuilds + (this.resident?.pendingWork ?? 0)
  }

  setQuality(level: PowerQualityLevel, lite = false): void {
    this.gate = powerGate(level, lite)
    for (const tile of this.tiles.values()) {
      if (tile.built) this.disposeTile(tile)
    }
    if (this.hasUpdated && !this.disposed) this.update(this.lastX, this.lastZ)
  }

  update(x: number, z: number, radius = this.gate.viewDist, front?: FrontDir | null): void {
    if (this.disposed) return
    this.lastX = x
    this.lastZ = z
    this.hasUpdated = true
    if (!this.available || !this.gate.enabled) {
      for (const tile of this.tiles.values()) showTile(this.group, tile.group, false)
      this.pendingBuilds = 0
      return
    }
    const view = Math.min(radius, this.gate.viewDist)
    const fetchRadius = view + 500
    this.resident?.update(x, z, fetchRadius, fetchRadius + 700)
    let budget = MAX_BUILDS_PER_UPDATE
    this.pendingBuilds = 0
    for (const tile of sortByDistance([...this.tiles.values()], x, z)) {
      const d = Math.hypot(tile.cx - x, tile.cz - z) - POWER_TILE * 0.71
      if (d < view) {
        showTile(this.group, tile.group, inFrontRect(tile.cx, tile.cz, POWER_TILE / 2, x, z, front, 350))
        if (!tile.built && budget > 0) {
          this.buildTile(tile)
          budget--
          if (!tile.built) this.pendingBuilds++
        } else if (!tile.built) {
          this.pendingBuilds++
        }
      } else {
        showTile(this.group, tile.group, false)
        if (tile.built && d > view + 600) this.disposeTile(tile)
      }
    }
  }

  private tileFor(x: number, z: number, touched: Set<string>): Tile {
    const tkey = powerTileKey(x, z)
    let tile = this.tiles.get(tkey)
    if (!tile) {
      const [tx, tz] = tkey.split('_').map(Number)
      tile = {
        key: tkey,
        cx: (tx + 0.5) * POWER_TILE,
        cz: (tz + 0.5) * POWER_TILE,
        group: new THREE.Group(),
        towers: [],
        spans: [],
        built: false,
        meshes: [],
      }
      tile.group.visible = false
      this.tiles.set(tkey, tile)
    }
    touched.add(tkey)
    return tile
  }

  private planDataTile(key: string, data: unknown): void {
    if (this.byDataTile.has(key)) this.removeDataTile(key)
    const plan = planPower(data)
    const touched = new Set<string>()
    this.byDataTile.set(key, touched)
    for (const t of plan.towers) {
      const tile = this.tileFor(t.x, t.z, touched)
      tile.towers.push({ ...t, y: (this.terrain?.sample(t.x, t.z) ?? 0) - 0.3, src: key })
    }
    for (const s of plan.spans) {
      // 径間は中点のタイルへ（両端は隣タイルへはみ出してよい）
      const tile = this.tileFor((s.a.x + s.b.x) / 2, (s.a.z + s.b.z) / 2, touched)
      tile.spans.push({
        ...s,
        ya: this.terrain?.sample(s.a.x, s.a.z) ?? 0,
        yb: this.terrain?.sample(s.b.x, s.b.z) ?? 0,
        src: key,
      })
    }
    for (const tkey of touched) {
      const tile = this.tiles.get(tkey)
      if (tile?.built) this.disposeTile(tile)
    }
  }

  private removeDataTile(key: string): void {
    const touched = this.byDataTile.get(key)
    this.byDataTile.delete(key)
    if (!touched) return
    for (const tkey of touched) {
      const tile = this.tiles.get(tkey)
      if (!tile) continue
      tile.towers = tile.towers.filter((it) => it.src !== key)
      tile.spans = tile.spans.filter((it) => it.src !== key)
      if (tile.built) this.disposeTile(tile)
      if (tile.towers.length === 0 && tile.spans.length === 0) {
        this.group.remove(tile.group)
        this.tiles.delete(tkey)
      }
    }
  }

  private ensureAssets(): void {
    if (!this.towerGeo) {
      this.towerGeo = buildTowerGeometry()
      this.towerMat = new THREE.MeshStandardMaterial({
        color: 0x8d9299,
        roughness: 0.55,
        metalness: 0.65,
      })
      this.wireMat = new THREE.LineBasicMaterial({ color: 0x1e2126 })
    }
  }

  private buildTile(tile: Tile): void {
    try {
      this.buildTileInner(tile)
      tile.built = true
    } catch (e) {
      console.warn('[送電鉄塔・送電線] タイルの構築に失敗', e)
      this.disposeTile(tile)
    }
  }

  private buildTileInner(tile: Tile): void {
    this.ensureAssets()
    const { towers, spans } = filterPowerByGate(tile.towers, tile.spans, this.gate) as {
      towers: PlacedTower[]
      spans: PlacedSpan[]
    }
    if (towers.length > 0) {
      const mesh = new THREE.InstancedMesh(this.towerGeo!, this.towerMat!, towers.length)
      const m = new THREE.Matrix4()
      const q = new THREE.Quaternion()
      const e = new THREE.Euler()
      const col = new THREE.Color()
      towers.forEach((t, i) => {
        // 腕金（local X）を armDir へ向ける。scale.x は腕金実長に合わせ、
        // 脚の幅（scale.z）は高さ比で決める
        e.set(0, Math.atan2(-t.armDz, t.armDx), 0)
        q.setFromEuler(e)
        const sx = t.armHalf / 0.85
        const sz = t.height * 0.15
        m.compose(
          new THREE.Vector3(t.x, t.y, t.z),
          q,
          new THREE.Vector3(sx, t.height, sz),
        )
        mesh.setMatrixAt(i, m)
        const v = 0.82 + ((t.srcId % 37) / 37) * 0.3
        mesh.setColorAt(i, col.setRGB(v, v, v * 1.02))
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.castShadow = true
      tile.group.add(mesh)
      tile.meshes.push(mesh)
    }
    if (spans.length > 0) {
      const positions: number[] = []
      for (const s of spans) {
        const segs = Math.max(4, Math.min(16, Math.ceil(s.len / 20)))
        for (const c of conductorOffsets(s.armHalf, s.circuits, s.minor)) {
          const a = {
            x: s.a.x + s.armDx * c.off,
            z: s.a.z + s.armDz * c.off,
            h: s.a.h * c.hRatio,
          }
          const b = {
            x: s.b.x + s.armDx * c.off,
            z: s.b.z + s.armDz * c.off,
            h: s.b.h * c.hRatio,
          }
          let prev = conductorPoint(a, b, s.sag, 0)
          for (let i = 1; i <= segs; i++) {
            const t = i / segs
            const p = conductorPoint(a, b, s.sag, t)
            positions.push(
              prev.x, s.ya + (s.yb - s.ya) * ((i - 1) / segs) + prev.y, prev.z,
              p.x, s.ya + (s.yb - s.ya) * t + p.y, p.z,
            )
            prev = p
          }
        }
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geo.computeBoundingSphere()
      const lines = new THREE.LineSegments(geo, this.wireMat!)
      tile.group.add(lines)
      tile.meshes.push(lines)
    }
  }

  private disposeTile(tile: Tile): void {
    for (const mesh of tile.meshes) {
      tile.group.remove(mesh)
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose()
      else if (mesh instanceof THREE.LineSegments) mesh.geometry.dispose()
    }
    tile.meshes = []
    tile.built = false
  }

  dispose(): void {
    this.disposed = true
    for (const tile of this.tiles.values()) {
      this.disposeTile(tile)
      this.group.remove(tile.group)
    }
    this.tiles.clear()
    this.byDataTile.clear()
    this.towerGeo?.dispose()
    this.towerGeo = null
    this.towerMat?.dispose()
    this.towerMat = null
    this.wireMat?.dispose()
    this.wireMat = null
  }
}
