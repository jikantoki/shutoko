/**
 * 学校・郵便局・警察・病院・銭湯・映画館・公園・神社仏閣などの施設名看板。
 * データは tools/osm/extract_facilities.py が OpenStreetMap の amenity / leisure /
 * tourism / historic 等から作る facilities/facilities.json（施設単位の名前と場所。
 * カテゴリ k の一覧は同スクリプト）。OSM で取れるものはできるだけ取り込む方針で、
 * 件数が膨大な案内板（tourism=information）や無名の公園等は抽出側で絞る。
 * 建物名データは校舎ごとの名前で用途も教育系で一括りのため、こちらを使う。
 *
 * 読み込みは1kmタイルの遅延読み込み（pointTiles.ts）。エリア拡大に備えて全域は
 * 一括で読まず、load() は manifest を見るだけでインスタンスを返し（タイル形式なら
 * 中身が空でも返す。ゲート時・manifestも旧JSONも無いときだけ null）、update() が
 * 表示半径＋タイル対角分を確保して近傍タイルだけ配置し、保持半径の外は捨てる。
 * 配置計画（最寄り道路・向き・営業時間・重複除去）はタイル追加時にその分だけ行う。
 * manifest が無い古いデータでは従来の全域JSONを疑似タイル1枚として読む。
 *
 * ホテル（建物用途=宿泊）と神社・寺・教会（建物名から判定）は、既存の
 * buildings/building-names.json の近傍タイルから取り込む（k=12〜15。
 * 同じ名前の近接重複は除く）。ガソリンスタンド・自動車ディーラー・整備工場
 * （k=16〜18）は tools/osm/extract_auto.py の auto.json を同じ形式で読み込む
 * （auto は includeBuildings=false で建物名由来を取り込まない）。
 * 店データに同名の店が30m以内にある施設（郵便局など店看板と重なるもの）は
 * 出さない。二重表示になっていたため（2026-12-12）。店データも全域は読まず、
 * shops の取得源から近傍タイルを ensure して参照する。
 *
 * 重複除去（同名50m・店と同名30m・建物名由来の同名100m格子）は、データタイルの
 * 境界でも効くよう配置済み施設・店名の格子を常駐分だけ保持し、タイル破棄時に
 * そのタイル分を取り除く。抑制されていた候補は、勝者や店が消えたら昇格させる
 * （境界の向こう側のタイルが先に捨てられても看板が欠けたままにならないため）。
 * 優先順位は従来の全域処理（建物名由来を後ろに足して後ろから重複を落とす）に
 * 合わせ、建物名由来が施設データより優先。同優先では由来タイルキー・タイル内の
 * 並び順で決定的に勝者を決める（同じタイル内では従来どおり後ろの項目が勝つ。
 * 境界往復でタイルの到着順が変わっても、表示される集合と件数が変わらないため）。
 * 勝者が店・優先候補に押しのけられたときも、抑制されていた近傍候補を再判定して
 * 昇格させる（勝者だけ消えて表示可能な候補が抑制されたまま残らないため）。
 * 同じ由来タイルの再追加は置換として扱い、重複配置しない。
 *
 * 看板は道路側の縁に校名板・施設名板として立て、道路の方を向ける。
 * 絵は施設ごとに違うので、内部タイル（400m）ごとに近くの分だけ作り、
 * 遠ざかったら捨てる（BuildingSigns と同じ方式）。データタイルの追加・破棄で
 * 影響を受けた内部タイルだけ items を作り直し、構築済みならジオメトリを捨てて
 * 再構築対象にする。
 *
 * 営業時間（extras/opening-hours.json。openingHours.ts）で看板の発光を点け消しする。
 * 配置前に近傍の営業時間タイルを ensure する。不明な施設は住宅以外として
 * 10:00-20:00が既定。ホテル・警察・消防・病院・公衆トイレは24時間、
 * 地下鉄入口は5:00-24:00とする。
 */
import * as THREE from 'three'
import { TextureLayers } from './textureLayers.ts'
import { layerSpec, retainedMargin } from './textureMemory.ts'
import type { RoadNetwork } from '@shutoko/shared'
import { FUEL_CANOPY_COLORS, chainSignTexture, facilitySignTexture, fuelPriceTexture, type ShopChain } from './textures.ts'
import { chainOf, fuelChainOf } from './shopChains.ts'
import type { Terrain } from './Terrain.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { inFrontRect, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'
import { LEGACY_TILE_KEY, PointTileResident, PointTileSource, pointTileDistance } from './pointTiles.ts'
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
// ガソリンスタンド（16）もポール看板・価格表示は夜間点灯しているのが実物どおり
const ALWAYS_LIT_K = new Set([6, 7, 9, 10, 12, 16, 19, 24])
/** 地下鉄入口は始発から終電まで */
const SUBWAY_HOURS = parseOpeningHours('05:00-24:00') ?? ALWAYS_OPEN

/**
 * 施設データ側でチェーン看板を出すチェーン（カラオケ k=21・ホテル k=25/12・
 * ネットカフェ k=41・ジム k=27・ボウリング k=28・塾 k=3・レンタカー k=44・不動産 k=45）。店データに無い業態は施設名板だけだったため、
 * 快活CLUB・カラオケまねきねこ・アパホテル等もチェーンの色・ロゴで出す。
 * 判定は Shops.ts の chainOf を共用し、業種別の汎用看板（genre-*）は対象外。
 */
