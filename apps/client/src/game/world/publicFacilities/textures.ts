/**
 * 公共施設の外壁素材アトラス（手続き生成、R4 Muse52）。
 *
 * ゲーム本体の建物はシェーダー生成（facade.glsl.ts）で画像を使わない。
 * このアトラスはプレビュー・付帯設備（props.ts）と素材拡大確認用に、
 * 共有1枚だけ生成する（建物ごとのCanvas生成はしない）。
 * 12素材 × BaseColor/Roughness/Normal相当の陰影を1枚に並べる。
 * 写真の転載はせず、目地・粒状・雨だれを乱数で描く独自生成。
 */
export const PUBLIC_TEXTURE_MATERIALS = [
  '吹付タイル', 'リシン吹付', 'モルタル塗装', 'コンクリート打ち放し',
  '淡ベージュ外装タイル', '灰白磁器質タイル', '白外装パネル', 'アイボリー塗装',
  '茶系タイル（警察署）', '波板・折板', '金属シャッター', 'すり/型板ガラス',
] as const

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 共有アトラスを1枚だけ作る（ブラウザ用。tile=1素材の辺px） */
export function createPublicMaterialAtlas(tile = 128): HTMLCanvasElement {
  const cols = 4
  const rows = Math.ceil(PUBLIC_TEXTURE_MATERIALS.length / cols)
  const canvas = document.createElement('canvas')
  canvas.width = cols * tile
  canvas.height = rows * tile
  const ctx = canvas.getContext('2d')!
  const bases = [
    '#c9c2b2', '#bfb8a6', '#c4beb0', '#b9b9b6', '#cfc3ab', '#d2d2ce',
    '#e2e2de', '#ddd6c2', '#a98f74', '#b7bcbe', '#aeb4b8', '#c3cfcc',
  ]
  PUBLIC_TEXTURE_MATERIALS.forEach((_, i) => {
    const x0 = (i % cols) * tile
    const y0 = Math.floor(i / cols) * tile
    const rand = rng(1234 + i * 7919)
    ctx.fillStyle = bases[i]
    ctx.fillRect(x0, y0, tile, tile)
    // 粒状（吹付・リシン・モルタルのざらつき）
    for (let p = 0; p < tile * 14; p++) {
      const v = 0.86 + rand() * 0.28
      ctx.fillStyle = `rgba(${Math.floor(90 * v)},${Math.floor(88 * v)},${Math.floor(80 * v)},0.16)`
      ctx.fillRect(x0 + rand() * tile, y0 + rand() * tile, 1.6, 1.6)
    }
    ctx.strokeStyle = 'rgba(70,68,62,0.45)'
    ctx.lineWidth = 1
    if (i === 4 || i === 5 || i === 8) {
      // 外装タイルの目地（横長タイルを千鳥に）
      for (let y = 0; y <= tile; y += tile / 8) {
        ctx.beginPath(); ctx.moveTo(x0, y0 + y); ctx.lineTo(x0 + tile, y0 + y); ctx.stroke()
      }
      for (let r = 0; r < 8; r++) {
        for (let x = (r % 2) * tile / 8; x <= tile; x += tile / 4) {
          ctx.beginPath(); ctx.moveTo(x0 + x, y0 + r * tile / 8)
          ctx.lineTo(x0 + x, y0 + (r + 1) * tile / 8); ctx.stroke()
        }
      }
    } else if (i === 3) {
      // 打ち放し: 型枠目地とPコン跡
      for (let x = 0; x <= tile; x += tile / 2) {
        ctx.beginPath(); ctx.moveTo(x0 + x, y0); ctx.lineTo(x0 + x, y0 + tile); ctx.stroke()
      }
      for (let y = 0; y <= tile; y += tile / 2) {
        ctx.beginPath(); ctx.moveTo(x0, y0 + y); ctx.lineTo(x0 + tile, y0 + y); ctx.stroke()
      }
      ctx.fillStyle = 'rgba(80,80,78,0.5)'
      for (const [cx, cy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        ctx.beginPath(); ctx.arc(x0 + cx * tile, y0 + cy * tile, 2.4, 0, Math.PI * 2); ctx.fill()
      }
    } else if (i === 6) {
      // 白パネルの目地
      for (let x = 0; x <= tile; x += tile / 3) {
        ctx.beginPath(); ctx.moveTo(x0 + x, y0); ctx.lineTo(x0 + x, y0 + tile); ctx.stroke()
      }
      ctx.beginPath(); ctx.moveTo(x0, y0 + tile / 2); ctx.lineTo(x0 + tile, y0 + tile / 2); ctx.stroke()
    } else if (i === 9) {
      // 波板・折板の縦リブ
      for (let x = 0; x < tile; x += 8) {
        ctx.fillStyle = 'rgba(255,255,255,0.18)'
        ctx.fillRect(x0 + x, y0, 3, tile)
        ctx.fillStyle = 'rgba(60,64,66,0.22)'
        ctx.fillRect(x0 + x + 5, y0, 2, tile)
      }
    } else if (i === 10) {
      // シャッターの横スラット
      for (let y = 0; y < tile; y += 10) {
        ctx.fillStyle = 'rgba(255,255,255,0.2)'
        ctx.fillRect(x0, y0 + y, tile, 3)
        ctx.fillStyle = 'rgba(60,64,66,0.3)'
        ctx.fillRect(x0, y0 + y + 7, tile, 2)
      }
    }
    // 雨だれ（上端から垂れる薄い筋。適度に）
    for (let sIdx = 0; sIdx < 5; sIdx++) {
      const sx = x0 + rand() * tile
      const len = tile * (0.25 + rand() * 0.55)
      const grad = ctx.createLinearGradient(0, y0, 0, y0 + len)
      grad.addColorStop(0, 'rgba(74,72,66,0.20)')
      grad.addColorStop(1, 'rgba(74,72,66,0)')
      ctx.fillStyle = grad
      ctx.fillRect(sx, y0, 2.2, len)
    }
  })
  return canvas
}
