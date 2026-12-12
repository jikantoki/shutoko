/**
 * 座標→住所（東京都○○区○○町）引き。
 *
 * データは extras/address.json（tools/osm/extract_address.py が
 * extras/place.json の地名点1,960件に、近傍の住所点の区名を
 * 距離重み付き多数決で焼き込んだ派生ファイル。約92KB、gzip約24KB）。
 * 行政界ポリゴンの内包判定ではなく最寄りの地名点で引くため、
 * 区境・町境付近では隣の町名になることがある。表示は「付近」前提。
 * （実データ検証: 区名つき住所点13,711件で最寄り地名点の区名との一致率約96%、
 *   最寄り地名点までの距離は中央値143m・90%点257m）
 *
 * 抜き打ちイベントと配達／タクシー依頼の場所表示で使うほか、
 * 将来の場所名検索でも同じモジュールを流用できるよう、検索（名前→候補）もここに置く。
 */
import { loadJsonCached } from './world/dataCache.ts'

export interface Address {
  /** 区名（例: 千代田区） */
  ward: string
  /** 町名・丁目（例: 丸の内一丁目） */
  town: string
  /** 「東京都千代田区丸の内一丁目」 */
  text: string
  /** 地名点までの距離（m） */
  distanceM: number
}

export interface PlaceCandidate {
  ward: string
  town: string
  text: string
  x: number
  z: number
}

type PlaceRow = [number, number, string, string]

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
    const [, , ward, town]: PlaceRow = best
    return { ward, town, text: `東京都${ward}${town}`, distanceM: bestD }
  }

  /** 町名・区名の部分一致で候補を探す（将来の場所名検索用） */
  search(query: string, limit = 20): PlaceCandidate[] {
    const q = query.trim()
    if (!q) return []
    const out: PlaceCandidate[] = []
    for (const [x, z, ward, town] of this.rows) {
      if (town.includes(q) || ward.includes(q) || `${ward}${town}`.includes(q)) {
        out.push({ ward, town, text: `東京都${ward}${town}`, x, z })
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
export function preloadAddress(url: string): void {
  if (indexPromise) return
  indexPromise = loadJsonCached<{ places: PlaceRow[] }>(url).then((data) => {
    indexReady = data?.places?.length ? new AddressIndex(data.places) : null
    return indexReady
  })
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

/** 町名・区名の部分一致検索（読み込み完了を待つ） */
export async function searchPlaces(query: string, limit = 20): Promise<PlaceCandidate[]> {
  const index = indexReady ?? (indexPromise ? await indexPromise : null)
  return index?.search(query, limit) ?? []
}
