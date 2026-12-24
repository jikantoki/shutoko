/**
 * 外装の細部: 上下グリル、エンブレム、ドアミラー、ドアハンドル、スライドドアレール、
 * パネルギャップ、スポイラー、ワイパー、アンテナ、給油口、リフレクター、マフラー。
 * パネルギャップは太い黒線ではなく、実車スケールの細い溝（約 5mm）で表す。
 */
import * as THREE from 'three'
import {
  AMBER_DARK,
  BLACK,
  CHROME,
  DARK_GRAY,
  LAMP_AMBER,
  METAL,
  PAINT,
  RED_DARK,
  RESIN,
  add,
  box,
  disc,
  ellipsoid,
  mix,
  panel,
  ring,
  rod,
  tube,
  type Ctx,
  type Pt,
} from './geometry.ts'
import { LOWER_GRILLE, UPPER_GRILLE, frontX, rearX, rearWindow, sideZ, windshield } from './profile.ts'

function buildGrille(ctx: Ctx): void {
  // 上部グリル: 黒い樹脂の奥 + 立体的なクロームバー 3 段 + 下端ブラック
  panel(ctx.body, BLACK, 20, 5, (u, v) => {
    const z = mix(-UPPER_GRILLE.hz, UPPER_GRILLE.hz, u)
    const y = mix(UPPER_GRILLE.cy - UPPER_GRILLE.hy, UPPER_GRILLE.cy + UPPER_GRILLE.hy, v)
    return [frontX(y, z) + 0.004, y, z]
  }, true)
  for (const dy of [-0.034, 0, 0.034]) {
    const y = UPPER_GRILLE.cy + dy
    const pts: Pt[] = []
    for (let i = 0; i <= 12; i++) {
      const z = mix(-0.288, 0.288, i / 12)
      pts.push([frontX(y, z) + 0.017, y - 0.006 * (1 - (z / 0.288) ** 2), z])
    }
    tube(ctx.body, CHROME, pts, 0.0105, 36, 8)
  }
  // エンブレム（黒い台座 + 銀の S 字モチーフ）
  const ex = frontX(UPPER_GRILLE.cy, 0) + 0.02
  ellipsoid(ctx.body, BLACK, [0.016, 0.042, 0.042], [ex, UPPER_GRILLE.cy, 0], undefined, 24)
  tube(
    ctx.body,
    CHROME,
    [
      [ex + 0.014, UPPER_GRILLE.cy + 0.026, 0.016],
      [ex + 0.017, UPPER_GRILLE.cy + 0.028, -0.014],
      [ex + 0.018, UPPER_GRILLE.cy + 0.004, -0.018],
      [ex + 0.018, UPPER_GRILLE.cy - 0.006, 0.014],
      [ex + 0.016, UPPER_GRILLE.cy - 0.028, 0.012],
      [ex + 0.013, UPPER_GRILLE.cy - 0.026, -0.016],
    ],
    0.0075,
    40,
    8,
  )

  // 下部グリル: 奥の暗い空間（ラジエーター）+ 横長楕円ハニカムの壁 + 塗装の縁
  panel(ctx.body, BLACK, 20, 10, (u, v) => {
    // 上が広く下が狭い台形の開口
    const hz = LOWER_GRILLE.hz * mix(0.84, 1, v)
    const z = mix(-hz, hz, u)
    const y = mix(LOWER_GRILLE.cy - LOWER_GRILLE.hy, LOWER_GRILLE.cy + LOWER_GRILLE.hy, v)
    return [frontX(y, z) + 0.002, y, z]
  }, true)
  // ラジエーターの縦フィン（奥行きの手がかり）
  for (let i = 0; i < 17; i++) {
    const z = mix(-0.42, 0.42, i / 16)
    box(ctx.body, [0.16, 0.16, 0.17], [0.01, 0.3, 0.007], [frontX(LOWER_GRILLE.cy, z) + 0.004, LOWER_GRILLE.cy, z])
  }
  // ハニカム: 六角形の筒壁を 1 つのジオメトリに統合（個別 Mesh にしない）
  const pos: number[] = []
  const idx: number[] = []
  let base = 0
  const cellW = 0.047
  const cellH = 0.035
  for (let row = 0; row < 10; row++) {
    const y = LOWER_GRILLE.cy - LOWER_GRILLE.hy + 0.03 + row * cellH
    const offset = row % 2 ? cellW / 2 : 0
    for (let col = 0; col < 20; col++) {
      const z = -0.437 + offset + col * cellW
      // 開口の丸角の外は置かない
      const q = Math.hypot(Math.max(Math.abs(y - LOWER_GRILLE.cy) - 0.1, 0) / 0.075, Math.max(Math.abs(z) - 0.4, 0) / 0.075)
      if (q > 1 || Math.abs(z) > LOWER_GRILLE.hz * (0.84 + 0.16 * ((y - (LOWER_GRILLE.cy - LOWER_GRILLE.hy)) / (2 * LOWER_GRILLE.hy)))) continue
      const xb = frontX(y, z) + 0.012
      const xf = xb + 0.022
      const hex: [number, number][] = []
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2
        hex.push([y + Math.sin(a) * cellH * 0.46, z + Math.cos(a) * cellW * 0.46])
      }
      for (let k = 0; k < 6; k++) {
        const [y0, z0] = hex[k]
        const [y1, z1] = hex[(k + 1) % 6]
        pos.push(xb, y0, z0, xb, y1, z1, xf, y1, z1, xf, y0, z0)
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
        base += 4
      }
    }
  }
  const honey = new THREE.BufferGeometry()
  honey.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  honey.setIndex(idx)
  honey.computeVertexNormals()
  add(ctx.body, honey, [0.13, 0.13, 0.14])
  // 開口の縁: 塗装のリップ（台形の輪郭を読み取れるようにする）
  {
    const per: Pt[] = []
    const yb = LOWER_GRILLE.cy - LOWER_GRILLE.hy
    const yt = LOWER_GRILLE.cy + LOWER_GRILLE.hy
    for (let i = 0; i <= 10; i++) {
      const z = mix(-0.37, 0.37, i / 10)
      per.push([frontX(yb, z) + 0.012, yb, z])
    }
    for (let i = 1; i <= 4; i++) {
      const y = mix(yb, yt, i / 4)
      const z = LOWER_GRILLE.hz * mix(0.8, 1.04, i / 4)
      per.push([frontX(y, z) + 0.012, y, z])
    }
    for (let i = 1; i <= 10; i++) {
      const z = mix(0.478, -0.478, i / 10)
      per.push([frontX(yt, z) + 0.012, yt, z])
    }
    for (let i = 1; i < 4; i++) {
      const y = mix(yt, yb, i / 4)
      const z = -LOWER_GRILLE.hz * mix(1.04, 0.8, i / 4)
      per.push([frontX(y, z) + 0.012, y, z])
    }
    per.push(per[0])
    tube(ctx.body, PAINT, per, 0.011, 64, 6)
  }
  // ナンバープレート取付部（左寄り。実車の番号は使わない）
  box(ctx.body, BLACK, [0.025, 0.2, 0.37], [1.662, 0.52, -0.17], { radius: 0.012 })
}

