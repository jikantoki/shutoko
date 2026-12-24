/**
 * 自動走行の代表ルート。
 *
 * 地点は緯度経度と道路名で書き、実際の道路データ（粗グラフ＋近傍タイル）の
 * 道路へ解決してから使う。解決と「本当に走ってつながっているか」の確認には、
 * ゲーム本体の自動運転と同じ経路探索（autopilot.ts の plan）を使う。
 * 結果は data/routes.resolved.json に保存し、道路データが変わったら作り直す:
 *
 *   node tools/qa/r3/routes.mjs            # 解決して保存
 *   node tools/qa/r3/routes.mjs --check    # 保存済みと一致するか確認だけ
 *
 * dir は進行方向（x=東、z=南）。maxPlanM を超える経路しか引けないときは、
 * 逆向きの車線に解決した等とみなして失敗にする。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { R3_DIR } from './paths.mjs'

const RESOLVED = join(R3_DIR, 'data', 'routes.resolved.json')

/** 停止して撮る地点は経路の割合（0〜1）。画像取得は性能測定と別の走行で行う */
export const ROUTES = [
  {
    id: 'urban', name: '東京駅〜銀座（密集市街地）', category: '密集市街地', representative: true,
    start: { lon: 139.761028, lat: 35.68269, road: '行幸通り', dir: [0.964, 0.266] },
    end: { lon: 139.7640, lat: 35.6722, road: '' },
    focus: ['建物の欠落', '信号・標識', 'MOB表示数', 'Draw Call'], shots: [0, 0.5, 1], maxPlanM: 6000,
  },
  {
    id: 'c1', name: '首都高C1都心環状線（霞が関〜江戸橋方面）', category: '首都高高速走行', representative: true,
    start: { lon: 139.7480, lat: 35.6735, road: '都心環状線' },
    end: { lon: 139.7745, lat: 35.6830, road: '都心環状線' }, minMotorway: 0.98,
    focus: ['フレーム停止', 'タイル先読み', '壁・路面の接続'], shots: [0, 0.35, 0.7, 1], maxPlanM: 16000,
  },
  {
    id: 'tunnel', name: '湾岸線・東京港トンネル（有明→大井）', category: 'トンネル進入退出', representative: true,
    start: { lon: 139.7870, lat: 35.6300, road: '湾岸線', dir: [-0.8, 0.6] },
    end: { lon: 139.7560, lat: 35.5990, road: '湾岸線' },
    focus: ['露出の順応', 'トンネル残響の残留', 'AudioNode増加'], shots: [0, 0.4, 1], maxPlanM: 12000,
  },
  {
    id: 'bay', name: 'レインボーブリッジ（芝浦→台場）', category: '湾岸・水面反射', representative: true,
    start: { lon: 139.7565, lat: 35.6415, road: '11号台場線', dir: [0.2, 0.98] },
    end: { lon: 139.7805, lat: 35.6275, road: '11号台場線', dir: [0.58, 0.82] }, minMotorway: 0.98,
    focus: ['水面反射', '橋の欠落', '遠景の霧'], shots: [0, 0.5, 1], maxPlanM: 9000,
  },
  {
    id: 'residential', name: '世田谷の住宅街', category: '一般住宅街', representative: true,
    start: { lon: 139.6480, lat: 35.6440, kinds: ['residential', 'tertiary'] },
    end: { lon: 139.6540, lat: 35.6480, kinds: ['residential', 'tertiary'] },
    focus: ['細街路の路面', '建物の足元', '一時停止'], shots: [0, 0.5, 1], maxPlanM: 5000,
  },
  {
    id: 'park', name: '篠崎公園周辺', category: '公園周辺', representative: true,
    start: { lon: 139.8955, lat: 35.7085, kinds: ['residential', 'tertiary', 'secondary', 'primary'] },
    end: { lon: 139.9030, lat: 35.7150, kinds: ['residential', 'tertiary', 'secondary', 'primary'] },
    focus: ['植生の消失', '公園の地面', '樹木LOD'], shots: [0, 0.5, 1], maxPlanM: 6000,
  },
  {
    id: 'bayshore', name: '首都高湾岸線（大井→羽田方面）', category: '首都高高速走行',
    start: { lon: 139.7560, lat: 35.5990, road: '湾岸線', dir: [0, 1] },
    end: { lon: 139.7900, lat: 35.5400, road: '湾岸線' },
    focus: ['高速域のタイル先読み', '水面'], shots: [0, 0.5, 1], maxPlanM: 20000,
  },
  {
    id: 'daikoku', name: '大黒ジャンクション周辺', category: '首都高高速走行',
    start: { lon: 139.6930, lat: 35.4720, road: '湾岸線' },
    end: { lon: 139.6790, lat: 35.4900, road: '大黒線' },
    focus: ['多層ジャンクション', '道路接続部'], shots: [0, 0.5, 1], maxPlanM: 20000,
  },
  {
    id: 'hakozaki', name: '箱崎ジャンクション', category: '首都高高速走行',
    start: { lon: 139.7800, lat: 35.6835, road: '向島線' },
    end: { lon: 139.7960, lat: 35.7000, road: '向島線' },
    focus: ['多層高架', '分岐の接続'], shots: [0, 0.5, 1], maxPlanM: 14000,
  },
  {
    id: 'yamate', name: '山手トンネル（大橋→西新宿方面）', category: 'トンネル進入退出',
    start: { lon: 139.6880, lat: 35.6560, road: '中央環状線', dir: [0, -1] },
    end: { lon: 139.6820, lat: 35.7000, road: '中央環状線' },
    focus: ['長いトンネルの残響', '照明の繰り返し'], shots: [0, 0.5, 1], maxPlanM: 16000,
  },
  {
    id: 'aqualine', name: '東京湾アクアライン（川崎→海ほたる）', category: 'トンネル進入退出',
    start: { lon: 139.7950, lat: 35.5220, road: 'アクアライン' },
    end: { lon: 139.8850, lat: 35.4600, road: 'アクアライン' },
    focus: ['長距離トンネル', '海上の描画'], shots: [0, 0.9, 1], maxPlanM: 25000,
  },
  {
    id: 'shinjuku', name: '新宿駅西口周辺', category: '密集市街地',
    start: { lon: 139.698789, lat: 35.689962, road: '四谷角筈線', dir: [0.113, 0.994] },
    end: { lon: 139.6930, lat: 35.6950, kinds: ['primary', 'secondary', 'trunk', 'tertiary'] },
    focus: ['高層建物', '看板'], shots: [0, 0.5, 1], maxPlanM: 8000,
  },
  {
    id: 'shibuya', name: '渋谷駅周辺', category: '密集市街地',
    start: { lon: 139.7050, lat: 35.6590, kinds: ['primary', 'secondary', 'trunk'] },
    end: { lon: 139.6965, lat: 35.6555, kinds: ['primary', 'secondary', 'trunk'] },
    focus: ['密集した建物', '坂道'], shots: [0, 0.5, 1], maxPlanM: 8000,
  },
  {
    id: 'river', name: '隅田川沿い（墨堤通り）', category: '河川沿い',
    start: { lon: 139.8080, lat: 35.7220, kinds: ['primary', 'secondary', 'tertiary'] },
    end: { lon: 139.8170, lat: 35.7380, kinds: ['primary', 'secondary', 'tertiary'] },
    focus: ['川の水面', '堤防と路面の高さ'], shots: [0, 0.5, 1], maxPlanM: 9000,
  },
  {
    id: 'port', name: '青海・有明の港湾地区', category: '港湾地区',
    start: { lon: 139.7760, lat: 35.6190, kinds: ['primary', 'secondary', 'tertiary', 'trunk'] },
    end: { lon: 139.7930, lat: 35.6330, kinds: ['primary', 'secondary', 'tertiary', 'trunk'] },
    focus: ['埋立地の地面', '水際'], shots: [0, 0.5, 1], maxPlanM: 9000,
  },
  {
    id: 'suburb', name: '郊外の一般道（埼玉県川越市周辺）', category: '郊外の一般道',
    start: { lon: 139.4850, lat: 35.9000, kinds: ['primary', 'secondary', 'trunk'] },
    end: { lon: 139.5000, lat: 35.8850, kinds: ['primary', 'secondary', 'trunk'] },
    focus: ['都心外のタイル', '建物データの有無'], shots: [0, 0.5, 1], maxPlanM: 9000,
  },
]

