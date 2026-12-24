/**
 * 画像の読み書きと比較（外部依存なし）。
 *
 * 1つの数字では合否を決めない。画素差・SSIM・色差・輪郭・明るさの分布・領域別の値を並べ、
 * 「動いて当然の部分」（同じ条件で続けて撮った2枚の差）を除いたうえで、人が見る候補を出す。
 */
import { deflateSync, inflateSync } from 'node:zlib'

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** 8bit・RGB/RGBA/グレー・インターレースなしのPNG（ブラウザの撮影はこの形）を RGB に直す */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('PNG ではありません')
  let at = 8
  let head = null
  const parts = []
  while (at < buf.length) {
    const len = buf.readUInt32BE(at)
    const type = buf.toString('latin1', at + 4, at + 8)
    const body = buf.subarray(at + 8, at + 8 + len)
    if (type === 'IHDR') head = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] }
    else if (type === 'IDAT') parts.push(body)
    else if (type === 'IEND') break
    at += len + 12
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[head?.color]
  if (!ch || head.depth !== 8 || head.interlace) throw new Error('対応していない形式のPNGです')
  const { width, height } = head
  const raw = inflateSync(Buffer.concat(parts))
  const stride = width * ch
  const cur = new Uint8Array(stride)
  const prev = new Uint8Array(stride)
  const data = new Uint8Array(width * height * 3)
  for (let y = 0, p = 0; y < height; y++) {
    const filter = raw[p++]
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0
      const b = prev[i]
      const c = i >= ch ? prev[i - ch] : 0
      let v = raw[p++]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const q = a + b - c
        const pa = Math.abs(q - a)
        const pb = Math.abs(q - b)
        const pc = Math.abs(q - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      cur[i] = v
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3
      const s = x * ch
      data[o] = cur[s]
      data[o + 1] = ch < 3 ? cur[s] : cur[s + 1]
      data[o + 2] = ch < 3 ? cur[s] : cur[s + 2]
    }
    prev.set(cur)
  }
  return { width, height, data }
}

const CRC = Int32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; return c })
const crc = (b) => { let c = -1; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }

export function encodePng({ width, height, data }) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1)
  const chunk = (type, body) => {
    const b = Buffer.alloc(body.length + 12)
    b.writeUInt32BE(body.length, 0)
    b.write(type, 4, 'latin1')
    body.copy(b, 8)
    b.writeUInt32BE(crc(b.subarray(4, 8 + body.length)), 8 + body.length)
    return b
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))])
}

export function luma({ width, height, data }) {
  const out = new Float32Array(width * height)
  for (let i = 0; i < out.length; i++) out[i] = 0.2126 * data[i * 3] + 0.7152 * data[i * 3 + 1] + 0.0722 * data[i * 3 + 2]
  return out
}

/** 明るさの分布。car は車体のおおよその位置（画面に対する割合） */
export function luminanceStats(img, car = null) {
  const l = luma(img)
  const { width: w, height: h } = img
  const hist = new Array(16).fill(0)
  let sum = 0
  let sq = 0
  let dark = 0
  let bright = 0
  for (const v of l) { hist[Math.min(15, v >> 4)]++; sum += v; sq += v * v; if (v < 8) dark++; if (v > 250) bright++ }
  const n = l.length
  const mean = sum / n
  const sd = Math.sqrt(Math.max(0, sq / n - mean * mean))
  const box = (x0, y0, x1, y1) => {
    let s = 0
    let c = 0
    let d = 0
    for (let y = Math.max(0, Math.floor(y0 * h)); y < Math.min(h, y1 * h); y++) for (let x = Math.max(0, Math.floor(x0 * w)); x < Math.min(w, x1 * w); x++) { const v = l[y * w + x]; s += v; c++; if (v < 10) d++ }
    return c ? { mean: s / c, dark: d / c } : null
  }
  return {
    mean, sd, darkRatio: dark / n, brightRatio: bright / n, histogram: hist.map((v) => v / n), blank: mean < 4 || sd < 1.5,
    top: box(0, 0, 1, 0.25), bottom: box(0, 0.7, 1, 1), car: car ? box(car.x - car.half, car.y - car.half, car.x + car.half, car.y + car.half) : null,
  }
}

