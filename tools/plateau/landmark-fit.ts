/**
 * ランドマーク（landmarkRegistry.ts）を実際の建物の形と道路に合わせる。
 *
 *   node tools/plateau/landmark-fit.ts <apps/client/public/data> <出力 landmarkFit.ts>
 *
 * 登録簿の座標は概ねの位置で、向きのない直方体をそのまま置くと道路や隣の街区にはみ出す。
 * そこで登録名を建物名・施設・駅・店のデータと照合して位置を決め直し、次のどれかにする。
 *   1. 建物（汎用型）: その場所の PLATEAU の足元の形をそのまま使う（1つの建物に2つの名前は付けない）。
 *      車道に 1m より深くかかる分は道路に沿って切る。切ると 25% より多く減る建物（道路をまたぐ駅ビル等）は、
 *      ランドマークにせず PLATEAU の建物のまま残す
 *   2. PLATEAU に建物がない所（霞が関など）・神社・競技場・専用の形: 車道にもほかのランドマークにも
 *      かからない位置・向き・大きさを、元の位置に近く、元の大きさに近い順に探す
 *   3. 場所を確かめられないもの・入る場所がないもの: 出さない（null）
 * 大型施設の外装（facilities/large.json）のうち車道に深くかかるものも、同じ方法で切る（LARGE_FIT）。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lonLatToLocal } from '../../packages/shared/src/geo.ts'
import { RoadNetwork, type Edge } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'
import { LANDMARKS } from '../../apps/client/src/game/world/landmarkRegistry.ts'

const [dataDir, outPath] = process.argv.slice(2)
if (!dataDir || !outPath) {
  console.error('使い方: node tools/plateau/landmark-fit.ts <public/data> <出力 landmarkFit.ts>')
  process.exit(1)
}

/**
 * 登録名がデータの名前と違う・登録座標が別の場所を指しているものの、正しい探し方。
 * 文字列 = データ側の名前、[x, z] = ゲーム内座標、{ lat, lon } = 緯度経度、null = 出さない
 */
const ALIASES: Record<string, string | [number, number] | { lat: number; lon: number } | null> = {
  中野駅: { lat: 35.7057, lon: 139.6657 },
  サンシャイン60: { lat: 35.7293, lon: 139.7178 },
  東京ミッドタウン: 'ミッドタウンタワー',
  丸ビル: '丸の内ビルディング',
  恵比寿ガーデンプレイスタワー: { lat: 35.6422, lon: 139.7133 },
  フジテレビ本社: [1145.3, 5804.4],
  ホテルオークラ: { lat: 35.6671, lon: 139.7442 },
  高輪プリンスホテル: 'グランドプリンスホテル新高輪',
  渋谷109: 'Shibuya 109',
  代官山蔦屋書店: '蔦屋書店2',
  玉川高島屋: '玉川高島屋S・C本館',
  二子玉川ライズ: '二子玉川ライズ・タワーオフィス',
  新宿伊勢丹: { lat: 35.69178, lon: 139.70468 },
  紀伊國屋書店新宿本店: '紀伊國屋書店',
  三越日本橋本店: '三越劇場',
  銀座三越: '三越銀座店',
  高島屋日本橋店: '日本橋高島屋',
  池袋パルコ: [-4537.7, -5697],
  ビックカメラ池袋本店: [-4489.2, -5792],
  ジュンク堂書店池袋本店: [-4545.2, -5256.8],
  日本銀行本店: { lat: 35.6863, lon: 139.7712 },
  朝日新聞東京本社: '朝日新聞東京本社 本館',
  東急百貨店渋谷本店: null, // 2023年に閉店・解体
  出光美術館: null, // ビルの中の美術館で、場所をデータで確かめられない
  羽田空港第1ターミナル: '羽田空港第1ターミナル駅',
  羽田空港第2ターミナル: '羽田空港第2ターミナル駅',
  雑司が谷鬼子母神: [-4448.6, -4727.8],
  神楽坂毘沙門天善國寺: '善國寺',
  佃島住吉神社: { lat: 35.6689, lon: 139.7831 },
  深川不動堂: { lat: 35.6728, lon: 139.7985 },
  新井薬師: '新井薬師 梅照院',
  浅草寺: '金龍山 浅草寺',
  静嘉堂文庫美術館: '静嘉堂美術館',
  青山学院大学青山キャンパス: '青山学院大学',
  駒澤大学駒沢キャンパス: '駒澤大学 駒澤校舎',
  東京農業大学世田谷キャンパス: '東京農業大学',
  東京都市大学世田谷キャンパス: [-10027.2, 9031.2],
  大東文化大学板橋キャンパス: '大東文化大学',
  帝京大学板橋キャンパス: '帝京大学',
  東京芸術大学上野キャンパス: [831.8, -4368.3],
  東京大学駒場キャンパス: { lat: 35.6602, lon: 139.6847 },
  上智大学四ツ谷キャンパス: '上智大学（文学部）',
  順天堂大学本郷キャンパス: '順天堂大学A棟',
  日本大学理工学部: '日本大学理工学部駿河台校舎タワー・スコラ',
  駒沢オリンピック公園: '駒沢オリンピック公園総合運動場陸上競技場',
  舎人公園: '舎人公園陸上競技場',
  国立競技場: { lat: 35.6779, lon: 139.7145 }, // 同名の地下鉄駅ではなく競技場
  中央合同庁舎第5号館: '中央合同庁舎第5号館 本館',
  中央合同庁舎第6号館: '中央合同庁舎第6号館A棟',
  東京駅: { lat: 35.6812, lon: 139.766 }, // 丸の内駅舎（データの「東京駅」は八重洲側）
  東京都庁: { lat: 35.68963, lon: 139.69171 },
  '皇居（伏見櫓）': '伏見櫓',
}