export const REPRESENTATIVE = ROUTES.filter((r) => r.representative).map((r) => r.id)

/** 点から折れ線への最寄り位置 */
function nearestOn(e, x, z) {
  let best = { d: Infinity, s: 0, ux: 1, uz: 0 }
  for (let i = 0; i < e.pointCount - 1; i++) {
    const dx = e.xs[i + 1] - e.xs[i]
    const dz = e.zs[i + 1] - e.zs[i]
    const l2 = dx * dx + dz * dz
    if (l2 < 1e-6) continue
    const t = Math.max(0, Math.min(1, ((x - e.xs[i]) * dx + (z - e.zs[i]) * dz) / l2))
    const d = Math.hypot(x - e.xs[i] - dx * t, z - e.zs[i] - dz * t)
    const l = Math.sqrt(l2)
    if (d < best.d) best = { d, s: e.cum[i] + l * t, ux: dx / l, uz: dz / l }
  }
  return best
}

/** 条件に合う道路を近い順に返す（net.edges = ジャンプ・目的地に使える番号だけ） */
function candidates(net, spec, x, z, radius = 700) {
  const out = []
  for (const e of net.edges) {
    if (!e.sim || Math.hypot(e.cx - x, e.cz - z) - e.radius > radius) continue
    if (spec.road && !e.name.includes(spec.road)) continue
    if (spec.kinds && !spec.kinds.includes(e.kind)) continue
    if (!spec.road && e.kind === 'motorway') continue
    if (e.length < 25) continue
    const n = nearestOn(e, x, z)
    if (n.d > radius) continue
    const dot = spec.dir ? (n.ux * spec.dir[0] + n.uz * spec.dir[1]) / Math.hypot(...spec.dir) : 1
    if (dot < 0.4) continue
    // 交差点・分岐の真上を避ける
    const margin = Math.min(20, e.length * 0.3)
    out.push({ edge: e, s: Math.min(e.length - margin, Math.max(margin, n.s)), score: n.d + (1 - dot) * 60 + (e.link ? 80 : 0) })
  }
  return out.sort((a, b) => a.score - b.score).slice(0, 12)
}

