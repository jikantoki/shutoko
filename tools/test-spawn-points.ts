/**
 * 新規スポーン地点（行幸通り＋10件）の検証。
 *
 * - 地点が11件で id が重複しないこと
 * - ランダム選択が全11件に等しく割り当たること（rng の区間で確認）
 * - 実データ network.bin で全件が「sim 対象・2車線以上・地上の一般道」の
 *   エッジへ解決でき、交差点（区間の端）から25m以上離れていること
 * - タイル常駐の模擬（中心=アンカー・半径3,500m＋粗グラフ）でも
 *   全域読み込みと同じエッジに解決できること
 *   （読み込み前に地点を決めてアンカーをタイル中心にする前提の確認）
 *
 * 使い方: node tools/test-spawn-points.ts [network.bin のパス]
 */
import { existsSync, readFileSync } from 'node:fs'
import { RoadNetwork, decodeNetwork, localToLonLat } from '../packages/shared/src/index.ts'
import {
  SPAWN_POINTS,
  pickSpawnPoint,
  resolveSpawnPoint,
  spawnAnchorXz,
} from '../apps/client/src/game/spawnPoints.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

check('スポーン地点は11件（行幸通り＋10件）', SPAWN_POINTS.length === 11)
check(
  'id が重複しない',
  new Set(SPAWN_POINTS.map((p) => p.id)).size === SPAWN_POINTS.length,
)
check('先頭は従来の行幸通り', SPAWN_POINTS[0].id === 'gyoko')

// rng の区間 [i/11, (i+1)/11) がそのまま i 件目に割り当たる（等確率）
for (let i = 0; i < SPAWN_POINTS.length; i++) {
  const picked = pickSpawnPoint(() => (i + 0.5) / SPAWN_POINTS.length)
  check(`rng 区間 ${i} は ${SPAWN_POINTS[i].id}`, picked.id === SPAWN_POINTS[i].id)
}

const binPath = process.argv[2] ?? 'apps/client/public/data/road/network.bin'
if (!existsSync(binPath)) {
  console.log(`skip 実データ検証（${binPath} がありません）`)
} else {
  const buf = readFileSync(binPath)
  const net = new RoadNetwork(
    decodeNetwork(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)),
  )
  console.log(`network.bin: エッジ ${net.edges.length} 本`)
  for (const point of SPAWN_POINTS) {
    const resolved = resolveSpawnPoint(net, point)
    if (!resolved) {
      check(`${point.id} が実エッジへ解決できる`, false)
      continue
    }
    const e = resolved.edge
    const endDist = Math.min(resolved.s, e.length - resolved.s)
    const sample = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    net.sample(e, resolved.s, RoadNetwork.laneOffset(e, 0), sample)
    const [lon, lat] = localToLonLat(sample.x, sample.z)
    console.log(
      `  ${point.id}: edge ${e.id} ${e.name || '(無名)'} ${e.kind} ` +
        `lanes=${e.lanes} simLanes=${e.simLanes} len=${e.length.toFixed(0)}m ` +
        `s=${resolved.s.toFixed(0)}m 端まで${endDist.toFixed(0)}m ` +
        `lat=${lat.toFixed(6)} lon=${lon.toFixed(6)} 向き=(${sample.dx.toFixed(2)},${sample.dz.toFixed(2)})`,
    )
    check(
      `${point.id} は2車線以上の地上の一般道で交差点から25m以上`,
      e.sim &&
        !e.link &&
        !e.tunnel &&
        e.kind !== 'motorway' &&
        e.simLanes >= 2 &&
        endDist >= 25,
    )

    // タイル常駐の模擬: 粗グラフ（motorway/trunk/primary/secondary＋link）は
    // 全域分、細い道はアンカー中心・半径3,500mに掛かる分だけが常駐する
    const anchor = spawnAnchorXz(point)
    const partial = net.edges.filter((edge) => {
      if (edge.link || ['motorway', 'trunk', 'primary', 'secondary'].includes(edge.kind)) {
        return true
      }
      return Math.hypot(edge.cx - anchor.x, edge.cz - anchor.z) <= 3500 + edge.radius
    })
    const partialResolved = resolveSpawnPoint({ edges: partial } as RoadNetwork, point)
    check(
      `${point.id} はタイル常駐（中心=アンカー）でも同じエッジに解決できる`,
      partialResolved?.edge.id === e.id,
    )
  }
}

if (fail > 0) {
  console.log(`NG ${fail} 件`)
  process.exit(1)
}
console.log('all ok')