const t0 = Date.now()
const net = new RoadNetwork(readNetworkFile(join(dataDir, 'road/network.bin')))
const json = (p: string) => JSON.parse(readFileSync(join(dataDir, p), 'utf8'))

// ---- 道路（トンネルと施設内の道を除く）の車道 ----
const CELL = 40
const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
const roadGrid = new Map<number, [Edge, number][]>()
for (const e of net.edges) {
  if (e.tunnel || e.kind === 'service') continue
  const p = e.width / 2 + 3
  for (let i = 0; i < e.pointCount - 1; i++) {
    const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - p) / CELL), x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + p) / CELL)
    const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - p) / CELL), z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + p) / CELL)
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const k = key(gx, gz)
        let l = roadGrid.get(k)
        if (!l) roadGrid.set(k, (l = []))
        l.push([e, i])
      }
    }
  }
}
interface Hit { depth: number; dx: number; dz: number; px: number; pz: number; hw: number }
/** 点が車道の端からどれだけ内側か（車道の外なら null） */
function roadHit(x: number, z: number): Hit | null {
  let best: Hit | null = null
  for (const [e, i] of roadGrid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
    const vx = e.xs[i + 1] - e.xs[i], vz = e.zs[i + 1] - e.zs[i]
    const l = Math.hypot(vx, vz)
    if (l < 1e-3) continue
    const t = Math.max(0, Math.min(1, ((x - e.xs[i]) * vx + (z - e.zs[i]) * vz) / (l * l)))
    const px = e.xs[i] + vx * t, pz = e.zs[i] + vz * t
    const depth = e.width / 2 - Math.hypot(x - px, z - pz)
    if (depth > (best?.depth ?? 0)) best = { depth, dx: vx / l, dz: vz / l, px, pz, hw: e.width / 2 }
  }
  return best
}
/** 近くの道路の向き（ラジアン。なければ null） */
function roadAngle(x: number, z: number): number | null {
  let best = Infinity
  let ang: number | null = null
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (const [e, i] of roadGrid.get(key(Math.floor(x / CELL) + dx, Math.floor(z / CELL) + dz)) ?? []) {
        const d = Math.hypot((e.xs[i] + e.xs[i + 1]) / 2 - x, (e.zs[i] + e.zs[i + 1]) / 2 - z) - e.width
        if (d < best) {
          best = d
          ang = Math.atan2(e.zs[i + 1] - e.zs[i], e.xs[i + 1] - e.xs[i])
        }
      }
    }
  }
  return ang
}

