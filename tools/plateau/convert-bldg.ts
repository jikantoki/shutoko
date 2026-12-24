/**
 * PLATEAU の建物（CityGML）を、ゲーム用の建物タイルに変換する。
 *
 * 使い方:
 *   node tools/plateau/convert-bldg.ts work/plateau/bldg apps/client/public/data
 *   （一都三県拡大用。自治体別配置 work/plateau/sources/<id>/udx/bldg/*.gml を
 *     まとめて変換する。udx/brid 等の他レイヤーは拾わない）
 *   node tools/plateau/convert-bldg.ts work/plateau/sources apps/client/public/data
 *   （時間制限つき）node tools/plateau/convert-bldg.ts <入力> <出力> --max-seconds 150
 *   PLATEAU は自治体ごとに配布が分かれているため、都区内分だけでは拡大先の
 *   建物は作れない。不足分は自治体ごとにダウンロードが必要
 *   （登録簿 tools/plateau/sources.json、棚卸し npm run data:plateau-inventory）
 *   用途の推定（任意）: --landuse apps/client/public/data/landuse/landuse.json
 *                        --shops apps/client/public/data/shops/shops.json
 *                        --facilities apps/client/public/data/facilities/facilities.json
 *                        （施設POIが足元内にある建物だけ詳細分類に使う）
 *   この PLATEAU データ（2022年版・東京23区）には用途属性が入っていないため、
 *   bldg:usage がない建物は土地利用と店の場所から用途を推定する。
 *   PLATEAU が無い自治体の補完（任意）:
 *     --osm-supplement work/metro-expanded/osm-building-supplement.json
 *   tools/osm/extract_osm_buildings.py が対象自治体だけに絞って作る
 *   OSM 足元形状＋高さ（タグ／階数／推定）を LOD1 として同じタイルへ足す。
 *   対象判定は抽出側の行政界で行うため、PLATEAU 地域とは二重にならない。
 *
 * 出力（500m 四方のタイルごと）
 *   bldg/{x}_{z}.bin    LOD1（箱）… LOD2 がない建物
 *   bldg/{x}_{z}_h.bin  LOD1（箱）… LOD2 がある建物（遠くから見るとき用）
 *   bldg2/{x}_{z}.bin   LOD2（屋根の形・外壁の凹凸）… 近くで見るとき用
 *   bldg/index.json     タイルの一覧
 *
 * 途中結果は work/plateau/cache に保存。時間切れで止まっても、もう一度実行すれば続きから。
 *
 * ---- LOD1 の形式（BLU1、リトルエンディアン）----
 *   u32 'BLU1' / u32 建物数
 *   建物ごと: u16 点の数 n / u16 高さ（0.1m単位） / u16 用途フィールド / f32 x, f32 z を n 組
 *   用途フィールドは下位4bitが用途クラス、上位に建物分類（一軒家／アパート寄り／
 *   マンション寄り／その他）・規模・確度・公共施設詳細分類（bits11-15、
 *   packages/shared/src/publicFacility.ts）を詰める（buildingClass.ts）。
 *   旧クライアントは &15 で用途だけ読むため後方互換。旧形式 BLD1 は用途なし
 *
 * ---- LOD2 の形式（BLU3。旧 BLU2 / BLD2 もクライアントは読める）----
 *   u32 'BLU3' / u32 建物数 / f32 原点x / f32 原点z / u32 頂点数 / u32 三角形の頂点番号の数 / u32 航空障害灯の数
 *   u16 位置 (x, y, z) × 頂点数（原点からの距離、2cm 単位）
 *   u16 seed × 頂点数（高さ(m) × 256 + 乱数1bit × 128 + 分類3bit × 16 + 用途クラス。
 *   旧 BLU2 は乱数4bit × 16 + 用途クラスで、分類はクライアント側で用途と高さから推定する）
 *   （4バイト境界にそろえる）
 *   u32 頂点番号 × 三角形の頂点番号の数
 *   f32 航空障害灯の位置 (x, y, z) × 数
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { lonLatToLocal } from '../../packages/shared/src/geo.ts'
import {
  classifyBuilding,
  packUsageField,
  type BuildingClass,
  type StructureKind,
} from '../../packages/shared/src/buildingClass.ts'
import {
  classifyPublicFacility,
  kindFromFacilityCategory,
  kindFromName,
  kindFromUsage,
  kindWithinSite,
  PF_HOSPITAL,
  PUBLIC_FACILITY_NAMES,
} from '../../packages/shared/src/publicFacility.ts'
import { cacheNameFor, isBuildingGmlPath } from './sourceRegistry.ts'

export const TILE_SIZE = 500
/** LOD2 の位置の単位（m） */
const UNIT = 0.02
/** LOD2 のタイル原点はタイルの角から少し外側（はみ出す建物があるため） */
const MARGIN = 100
// v6: 用途コードの対応表修正＋階数・構造・建物分類の追加で再変換させる
// v7: 公共施設詳細分類（publicFacilityKind）の追加で再変換させる（R4 Muse52）
const CACHE_VERSION = 'v7'

const args = process.argv.slice(2)
const [srcDir, outRoot] = args
const maxIdx = args.indexOf('--max-seconds')
const maxSeconds = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity
const optPath = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : null
}
const landusePath = optPath('--landuse')
const shopsPath = optPath('--shops')
const osmBuildingsPath = optPath('--osm-buildings')
const osmSupplementPath = optPath('--osm-supplement')
const facilitiesPath = optPath('--facilities')
if (!srcDir || !outRoot) {
  console.error('使い方: node tools/plateau/convert-bldg.ts <CityGMLのフォルダ> <出力フォルダ（public/data）> [--max-seconds 秒]')
  process.exit(1)
}
const cacheDir = join(dirname(srcDir), 'cache')
const out1 = join(outRoot, 'bldg')
const out2 = join(outRoot, 'bldg2')
for (const d of [cacheDir, out1, out2]) mkdirSync(d, { recursive: true })

