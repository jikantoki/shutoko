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

export interface RemotePlayer extends PlayerState {
  id: number
  plate: Plate
  color: string
}

/** クライアント → サーバー */
export type ClientMessage =
  | { t: 'hello'; plate: Plate; color: string }
  | { t: 'plate'; plate: Plate; color: string }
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