// ---- 多角形（[x, z, x, z, ...]） ----
type Poly = number[]
function inside(x: number, z: number, p: Poly): boolean {
  let c = false
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c
  }
  return c
}
const area = (p: Poly) => {
  let a = 0
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1]
  return Math.abs(a) / 2
}
function centroid(p: Poly): [number, number] {
  let a = 0, cx = 0, cz = 0
  const ox = p[0], oz = p[1]
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const c = (p[j] - ox) * (p[i + 1] - oz) - (p[i] - ox) * (p[j + 1] - oz)
    a += c
    cx += (p[j] + p[i] - 2 * ox) * c
    cz += (p[j + 1] + p[i + 1] - 2 * oz) * c
  }
  return Math.abs(a) < 1e-6 ? [ox, oz] : [ox + cx / (3 * a), oz + cz / (3 * a)]
}
function polyDist(x: number, z: number, p: Poly): number {
  if (inside(x, z, p)) return 0
  let m = Infinity
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const vx = p[i] - p[j], vz = p[i + 1] - p[j + 1]
    const t = Math.max(0, Math.min(1, ((x - p[j]) * vx + (z - p[j + 1]) * vz) / (vx * vx + vz * vz || 1)))
    m = Math.min(m, Math.hypot(x - p[j] - vx * t, z - p[j + 1] - vz * t))
  }
  return m
}
/** 多角形の中と縁の、車道に一番深くかかる点 */
function worstHit(p: Poly): Hit | null {
  let best: Hit | null = null
  const test = (x: number, z: number) => {
    const h = roadHit(x, z)
    if (h && h.depth > (best?.depth ?? 0)) best = h
  }
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1])
    const n = Math.max(1, Math.ceil(Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1])))
    for (let k = 0; k < n; k++) test(p[j] + ((p[i] - p[j]) * k) / n, p[j + 1] + ((p[i + 1] - p[j + 1]) * k) / n)
  }
  for (let x = x0; x <= x1; x += 1.5) for (let z = z0; z <= z1; z += 1.5) if (inside(x, z, p)) test(x, z)
  return best
}
/** (px, pz) を通り法線 (nx, nz) の線の、法線の側だけを残す */
function halfPlane(p: Poly, px: number, pz: number, nx: number, nz: number): Poly {
  const out: Poly = []
  const s = (i: number) => (p[i] - px) * nx + (p[i + 1] - pz) * nz
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const a = s(j), b = s(i)
    if (a >= 0 !== b >= 0) {
      const t = a / (a - b)
      out.push(p[j] + (p[i] - p[j]) * t, p[j + 1] + (p[i + 1] - p[j + 1]) * t)
    }
    if (b >= 0) out.push(p[i], p[i + 1])
  }
  return out
}
/** ほぼ同じ点・一直線上の点を除く */
function tidy(p: Poly): Poly {
  let q = p
  for (let again = true; again && q.length > 6; ) {
    again = false
    const n = q.length / 2
    for (let i = 0; i < n; i++) {
      const a = ((i + n - 1) % n) * 2, b = i * 2, c = ((i + 1) % n) * 2
      const ux = q[b] - q[a], uz = q[b + 1] - q[a + 1], vx = q[c] - q[b], vz = q[c + 1] - q[b + 1]
      const lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz)
      if (lu < 0.1 || Math.abs(ux * vz - uz * vx) < 0.05 * Math.max(lu, lv)) {
        q = q.filter((_, k) => k !== b && k !== b + 1)
        again = true
        break
      }
    }
  }
  return q
}
const MAX_DEPTH = 1
/** 車道にかかる分を道路に沿って切る。直しきれない・減りすぎるなら null */
function clipToRoads(src: Poly): { poly: Poly; clipped: boolean } | null {
  let p = src
  const [cx, cz] = centroid(src)
  const full = area(src)
  for (let k = 0; k < 12; k++) {
    const h = worstHit(p)
    if (!h || h.depth <= MAX_DEPTH) return { poly: tidy(p), clipped: k > 0 }
    let nx = -h.dz, nz = h.dx
    if ((cx - h.px) * nx + (cz - h.pz) * nz < 0) {
      nx = -nx
      nz = -nz
    }
    p = halfPlane(p, h.px + nx * (h.hw + 0.2), h.pz + nz * (h.hw + 0.2), nx, nz)
    if (p.length < 6 || area(p) < full * 0.75) return null
  }
  return null
}

