/**
 * ボディシェル: 側面・前面・後面・ボンネット・ルーフ・タイヤハウス・下回り。
 * すべて profile.ts の曲面関数から生成するロフトで、直方体の組み合わせは使わない。
 */
import { BLACK, PAINT, RESIN, box, clamp, mix, panel, type Ctx } from './geometry.ts'
import {
  ARCH_RX,
  ARCH_RY,
  HALF_W,
  ROOF_FRONT_X,
  ROOF_HALF_W,
  ROOF_REAR_X,
  WHEEL_X,
  WHEEL_Y,
  beltY,
  frontSeamX,
  frontX,
  rearSeamX,
  hoodY,
  rearX,
  roofY,
  sideBottomY,
  sideZ,
} from './profile.ts'

/** 側面の x ステーション。アーチまわりは密に打って開口の曲線を滑らかにする */
function sideStations(): number[] {
  const xs: number[] = []
  for (let i = 0; i <= 44; i++) xs.push(mix(-1.6, 1.6, i / 44))
  for (const wx of WHEEL_X) {
    for (let i = 0; i <= 18; i++) xs.push(wx + ARCH_RX * Math.cos((i / 18) * Math.PI))
    xs.push(wx - ARCH_RX - 0.012, wx + ARCH_RX + 0.012)
  }
  return [...new Set(xs.map((x) => Math.round(x * 1e5) / 1e5))].sort((a, b) => a - b)
}

