/**
 * 名前付き建物の壁に、建物名の看板を付ける。
 * 名前は tools/osm/extract_building_names.py が OpenStreetMap から作った
 * buildings/building-names.json、付ける壁と高さは tools/plateau/building-signs.ts が
 * PLATEAU の建物と突き合わせて決めた buildings/signs.json
 * （高い建物は屋上付近、低い建物は入口の上。店看板と重なる低い建物は除いてある）。
 *
 * signs.json は全域を一括では読まず、tools/osm/tile_points.py が切った
 * buildings/signs-tiles/ の1kmタイルをプレイヤー近傍だけ遅延読み込みし、
 * 離れたら配置ごと捨てる（pointTiles.ts。manifest が無い古いデータでは
 * signs.json 全体を疑似タイル1枚として読む従来フォールバック）。
 * 低画質ゲート時は load が null を返す。
 *
 * 看板の絵は名前ごとに違うので、タイル（400m）ごとにアトラス（最大2048×1024、
 * 1枚に 512×64 の看板を最大64枚。行数は実件数から決め、低画質は半解像度）を
 * Canvas で作り、板を1つの形状にまとめる。
 * アトラスは近くのタイルだけ作り、遠ざかったら捨てる（全部作るとメモリを圧迫するため。
 * 低画質では保持マージンも +600m から +200m に短くする）。
 * 夜間は店看板と同じく emissive で光る（Muse35: 共有発光度で昼0.08→夜0.52へ
 * 連続的に移し、用途係数で店舗・宿泊を明るく住宅・倉庫を控えめにする。
 * 基準は nightEmission.ts、記録は docs/r4-muse35.md）。
 * 入口付近の低い看板（高さ8m以下）で、店データに同名の店が30m以内にあるものは
 * 店看板と重なるため出さない。屋上付近の高い看板は店先と併存してよい（2026-12-12）。
 * 店データも全域は読まず、看板タイルの近傍の店タイル
 * （PointTileSource.for(shops.json) の共有取得源）だけを参照して判定する。
 */