interface Building {
  /** LOD1 の高さ */
  height: number
  /** 用途クラス（0 不明 / 1 住宅 / 2 共同住宅 / 3 店舗 / 4 業務 / 5 宿泊 / 6 文化厚生 / 7 教育 / 8 官公庁 / 9 運輸倉庫 / 10 工場 / 11 その他） */
  usage: number
  /** 用途が実データ由来か（false は推定で埋めた分） */
  usageKnown: boolean
  /** 地上階数（不明は 0） */
  floors: number
  /** 構造の粗い区切り（木造／非木造／耐火／準耐火／不明） */
  structure: StructureKind
  /** OSM building=* の種類コード（OSM補充分のみ。それ以外は 0） */
  osmKind: number
  /** 建物分類（一軒家／アパート寄り／マンション寄り／その他）・規模・確度。推定後に確定 */
  bclass: BuildingClass
  /** 公共施設詳細分類（publicFacility.ts。0=none。推定後に確定） */
  publicKind: number
  /** 建物名（CityGML gml:name 等。あれば分類の根拠に使う） */
  name: string
  /** LOD1 の足元（x, z の並び） */
  xz: number[]
  /** LOD2 の頂点（x, y, z の並び。y は地面からの高さ）。ない建物は空 */
  pos: Float32Array
  /** LOD2 の三角形（頂点番号） */
  idx: Uint32Array
}

// ---------------------------------------------------------------
// 多角形の三角形分割（耳刈り法）
// ---------------------------------------------------------------
function triangulate(xs: number[], ys: number[]): number[] {
  const n = xs.length
  if (n < 3) return []
  if (n === 3) return [0, 1, 2]
  let area = 0
  for (let i = 0, j = n - 1; i < n; j = i++) area += xs[j] * ys[i] - xs[i] * ys[j]
  const ring = [...Array(n).keys()]
  if (area < 0) ring.reverse()
  const out: number[] = []
  const inTri = (p: number, a: number, b: number, c: number) => {
    const d1 = (xs[p] - xs[b]) * (ys[a] - ys[b]) - (xs[a] - xs[b]) * (ys[p] - ys[b])
    const d2 = (xs[p] - xs[c]) * (ys[b] - ys[c]) - (xs[b] - xs[c]) * (ys[p] - ys[c])
    const d3 = (xs[p] - xs[a]) * (ys[c] - ys[a]) - (xs[c] - xs[a]) * (ys[p] - ys[a])
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
  }
  let guard = 0
  while (ring.length > 3 && guard++ < n * n) {
    let cut = false
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(i + ring.length - 1) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length]
      const cross = (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a])
      if (cross <= 1e-10) continue
      let ok = true
      for (const p of ring) {
        if (p === a || p === b || p === c) continue
        if (inTri(p, a, b, c)) {
          ok = false
          break
        }
      }
      if (!ok) continue
      out.push(a, b, c)
      ring.splice(i, 1)
      cut = true
      break
    }
    if (!cut) break
  }
  // 残り（うまく切れなかった部分は扇形で埋める）
  for (let i = 1; i < ring.length - 1; i++) out.push(ring[0], ring[i], ring[i + 1])
  return out
}

/** 3D の多角形（x,y,z の並び）を三角形にする。返すのは頂点番号 */
function triangulate3d(p: number[]): number[] {
  const n = p.length / 3
  // ニューウェル法で面の向き
  let nx = 0, ny = 0, nz = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    nx += (p[i * 3 + 1] - p[j * 3 + 1]) * (p[i * 3 + 2] + p[j * 3 + 2])
    ny += (p[i * 3 + 2] - p[j * 3 + 2]) * (p[i * 3] + p[j * 3])
    nz += (p[i * 3] - p[j * 3]) * (p[i * 3 + 1] + p[j * 3 + 1])
  }
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz)
  // いちばん大きい向きの軸を落として 2D にする
  const [u, v] = ax >= ay && ax >= az ? [1, 2] : ay >= az ? [2, 0] : [0, 1]
  const xs: number[] = [], ys: number[] = []
  for (let i = 0; i < n; i++) {
    xs.push(p[i * 3 + u])
    ys.push(p[i * 3 + v])
  }
  return triangulate(xs, ys)
}

// ---------------------------------------------------------------
// CityGML の読み取り
// ---------------------------------------------------------------
const nums = (s: string) => s.trim().split(/\s+/).map(Number)

/**
 * PLATEAU の用途コード（bldg:usage）を用途クラスに直す。
 * 3D都市モデル標準製品仕様のコード表（Building_usage）:
 *   401 業務施設 / 402 商業施設 / 403 宿泊施設 / 404 商業系複合施設 /
 *   411 住宅 / 412 共同住宅 / 413 店舗等併用住宅 / 414 店舗等併用共同住宅 /
 *   415 作業所併用住宅 / 421 官公庁施設 / 422 文教厚生施設 /
 *   431 運輸倉庫施設 / 441 工場 / 461 不明
 * 以前は 401住宅〜411その他という別の対応表で読んでいたため、多摩・埼玉等の
 * 住宅（411）が「その他」、共同住宅（412）が不明寄りになっていた（2026-12-23修正。
 * 23区データには用途自体が無かったため本番では表面化していなかった）。
 * 自治体によっては日本語表記のこともあるので両対応。複数あるときは最初のもの。
 * 461（不明）と用途タグ自体が無い場合は 0 を返し、推定に回す。
 */
function usageClass(block: string): number {
  const m = /<bldg:usage[^>]*>([^<]+)<\/bldg:usage>/.exec(block)
  if (!m) return 0
  const v = m[1].trim()
  const code = Number(v)
  const byCode: Record<number, number> = {
    401: 4, 402: 3, 403: 5, 404: 3,
    411: 1, 412: 2, 413: 1, 414: 2, 415: 1,
    421: 8, 422: 6, 431: 9, 441: 10,
  }
  if (byCode[code]) return byCode[code]
  if (code === 461) return 0
  if (code >= 1 && code <= 11) return code
  const words: [string, number][] = [
    ['共同住宅', 2], ['マンション', 2], ['住宅', 1], ['店舗', 3], ['商業', 3],
    ['業務', 4], ['事務所', 4], ['オフィス', 4], ['宿泊', 5], ['ホテル', 5],
    ['文化', 6], ['厚生', 6], ['病院', 6], ['教育', 7], ['学校', 7],
    ['官公庁', 8], ['運輸', 9], ['倉庫', 9], ['工場', 10],
  ]
  for (const [w, c] of words) if (v.includes(w)) return c
  return 11
}

