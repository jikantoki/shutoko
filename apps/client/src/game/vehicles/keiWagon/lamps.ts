/**
 * 灯火類 ASSY。外側から 透明レンズ（lens）→ 黒シール → メッキベゼル／リフレクター →
 * プロジェクター等の内部構造（body）→ 発光部（heads / lights / fog / reverse / indicators）
 * の順に重ねる。消灯時は発光部だけが消え、レンズと内部構造は残る。
 */
import {
  ALLOY,
  AMBER_DARK,
  BLACK,
  CHROME,
  DARK_GRAY,
  LAMP_AMBER,
  LAMP_RED,
  LAMP_REVERSE,
  LAMP_WHITE,
  LENS_CLEAR,
  LENS_PALE,
  LENS_SMOKE,
  METAL,
  RED_DARK,
  RESIN,
  box,
  disc,
  ellipsoid,
  mix,
  panel,
  ring,
  rod,
  torus,
  type Ctx,
  type Pt,
} from './geometry.ts'
import { FOG_Y, FOG_Z, frontX, rearX, sideZ } from './profile.ts'

/** ヘッドライトの中心線。a=0 が内側（グリル寄り）、a=1 が外側の尖端 */
function headCenter(side: number, a: number): { y: number; z: number; h: number } {
  return {
    y: 0.868 + 0.02 * a - 0.03 * a * a,
    z: side * mix(0.265, 0.715, a ** 0.92),
    h: 0.19 * (1 - 0.42 * a * a),
  }
}
/** ヘッドライト面上の点。t は上下（0=下端、1=上端）、off は面からの張り出し */
function headPoint(side: number, a: number, t: number, off: number): Pt {
  const c = headCenter(side, a)
  const y = c.y + (t - 0.5) * c.h
  const z = c.z + side * 0.012 * Math.sin(Math.PI * t) * a
  return [frontX(y, z) + off, y, z]
}

function buildHeadlight(ctx: Ctx, side: number): void {
  const ind = side < 0 ? ctx.indL : ctx.indR
  // 黒いシール（外周をひと回り大きく）
  panel(ctx.body, BLACK, 16, 5, (u, v) => {
    const a = mix(-0.035, 1.03, u)
    const t = mix(-0.09, 1.09, v)
    return headPoint(side, Math.min(Math.max(a, 0), 1), t, 0.001)
  }, true)
  // ハウジング（暗い内部の受け皿）
  panel(ctx.body, BLACK, 16, 5, (u, v) => headPoint(side, u, v, 0.005), true)
  // リフレクター（メッキの立体反射面。縦リブの凹凸を付ける）
  panel(ctx.body, METAL, 30, 6, (u, v) => {
    const p = headPoint(side, u, v, 0.01)
    const rib = 0.003 * Math.abs(Math.sin(u * 46)) * Math.sin(Math.PI * v)
    const bowl = 0.006 * Math.sin(Math.PI * v) * Math.sin(Math.PI * Math.min(u * 1.15, 1))
    return [p[0] + rib + bowl, p[1], p[2]]
  }, true)
  // ウインカー区画（内側。橙色のリフレクター + 発光部）
  panel(ctx.body, AMBER_DARK, 10, 6, (u, v) => headPoint(side, mix(0.03, 0.26, u), mix(0.2 + 0.08 * u, 0.8 - 0.08 * u, v), 0.021), true)
  for (const t of [0.36, 0.5, 0.64]) {
    panel(ctx.body, ALLOY, 8, 1, (u, v) => headPoint(side, mix(0.04, 0.25, u), t + 0.035 * v, 0.024), true)
  }
  panel(ind, LAMP_AMBER, 10, 6, (u, v) => headPoint(side, mix(0.035, 0.255, u), mix(0.22, 0.78, v), 0.025), true)
  // 区画の仕切り（メッキの縦壁）
  for (const a of [0.29, 0.63]) {
    panel(ctx.body, ALLOY, 1, 6, (u, v) => headPoint(side, a + 0.012 * u, mix(0.08, 0.92, v), 0.018), true)
  }
  // プロジェクターユニット（中央の円筒 + 凸レンズ + 銀の縁取り）
  const pc = headPoint(side, 0.47, 0.5, 0.012)
  const axis: Pt = [1, 0.02, side * 0.16]
  const alen = Math.hypot(...axis)
  const dir: Pt = [axis[0] / alen, axis[1] / alen, axis[2] / alen]
  const at = (d: number): Pt => [pc[0] + dir[0] * d, pc[1] + dir[1] * d, pc[2] + dir[2] * d]
  rod(ctx.body, BLACK, at(-0.06), at(0.002), 0.058, 0.06, 28)
  disc(ctx.body, METAL, at(-0.01), dir, 0.058, 28)
  torus(ctx.body, CHROME, at(0.006), dir, 0.056, 0.008)
  ellipsoid(ctx.body, LENS_PALE, [0.024, 0.05, 0.05], at(0.008), [0, side * -0.16, 0], 28)
  disc(ctx.body, DARK_GRAY, at(0.004), dir, 0.024, 20)
  // 発光部（点灯時のみ表示。レンズの中心が光る）
  disc(ctx.heads, LAMP_WHITE, at(0.03), dir, 0.038, 28)
  ring(ctx.heads, LAMP_WHITE, at(0.022), dir, 0.042, 0.054, 28)
  // 外側のリフレクター内の小灯（ポジション）と発光ストリップ
  const sc = headPoint(side, 0.8, 0.5, 0.016)
  ellipsoid(ctx.body, LENS_PALE, [0.012, 0.022, 0.022], sc, undefined, 18)
  panel(ctx.heads, LAMP_WHITE, 12, 2, (u, v) => headPoint(side, mix(0.66, 0.96, u), mix(0.72, 0.86, v), 0.02), true)
  // 透明アウターレンズ（湾曲して側面へ回り込む）
  panel(ctx.lens, LENS_CLEAR, 18, 6, (u, v) => {
    const p = headPoint(side, u, v, 0.022)
    return [p[0] + 0.007 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v), p[1], p[2]]
  }, true)
  // サイドマーカー（フェンダー側面への回り込み）
  panel(ctx.body, METAL, 8, 3, (u, v) => {
    const x = mix(1.38, 1.49, u)
    const y = mix(0.815, 0.86, v)
    return [x, y, side * (sideZ(x, y) + 0.002)]
  }, side < 0)
  panel(ind, LAMP_AMBER, 8, 3, (u, v) => {
    const x = mix(1.4, 1.48, u)
    const y = mix(0.825, 0.85, v)
    return [x, y, side * (sideZ(x, y) + 0.005)]
  }, side < 0)
}

