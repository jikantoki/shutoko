/**
 * 座標→住所（都県＋市区町村＋町名）引き。
 *
 * データは extras/address.json（tools/osm/extract_address.py が関東の
 * .osm.pbf から、行政界の内包判定で地名点に都県・市区町村を焼き込んだ
 * 派生ファイル。一都三県（東京都・神奈川県・千葉県・埼玉県）全体で
 * 地名点約3万件。形式は {areas: [[都県, 市区町村], ...],
 * places: [[x, z, areasの番号, 町名], ...]}）。
 * 旧形式（places が [x, z, 区名, 町名]、23区のみ）も読める。
 *
 * 行政界ポリゴンの内包判定は生成時に済ませてあり、実行時は最寄りの
 * 地名点で引くため、町境付近では隣の町名になることがある。
 * 表示は「付近」前提。県境については地名点自体の所属が正しいため、
 * 西川口（埼玉県川口市）が東京都北区になるような誤りは起きない。
 *
 * 抜き打ちイベントと配達／タクシー依頼の場所表示で使うほか、
 * 将来の場所名検索でも同じモジュールを流用できるよう、検索（名前→候補）もここに置く。
 */
import { loadJsonCached } from './world/dataCache.ts'

export interface Address {
  /** 都県（例: 東京都、埼玉県） */
  prefecture: string
  /** 市区町村（例: 千代田区、川口市、横浜市都筑区） */
  municipality: string
  /** 旧フィールド名。市区町村と同じ値（互換用） */
  ward: string
  /** 町名・丁目（例: 丸の内一丁目、西川口六丁目） */
  town: string
  /** 「東京都千代田区丸の内一丁目」「埼玉県川口市西川口六丁目」 */
  text: string
  /** 地名点までの距離（m） */
  distanceM: number
}

export interface PlaceCandidate {
  prefecture: string
  municipality: string
  ward: string
  town: string
  text: string
  x: number
  z: number
}

/** 正規化済みの地名点 [x, z, 都県, 市区町村, 町名] */
type PlaceRow = [number, number, string, string, string]

interface AddressData {
  areas?: [string, string][]
  places: ([number, number, number, string] | [number, number, string, string])[]
}

function normalize(data: AddressData | null): PlaceRow[] {
  if (!data?.places?.length) return []
  const areas = data.areas
  const rows: PlaceRow[] = []
  for (const row of data.places) {
    const [x, z, area, town] = row
    if (typeof area === 'number') {
      const pair = areas?.[area]
      if (!pair) continue
      rows.push([x, z, pair[0], pair[1], town])
    } else {
      // 旧形式（23区のみ、[x, z, 区名, 町名]）
      rows.push([x, z, '東京都', area, town])
    }
  }
  return rows
}

const CELL = 500

class AddressIndex {
  private grid = new Map<string, PlaceRow[]>()
  private rows: PlaceRow[] = []

  constructor(rows: PlaceRow[]) {
    this.rows = rows
    for (const row of rows) {
      const key = `${Math.floor(row[0] / CELL)}_${Math.floor(row[1] / CELL)}`
      let list = this.grid.get(key)
      if (!list) this.grid.set(key, (list = []))
      list.push(row)
    }
  }

  /** 最寄りの地名点から住所を引く。maxDistanceM より遠ければ null */
  lookup(x: number, z: number, maxDistanceM = 1500): Address | null {
    const gx = Math.floor(x / CELL)
    const gz = Math.floor(z / CELL)
    let best: PlaceRow | null = null
    let bestD = Infinity
    // グリッドを外側へ広げながら探し、見つかった距離より外側のセルが
    // 近くなり得なくなったら止める
    for (let span = 0; span * CELL <= maxDistanceM + CELL; span++) {
      for (let a = gx - span; a <= gx + span; a++) {
        for (let b = gz - span; b <= gz + span; b++) {
          if (Math.max(Math.abs(a - gx), Math.abs(b - gz)) !== span) continue
          for (const row of this.grid.get(`${a}_${b}`) ?? []) {
            const d = Math.hypot(row[0] - x, row[1] - z)
            if (d < bestD) {
              bestD = d
              best = row
            }
          }
        }
      }
      if (best && bestD < span * CELL) break
    }
    if (!best || bestD > maxDistanceM) return null
    const [, , prefecture, municipality, town]: PlaceRow = best
    return {
      prefecture,
      municipality,
      ward: municipality,
      town,
      text: `${prefecture}${municipality}${town}`,
      distanceM: bestD,
    }
  }

  /** 町名・市区町村名・都県の部分一致で候補を探す（将来の場所名検索用） */
  search(query: string, limit = 20): PlaceCandidate[] {
    const q = query.trim()
    if (!q) return []
    const out: PlaceCandidate[] = []
    for (const [x, z, prefecture, municipality, town] of this.rows) {
      if (
        town.includes(q) ||
        municipality.includes(q) ||
        prefecture.includes(q) ||
        `${prefecture}${municipality}${town}`.includes(q)
      ) {
        out.push({
          prefecture,
          municipality,
          ward: municipality,
          town,
          text: `${prefecture}${municipality}${town}`,
          x,
          z,
        })
        if (out.length >= limit) break
      }
    }
    return out
  }
}

let indexPromise: Promise<AddressIndex | null> | null = null
let indexReady: AddressIndex | null = null

/**
 * 住所データを読み始める（アイドル時の先読み用）。
 * 初回イベント通知と配達／タクシー依頼に間に合うよう、ゲーム開始後のアイドル時に呼ぶ。
 */
export function preloadAddress(url: string): Promise<void> {
  if (!indexPromise) {
    indexPromise = loadJsonCached<AddressData>(url).then((data) => {
      const rows = normalize(data)
      indexReady = rows.length ? new AddressIndex(rows) : null
      return indexReady
    })
  }
  return indexPromise.then(() => undefined)
}

/** 読み込み済みなら即座に引く（未読み込み・データなしは null） */
export function lookupAddressSync(x: number, z: number): Address | null {
  return indexReady?.lookup(x, z) ?? null
}

/** 読み込み完了を待って引く（preloadAddress が先に呼ばれている前提） */
export async function lookupAddress(x: number, z: number): Promise<Address | null> {
  const index = indexReady ?? (indexPromise ? await indexPromise : null)
  return index?.lookup(x, z) ?? null
}

/** 町名・市区町村名の部分一致検索（読み込み完了を待つ） */
export async function searchPlaces(query: string, limit = 20): Promise<PlaceCandidate[]> {
  const index = indexReady ?? (indexPromise ? await indexPromise : null)
  return index?.search(query, limit) ?? []
}