// ---- PLATEAU の建物の足元（LOD1 タイル） ----
interface Bldg { p: Poly; h: number; a: number }
const bldgs: Bldg[] = []
for (const f of readdirSync(join(dataDir, 'bldg'))) {
  if (!f.endsWith('.bin')) continue
  const b = readFileSync(join(dataDir, 'bldg', f))
  const magic = b.toString('latin1', 0, 4)
  if (b.length < 8 || (magic !== 'BLU1' && magic !== 'BLD1')) continue
  let o = 8
  for (let k = b.readUInt32LE(4); k > 0; k--) {
    const n = b.readUInt16LE(o), h = b.readUInt16LE(o + 2) / 10
    o += magic === 'BLU1' ? 6 : 4
    const p: Poly = []
    for (let i = 0; i < n * 2; i++, o += 4) p.push(b.readFloatLE(o))
    bldgs.push({ p, h, a: area(p) })
  }
}
const bGrid = new Map<number, number[]>()
bldgs.forEach(({ p }, i) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let k = 0; k < p.length; k += 2) {
    x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); z0 = Math.min(z0, p[k + 1]); z1 = Math.max(z1, p[k + 1])
  }
  for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++) {
    for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) {
      const k = key(gx, gz)
      ;(bGrid.get(k) ?? bGrid.set(k, []).get(k)!).push(i)
    }
  }
})
function bldgsNear(x: number, z: number, r: number): { i: number; d: number }[] {
  const ids = new Set<number>()
  for (let gx = Math.floor((x - r) / CELL); gx <= Math.floor((x + r) / CELL); gx++) {
    for (let gz = Math.floor((z - r) / CELL); gz <= Math.floor((z + r) / CELL); gz++) {
      for (const i of bGrid.get(key(gx, gz)) ?? []) ids.add(i)
    }
  }
  return [...ids].map((i) => ({ i, d: polyDist(x, z, bldgs[i].p) })).filter((q) => q.d <= r)
}

// ---- 名前 → 位置 ----
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s・･「」()\-ー－]/g, '').replace(/髙/g, '高')
/** 優先順: 建物名 → 施設 → 駅 → 店 */
const names = new Map<string, { x: number; z: number; rank: number }[]>()
const addName = (name: string | undefined, x: number, z: number, rank: number) => {
  if (!name) return
  const k = normalize(name)
  ;(names.get(k) ?? names.set(k, []).get(k)!).push({ x, z, rank })
}
for (const [x, z, , n] of json('buildings/building-names.json').buildings) addName(n, x, z, 0)
for (const f of json('facilities/facilities.json').facilities) addName(f.name, f.x, f.z, 1)
for (const s of json('rail/stations.json').stations) addName(`${s.name}駅`, s.x, s.z, 2)
for (const s of json('shops/shops.json').shops) addName(s.name, s.x, s.z, 3)
/** 登録座標に一番近い場所の集まりを、優先順に返す */
function lookup(name: string, x: number, z: number): [number, number][] {
  const l = (names.get(normalize(name)) ?? []).map((q) => ({ ...q, d: Math.hypot(q.x - x, q.z - z) })).sort((a, b) => a.d - b.d)
  return l.filter((q) => q.d < l[0].d + 300).sort((a, b) => a.rank - b.rank || a.d - b.d).map((q) => [q.x, q.z])
}