const FACILITY_CHAINS = new Set<ShopChain>([
  'kaikatsu-club', 'jiyu-kukan', 'dice-netcafe',
  'apa-hotel', 'toyoko-inn', 'super-hotel', 'route-inn', 'dormy-inn',
  'sotetsu-fresa', 'keikyu-ex', 'mystays', 'daiwa-roynet', 'richmond-hotel',
  'manekineko', 'big-echo', 'karaoke-kan', 'cote-dazur', 'utahiroba',
  'karaoke-banban', 'karaoke-tetsujin', 'joysound', 'shidax', 'karaoke-mac',
  'club-dam', 'pasela',
  // チェーン抜け漏れ監査で追加（2026-12-24。ジムk=27・ボウリングk=28・塾k=3・レンタカーk=44・不動産k=45）
  'hoken-no-madoguchi', 'yamato', 'sagawa',
  // チェーン抜け漏れ監査で追加（2026-12-24。ジムk=27・ボウリングk=28・塾k=3・レンタカーk=44・不動産k=45）
  'taito-station', 'gigo', 'round1', 'anytime-fitness', 'chocozap', 'curves',
  'konami-sports', 'joyfit', 'fastgym24', 'nippon-rentacar', 'toyota-rentacar', 'orix-rentacar',
  'nissan-rentacar', 'niconico-rentacar', 'times-car', 'pitat-house', 'able', 'apaman-shop',
  'mitsui-rehouse', 'century21', 'town-housing', 'tokyu-livable', 'houscom', 'homemate',
  'sumitomo-sales', 'kumon', 'meiko-gijuku', 'rinkai-seminar', 'school-ie', 'shonan-zemi',
  'eiko-zemi', 'waseda-academy', 'itto', 'tokyo-kobetsu', 'ichishin', 'toshin',
  'nova', 'yamaha-music',
])

function facilityChain(k: number, name: string): ShopChain | null {
  // ガソリンスタンド（k=16）は系列専用判定（ENEOS・アポロ・コスモ等）
  if (k === 16) return fuelChainOf(name)
  // カラオケ21・ホテル25/12・ネットカフェ41に加え、ジム27・ボウリング28・
  // 塾3・レンタカー44・不動産45のチェーンも施設看板をチェーン色にする
  if (![3, 12, 21, 25, 27, 28, 41, 44, 45].includes(k)) return null
  const chain = chainOf(name)
  return chain && FACILITY_CHAINS.has(chain) ? chain : null
}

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
  16: 700, 43: 600, 44: 500, 45: 350, 46: 350, 47: 600,
}
/** 取得半径 = 表示半径 + データタイル対角分。保持半径 = 取得半径 + この余裕 */
const RETAIN_MARGIN = 600
/** 同名施設の重複除去半径（m）と格子の一辺 */
const DEDUP_DIST = 50
/** 店と同名の重複除去半径（m）と格子の一辺 */
const SHOP_DEDUP_DIST = 30

const normName = (n: string) => (n ?? '').replace(/[\s　]/g, '')

interface Placed {
  x: number
  y: number
  z: number
  ox: number
  oz: number
  k: number
  name: string
  schedule: OpeningSchedule
  /** 由来データタイルのキー（main:<タイル> / bld:<タイル>） */
  sourceKey: string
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
  /** ガソリンスタンドのキャノピー・価格板（表示距離でまとめて出し入れする） */
  fuelMeshes: THREE.Object3D[]
  /** 借りている絵の層のキー */
  layerKeys: string[]
  /** 営業時間の明暗を適用した5分刻みの区切り番号 */
  litBucket: number
}

/**
 * 配置候補1件。重複除去で抑制された分も常駐中は保持し、勝者・店・
 * 建物名100m格子の先行者がタイル破棄で消えたら昇格できるようにする。
 * roadless は重複除去の勝者だが最寄り道路が無く看板を立てられない分
 * （従来の全域処理でも、勝者が道路なしなら抑制側も出なかった）。
 */
interface Candidate {
  x: number
  z: number
  k: number
  name: string
  norm: string
  /** 大きい方が重複除去で勝つ（建物名由来=2、施設/auto=1） */
  priority: number
  sourceKey: string
  /** 由来タイル内の並び順（同優先・同由来では後ろが勝つ。決定的な勝敗判定用） */
  seq: number
  /** 建物名由来の100m格子キー（施設/auto は null） */
  buildingKey: string | null
  state: 'placed' | 'roadless' | 'suppressed' | 'building-dropped' | 'removed'
  placed: Placed | null
  /** 配置先の内部400mタイルキー（未配置は null） */
  internalKey: string | null
}

interface ShopRef {
  x: number
  z: number
  norm: string
}

export class Facilities {
  readonly group = new THREE.Group()
  /** 内部400mタイル（キー → タイル）。配置アイテムがある分だけ存在する */
  private tiles = new Map<string, Tile>()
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

