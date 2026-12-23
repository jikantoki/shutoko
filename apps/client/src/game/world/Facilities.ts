/**
 * 学校・郵便局・警察・病院・銭湯・映画館・公園・神社仏閣などの施設名看板。
 * データは tools/osm/extract_facilities.py が OpenStreetMap の amenity / leisure /
 * tourism / historic 等から作る facilities/facilities.json（施設単位の名前と場所。
 * カテゴリ k の一覧は同スクリプト）。OSM で取れるものはできるだけ取り込む方針で、
 * 件数が膨大な案内板（tourism=information）や無名の公園等は抽出側で絞る。
 * 建物名データは校舎ごとの名前で用途も教育系で一括りのため、こちらを使う。
 *
 * ホテル（建物用途=宿泊）と神社・寺・教会（建物名から判定）は、既存の
 * buildings/building-names.json から取り込む（k=12〜15。同じ名前の近接重複は除く）。
 * ガソリンスタンド・自動車ディーラー・整備工場（k=16〜18）は
 * tools/osm/extract_auto.py の auto.json を同じ形式で読み込む。
 * 店データに同名の店が30m以内にある施設（郵便局など店看板と重なるもの）は
 * 出さない。二重表示になっていたため（2026-12-12）。
 *
 * 看板は道路側の縁に校名板・施設名板として立て、道路の方を向ける。
 * 絵は施設ごとに違うので、タイル（400m）ごとに近くの分だけ作り、
 * 遠ざかったら捨てる（BuildingSigns と同じ方式）。
 *
 * 営業時間（extras/opening-hours.json。openingHours.ts）で看板の発光を点け消しする。
 * 不明な施設は住宅以外として10:00-20:00が既定。ホテル・警察・消防・病院・
 * 公衆トイレは24時間、地下鉄入口は5:00-24:00とする。
 */
import * as THREE from 'three'
import { TextureLayers } from './textureLayers.ts'
import { layerSpec, retainedMargin } from './textureMemory.ts'
import { loadJsonCached } from './dataCache.ts'
import type { RoadNetwork } from '@shutoko/shared'
import { facilitySignTexture } from './textures.ts'
import type { Terrain } from './Terrain.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { inFrontRect, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'
import {
  ALWAYS_OPEN,
  DEFAULT_NON_RESIDENTIAL,
  OpeningHoursIndex,
  isOpenAt,
  parseOpeningHours,
  realWeekday,
  type OpeningSchedule,
} from './openingHours.ts'

/** 営業時間が不明でも24時間明かりが点くカテゴリ（警察・交番・消防・病院・ホテル・公衆トイレ） */
const ALWAYS_LIT_K = new Set([6, 7, 9, 10, 12, 19, 24])
/** 地下鉄入口は始発から終電まで */
const SUBWAY_HOURS = parseOpeningHours('05:00-24:00') ?? ALWAYS_OPEN

function defaultSchedule(k: number): OpeningSchedule {
  if (ALWAYS_LIT_K.has(k)) return ALWAYS_OPEN
  if (k === 33) return SUBWAY_HOURS
  return DEFAULT_NON_RESIDENTIAL
}

interface Facility {
  x: number
  z: number
  /** カテゴリ（tools/osm/extract_facilities.py の LABELS と同じ並び。
   *  12〜15 は建物名由来、16〜18 は auto.json、19〜44 は OSM 追加分） */
  k: number
  name: string
}

const TILE = 400
/** 表示距離の外の看板を隠すための大きさ0の行列 */
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0)
const VIEW_DIST = 900
/**
 * カテゴリごとの表示距離の上限（m）。件数が多い・小さい施設（オフィス・工房・
 * 公衆トイレ・地下鉄入口・史跡等）は近くでだけ出し、密集地（秋葉原の半径500mに
 * 施設409件）で看板の描画命令が膨らむのを防ぐ。学校・病院・警察等の主要施設は
 * 従来どおり900mまで。
 */
const CAT_VIEW_DIST: Record<number, number> = {
  11: 500, 19: 350, 20: 600, 21: 600, 25: 700, 26: 500, 29: 500, 30: 500,
  31: 500, 32: 500, 33: 400, 34: 450, 36: 600, 37: 400, 40: 600, 41: 400,
  43: 600, 44: 500, 45: 350, 46: 350, 47: 600,
}

interface Placed {
  x: number
  y: number
  z: number
  ox: number
  oz: number
  k: number
  name: string
  schedule: OpeningSchedule
}

