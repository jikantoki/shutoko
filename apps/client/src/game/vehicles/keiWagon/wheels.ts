/**
 * kei-wagon 詳細モデル専用のタイヤ形状。
 * ホイールの絵（スポーク・リム・ディスク／ドラム）は既存の共通テクスチャをそのまま使うので、
 * 扁平率・素材・色の交換機能は壊れない。ここではタイヤ自体にサイドウォールの膨らみ、
 * ショルダーの丸み、トレッドの溝を持たせ、円盤に貼っただけの見た目を避ける。
 * スポーク面はサイドウォールより少し奥に置き、奥のディスク面との間に
 * 既存のブレーキキャリパー（ボディ側）が入る奥行きを保つ。
 */
import * as THREE from 'three'

const SEG = 60

/** タイヤ断面（半径, 幅方向位置）。左のビードから右のビードへ */
function tireProfile(radius: number, width: number): [number, number][] {
  const hw = width / 2
  const pts: [number, number][] = [
    [0.62, -0.8],
    [0.72, -0.92],
    [0.83, -1.0],
    [0.92, -0.97],
    [0.975, -0.82],
    [0.998, -0.58],
    [1.0, -0.34],
    [0.992, -0.16],
    [1.0, 0],
    [0.992, 0.16],
    [1.0, 0.34],
    [0.998, 0.58],
    [0.975, 0.82],
    [0.92, 0.97],
    [0.83, 1.0],
    [0.72, 0.92],
    [0.62, 0.8],
  ]
  return pts.map(([r, z]) => [r * radius, z * hw])
}

export function buildKeiWagonWheel(radius: number, width: number, rearDrum = false): THREE.BufferGeometry {
  const pos: number[] = []
  const uv: number[] = []
  const col: number[] = []
  const idx: number[] = []
  const push = (x: number, y: number, z: number, u: number, v: number, c: number) => {
    pos.push(x, y, z)
    uv.push(u, v)
    col.push(c, c, c)
    return pos.length / 3 - 1
  }
  // タイヤ本体（回転体）。UV はテクスチャ左の絵の半径方向に対応させる
  const profile = tireProfile(radius, width)
  const rows: number[][] = []
  for (let i = 0; i <= SEG; i++) {
    const a = (i / SEG) * Math.PI * 2
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    rows.push(
      profile.map(([r, z]) => {
        const f = r / radius
        const tread = f > 0.985
        return push(ca * r, sa * r, z, tread ? 0.32 : 1 / 6 + (ca * f) / 6, tread ? 0.5 : 0.5 + sa * f * 0.5, tread ? 0.55 : 1)
      }),
    )
  }
  for (let i = 0; i < SEG; i++) {
    for (let j = 0; j + 1 < profile.length; j++) {
      const a = rows[i][j]
      const b = rows[i + 1][j]
      const c = rows[i][j + 1]
      const d = rows[i + 1][j + 1]
      idx.push(a, b, c, b, d, c)
    }
  }
  // スポーク面と奥の面（ブレーキディスク／ドラム）。既存 buildWheel と同じ UV 配置
  const recess = width * 0.27
  const faceZ = width / 2 - 0.006
  for (const [half, u0, shade] of [
    [faceZ, 1 / 6, 0.66],
    [faceZ - recess, rearDrum ? 5 / 6 : 1 / 2, 0.5],
  ] as const) {
    for (const side of [1, -1]) {
      const z = side * half
      const center = push(0, 0, z, u0, 0.5, shade)
      const ringIdx: number[] = []
      for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2
        const px = Math.cos(a)
        const py = Math.sin(a)
        ringIdx.push(push(px * radius * 0.985, py * radius * 0.985, z, u0 + px / 6, 0.5 + py * 0.5, shade))
      }
      for (let i = 0; i < SEG; i++) {
        if (side > 0) idx.push(center, ringIdx[i], ringIdx[i + 1])
        else idx.push(center, ringIdx[i + 1], ringIdx[i])
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}