function buildFog(ctx: Ctx, side: number): void {
  const z = side * FOG_Z
  const x = frontX(FOG_Y, z)
  const dir: Pt = [1, 0.03, side * 0.22]
  const dl = Math.hypot(...dir)
  const d: Pt = [dir[0] / dl, dir[1] / dl, dir[2] / dl]
  const c: Pt = [x + 0.012, FOG_Y, z]
  // 受け皿の黒い縁とメッキリフレクター
  torus(ctx.body, BLACK, c, d, 0.054, 0.01)
  ellipsoid(ctx.body, ALLOY, [0.018, 0.048, 0.048], [c[0] - 0.014, c[1], c[2]], [0, side * -0.22, 0], 24)
  ellipsoid(ctx.body, LENS_PALE, [0.011, 0.026, 0.026], [c[0] + 0.001, c[1], c[2]], [0, side * -0.22, 0], 20)
  disc(ctx.fog, LAMP_WHITE, [c[0] + 0.012, c[1], c[2]], d, 0.036, 24)
  disc(ctx.lens, LENS_CLEAR, [c[0] + 0.016, c[1], c[2]], d, 0.052, 24)
}

/** テールランプ面上の点。u は内側→外側、v は下→上 */
function tailPoint(side: number, u: number, v: number, off: number): Pt {
  const y = mix(1.0, 1.645, v)
  const width = mix(0.165, 0.13, v)
  const z = side * (0.532 + width * u)
  return [rearX(y, z) - off, y, z]
}