// ---- 置ける場所探し ----
/** 置いた形（ほかのランドマークと重ねないため） */
const placed: Poly[] = []
interface Pose { x: number; z: number; rot: number; scale: number }
/** ローカル座標の点群が、車道（1m の余裕）と置き済みの形にかからない、元の位置・大きさに一番近い置き方 */
function solve(pts: [number, number][], x0: number, z0: number, maxShift: number, scales: number[], rots: number[]): Pose | null {
  const road = roadAngle(x0, z0)
  let best: Pose | null = null
  let bestCost = Infinity
  for (const scale of scales) {
    for (let r = 0; r <= maxShift; r += 4) {
      const n = r === 0 ? 1 : Math.ceil((2 * Math.PI * r) / 6)
      for (let k = 0; k < n; k++) {
        const x = x0 + Math.cos((k / n) * 2 * Math.PI) * r, z = z0 + Math.sin((k / n) * 2 * Math.PI) * r
        for (const rot of rots) {
          const a = (rot * Math.PI) / 180
          const skew = road === null ? 0 : Math.abs(Math.sin(2 * (a - road)))
          const cost = (1 - scale) + r / 80 + skew * 0.12
          if (cost >= bestCost) continue
          const c = Math.cos(a) * scale, s = Math.sin(a) * scale
          const ok = pts.every(([px, pz]) => {
            const wx = x + px * c - pz * s, wz = z + px * s + pz * c
            return !near(wx, wz) && !placed.some((q) => inside(wx, wz, q))
          })
          if (ok) {
            best = { x, z, rot, scale }
            bestCost = cost
          }
        }
      }
    }
  }
  return best
}
function near(x: number, z: number): boolean {
  for (const [e, i] of roadGrid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
    const vx = e.xs[i + 1] - e.xs[i], vz = e.zs[i + 1] - e.zs[i]
    const t = Math.max(0, Math.min(1, ((x - e.xs[i]) * vx + (z - e.zs[i]) * vz) / (vx * vx + vz * vz || 1)))
    if (Math.hypot(x - e.xs[i] - vx * t, z - e.zs[i] - vz * t) < e.width / 2 + 1) return true
  }
  return false
}
const grid = (x0: number, x1: number, z0: number, z1: number, step: number, keep: (x: number, z: number) => boolean = () => true) => {
  const out: [number, number][] = []
  const nx = Math.ceil((x1 - x0) / step), nz = Math.ceil((z1 - z0) / step)
  // 外側の点から調べる（ぶつかるのはたいてい縁なので早く終わる）
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
    const x = x0 + ((x1 - x0) * i) / nx, z = z0 + ((z1 - z0) * j) / nz
    if (keep(x, z)) out.push([x, z])
  }
  return out.sort((a, b) => Math.hypot(...b) - Math.hypot(...a))
}
const ellipse = (rx: number, rz: number) => {
  const pts = grid(-rx, rx, -rz, rz, 6, (x, z) => (x / rx) ** 2 + (z / rz) ** 2 < 0.98)
  for (let k = 0; k < 72; k++) pts.unshift([Math.cos((k * Math.PI) / 36) * rx, Math.sin((k * Math.PI) / 36) * rz])
  return pts
}
function steps(from: number, to: number, by: number): number[] {
  return Array.from({ length: Math.round((to - from) / by) + 1 }, (_, i) => from + i * by)
}
const place = (b: [number, number, number, number], p: Pose): Poly => {
  const a = (p.rot * Math.PI) / 180, c = Math.cos(a) * p.scale, s = Math.sin(a) * p.scale
  return [[b[0], b[2]], [b[1], b[2]], [b[1], b[3]], [b[0], b[3]]].flatMap(([x, z]) => [p.x + x * c - z * s, p.z + x * s + z * c])
}

/** 専用の形の、地面での範囲（Landmarks.ts の生成器と合わせる。ローカル x0, x1, z0, z1） */
const SPECIAL: Partial<Record<string, [number, number, number, number]>> = {
  tower: [-43.5, 43.5, -43.5, 43.5],
  skytree: [-45, 45, -35, 35],
  station: [-17.5, 17.5, -168, 168],
  diet: [-30.5, 39.5, -105.5, 105.5],
  dome: [-121, 121, -121, 121], // 屋根の膜は外壁（半径94m）より外まで張り出す
  'twin-tower': [-55.5, 55.5, -45.5, 45.5],
  castle: [-45.5, 45.5, -23.5, 23.5],
}
/** 専用の形の、実物の向き（度）の範囲。ないものは道路に沿う向きを選ぶ */
const SPECIAL_ROT: Partial<Record<string, number[]>> = {
  station: [12, 13, 14], // 丸の内駅舎の足元（PLATEAU）の長辺の向き
  diet: steps(10, 40, 2), // 正面は東南東
  'twin-tower': steps(70, 110, 2), // 双子の塔が南北に並ぶ
  tower: steps(0, 88, 4),
  dome: [0],
}
const SHRINE: [number, number, number, number] = [-15, 15, -12, 31.5]