function buildMirror(ctx: Ctx, side: number): void {
  const ind = side < 0 ? ctx.indL : ctx.indR
  // 取付ステー（黒い樹脂）と本体（塗装カバー + 下部の黒）
  rod(ctx.body, RESIN, [0.84, 1.04, side * 0.68], [0.82, 1.1, side * 0.79], 0.026, 0.032)
  ellipsoid(ctx.body, PAINT, [0.082, 0.068, 0.105], [0.8, 1.14, side * 0.845], undefined, 24)
  ellipsoid(ctx.body, RESIN, [0.078, 0.04, 0.1], [0.8, 1.095, side * 0.845], undefined, 20)
  // 鏡面（後ろ向き）
  box(ctx.body, DARK_GRAY, [0.014, 0.1, 0.16], [0.722, 1.14, side * 0.845], { radius: 0.02 })
  // ウインカーの細長いレンズ（前面）
  box(ctx.body, AMBER_DARK, [0.018, 0.015, 0.14], [0.872, 1.125, side * 0.845], { radius: 0.006 })
  box(ind, LAMP_AMBER, [0.01, 0.011, 0.13], [0.882, 1.125, side * 0.845], { radius: 0.005 })
}

function buildHandle(ctx: Ctx, side: number, x: number): void {
  const y = 0.955
  const z = sideZ(x, y)
  // 指を入れる背面の凹み（暗い受け皿）と取付基部
  box(ctx.body, DARK_GRAY, [0.16, 0.032, 0.01], [x, y, side * (z + 0.001)], { radius: 0.014 })
  box(ctx.body, PAINT, [0.045, 0.04, 0.03], [x + 0.065, y, side * (z + 0.012)], { radius: 0.012 })
  // 握り部（丸みのあるバー）
  rod(ctx.body, PAINT, [x - 0.075, y, side * (z + 0.024)], [x + 0.06, y, side * (z + 0.024)], 0.0145, 0.0145, 12)
}

/** 側面の細い溝（パネルギャップ・レール）を面に沿って描く */
function sideSeam(ctx: Ctx, side: number, points: [number, number][], r = 0.0038): void {
  tube(
    ctx.body,
    BLACK,
    points.map(([x, y]) => [x, y, side * (sideZ(x, y) + 0.0026)] as Pt),
    r,
    16,
    5,
  )
}

