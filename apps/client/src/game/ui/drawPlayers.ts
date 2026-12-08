/**
 * 地図（ミニマップ・全体地図）に、ほかのプレイヤーを「向きのある青い矢印＋名前」で描く。
 */
import type { OtherPlayer } from '../vehicles/RemotePlayers.ts'

/**
 * @param toXY ゲーム内の座標 → 画面の座標
 * @param angle 向き（heading）→ 画面での回転（ラジアン、0 = 上向き）
 */
export function drawOtherPlayers(
  ctx: CanvasRenderingContext2D,
  others: OtherPlayer[],
  dpr: number,
  toXY: (x: number, z: number) => [number, number],
  angle: (heading: number) => number,
  size = 1,
): void {
  const s = dpr * size
  ctx.font = `bold ${11 * s}px system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  for (const o of others) {
    const [u, v] = toXY(o.x, o.z)
    ctx.save()
    ctx.translate(u, v)
    ctx.rotate(angle(o.heading))
    ctx.fillStyle = '#4fb3ff'
    ctx.strokeStyle = '#0a2a4a'
    ctx.lineWidth = 1.5 * s
    ctx.beginPath()
    ctx.moveTo(0, -8 * s)
    ctx.lineTo(5.5 * s, 6 * s)
    ctx.lineTo(0, 3 * s)
    ctx.lineTo(-5.5 * s, 6 * s)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
    if (!o.name) continue
    ctx.lineWidth = 3 * s
    ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)'
    ctx.strokeText(o.name, u, v - 10 * s)
    ctx.fillStyle = '#bfe3ff'
    ctx.fillText(o.name, u, v - 10 * s)
  }
}
