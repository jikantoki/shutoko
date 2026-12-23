/**
 * 全域一括読み込み棚卸し L4（地図UIの定常全件走査）の回帰テスト。
 * 使い方: node tools/test-map-ui-l4.ts
 *
 * - ラベル重なり判定のグリッド化が総当たり O(n²) と同じ配置結果になること
 * - 地図スタイル番号の分岐が MAP_STYLES の定義と一致すること
 * - 渋滞の旧形式（版1）が 65,535 区間超で赤を優先して残すこと
 * - 渋滞の差分形式（版2）全区間が 65,535 区間超でも欠けずに往復すること
 *   （オフライン Worker が使う encodeFull の形式）
 */
import {
  encodeCongestion,
  decodeCongestion,
  encodeCongestionDelta,
  CongestionDecoder,
  type CongestionSegment,
} from '../packages/shared/src/index.ts'
import { LabelPlacer } from '../apps/client/src/game/ui/labelGrid.ts'
import { MAP_STYLES, mapStyleIndex, styleMatches } from '../apps/client/src/game/ui/edgeGrid.ts'
import type { Edge } from '../packages/shared/src/index.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// ---- ラベル重なり: グリッド vs 総当たり ----
let seed = 123456789
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
for (const [w, h, n, spread] of [
  [128, 28, 1500, 1600], // 駅名（dpr=2）
  [140, 32, 800, 1200], // JCT名（dpr=2）
  [64, 14, 3000, 800], // 密集
] as const) {
  const pts: [number, number][] = []
  for (let i = 0; i < n; i++) pts.push([rnd() * spread - 100, rnd() * spread * 0.6 - 50])
  const placedBrute: [number, number][] = []
  const brute: boolean[] = []
  for (const [x, y] of pts) {
    const hit = placedBrute.some(([px, py]) => Math.abs(px - x) < w && Math.abs(py - y) < h)
    brute.push(!hit)
    if (!hit) placedBrute.push([x, y])
  }
  const placer = new LabelPlacer(w, h)
  const grid = pts.map(([x, y]) => placer.tryPlace(x, y))
  check(
    `ラベル判定グリッド=総当たり w=${w} h=${h} n=${n}`,
    grid.every((v, i) => v === brute[i]),
    `配置 ${placedBrute.length}件`,
  )
}
// 境界: ちょうど w 離れていれば置ける（< 判定）、負座標でも壊れない
{
  const p = new LabelPlacer(100, 20)
  check('ラベル境界（同位置は不可・ちょうど幅は可・負座標）',
    p.tryPlace(-500, -500) && !p.tryPlace(-500, -500) && p.tryPlace(-400, -500) && !p.tryPlace(-401, -500))
}

// ---- 地図スタイル番号 ----
{
  const kinds = ['service', 'residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway', 'footway', 'path']
  let ok = true
  for (const kind of kinds) {
    for (const link of [false, true]) {
      for (const showMinor of [false, true]) {
        const e = { kind, link } as Edge
        let expect = -1
        for (let i = 0; i < MAP_STYLES.length; i++) {
          const st = MAP_STYLES[i]
          if (st.minor && !showMinor) continue
          if (styleMatches(st, e)) { expect = i; break }
        }
        if (mapStyleIndex(kind, link, showMinor) !== expect) ok = false
      }
    }
  }
  check('mapStyleIndex が MAP_STYLES 定義と一致', ok)
}

// ---- 渋滞符号化の上限 ----
{
  // 黄色 70,000 + 赤 10,000（赤は後ろに置く。並び順切り捨てだと赤が全部落ちる形）
  const segs: CongestionSegment[] = []
  for (let i = 0; i < 70000; i++) segs.push({ edge: i, bin: 0, level: 1 })
  for (let i = 0; i < 10000; i++) segs.push({ edge: 100000 + i, bin: 1, level: 2 })

  const legacy = decodeCongestion(encodeCongestion(segs))
  const legacyRed = legacy.filter((s) => s.level === 2).length
  check('旧形式は65,535区間で頭打ち', legacy.length === 65535, `${legacy.length}件`)
  check('旧形式の切り捨ては赤を全部残す', legacyRed === 10000, `赤${legacyRed}件`)

  const small = segs.slice(0, 100)
  const legacySmall = decodeCongestion(encodeCongestion(small))
  check('旧形式は上限内では並び・内容そのまま',
    legacySmall.length === 100 && legacySmall.every((s, i) => s.edge === small[i].edge && s.level === small[i].level))

  // 版2全区間（encodeFull と同じ形式）は上限なしで全件往復する
  const dec = new CongestionDecoder()
  const full = dec.apply(encodeCongestionDelta(segs, null).buf)
  const fullRed = full.filter((s) => s.level === 2).length
  check('版2全区間は80,000区間でも欠けない', full.length === 80000 && fullRed === 10000,
    `${full.length}件・赤${fullRed}件`)
}

console.log(failures === 0 ? '全てOK' : `${failures}件NG`)
process.exit(failures === 0 ? 0 : 1)