function buildDoors(ctx: Ctx, side: number): void {
  // 前席ドアの合わせ目（前縁はアーチ後ろから斜めに上がる）
  sideSeam(ctx, side, [[0.9, 0.34], [0.92, 0.62], [0.9, 0.88], [0.84, 1.02]])
  sideSeam(ctx, side, [[0.03, 0.3], [0.03, 1.02]])
  sideSeam(ctx, side, [[0.03, 0.3], [0.45, 0.29], [0.88, 0.32]])
  // スライドドアの合わせ目（後端はタイヤハウスに沿って曲がる）
  sideSeam(ctx, side, [[-0.05, 0.3], [-0.05, 1.02]])
  sideSeam(ctx, side, [[-0.95, 1.02], [-0.95, 0.74], [-0.9, 0.52], [-0.8, 0.36]])
  sideSeam(ctx, side, [[-0.78, 0.3], [-0.4, 0.29], [-0.05, 0.3]])
  // ドア下部のプレスライン
  sideSeam(ctx, side, [[-0.92, 0.42], [-0.3, 0.4], [0.4, 0.4], [0.88, 0.44]], 0.0026)
  // ハンドル（B ピラーを挟んで近接する配置）
  buildHandle(ctx, side, 0.16)
  buildHandle(ctx, side, -0.18)
  // スライドドアレール: 凹んだ溝 + 奥の暗いレール + 上下の塗装の唇 + 丸い終端
  const railY = 0.8
  panel(
    ctx.body,
    BLACK,
    24,
    2,
    (u, v) => {
      const x = mix(-1.5, -0.93, u)
      const y = railY + mix(-0.017, 0.017, v)
      return [x, y, side * (sideZ(x, y) + 0.0015)]
    },
    side < 0,
  )
  tube(
    ctx.body,
    METAL,
    [
      [-1.485, railY, side * (sideZ(-1.485, railY) + 0.004)],
      [-1.2, railY, side * (sideZ(-1.2, railY) + 0.004)],
      [-0.95, railY, side * (sideZ(-0.95, railY) + 0.004)],
    ],
    0.0042,
    24,
    6,
  )
  for (const dy of [-0.021, 0.021]) {
    tube(
      ctx.body,
      PAINT,
      [
        [-1.5, railY + dy, side * (sideZ(-1.5, railY + dy) + 0.003)],
        [-1.2, railY + dy, side * (sideZ(-1.2, railY + dy) + 0.003)],
        [-0.93, railY + dy, side * (sideZ(-0.93, railY + dy) + 0.003)],
      ],
      0.005,
      24,
      6,
    )
  }
  ellipsoid(ctx.body, BLACK, [0.02, 0.018, 0.008], [-1.5, railY, side * (sideZ(-1.5, railY) + 0.003)], undefined, 14)
}