/** CityGML の建物名（gml:name / uro:buildingName 等） */
function buildingName(block: string): string {
  const m = /<gml:name[^>]*>([^<]+)<\/gml:name>/.exec(block) ??
    /<[^>]*buildingName[^>]*>([^<]+)<\//.exec(block)
  return m ? m[1].trim() : ''
}

/**
 * PLATEAU 用途＋建物名から公共施設詳細分類を決める。
 * 422 文教厚生は学校と病院が混ざるため、名前で分ける（名前が無ければ
 * 汎用公共のままにし、学校/病院を捏造しない）。421 官公庁は名前で
 * 市役所/区役所/警察/消防まで分ける。
 */
function publicKindFromPlateau(usage: number, name: string): number {
  const byName = name ? kindFromName(name) : null
  if (usage === 6 || usage === 7 || usage === 8) {
    if (byName) return byName.kind
    return kindFromUsage(usage)?.kind ?? 0
  }
  // 用途が住宅・店舗等でも、名前がはっきり公共施設なら名前を優先しない
  // （「○○小学校前マンション」等の誤変換防止。元の用途を維持する）
  return 0
}

/** 地上階数（bldg:storeysAboveGround）。9999 等の不明プレースホルダは 0 */
function storeysAboveGround(block: string): number {
  const m = /<bldg:storeysAboveGround[^>]*>([^<]+)<\/bldg:storeysAboveGround>/.exec(block)
  if (!m) return 0
  const n = Number(m[1].trim())
  return Number.isFinite(n) && n >= 1 && n <= 200 ? Math.round(n) : 0
}

/** 建物IDから自治体コード（5桁）を取り出す。構造コード表の読み分けに使う */
function cityCodeOf(block: string): string {
  const m = /(\d{5})-bldg-/.exec(block)
  return m ? m[1] : ''
}

/**
 * 構造の粗い区切りを読む。属性名・コード表は自治体で違うため、
 * 日本語表記を最優先し、数値コードは自治体が特定できる場合だけ読む。
 * 実データ調査（2026-12-23）で確認できた形:
 *   川崎・相模原: 構造種別 1=木造 / 2=非木造
 *   さいたま市:   1=耐火造 / 2=準耐火 / 5=木造 / 88=不明
 *   多摩:         耐火区分のみ（耐火／準耐火／その他）
 * 同じ 1・2 でも意味が逆になるため、自治体不明の数値コードは読まない。
 */
function structureKind(block: string, cityCode: string): StructureKind {
  // 構造・耐火に関わる属性の値だけを集める（タグ名か name 属性に手がかりがあるもの）
  const values: string[] = []
  const attrRe = /<[^>]*(?:[Ss]tructure|構造|耐火)[^>]*>([^<]+)<\/[^>]+>/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(block))) values.push(m[1].trim())
  const genRe = /<gen:(?:string|int)Attribute[^>]*name="([^"]*(?:構造|耐火)[^"]*)"[^>]*>\s*<gen:value>([^<]+)<\/gen:value>/g
  while ((m = genRe.exec(block))) values.push(m[2].trim())
  for (const v of values) {
    if (/非木造|鉄筋|鉄骨|ＲＣ|RC造|SRC/.test(v)) return 'nonwood'
    if (/木造/.test(v)) return 'wood'
    if (/準耐火/.test(v)) return 'semi'
    if (/耐火/.test(v)) return 'fireproof'
  }
  const numeric = values.map(Number).filter((n) => Number.isFinite(n))
  if (numeric.length === 0) return 'unknown'
  const code = numeric[0]
  // 川崎市 14130 / 相模原市 14150
  if (cityCode === '14130' || cityCode === '14150') {
    if (code === 1) return 'wood'
    if (code === 2) return 'nonwood'
    return 'unknown'
  }
  // さいたま市 11101〜11110（区単位）
  if (/^111(0[1-9]|10)$/.test(cityCode)) {
    if (code === 1) return 'fireproof'
    if (code === 2) return 'semi'
    if (code === 5) return 'wood'
    return 'unknown'
  }
  return 'unknown'
}

/** 足元ポリゴンの面積（m²） */
function footprintArea(xz: number[]): number {
  let a = 0
  const n = xz.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += xz[j * 2] * xz[i * 2 + 1] - xz[i * 2] * xz[j * 2 + 1]
  }
  return Math.abs(a) / 2
}

/** 用途推定の後で建物分類を確定する */
function finalizeClass(b: Building): void {
  b.bclass = classifyBuilding({
    usage: b.usage,
    usageKnown: b.usageKnown,
    height: b.height,
    area: footprintArea(b.xz),
    floors: b.floors,
    structure: b.structure,
    osmKind: b.osmKind,
  })
}