function buildTail(ctx: Ctx, side: number): void {
  const ind = side < 0 ? ctx.indL : ctx.indR
  // 黒いシールとハウジング
  panel(ctx.body, BLACK, 6, 14, (u, v) => tailPoint(side, mix(-0.08, 1.08, u), mix(-0.02, 1.02, v), 0.001), false)
  panel(ctx.body, RESIN, 6, 14, (u, v) => tailPoint(side, u, v, 0.006), false)
  // 上段: スモール／ブレーキ（赤いリフレクター + 横リブ + LED の粒）
  panel(ctx.body, RED_DARK, 6, 9, (u, v) => {
    const p = tailPoint(side, u, mix(0.52, 0.985, v), 0.012)
    return [p[0] - 0.0015 * Math.abs(Math.sin(v * 34)), p[1], p[2]]
  }, false)
  for (let i = 0; i < 4; i++) {
    panel(ctx.body, ALLOY, 8, 1, (u, v) => tailPoint(side, u, 0.58 + i * 0.115 + 0.012 * v, 0.015), false)
  }
  panel(ctx.lights, LAMP_RED, 6, 8, (u, v) => tailPoint(side, mix(0.08, 0.92, u), mix(0.55, 0.96, v), 0.014), false, 1)
  // 中段: ウインカー（橙）
  panel(ctx.body, AMBER_DARK, 8, 4, (u, v) => tailPoint(side, u, mix(0.36, 0.5, v), 0.012), false)
  panel(ind, LAMP_AMBER, 8, 4, (u, v) => tailPoint(side, mix(0.08, 0.92, u), mix(0.385, 0.475, v), 0.017), false)
  // 下段: バックランプ（クリア + 銀リフレクター）
  panel(ctx.body, CHROME, 8, 6, (u, v) => {
    const p = tailPoint(side, u, mix(0.1, 0.34, v), 0.012)
    return [p[0] - 0.004 * Math.abs(Math.sin(u * 26)), p[1], p[2]]
  }, false)
  panel(ctx.reverse, LAMP_REVERSE, 8, 6, (u, v) => tailPoint(side, mix(0.1, 0.9, u), mix(0.14, 0.3, v), 0.017), false)
  // 最下段: 赤いリフレクター
  panel(ctx.body, RED_DARK, 8, 2, (u, v) => tailPoint(side, u, mix(0.015, 0.085, v), 0.013), false)
  // 区画の仕切り
  for (const v of [0.35, 0.51]) {
    panel(ctx.body, BLACK, 8, 1, (u, t) => tailPoint(side, u, v + 0.014 * t, 0.016), false)
  }
  // 縦のメッキ仕切り（内側の明るい縁で区画を読ませる）
  panel(ctx.body, ALLOY, 1, 12, (u, v) => tailPoint(side, 0.06 + 0.05 * u, mix(0.08, 0.97, v), 0.016), false)
  // スモーククリアのアウターレンズ
  panel(ctx.lens, LENS_SMOKE, 6, 12, (u, v) => {
    const p = tailPoint(side, u, v, 0.026)
    return [p[0] - 0.01 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v), p[1], p[2]]
  }, false)
  // 側面への回り込み（スモークレンズの縁と赤い発光の回り込み）
  panel(ctx.lens, LENS_SMOKE, 6, 12, (u, v) => {
    const x = mix(-1.52, -1.4, u)
    const y = mix(1.04, 1.6, v)
    const z = side * (mix(0.695, 0.64, v) - 0.04 * u)
    return [x, y, z]
  }, side > 0)
  panel(ctx.lights, LAMP_RED, 5, 8, (u, v) => {
    const x = mix(-1.51, -1.43, u)
    const y = mix(1.32, 1.58, v)
    const z = side * (mix(0.685, 0.64, v) - 0.035 * u)
    return [x, y, z]
  }, side > 0, 1)
}

export function buildLamps(ctx: Ctx): void {
  for (const side of [-1, 1]) {
    buildHeadlight(ctx, side)
    buildFog(ctx, side)
    buildTail(ctx, side)
  }
  // ハイマウントストップランプ（スポイラー下。ブレーキ時のみ = smoke 2）
  box(ctx.body, BLACK, [0.045, 0.05, 0.4], [-1.585, 1.682, 0], { radius: 0.015 })
  box(ctx.lights, LAMP_RED, [0.03, 0.032, 0.35], [-1.6, 1.682, 0], { radius: 0.01, smoke: 2 })
  // ナンバー灯（リアプレート上）
  for (const s of [-1, 1]) {
    box(ctx.body, BLACK, [0.03, 0.03, 0.09], [-1.665, 1.045, 0.19 + s * 0.1], { radius: 0.01 })
    box(ctx.lights, LAMP_WHITE, [0.02, 0.018, 0.07], [-1.678, 1.04, 0.19 + s * 0.1], { smoke: 1 })
  }
}
