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

export function makeLabel(text: string, style: LabelStyle): THREE.Sprite {
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = `bold ${style.fontSize}px ${FONT}`
  const pad = style.fontSize * 0.6
  const w = Math.ceil(measure.measureText(text).width + pad * 2)
  const h = Math.ceil(style.fontSize * 1.6)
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
  ctx.fillText(text, w / 2, h / 2 + style.fontSize * 0.04)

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
  const sh = fixed ? style.screenSize! : style.height
  sprite.scale.set((sh * w) / h, sh, 1)
  sprite.renderOrder = 20
  return sprite
}

export function disposeLabel(s: THREE.Sprite): void {
  s.material.map?.dispose()
  s.material.dispose()
}