interface Tile {
  cx: number
  cz: number
  group: THREE.Group
  items: Placed[]
  built: boolean
  /** 看板（テクスチャ配列ごとの InstancedMesh）と、items ごとの入れ先 */
  boardMeshes: THREE.InstancedMesh[]
  /** items[i] の看板がどのメッシュの何番目か */
  boardSlot: { mesh: number; index: number }[]
  /** items[i] の看板の行列（表示距離の外では大きさ0にして隠す） */
  boardMatrix: THREE.Matrix4[]
  boardShown: boolean[]
  /** 借りている絵の層のキー */
  layerKeys: string[]
  /** 営業時間の明暗を適用した5分刻みの区切り番号 */
  litBucket: number
}

export class Facilities {
  readonly group = new THREE.Group()
  private tiles: Tile[] = []
  private litBucket = -1
  private pendingWorkCount = 0
  private boardGeo = new THREE.BoxGeometry(3.6, 0.9, 0.1)
  private postGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.7, 8)
  private postMat = new THREE.MeshStandardMaterial({ color: 0x6a6f76, roughness: 0.6, metalness: 0.5 })
  /**
   * 施設名の看板の絵（512×128）をまとめたテクスチャ配列。1つに64枚、使わなくなった層は使い回す。
   * 低画質は256×64・16枚までで、空チャンクは解放する（layerSpec / textureLayers.ts）
   */
  private layers = (() => {
    const spec = layerSpec(512, 128, 64)
    return new TextureLayers(spec.width, spec.height, spec.chunkSize, {
      params: { roughness: 0.6, emissive: 0xffffff, emissiveIntensity: 0.3 },
      emissiveFromMap: true,
      lit: true,
      key: 'facility-sign',
    })
  })()

  private constructor(facilities: Facility[], net: RoadNetwork, terrain: Terrain | null, hours: OpeningHoursIndex | null) {
    const roads = new NearestRoadIndex(net)
    const byTile = new Map<string, { tx: number; tz: number; items: Placed[] }>()
    for (const f of facilities) {
      const road = roads.query(f.x, f.z)
      if (!road || road.dist < 0.5) continue
      // 道路から施設の方へ少し入った所に立てる（敷地の中心だと建物に埋まるため）
      const ox = (road.x - f.x) / road.dist
      const oz = (road.z - f.z) / road.dist
      const inset = Math.min(6, road.dist * 0.5)
      const x = road.x - ox * inset
      const z = road.z - oz * inset
      const y = terrain?.sample(x, z) ?? 0
      const tx = Math.floor(x / TILE)
      const tz = Math.floor(z / TILE)
      const key = `${tx}_${tz}`
      let entry = byTile.get(key)
      if (!entry) byTile.set(key, (entry = { tx, tz, items: [] }))
      entry.items.push({
        x, y, z, ox, oz, k: f.k, name: f.name,
        schedule: hours?.scheduleFor(f.x, f.z, f.name) ?? defaultSchedule(f.k),
      })
    }
    for (const { tx, tz, items } of byTile.values()) {
      const group = new THREE.Group()
      group.visible = false
      this.group.add(group)
      this.tiles.push({
        cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items, built: false,
        boardMeshes: [], boardSlot: [], boardMatrix: [], boardShown: [], layerKeys: [], litBucket: -1,
      })
    }
  }

  /** 営業時間の区切りが変わったタイルの看板発光を書き換える */
  private applyLit(tile: Tile, bucket: number): void {
    tile.litBucket = bucket
    const weekday = Math.floor(bucket / 288)
    const minutes = (bucket % 288) * 5
    tile.items.forEach((item, i) => {
      const slot = tile.boardSlot[i]
      if (!slot) return
      const attr = tile.boardMeshes[slot.mesh].geometry.getAttribute('aLit') as THREE.InstancedBufferAttribute
      // 閉店中は発光をほぼ消す（以前のマテリアルごとの 0.3 → 0.015 と同じ比率）
      attr.setX(slot.index, isOpenAt(item.schedule, weekday, minutes) ? 1 : 0.05)
    })
    for (const mesh of tile.boardMeshes) (mesh.geometry.getAttribute('aLit') as THREE.InstancedBufferAttribute).needsUpdate = true
  }

  /** 近くのタイルだけ表示し、その看板を作る。遠ざかったタイルは捨てる */