export function buildBody(ctx: Ctx): void {
  const stations = sideStations()
  const station = (u: number) => stations[Math.round(u * (stations.length - 1))]

  for (const side of [-1, 1]) {
    // 側面: 下端はアーチに沿って上がり、上端はベルトライン。ドア中央が膨らむ
    panel(
      ctx.body,
      PAINT,
      stations.length - 1,
      9,
      (u, v) => {
        const x0 = station(u)
        const y = mix(sideBottomY(x0), beltY(x0), v)
        // 前面／後面シートとの継ぎ目で止める（突き抜けてタイヤに被る張り出し防止）
        const x = clamp(x0, rearSeamX(y), frontSeamX(y))
        return [x, y, side * sideZ(x, y)]
      },
      side < 0,
    )
    // 側面下部の回り込み（サイドシルから床へ）
    panel(
      ctx.body,
      RESIN,
      stations.length - 1,
      2,
      (u, v) => {
        const x0 = station(u)
        const y = sideBottomY(x0)
        const x = clamp(x0, rearSeamX(y), frontSeamX(y))
        return [x, y - 0.035 * v, side * mix(sideZ(x, y), HALF_W - 0.3, v)]
      },
      side < 0,
    )
    // タイヤハウスの内側（ライナー）: アーチ縁から内へ入る暗い筒面
    for (const wx of WHEEL_X) {
      panel(
        ctx.body,
        BLACK,
        24,
        2,
        (u, v) => {
          const a = Math.PI * u
          const x = wx + (ARCH_RX + 0.004) * Math.cos(a)
          const y = WHEEL_Y + (ARCH_RY + 0.004) * Math.sin(a)
          return [x, y, side * mix(sideZ(x, Math.min(y, 1.0)) - 0.012, 0.34, v)]
        },
        side < 0,
      )
      // アーチ奥の壁（タイヤの向こうの暗がり）
      panel(
        ctx.body,
        BLACK,
        16,
        4,
        (u, v) => {
          const a = Math.PI * u
          const r = v
          return [wx + ARCH_RX * r * Math.cos(a), WHEEL_Y + ARCH_RY * r * Math.sin(a), side * 0.34]
        },
        side > 0,
      )
      // フェンダーの折り返し（アーチ縁の細い張り出し）
      panel(
        ctx.body,
        PAINT,
        28,
        2,
        (u, v) => {
          const a = Math.PI * mix(0.17, 0.83, u)
          const taper = Math.sin(Math.PI * u) ** 0.6
          const rx = ARCH_RX + 0.026 * v * taper
          const ry = ARCH_RY + 0.026 * v * taper
          const x = wx + rx * Math.cos(a)
          const y = WHEEL_Y + ry * Math.sin(a)
          return [x, y, side * (sideZ(x, Math.min(y, 1.0)) + 0.002 + 0.0035 * Math.sin(Math.PI * v))]
        },
        side > 0,
      )
    }
    // サイドステップ（ドア下の段差。前後アーチの間）
    box(ctx.body, PAINT, [1.62, 0.09, 0.08], [0.04, 0.2, side * 0.66], { radius: 0.03 })
    box(ctx.body, RESIN, [1.56, 0.016, 0.05], [0.04, 0.248, side * 0.675], { radius: 0.008 })
    // 前フェンダー上面（ボンネット縁から側面上端への肩）
    panel(
      ctx.body,
      PAINT,
      20,
      4,
      (u, v) => {
        const x = mix(0.88, 1.46, u)
        const yTop = beltY(x)
        const zTop = sideZ(x, yTop)
        const zHood = 0.66 - 0.1 * Math.max(0, x - 1.35)
        return [x, mix(yTop, hoodY(x, zHood), v), side * mix(zTop, zHood, v)]
      },
      side < 0,
    )
  }

  // 前面（バンパー〜グリル〜ヘッドライト受け皿）。グリル等の凹みは frontX に含まれる
  panel(
    ctx.body,
    PAINT,
    28,
    16,
    (u, v) => {
      const z = mix(-0.705, 0.705, u)
      const y = mix(0.145, 0.965, v)
      return [frontX(y, z), y, z]
    },
    true,
  )
  // 前バンパーのコーナーパッチ: 前面シートの縁からアーチ前縁へ回り込む面。
  // これがないと前面シートの角がタイヤに被る三角形の張り出しになる
  for (const side of [-1, 1]) {
    panel(
      ctx.body,
      PAINT,
      14,
      8,
      (u, v) => {
        // 下辺: 前面下端の角 → アーチ前下端（タイヤの外側を通る）
        const bx = mix(frontX(0.155, 0.705), 1.585, u ** 1.15)
        const by = mix(0.155, 0.185, u) + 0.02 * Math.sin(Math.PI * u)
        const bz = mix(0.705, 0.66, u) + 0.04 * Math.sin(Math.PI * u)
        // 上辺: 前面シートと側面シートの継ぎ目付近
        const tx = mix(frontX(0.66, 0.705), 1.6, u)
        const ty = mix(0.66, 0.625, u)
        const tz = mix(0.705, 0.67, u)
        const t = v ** 0.92
        const bulge = 0.012 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v)
        return [mix(bx, tx, t), mix(by, ty, t), side * (mix(bz, tz, t) + bulge)]
      },
      side < 0,
    )
    // 後バンパーのコーナーパッチ（同上、リア側）
    panel(
      ctx.body,
      PAINT,
      14,
      8,
      (u, v) => {
        const bx = mix(rearX(0.155, 0.71), -1.5, u ** 1.15)
        const by = mix(0.155, 0.185, u) + 0.02 * Math.sin(Math.PI * u)
        const bz = mix(0.71, 0.66, u) + 0.038 * Math.sin(Math.PI * u)
        const tx = mix(rearX(0.68, 0.71), -1.585, u)
        const ty = mix(0.68, 0.64, u)
        const tz = mix(0.7, 0.69, u)
        const t = v ** 0.92
        const bulge = 0.012 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v)
        return [mix(bx, tx, t), mix(by, ty, t), side * (mix(bz, tz, t) + bulge)]
      },
      side > 0,
    )
  }
  // コーナーパッチ下端の暗い巻き込み（厚みと影を作り、板の張り出しに見せない）
  for (const side of [-1, 1]) {
    panel(ctx.body, RESIN, 14, 1, (u, v) => {
      const bx = mix(frontX(0.155, 0.705), 1.585, u ** 1.15)
      const by = mix(0.155, 0.185, u) + 0.02 * Math.sin(Math.PI * u)
      const bz = mix(0.705, 0.66, u) + 0.04 * Math.sin(Math.PI * u)
      return [bx - 0.05 * v, by - 0.035 * v, side * (bz - 0.07 * v)]
    }, side < 0)
    panel(ctx.body, RESIN, 14, 1, (u, v) => {
      const bx = mix(rearX(0.155, 0.71), -1.5, u ** 1.15)
      const by = mix(0.155, 0.185, u) + 0.02 * Math.sin(Math.PI * u)
      const bz = mix(0.71, 0.66, u) + 0.038 * Math.sin(Math.PI * u)
      return [bx + 0.05 * v, by - 0.035 * v, side * (bz - 0.07 * v)]
    }, side > 0)
  }
  // 前バンパー下端のリップ（中央は少し張り出し、左右は回り込む）
  panel(
    ctx.body,
    PAINT,
    36,
    3,
    (u, v) => {
      const z = mix(-0.68, 0.68, u)
      const y = mix(0.145, 0.225, v)
      return [frontX(y, z) + 0.012 * Math.sin(Math.PI * v) * (1 - (z / 0.68) ** 2), y, z]
    },
    true,
  )
  // 後面（リアゲート〜リアバンパー）。ナンバー凹部・ハンドル凹みは rearX に含まれる
  panel(
    ctx.body,
    PAINT,
    28,
    18,
    (u, v) => {
      const z = mix(-0.71, 0.71, u)
      const y = mix(0.145, 1.13, v)
      return [rearX(y, z), y, z]
    },
    false,
  )
  // リアバンパー中央下部の持ち上がったライン
  panel(
    ctx.body,
    PAINT,
    32,
    3,
    (u, v) => {
      const z = mix(-0.6, 0.6, u)
      const y = mix(0.2, 0.3, v) + 0.035 * (1 - (z / 0.6) ** 2) * v
      return [rearX(y, z) - 0.01 * Math.sin(Math.PI * v), y, z]
    },
    false,
  )

  // ボンネット
  panel(
    ctx.body,
    PAINT,
    16,
    14,
    (u, v) => {
      const x = mix(0.9, 1.67, u)
      // 前端の角は前面の回り込みに合わせて幅を絞る（角が突き出ないように）
      const zMax = 0.67 - 0.2 * Math.max(0, (x - 1.32) / 0.35) ** 2
      const z = mix(-zMax, zMax, v)
      return [x, hoodY(x, z), z]
    },
    true,
  )
  // カウル（フロントガラス下の黒い部分。ワイパーの付け根）
  panel(
    ctx.body,
    RESIN,
    6,
    16,
    (u, v) => {
      const x = mix(0.9, 1.03, u)
      const z = mix(-0.64, 0.64, v)
      return [x, mix(1.038, 1.028, u) - 0.02 * (Math.abs(z) / 0.64) ** 2, z]
    },
    true,
  )

  // ルーフ（中央が盛り上がる）
  panel(
    ctx.body,
    PAINT,
    16,
    14,
    (u, v) => {
      const x = mix(ROOF_REAR_X - 0.06, ROOF_FRONT_X + 0.06, u)
      const z = mix(-ROOF_HALF_W, ROOF_HALF_W, v)
      return [x, roofY(x, z), z]
    },
    true,
  )
  // ルーフ左右のモール（屋根縁の黒い溝）
  for (const side of [-1, 1]) {
    panel(
      ctx.body,
      RESIN,
      24,
      1,
      (u, v) => {
        const x = mix(ROOF_REAR_X, ROOF_FRONT_X, u)
        const z = side * mix(ROOF_HALF_W - 0.055, ROOF_HALF_W - 0.015, v)
        return [x, roofY(x, z) + 0.002, z]
      },
      true,
    )
    // ルーフ縁から側面ガラス上端への肩（塗装）
    panel(
      ctx.body,
      PAINT,
      24,
      2,
      (u, v) => {
        const x = mix(ROOF_REAR_X + 0.02, ROOF_FRONT_X - 0.02, u)
        return [x, mix(roofY(x, ROOF_HALF_W), 1.662, v), side * mix(ROOF_HALF_W, ROOF_HALF_W + 0.014, v)]
      },
      side < 0,
    )
  }

  // 床・下回り（暗部）
  box(ctx.body, BLACK, [3.05, 0.18, 1.22], [0, 0.17, 0], { radius: 0.05 })
  box(ctx.body, RESIN, [0.55, 0.09, 0.85], [1.18, 0.12, 0], { radius: 0.04 })
}