  private roads: NearestRoadIndex
  private terrain: Terrain | null
  private hours: OpeningHoursIndex | null
  private mainSource: PointTileSource
  private shopsSource: PointTileSource | null
  private mainResident: PointTileResident<{ facilities?: Facility[] }>
  private buildingResident: PointTileResident<{ buildings?: [number, number, number, string][] }> | null
  /** 由来データタイルキー → そのタイルの候補全部（破棄時にこの分だけ外す） */
  private candidatesBySource = new Map<string, Candidate[]>()
  /** 重複除去の格子（50m）。100m格子を通過した候補全部（抑制中含む） */
  private candidateGrid = new Map<string, Set<Candidate>>()
  /** 建物名由来の100m格子キー → 候補（登録順。先頭が通過中） */
  private buildingKeys = new Map<string, Set<Candidate>>()
  /** 店名の格子（30m）。常駐中の店タイル分だけ */
  private shopGrid = new Map<string, Set<ShopRef>>()
  /** 常駐中の店タイル（キー → 店名参照。破棄時にこの分だけ外す） */
  private shopTiles = new Map<string, ShopRef[]>()
  /** 内部400mタイルキー → 配置済み候補 */
  private placedByInternal = new Map<string, Set<Candidate>>()
  /** items の作り直しが要る内部タイルキー（タイル追加/破棄ごとにまとめて処理） */
  private dirtyInternal = new Set<string>()
  private lastX = 0
  private lastZ = 0
  private lastFetchRadius = VIEW_DIST
  private lastShopSyncX = Infinity
  private lastShopSyncZ = Infinity
  /** update から単独で走らせた店同期の進行中件数（残件に数える） */
  private shopSyncPending = 0

  private constructor(opts: {
    mainSource: PointTileSource
    buildingSource: PointTileSource | null
    shopsSource: PointTileSource | null
    net: RoadNetwork
    terrain: Terrain | null
    hours: OpeningHoursIndex | null
  }) {
    this.mainSource = opts.mainSource
    this.shopsSource = opts.shopsSource
    this.terrain = opts.terrain
    this.hours = opts.hours
    this.roads = new NearestRoadIndex(opts.net)
    this.mainResident = new PointTileResident(
      opts.mainSource,
      async (key, data) => {
        await this.ensureRefs(opts.mainSource, key)
        this.addCandidates(`main:${key}`, data?.facilities ?? [], 1, false)
      },
      (key) => this.removeSourceTile(`main:${key}`),
    )
    this.buildingResident = opts.buildingSource
      ? new PointTileResident(
          opts.buildingSource,
          async (key, data) => {
            await this.ensureRefs(opts.buildingSource!, key)
            this.addCandidates(`bld:${key}`, buildingFacilities(data?.buildings ?? []), 2, true)
          },
          (key) => this.removeSourceTile(`bld:${key}`),
        )
      : null
  }

  /**
   * データタイル1枚分の配置前に、その範囲の店名（重複除去）と営業時間を
   * 近傍タイルから取り込む。タイル内の候補から30m（店）・40m（営業時間）以内の
   * 参照が全部入る半径にする。疑似タイル（旧形式の全域）はプレイヤー周辺分でよい
   * （参照側も旧形式なら全域が入る。混在時は update の店同期と昇格時の再判定で追随）。
   */
  private async ensureRefs(source: PointTileSource, key: string): Promise<void> {
    let cx = this.lastX
    let cz = this.lastZ
    let radius = this.lastFetchRadius + SHOP_DEDUP_DIST
    if (key !== LEGACY_TILE_KEY) {
      const [tx, tz] = key.split('_').map(Number)
      cx = (tx + 0.5) * source.tileSize
      cz = (tz + 0.5) * source.tileSize
      radius = source.tileSize * 0.71 + 100
    }
    await Promise.all([
      this.syncShops(cx, cz, radius),
      this.hours ? this.hours.ensure(cx, cz, radius) : Promise.resolve(),
    ])
  }

  /**
   * 店タイルを取り込んで店名格子へ足す。後から来た店と重なる配置済み施設は抑制する。
   * 配置時の ensureRefs 経由は resident の残件に含まれるため数えず、update から
   * 単独で走らせる分だけ track=true で残件に数える（取得中に完了扱いにしないため）。
   */
  private async syncShops(x: number, z: number, radius: number, track = false): Promise<void> {
    if (!this.shopsSource) return
    if (track) this.shopSyncPending++
    try {
      const tiles = await this.shopsSource.ensure<{ shops?: { x: number; z: number; name: string }[] }>(x, z, radius)
      for (const tile of tiles) this.addShopTile(tile.key, tile.data?.shops ?? [])
      this.flushDirty()
    } finally {
      if (track) this.shopSyncPending--
    }
  }

  private addShopTile(key: string, shops: { x: number; z: number; name: string }[]): void {
    if (this.shopTiles.has(key)) return
    const refs: ShopRef[] = []
    for (const shop of shops) {
      const norm = normName(shop.name)
      if (!norm || !Number.isFinite(shop.x) || !Number.isFinite(shop.z)) continue
      const ref: ShopRef = { x: shop.x, z: shop.z, norm }
      refs.push(ref)
      const cell = `${Math.floor(shop.x / SHOP_DEDUP_DIST)}_${Math.floor(shop.z / SHOP_DEDUP_DIST)}`
      let set = this.shopGrid.get(cell)
      if (!set) this.shopGrid.set(cell, (set = new Set()))
      set.add(ref)
    }
    this.shopTiles.set(key, refs)
    // 既に配置済みの施設がこの店と同名で重なっていたら抑制する
    // （店タイルの方が後から常駐した場合の境界処理）。抑制した勝者の近傍で
    // 抑制されていた候補は、店に重なっていなければ昇格させる
    const displaced: Candidate[] = []
    for (const ref of refs) {
      for (const c of this.candidatesNear(ref.x, ref.z, SHOP_DEDUP_DIST)) {
        if ((c.state === 'placed' || c.state === 'roadless') && c.norm === ref.norm &&
            Math.hypot(c.x - ref.x, c.z - ref.z) < SHOP_DEDUP_DIST) {
          this.unplace(c, 'suppressed')
          displaced.push(c)
        }
      }
    }
    this.promoteSuppressedNear(displaced)
  }

