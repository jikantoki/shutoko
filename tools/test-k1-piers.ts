/**
 * K1 橋脚・桁格上げ（roadStructures.ts の純粋関数）の検証。
 * 支間→桁高の単調性と頭打ち、頭部の張り出し、箱桁リブ数、
 * 橋脚ごとの明暗分布の決定性を数値で確かめる。
 *
 * 使い方: node tools/test-k1-piers.ts
 */
import {
  BOX_RIB_STEP,
  GIRDER_BASE_DEPTH,
  GIRDER_DEPTH_BOUNDS,
  GIRDER_HAUNCH_AMP,
  PIER_STEP,
  boxGirderSection,
  boxRibPositions,
  girderDepthAt,
  girderDepthForSpan,
  girderKindForEdge,
  girderSpanForEdge,
  pierCapPlan,
  pierShaftAcross,
  pierStreakPlan,
  pierTintPlan,
  type PierKind,
} from '../apps/client/src/game/world/roadStructures.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// ---- 支間→桁高: 単調非減少で、上下限に頭打ち ----
for (const motorway of [true, false]) {
  const b = motorway ? GIRDER_DEPTH_BOUNDS.motorway : GIRDER_DEPTH_BOUNDS.ground
  let prev = -Infinity
  let mono = true
  let bounded = true
  for (let span = 0; span <= 120; span += 2) {
    const d = girderDepthForSpan(span, motorway)
    if (d < prev - 1e-9) mono = false
    if (d < b.min - 1e-9 || d > b.max + 1e-9) bounded = false
    prev = d
  }
  check(`桁高は支間に対して単調（motorway=${motorway}）`, mono)
  check(`桁高は上下限内（motorway=${motorway}）`, bounded)
  check(
    `長い支間ほど深い（motorway=${motorway}）`,
    girderDepthForSpan(54, motorway) > girderDepthForSpan(28, motorway),
  )
  check(
    `支間36m付近は従来値の近く（motorway=${motorway}）`,
    Math.abs(girderDepthForSpan(36, motorway) - (motorway ? GIRDER_BASE_DEPTH.motorway : GIRDER_BASE_DEPTH.ground)) < 0.12,
  )
}

// ---- 設計支間・桁形式の分布と決定性 ----
{
  const spans = new Map<number, number>()
  let boxMw = 0
  let boxGround = 0
  const N = 4000
  for (let id = 0; id < N; id++) {
    const sp = girderSpanForEdge(id, true)
    spans.set(sp, (spans.get(sp) ?? 0) + 1)
    if (girderKindForEdge(id, true, 10.5) === 'box') boxMw++
    if (girderKindForEdge(id, false, 10.5) === 'box') boxGround++
  }
  check(`設計支間は4段階に分かれる ${[...spans.entries()].map(([k, v]) => `${k}m:${v}`).join(' ')}`, spans.size === 4)
  check(`箱桁は高速で約38% (${boxMw}/${N})`, boxMw / N > 0.3 && boxMw / N < 0.46)
  check(`箱桁は一般道橋で約55% (${boxGround}/${N})`, boxGround / N > 0.47 && boxGround / N < 0.63)
  check('狭いランプは鋼桁のまま', [0, 1, 2, 3, 4].every((id) => girderKindForEdge(id, true, 6) === 'steel'))
  check('支間・形式は決定的', girderSpanForEdge(42, true) === girderSpanForEdge(42, true)
    && girderKindForEdge(42, true, 10.5) === girderKindForEdge(42, true, 10.5))
}

// ---- 位置ごとの桁高: 端は従来値、支点でハンチ、範囲内 ----
for (const motorway of [true, false]) {
  const b = motorway ? GIRDER_DEPTH_BOUNDS.motorway : GIRDER_DEPTH_BOUNDS.ground
  const base = motorway ? GIRDER_BASE_DEPTH.motorway : GIRDER_BASE_DEPTH.ground
  for (const kind of ['steel', 'box'] as const) {
    let bounded = true
    for (let id = 0; id < 200; id += 7) {
      for (let s = 0; s <= 720; s += 3) {
        const d = girderDepthAt(id, s, 0, 720, motorway, kind, true)
        if (d < b.min - 1e-9 || d > b.max * (1 + GIRDER_HAUNCH_AMP[kind]) + 1e-9) bounded = false
      }
    }
    check(`桁高（位置別）は範囲内 motorway=${motorway} ${kind}`, bounded)
    // エッジ端では従来の固定値に戻る（隣エッジと段差なし）
    check(
      `エッジ端は従来値 motorway=${motorway} ${kind}`,
      Math.abs(girderDepthAt(9, 0, 0, 720, motorway, kind, true) - base) < 1e-9
      && Math.abs(girderDepthAt(9, 720, 0, 720, motorway, kind, true) - base) < 1e-9,
    )
    // 支点（36m倍数）は径間中央より深い（ハンチ）。detail のときだけ
    const atPier = girderDepthAt(9, 360, 0, 720, motorway, kind, true)
    const midSpan = girderDepthAt(9, 360 + PIER_STEP / 2, 0, 720, motorway, kind, true)
    check(`支点上ハンチ motorway=${motorway} ${kind} (${atPier.toFixed(3)} > ${midSpan.toFixed(3)})`, atPier > midSpan)
    const flatPier = girderDepthAt(9, 360, 0, 720, motorway, kind, false)
    const flatMid = girderDepthAt(9, 360 + PIER_STEP / 2, 0, 720, motorway, kind, false)
    check(`低画質はハンチなし motorway=${motorway} ${kind}`, Math.abs(flatPier - flatMid) < 1e-9)
  }
}