function parseFile(file: string): Building[] {
  const text = readFileSync(file, 'utf8')
  const out: Building[] = []
  const bRe = /<bldg:Building\b[\s\S]*?<\/bldg:Building>/g
  const posRe = /<gml:posList[^>]*>([^<]+)<\/gml:posList>/g
  const surfRe = /<bldg:(WallSurface|RoofSurface|OuterCeilingSurface|OuterFloorSurface)\b[\s\S]*?<\/bldg:\1>/g
  const polyRe = /<gml:Polygon\b[\s\S]*?<\/gml:Polygon>/g
  const extRe = /<gml:exterior>[\s\S]*?<gml:posList[^>]*>([^<]+)<\/gml:posList>/
  let bm: RegExpExecArray | null
  while ((bm = bRe.exec(text))) {
    const block = bm[0]
    // ---- LOD1（足元と高さ） ----
    // lod1Solid がない建物（LOD2 だけのもの）も捨てない。足元と高さは
    // 後段で LOD2 の面から作る（2026-12-16 霞が関の建物欠落調査で追加。
    // 従来は lod1Solid がない棟を丸ごと落としていた）
    const s1 = block.indexOf('<bldg:lod1Solid>')
    const e1 = block.indexOf('</bldg:lod1Solid>')
    const polys: number[][] = []
    let minZ = Infinity, maxZ = -Infinity
    if (s1 >= 0 && e1 > s1) {
      const solid = block.slice(s1, e1)
      let p: RegExpExecArray | null
      posRe.lastIndex = 0
      while ((p = posRe.exec(solid))) {
        const v = nums(p[1])
        polys.push(v)
        for (let i = 2; i < v.length; i += 3) {
          minZ = Math.min(minZ, v[i])
          maxZ = Math.max(maxZ, v[i])
        }
      }
    }
    let foot: number[] | null = null
    for (const v of polys) {
      let flat = true
      for (let i = 2; i < v.length; i += 3) if (Math.abs(v[i] - minZ) > 0.05) { flat = false; break }
      if (flat && (!foot || v.length > foot.length)) foot = v
    }
    if (!foot && polys.length > 0) foot = polys[0]

    // ---- LOD2（壁・屋根の面） ----
    // 先に面を集めて高さの範囲を出し、LOD1 がない場合はそれを基準にする
    const surfPolys: number[][] = []
    let sm: RegExpExecArray | null
    surfRe.lastIndex = 0
    while ((sm = surfRe.exec(block))) {
      if (!sm[0].includes('lod2MultiSurface')) continue
      let pm: RegExpExecArray | null
      polyRe.lastIndex = 0
      while ((pm = polyRe.exec(sm[0]))) {
        const ext = extRe.exec(pm[0])
        if (!ext) continue
        surfPolys.push(nums(ext[1]))
      }
    }
    if (!foot && surfPolys.length === 0) continue
    if (!Number.isFinite(minZ)) {
      for (const v of surfPolys) {
        for (let i = 2; i < v.length; i += 3) {
          minZ = Math.min(minZ, v[i])
          maxZ = Math.max(maxZ, v[i])
        }
      }
    }
    const pos: number[] = []
    const idx: number[] = []
    for (const v of surfPolys) {
      {
        const pts: number[] = []
        for (let i = 0; i + 2 < v.length; i += 3) {
          const [x, z] = lonLatToLocal(v[i + 1], v[i])
          pts.push(x, Math.max(0, v[i + 2] - minZ), z)
        }
        // 最後の点（最初の点と同じ）を除く
        const m = pts.length
        if (m >= 6 && pts[0] === pts[m - 3] && pts[1] === pts[m - 2] && pts[2] === pts[m - 1]) pts.length -= 3
        if (pts.length < 9) continue
        const base = pos.length / 3
        for (const t of triangulate3d(pts)) idx.push(base + t)
        pos.push(...pts)
      }
    }
    // ---- 足元（LOD1 があればその底面、なければ LOD2 の地面付近の点） ----
    const xz: number[] = []
    if (foot) {
      for (let i = 0; i + 1 < foot.length; i += 3) {
        // CityGML は「緯度 経度 高さ」の順
        const [x, z] = lonLatToLocal(foot[i + 1], foot[i])
        const n = xz.length
        if (n >= 2 && Math.hypot(x - xz[n - 2], z - xz[n - 1]) < 0.3) continue
        xz.push(x, z)
      }
      if (xz.length >= 4 && Math.hypot(xz[0] - xz[xz.length - 2], xz[1] - xz[xz.length - 1]) < 0.3) xz.length -= 2
    } else {
      const ground: [number, number][] = []
      for (const v of surfPolys) {
        for (let i = 0; i + 2 < v.length; i += 3) {
          if (v[i + 2] > minZ + 0.5) continue
          const [x, z] = lonLatToLocal(v[i + 1], v[i])
          if (!ground.some(([gx, gz]) => Math.hypot(x - gx, z - gz) < 0.3)) ground.push([x, z])
        }
      }
      if (ground.length >= 3) {
        const cx = ground.reduce((s, p) => s + p[0], 0) / ground.length
        const cz = ground.reduce((s, p) => s + p[1], 0) / ground.length
        ground.sort((a, b) => Math.atan2(a[1] - cz, a[0] - cx) - Math.atan2(b[1] - cz, b[0] - cx))
        for (const [x, z] of ground) xz.push(x, z)
      } else if (pos.length >= 9) {
        // 地面の点が取れない場合は全体の外接矩形で代用する
        let minX = Infinity, maxX = -Infinity, minZz = Infinity, maxZz = -Infinity
        for (let i = 0; i + 2 < pos.length; i += 3) {
          minX = Math.min(minX, pos[i]); maxX = Math.max(maxX, pos[i])
          minZz = Math.min(minZz, pos[i + 2]); maxZz = Math.max(maxZz, pos[i + 2])
        }
        xz.push(minX, minZz, maxX, minZz, maxX, maxZz, minX, maxZz)
      }
    }
    if (xz.length < 6) continue
    const usage = usageClass(block)
    const name = buildingName(block)
    out.push({
      height: Math.max(2.5, maxZ - minZ),
      usage,
      usageKnown: usage > 0,
      floors: storeysAboveGround(block),
      structure: structureKind(block, cityCodeOf(block)),
      osmKind: 0,
      bclass: { cls: 0, scale: 0, confidence: 0 },
      publicKind: publicKindFromPlateau(usage, name),
      name,
      xz,
      pos: new Float32Array(pos),
      idx: new Uint32Array(idx),
    })
  }
  return out
}

const STRUCTURE_CODES: StructureKind[] = ['unknown', 'wood', 'nonwood', 'fireproof', 'semi']

