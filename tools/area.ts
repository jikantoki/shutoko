/**
 * データ生成範囲の共通定義（tools/area.json）を TypeScript 側から読む。
 * Python 側は tools/area.py。既定（defaultProfile）は旧範囲 current のままだが、
 * 本番の現行範囲は metro-expanded（2026-12-23投入済み）。本番データを再生成する
 * ときは必ず SHUTOKO_AREA=metro-expanded を付けること（付け忘れると範囲が縮む）。
 * metro12（川崎・横浜・大宮・千葉等の12都市圏）と
 * kanto1to3（一都三県）は将来の範囲拡大に向けた準備用の定義で、
 * まだ全データ取得・生成はしていない
 * （住所データだけ先行対応済み。docs/development.md「一都三県化の準備」）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Bbox = [number, number, number, number] // 南, 西, 北, 東
interface AreaConfig {
  defaultProfile: string
  origin: { lat: number; lon: number }
  profiles: Record<
    string,
    {
      label: string
      road: Bbox
      context: Bbox
      /** 準備用は "preparation"（tokyo-all / metro12 / kanto1to3）、本番現行範囲 metro-expanded は "production" */
      status?: string
      prefectures?: string[]
      cities?: string[]
    }
  >
}

const config = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'area.json'), 'utf8'),
) as AreaConfig
export const AREA_PROFILE_NAME = process.env.SHUTOKO_AREA || config.defaultProfile
const profile = config.profiles[AREA_PROFILE_NAME]
if (!profile) {
  throw new Error(
    `SHUTOKO_AREA=${AREA_PROFILE_NAME} は未定義です（使えるのは ${Object.keys(config.profiles).join(', ')}）`,
  )
}
export const AREA_ORIGIN = config.origin
export const AREA_BBOX = { road: profile.road, context: profile.context }
/** 準備用は "preparation"、本番現行範囲 metro-expanded は "production" */
export const AREA_PROFILE_STATUS = profile.status ?? 'ready'
export const AREA_PREFECTURES = profile.prefectures ?? []
export const AREA_CITIES = profile.cities ?? []
