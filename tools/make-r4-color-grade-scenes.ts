/**
 * Muse45 色調の固定シーン合成画像（変更前／変更後）。
 *
 * 実画面の撮影ではない。同じ構図・同じリニア HDR 入力に対して
 * 変更前グレードと変更後グレードを CPU で適用し、横に並べた PNG を
 * 出力する。空のグラデーション、霧に溶けた遠景建物、案内標識、
 * 店看板、黒い自車の陰影段、アスファルト、灯具の芯を含む。
 *
 * 使い方: node tools/make-r4-color-grade-scenes.ts [出力先ディレクトリ]
 * 既定の出力先は work/r4-muse45/（Git 管理外を想定）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { displayRgb, type Rgb } from '../apps/client/src/game/rendering/colorGrade.ts'
import {
  PROBE_COLORS,
  PROBE_SCENES,
  legacyDisplayRgb,
  type ProbeScene,
} from './r4-color-grade-probes.ts'

const W = 640
const H = 360

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
const scale = (a: Rgb, s: number): Rgb => [a[0] * s, a[1] * s, a[2] * s]

/** 固定構図のリニア HDR 色（x: 0〜1、y: 0=上〜1=下） */
function sceneLinear(scene: ProbeScene, x: number, y: number): Rgb {
  const horizonY = 0.52
  // 空: 天頂 → 地平線
  if (y < horizonY) {
    const t = Math.pow(y / horizonY, 1.6)
    let sky = mix(scene.skyZenith, scene.skyHorizon, t)
    // 遠景建物（霧に溶けたシルエット。地平線付近の帯）
    const buildingTop = horizonY - 0.16 - 0.1 * Math.abs(Math.sin(x * 37.0))
    if (y > buildingTop && x > 0.04 && x < 0.96) {
      const fogMix = 0.82
      sky = mix(scale(scene.fog, 0.55), scene.fog, fogMix)
    }
    return sky
  }
  // 路面
  if (y > 0.78) {
    const lane = Math.abs(x - 0.5) < 0.008 || Math.abs(x - 0.18) < 0.006 || Math.abs(x - 0.82) < 0.006
    return lane ? scale(PROBE_COLORS.whiteSign.linear, 0.75) : PROBE_COLORS.asphalt.linear
  }
  // 案内標識（緑地＋白文字帯）
  if (x > 0.58 && x < 0.94 && y > 0.56 && y < 0.72) {
    const textBand =
      y > 0.6 && y < 0.635 && ((x * 40) % 1) < 0.62
        ? PROBE_COLORS.whiteSign.linear
        : y > 0.66 && y < 0.685 && ((x * 30) % 1) < 0.5
          ? PROBE_COLORS.whiteSign.linear
          : null
    return textBand ?? PROBE_COLORS.greenSign.linear
  }
  // 店看板
  if (x > 0.06 && x < 0.3 && y > 0.58 && y < 0.68) return PROBE_COLORS.shopSign.linear
  // 灯具の芯
  const lampDist = Math.hypot(x - 0.42, (y - 0.6) * 1.7)
  if (lampDist < 0.022) return PROBE_COLORS.lampCore.linear
  if (lampDist < 0.05) return mix(PROBE_COLORS.lampCore.linear, scene.fog, 0.75)
  // 黒い自車（陰 → 中間調 → 映り込みの段）
  if (x > 0.08 && x < 0.52 && y > 0.68 && y < 0.8) {
    const t = (x - 0.08) / 0.44
    if (t < 0.38) return mix(PROBE_COLORS.blackCarShade.linear, PROBE_COLORS.blackCarMid.linear, t / 0.38)
    if (t < 0.72) return mix(PROBE_COLORS.blackCarMid.linear, PROBE_COLORS.blackCarSpec.linear, (t - 0.38) / 0.34)
    return mix(PROBE_COLORS.blackCarSpec.linear, PROBE_COLORS.blackCarMid.linear, (t - 0.72) / 0.28)
  }
  // 中景の建物・遮音壁
  return mix(scale(scene.fog, 0.7), PROBE_COLORS.asphalt.linear, 0.35)
}

function renderPanel(scene: ProbeScene, after: boolean): Uint8Array {
  const px = new Uint8Array(W * H * 3)
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const linear = sceneLinear(scene, i / W, j / H)
      const display = after
        ? displayRgb(linear, scene.exposure, { night: scene.night, sunset: scene.sunset, fxLevel: 2 })
        : legacyDisplayRgb(linear, scene.exposure, scene.night, scene.sunset)
      const o = (j * W + i) * 3
      // PNG へ書く時点で表示範囲へ丸める（変更前の範囲外はここで潰れる）
      px[o] = Math.round(Math.min(1, Math.max(0, display[0])) * 255)
      px[o + 1] = Math.round(Math.min(1, Math.max(0, display[1])) * 255)
      px[o + 2] = Math.round(Math.min(1, Math.max(0, display[2])) * 255)
    }
  }
  return px
}

// ---- 最小 PNG エンコーダ（8bit RGB、フィルタなし） ----
const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()
function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3))
  for (let j = 0; j < height; j++) {
    raw[j * (1 + width * 3)] = 0
    raw.set(rgb.subarray(j * width * 3, (j + 1) * width * 3), j * (1 + width * 3) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function metrics(px: Uint8Array): { whiteClipPct: number; blackCrushPct: number } {
  let white = 0
  let black = 0
  const n = px.length / 3
  for (let i = 0; i < px.length; i += 3) {
    if (px[i] >= 254 && px[i + 1] >= 254 && px[i + 2] >= 254) white++
    if (px[i] <= 2 && px[i + 1] <= 2 && px[i + 2] <= 2) black++
  }
  return { whiteClipPct: (white / n) * 100, blackCrushPct: (black / n) * 100 }
}

const outDir = process.argv[2] ?? 'work/r4-muse45'
mkdirSync(outDir, { recursive: true })
for (const scene of PROBE_SCENES) {
  const before = renderPanel(scene, false)
  const after = renderPanel(scene, true)
  // 左=変更前、右=変更後、間に4pxの区切り
  const gap = 4
  const width = W * 2 + gap
  const combined = new Uint8Array(width * H * 3)
  for (let j = 0; j < H; j++) {
    combined.set(before.subarray(j * W * 3, (j + 1) * W * 3), j * width * 3)
    combined.set(after.subarray(j * W * 3, (j + 1) * W * 3), (j * width + W + gap) * 3)
  }
  const file = join(outDir, `color-grade-${scene.id}-before-after.png`)
  writeFileSync(file, encodePng(width, H, combined))
  const mb = metrics(before)
  const ma = metrics(after)
  console.log(
    `${scene.label} (${scene.id}): ${file} ` +
      `白飛び ${mb.whiteClipPct.toFixed(3)}% → ${ma.whiteClipPct.toFixed(3)}% / ` +
      `黒潰れ ${mb.blackCrushPct.toFixed(3)}% → ${ma.blackCrushPct.toFixed(3)}%`,
  )
}