// ---------------------------------------------------------------
// キャッシュ（ファイルごとの途中結果）
// ---------------------------------------------------------------
function encodeCache(list: Building[]): Buffer {
  let size = 8
  for (const b of list) size += 11 + b.xz.length * 4 + 8 + b.pos.length * 4 + b.idx.length * 4
  const buf = Buffer.alloc(size)
  let o = 0
  buf.writeUInt32LE(list.length, o); o += 8
  for (const b of list) {
    buf.writeUInt16LE(b.xz.length / 2, o)
    buf.writeUInt16LE(Math.min(65535, Math.round(b.height * 10)), o + 2)
    buf.writeUInt16LE(b.usage, o + 4)
    buf.writeUInt8(b.usageKnown ? 1 : 0, o + 6)
    buf.writeUInt8(Math.min(255, b.floors), o + 7)
    buf.writeUInt8(STRUCTURE_CODES.indexOf(b.structure), o + 8)
    buf.writeUInt8(b.osmKind, o + 9)
    buf.writeUInt8(b.publicKind & 31, o + 10)
    o += 11
    for (const v of b.xz) { buf.writeFloatLE(v, o); o += 4 }
    buf.writeUInt32LE(b.pos.length / 3, o)
    buf.writeUInt32LE(b.idx.length, o + 4)
    o += 8
    Buffer.from(b.pos.buffer, b.pos.byteOffset, b.pos.byteLength).copy(buf, o); o += b.pos.byteLength
    Buffer.from(b.idx.buffer, b.idx.byteOffset, b.idx.byteLength).copy(buf, o); o += b.idx.byteLength
  }
  return buf
}

function decodeCache(buf: Buffer): Building[] {
  const n = buf.readUInt32LE(0)
  let o = 8
  const out: Building[] = []
  for (let i = 0; i < n; i++) {
    const cnt = buf.readUInt16LE(o)
    const height = buf.readUInt16LE(o + 2) / 10
    const usage = buf.readUInt16LE(o + 4)
    const usageKnown = buf.readUInt8(o + 6) > 0
    const floors = buf.readUInt8(o + 7)
    const structure = STRUCTURE_CODES[buf.readUInt8(o + 8)] ?? 'unknown'
    const osmKind = buf.readUInt8(o + 9)
    const publicKind = buf.readUInt8(o + 10) & 31
    o += 11
    const xz: number[] = []
    for (let k = 0; k < cnt * 2; k++) { xz.push(buf.readFloatLE(o)); o += 4 }
    const vc = buf.readUInt32LE(o)
    const ic = buf.readUInt32LE(o + 4)
    o += 8
    const pos = new Float32Array(vc * 3)
    for (let k = 0; k < vc * 3; k++) { pos[k] = buf.readFloatLE(o); o += 4 }
    const idx = new Uint32Array(ic)
    for (let k = 0; k < ic; k++) { idx[k] = buf.readUInt32LE(o); o += 4 }
    out.push({ height, usage, usageKnown, floors, structure, osmKind, bclass: { cls: 0, scale: 0, confidence: 0 }, publicKind, name: '', xz, pos, idx })
  }
  return out
}

// ---------------------------------------------------------------
// タイルの書き出し
// ---------------------------------------------------------------
function encodeLod1(list: Building[]): Buffer {
  let size = 8
  for (const b of list) size += 6 + b.xz.length * 4
  const buf = Buffer.alloc(size)
  buf.write('BLU1', 0, 'ascii')
  buf.writeUInt32LE(list.length, 4)
  let o = 8
  for (const b of list) {
    buf.writeUInt16LE(b.xz.length / 2, o)
    buf.writeUInt16LE(Math.min(65535, Math.round(b.height * 10)), o + 2)
    buf.writeUInt16LE(packUsageField(b.usage, b.bclass, b.publicKind), o + 4)
    o += 6
    for (const v of b.xz) { buf.writeFloatLE(v, o); o += 4 }
  }
  return buf
}

/**
 * 建物ごとの乱数（0〜255）。足元の中心から決めるので、LOD1 と LOD2 で同じ外壁パターンになる。
 * （クライアントの buildingGeometry.ts と同じ計算）
 */
export function buildingRandom(xz: ArrayLike<number>): number {
  let cx = 0, cz = 0
  const n = xz.length / 2
  for (let i = 0; i < n; i++) {
    cx += Math.fround(xz[i * 2])
    cz += Math.fround(xz[i * 2 + 1])
  }
  const h = Math.imul(Math.round(cx / n) | 0, 73856093) ^ Math.imul(Math.round(cz / n) | 0, 19349663)
  return (Math.imul(h ^ (h >>> 13), 1274126177) >>> 24) & 255
}

function encodeLod2(list: Building[], ox: number, oz: number): Buffer {
  let vc = 0, ic = 0
  const beacons: number[] = []
  for (const b of list) {
    vc += b.pos.length / 3
    ic += b.idx.length
  }
  const posBytes = vc * 6
  const seedBytes = vc * 2
  const pad = (posBytes + seedBytes) % 4 === 0 ? 0 : 4 - ((posBytes + seedBytes) % 4)
  const head = 28
  const buf = Buffer.alloc(head + posBytes + seedBytes + pad + ic * 4 + list.length * 12)
  buf.write('BLU3', 0, 'ascii')
  buf.writeUInt32LE(list.length, 4)
  buf.writeFloatLE(ox, 8)
  buf.writeFloatLE(oz, 12)
  buf.writeUInt32LE(vc, 16)
  buf.writeUInt32LE(ic, 20)
  let po = head
  let so = head + posBytes
  let io = head + posBytes + seedBytes + pad
  let base = 0
  const q = (v: number) => Math.max(0, Math.min(65535, Math.round(v / UNIT)))
  for (const b of list) {
    const seed = Math.min(255, Math.floor(b.height)) * 256 + (buildingRandom(b.xz) & 0x80) + ((b.bclass.cls & 7) << 4) + (b.usage & 15)
    const n = b.pos.length / 3
    let maxY = 0, sx = 0, sz = 0
    for (let i = 0; i < n; i++) {
      const x = b.pos[i * 3], y = b.pos[i * 3 + 1], z = b.pos[i * 3 + 2]
      buf.writeUInt16LE(q(x - ox), po)
      buf.writeUInt16LE(q(y), po + 2)
      buf.writeUInt16LE(q(z - oz), po + 4)
      po += 6
      buf.writeUInt16LE(seed, so)
      so += 2
      maxY = Math.max(maxY, y)
      sx += x
      sz += z
    }
    for (const t of b.idx) {
      buf.writeUInt32LE(base + t, io)
      io += 4
    }
    base += n
    if (maxY >= 60) beacons.push(sx / n, maxY + 0.6, sz / n)
  }
  buf.writeUInt32LE(beacons.length / 3, 24)
  for (const v of beacons) {
    buf.writeFloatLE(v, io)
    io += 4
  }
  return buf.subarray(0, io)
}

