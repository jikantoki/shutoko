/**
 * 名前付き建物の壁に、建物名の看板を付ける。
 * 名前は tools/osm/extract_building_names.py が OpenStreetMap から作った
 * buildings/building-names.json、付ける壁と高さは tools/plateau/building-signs.ts が
 * PLATEAU の建物と突き合わせて決めた buildings/signs.json
 * （高い建物は屋上付近、低い建物は入口の上。店看板と重なる低い建物は除いてある）。
 *
 * 看板の絵は名前ごとに違うので、タイル（400m）ごとにアトラス（最大2048×1024、
 * 1枚に 512×64 の看板を最大64枚。行数は実件数から決め、低画質は半解像度）を
 * Canvas で作り、板を1つの形状にまとめる。
 * アトラスは近くのタイルだけ作り、遠ざかったら捨てる（全部作るとメモリを圧迫するため。
 * 低画質では保持マージンも +600m から +200m に短くする）。
 * 夜間は店看板と同じく emissive で光る。
 * 入口付近の低い看板（高さ8m以下）で、店データに同名の店が30m以内にあるものは
 * 店看板と重なるため出さない。屋上付近の高い看板は店先と併存してよい（2026-12-12）。
 */
import * as THREE from 'three'
import { loadJsonCached } from './dataCache.ts'
import type { Terrain } from './Terrain.ts'
import { inFrontRect, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'
import { atlasLayout, retainedMargin } from './textureMemory.ts'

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

interface Chunk {
  signs: SignData[]
  mesh: THREE.Mesh | null
  texture: THREE.CanvasTexture | null
  material: THREE.MeshStandardMaterial | null
}

interface Tile {
  cx: number
  cz: number
  group: THREE.Group
  chunks: Chunk[]
}

export class BuildingSigns {
  readonly group = new THREE.Group()
  private tiles: Tile[] = []
  private pendingWorkCount = 0
  private terrain: Terrain | null

  private constructor(signs: SignData[], terrain: Terrain | null) {
    this.terrain = terrain
    const byTile = new Map<string, { tx: number; tz: number; list: SignData[] }>()
    for (const s of signs) {
      const tx = Math.floor(s[0] / TILE)
      const tz = Math.floor(s[1] / TILE)
      const key = `${tx}_${tz}`
      let entry = byTile.get(key)
      if (!entry) byTile.set(key, (entry = { tx, tz, list: [] }))
      entry.list.push(s)
    }
    for (const { tx, tz, list } of byTile.values()) {
      const group = new THREE.Group()
      group.visible = false
      this.group.add(group)
      const chunks: Chunk[] = []
      for (let i = 0; i < list.length; i += PER_ATLAS) {
        chunks.push({ signs: list.slice(i, i + PER_ATLAS), mesh: null, texture: null, material: null })
      }
      this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, chunks })
    }
  }

  /**
   * 近くのタイルだけ表示し、そのアトラスを作る。遠ざかったタイルのアトラスは捨てる。
   * アトラス生成は1回の呼び出しで最大4枚まで（読み込み直後の固まりを避ける。
   * Game.ts から0.5秒ごとに呼ばれるので、数秒で近くの分がそろう）。
   */
/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(radius, VIEW_DIST)
    let budget = 4
    this.pendingWorkCount = 0
    // 近い順に作る
    const sorted = sortByDistance(this.tiles, x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        // 生成・保持は全方向、描画だけ前方に絞る（振り向きで作り直さない）
        showTile(this.group, t.group, inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250))
        for (const chunk of t.chunks) {
          if (!chunk.mesh && budget > 0) {
            this.buildChunk(t, chunk)
            budget--
          } else if (!chunk.mesh) {
            this.pendingWorkCount++
          }
        }
      } else {
        showTile(this.group, t.group, false)
        if (d > view + retainedMargin(600)) {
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
      emissiveIntensity: 0.4,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })

    const n = chunk.signs.length
    const pos = new Float32Array(n * 4 * 3)
    const uv = new Float32Array(n * 4 * 2)
    const idx = new Uint32Array(n * 6)
    chunk.signs.forEach((s, i) => {
      const [x, z, ox, oz, w, y] = s
      const h = w * (CELL_H / CELL_W)
      const groundY = this.terrain?.sample(x, z) ?? 0
      const cy = groundY + y
      // 壁から少し外へ出して、壁面と重ならないようにする
      const px = x + ox * 0.12
      const pz = z + oz * 0.12
      // 壁に沿う向き（外向きを右に90°回した向き。文字が鏡にならない側）
      const ax = oz
      const az = -ox
      const corners: [number, number][] = [
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [w / 2, h / 2],
        [-w / 2, h / 2],
      ]
      corners.forEach(([along, up], j) => {
        const o = (i * 4 + j) * 3
        pos[o] = px + ax * along
        pos[o + 1] = cy + up
        pos[o + 2] = pz + az * along
      })
      const col = i % COLS
      const row = Math.floor(i / COLS)
      const u0 = col / COLS
      const u1 = (col + 1) / COLS
      // Canvas の上端が v=1 側になるよう、行を上下逆に割り当てる
      const v1 = 1 - row / layout.rows
      const v0 = 1 - (row + 1) / layout.rows
      const uvs: [number, number][] = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ]
      uvs.forEach(([u, v], j) => {
        uv[(i * 4 + j) * 2] = u
        uv[(i * 4 + j) * 2 + 1] = v
      })
      const b = i * 4
      idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6)
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeBoundingSphere()
    const mesh = new THREE.Mesh(geo, material)
    tile.group.add(mesh)
    chunk.mesh = mesh
    chunk.texture = texture
    chunk.material = material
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

  static async load(url: string, terrain: Terrain | null): Promise<BuildingSigns | null> {
    try {
      const data = await loadJsonCached<{ signs: SignData[] }>(url)
      if (!data) return null
      if (!Array.isArray(data.signs) || data.signs.length === 0) return null
      let signs = data.signs
      try {
        const sd = await loadJsonCached<{ shops: { x: number; z: number; name: string }[] }>(
          url.replace(/buildings\/signs\.json$/, 'shops/shops.json'))
        if (sd) {
          const grid = new Map<string, { x: number; z: number; name: string }[]>()
          for (const shop of sd.shops) {
            if (!shop.name) continue
            const key = `${Math.floor(shop.x / 30)}_${Math.floor(shop.z / 30)}`
            let list = grid.get(key)
            if (!list) grid.set(key, (list = []))
            list.push(shop)
          }
          signs = signs.filter((sign) => {
            if (sign[5] > 8) return true
            const gx = Math.floor(sign[0] / 30)
            const gz = Math.floor(sign[1] / 30)
            for (let a = -1; a <= 1; a++) {
              for (let b = -1; b <= 1; b++) {
                for (const shop of grid.get(`${gx + a}_${gz + b}`) ?? []) {
                  if (Math.hypot(shop.x - sign[0], shop.z - sign[1]) < 30 && shop.name === sign[7]) return false
                }
              }
            }
            return true
          })
        }
      } catch {
        // 店データが読めなければ建物名看板はそのまま出す
      }
      return new BuildingSigns(signs, terrain)
    } catch {
      return null
    }
  }
}