interface Fit {
  x: number
  z: number
  rotation?: number
  scale?: number
  height?: number
  /** 低層部の上に載る高層部の高さ */
  towerHeight?: number
  poly?: Poly
  size?: [number, number]
  hide?: Poly[]
}
const fits: Record<string, Fit | null> = {}
const log: Record<string, string[]> = { 足元の形: [], '足元の形（道路側を切った）': [], 空いた所に置いた: [], '出さない（場所が不明・建物なし）': [], '出さない（道路をまたぐ建物）': [], '出さない（同じ建物に別の名前）': [], '出さない（入る場所なし）': [], データ範囲外: [] }
const used = new Map<number, string>()
const isStation = (name: string) => name.endsWith('駅')
// jct 型は建物ではない（K3。道路側パラメータ上書きのみ）ので合わせ対象にしない
const order = LANDMARKS.filter((l) => l.type !== 'bridge' && l.type !== 'jct')
  // 専用の形 → 建物 → 神社・競技場 → 駅（駅名でビル名を上書きしない）→ PLATEAU に建物がない所
  .map((l, i) => ({ l, i, k: SPECIAL[l.type] ? 0 : l.type !== 'generic' ? 2 : isStation(l.name) ? 3 : 1 }))
  .sort((a, b) => a.k - b.k || a.i - b.i)
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
for (const e of net.edges) {
  minX = Math.min(minX, e.cx); maxX = Math.max(maxX, e.cx); minZ = Math.min(minZ, e.cz); maxZ = Math.max(maxZ, e.cz)
}
const deferred: { name: string; x: number; z: number; w: number; d: number }[] = []
for (const { l } of order) {
  const [rx0, rz0] = lonLatToLocal(l.lon, l.lat)
  const alias = ALIASES[l.name]
  if (alias === null) {
    fits[l.name] = null
    log['出さない（場所が不明・建物なし）'].push(l.name)
    continue
  }
  const points: [number, number][] = Array.isArray(alias)
    ? [alias]
    : typeof alias === 'object'
      ? [lonLatToLocal(alias.lon, alias.lat)]
      : names.has(normalize(alias ?? l.name))
        ? lookup(alias ?? l.name, rx0, rz0)
        : [[rx0, rz0]]
  const [x, z] = points[0]
  if (x < minX || x > maxX || z < minZ || z > maxZ) {
    log['データ範囲外'].push(l.name)
    continue // 範囲外は登録どおり（道路も建物もない）
  }
  const r1 = (v: number) => Math.round(v * 10) / 10
  const special = SPECIAL[l.type]
  if (special) {
    const pts = l.type === 'dome' ? ellipse(121, 121) : grid(...special, 4)
    const p = solve(pts, x, z, 60, [1, 0.95, 0.9, 0.8, 0.7], SPECIAL_ROT[l.type] ?? steps(-90, 90, 3))
    if (!p) console.warn(`  ${l.name}: 道路にかからない置き方が見つかりません（登録どおり）`)
    const pose = p ?? { x, z, rot: l.rotation ?? 0, scale: 1 }
    const rect = place(special, pose)
    placed.push(rect)
    // 実物の建物は大きさが違うので、登録簿の hide（楕円）分も隠す
    const [hx, hz] = l.hide ?? [0, 0]
    const ring = Array.from({ length: 24 }, (_, k) => [pose.x + Math.cos((k * Math.PI) / 12) * hx, pose.z + Math.sin((k * Math.PI) / 12) * hz]).flat()
    fits[l.name] = { x: r1(pose.x), z: r1(pose.z), rotation: pose.rot, scale: pose.scale, hide: hx ? [rect, ring] : [rect] }
    log['空いた所に置いた'].push(`${l.name}（${Math.hypot(pose.x - x, pose.z - z).toFixed(0)}m・${pose.rot}°・×${pose.scale}）`)
    continue
  }
  if (l.type === 'shrine' || l.type === 'stadium') {
    const near = bldgsNear(x, z, 30).sort((a, b) => a.d - b.d || bldgs[b.i].a - bldgs[a.i].a)
    const main = near.find((q) => bldgs[q.i].a >= (l.type === 'shrine' ? 150 : 4000))
    const [sx, sz] = main ? centroid(bldgs[main.i].p) : [x, z]
    let rx = l.hide?.[0] ?? 110, rz = l.hide?.[1] ?? 90
    if (l.type === 'stadium' && main) {
      // 実物の広さに合わせる（縦横比は登録のまま）
      const k = Math.sqrt(bldgs[main.i].a / (Math.PI * rx * rz))
      rx *= Math.min(1, k)
      rz *= Math.min(1, k)
    }
    const box: [number, number, number, number] = l.type === 'shrine' ? SHRINE : [-rx * 1.02, rx * 1.02, -rz * 1.02, rz * 1.02]
    const pts = l.type === 'shrine' ? grid(...SHRINE, 3) : ellipse(rx * 1.02, rz * 1.02)
    const p = solve(pts, sx, sz, l.type === 'shrine' ? 60 : 100, [1, 0.85, 0.7, 0.55, 0.4], steps(0, l.type === 'shrine' ? 345 : 165, 15))
    if (!p) {
      fits[l.name] = null
      log['出さない（入る場所なし）'].push(l.name)
      continue
    }
    const rect = place(box, p)
    placed.push(rect)
    const hide = [rect]
    if (main && !used.has(main.i)) {
      hide.push(bldgs[main.i].p.map(r1))
      used.set(main.i, l.name)
    }
    fits[l.name] = { x: r1(p.x), z: r1(p.z), rotation: p.rot, scale: p.scale, ...(l.type === 'stadium' ? { size: [r1(rx), r1(rz)] as [number, number] } : {}), hide }
    log['空いた所に置いた'].push(`${l.name}（${Math.hypot(p.x - x, p.z - z).toFixed(0)}m・×${p.scale}）`)
    continue
  }
  // ---- 汎用型: 足元の形を探す ----
  const station = isStation(l.name)
  const minArea = station ? 800 : 400
  let found = -1
  for (const [px, pz] of points) {
    const near = bldgsNear(px, pz, 30).sort((a, b) => a.d - b.d || bldgs[b.i].a - bldgs[a.i].a)
    const at = near.find((q) => q.d === 0 && bldgs[q.i].a >= minArea) ??
      [...near].sort((a, b) => bldgs[b.i].a - bldgs[a.i].a).find((q) => bldgs[q.i].a >= minArea)
    if (at) {
      found = at.i
      break
    }
  }
  if (found < 0) {
    // 近くに建物が1つもない = PLATEAU のデータがない所。空いた所に箱を置く
    const empty = points.every(([px, pz]) => bldgsNear(px, pz, 30).length === 0)
    const verified = alias !== undefined || names.has(normalize(l.name))
    if (empty && verified) deferred.push({ name: l.name, x, z, w: (l.hide?.[0] ?? 45) * 1.15, d: (l.hide?.[1] ?? 40) * 1.15 })
    else {
      fits[l.name] = null
      log['出さない（場所が不明・建物なし）'].push(l.name)
    }
    continue
  }
  if (used.has(found)) {
    fits[l.name] = null
    log['出さない（同じ建物に別の名前）'].push(`${l.name}（${used.get(found)}）`)
    continue
  }
  const b = bldgs[found]
  const c = clipToRoads(b.p)
  if (!c) {
    fits[l.name] = null
    log['出さない（道路をまたぐ建物）'].push(`${l.name}（${worstHit(b.p)?.depth.toFixed(1)}m）`)
    continue
  }
  used.set(found, l.name)
  placed.push(c.poly)
  const [cx, cz] = centroid(c.poly)
  const h = Math.max(6, b.h)
  fits[l.name] = {
    x: r1(cx), z: r1(cz), height: h,
    // PLATEAU の高さは低層部のことがある。登録が100m以上の高層ビルは、その上に高層部を載せる
    ...((l.height ?? 0) >= 100 && (l.height ?? 0) > h * 1.5 ? { towerHeight: l.height } : {}),
    poly: c.poly.map((v, i) => r1(v - (i % 2 ? cz : cx))),
    ...(c.clipped ? { hide: [b.p.map(r1)] } : {}),
  }
  log[c.clipped ? '足元の形（道路側を切った）' : '足元の形'].push(l.name)
}
for (const q of deferred) {
  const box: [number, number, number, number] = [-q.w / 2 - 0.3, q.w / 2 + 0.3, -q.d / 2 - 0.3, q.d / 2 + 0.3]
  const p = solve(grid(...box, 3), q.x, q.z, 60, [1, 0.85, 0.7, 0.55, 0.4], steps(0, 175, 5))
  if (!p) {
    fits[q.name] = null
    log['出さない（入る場所なし）'].push(q.name)
    continue
  }
  const rect = place(box, p)
  placed.push(rect)
  fits[q.name] = { x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, rotation: p.rot, size: [Math.round(q.w * p.scale * 10) / 10, Math.round(q.d * p.scale * 10) / 10], hide: [rect] }
  log['空いた所に置いた'].push(`${q.name}（${Math.hypot(p.x - q.x, p.z - q.z).toFixed(0)}m・×${p.scale}）`)
}