  /**
   * 勝者を外した直後に、その近傍で抑制されていた同名候補を再判定する。
   * 店抑制・優先候補による押しのけ・タイル破棄のいずれでも、表示可能な候補が
   * 抑制されたまま残らないようにする。再判定で新たに勝者が押しのけられた分も
   * evaluate 側で同じ処理が連鎖する。
   */
  private promoteSuppressedNear(displaced: Candidate[]): void {
    if (!displaced.length) return
    const affected = new Set<Candidate>()
    for (const d of displaced) {
      if (!d.norm) continue
      for (const o of this.candidatesNear(d.x, d.z, DEDUP_DIST)) {
        if (o !== d && o.state === 'suppressed' && o.norm === d.norm &&
            Math.hypot(o.x - d.x, o.z - d.z) < DEDUP_DIST) affected.add(o)
      }
    }
    // 決定的な順序（勝敗ランクの高い順）で再判定し、到着順に依存させない
    for (const c of [...affected].sort((a, b) => compareCandidateRank(b, a))) {
      if (c.state === 'suppressed') this.evaluate(c)
    }
  }

  /** 保持半径の外の店タイルを捨て、抑制が解けた候補を昇格させる */
  private pruneShops(x: number, z: number, retainRadius: number): void {
    if (!this.shopsSource) return
    // 施設タイルより1タイル分長く保持する（境界の施設が店だけ先に消えて
    // 抑制解除→再抑制を繰り返さないため）
    const limit = retainRadius + this.shopsSource.tileSize
    const affected = new Set<Candidate>()
    for (const [key, refs] of [...this.shopTiles]) {
      if (key === LEGACY_TILE_KEY) continue
      if (pointTileDistance(key, this.shopsSource.tileSize, x, z) <= limit) continue
      this.shopTiles.delete(key)
      for (const ref of refs) {
        const cell = `${Math.floor(ref.x / SHOP_DEDUP_DIST)}_${Math.floor(ref.z / SHOP_DEDUP_DIST)}`
        const set = this.shopGrid.get(cell)
        if (set) {
          set.delete(ref)
          if (!set.size) this.shopGrid.delete(cell)
        }
        for (const c of this.candidatesNear(ref.x, ref.z, SHOP_DEDUP_DIST)) {
          if (c.state === 'suppressed' && c.norm === ref.norm) affected.add(c)
        }
      }
    }
    this.shopsSource.releaseFar(x, z, limit + this.shopsSource.tileSize)
    for (const c of affected) if (c.state === 'suppressed') this.evaluate(c)
    this.flushDirty()
  }

  /** (x, z) から radius 以内に入りうる候補（格子の近傍セル分。距離判定は呼び出し側） */
  private candidatesNear(x: number, z: number, radius: number): Candidate[] {
    const gx = Math.floor(x / DEDUP_DIST)
    const gz = Math.floor(z / DEDUP_DIST)
    const span = Math.ceil(radius / DEDUP_DIST)
    const out: Candidate[] = []
    for (let a = -span; a <= span; a++) {
      for (let b = -span; b <= span; b++) {
        const set = this.candidateGrid.get(`${gx + a}_${gz + b}`)
        if (set) for (const c of set) out.push(c)
      }
    }
    return out
  }

