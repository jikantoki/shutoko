/**
 * 標識の誤案内・重なり（Muse38）の検証。
 *
 * - 投影矩形による重なり判定の検証表
 *   （曲線・逆方向・高架上下・トンネル内小型看板・右折レーン側の青看板と入口案内）
 * - 分岐矢印は接続先の実際のずれで決まる（両方向とも左でも右矢印を出さない）
 * - 青看板の流出は直進・左折・右折のどれか1つにだけ入る
 * - 近い分岐が続く首都高で、予告看板が本標識と重なれば予告を間引き、
 *   本標識は残ること。計画後の重なりがゼロであること
 *
 * 使い方: node --experimental-transform-types tools/test-r4-muse38-crowd.ts
 */
import { RoadNetwork, junctionsOf, type EdgeData, type NetworkData, type PointData } from '../packages/shared/src/index.ts'
import { GuideSigns } from '../apps/client/src/game/world/GuideSigns.ts'
import {
  blueExitBucket,
  crowdConflict,
  forkArrow,
  type CrowdBoard,
} from '../apps/client/src/game/world/guideSigns/crowd.ts'

let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++
    console.log(`NG: ${msg}`)
  } else {
    console.log(`OK: ${msg}`)
  }
}

// 板の既定値: 東向き（yaw=0）、緑看板級（幅9m・高さ2.3m・中心高さ約17m＝高架上）
const board = (o: Partial<CrowdBoard> = {}): CrowdBoard => ({
  x: 0, y: 17, z: 0, yaw: 0, w: 9, h: 2.3, ...o,
})

// ---------------------------------------------------------------------
// 1. 投影矩形の検証表
// ---------------------------------------------------------------------
{
  const cases: { name: string; a: CrowdBoard; b: CrowdBoard; conflict: boolean; reason?: string }[] = [
    { name: '同一地点・同方向は物理的に重なる', a: board(), b: board(), conflict: true, reason: 'physical' },
    { name: '予告200m手前と本標識は順に読める', a: board(), b: board({ x: 200 }), conflict: false },
    { name: '20m先に同じ横位置の板は隠れる', a: board(), b: board({ x: 20 }), conflict: true, reason: 'occlusion' },
    { name: '40m先でも投影が大きく重なれば隠れる', a: board(), b: board({ x: 40 }), conflict: true, reason: 'occlusion' },
    { name: '60m先は間隔として許容', a: board(), b: board({ x: 60 }), conflict: false },
    // 平行な隣の道路（横15m）: 中心距離は近いが投影は重ならない
    { name: '平行な隣の道路の板は残る', a: board(), b: board({ z: 15 }), conflict: false },
    // 対向車線の背中合わせ: 両方向の案内として両方残す
    { name: '背中合わせの対向看板は両方残る', a: board(), b: board({ yaw: Math.PI }), conflict: false },
    // 交差方向の板が刺さる形
    { name: '交差方向に板が刺さる形は防ぐ', a: board(), b: board({ yaw: Math.PI / 2 }), conflict: true, reason: 'physical' },
    // 高架の緑看板と、その下の一般道の青看板（中心は同じでも上下に離れる）
    {
      name: '高架上下の板は残る',
      a: board(),
      b: board({ y: 6.2, w: 5.2, h: 2.4 }),
      conflict: false,
    },
    // トンネル内小型看板（高さ1.0m）どうしが同じ場所
    {
      name: 'トンネル内小型看板の同一地点は重なる',
      a: board({ y: 4.9, w: 3.9, h: 1.0 }),
      b: board({ y: 4.9, w: 3.9, h: 1.0 }),
      conflict: true,
      reason: 'physical',
    },
    {
      name: 'トンネル内小型看板の予告200mは残る',
      a: board({ y: 4.9, w: 3.9, h: 1.0 }),
      b: board({ x: 200, y: 4.9, w: 3.9, h: 1.0 }),
      conflict: false,
    },
    // 曲線: 25m先で向きが0.3rad違い、横に1.5mずれる板は投影が重なる
    {
      name: '曲線上で向きの違う近接板は隠れる',
      a: board(),
      b: board({ x: 25, z: 1.5, yaw: 0.3 }),
      conflict: true,
      reason: 'occlusion',
    },
    // 曲線でも横に十分ずれていれば残る
    {
      name: '曲線上で横に離れた板は残る',
      a: board(),
      b: board({ x: 25, z: 14, yaw: 0.3 }),
      conflict: false,
    },
    // 右折レーン側の青看板と入口案内が同じ進入方向で近接する形
    {
      name: '右折レーンの青看板と入口案内が近ければ重なる',
      a: board({ y: 6.2, w: 5.2, h: 2.4 }),
      b: board({ x: 18, z: 2, y: 6.4, w: 6.5, h: 2.6 }),
      conflict: true,
      reason: 'occlusion',
    },
    // 合流部: 本線の緑看板とランプ側の板が横に離れている
    {
      name: '合流ランプ側の板は横に離れていれば残る',
      a: board(),
      b: board({ x: 10, z: 16, yaw: 0.2 }),
      conflict: false,
    },
    // 雨天・夜間でも判定は幾何だけ（発光・反射は表示側の担当）なので同じ結果
    { name: '夜間・雨天でも幾何判定は同じ', a: board(), b: board({ x: 20 }), conflict: true, reason: 'occlusion' },
  ]
  for (const c of cases) {
    const v = crowdConflict(c.a, c.b)
    assert(
      v.conflict === c.conflict && (!c.reason || v.reason === c.reason),
      `${c.name} (conflict=${v.conflict} reason=${v.reason ?? '-'} ratio=${v.overlapRatio.toFixed(2)})`,
    )
    // 対称性: 順序を替えても結論が変わらない
    const r = crowdConflict(c.b, c.a)
    assert(r.conflict === v.conflict, `${c.name}: 順序を替えても同じ`)
  }
}

