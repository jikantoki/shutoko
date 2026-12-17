/**
 * デッドロック解析ヘルパー（tools/deadlock-analysis.ts）の合成データ検証。
 * 実データなしで、地域フィルタ・停止継続追跡（ID再利用/実体化の切り直し）・
 * 待ち閉路検出・jam環検出・旧JSON比較の互換を確認する。
 *
 * 使い方: node tools/test-deadlock-analysis.ts
 */
import {
  AREA_PRESETS,
  DeadlockAnalyzer,
  areaPreset,
  buildWaitEdges,
  compareDeadlockLines,
  findJamRings,
  findWaitCycles,
  jamOccupancy,
  parseNearArg,
  parseRegionArg,
  regionContains,
  type DensityCellSample,
  type VehicleSample,
} from './deadlock-analysis.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

function veh(partial: Partial<VehicleSample> & { id: number }): VehicleSample {
  return {
    key: `ground:${partial.id}`,
    sim: 'ground',
    edge: 0,
    next: -1,
    lane: 0,
    s: 0,
    edgeLength: 100,
    v: 0,
    held: false,
    stuck: 0,
    odo: 0,
    x: 0,
    z: 0,
    lat: 35.67,
    lon: 139.76,
    inRegion: true,
    length: 5,
    ...partial,
  }
}

function cell(partial: Partial<DensityCellSample> & { edge: number; bin: number }): DensityCellSample {
  return {
    key: `ground:${partial.edge}:${partial.bin}`,
    sim: 'ground',
    count: 0,
    speed: 0,
    lat: 35.67,
    lon: 139.76,
    s0: partial.bin * 150,
    s1: partial.bin * 150 + 150,
    lanes: 2,
    inRegion: true,
    downstream: [],
    ...partial,
  }
}

// --- 地域フィルタ ---
const ginza = areaPreset('ginza')
assert(regionContains(ginza, AREA_PRESETS.ginza.lat, AREA_PRESETS.ginza.lon), '銀座プリセット中心は地域内')
assert(!regionContains(ginza, 35.7, 139.76), '銀座から北へ3km超は地域外')
assert(regionContains(ginza, 35.7, 139.76, 2000), 'マージンを足せば地域内に入る')
const bbox = parseRegionArg('35.68,139.77,35.66,139.75')
assert(bbox.kind === 'bbox' && bbox.lat0 === 35.66 && bbox.lon1 === 139.77, '--region は順序を正規化する')
assert(regionContains(bbox, 35.67, 139.76) && !regionContains(bbox, 35.69, 139.76), 'bbox の内外判定')
const near = parseNearArg('35.6738,139.7498,1200')
assert(regionContains(near, 35.6738, 139.7498), '--near 中心は地域内')
let threw = false
try {
  areaPreset('shibuya')
} catch {
  threw = true
}
assert(threw, '未知の --area はエラーになる')