  private shopBlocked(c: Candidate): boolean {
    if (!c.norm) return false
    const gx = Math.floor(c.x / SHOP_DEDUP_DIST)
    const gz = Math.floor(c.z / SHOP_DEDUP_DIST)
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const set = this.shopGrid.get(`${gx + a}_${gz + b}`)
        if (!set) continue
        for (const shop of set) {
          if (shop.norm === c.norm && Math.hypot(shop.x - c.x, shop.z - c.z) < SHOP_DEDUP_DIST) return true
        }
      }
    }
    return false
  }

  /**
   * データタイル1枚分の候補を取り込む。建物名由来はまず100m格子を
   * 元の並び順（先勝ち）で判定し、通過分を後ろから配置判定する
   * （従来の全域処理で後ろの項目が同名50mの勝者になっていたのに合わせる）。
   */
  private addCandidates(sourceKey: string, facilities: Facility[], priority: number, buildingDerived: boolean): void {
    // 同じ由来タイルの再追加は置換（破棄・再取得や旧形式フォールバックの
    // 積み上げで同じ候補が二重に常駐しないようにする）
    if (this.candidatesBySource.has(sourceKey)) this.removeSourceTile(sourceKey)
    const candidates: Candidate[] = []
    facilities.forEach((f, seq) => {
      if (!Number.isFinite(f.x) || !Number.isFinite(f.z)) return
      candidates.push({
        x: f.x, z: f.z, k: f.k, name: f.name ?? '', norm: normName(f.name),
        priority, sourceKey, seq,
        buildingKey: buildingDerived
          ? `${f.k}_${f.name}_${Math.round(f.x / 100)}_${Math.round(f.z / 100)}`
          : null,
        state: 'suppressed', placed: null, internalKey: null,
      })
    })
    this.candidatesBySource.set(sourceKey, candidates)
    const active: Candidate[] = []
    for (const c of candidates) {
      if (c.buildingKey) {
        let set = this.buildingKeys.get(c.buildingKey)
        if (!set) this.buildingKeys.set(c.buildingKey, (set = new Set()))
        // 100m格子の通過者は由来キー・並び順の小さい方で決定的に決める
        // （到着順で通過者が変わらないようにする）。既存の通過者より
        // 小さい候補が後から来たら入れ替える
        const passer = buildingPasser(set)
        set.add(c)
        if (passer && compareCandidateOrder(c, passer) >= 0) {
          c.state = 'building-dropped'
          continue
        }
        if (passer) this.demoteBuildingPasser(passer)
      }
      active.push(c)
    }
    for (let i = active.length - 1; i >= 0; i--) {
      const c = active[i]
      const cell = `${Math.floor(c.x / DEDUP_DIST)}_${Math.floor(c.z / DEDUP_DIST)}`
      let set = this.candidateGrid.get(cell)
      if (!set) this.candidateGrid.set(cell, (set = new Set()))
      set.add(c)
      this.evaluate(c)
    }
    this.flushDirty()
  }

  /** 建物名100m格子の通過者を次点へ譲らせる（決定的な通過者への入れ替え） */
  private demoteBuildingPasser(c: Candidate): void {
    const wasBlocker = c.state === 'placed' || c.state === 'roadless'
    this.unplace(c, 'building-dropped')
    const cell = `${Math.floor(c.x / DEDUP_DIST)}_${Math.floor(c.z / DEDUP_DIST)}`
    const set = this.candidateGrid.get(cell)
    if (set) {
      set.delete(c)
      if (!set.size) this.candidateGrid.delete(cell)
    }
    if (wasBlocker) this.promoteSuppressedNear([c])
  }

  /** 候補1件の配置判定（店重複 → 同名50mの勝敗 → 配置）。格子登録済み・未配置が前提 */
  private evaluate(c: Candidate): void {
    if (this.shopBlocked(c)) {
      c.state = 'suppressed'
      return
    }
    let displaced: Candidate[] = []
    if (c.norm) {
      const blockers = this.candidatesNear(c.x, c.z, DEDUP_DIST).filter(
        (o) => o !== c && (o.state === 'placed' || o.state === 'roadless') && o.norm === c.norm &&
          Math.hypot(o.x - c.x, o.z - c.z) < DEDUP_DIST,
      )
      if (blockers.some((o) => compareCandidateRank(o, c) >= 0)) {
        c.state = 'suppressed'
        return
      }
      // ランクが高い分（建物名由来・決定的な同優先順位）は既存の勝者を押しのける
      displaced = blockers
      for (const o of blockers) this.unplace(o, 'suppressed')
    }
    this.place(c)
    // 押しのけられた勝者の近傍で抑制されていた候補を昇格させる
    // （新しい勝者に重なる分は再判定で再び抑制される）
    this.promoteSuppressedNear(displaced)
  }

  /** 最寄り道路・向き・営業時間を決めて配置する。道路が無ければ roadless（勝者のまま） */
  private place(c: Candidate): void {
    const road = this.roads.query(c.x, c.z)
    if (!road || road.dist < 0.5) {
      c.state = 'roadless'
      c.placed = null
      c.internalKey = null
      return
    }
    // 道路から施設の方へ少し入った所に立てる（敷地の中心だと建物に埋まるため）
    const ox = (road.x - c.x) / road.dist
    const oz = (road.z - c.z) / road.dist
    const inset = Math.min(6, road.dist * 0.5)
    const x = road.x - ox * inset
    const z = road.z - oz * inset
    const y = this.terrain?.sample(x, z) ?? 0
    c.placed = {
      x, y, z, ox, oz, k: c.k, name: c.name,
      schedule: this.hours?.scheduleFor(c.x, c.z, c.name) ?? defaultSchedule(c.k),
      sourceKey: c.sourceKey,
    }
    c.state = 'placed'
    c.internalKey = `${Math.floor(x / TILE)}_${Math.floor(z / TILE)}`
    let set = this.placedByInternal.get(c.internalKey)
    if (!set) this.placedByInternal.set(c.internalKey, (set = new Set()))
    set.add(c)
    this.dirtyInternal.add(c.internalKey)
  }

  private unplace(c: Candidate, state: Candidate['state']): void {
    if (c.internalKey) {
      this.placedByInternal.get(c.internalKey)?.delete(c)
      this.dirtyInternal.add(c.internalKey)
      c.internalKey = null
    }
    c.placed = null
    c.state = state
  }

  /**
   * データタイル1枚分の候補を全部外し、抑制が解けた常駐候補を昇格させる。
   * 建物名由来は100m格子の次点も昇格対象にする。
   */
  private removeSourceTile(sourceKey: string): void {
    const candidates = this.candidatesBySource.get(sourceKey)
    if (!candidates) return
    this.candidatesBySource.delete(sourceKey)
    const affected = new Set<Candidate>()
    const buildingKeysToPromote = new Set<string>()
    for (const c of candidates) {
      const wasBlocker = c.state === 'placed' || c.state === 'roadless'
      if (wasBlocker && c.norm) {
        for (const o of this.candidatesNear(c.x, c.z, DEDUP_DIST)) {
          if (o.state === 'suppressed' && o.norm === c.norm &&
              Math.hypot(o.x - c.x, o.z - c.z) < DEDUP_DIST) affected.add(o)
        }
      }
      this.unplace(c, 'removed')
      const cell = `${Math.floor(c.x / DEDUP_DIST)}_${Math.floor(c.z / DEDUP_DIST)}`
      const set = this.candidateGrid.get(cell)
      if (set) {
        set.delete(c)
        if (!set.size) this.candidateGrid.delete(cell)
      }
      if (c.buildingKey) {
        const keySet = this.buildingKeys.get(c.buildingKey)
        if (keySet) {
          const wasFirst = buildingPasser(keySet) === c
          keySet.delete(c)
          if (!keySet.size) this.buildingKeys.delete(c.buildingKey)
          else if (wasFirst) buildingKeysToPromote.add(c.buildingKey)
        }
      }
    }
    // 建物名100m格子の次点を通過させてから、抑制中候補を再判定する
    // （次点も同じタイルで消えている場合があるので、除去後に現在の先頭を取る）
    for (const key of buildingKeysToPromote) {
      const keySet = this.buildingKeys.get(key)
      const c = keySet ? buildingPasser(keySet) : undefined
      if (!c) continue
      if (c.state !== 'building-dropped') continue
      c.state = 'suppressed'
      const cell = `${Math.floor(c.x / DEDUP_DIST)}_${Math.floor(c.z / DEDUP_DIST)}`
      let set = this.candidateGrid.get(cell)
      if (!set) this.candidateGrid.set(cell, (set = new Set()))
      set.add(c)
      this.evaluate(c)
    }
    for (const c of affected) if (c.state === 'suppressed') this.evaluate(c)
    this.flushDirty()
  }

  /** 影響を受けた内部400mタイルだけ items を作り直す。構築済みならジオメトリを捨てる */
  private flushDirty(): void {
    if (!this.dirtyInternal.size) return
    for (const key of this.dirtyInternal) {
      const set = this.placedByInternal.get(key)
      const items: Placed[] = set ? [...set].map((c) => c.placed!) : []
      const tile = this.tiles.get(key)
      if (!items.length) {
        if (tile) {
          if (tile.built) this.disposeTile(tile)
          if (tile.group.parent === this.group) this.group.remove(tile.group)
          this.tiles.delete(key)
        }
        this.placedByInternal.delete(key)
        continue
      }
      if (tile) {
        tile.items = items
        if (tile.built) this.disposeTile(tile)
      } else {
        const [tx, tz] = key.split('_').map(Number)
        const group = new THREE.Group()
        group.visible = false
        this.tiles.set(key, {
          cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items, built: false,
          boardMeshes: [], boardSlot: [], boardMatrix: [], boardShown: [], fuelMeshes: [], layerKeys: [], litBucket: -1,
        })
      }
    }
    this.dirtyInternal.clear()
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

  /** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount + this.shopSyncPending +
      this.mainResident.pendingWork + (this.buildingResident?.pendingWork ?? 0)
  }

  /** 近くのタイルだけ表示し、その看板を作る。遠ざかったタイルは捨てる */
  update(x: number, z: number, radius: number, front?: FrontDir | null, hour = 12): void {
    const bucket = realWeekday() * 288 + Math.floor((((hour % 24) + 24) % 24) * 12)
    this.litBucket = bucket
    const view = Math.min(radius, VIEW_DIST)
    // 近傍データタイルの確保・破棄（取得は表示半径＋タイル対角分、保持はさらに+600m）。
    // 配置・破棄は非同期に進み、影響を受けた内部タイルだけ作り直される
    const fetchRadius = view + this.mainSource.tileSize * 1.42
    const retainRadius = fetchRadius + RETAIN_MARGIN
    this.lastX = x
    this.lastZ = z
    this.lastFetchRadius = fetchRadius
    this.mainResident.update(x, z, fetchRadius, retainRadius)
    this.buildingResident?.update(x, z, fetchRadius, retainRadius)
    this.pruneShops(x, z, retainRadius)
    this.hours?.releaseFar(x, z, retainRadius + this.mainSource.tileSize)
    // 店名格子は配置時の ensure だけだと、店タイル破棄後に近づいたとき
    // 再抑制が遅れるため、200m動くごとにプレイヤー周辺分も同期する
    if (Math.hypot(x - this.lastShopSyncX, z - this.lastShopSyncZ) >= 200) {
      this.lastShopSyncX = x
      this.lastShopSyncZ = z
      void this.syncShops(x, z, fetchRadius + SHOP_DEDUP_DIST, true).catch((e) => {
        console.warn('[施設] 店データの取得に失敗', e)
        // 失敗したら次の update で再試行する（200m移動まで欠けたままにしない）
        this.lastShopSyncX = Infinity
        this.lastShopSyncZ = Infinity
      })
    }
    // 施設数が増えた（約2.9万件）ため、1回の更新で作るタイル数を抑えて
    // テクスチャ生成のスパイクを防ぐ（近い順に作るので見た目の遅れは小さい）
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
          // 構築に失敗したら未構築のまま残件に数え、次の update で再試行する
          if (!t.built) this.pendingWorkCount++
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
          if (t.fuelMeshes.length) {
            const anyFuel = t.items.some((item, i) => item.k === 16 && t.boardShown[i])
            for (const mesh of t.fuelMeshes) mesh.visible = anyFuel
          }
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
    try {
      this.buildTileInner(tile)
      tile.built = true
    } catch (e) {
      // 部分構築を捨てて未構築に戻す（完了扱いにせず次回再試行する）
      console.warn('[施設] 看板タイルの構築に失敗', e)
      this.disposeTile(tile)
    }
  }

  private buildTileInner(tile: Tile): void {
    const posts = new THREE.InstancedMesh(this.postGeo, this.postMat, tile.items.length * 2)
    const m = new THREE.Matrix4()
    const identity = new THREE.Quaternion()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3(1, 1, 1)
    const refs = tile.items.map((item) => {
      const chain = facilityChain(item.k, item.name)
      const key = chain ? `chain_${chain}` : `${item.k}_${item.name}`
      tile.layerKeys.push(key)
      return this.layers.acquire(key, () =>
        chain ? chainSignTexture(chain, 512, 128) : facilitySignTexture(item.k, item.name),
      )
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
        // ガソリンスタンドは実物どおり高いポール看板（板を大きく・高くする）
        const fuel = item.k === 16
        const mat = new THREE.Matrix4().compose(
          pos.set(item.x, item.y + (fuel ? 4.6 : 1.55), item.z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(item.ox, item.oz)),
          fuel ? new THREE.Vector3(1.5, 2.6, 1) : scl,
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
      if (item.k === 16) {
        // ポール看板の支柱1本（高く太く）と、使わない2本目は大きさ0で隠す
        pos.set(item.x, item.y + 1.9, item.z)
        m.compose(pos, identity, new THREE.Vector3(2.2, 2.3, 2.2))
        posts.setMatrixAt(i * 2, m)
        posts.setMatrixAt(i * 2 + 1, ZERO_MATRIX)
        return
      }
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
    this.buildFuelProps(tile)
    posts.instanceMatrix.needsUpdate = true
    posts.computeBoundingSphere()
    posts.matrixAutoUpdate = false
    tile.group.add(posts)
    if (this.litBucket >= 0) this.applyLit(tile, this.litBucket)
  }

  /**
   * ガソリンスタンド（k=16）のキャノピー・柱・価格表示板。
   * 実物は道路側のポール看板＋価格表示と、給油レーン上の大きな屋根
   * （キャノピー。系列色の帯）が特徴。看板位置（道路側の縁）から
   * 敷地側（-ox, -oz）へ屋根を張る。系列不明・無名でも汎用の赤帯で出す。
   */
  private buildFuelProps(tile: Tile): void {
    const fuel = tile.items.filter((item) => item.k === 16)
    if (!fuel.length) return
    const canopyGeo = new THREE.BoxGeometry(1, 1, 1)
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55 })
    const canopy = new THREE.InstancedMesh(canopyGeo, canopyMat, fuel.length)
    canopy.userData.ownMaterial = true
    const columns = new THREE.InstancedMesh(this.postGeo, this.postMat, fuel.length * 4)
    const m = new THREE.Matrix4()
    const pos = new THREE.Vector3()
    const color = new THREE.Color()
    fuel.forEach((item, i) => {
      const chain = fuelChainOf(item.name)
      const rot = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0), Math.atan2(item.ox, item.oz),
      )
      // 屋根の中心は看板から敷地側へ6m（道路へはみ出さない深さ7m・幅13m）
      const cx = item.x - item.ox * 6
      const cz = item.z - item.oz * 6
      m.compose(pos.set(cx, item.y + 4.4, cz), rot, new THREE.Vector3(13, 0.6, 7))
      canopy.setMatrixAt(i, m)
      canopy.setColorAt(i, color.set((chain && FUEL_CANOPY_COLORS[chain]) || '#C8102E'))
      // 柱4本（屋根の四隅寄り）
      const ax = item.oz
      const az = -item.ox
      let n = 0
      for (const along of [-5.5, 5.5]) {
        for (const depth of [-2.5, 2.5]) {
          pos.set(
            cx + ax * along + item.ox * depth,
            item.y + 2.2,
            cz + az * along + item.oz * depth,
          )
          m.compose(pos, new THREE.Quaternion(), new THREE.Vector3(2.4, 2.6, 2.4))
          columns.setMatrixAt(i * 4 + n++, m)
        }
      }
    })
    canopy.instanceMatrix.needsUpdate = true
    if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true
    canopy.computeBoundingSphere()
    canopy.matrixAutoUpdate = false
    columns.instanceMatrix.needsUpdate = true
    columns.computeBoundingSphere()
    columns.matrixAutoUpdate = false
    tile.group.add(canopy, columns)
    tile.fuelMeshes.push(canopy, columns)
    // 価格表示板（ポール看板の下。系列ごとに層を共有する）
    const refs = fuel.map((item) => {
      const chain = fuelChainOf(item.name) ?? 'eneos'
      const key = `fuel-price_${chain}`
      tile.layerKeys.push(key)
      return this.layers.acquire(key, () => fuelPriceTexture(chain))
    })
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
      list.forEach((i, n) => {
        const item = fuel[i]
        m.compose(
          pos.set(item.x, item.y + 2.7, item.z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(item.ox, item.oz)),
          new THREE.Vector3(1.5, 1.5, 1),
        )
        mesh.setMatrixAt(n, m)
      })
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.matrixAutoUpdate = false
      tile.group.add(mesh)
      tile.fuelMeshes.push(mesh)
    }
  }

  private disposeTile(tile: Tile): void {
    tile.built = false
    tile.litBucket = -1
    for (const child of [...tile.group.children]) {
      tile.group.remove(child)
      const mesh = child as THREE.InstancedMesh
      if (mesh.geometry !== this.postGeo) mesh.geometry.dispose()
      if (mesh.userData.ownMaterial) (mesh.material as THREE.Material).dispose()
      mesh.dispose?.()
    }
    // メッシュを外してから層を返す（全層が空いたチャンクは解放される）
    for (const key of tile.layerKeys) this.layers.release(key)
    tile.layerKeys = []
    tile.boardMeshes = []
    tile.boardSlot = []
    tile.boardMatrix = []
    tile.boardShown = []
    tile.fuelMeshes = []
  }

  /**
   * 施設看板の仕組みを作る。全域は読まず manifest だけを見て、近傍タイルは
   * update() で配置する。タイル形式なら中身が空でもインスタンスを返し、
   * ゲート時・manifestも旧JSONも無いときだけ null
   * （建物名由来だけ在る場合は従来どおりその分を出す）。
   */
  static async load(url: string, net: RoadNetwork, terrain: Terrain | null, includeBuildings = true): Promise<Facilities | null> {
    const mainSource = PointTileSource.for(url)
    if (mainSource.gated) return null
    const buildingUrl = url.replace(/facilities\/facilities\.json$/, 'buildings/building-names.json')
    const buildingSource = includeBuildings && buildingUrl !== url ? PointTileSource.for(buildingUrl) : null
    const shopsUrl = url.replace(/facilities\/(facilities|auto)\.json$/, 'shops/shops.json')
    const shopsSource = shopsUrl !== url ? PointTileSource.for(shopsUrl) : null
    const hoursUrl = url.replace(/facilities\/(facilities|auto)\.json$/, 'extras/opening-hours.json')

    const manifest = await mainSource.init()
    if (!manifest) {
      // 旧形式フォールバック: 旧JSONが在るか確かめる（在れば疑似タイルとして
      // update 時に配置される）。施設データが無くても建物名由来の分は出す
      const mainTiles = await mainSource.ensure(0, 0, 0)
      if (!mainTiles.length) {
        console.warn('[施設] facilities.json の読み込みに失敗（manifestも旧JSONも無い）', url)
        if (!buildingSource || buildingSource.gated) return null
        const buildingManifest = await buildingSource.init()
        if (!buildingManifest && !(await buildingSource.ensure(0, 0, 0)).length) return null
      }
    }
    // 営業時間（extras/opening-hours.json。読めなければカテゴリごとの既定）
    const hours = hoursUrl !== url ? await OpeningHoursIndex.load(hoursUrl) : null
    return new Facilities({ mainSource, buildingSource, shopsSource, net, terrain, hours })
  }
}