// ---- 1. ファイルごとに変換してキャッシュ ----
const t0 = Date.now()
// 従来のフラット配置（work/plateau/bldg/*.gml）と、自治体別配置
// （work/plateau/sources/<id>/udx/bldg/*.gml）の両方を受ける。
// 後者は udx/bldg 配下だけを拾い、udx/brid 等を建物として変換しない
const collectGml = (dir: string, rel: string): string[] => {
  const out: string[] = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${ent.name}` : ent.name
    if (ent.isDirectory()) out.push(...collectGml(join(dir, ent.name), r))
    else if (isBuildingGmlPath(r)) out.push(r)
  }
  return out
}
const files = collectGml(srcDir, '').sort()
if (files.length === 0) {
  console.error(
    `建物 CityGML が見つかりません: ${srcDir}\n` +
      'PLATEAU は自治体ごとに配布が分かれているため、都区内分だけでは拡大先の建物は作れません。' +
      '不足分を自治体ごとにダウンロードして work/plateau/sources/<id>/udx/bldg/ へ置いてください' +
      '（登録簿 tools/plateau/sources.json、棚卸し npm run data:plateau-inventory）',
  )
  process.exit(1)
}
console.log(`建物タイルを作ります: ${srcDir} の CityGML ${files.length} ファイル → ${outRoot}`)
let skipped = 0
let cached = 0
for (const [index, f] of files.entries()) {
  const src = join(srcDir, f)
  const cache = join(cacheDir, cacheNameFor(f, CACHE_VERSION))
  if (existsSync(cache) && statSync(cache).mtimeMs >= statSync(src).mtimeMs) {
    cached++
    if (cached % 50 === 0) console.log(`変換済みキャッシュ ${cached} ファイル（${index + 1}/${files.length} ファイル目まで確認）`)
    continue
  }
  if ((Date.now() - t0) / 1000 > maxSeconds) {
    skipped++
    continue
  }
  const list = parseFile(src)
  writeFileSync(cache, encodeCache(list))
  const l2 = list.filter((b) => b.idx.length > 0).length
  console.log(`${index + 1}/${files.length} ファイル目 ${f}: ${list.length} 棟（うち LOD2 ${l2} 棟、用途あり ${list.filter((b) => b.usage > 0).length} 棟）`)
}
if (skipped > 0) {
  console.log(`時間切れ: 残り ${skipped} ファイル。もう一度実行すると続きから変換します。`)
  process.exit(2)
}

// ---- 1.5 用途の推定（bldg:usage がない建物向け）----
// 土地利用の面と店の点を格子に入れて、建物の中心で引けるようにする
interface LandPoly { k: number; pts: number[]; /** 敷地の公共施設種別（extract_landuse.py の pk。旧データには無い） */ pk?: number }
const landGrid = new Map<string, LandPoly[]>()
if (landusePath && existsSync(landusePath)) {
  const data = JSON.parse(readFileSync(landusePath, 'utf8')) as { polygons: LandPoly[] }
  for (const poly of data.polygons) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i + 1 < poly.pts.length; i += 2) {
      minX = Math.min(minX, poly.pts[i]); maxX = Math.max(maxX, poly.pts[i])
      minZ = Math.min(minZ, poly.pts[i + 1]); maxZ = Math.max(maxZ, poly.pts[i + 1])
    }
    for (let gx = Math.floor(minX / 500); gx <= Math.floor(maxX / 500); gx++) {
      for (let gz = Math.floor(minZ / 500); gz <= Math.floor(maxZ / 500); gz++) {
        const key = `${gx}_${gz}`
        let list = landGrid.get(key)
        if (!list) landGrid.set(key, (list = []))
        list.push(poly)
      }
    }
  }
  console.log(`土地利用 ${data.polygons.length} 面を読み込みました`)
}
const shopGrid = new Map<string, { x: number; z: number }[]>()
if (shopsPath && existsSync(shopsPath)) {
  const data = JSON.parse(readFileSync(shopsPath, 'utf8')) as { shops: { x: number; z: number }[] }
  for (const shop of data.shops) {
    const key = `${Math.floor(shop.x / 100)}_${Math.floor(shop.z / 100)}`
    let list = shopGrid.get(key)
    if (!list) shopGrid.set(key, (list = []))
    list.push(shop)
  }
  console.log(`店 ${data.shops.length} 件を読み込みました`)
}
const osmGrid = new Map<string, { x: number; z: number; k: number; pk: number }[]>()
if (osmBuildingsPath && existsSync(osmBuildingsPath)) {
  const data = JSON.parse(readFileSync(osmBuildingsPath, 'utf8')) as {
    buildings: [number, number, number, number?][]
  }
  for (const [bx, bz, bk, bpk = 0] of data.buildings) {
    const b = { x: bx, z: bz, k: bk, pk: bpk }
    const key = `${Math.floor(b.x / 100)}_${Math.floor(b.z / 100)}`
    let list = osmGrid.get(key)
    if (!list) osmGrid.set(key, (list = []))
    list.push(b)
  }
  console.log(`OSM建物 ${data.buildings.length} 件を読み込みました`)
}
// 施設POI（--facilities facilities.json）。建物の足元ポリゴン内に点がある
// 場合だけ、その建物の種別として採用する（近接だけでは変えない）
const facilityGrid = new Map<string, { x: number; z: number; k: number; name: string }[]>()
if (facilitiesPath && existsSync(facilitiesPath)) {
  const data = JSON.parse(readFileSync(facilitiesPath, 'utf8')) as {
    facilities: { x: number; z: number; k: number; name?: string }[]
  }
  for (const f of data.facilities ?? []) {
    const key = `${Math.floor(f.x / 100)}_${Math.floor(f.z / 100)}`
    let list = facilityGrid.get(key)
    if (!list) facilityGrid.set(key, (list = []))
    list.push({ x: f.x, z: f.z, k: f.k, name: f.name ?? '' })
  }
  console.log(`施設POI ${(data.facilities ?? []).length} 件を読み込みました`)
}
function pointInPoly(x: number, z: number, pts: number[]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], zi = pts[i + 1], xj = pts[j], zj = pts[j + 1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
/** 土地利用カテゴリと高さから用途クラスを推定する */
function inferUsage(b: Building, cx: number, cz: number): number {
  if (b.usage > 0) return b.usage
  // OSM の建物タグが一番近いもの（25m以内）を最優先する
  {
    const gx = Math.floor(cx / 100), gz = Math.floor(cz / 100)
    let best: { x: number; z: number; k: number; pk: number } | null = null
    let bestD = 25
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const o of osmGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          const d = Math.hypot(o.x - cx, o.z - cz)
          if (d < bestD) {
            bestD = d
            best = o
          }
        }
      }
    }
    if (best) return best.k === 1 && b.height >= 12 ? 2 : best.k
  }
  // 近くに店があれば店舗（高い建物はオフィス寄りに）
  const gx = Math.floor(cx / 100), gz = Math.floor(cz / 100)
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      for (const shop of shopGrid.get(`${gx + i}_${gz + j}`) ?? []) {
        if (Math.hypot(shop.x - cx, shop.z - cz) < 18) return b.height >= 35 ? 4 : 3
      }
    }
  }
  const polys = landGrid.get(`${Math.floor(cx / 500)}_${Math.floor(cz / 500)}`) ?? []
  // 面は小さいものが後ろに来る並びなので、後ろから探して具体的な土地利用を優先する
  for (let i = polys.length - 1; i >= 0; i--) {
    if (!pointInPoly(cx, cz, polys[i].pts)) continue
    switch (polys[i].k) {
      case 2: return 10 // 工業・倉庫 → 工場
      case 3: return b.height >= 25 ? 4 : 3 // 商業 → 店舗／業務
      case 4: return b.height >= 12 ? 2 : 1 // 住宅地 → 共同住宅／住宅
      case 5: {
        // 学校・病院などの敷地。pk があれば学校と病院を分ける
        // （旧データは pk 無しで従来どおり教育。混同は pk 付き再生成で解消）
        const pk = polys[i].pk ?? 0
        if (pk === PF_HOSPITAL || pk === 16 || pk === 17) return 6 // 病院・診療所 → 文化厚生
        if (pk === 13 || pk === 14 || pk === 15 || pk === 11 || pk === 9) return 8 // 官公庁
        return 7 // 学校等 → 教育
      }
      case 6: return 9 // 鉄道用地 → 運輸倉庫
      default: return 0
    }
  }
  return 0
}

/**
 * 公共施設詳細分類を確定する（R4 Muse52）。
 * 優先順: 既に直接根拠で決まっている分 > 施設POIが足元内 > OSM建物点が足元内 >
 * 施設敷地（landuse pk）内 > 用途クラスからの汎用フォールバック。
 * 近いだけの施設では変えない（隣のマンション・住宅の誤変換防止）。
 */
function finalizePublicKind(b: Building, cx: number, cz: number): void {
  if (b.publicKind > 0 && b.usageKnown) return
  const area = footprintArea(b.xz)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i + 1 < b.xz.length; i += 2) {
    minX = Math.min(minX, b.xz[i]); maxX = Math.max(maxX, b.xz[i])
    minZ = Math.min(minZ, b.xz[i + 1]); maxZ = Math.max(maxZ, b.xz[i + 1])
  }
  const aspect = Math.max(maxX - minX, maxZ - minZ) / Math.max(1, Math.min(maxX - minX, maxZ - minZ))
  // 施設POIが足元ポリゴン内にある場合だけ採用
  {
    const gx = Math.floor(cx / 100), gz = Math.floor(cz / 100)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const f of facilityGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          if (!pointInPoly(f.x, f.z, b.xz)) continue
          const byCat = kindFromFacilityCategory(f.k, f.name)
          if (!byCat) continue
          // 学校敷地内の体育館・付属棟は規模で分ける
          const inSite = kindWithinSite({
            siteKind: byCat.kind, name: f.name, area, height: b.height, aspect,
          })
          b.publicKind = inSite?.kind ?? byCat.kind
          return
        }
      }
    }
  }
  // OSM建物タグの中心点が足元内にある場合だけ採用（直接タグ付け相当）
  {
    const gx = Math.floor(cx / 100), gz = Math.floor(cz / 100)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const o of osmGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          if (o.pk > 0 && pointInPoly(o.x, o.z, b.xz)) {
            b.publicKind = o.pk
            return
          }
        }
      }
    }
  }
  // 施設敷地ポリゴン内（landuse pk）
  {
    const polys = landGrid.get(`${Math.floor(cx / 500)}_${Math.floor(cz / 500)}`) ?? []
    for (let i = polys.length - 1; i >= 0; i--) {
      const pk = polys[i].pk ?? 0
      if (pk <= 0 || !pointInPoly(cx, cz, polys[i].pts)) continue
      const inSite = kindWithinSite({ siteKind: pk, name: b.name, area, height: b.height, aspect })
      if (inSite) {
        b.publicKind = inSite.kind
        return
      }
    }
  }
  if (b.publicKind === 0) {
    b.publicKind = classifyPublicFacility({ usage: b.usage, name: b.name }).kind
  }
}

// ---- 2. タイルに振り分け ----
interface Tile {
  lod1: Building[]
  lod2: Building[]
}
const tiles = new Map<string, Tile>()
const classStats = [0, 0, 0, 0, 0]
const confidenceStats = [0, 0, 0]
const publicKindStats = new Array(PUBLIC_FACILITY_NAMES.length).fill(0) as number[]
let total = 0
let total2 = 0
let tris = 0
for (const f of files) {
  const list = decodeCache(readFileSync(join(cacheDir, cacheNameFor(f, CACHE_VERSION))))
  for (const b of list) {
    let cx = 0, cz = 0
    const n = b.xz.length / 2
    for (let i = 0; i < n; i++) {
      cx += b.xz[i * 2]
      cz += b.xz[i * 2 + 1]
    }
    b.usage = inferUsage(b, cx / n, cz / n)
    finalizePublicKind(b, cx / n, cz / n)
    finalizeClass(b)
    classStats[b.bclass.cls]++
    confidenceStats[b.bclass.confidence]++
    publicKindStats[b.publicKind]++
    const key = `${Math.floor(cx / n / TILE_SIZE)}_${Math.floor(cz / n / TILE_SIZE)}`
    let t = tiles.get(key)
    if (!t) tiles.set(key, (t = { lod1: [], lod2: [] }))
    if (b.idx.length > 0) {
      t.lod2.push(b)
      total2++
      tris += b.idx.length / 3
    } else {
      t.lod1.push(b)
    }
    total++
  }
}

// ---- 2.5 PLATEAU が無い自治体の OSM 建物補完（LOD1） ----
// 抽出側（extract_osm_buildings.py）が行政界で対象自治体だけに絞っている。
// ここでは同じタイルへ足すだけ。用途不明分は PLATEAU 分と同じ推定を通す。
if (osmSupplementPath) {
  if (!existsSync(osmSupplementPath)) {
    console.error(`OSM建物補完の入力がありません: ${osmSupplementPath}`)
    process.exit(1)
  }
  const data = JSON.parse(readFileSync(osmSupplementPath, 'utf8')) as {
    // [高さ, 用途クラス, 足元, OSM種類コード?, 階数?, 公共施設種別?]（後ろは旧形式では無い）
    buildings: [number, number, number[], number?, number?, number?][]
  }
  let added = 0
  for (const [height, usage, xz, osmKind = 0, floors = 0, publicKind = 0] of data.buildings) {
    if (!Number.isFinite(height) || xz.length < 6) continue
    const b: Building = {
      height: Math.max(2.5, height),
      usage,
      usageKnown: usage > 0,
      floors,
      structure: 'unknown',
      osmKind,
      bclass: { cls: 0, scale: 0, confidence: 0 },
      publicKind,
      name: '',
      xz,
      pos: new Float32Array(),
      idx: new Uint32Array(),
    }
    let cx = 0, cz = 0
    const n = xz.length / 2
    for (let i = 0; i < n; i++) {
      cx += xz[i * 2]
      cz += xz[i * 2 + 1]
    }
    b.usage = inferUsage(b, cx / n, cz / n)
    finalizePublicKind(b, cx / n, cz / n)
    finalizeClass(b)
    classStats[b.bclass.cls]++
    confidenceStats[b.bclass.confidence]++
    publicKindStats[b.publicKind]++
    const key = `${Math.floor(cx / n / TILE_SIZE)}_${Math.floor(cz / n / TILE_SIZE)}`
    let t = tiles.get(key)
    if (!t) tiles.set(key, (t = { lod1: [], lod2: [] }))
    t.lod1.push(b)
    total++
    added++
  }
  console.log(`OSM建物補完 ${added} 棟を LOD1 として追加しました（${osmSupplementPath}）`)
}

const index: { tileSize: number; tiles: { x: number; z: number; count: number; lod2: number }[] } = { tileSize: TILE_SIZE, tiles: [] }
let bytes2 = 0
for (const [key, t] of tiles) {
  const [x, z] = key.split('_').map(Number)
  writeFileSync(join(out1, `${key}.bin`), encodeLod1(t.lod1))
  if (t.lod2.length > 0) {
    writeFileSync(join(out1, `${key}_h.bin`), encodeLod1(t.lod2))
    // 原点より外側の頂点は 0 に切り詰められて壁がつぶれるので、100m より大きく
    // はみ出す棟（駅・大型施設。一都三県で16棟）があるタイルは原点を外へ出す
    let ox = x * TILE_SIZE - MARGIN, oz = z * TILE_SIZE - MARGIN
    for (const b of t.lod2) {
      for (let i = 0; i < b.pos.length; i += 3) {
        if (b.pos[i] < ox) ox = Math.floor(b.pos[i])
        if (b.pos[i + 2] < oz) oz = Math.floor(b.pos[i + 2])
      }
    }
    const b2 = encodeLod2(t.lod2, ox, oz)
    writeFileSync(join(out2, `${key}.bin`), b2)
    bytes2 += b2.length
  }
  index.tiles.push({ x, z, count: t.lod1.length, lod2: t.lod2.length })
}
writeFileSync(join(out1, 'index.json'), JSON.stringify(index))
console.log(
  `建物 ${total} 棟（LOD2 ${total2} 棟・${(tris / 1e6).toFixed(2)}百万三角形・${(bytes2 / 1e6).toFixed(1)}MB）/ タイル ${tiles.size} 枚 → ${outRoot}（${((Date.now() - t0) / 1000).toFixed(0)}秒）`,
)
console.log(
  '公共施設詳細分類: ' +
    PUBLIC_FACILITY_NAMES.map((n, i) => (publicKindStats[i] ? `${n} ${publicKindStats[i]}` : ''))
      .filter(Boolean)
      .join(' / ') +
    ' 棟',
)
console.log(
  `建物分類: 不明 ${classStats[0]} / 一軒家 ${classStats[1]} / アパート寄り ${classStats[2]} / ` +
    `マンション寄り ${classStats[3]} / その他 ${classStats[4]} 棟` +
    `（確度 A実データ ${confidenceStats[2]} / B半推定 ${confidenceStats[1]} / C推定 ${confidenceStats[0]} 棟）`,
)