// ---- 大型施設の外装 ----
const large: { x: number; z: number; poly: Poly | null; hide?: Poly }[] = []
for (const b of json('facilities/large.json').buildings as { h: number; shellH?: number; poly: Poly }[]) {
  const h = worstHit(b.poly)
  if (!h || h.depth <= MAX_DEPTH) continue
  // 高層ビルの下層だけを覆うものは、元の建物を隠すと上層が消えるので切らない
  const c = (b.shellH ?? b.h) < b.h ? null : clipToRoads(b.poly)
  large.push({ x: b.poly[0], z: b.poly[1], poly: c ? c.poly.map((v) => Math.round(v * 10) / 10) : null, ...(c ? { hide: b.poly.map((v) => Math.round(v * 10) / 10) } : {}) })
}

const round = (_: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)
const line = (k: string, v: unknown) => `  ${JSON.stringify(k)}: ${JSON.stringify(v, round)},`
writeFileSync(outPath, `/**
 * ランドマークと大型施設の外装を、実際の建物の形と道路に合わせた結果。
 * tools/plateau/landmark-fit.ts が作る（\`npm run data:landmarks\`）ので、手で直さないこと。
 * 登録簿（landmarkRegistry.ts）を変えたら作り直す。
 */

export interface LandmarkFit {
  /** 置く場所（poly があるときはその重心） */
  x: number
  z: number
  /** 向き（度。登録簿の rotation と同じ） */
  rotation?: number
  /** 広さの倍率（神社は高さも同じ倍率） */
  scale?: number
  /** 建物の高さ（PLATEAU の値） */
  height?: number
  /** 低層部（height）の上に載る高層部の高さ */
  towerHeight?: number
  /** 足元の形（x, z からの相対。[x, z, x, z, ...]） */
  poly?: number[]
  /** 箱の幅・奥行き（汎用型）か、楕円の半径（競技場） */
  size?: [number, number]
  /** PLATEAU の建物を隠す範囲（ゲーム内座標の多角形。省略時は poly と同じ） */
  hide?: number[][]
}

/** 登録名 → 合わせた結果。null = 出さない（PLATEAU の建物のまま）。載っていない名前は登録どおりに置く */
export const LANDMARK_FIT: Record<string, LandmarkFit | null> = {
${LANDMARKS.filter((l) => l.name in fits).map((l) => line(l.name, fits[l.name])).join('\n')}
}

/** 車道にかかる大型施設（x, z = large.json の最初の頂点）。poly = 切った形、null = 外装を付けない */
export const LARGE_FIT: { x: number; z: number; poly: number[] | null; hide?: number[] }[] = [
${large.map((l) => `  ${JSON.stringify(l, round)},`).join('\n')}
]
`.replace(/\n/g, '\r\n'))
for (const [k, v] of Object.entries(log)) console.log(`${k}: ${v.length}${v.length ? `  ${v.join('、')}` : ''}`)
console.log(`大型施設: 切った ${large.filter((l) => l.poly).length}・外装なし ${large.filter((l) => !l.poly).length}`)
console.log(`${outPath} を書きました（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
