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

/**
 * プレートを描く。twoWheel（バイク・原付）は実物どおり
 * 上段「分類番号 地名 ひらがな」・下段「一連指定番号」の並びにする
 * （4輪は上段「地名 分類番号」・下段左「ひらがな」＋一連指定番号）。
 * 左上の自賠責ステッカーは描かない
 */
export function drawPlate(plate: Plate, canvas?: HTMLCanvasElement, twoWheel = false): HTMLCanvasElement {
  const c = canvas ?? document.createElement('canvas')
  c.width = 440
  c.height = 220
  const ctx = c.getContext('2d')!
  const illuminated = plate.kind === 'private' && plate.illuminated === true
  // 字光式: 地は普通の白、文字は鮮やかな緑（光らせるのは 3D 側。文字の色だけを拾えるよう、普通の緑ナンバーより鮮やかにしてある）
  const { bg, fg } = illuminated ? { bg: '#f3f3ec', fg: '#0a9a3c' } : COLORS[plate.kind]

  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(0, 0, 440, 220, 18)
  ctx.fill()
  ctx.strokeStyle = fg
  ctx.lineWidth = 5
  ctx.beginPath()
  ctx.roundRect(8, 8, 424, 204, 12)
  ctx.stroke()
  // ネジ（2輪は上段の文字が横に広がるので、文字と重ならないよう外側に置く）
  ctx.fillStyle = '#9a9a96'
  for (const x of twoWheel ? [40, 400] : [70, 370]) {
    ctx.beginPath()
    ctx.arc(x, 40, 8, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.fillStyle = fg
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  const num = formatPlateNumber(plate.number)
  if (twoWheel) {
    // 上段：分類番号＋地名＋ひらがな。分類番号が580のような3桁で地名が4文字でも
    // 枠とネジの内側（54〜386）に収まるよう、実測幅で文字を縮める
    const upper = `${plate.classNo} ${plate.region} ${plate.kana}`
    let size = 56
    ctx.font = `bold ${size}px ${FONT}`
    const w = ctx.measureText(upper).width
    if (w > 332) {
      size = Math.max(30, Math.floor((size * 332) / w))
      ctx.font = `bold ${size}px ${FONT}`
    }
    ctx.fillText(upper, 220, 50)
  } else {
    // 上段：地名＋分類番号
    ctx.font = `bold 50px ${FONT}`
    ctx.fillText(`${plate.region} ${plate.classNo}`, 220, 50)
    // 下段左：ひらがな
    ctx.font = `bold 58px ${FONT}`
    ctx.fillText(plate.kana, 52, 148)
  }
  // 下段：一連番号（2輪は中央、4輪はひらがなの分だけ右寄り）
  ctx.font = `bold 118px ${FONT}`
  ctx.save()
  ctx.translate(twoWheel ? 220 : 250, 150)
  ctx.scale(0.8, 1) // 横を少し詰めて本物っぽく
  ctx.fillText(num, 0, 0)
  ctx.restore()
  return c
}

export function plateTexture(plate: Plate, twoWheel = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(drawPlate(plate, undefined, twoWheel))
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

/** 字光式の光り具合（夜 1・昼 0。Game が毎フレーム setPlateNight で入れる。全部のナンバーで共有） */
const plateGlow = { value: 0 }

/** 夜の度合い（0〜1）に合わせて字光式の文字の光り具合を変える */
export function setPlateNight(night: number): void {
  plateGlow.value = Math.max(0, Math.min(1, (night - 0.15) / 0.5))
}

/**
 * 字光式の発光: 文字だけが内側から黄緑に光る（地の白・ネジ・普通の緑ナンバーの文字は光らせない）。
 * 字光式の文字は普通の緑ナンバーの文字より鮮やかな緑で描いてあるので、
 * 「緑が赤・青よりかなり強い」ピクセルだけをマスクで拾える。夜は明るく（少しにじむ程度）、昼はほとんど光らない
 */
export function addIlluminatedGlow(mat: THREE.MeshBasicMaterial, litExpr = '1.0'): void {
  // three.js 既定のキャッシュキーは onBeforeCompile の文字列で、圧縮後の形や
  // 閉じ込めた litExpr の違いに頼ることになる。プレート専用のキーで明示する
  mat.customProgramCacheKey = () => `plate-glow:${litExpr}`
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.plateGlow = plateGlow
    shader.fragmentShader = 'uniform float plateGlow;\n' + shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
      // plateLit = 字光式のナンバーか（1/0）。字光式の文字は内側から黄緑に光り、
      // 地は光らない（夜はナンバー灯で照らした普通のナンバーより暗い灰色に見える）
      float plateLit = ${litExpr};
      float glowMask = plateLit * smoothstep(0.12, 0.22, diffuseColor.g - max(diffuseColor.r, diffuseColor.b));
      vec3 litText = vec3(0.3, 1.1, 0.15);
      diffuseColor.rgb *= 1.0 - plateLit * (1.0 - glowMask) * 0.8 * plateGlow;
      diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, litText, 0.15 + 0.85 * plateGlow), glowMask);`,
    )
  }
}

/** プレートの板（車の前後に貼る）。少し光らせて夜でも読めるようにする */
export function createPlateMesh(tex: THREE.Texture, illuminated = false): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(0.44, 0.22)
  // 字光式は光るのは文字だけで、夜は地が暗く見える（addIlluminatedGlow）
  const b = 0.9
  const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(b, b, b) })
  if (illuminated) addIlluminatedGlow(mat)
  else mat.customProgramCacheKey = () => 'plate-plain'
  return new THREE.Mesh(geo, mat)
}