// --- 待ち閉路: 4エッジ環状路で各車が次エッジ先頭の車を待つ ---
// エッジ i（長さ100m）の終点付近 s=95 に車 i、次エッジは (i+1)%4。
// 次エッジ先頭にも車がいる形にするため、各エッジに s=8 の車も置く。
// s=8 の車は同車線先行車（s=95、車間82m）が遠いので待たない。
// → 閉路にはならないはず。閉路にするには全車が詰まっている必要がある。
{
  const vs: VehicleSample[] = []
  for (let i = 0; i < 4; i++) {
    vs.push(veh({ id: i * 2, edge: i, next: (i + 1) % 4, s: 8, x: i * 100 }))
    vs.push(veh({ id: i * 2 + 1, edge: i, next: (i + 1) % 4, s: 95, x: i * 100 + 87 }))
  }
  const edges = buildWaitEdges(vs, { waitSpeed: 2, waitGapM: 25 })
  // s=95 の車は次エッジ先頭 s=8 の車を待つ（車間 = 5+8-5=8m）
  assert(edges.get('ground:1')?.[0] === 'ground:2', '次エッジ先頭の最後尾への待ち辺が張れる')
  assert(findWaitCycles(vs, { waitSpeed: 2, waitGapM: 25 }).length === 0, '列が途切れていれば閉路なし')
}
{
  // 全エッジが車間10mで埋まった環状路 → 全車が1つの閉路
  const vs: VehicleSample[] = []
  let id = 0
  for (let e = 0; e < 4; e++) {
    for (const s of [10, 25, 40, 55, 70, 85, 97]) {
      vs.push(veh({ id: id++, edge: e, next: (e + 1) % 4, s, x: e * 100 + s }))
    }
  }
  const cycles = findWaitCycles(vs, { waitSpeed: 2, waitGapM: 25 })
  assert(cycles.length === 1 && cycles[0].size === 28, `環状の詰まりは1閉路28台（実際 ${cycles.length}件/${cycles[0]?.size}台）`)
  assert(cycles[0].edgeCount === 4, '閉路のエッジ数が取れる')
  // 1台だけ速く走っていれば、その車は待たないので閉路は切れる
  vs[0].v = 8
  assert(findWaitCycles(vs, { waitSpeed: 2, waitGapM: 25 }).length === 0, '動いている車がいれば閉路は切れる')
  // 車間が広ければ待たない
  vs[0].v = 0
  assert(findWaitCycles(vs, { waitSpeed: 2, waitGapM: 5 }).length === 0, '車間しきい値を狭めれば閉路なし')
}

// --- 停止継続・低進捗継続・ID再利用の切り直し ---
{
  const an = new DeadlockAnalyzer({ regionLabel: 'テスト' })
  const stoppedCar = (t: number, odo = 100) =>
    veh({ id: 1, edge: 0, s: 50, v: 0, odo, x: 50, stuck: t })
  for (let t = 0; t <= 70; t++) an.sample(t, [stoppedCar(t)], [])
  let sum = an.summary()
  assert(sum.stopped.finalMaxSec === 70, `停止継続70秒を追跡（実際 ${sum.stopped.finalMaxSec}）`)
  assert((sum.stopped.finalOver['60'] ?? 0) === 1, '60秒超に1台入る')
  assert(sum.stuck.peakMax === 70, 'stuck 最大値を記録する')
  // ID再利用（odo が巻き戻る）→ 継続は切り直される
  an.sample(71, [veh({ id: 1, edge: 9, s: 10, v: 0, odo: 0, x: 5000 })], [])
  sum = an.summary()
  assert(sum.stopped.finalMaxSec === 0, 'odo巻き戻し（実体化/再スポーン）で継続を切り直す')
  assert(sum.stopped.peakMaxSec === 70, 'ピークは切り直し後も残る')
  // サンプル欠落（密度戻し）後に同じIDで戻っても継続しない
  an.sample(72, [], [])
  an.sample(73, [stoppedCar(73)], [])
  assert(an.summary().stopped.finalMaxSec === 0, '欠落後の再出現は新しい継続')
  // 動き出したら停止継続は終わるが、低進捗は10m進むまで続く
  const an2 = new DeadlockAnalyzer()
  for (let t = 0; t <= 30; t++) an2.sample(t, [veh({ id: 2, v: 0, odo: 0, x: 0 })], [])
  // 時速約2km/hで這う（v=0.6 > stopSpeed 0.5）。30秒で18m進む
  for (let t = 31; t <= 60; t++) {
    const moved = (t - 30) * 0.6
    an2.sample(t, [veh({ id: 2, v: 0.6, odo: moved, x: moved })], [])
  }
  const sum2 = an2.summary()
  assert(sum2.stopped.finalMaxSec === 0, '這い出したら停止継続は終わる')
  assert(sum2.lowProgress.peakMaxSec >= 40, `低進捗継続は這っている間も伸びる（ピーク ${sum2.lowProgress.peakMaxSec}秒）`)
  assert(sum2.lowProgress.finalMaxSec < 20, '10m進むごとに低進捗は切り直される')
}

