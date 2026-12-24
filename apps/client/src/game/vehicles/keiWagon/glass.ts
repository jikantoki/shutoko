/**
 * ガラス・ピラーと簡易車内。
 * フロントガラスと前席窓は glass、スライドドア窓・クォーター・リアガラスは
 * rearGlass（リアガラススモーク設定の対象）に分ける。既存の分け方と同じ。
 * ガラスの外周には黒いセラミック／ゴムモールの下地を敷き、境界を読み取れるようにする。
 */
import {
  BLACK,
  DARK_GRAY,
  INTERIOR,
  PAINT,
  RESIN,
  SEAT,
  SEAT_DARK,
  box,
  mix,
  panel,
  rod,
  torus,
  type Ctx,
  type Pt,
} from './geometry.ts'
import { glassU, rearWindow, sideGlass, windshield } from './profile.ts'

const GLASS_COL = [0.02, 0.025, 0.032] as const

/** 側面ガラスの区画（x 範囲と振り分け先）。ピラーは区画の隙間 */
const SIDE_PANES: readonly { x0: number; x1: number; rear: boolean }[] = [
  { x0: -1.44, x1: -0.96, rear: true }, // リアクォーター
  { x0: -0.9, x1: -0.08, rear: true }, // スライドドア窓
  { x0: -0.02, x1: 0.79, rear: false }, // 前席ドア窓
]
/** ピラー（x 範囲）。A は前席窓の前、B/C は黒、D は後端 */
const PILLARS: readonly { x0: number; x1: number; paint: boolean }[] = [
  { x0: -1.56, x1: -1.44, paint: false },
  { x0: -0.96, x1: -0.9, paint: false },
  { x0: -0.08, x1: -0.02, paint: false },
  { x0: 0.79, x1: 0.94, paint: false },
]

export function buildGlass(ctx: Ctx): void {
  // フロントガラス（黒い外周 + ガラス）
  panel(ctx.body, BLACK, 14, 8, (u, v) => {
    const [x, y, z] = windshield(u, v)
    return [x - 0.004, y, z]
  }, true)
  panel(ctx.glass, GLASS_COL, 14, 8, (u, v) => {
    const [x, y, z] = windshield(mix(0.035, 0.965, u), mix(0.045, 0.955, v))
    return [x + 0.002, y, z]
  }, true)

  // リアガラス（黒い外周 + ガラス。下端中央が下がる形は rearWindow が持つ）
  panel(ctx.body, BLACK, 14, 8, (u, v) => {
    const [x, y, z] = rearWindow(u, v)
    return [x + 0.004, y, z]
  }, false)
  panel(ctx.rearGlass, GLASS_COL, 14, 8, (u, v) => {
    const [x, y, z] = rearWindow(mix(0.04, 0.96, u), mix(0.05, 0.95, v))
    return [x - 0.002, y, z]
  }, false)

  for (const side of [-1, 1]) {
    const flip = side < 0
    // ピラー（ガラス面よりわずかに外）
    for (const p of PILLARS) {
      panel(
        ctx.body,
        p.paint ? PAINT : BLACK,
        3,
        8,
        (u, v) => {
          const [x, y, z] = sideGlass(side, mix(glassU(p.x0), glassU(p.x1), u), v)
          return [x, y, z + side * 0.004]
        },
        flip,
      )
    }
    // 窓ガラス（黒い下地を少し大きく敷いてモールにする）
    for (const pane of SIDE_PANES) {
      const u0 = glassU(pane.x0)
      const u1 = glassU(pane.x1)
      panel(
        ctx.body,
        BLACK,
        10,
        6,
        (u, v) => {
          const [x, y, z] = sideGlass(side, mix(u0, u1, u), v)
          return [x, y, z - side * 0.002]
        },
        flip,
      )
      panel(
        pane.rear ? ctx.rearGlass : ctx.glass,
        GLASS_COL,
        10,
        6,
        (u, v) => {
          const [x, y, z] = sideGlass(side, mix(u0 + 0.006, u1 - 0.006, u), mix(0.035, 0.965, v))
          return [x, y, z + side * 0.002]
        },
        flip,
      )
    }
    // ウェザーストリップ（ベルトラインのゴム）
    panel(
      ctx.body,
      RESIN,
      20,
      1,
      (u, v) => {
        const [x, y, z] = sideGlass(side, u, mix(-0.015, 0.03, v))
        return [x, y, z + side * 0.004]
      },
      flip,
    )
  }
}