import * as THREE from 'three'
import { LEGACY_TILE_KEY, PointTileResident, PointTileSource } from './pointTiles.ts'
import type { Terrain } from './Terrain.ts'
import { inFrontRect, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'
import { atlasLayout, retainedMargin } from './textureMemory.ts'
import {
  buildingSignUsageFactor,
  EMISSIVE_CAPS,
  nightEmissionUniform,
  setNightEmission,
} from './nightEmission.ts'

/** [x, z, 外向きx, 外向きz, 看板の幅, 看板中心の高さ（地面から）, 用途クラス, 名前] */
type SignData = [number, number, number, number, number, number, number, string]

const TILE = 400
/** 看板を表示する距離の上限（m）。update の radius より小さい方まで */
const VIEW_DIST = 900
/** アトラスの1コマ（看板1枚）の大きさと、1枚のアトラスに入る数 */
const CELL_W = 512
const CELL_H = 64
const COLS = 4
const ROWS = 16
const PER_ATLAS = COLS * ROWS
const FONT = `"Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`

/** 用途クラスごとの看板の帯の色（0 不明 / 2 共同住宅 / 3 店舗 / 4 業務 / 5 宿泊 / 6 文化厚生 / 7 教育 / 8 官公庁 / 9 運輸倉庫 / 10 工場） */
const BAND: Record<number, string> = {
  0: '#5a6472',
  2: '#7a6a4f',
  3: '#a03c26',
  4: '#2c4a72',
  5: '#6e3a5c',
  6: '#2e7a6a',
  7: '#3a6e35',
  8: '#44506a',
  9: '#6a5a3a',
  10: '#5c5c5c',
}

/**
 * 発光の昼夜追随（Muse35）。従来は emissiveIntensity 0.4 固定で、
 * 昼も夜も同じ強さで光っていた。共有発光度（nightEmission.ts。
 * applySkyToBuildings が毎フレーム更新）で昼0.08→夜0.52へ連続的に
 * 移し、用途係数 aGlow（店舗・宿泊は明るく住宅・倉庫は控えめ）を掛ける。
 * アトラス・描画命令は従来どおり（属性1つ追加のみ）。
 */
function applyEmissionPatch(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEmission = nightEmissionUniform
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uEmission;\nvarying float vGlow;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float e = uEmission * uEmission * (3.0 - 2.0 * uEmission);
          float dayScale = ${EMISSIVE_CAPS.buildingSignDay.toFixed(3)} / ${EMISSIVE_CAPS.buildingSignNight.toFixed(3)};
          totalEmissiveRadiance *= mix(dayScale, 1.0, e) * vGlow;
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'building-sign-emission'
}

interface Chunk {
  signs: SignData[]
  mesh: THREE.Mesh | null
  texture: THREE.CanvasTexture | null
  material: THREE.MeshStandardMaterial | null
}

/** 配置済みの看板1枚。src は由来のデータタイルキー（破棄時に影響分だけ外す） */
interface PlannedSign {
  s: SignData
  src: string
}

/** 描画用の内部タイル（400m）。データタイルの追加・破棄で items が変わったら作り直す */
interface Tile {
  key: string
  cx: number
  cz: number
  group: THREE.Group
  items: PlannedSign[]
  /** items から切り分けたアトラス単位。items が変わったら null に戻して作り直す */
  chunks: Chunk[] | null
}

interface SignsTileData {
  signs: SignData[]
}

interface ShopPoint {
  x: number
  z: number
  name?: string
}

export class BuildingSigns {
  readonly group = new THREE.Group()
  private tiles = new Map<string, Tile>()
  /** データタイルキー → そのデータが入っている内部タイルキー */
  private byDataTile = new Map<string, Set<string>>()
  /** 直近 update の中心・表示半径（pendingWork をその場で数えるため） */
  private lastX = 0
  private lastZ = 0
  private lastView = -1
  /** 店タイルごとの重複判定用格子（看板タイルごとに作り直さない） */
  private shopGridCache = new WeakMap<object, Map<string, ShopPoint[]>>()
  private terrain: Terrain | null
  private source: PointTileSource
  private shopsSource: PointTileSource
  private resident: PointTileResident<SignsTileData>

  private constructor(source: PointTileSource, shopsSource: PointTileSource, terrain: Terrain | null) {
    this.source = source
    this.shopsSource = shopsSource
    this.terrain = terrain
    this.resident = new PointTileResident<SignsTileData>(
      source,
      (key, data) => this.planDataTile(key, data),
      (key) => this.removeDataTile(key),
    )
  }

  /** データタイル1枚分の看板を内部タイルへ配置する（店看板との重複除去込み） */
  private async planDataTile(key: string, data: SignsTileData): Promise<void> {
    if (this.byDataTile.has(key)) return // 二重計画で看板が重ならないように
    const signs = Array.isArray(data?.signs) ? data.signs : []
    const kept = await this.dropShopDuplicates(key, signs)
    // 店タイル取得中に保持半径の外へ出て破棄されていたら配置しない
    // （戻ってきたときに resident が読み直して二重配置になるのを防ぐ）
    if (!this.resident.isRetained(key)) return
    const touched = new Set<string>()
    for (const s of kept) {
      const tx = Math.floor(s[0] / TILE)
      const tz = Math.floor(s[1] / TILE)
      const tkey = `${tx}_${tz}`
      let tile = this.tiles.get(tkey)
      if (!tile) {
        const group = new THREE.Group()
        group.visible = false
        tile = { key: tkey, cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items: [], chunks: null }
        this.tiles.set(tkey, tile)
      }
      tile.items.push({ s, src: key })
      touched.add(tkey)
    }
    this.byDataTile.set(key, touched)
    try {
      for (const tkey of touched) this.invalidateTile(this.tiles.get(tkey)!)
    } catch (e) {
      this.removeDataTile(key) // 部分登録を残さない
      throw e
    }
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
      if (tile.items.length === 0) {
        this.invalidateTile(tile)
        this.group.remove(tile.group)
        this.tiles.delete(tkey)
      } else {
        this.invalidateTile(tile)
      }
    }
  }

  /** items が変わった内部タイルのジオメトリを捨て、再構築対象に戻す */
  private invalidateTile(tile: Tile): void {
    if (!tile.chunks) return
    for (const chunk of tile.chunks) this.disposeChunk(tile, chunk)
    tile.chunks = null
  }

  /**
   * 入口付近の低い看板のうち、同名の店が30m以内にあるものを除く。
   * 店は看板タイル近傍の店タイルだけを読む（全域は読まない）。
   * 店データが読めなければ看板はそのまま出す。
   */
  private async dropShopDuplicates(key: string, signs: SignData[]): Promise<SignData[]> {
    if (!signs.some((s) => s[5] <= 8)) return signs
    try {
      let shopTiles: { data: { shops: ShopPoint[] } }[]
      const shopsManifest = await this.shopsSource.init()
      if (key === LEGACY_TILE_KEY && shopsManifest) {
        // 看板だけ旧形式・店はタイル形式の混在では、全域の店タイルを
        // 読まないよう、すでに常駐している店タイルだけで判定する
        shopTiles = this.shopsSource
          .residentKeys()
          .map((k) => ({ data: this.shopsSource.data<{ shops: ShopPoint[] }>(k)! }))
          .filter((t) => t.data)
      } else {
        // 看板タイル全体＋30m を覆う半径で店タイルを取得する
        // （旧形式同士では疑似タイル1枚が返る）
        let cx = 0
        let cz = 0
        let radius = 0
        if (key === LEGACY_TILE_KEY) {
          let minX = Infinity
          let maxX = -Infinity
          let minZ = Infinity
          let maxZ = -Infinity
          for (const s of signs) {
            minX = Math.min(minX, s[0])
            maxX = Math.max(maxX, s[0])
            minZ = Math.min(minZ, s[1])
            maxZ = Math.max(maxZ, s[1])
          }
          cx = (minX + maxX) / 2
          cz = (minZ + maxZ) / 2
          radius = Math.hypot(maxX - minX, maxZ - minZ) / 2 + 30
        } else {
          const [tx, tz] = key.split('_').map(Number)
          cx = (tx + 0.5) * this.source.tileSize
          cz = (tz + 0.5) * this.source.tileSize
          radius = this.source.tileSize * 0.71 + 30
        }
        shopTiles = await this.shopsSource.ensure<{ shops: ShopPoint[] }>(cx, cz, radius)
      }
      // 店タイルの格子はデータ本体を鍵に保持する。隣の看板タイルを
      // 計画するたびに同じ店タイル分を作り直さない
      const grids: Map<string, ShopPoint[]>[] = []
      for (const { data } of shopTiles) {
        if (!Array.isArray(data?.shops)) continue
        let grid = this.shopGridCache.get(data)
        if (!grid) {
          grid = new Map<string, ShopPoint[]>()
          for (const shop of data.shops) {
            if (!shop.name) continue
            const gkey = `${Math.floor(shop.x / 30)}_${Math.floor(shop.z / 30)}`
            let list = grid.get(gkey)
            if (!list) grid.set(gkey, (list = []))
            list.push(shop)
          }
          this.shopGridCache.set(data, grid)
        }
        if (grid.size) grids.push(grid)
      }
      if (!grids.length) return signs
      return signs.filter((sign) => {
        if (sign[5] > 8) return true
        const gx = Math.floor(sign[0] / 30)
        const gz = Math.floor(sign[1] / 30)
        for (const grid of grids) {
          for (let a = -1; a <= 1; a++) {
            for (let b = -1; b <= 1; b++) {
              for (const shop of grid.get(`${gx + a}_${gz + b}`) ?? []) {
                const dx = shop.x - sign[0]
                const dz = shop.z - sign[1]
                if (dx * dx + dz * dz < 30 * 30 && shop.name === sign[7]) return false
              }
            }
          }
        }
        return true
      })
    } catch {
      return signs
    }
  }

  /**
   * 近くのタイルだけ表示し、そのアトラスを作る。遠ざかったタイルのアトラスは捨てる。
   * アトラス生成は1回の呼び出しで最大4枚まで（読み込み直後の固まりを避ける。
   * Game.ts から0.5秒ごとに呼ばれるので、数秒で近くの分がそろう）。
   */
/** 最終処理ダイアログ用: まだ生成できていないアトラス数＋取得中 */
  get pendingWork(): number {
    // update の間に計画が終わった分も数に入れるため、その場で数える
    // （集計を保持すると生成前なのに残作業0に見える）
    let work = this.resident.pendingWork
    if (this.lastView < 0) return work
    for (const t of this.tiles.values()) {
      const d = Math.hypot(t.cx - this.lastX, t.cz - this.lastZ) - TILE * 0.71
      if (d >= this.lastView) continue
      if (!t.chunks) work += Math.ceil(t.items.length / PER_ATLAS)
      else for (const chunk of t.chunks) if (!chunk.mesh) work++
    }
    return work
  }

  /**
   * 夜の強さ（0〜1）を共有発光度へ反映する。現行の接続では
   * applySkyToBuildings が天候込みの発光度を毎フレーム書くため
   * 呼び出しは不要だが、Game.ts 側で明示接続する場合の入口として残す。
   * dispose は既存の chunk 破棄（material.dispose）で足りる。
   */
  setNight(night: number): void {
    setNightEmission(Math.max(nightEmissionUniform.value, night))
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(radius, VIEW_DIST)
    this.lastX = x
    this.lastZ = z
    this.lastView = view
    // データタイルは表示半径＋余裕で取得し、取得半径＋600m まで配置を保持する
    const fetchRadius = view + 400
    const retainRadius = fetchRadius + 600
    this.resident.update(x, z, fetchRadius, retainRadius)
    // 重複判定用に読んだ店タイルのキャッシュも遠い分は捨てる
    // （共有取得源のキャッシュ掃除で、店看板側の配置は壊れない）
    this.shopsSource.releaseFar(x, z, retainRadius + this.shopsSource.tileSize)
    let budget = 4
    // 近い順に作る
    const sorted = sortByDistance([...this.tiles.values()], x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        // 生成・保持は全方向、描画だけ前方に絞る（振り向きで作り直さない）
        showTile(this.group, t.group, inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250))
        if (!t.chunks) {
          t.chunks = []
          for (let i = 0; i < t.items.length; i += PER_ATLAS) {
            t.chunks.push({
              signs: t.items.slice(i, i + PER_ATLAS).map((it) => it.s),
              mesh: null,
              texture: null,
              material: null,
            })
          }
        }
        for (const chunk of t.chunks) {
          if (!chunk.mesh && budget > 0) {
            try {
              this.buildChunk(t, chunk)
            } catch (e) {
              // 途中まで作ったアトラスを解放して未生成に戻す
              chunk.texture?.dispose()
              chunk.material?.dispose()
              chunk.texture = null
              chunk.material = null
              throw e
            }
            budget--
          }
        }
      } else {
        showTile(this.group, t.group, false)
        if (d > view + retainedMargin(600) && t.chunks) {
          for (const chunk of t.chunks) this.disposeChunk(t, chunk)
        }
      }
    }
  }

  private buildChunk(tile: Tile, chunk: Chunk): void {
    const layout = atlasLayout(chunk.signs.length, COLS, ROWS, CELL_W, CELL_H)
    const canvas = document.createElement('canvas')
    canvas.width = layout.width
    canvas.height = layout.height
    const ctx = canvas.getContext('2d')!
    ctx.scale(layout.factor, layout.factor)
    chunk.signs.forEach((s, i) => {
      const cx = (i % COLS) * CELL_W
      const cy = Math.floor(i / COLS) * CELL_H
      this.drawSign(ctx, cx, cy, s[7], s[6])
    })
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: texture,
      // 夜の上限。昼は applyEmissionPatch が共有発光度で沈める
      emissiveIntensity: EMISSIVE_CAPS.buildingSignNight,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
    applyEmissionPatch(material)
    // 途中で失敗しても呼び出し側が解放できるよう先に持たせる
    chunk.texture = texture
    chunk.material = material

    const n = chunk.signs.length
    const pos = new Float32Array(n * 4 * 3)
    const uv = new Float32Array(n * 4 * 2)
    const glow = new Float32Array(n * 4)
    const idx = new Uint32Array(n * 6)
    chunk.signs.forEach((s, i) => {
      const [x, z, ox, oz, w, y] = s
      // 用途係数は看板ごとに安定（再生成しても同じ値）
      glow.fill(buildingSignUsageFactor(s[6]), i * 4, i * 4 + 4)
      const h = w * (CELL_H / CELL_W)
      const groundY = this.terrain?.sample(x, z) ?? 0
      const cy = groundY + y
      // 壁から少し外へ出して、壁面と重ならないようにする
      const px = x + ox * 0.12
      const pz = z + oz * 0.12
      // 壁に沿う向き（外向きを右に90°回した向き。文字が鏡にならない側）
      const ax = oz
      const az = -ox
      for (let j = 0; j < 4; j++) {
        const along = (j === 0 || j === 3 ? -w : w) / 2
        const up = (j < 2 ? -h : h) / 2
        const o = (i * 4 + j) * 3
        pos[o] = px + ax * along
        pos[o + 1] = cy + up
        pos[o + 2] = pz + az * along
      }
      const col = i % COLS
      const row = Math.floor(i / COLS)
      const u0 = col / COLS
      const u1 = (col + 1) / COLS
      // Canvas の上端が v=1 側になるよう、行を上下逆に割り当てる
      const v1 = 1 - row / layout.rows
      const v0 = 1 - (row + 1) / layout.rows
      const uo = i * 8
      uv[uo] = u0; uv[uo + 1] = v0
      uv[uo + 2] = u1; uv[uo + 3] = v0
      uv[uo + 4] = u1; uv[uo + 5] = v1
      uv[uo + 6] = u0; uv[uo + 7] = v1
      const b = i * 4
      idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6)
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1))
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeBoundingSphere()
    const mesh = new THREE.Mesh(geo, material)
    tile.group.add(mesh)
    chunk.mesh = mesh
  }

  private disposeChunk(tile: Tile, chunk: Chunk): void {
    if (!chunk.mesh) return
    tile.group.remove(chunk.mesh)
    chunk.mesh.geometry.dispose()
    chunk.texture?.dispose()
    chunk.material?.dispose()
    chunk.mesh = null
    chunk.texture = null
    chunk.material = null
  }

  /** 看板1枚をアトラスのコマに描く（暗い地に白文字、左に用途色の帯） */
  private drawSign(ctx: CanvasRenderingContext2D, cx: number, cy: number, name: string, k: number): void {
    ctx.fillStyle = '#14181f'
    ctx.fillRect(cx, cy, CELL_W, CELL_H)
    ctx.fillStyle = BAND[k] ?? BAND[0]
    ctx.fillRect(cx, cy, 14, CELL_H)
    ctx.fillStyle = '#f2f4f6'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    // 名前の長さに合わせて文字を縮め、それでも収まらなければ「…」で省略する
    let size = 40
    ctx.font = `bold ${size}px ${FONT}`
    const maxW = CELL_W - 56
    const measured = ctx.measureText(name).width
    if (measured > maxW) {
      size = Math.max(18, Math.floor((size * maxW) / measured))
      ctx.font = `bold ${size}px ${FONT}`
    }
    let label = name
    if (ctx.measureText(label).width > maxW) {
      while (label.length > 1 && ctx.measureText(`${label}…`).width > maxW) label = label.slice(0, -1)
      label = `${label}…`
    }
    ctx.fillText(label, cx + CELL_W / 2 + 7, cy + CELL_H / 2 + 2)
  }

  /**
   * タイル形式では近傍タイルが空でもインスタンスを返す（配置は update で進む）。
   * 低画質ゲート時は null。manifest が無い旧形式では全域JSONを疑似タイルとして
   * 先に読んでおき、読めない・空なら従来どおり null。
   */
  static async load(url: string, terrain: Terrain | null): Promise<BuildingSigns | null> {
    const source = PointTileSource.for(url)
    if (source.gated) return null
    try {
      const manifest = await source.init()
      if (!manifest) {
        const tiles = await source.ensure<SignsTileData>(0, 0, 0)
        const data = tiles[0]?.data
        if (!data || !Array.isArray(data.signs) || data.signs.length === 0) return null
      }
      const shopsUrl = url.replace(/buildings\/signs\.json$/, 'shops/shops.json')
      return new BuildingSigns(source, PointTileSource.for(shopsUrl), terrain)
    } catch {
      return null
    }
  }
}