/**
 * 同名50mの勝敗ランク比較（正なら a が勝つ）。優先度 → 由来タイルキー →
 * タイル内の並び順の順で決定的に決め、タイルの到着順に依存させない。
 * 同じタイル内では従来どおり後ろの項目（seq が大きい方）が勝つ。
 */
function compareCandidateRank(a: Candidate, b: Candidate): number {
  if (a.priority !== b.priority) return a.priority - b.priority
  return compareCandidateOrder(a, b)
}

/** 由来キー・並び順だけの決定的な順序（建物名100m格子の通過者は小さい方） */
function compareCandidateOrder(a: Candidate, b: Candidate): number {
  if (a.sourceKey !== b.sourceKey) return a.sourceKey < b.sourceKey ? -1 : 1
  return a.seq - b.seq
}

/** 建物名100m格子の通過者（由来キー・並び順が最小の候補） */
function buildingPasser(set: Set<Candidate>): Candidate | undefined {
  let best: Candidate | undefined
  for (const c of set) {
    if (c.state === 'removed') continue
    if (!best || compareCandidateOrder(c, best) < 0) best = c
  }
  return best
}

/** 建物名データからホテル・神社・寺・教会だけを施設候補にする（k=12〜15） */
function buildingFacilities(buildings: [number, number, number, string][]): Facility[] {
  const out: Facility[] = []
  for (const [x, z, type, name] of buildings) {
    if (!name || !Number.isFinite(x) || !Number.isFinite(z)) continue
    let k: number | null = null
    if (type === 5) k = 12
    else if (/神社|稲荷神社/.test(name)) k = 13
    else if (/教会|チャーチ/.test(name)) k = 15
    else if (/(寺|寺院|大師|観音堂|不動尊)$/.test(name.replace(/[\s　]/g, ''))) k = 14
    if (k === null) continue
    out.push({ x, z, k, name })
  }
  return out
}
