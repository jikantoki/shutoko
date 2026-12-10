/**
 * ナンバープレートを Canvas に描いてテクスチャにする。
 */
import * as THREE from 'three'
import { formatPlateNumber, type Plate } from '@shutoko/shared'

const COLORS: Record<Plate['kind'], { bg: string; fg: string }> = {
  private: { bg: '#f3f3ec', fg: '#1d5a30' },
  commercial: { bg: '#1d5a30', fg: '#f3f3ec' },
  kei: { bg: '#f2cf34', fg: '#1a1a1a' },
  keiCommercial: { bg: '#1a1a1a', fg: '#f2cf34' },
}

const FONT = `"Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`

export function drawPlate(plate: Plate, canvas?: HTMLCanvasElement): HTMLCanvasElement {
  const c = canvas ?? document.createElement('canvas')
  c.width = 440
  c.height = 220
  const ctx = c.getContext('2d')!
  const illuminated = plate.kind === 'private' && plate.illuminated === true
  // 字光式: 地は少し透けた白、文字は濃い緑で発光させる（薄い緑だと読めないため）
  const { bg, fg } = illuminated ? { bg: '#eef6e9', fg: '#067a2e' } : COLORS[plate.kind]

  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(0, 0, 440, 220, 18)
  ctx.fill()
  ctx.strokeStyle = fg
  ctx.lineWidth = 5
  ctx.beginPath()
  ctx.roundRect(8, 8, 424, 204, 12)
  ctx.stroke()
  // ネジ
  ctx.fillStyle = '#9a9a96'
  for (const x of [70, 370]) {
    ctx.beginPath()
    ctx.arc(x, 40, 8, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.fillStyle = fg
  if (illuminated) {
    // 発光感: 明るい緑のグロー（shadow）を強く、文字は複数回重ね描きして濃くする
    ctx.shadowColor = '#00e65a'
    ctx.shadowBlur = 24
  }
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  const num = formatPlateNumber(plate.number)
  // 字光式はグローと文字を重ね描きして、濃く光って見えるようにする
  const passes = illuminated ? 3 : 1
  for (let i = 0; i < passes; i++) {
    // 上段：地名＋分類番号
    ctx.font = `bold 50px ${FONT}`
    ctx.fillText(`${plate.region} ${plate.classNo}`, 220, 50)
    // 下段左：ひらがな
    ctx.font = `bold 58px ${FONT}`
    ctx.fillText(plate.kana, 52, 148)
    // 下段：一連番号
    ctx.font = `bold 118px ${FONT}`
    ctx.save()
    ctx.translate(250, 150)
    ctx.scale(0.8, 1) // 横を少し詰めて本物っぽく
    ctx.fillText(num, 0, 0)
    ctx.restore()
  }
  return c
}

export function plateTexture(plate: Plate): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(drawPlate(plate))
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

/**
 * 字光式の発光: 白い地は光らせず、緑の文字のピクセルだけを明るくする。
 * 緑が赤・青より十分強いピクセル（文字とそのグロー）だけをマスクで拾う。
 */
export function addIlluminatedGlow(mat: THREE.MeshBasicMaterial, strength = 0.9): void {
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
      float glowMask = smoothstep(0.10, 0.42, diffuseColor.g - max(diffuseColor.r, diffuseColor.b));
      diffuseColor.rgb += glowMask * ${strength.toFixed(2)} * vec3(0.05, 1.0, 0.30);`,
    )
  }
}

/** プレートの板（車の前後に貼る）。少し光らせて夜でも読めるようにする */
export function createPlateMesh(tex: THREE.Texture, illuminated = false): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(0.44, 0.22)
  // 字光式でも地の白は通常の明るさのまま。光るのは文字だけ（addIlluminatedGlow）
  const b = illuminated ? 1.0 : 0.9
  const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(b, b, b) })
  if (illuminated) addIlluminatedGlow(mat)
  return new THREE.Mesh(geo, mat)
}