/** 縮小（面積平均）。細かなちらつきを均してから色差・SSIM を見る */
export function shrink(img, f) {
  if (f <= 1) return img
  const w = Math.floor(img.width / f)
  const h = Math.floor(img.height / f)
  const out = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += img.data[((y * f + j) * img.width + x * f + i) * 3 + c]
    out[(y * w + x) * 3 + c] = s / (f * f)
  }
  return { width: w, height: h, data: out }
}

/** 8×8 の区画ごとの SSIM */
function ssimBlocks(la, lb, w, h) {
  const bw = Math.floor(w / 8)
  const bh = Math.floor(h / 8)
  const out = new Float32Array(bw * bh)
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let a = 0, b = 0, aa = 0, bb = 0, ab = 0
    for (let y = by * 8; y < by * 8 + 8; y++) for (let x = bx * 8; x < bx * 8 + 8; x++) {
      const p = la[y * w + x]
      const q = lb[y * w + x]
      a += p; b += q; aa += p * p; bb += q * q; ab += p * q
    }
    a /= 64; b /= 64
    const va = aa / 64 - a * a
    const vb = bb / 64 - b * b
    const cv = ab / 64 - a * b
    out[by * bw + bx] = ((2 * a * b + 6.5025) * (2 * cv + 58.5225)) / ((a * a + b * b + 6.5025) * (va + vb + 58.5225))
  }
  return { bw, bh, values: out }
}

const lin = Float32Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
function lab(d, i) {
  const r = lin[d[i]], g = lin[d[i + 1]], b = lin[d[i + 2]]
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505)
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

const deltaE = (a, b) => {
  const out = new Float32Array(a.width * a.height)
  for (let i = 0; i < out.length; i++) {
    const p = lab(a.data, i * 3)
    const q = lab(b.data, i * 3)
    out[i] = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
  }
  return out
}

/** 輪郭（ソーベル）の一致度。1 = 同じ輪郭 */
function edgeSimilarity(la, lb, w, h, skip) {
  const g = (l, i) => Math.abs(l[i + 1] - l[i - 1]) + Math.abs(l[i + w] - l[i - w])
  let both = 0
  let any = 0
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x
    if (skip[i]) continue
    const p = g(la, i)
    const q = g(lb, i)
    both += Math.min(p, q)
    any += Math.max(p, q)
  }
  return any > 0 ? both / any : 1
}

export const REGIONS = [['左上', 0, 0], ['中央上', 1, 0], ['右上', 2, 0], ['左中', 0, 1], ['中央', 1, 1], ['右中', 2, 1], ['左下', 0, 2], ['中央下', 1, 2], ['右下', 2, 2]]

/**
 * base と head を比べる。noise はそれぞれの「続けて撮った2枚目」（無くてもよい）。
 * 戻り値の diff は、除外した所を灰色、違う所を赤で示す確認用の画像。
 */