function pose(RoadNetwork, e, s) {
  const i = e.segmentAt(s)
  const dx = e.xs[i + 1] - e.xs[i]
  const dz = e.zs[i + 1] - e.zs[i]
  const len = Math.hypot(dx, dz) || 1
  const t = (s - e.cum[i]) / len
  const lateral = e.oneway ? RoadNetwork.laneOffset(e, 0) : -e.width / 4
  const ux = dx / len
  const uz = dz / len
  const r = (v) => Math.round(v * 1000) / 1000
  return {
    x: r(e.xs[i] + dx * t - uz * lateral), y: r(e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t),
    z: r(e.zs[i] + dz * t + ux * lateral), h: r(Math.atan2(-uz, ux)),
  }
}

/** 1ルートを実際の道路へ解決し、自動運転の経路探索でつながりを確かめる */
export function resolveRoute(route, { net, autopilot, RoadNetwork, toLocal }) {
  const [sx, sz] = toLocal(route.start.lon, route.start.lat)
  const [ex, ez] = toLocal(route.end.lon, route.end.lat)
  const starts = candidates(net, route.start, sx, sz)
  const ends = candidates(net, route.end, ex, ez)
  if (!starts.length || !ends.length) return { id: route.id, ok: false, reason: `道路が見つからない（始点${starts.length}・終点${ends.length}）` }
  const straight = Math.hypot(ex - sx, ez - sz)
  let last = '経路なし'
  let best = null
  for (const a of starts) {
    for (const b of ends) {
      const plan = autopilot.plan({ edge: a.edge, s: a.s }, { edgeId: b.edge.id, s: b.s, name: route.name }, 12)
      if (!plan.ok) { last = plan.reason; continue }
      const total = plan.route.totalLength
      if (total > route.maxPlanM || total < straight * 0.6) { last = `経路長 ${Math.round(total)}m が想定外`; continue }
      const motorway = plan.route.legs.reduce((m, l) => m + (l.edge.kind === 'motorway' ? l.sTo - l.sFrom : 0), 0)
      if (route.minMotorway && motorway / total < route.minMotorway) { last = `高速区間が${Math.round((motorway / total) * 100)}%しかない`; continue }
      const score = total + a.score * 2 + b.score * 2
      if (!best || score < best.score) best = { a, b, plan: plan.route, score }
    }
  }
  if (!best) return { id: route.id, ok: false, reason: last }
  const { a, b, plan } = best
  const kinds = {}
  let sec = 0
  let tunnelM = 0
  let bridgeM = 0
  for (const leg of plan.legs) {
    const m = Math.max(0, leg.sTo - leg.sFrom)
    kinds[leg.edge.kind] = Math.round((kinds[leg.edge.kind] ?? 0) + m)
    sec += m / ((leg.edge.limit || 40) / 3.6)
    if (leg.edge.tunnel) tunnelM += m
    if (leg.edge.bridge) bridgeM += m
  }
  const at = pose(RoadNetwork, b.edge, b.s)
  // 撮影地点: 経路の割合の位置。ジャンプに使える番号（逆向きの道は元の道）も持たせる
  const shots = (route.shots ?? []).map((f) => {
    let left = plan.totalLength * f
    let leg = plan.legs[plan.legs.length - 1]
    let s = leg.sTo
    for (const l of plan.legs) {
      const m = Math.max(0, l.sTo - l.sFrom)
      if (left <= m) { leg = l; s = l.sFrom + left; break }
      left -= m
    }
    const e = leg.edge
    const back = !net.edgeById(e.id) && e.reverseOf >= 0
    const at2 = Math.min(e.length - 0.5, Math.max(0.5, s))
    return { at: f, ...pose(RoadNetwork, e, at2), edgeId: back ? e.reverseOf : e.id, s: Math.round((back ? e.length - at2 : at2) * 10) / 10 }
  })
  return {
    id: route.id, ok: true,
    start: { ...pose(RoadNetwork, a.edge, a.s), edgeId: a.edge.id, s: Math.round(a.s * 10) / 10, road: a.edge.name || a.edge.ref || a.edge.kind },
    end: { x: at.x, y: at.y, z: at.z, edgeId: b.edge.id, s: Math.round(b.s * 10) / 10, road: b.edge.name || b.edge.ref || b.edge.kind },
    lengthM: Math.round(plan.totalLength), estSec: Math.round(sec), kinds,
    tunnelM: Math.round(tunnelM), bridgeM: Math.round(bridgeM), shots,
  }
}