/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null, hour = 12): void {
    const bucket = realWeekday() * 288 + Math.floor((((hour % 24) + 24) % 24) * 12)
    this.litBucket = bucket
    const view = Math.min(radius, VIEW_DIST)
    // 施設数が増えた（約2.9万件）ため、1回の更新で作るタイル数を抑えて
    // テクスチャ生成のスパイクを防ぐ（近い順に作るので見た目の遅れは小さい）
    let budget = 6
    this.pendingWorkCount = 0
    const sorted = sortByDistance(this.tiles, x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        showTile(this.group, t.group, inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250))
        if (!t.built && budget > 0) {
          this.buildTile(t)
          budget--
        } else if (!t.built) {
          this.pendingWorkCount++
        }
        if (t.built && t.litBucket !== bucket) this.applyLit(t, bucket)
        if (t.built && t.group.visible) {
          // カテゴリ別の表示距離。インスタンスなので、外れた看板は行列を大きさ0にして隠す
          const changed = new Set<THREE.InstancedMesh>()
          t.items.forEach((item, i) => {
            const limit = Math.min(view, CAT_VIEW_DIST[item.k] ?? VIEW_DIST)
            const show = Math.hypot(item.x - x, item.z - z) < limit
            if (show === t.boardShown[i]) return
            t.boardShown[i] = show
            const slot = t.boardSlot[i]
            const mesh = t.boardMeshes[slot.mesh]
            mesh.setMatrixAt(slot.index, show ? t.boardMatrix[i] : ZERO_MATRIX)
            changed.add(mesh)
          })
          for (const mesh of changed) mesh.instanceMatrix.needsUpdate = true
        }
      } else {
        showTile(this.group, t.group, false)
        if (t.built && d > view + retainedMargin(600)) this.disposeTile(t)
      }
    }
  }

  /**
   * タイルの施設看板を作る。看板の絵は施設名ごとに違うので、テクスチャ配列（textureLayers.ts）の層に
   * 入れて InstancedMesh で描く（以前は看板1枚ごとにマテリアルと描画命令が1つずつで、繁華街では
   * 施設看板だけで140回近い描画命令になっていた）。層は施設名ごとに借りて、タイルを捨てたら返す
   */
  private buildTile(tile: Tile): void {
    tile.built = true
    const posts = new THREE.InstancedMesh(this.postGeo, this.postMat, tile.items.length * 2)
    const m = new THREE.Matrix4()
    const identity = new THREE.Quaternion()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3(1, 1, 1)
    const refs = tile.items.map((item) => {
      const key = `${item.k}_${item.name}`
      tile.layerKeys.push(key)
      return this.layers.acquire(key, () => facilitySignTexture(item.k, item.name))
    })
    // テクスチャ配列ごとに分ける
    const byChunk = new Map<number, number[]>()
    refs.forEach((r, i) => {
      let l = byChunk.get(r.chunk)
      if (!l) byChunk.set(r.chunk, (l = []))
      l.push(i)
    })
    for (const [chunk, list] of byChunk) {
      const geo = this.boardGeo.clone()
      geo.setAttribute('aLayer', new THREE.InstancedBufferAttribute(Float32Array.from(list, (i) => refs[i].layer), 1))
      geo.setAttribute('aLit', new THREE.InstancedBufferAttribute(new Float32Array(list.length).fill(1), 1))
      const mesh = new THREE.InstancedMesh(geo, this.layers.material(chunk), list.length)
      const meshIndex = tile.boardMeshes.length
      list.forEach((i, n) => {
        const item = tile.items[i]
        const mat = new THREE.Matrix4().compose(
          pos.set(item.x, item.y + 1.55, item.z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(item.ox, item.oz)),
          scl,
        )
        tile.boardMatrix[i] = mat
        tile.boardShown[i] = true
        tile.boardSlot[i] = { mesh: meshIndex, index: n }
        mesh.setMatrixAt(n, mat)
      })
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.matrixAutoUpdate = false
      tile.boardMeshes.push(mesh)
      tile.group.add(mesh)
    }
    tile.items.forEach((item, i) => {
      // 支柱2本（板の左右）
      const ax = item.oz
      const az = -item.ox
      for (let j = 0; j < 2; j++) {
        const along = j === 0 ? -1.4 : 1.4
        pos.set(item.x + ax * along, item.y + 0.85, item.z + az * along)
        m.compose(pos, identity, scl)
        posts.setMatrixAt(i * 2 + j, m)
      }
    })
    posts.instanceMatrix.needsUpdate = true
    posts.computeBoundingSphere()
    posts.matrixAutoUpdate = false
    tile.group.add(posts)
    if (this.litBucket >= 0) this.applyLit(tile, this.litBucket)
  }

  private disposeTile(tile: Tile): void {
    tile.built = false
    tile.litBucket = -1
    for (const child of [...tile.group.children]) {
      tile.group.remove(child)
      const mesh = child as THREE.InstancedMesh
      if (mesh.geometry !== this.postGeo) mesh.geometry.dispose()
      mesh.dispose?.()
    }
    // メッシュを外してから層を返す（全層が空いたチャンクは解放される）
    for (const key of tile.layerKeys) this.layers.release(key)
    tile.layerKeys = []
    tile.boardMeshes = []
    tile.boardSlot = []
    tile.boardMatrix = []
    tile.boardShown = []
  }

  static async load(url: string, net: RoadNetwork, terrain: Terrain | null, includeBuildings = true): Promise<Facilities | null> {
    const facilities: Facility[] = []
    try {
      const data = await loadJsonCached<{ facilities: Facility[] }>(url)
      if (data) {
        // 一都三県で153,123件あり push(...配列) は引数上限を超える。ループで足す
        for (const f of data.facilities ?? []) facilities.push(f)
      }
    } catch (e) {
      // 施設データがなくても建物名由来の分は出す（欠落が見えるよう警告は出す）
      console.warn('[施設] facilities.json の読み込みに失敗', e)
    }
    // ホテル・神社・寺・教会は建物名データから（用途5=宿泊、名前で神社/寺/教会）
    if (includeBuildings) try {
      const data = await loadJsonCached<{ buildings: [number, number, number, string][] }>(
        url.replace(/facilities\/facilities\.json$/, 'buildings/building-names.json'))
      if (data) {
        const seen = new Set<string>()
        for (const [x, z, type, name] of data.buildings) {
          let k: number | null = null
          if (type === 5) k = 12
          else if (/神社|稲荷神社/.test(name)) k = 13
          else if (/教会|チャーチ/.test(name)) k = 15
          else if (/(寺|寺院|大師|観音堂|不動尊)$/.test(name.replace(/[\s　]/g, ''))) k = 14
          if (k === null) continue
          // 同じ名前の別棟（本堂・拝殿など）は100m格子で1つにまとめる
          const key = `${k}_${name}_${Math.round(x / 100)}_${Math.round(z / 100)}`
          if (seen.has(key)) continue
          seen.add(key)
          facilities.push({ x, z, k, name })
        }
      }
    } catch {
      // なくても施設データの分は出す
    }
    // 同名・近接の施設看板は1つに（建物名由来のホテル/神社と OSM の
    // tourism=hotel / amenity=place_of_worship が同じ施設を指す場合など。
    // カテゴリが違っても同名で50m以内なら同じ施設とみなす）
    {
      const grid = new Map<string, Facility[]>()
      const norm = (n: string) => n.replace(/[\s　]/g, '')
      for (let i = facilities.length - 1; i >= 0; i--) {
        const f = facilities[i]
        if (!f.name) continue
        const gx = Math.floor(f.x / 50)
        const gz = Math.floor(f.z / 50)
        let dup = false
        for (let a = -1; a <= 1 && !dup; a++) {
          for (let b = -1; b <= 1 && !dup; b++) {
            for (const o of grid.get(`${gx + a}_${gz + b}`) ?? []) {
              if (Math.hypot(o.x - f.x, o.z - f.z) < 50 && norm(o.name) === norm(f.name)) dup = true
            }
          }
        }
        if (dup) facilities.splice(i, 1)
        else {
          const key = `${gx}_${gz}`
          let list = grid.get(key)
          if (!list) grid.set(key, (list = []))
          list.push(f)
        }
      }
    }
    // 店看板と同名で重なる施設看板は出さない（郵便局・クリニック等）
    try {
      const data = await loadJsonCached<{ shops: { x: number; z: number; name: string }[] }>(
        url.replace(/facilities\/(facilities|auto)\.json$/, 'shops/shops.json'))
      if (data) {
        const grid = new Map<string, { x: number; z: number; name: string }[]>()
        for (const shop of data.shops) {
          if (!shop.name) continue
          const key = `${Math.floor(shop.x / 30)}_${Math.floor(shop.z / 30)}`
          let list = grid.get(key)
          if (!list) grid.set(key, (list = []))
          list.push(shop)
        }
        const norm = (n: string) => n.replace(/[\s　]/g, '')
        for (let i = facilities.length - 1; i >= 0; i--) {
          const f = facilities[i]
          const gx = Math.floor(f.x / 30)
          const gz = Math.floor(f.z / 30)
          let dup = false
          for (let a = -1; a <= 1 && !dup; a++) {
            for (let b = -1; b <= 1 && !dup; b++) {
              for (const shop of grid.get(`${gx + a}_${gz + b}`) ?? []) {
                if (Math.hypot(shop.x - f.x, shop.z - f.z) < 30 && norm(shop.name) === norm(f.name)) dup = true
              }
            }
          }
          if (dup) facilities.splice(i, 1)
        }
      }
    } catch {
      // 店データが読めなければ施設看板はそのまま出す
    }
    if (!facilities.length) return null
    // 営業時間（extras/opening-hours.json。読めなければカテゴリごとの既定）
    const hours = await OpeningHoursIndex.load(
      url.replace(/facilities\/(facilities|auto)\.json$/, 'extras/opening-hours.json'),
    )
    return new Facilities(facilities, net, terrain, hours)
  }
}