// --- jam 張り付きと環 ---
{
  // セル長150m×2車線の jam容量 = 37.5台。count=35 → 占有率0.933
  const jammed = cell({ edge: 0, bin: 0, count: 35 })
  assert(Math.abs(jamOccupancy(jammed) - 35 / 37.5) < 1e-9, 'jam占有率の推定式')
  const ring: DensityCellSample[] = []
  for (let e = 0; e < 4; e++) {
    ring.push(cell({ edge: e, bin: 0, count: 35, downstream: [`ground:${(e + 1) % 4}:0`] }))
  }
  const rings = findJamRings(ring, 0.85)
  assert(rings.length === 1 && rings[0].size === 4, '下流関係の環を検出する')
  ring[2].count = 10 // 1セル空けば環は切れる
  assert(findJamRings(ring, 0.85).length === 0, '空いたセルがあれば環は切れる')
  // 張り付き継続時間
  const an = new DeadlockAnalyzer()
  const cells = [cell({ edge: 0, bin: 0, count: 35, downstream: [] })]
  for (let t = 0; t <= 65; t++) an.sample(t, [], cells)
  const sum = an.summary()
  assert(sum.jam.cellDuration.finalMaxSec === 65, `jamセル継続65秒（実際 ${sum.jam.cellDuration.finalMaxSec}）`)
  assert(sum.jam.peakCellsHi === 1 && sum.jam.peakCellsLo === 1, 'jam張り付きセル数を数える')
  an.sample(66, [], [cell({ edge: 0, bin: 0, count: 5 })])
  assert(an.summary().jam.cellDuration.finalMaxSec === 0, '占有率が下がれば継続は終わる')
}

// --- 閉路の存在時間・時系列 ---
{
  const an = new DeadlockAnalyzer()
  const ringVs = (): VehicleSample[] => {
    const vs: VehicleSample[] = []
    let id = 0
    for (let e = 0; e < 4; e++) {
      for (const s of [10, 25, 40, 55, 70, 85, 97]) {
        vs.push(veh({ id: id++, edge: e, next: (e + 1) % 4, s, x: e * 100 + s, odo: 1000 }))
      }
    }
    return vs
  }
  for (let t = 0; t <= 10; t++) an.sample(t, ringVs(), [])
  an.sample(11, [], [])
  const sum = an.summary()
  assert(sum.cycles.peakVehicles === 28, '閉路の巻き込まれ台数ピーク')
  assert(sum.cycles.longestPresentSec === 10, `閉路の最長連続10秒（実際 ${sum.cycles.longestPresentSec}）`)
  assert(sum.series.length === 12 && sum.buckets.length > 0, '時系列と推移バケットが出る')
  // 暖機（record=false）はピーク・時系列に入らないが継続時間の土台になる
  const an2 = new DeadlockAnalyzer()
  for (let t = 0; t <= 100; t++) an2.sample(t, [veh({ id: 1, v: 0, odo: 0 })], [], { record: false })
  an2.sample(101, [veh({ id: 1, v: 0, odo: 0 })], [])
  const sum2 = an2.summary()
  assert(sum2.samples === 1 && sum2.stopped.finalMaxSec === 101, '暖機中の停止も継続時間に含まれる')
}

// --- 旧JSON比較の互換 ---
{
  const an = new DeadlockAnalyzer({ regionLabel: '銀座' })
  an.sample(0, [veh({ id: 1, v: 0 })], [])
  const sum = an.summary()
  assert(compareDeadlockLines(undefined, undefined).length === 1, '両方旧形式でも落ちない')
  assert(compareDeadlockLines(undefined, sum).length > 1, '旧形式→新形式でも落ちない')
  assert(compareDeadlockLines(sum, undefined).length > 1, '新形式→旧形式でも落ちない')
  const diff = compareDeadlockLines(sum, sum)
  assert(diff.some((l) => l.includes('待ち閉路')), '新形式同士はデッドロック指標の差が出る')
}

console.log('全テスト合格')