export function compareImages(base, head, { baseNoise = null, headNoise = null, threshold = 6 } = {}) {
  if (base.width !== head.width || base.height !== head.height) return { comparable: false, reason: `大きさが違う（${base.width}x${base.height} / ${head.width}x${head.height}）` }
  const f = Math.max(1, Math.round(base.width / 640))
  const a = shrink(base, f)
  const b = shrink(head, f)
  const { width: w, height: h } = a
  const skip = new Uint8Array(w * h)
  for (const [one, two] of [[a, baseNoise], [b, headNoise]]) {
    if (!two || two.width !== base.width) continue
    const n = deltaE(one, shrink(two, f))
    // 動く部分は周囲も少し広げて外す
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (n[y * w + x] > threshold * 0.6) for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if (x + i >= 0 && x + i < w && y + j >= 0 && y + j < h) skip[(y + j) * w + x + i] = 1
  }
  const de = deltaE(a, b)
  const la = luma(a)
  const lb = luma(b)
  const ss = ssimBlocks(la, lb, w, h)
  const cells = REGIONS.map(() => ({ used: 0, changed: 0, de: 0 }))
  let used = 0
  let changed = 0
  let sum = 0
  const diff = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    const o = i * 3
    const base1 = lb[i] * 0.35 + 90
    if (skip[i]) { diff[o] = diff[o + 1] = diff[o + 2] = base1 * 0.6; continue }
    const cell = cells[Math.min(2, Math.floor((y * 3) / h)) * 3 + Math.min(2, Math.floor((x * 3) / w))]
    used++
    cell.used++
    sum += de[i]
    cell.de += de[i]
    if (de[i] > threshold) {
      changed++
      cell.changed++
      const k = Math.min(1, de[i] / 40)
      diff[o] = 200 + 55 * k
      diff[o + 1] = 80 * (1 - k)
      diff[o + 2] = 60 * (1 - k)
    } else diff[o] = diff[o + 1] = diff[o + 2] = base1
  }
  let sv = 0
  let sn = 0
  for (let by = 0; by < ss.bh; by++) for (let bx = 0; bx < ss.bw; bx++) {
    let masked = 0
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) masked += skip[(by * 8 + y) * w + bx * 8 + x]
    if (masked < 32) { sv += ss.values[by * ss.bw + bx]; sn++ }
  }
  const sa = luminanceStats(a)
  const sb = luminanceStats(b)
  return {
    comparable: true, changedRatio: used ? changed / used : null, meanDeltaE: used ? sum / used : null, ssim: sn ? sv / sn : null,
    edgeSimilarity: edgeSimilarity(la, lb, w, h, skip), maskedRatio: 1 - used / (w * h),
    histogramDistance: sa.histogram.reduce((t, v, i) => t + Math.abs(v - sb.histogram[i]), 0) / 2,
    meanLuma: [sa.mean, sb.mean], darkRatio: [sa.darkRatio, sb.darkRatio], brightRatio: [sa.brightRatio, sb.brightRatio],
    regions: Object.fromEntries(REGIONS.map(([n], i) => [n, cells[i].used ? cells[i].changed / cells[i].used : null])),
    diff: { width: w, height: h, data: diff },
  }
}

/** 1枚だけで分かる異常の候補。断定はせず、見るべき画像として挙げる */
export function inspectShot(shot) {
  const out = []
  const s = shot.stats
  if (!s) return out
  if (shot.roadDrawn === false) out.push({ id: 'image-no-road', severity: 'WARN', kind: 'game', message: `${shot.id}: 走行中の道路の路面が描かれていない（未処理の道路統合 ${shot.integration ?? '不明'}件）`, shot: shot.id })
  const day = shot.hour > 7 && shot.hour < 16.5 && !(shot.tunnel > 0.05)
  const push = (id, severity, message) => out.push({ id, severity, kind: 'game', message: `${shot.id}: ${message}`, shot: shot.id })
  if (s.blank) push('image-blank', 'FAIL', '画面がほぼ単色')
  if (s.brightRatio > 0.25) push('image-overexposed', 'WARN', `白飛びが画面の${Math.round(s.brightRatio * 100)}%`)
  if (day && s.darkRatio > 0.3) push('image-crushed', 'WARN', `昼なのに黒つぶれが画面の${Math.round(s.darkRatio * 100)}%`)
  if (day && s.car && s.car.dark > 0.75) push('image-black-car', 'WARN', `昼なのに車体の${Math.round(s.car.dark * 100)}%が真っ黒`)
  if (day && s.top && s.top.mean < 25) push('image-dark-sky', 'WARN', '昼なのに画面上部（空）が暗い')
  return out
}
