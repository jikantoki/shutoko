/**
 * 地図（ミニマップ・全体地図）に、ほかのプレイヤーを「向きのある青い矢印＋名前」で描く。
 * 名前の下には表示IDを「@xxxxx」と小さく薄く出す。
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
    // 表示IDがあるときは名前を1行分上へずらし、下に小さく薄く @xxxxx を出す
    const nameY = v - (o.userId ? 21 : 10) * s
    ctx.font = `bold ${11 * s}px system-ui, sans-serif`
    ctx.strokeText(o.name, u, nameY)
    ctx.fillStyle = '#bfe3ff'
    ctx.fillText(o.name, u, nameY)
    if (o.userId) {
      // 長い表示IDで地図が埋まらないよう24文字で切る（全文は一覧・チャットで見える）
      const sub = `@${o.userId.length > 24 ? `${o.userId.slice(0, 23)}…` : o.userId}`
      ctx.font = `${8.5 * s}px system-ui, sans-serif`
      ctx.lineWidth = 2.5 * s
      ctx.strokeText(sub, u, v - 10 * s)
      ctx.fillStyle = 'rgba(191, 227, 255, 0.62)'
      ctx.fillText(sub, u, v - 10 * s)
    }
  }
}