export function buildDetails(ctx: Ctx): void {
  buildGrille(ctx)
  for (const side of [-1, 1]) {
    buildMirror(ctx, side)
    buildDoors(ctx, side)
    // リアバンパーの細い赤色リフレクター（凹み付き）
    const rz = side * 0.52
    box(ctx.body, RESIN, [0.03, 0.055, 0.24], [rearX(0.36, rz) + 0.004, 0.36, rz], { radius: 0.015 })
    box(ctx.body, RED_DARK, [0.02, 0.034, 0.2], [rearX(0.36, rz) - 0.006, 0.36, rz], { radius: 0.01 })
    // フロントバンパーのパネル境界（フェンダーとの合わせ目）
    tube(
      ctx.body,
      BLACK,
      [
        [1.52, 0.92, side * (sideZ(1.52, 0.92) + 0.001)],
        [1.58, 0.66, side * (sideZ(1.58, 0.66) + 0.001)],
        [1.56, 0.4, side * (sideZ(1.56, 0.4) + 0.001)],
      ],
      0.003,
      20,
      6,
    )
  }
  // 給油口（左側リアクォーター）
  const fx = -1.34
  const fy = 0.94
  disc(ctx.body, PAINT, [fx, fy, -(sideZ(fx, fy) + 0.002)], [0, 0, -1], 0.074, 28)
  ring(ctx.body, BLACK, [fx, fy, -(sideZ(fx, fy) + 0.003)], [0, 0, -1], 0.074, 0.079, 28)

  // ルーフスポイラー（薄い張り出し + 下面）
  box(ctx.body, PAINT, [0.23, 0.03, 1.04], [-1.44, 1.7, 0], { radius: 0.013, rot: [0, 0, 0.055] })
  box(ctx.body, RESIN, [0.23, 0.018, 1.05], [-1.46, 1.685, 0], { radius: 0.009, rot: [0, 0, 0.055] })
  for (const side of [-1, 1]) {
    box(ctx.body, PAINT, [0.2, 0.07, 0.025], [-1.45, 1.665, side * 0.52], { radius: 0.01, rot: [0, 0, 0.1] })
  }
  // リアゲートのクロームガーニッシュとエンブレム
  tube(
    ctx.body,
    CHROME,
    [
      [rearX(1.055, -0.48) - 0.012, 1.055, -0.48],
      [rearX(1.055, 0) - 0.014, 1.055, 0],
      [rearX(1.055, 0.48) - 0.012, 1.055, 0.48],
    ],
    0.009,
    28,
    8,
  )
  ellipsoid(ctx.body, CHROME, [0.014, 0.036, 0.036], [rearX(0.99, 0) - 0.012, 0.99, 0], undefined, 20)
  // ゲートハンドル（凹みの中の握り）
  box(ctx.body, RESIN, [0.03, 0.035, 0.13], [rearX(0.735, 0) + 0.012, 0.735, 0], { radius: 0.012 })
  // ゲートの合わせ目（左右の縦線とバンパー上の横線）
  for (const side of [-1, 1]) {
    tube(
      ctx.body,
      BLACK,
      [0.52, 0.75, 0.95, 1.08].map((y) => [rearX(y, side * 0.565) - 0.002, y, side * 0.565] as Pt),
      0.003,
      20,
      6,
    )
  }
  tube(
    ctx.body,
    BLACK,
    [-0.56, -0.28, 0, 0.28, 0.56].map((z) => [rearX(0.52, z) - 0.002, 0.52, z] as Pt),
    0.003,
    28,
    6,
  )
  // ボンネットの合わせ目
  for (const side of [-1, 1]) {
    tube(
      ctx.body,
      BLACK,
      [0.95, 1.2, 1.45, 1.62].map((x) => [x, 0.0, 0] as Pt).map(([x], i) => {
        const z = side * (0.62 - 0.04 * i)
        return [x, 1.02 - 0.03 * i - 0.035, z] as Pt
      }),
      0.0028,
      24,
      6,
    )
  }

  // フロントワイパー（左右。カウル上に横向きに寝かせる）
  for (const [pivotZ, tipZ] of [[0.38, 0.02], [-0.3, -0.52]] as const) {
    const a = windshield(0.5 + pivotZ / 1.33, 0.025)
    const b = windshield(0.5 + tipZ / 1.33, 0.045)
    rod(ctx.body, BLACK, [a[0] + 0.018, a[1] + 0.008, a[2]], [b[0] + 0.022, b[1] + 0.01, b[2]], 0.006)
    const c = windshield(0.5 + (tipZ - 0.22) / 1.33, 0.055)
    rod(ctx.body, RESIN, [b[0] + 0.022, b[1] + 0.01, b[2]], [c[0] + 0.022, c[1] + 0.01, c[2]], 0.01, 0.01, 8)
  }
  // リアワイパー
  {
    const a = rearWindow(0.58, 0.05)
    const b = rearWindow(0.38, 0.1)
    rod(ctx.body, BLACK, [a[0] - 0.02, a[1], a[2]], [b[0] - 0.025, b[1], b[2]], 0.007)
    const c = rearWindow(0.2, 0.13)
    rod(ctx.body, RESIN, [b[0] - 0.025, b[1], b[2]], [c[0] - 0.025, c[1], c[2]], 0.011, 0.011, 8)
    ellipsoid(ctx.body, BLACK, [0.03, 0.035, 0.05], [a[0] - 0.015, a[1] - 0.01, a[2]], undefined, 14)
  }
  // ルーフアンテナ（後部中央寄りの細い鞭）
  rod(ctx.body, BLACK, [-1.08, 1.725, 0.18], [-1.2, 1.94, 0.18], 0.0045, 0.0022, 8)
  ellipsoid(ctx.body, RESIN, [0.035, 0.018, 0.03], [-1.075, 1.722, 0.18], undefined, 14)
  // マフラー（右側下部）
  rod(ctx.body, METAL, [-1.45, 0.17, 0.44], [-1.66, 0.17, 0.44], 0.032, 0.034, 16)
  disc(ctx.body, BLACK, [-1.665, 0.17, 0.44], [-1, 0, 0], 0.027, 16)
  // 牽引フックカバーの合わせ目（フロントバンパー右）
  ring(ctx.body, DARK_GRAY, [frontX(0.42, 0.62) + 0.004, 0.42, 0.62], [1, 0, 0.35], 0.032, 0.036, 20)
}