export async function resolveAll(ids = ROUTES.map((r) => r.id)) {
  const { loadPartialNetwork, roadDataHash, RoadNetwork } = await import('./network.mjs')
  const { lonLatToLocal } = await import('../../../packages/shared/src/index.ts')
  const { Autopilot } = await import('../../../apps/client/src/game/autopilot.ts')
  const out = {}
  for (const route of ROUTES.filter((r) => ids.includes(r.id))) {
    // ゲームと同じ常駐範囲（始点3.5km＋終点0.7km）で引けることを確かめる
    const [sx, sz] = lonLatToLocal(route.start.lon, route.start.lat)
    const [ex, ez] = lonLatToLocal(route.end.lon, route.end.lat)
    const net = loadPartialNetwork([{ x: sx, z: sz, radius: 3500 }, { x: ex, z: ez, radius: 700 }])
    const autopilot = new Autopilot(net, new Float32Array(net.allEdgeIdCapacity))
    out[route.id] = resolveRoute(route, { net, autopilot, RoadNetwork, toLocal: lonLatToLocal })
    const r = out[route.id]
    console.log(r.ok
      ? `ok ${route.id.padEnd(12)} ${String(r.lengthM).padStart(6)}m 約${r.estSec}秒 トンネル${r.tunnelM}m 橋${r.bridgeM}m ${r.start.road} → ${r.end.road} ${JSON.stringify(r.kinds)}`
      : `NG ${route.id.padEnd(12)} ${r.reason}`)
  }
  return { schema: 'r3-routes/1', roadData: roadDataHash(), routes: out }
}

/** 保存済みの解決結果。道路データが違う・壊れているときは null（作り直しが必要） */
export function loadResolvedRoutes(roadHash) {
  if (!existsSync(RESOLVED)) return null
  try {
    const d = JSON.parse(readFileSync(RESOLVED, 'utf8'))
    return d.roadData === roadHash ? d.routes : null
  } catch {
    return null
  }
}

/** 定義と解決結果を合わせた1ルート */
export function routeById(id, resolved) {
  const def = ROUTES.find((r) => r.id === id)
  const res = resolved?.[id]
  return def && res?.ok ? { ...def, ...res } : null
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const result = await resolveAll(only.length ? only : undefined)
  const bad = Object.values(result.routes).filter((r) => !r.ok)
  if (process.argv.includes('--check')) {
    const saved = JSON.parse(readFileSync(RESOLVED, 'utf8'))
    const diff = Object.keys(result.routes).filter((id) => JSON.stringify(saved.routes[id]) !== JSON.stringify(result.routes[id]))
    if (saved.roadData !== result.roadData || diff.length) {
      console.error(`保存済みのルートと一致しません: ${diff.join(', ') || '道路データの版が違う'}`)
      process.exit(1)
    }
  } else if (!only.length) {
    writeFileSync(RESOLVED, `${JSON.stringify(result, null, 1)}\n`)
    console.log(`保存しました: ${RESOLVED}`)
  }
  process.exit(bad.length ? 1 : 0)
}
