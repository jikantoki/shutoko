/**
 * サーバーとクライアントのやり取り（プレイヤー情報はJSON、交通はバイナリ）。
 * 交通のバイナリ形式は traffic.ts の encode / decodeTraffic を参照。
 */
import type { Plate } from './plate.ts'

/** プレイヤーの位置・向き */
export interface PlayerState {
  x: number
  y: number
  z: number
  /** 向き（ラジアン） */
  h: number
  /** 速度（m/s） */
  v: number
  /** 走っている高速道路のエッジ・先頭の位置・車線（MOB に避けてもらうため。道路外なら省略） */
  e?: number
  s?: number
  l?: number
}

/** プレイヤーが選べる車種 */
export const CAR_MODELS = ['sedan', 'kei', 'minivan', 'coupe', 'bike'] as const
export type CarModel = (typeof CAR_MODELS)[number]

export function sanitizeModel(m: unknown): CarModel {
  return (CAR_MODELS as readonly string[]).includes(String(m)) ? (m as CarModel) : 'sedan'
}

export interface RemotePlayer extends PlayerState {
  id: number
  /** 車種 */
  model: CarModel
  /** プレイヤー名（車の上に表示） */
  name: string
  plate: Plate
  color: string
}

/** プレイヤー名を整える（長さ・空白・制御文字） */
export function sanitizeName(name: unknown): string {
  const s = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 16)
  return s || 'ゲスト'
}

/** クライアント → サーバー */
export type ClientMessage =
  | { t: 'hello'; name: string; model: CarModel; plate: Plate; color: string }
  | { t: 'plate'; name: string; model: CarModel; plate: Plate; color: string }
  | { t: 'state'; s: PlayerState }

/**
 * ゲーム内の時刻
 *   hour: 0〜24（小数。12.5 = 12時30分）
 *   rate: 現実の1秒で進むゲーム内の時間（時間単位）。0 なら時刻が止まっている
 */
export interface GameTime {
  hour: number
  rate: number
}

/** 1日の長さ（現実の分）から rate を求める。0 以下なら時間を止める */
export function rateFromDayMinutes(dayMinutes: number): number {
  return dayMinutes > 0 ? 24 / (dayMinutes * 60) : 0
}

/** サーバー → クライアント（JSON） */
export type ServerMessage =
  | { t: 'welcome'; id: number; vehicles: number }
  | { t: 'players'; list: RemotePlayer[] }
  | ({ t: 'time' } & GameTime)
