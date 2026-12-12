/**
 * 大型施設（ドン・キホーテ・イオン・イトーヨーカドー等の大型チェーン）の
 * 建物全体外装の対象を決める。
 *
 *   node tools/plateau/large-facilities.ts <shops.json> <building-names.json> \
 *     <建物タイルのフォルダ data/bldg> <出力 large.json>
 *
 * 店データ（shops.json）と建物名データの名前を系列パターンで判定し、
 * その点を含む（なければ20m以内で一番近い）PLATEAU 建物の足元ポリゴンに
 * 対応付ける。テナントとして小さな区画に入っている店まで建物全体を覆うと
 * 嘘になるため、足元面積 350m² 未満の建物は対象外。同じ建物を複数の系列が
 * 主張するもの（駅ビル内の複数テナント等）も、どちらか一方の外装にすると
 * 嘘になるため対象外にする。同じ系列の複数店舗が同じ建物にある場合は1棟にまとめる。
 *
 * 出力: { "buildings": [{ chain, name, h, poly: [x, z, ...] }] }
 * 描画は apps/client/src/game/world/LargeFacilities.ts（系列共有テクスチャ）。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [shopsPath, namesPath, bldgDir, outPath] = process.argv.slice(2)
if (!shopsPath || !namesPath || !bldgDir || !outPath) {
  console.error('使い方: node tools/plateau/large-facilities.ts <shops.json> <building-names.json> <data/bldg> <出力>')
  process.exit(1)
}

console.log(`大型施設の対象棟を決めます: ${shopsPath} + ${namesPath} → ${outPath}`)

/** 系列判定パターン（店名・建物名の先頭寄りで判定し、別物を拾わない） */
const CHAINS: [string, RegExp][] = [
  ['donki', /^(MEGA)?ドン[・･]?キホーテ/],
  ['aeon', /^イオン(モール|タウン|スタイル|フードスタイル|リカー)?($|[\s　店])/],
  ['yokado', /^イトーヨーカドー/],
  ['lalaport', /ららぽーと/],
  ['lalaterrace', /ららテラス/],
  ['ario', /^アリオ/],
  ['sevenpark', /セブンパーク/],
  ['costco', /^(コストコ|Costco)/i],
  ['ikea', /^IKEA($|[\s　])/i],
  ['nitori', /^ニトリ/],
  ['yodobashi', /^ヨドバシカメラ/],
  ['bic', /^(コジマ×)?ビックカメラ/],
  ['yamada', /^ヤマダデンキ/],
  ['edion', /^エディオン/],
  ['ks', /^ケーズデンキ/],
  ['nojima', /^ノジマ/],
  ['cainz', /^カインズ/],
  ['kohnan', /^コーナン/],
  ['vivahome', /ビバホーム/],
  ['shimachu', /^島忠(ホーム|ホームズ)/],
  ['dcm', /^DCM($|[\s　])/],
  ['takashimaya', /^高島屋($|[\s　店])/],
  ['mitsukoshi', /^三越($|[\s　店銀])/],
  ['daimaru', /^大丸($|[\s　店])/],
  ['matsuzakaya', /^松坂屋($|[\s　店])/],
  ['seibu', /西武百貨店/],
  ['tobu', /東武百貨店(?!総合)/],
  ['keio', /^京王百貨店/],
  ['odakyu', /^小田急(百貨店|ハルク)/],
  ['marui', /^(北千住)?マルイ($|[\s　店中])/],
  ['lumine', /^ルミネ/],
  ['atre', /^アトレ/],
  ['parco', /^(PARCO_ya|(渋谷|錦糸町|池袋|吉祥寺|調布|ひばりが丘)パルコ($|[\s　]))/],
]
const MIN_AREA = 350
/** 高層タワーの下層テナント等まで全体を覆わないための高さ上限 */
const MAX_HEIGHT = 70

interface Poly {
  pts: [number, number][]
  h: number
  area: number
}
const polys: Poly[] = []
for (const f of readdirSync(bldgDir)) {
  if (!f.endsWith('.bin')) continue
  const buf = readFileSync(join(bldgDir, f))
  const magic = buf.toString('latin1', 0, 4)
  if (magic !== 'BLD1' && magic !== 'BLU1') continue
  const head = magic === 'BLU1' ? 6 : 4
  const count = buf.readUInt32LE(4)
  let o = 8
  for (let b = 0; b < count; b++) {
    const n = buf.readUInt16LE(o)
    const h = buf.readUInt16LE(o + 2) / 10
    o += head
    const pts: [number, number][] = []
    for (let i = 0; i < n; i++) {
      pts.push([buf.readFloatLE(o), buf.readFloatLE(o + 4)])
      o += 8
    }
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const [x1, z1] = pts[i]
      const [x2, z2] = pts[(i + 1) % n]
      area2 += x1 * z2 - x2 * z1
    }
    polys.push({ pts, h, area: Math.abs(area2) / 2 })
  }
}
console.log(`建物 ${polys.length} 棟`)