// ---- 箱桁断面と横リブ ----
for (const w of [6.5, 8, 10.5, 14, 21]) {
  const sec = boxGirderSection(w)
  check(
    `箱桁断面 幅${w}m（下フランジ<上端<床版端）`,
    sec.bottomHalf < sec.topHalf && sec.topHalf < w / 2 && sec.bottomHalf >= 0.8,
  )
}
{
  const ribs = boxRibPositions(0, 150)
  check(`横リブは150mで${ribs.length}本（6m間隔）`, ribs.length === 25)
  check('横リブは支点（36m倍数）と重ならない', ribs.every((s) => s % PIER_STEP !== 0))
  check('横リブ間隔は一定', ribs.every((s, i) => i === 0 || s - ribs[i - 1] === BOX_RIB_STEP))
  // piece 分割しても欠け・二重がない
  const pieces = [...boxRibPositions(0, 62), ...boxRibPositions(62, 150)]
  check('横リブは区間分割で一致', pieces.join() === ribs.join())
}

// ---- 橋脚頭部の張り出し: 上端・下端とも柱より広い ----
for (const kind of ['wall', 'twin', 'round', 't'] as PierKind[]) {
  for (const across of [2.25, 3.0, 3.5]) {
    const shaft = pierShaftAcross(kind, across)
    const cap = pierCapPlan(across, shaft)
    check(
      `頭部張り出し ${kind} across=${across}（上端${cap.length.toFixed(2)} 下端${cap.bottomLength.toFixed(2)} 柱${shaft.toFixed(2)}）`,
      cap.length > shaft && cap.bottomLength > shaft && cap.overhang >= 0.6
      && cap.lipLength > cap.length && cap.lipThickness > cap.thickness,
    )
  }
}

// ---- 雨垂れ面: 箱断面だけ2面、寸法は上限内 ----
{
  check('T形・壁式は雨垂れ面2面', pierStreakPlan('t', 3.5, 9).count === 2 && pierStreakPlan('wall', 3.5, 9).count === 2)
  check('円柱・2柱式は雨垂れ面なし', pierStreakPlan('round', 3.5, 9).count === 0 && pierStreakPlan('twin', 3.5, 9).count === 0)
  const st = pierStreakPlan('wall', 3.5, 30)
  check('雨垂れ面の寸法は上限内', st.width <= 1.7 && st.height <= 4.5 && st.height >= 1.2)
}

// ---- 明暗（面単位）: 決定性・範囲・分布・面ごとの差 ----
{
  const a = pierTintPlan(123, 45)
  const b = pierTintPlan(123, 45)
  check('明暗は決定的', JSON.stringify(a) === JSON.stringify(b))

  const parts = ['shaft', 'lower', 'cap', 'footing', 'faceFront', 'faceBack'] as const
  const sums = Object.fromEntries(parts.map((k) => [k, 0])) as Record<(typeof parts)[number], number>
  let inRange = true
  let faceDiff = 0
  let lowerDarker = 0
  const N = 4000
  for (let i = 0; i < N; i++) {
    const t = pierTintPlan(i * 3 + 1, i)
    for (const k of parts) {
      sums[k] += t[k][0]
      for (const v of t[k]) if (v < 0.5 || v > 1.02) inRange = false
      // 汚れは茶〜灰（R>=G>=B）で、色が転ばない
      if (!(t[k][0] >= t[k][1] && t[k][1] >= t[k][2])) inRange = false
    }
    if (Math.abs(t.faceFront[0] - t.faceBack[0]) > 0.02) faceDiff++
    if (t.lower[0] < t.shaft[0]) lowerDarker++
  }
  check('明暗は0.5〜1.02で色が転ばない', inRange)
  const mean = (k: (typeof parts)[number]) => sums[k] / N
  console.log(`  明暗の平均: 柱${mean('shaft').toFixed(3)} 下部${mean('lower').toFixed(3)} 頭部${mean('cap').toFixed(3)} フーチング${mean('footing').toFixed(3)} 前面${mean('faceFront').toFixed(3)} 背面${mean('faceBack').toFixed(3)}`)
  check('下部・フーチング・雨垂れ面は柱より暗い平均',
    mean('lower') < mean('shaft') && mean('footing') < mean('lower') && mean('faceFront') < mean('shaft'))
  check(`前後面で明暗が違う橋脚が多い (${faceDiff}/${N})`, faceDiff / N > 0.8)
  check(`下部が柱より暗い橋脚が多い (${lowerDarker}/${N})`, lowerDarker / N > 0.75)
  // 橋脚同士のばらつき（標準偏差が十分ある）
  const vals: number[] = []
  for (let i = 0; i < N; i++) vals.push(pierTintPlan(i * 3 + 1, i).shaft[0])
  const m = vals.reduce((x, y) => x + y, 0) / N
  const sd = Math.sqrt(vals.reduce((x, y) => x + (y - m) ** 2, 0) / N)
  check(`柱の明暗のばらつき sd=${sd.toFixed(3)}`, sd > 0.04 && sd < 0.09)
}

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
