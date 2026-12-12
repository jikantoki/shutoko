/**
 * 文字の看板（いつもカメラの方を向く板）を作る。
 * プレイヤー名や、IC・JCT の名前を空中に出すのに使う。
 */
import * as THREE from 'three'

export interface LabelStyle {
  /** 背景色 */
  bg: string
  /** 文字色 */
  fg: string
  /** 枠線の色（なしなら undefined） */
  border?: string
  /** 文字の大きさ（Canvas 上の px） */
  fontSize: number
  /** 看板の高さ（m）。幅は文字数に合わせて決まる */
  height: number
  /**
   * 指定すると、距離に関係なく画面上で同じ大きさにし、建物の向こうでも見えるようにする
   * （画面の高さに対する割合）
   */
  screenSize?: number
}

export const NAME_STYLE: LabelStyle = { bg: 'rgba(10, 14, 24, 0.75)', fg: '#ffffff', fontSize: 56, height: 0.7 }
/** 首都高の案内標識っぽい緑の看板（上空に実際に置いてある物のように、遠いほど小さく見える） */
export const SIGN_STYLE: LabelStyle = { bg: '#0d6b3f', fg: '#ffffff', border: '#ffffff', fontSize: 72, height: 14 }

const FONT = `"Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`

/**
 * 看板を作る。subText（プレイヤーの表示ID「@xxxxx」など）を渡すと、
 * 本体の文字の下に小さく薄い2行目として描く（本体の文字の大きさは変えない）。
 */
export function makeLabel(text: string, style: LabelStyle, subText?: string): THREE.Sprite {
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = `bold ${style.fontSize}px ${FONT}`
  const pad = style.fontSize * 0.6
  const textW = measure.measureText(text).width
  const subFont = Math.round(style.fontSize * 0.58)
  let subW = 0
  if (subText) {
    measure.font = `${subFont}px ${FONT}`
    subW = measure.measureText(subText).width
  }
  const w = Math.ceil(Math.max(textW, subW) + pad * 2)
  // 2行目の分だけ背を高くする（1行のときは従来どおり fontSize * 1.6）
  const h = Math.ceil(style.fontSize * 1.6 + (subText ? subFont * 1.25 : 0))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  const r = h * 0.22
  ctx.fillStyle = style.bg
  ctx.beginPath()
  ctx.roundRect(2, 2, w - 4, h - 4, r)
  ctx.fill()
  if (style.border) {
    ctx.strokeStyle = style.border
    ctx.lineWidth = style.fontSize * 0.07
    ctx.beginPath()
    ctx.roundRect(style.fontSize * 0.12, style.fontSize * 0.12, w - style.fontSize * 0.24, h - style.fontSize * 0.24, r * 0.7)
    ctx.stroke()
  }
  ctx.fillStyle = style.fg
  ctx.font = `bold ${style.fontSize}px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const mainY = subText ? style.fontSize * 0.84 : h / 2 + style.fontSize * 0.04
  ctx.fillText(text, w / 2, mainY)
  if (subText) {
    // 表示IDは名前より小さく・薄く（太字にしない）
    ctx.globalAlpha = 0.62
    ctx.font = `${subFont}px ${FONT}`
    ctx.fillText(subText, w / 2, mainY + style.fontSize * 0.72 + subFont * 0.5)
    ctx.globalAlpha = 1
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  const fixed = style.screenSize !== undefined
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    depthTest: !fixed,
    sizeAttenuation: !fixed,
    fog: false,
  })
  const sprite = new THREE.Sprite(mat)
  // 2行目がある分だけ背を高くし、本体の文字の見かけの大きさを1行のときとそろえる
  const sh = (fixed ? style.screenSize! : style.height) * (h / (style.fontSize * 1.6))
  sprite.scale.set((sh * w) / h, sh, 1)
  sprite.renderOrder = 20
  return sprite
}

export function disposeLabel(s: THREE.Sprite): void {
  s.material.map?.dispose()
  s.material.dispose()
}