// 50mグリッド
const CELL = 50
const grid = new Map<string, number[]>()
polys.forEach((p, i) => {
  const xs = p.pts.map((q) => q[0])
  const zs = p.pts.map((q) => q[1])
  for (let gx = Math.floor(Math.min(...xs) / CELL); gx <= Math.floor(Math.max(...xs) / CELL); gx++) {
    for (let gz = Math.floor(Math.min(...zs) / CELL); gz <= Math.floor(Math.max(...zs) / CELL); gz++) {
      const key = `${gx}_${gz}`
      let list = grid.get(key)
      if (!list) grid.set(key, (list = []))
      list.push(i)
    }
  }
})

function inside(x: number, z: number, pts: [number, number][]): boolean {
  let c = false
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i]
    const [x2, z2] = pts[(i + 1) % pts.length]
    if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) c = !c
  }
  return c
}
function distSeg(x: number, z: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const l2 = dx * dx + dz * dz
  const t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)) : 0
  return Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t))
}
function match(x: number, z: number): number {
  const cand = new Set<number>()
  for (let gx = Math.floor(x / CELL) - 1; gx <= Math.floor(x / CELL) + 1; gx++) {
    for (let gz = Math.floor(z / CELL) - 1; gz <= Math.floor(z / CELL) + 1; gz++) {
      for (const i of grid.get(`${gx}_${gz}`) ?? []) cand.add(i)
    }
  }
  let best = -1
  let bestD = Infinity
  let bestArea = -1
  for (const i of cand) {
    const p = polys[i]
    const d = inside(x, z, p.pts)
      ? 0
      : Math.min(...p.pts.map((a, j) => distSeg(x, z, a, p.pts[(j + 1) % p.pts.length])))
    if (d <= 20 && (d < bestD || (d === bestD && p.area > bestArea))) {
      best = i
      bestD = d
      bestArea = p.area
    }
  }
  return best
}

// 候補点（店＋建物名）
interface Cand { x: number; z: number; name: string }
const cands: Cand[] = []
const shops = (JSON.parse(readFileSync(shopsPath, 'utf8')) as { shops: Cand[] }).shops
cands.push(...shops)
try {
  const names = (JSON.parse(readFileSync(namesPath, 'utf8')) as {
    buildings: [number, number, number, string][]
  }).buildings
  for (const [x, z, , name] of names) cands.push({ x, z, name })
} catch {
  console.log('建物名データなし（店データのみで判定）')
}

// 建物ごとに主張する系列を集める
const claims = new Map<number, Map<string, string>>() // poly index -> chain -> name
let matched = 0
let small = 0
for (const c of cands) {
  const name = (c.name || '').trim()
  const hit = CHAINS.find(([, re]) => re.test(name))
  if (!hit) continue
  const pi = match(c.x, c.z)
  if (pi < 0) continue
  matched++
  if (polys[pi].area < MIN_AREA || polys[pi].h > MAX_HEIGHT) {
    small++
    continue
  }
  let m = claims.get(pi)
  if (!m) claims.set(pi, (m = new Map()))
  if (!m.has(hit[0])) m.set(hit[0], name)
}

/** 足元ポリゴンの簡略化（Douglas-Peucker。頂点数が多い建物の容量と描画を抑える） */
function simplify(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length <= 4) return pts
  const keep = new Array<boolean>(pts.length).fill(false)
  keep[0] = keep[pts.length - 1] = true
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let maxD = 0
    let maxI = -1
    for (let i = a + 1; i < b; i++) {
      const d = distSeg(pts[i][0], pts[i][1], pts[a], pts[b])
      if (d > maxD) {
        maxD = d
        maxI = i
      }
    }
    if (maxI > 0 && maxD > eps) {
      keep[maxI] = true
      stack.push([a, maxI], [maxI, b])
    }
  }
  const out = pts.filter((_, i) => keep[i])
  return out.length >= 3 ? out : pts
}

const buildings: { chain: string; name: string; h: number; poly: number[] }[] = []
const byChain = new Map<string, number>()
let mixed = 0
for (const [pi, m] of claims) {
  if (m.size > 1) {
    mixed++
    continue // 駅ビル等の複数系列テナントは全体を1系列で覆わない
  }
  const [[chain, name]] = [...m.entries()]
  const p = polys[pi]
  buildings.push({
    chain,
    name,
    h: Math.round(p.h * 10) / 10,
    poly: simplify(p.pts, 0.5).flatMap(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]),
  })
  byChain.set(chain, (byChain.get(chain) ?? 0) + 1)
}
buildings.sort((a, b) => a.chain.localeCompare(b.chain) || a.name.localeCompare(b.name))
writeFileSync(outPath, JSON.stringify({ buildings }))
console.log(`候補点の対応付け ${matched} 件、面積${MIN_AREA}m²未満/高さ${MAX_HEIGHT}m超で除外 ${small} 件、複数系列で除外 ${mixed} 棟`)
for (const [chain, n] of [...byChain.entries()].sort()) console.log(`  ${chain}: ${n} 棟`)
console.log(`合計 ${buildings.length} 棟 → ${outPath}`)