/** 簡易車内。ガラス越しに空洞・完全な透けにならないための最小構成 */
export function buildInterior(ctx: Ctx): void {
  const b = ctx.body
  // 床と天井内張り
  box(b, INTERIOR, [2.5, 0.06, 1.24], [-0.2, 0.42, 0])
  box(b, DARK_GRAY, [1.95, 0.04, 1.16], [-0.42, 1.66, 0], { radius: 0.02 })
  // ダッシュボード（右ハンドル）
  box(b, INTERIOR, [0.42, 0.2, 1.28], [0.78, 0.96, 0], { radius: 0.07 })
  box(b, DARK_GRAY, [0.3, 0.07, 0.5], [0.72, 1.08, 0.34], { radius: 0.03 })
  box(b, BLACK, [0.05, 0.16, 0.3], [0.6, 0.98, 0], { radius: 0.02 }) // センター画面まわり
  // ステアリング
  torus(b, INTERIOR, [0.58, 1.0, 0.34], [1, 0.35, 0], 0.185, 0.021)
  rod(b, INTERIOR, [0.72, 0.94, 0.34], [0.58, 1.0, 0.34], 0.028)
  box(b, DARK_GRAY, [0.05, 0.11, 0.16], [0.575, 1.0, 0.34], { radius: 0.02 })
  // ルームミラー
  box(b, BLACK, [0.03, 0.09, 0.26], [0.62, 1.56, 0], { radius: 0.015 })
  rod(b, BLACK, [0.66, 1.64, 0], [0.62, 1.6, 0], 0.012)
  // 前席（左右）
  for (const s of [-1, 1]) {
    const z = s * 0.34
    box(b, SEAT, [0.52, 0.14, 0.52], [0.02, 0.58, z], { radius: 0.05 })
    box(b, SEAT, [0.16, 0.62, 0.52], [-0.26, 0.92, z], { radius: 0.06, rot: [0, 0, 0.16] })
    box(b, SEAT_DARK, [0.13, 0.17, 0.26], [-0.34, 1.32, z], { radius: 0.045, rot: [0, 0, 0.16] })
    rod(b, DARK_GRAY, [-0.31, 1.18, z - 0.07], [-0.33, 1.26, z - 0.07], 0.011)
    rod(b, DARK_GRAY, [-0.31, 1.18, z + 0.07], [-0.33, 1.26, z + 0.07], 0.011)
  }
  // 後席ベンチ
  box(b, SEAT, [0.5, 0.15, 1.14], [-0.88, 0.58, 0], { radius: 0.05 })
  box(b, SEAT, [0.16, 0.58, 1.14], [-1.16, 0.9, 0], { radius: 0.06, rot: [0, 0, 0.13] })
  for (const s of [-1, 1]) {
    box(b, SEAT_DARK, [0.12, 0.16, 0.27], [-1.23, 1.28, s * 0.34], { radius: 0.045, rot: [0, 0, 0.13] })
  }
  // センターコンソールとドア内張り
  box(b, INTERIOR, [0.62, 0.2, 0.24], [0.32, 0.56, 0], { radius: 0.05 })
  for (const s of [-1, 1]) {
    box(b, INTERIOR, [2.2, 0.52, 0.05], [-0.25, 0.74, s * 0.645], { radius: 0.02 })
  }
  // 窓の内側の暗い内張り（反対側の窓や空が透けて白飛びするのを防ぐ）
  for (const s of [-1, 1]) {
    box(b, BLACK, [2.1, 0.62, 0.03], [-0.35, 1.33, s * 0.585])
  }
  // 荷室の床（リアガラス越しの暗部）
  box(b, INTERIOR, [0.5, 0.05, 1.1], [-1.38, 0.78, 0])
}

export type { Pt }
