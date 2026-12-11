/**
 * データ生成範囲の共通定義（tools/area.json）を TypeScript 側から読む。
 * Python 側は tools/area.py。既定は現在の範囲で、23区全域のときだけ
 * SHUTOKO_AREA=tokyo23 を付ける。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Bbox = [number, number, number, number] // 南, 西, 北, 東
interface AreaConfig {
  defaultProfile: string
  origin: { lat: number; lon: number }
  profiles: Record<string, { label: string; road: Bbox; context: Bbox }>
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