// ---------------------------------------------------------------------
// 2. 矢印方向と流出振り分け
// ---------------------------------------------------------------------
{
  assert(forkArrow(-20) === 'left', '左へ分かれる分岐は左矢印')
  assert(forkArrow(20) === 'right', '右へ分かれる分岐は右矢印')
  assert(forkArrow(-0.5) === 'up', 'ほぼ直進の分岐は上矢印（板の並びで左右にしない）')
  // 両方向とも左（本線が右へ曲がる等）でも右矢印は出ない
  assert(forkArrow(-30) === 'left' && forkArrow(-8) === 'left', '両方向とも左なら両方左矢印')
  assert(forkArrow(30) === 'right' && forkArrow(8) === 'right', '両方向とも右なら両方右矢印')

  assert(blueExitBucket(-0.6) === 'left', '斜め左の流出は左折だけ（直進と二重に出さない）')
  assert(blueExitBucket(0.6) === 'right', '斜め右の流出は右折だけ')
  assert(blueExitBucket(0) === 'straight', '直進は直進')
  assert(blueExitBucket(-0.5) === 'straight', '境界-0.5は直進（入口案内と同基準）')
  assert(blueExitBucket(2.7) === null, 'Uターンは案内しない')
}

// ---------------------------------------------------------------------
// 3. 近い分岐が続く首都高: 予告が本標識と重なれば予告を間引く
// ---------------------------------------------------------------------
{
  const edges: EdgeData[] = []
  const points: PointData[] = []
  let id = 0
  const road = (
    pts: [number, number][],
    kind: EdgeData['kind'],
    lanes: number,
    from: number,
    to: number,
    o: Partial<EdgeData> = {},
  ): EdgeData => {
    const e: EdgeData = {
      id: id++,
      from,
      to,
      pts: pts.flatMap(([x, z]) => [x, o.bridge ? 12 : 0, z]),
      lanes,
      width: lanes * 3.5 + 1,
      limit: 60,
      kind,
      link: false,
      oneway: true,
      bridge: false,
      tunnel: false,
      next: [],
      ...o,
    }
    edges.push(e)
    return e
  }
  // 本線: -1500 → 分岐A(0) → 220m → 分岐B(220) → 1500。各分岐に左出口ランプ
  const main1 = road([[-1500, 0], [0, 0]], 'motorway', 3, 1, 2, { name: '首都高速都心環状線', ref: 'C1', bridge: true })
  const main2 = road([[0, 0], [220, 0]], 'motorway', 3, 2, 3, { name: '首都高速都心環状線', ref: 'C1', bridge: true })
  const main3 = road([[220, 0], [1500, 0]], 'motorway', 3, 3, 4, { name: '首都高速都心環状線', ref: 'C1', bridge: true })
  const rampA = road([[0, 0], [120, -160], [200, -320]], 'motorway', 1, 2, 5, { link: true, bridge: true, dest: '甲出口方面' })
  const rampB = road([[220, 0], [340, -160], [420, -320]], 'motorway', 1, 3, 6, { link: true, bridge: true, dest: '乙出口方面' })
  road([[200, -320], [200, -700]], 'primary', 2, 5, 7, { name: '甲通り', oneway: false })
  road([[420, -320], [420, -700]], 'primary', 2, 6, 8, { name: '乙通り', oneway: false })
  main1.next = [main2.id, rampA.id]
  main2.next = [main3.id, rampB.id]
  points.push({ kind: 'motorway_junction', x: 0, z: 0, name: '甲出口' })
  points.push({ kind: 'motorway_junction', x: 220, z: 0, name: '乙出口' })
  const exits = [
    { x: 0, z: 0, name: '甲出口', en: 'Ko', ref: '101' },
    { x: 220, z: 0, name: '乙出口', en: 'Otsu', ref: '102' },
  ]
  const net = new RoadNetwork({ version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points } as NetworkData)
  junctionsOf(net)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  let guard = 0
  while (!g.initialPlanned && guard++ < 100000) g.pump(4)
  const specs = (g as unknown as { specs: { kind: string; x: number; z: number; priority?: number }[] }).specs
  const green = specs.filter((s) => s.kind === 'green')
  console.log(
    `  green=${green.length} crowd=${JSON.stringify(g.crowdCounts)} ` +
      `maxStepExclWarmup=${g.progress.maxStepMsExcludingWarmup.toFixed(1)}ms warmup=${g.progress.warmupMs.toFixed(1)}ms`,
  )
  // 本標識（分岐地点 x=0 と x=220）は両方残る
  assert(green.some((s) => Math.abs(s.x) < 1), '分岐Aの本標識が残る')
  assert(green.some((s) => Math.abs(s.x - 220) < 1), '分岐Bの本標識が残る')
  // 分岐Bの200m予告（x=20）は分岐Aの本標識（x=0）と重なるので間引かれる
  assert(!green.some((s) => Math.abs(s.x - 20) < 1), '本標識と重なる予告看板は間引かれる')
  assert(g.crowdCounts.thinnedByKind.green >= 1, '緑看板の間引きが数えられる')
  // 計画後の重なりゼロ（背中合わせ対向を除く判定で）
  let conflicts = 0
  const guide = specs.filter((s) => ['green', 'blue', 'blueDest', 'entrance'].includes(s.kind)) as never[]
  for (let i = 0; i < guide.length; i++) {
    for (let j = i + 1; j < guide.length; j++) {
      const a = guide[i] as { crowdGroup?: string }
      const b = guide[j] as { crowdGroup?: string }
      const v = crowdConflict(guide[i], guide[j])
      if (v.conflict && !(a.crowdGroup && a.crowdGroup === b.crowdGroup && v.reason !== 'physical')) conflicts++
    }
  }
  assert(conflicts === 0, `計画後の重なりゼロ (${conflicts}件)`)
  assert(g.progress.failedJobs === 0, '失敗ジョブなし')
  g.dispose()
}

console.log(failures === 0 ? '\nall OK' : `\n${failures} 件 NG`)
if (failures > 0) process.exit(1)
