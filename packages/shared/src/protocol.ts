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

/** サーバー → クライアント（JSON） */
export type ServerMessage =
  | { t: 'welcome'; id: number; vehicles: number }
  | { t: 'players'; list: RemotePlayer[] }
