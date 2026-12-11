/**
 * プロフィールカードを Canvas に直接描画して画像化する（ダウンロード・共有用）。
 * html-to-canvas 系の依存がないため、/profile のカードと同じレイアウトを
 * 1200×757px で描き直す。車の画像は CarPreview の snapshot を渡す。
 */
export interface ProfileCardData {
  playerName: string
  carLabel: string
  address: string
  firstPlay: string
  rankLabel: string
  band: 'gold' | 'blue'
  condition: string
  licenseNumber: string
  violations: number
  accidents: number
  odometerKm: number
  kind: string
  commission: string
}

const W = 1200
const H = 757
const INK = '#1c2430'
const LINE = '#8a94a6'
const SERIF = '"Hiragino Mincho ProN", "Yu Mincho", serif'

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function field(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string, value: string, valueSize = 30) {
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1.5
  roundRect(ctx, x, y, w, h, 10)
  ctx.stroke()
  ctx.fillStyle = INK
  ctx.font = `19px ${SERIF}`
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + 16, y + h / 2 + 1)
  ctx.font = `${valueSize}px ${SERIF}`
  ctx.fillText(value, x + 16 + ctx.measureText(label).width + 34, y + h / 2 + 1)
}

/** カード全体を描いた Canvas を返す。carImage がなければ写真欄は水色の地だけになる */
export function drawProfileCard(data: ProfileCardData, carImage: HTMLImageElement | null): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!

  // 地
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#fdfdf8')
  bg.addColorStop(1, '#f3f1e4')
  ctx.fillStyle = bg
  roundRect(ctx, 2, 2, W - 4, H - 4, 28)
  ctx.fill()
  ctx.strokeStyle = '#c9c4ae'
  ctx.lineWidth = 2
  ctx.stroke()

  const pad = 26
  // 氏名行
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1.5
  roundRect(ctx, pad, pad, W - pad * 2, 66, 10)
  ctx.stroke()
  ctx.fillStyle = INK
  ctx.textBaseline = 'middle'
  ctx.font = `19px ${SERIF}`
  ctx.fillText('氏 名', pad + 16, pad + 34)
  ctx.font = `bold 42px ${SERIF}`
  ctx.fillText(data.playerName.split('').join(' '), pad + 110, pad + 34)
  ctx.textAlign = 'right'
  ctx.font = `26px ${SERIF}`
  ctx.fillText(data.carLabel, W - pad - 16, pad + 34)
  const carW = ctx.measureText(data.carLabel).width
  ctx.font = `17px ${SERIF}`
  ctx.fillText('車種', W - pad - 26 - carW, pad + 34)
  ctx.textAlign = 'left'

  const fx = pad
  const fw = 826
  let y = pad + 66 + 14
  field(ctx, fx, y, fw, 54, '住 所', data.address, 29)
  y += 62
  field(ctx, fx, y, fw, 54, '初回プレイ日', data.firstPlay, 30)
  y += 62
  // 有効期限の帯
  const bandGrad = ctx.createLinearGradient(fx, y, fx + fw, y)
  if (data.band === 'gold') {
    bandGrad.addColorStop(0, '#c9a86a')
    bandGrad.addColorStop(1, '#e3cf9e')
  } else {
    bandGrad.addColorStop(0, '#7fa8c9')
    bandGrad.addColorStop(1, '#b8d2e8')
  }
  ctx.fillStyle = bandGrad
  roundRect(ctx, fx, y, fw, 58, 6)
  ctx.fill()
  ctx.fillStyle = INK
  ctx.font = `bold 38px ${SERIF}`
  ctx.fillText('サービス終了まで有効', fx + 16, y + 30)
  y += 66
  field(ctx, fx, y, fw, 54, '免許の条件等', data.condition, 29)
  y += 62
  // 優良スタンプ＋車種の大文字
  ctx.strokeStyle = INK
  ctx.lineWidth = 3.5
  roundRect(ctx, fx + 8, y + 12, 104, 52, 10)
  ctx.stroke()
  ctx.fillStyle = INK
  ctx.font = `bold 32px ${SERIF}`
  ctx.textAlign = 'center'
  ctx.fillText(data.rankLabel.split('').join(' '), fx + 60, y + 39)
  ctx.textAlign = 'left'
  ctx.font = `bold 58px ${SERIF}`
  ctx.fillText(data.carLabel.split('').join(' '), fx + 150, y + 40)
  y += 84
  const grouped = data.licenseNumber.replace(/(\d{4})(?=\d)/g, '$1 ')
  field(ctx, fx, y, fw, 58, '番 号', `第 ${grouped} 号`, 36)
  y += 68
  // 左下の履歴
  const hist: [string, string][] = [
    ['初回', data.firstPlay],
    ['違反', `${data.violations}件・事故${data.accidents}件`],
    ['走行', `${data.odometerKm.toLocaleString()} km`],
  ]
  hist.forEach(([label, value], i) => {
    const hy = y + i * 40
    ctx.strokeStyle = LINE
    ctx.lineWidth = 1.5
    roundRect(ctx, fx, hy, 74, 34, 6)
    ctx.stroke()
    ctx.fillStyle = INK
    ctx.font = `19px ${SERIF}`
    ctx.textAlign = 'center'
    ctx.fillText(label, fx + 37, hy + 18)
    ctx.textAlign = 'left'
    ctx.font = `23px ${SERIF}`
    ctx.fillText(value, fx + 88, hy + 18)
  })
  // 免許の種類表
  const rows = [
    ['大型', '中型', '一一', '大特', '大自二', '普自二'],
    ['小特', '原付', '大二', '中二', '普二', '牽引'],
  ]
  const tx = fx + 452
  const cw = 62
  const ch = 52
  rows.forEach((row, r) => {
    row.forEach((k, c) => {
      const cx = tx + c * cw
      const cy = y + r * ch
      if (k === data.kind) {
        ctx.fillStyle = 'rgba(240, 162, 58, 0.3)'
        ctx.fillRect(cx, cy, cw, ch)
      }
      ctx.strokeStyle = LINE
      ctx.lineWidth = 1.5
      ctx.strokeRect(cx, cy, cw, ch)
      ctx.fillStyle = k === data.kind ? INK : '#9aa3b2'
      ctx.font = `${k === data.kind ? 'bold ' : ''}19px ${SERIF}`
      ctx.textAlign = 'center'
      ctx.fillText(k, cx + cw / 2, cy + ch / 2 + 1)
      ctx.textAlign = 'left'
    })
  })

  // 右側: 縦書きタイトル＋写真（車）＋公安委員会
  const px = fx + fw + 22
  const pw = W - pad - px
  ctx.fillStyle = '#1d5fa8'
  ctx.font = `bold 30px ${SERIF}`
  ctx.textAlign = 'center'
  '運転免許証'.split('').forEach((ch2, i) => ctx.fillText(ch2, px + 20, pad + 66 + 50 + i * 46))
  ctx.textAlign = 'left'
  const photoX = px + 48
  const photoW = pw - 48
  const photoY = pad + 66 + 14
  const photoH = Math.round(photoW * 1.28)
  const photoGrad = ctx.createLinearGradient(0, photoY, 0, photoY + photoH)
  photoGrad.addColorStop(0, '#cfe4f2')
  photoGrad.addColorStop(1, '#a9c8de')
  ctx.fillStyle = photoGrad
  roundRect(ctx, photoX, photoY, photoW, photoH, 6)
  ctx.fill()
  if (carImage) {
    // 写真枠いっぱいに cover で切り取る
    const scale = Math.max(photoW / carImage.width, photoH / carImage.height)
    const dw = carImage.width * scale
    const dh = carImage.height * scale
    ctx.save()
    roundRect(ctx, photoX, photoY, photoW, photoH, 6)
    ctx.clip()
    ctx.drawImage(carImage, photoX + (photoW - dw) / 2, photoY + (photoH - dh) / 2, dw, dh)
    ctx.restore()
  }
  ctx.fillStyle = '#b03a2e'
  ctx.textAlign = 'center'
  ctx.font = `24px ${SERIF}`
  ctx.fillText('○ ○ ○ ○ ○', px + pw / 2, photoY + photoH + 52)
  ctx.font = `27px ${SERIF}`
  ctx.fillText(data.commission, px + pw / 2, photoY + photoH + 92)
  ctx.textAlign = 'left'

  return canvas
}
