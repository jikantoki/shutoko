/**
 * 建物タイルとは別に描かれる形（大型施設の外装・ランドマーク）も、車道に沿って切る。
 *
 *   node tools/plateau/refit-shells.ts <apps/client/public/data> <landmarkFit.ts> [--write]
 *   （npm run data:road-overlap:write が続けて実行する）
 *
 * 建物の足元だけを切ると、その上にかぶせた外装の殻が車道に残る。判定と切り方は
 * 建物と同じ roadOverlap.ts。分かれた場合は一番大きい部分だけを外装にする
 * （下の建物は切った形のまま残るので、残りの部分が空き地になることはない）。
 * ランドマークは PLATEAU の建物を隠して置き換えているため、面積が KEEP を下回る
 * ほど切れるものは触らずに数だけ出す。隠す範囲（hide）は元の形のまま保つ。
 *
 * landmark-fit.ts は施設内の道（service）を対象にせず 1m までのかかりも許すので、
 * data:landmarks・data:large を作り直した後はこれも実行すること。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadRoadContext } from './roadContext.ts'
import { findHits, fixBuilding, polyArea, THRESHOLD, type Poly } from './roadOverlap.ts'

const KEEP = 0.75
const [dataDir, fitPath] = process.argv.slice(2)
const write = process.argv.includes('--write')
if (!dataDir || !fitPath) {
  console.error('使い方: node tools/plateau/refit-shells.ts <public/data> <landmarkFit.ts> [--write]')
  process.exit(1)
}
const { segs, ground } = loadRoadContext(dataDir)
const BANDS = [0.05, 0.25, 0.5, 1, 2.5]
const stat: Record<string, number[]> = {}
const depthOf = (p: Poly, h: number) => findHits(p, h, segs, ground, 0, []).reduce((m, v) => (v.relation === 'hit' ? Math.max(m, v.depth) : m), 0)
const add = (k: string, d: number) => BANDS.forEach((b, i) => { if (d > b) (stat[k] ??= BANDS.map(() => 0))[i]++; else stat[k] ??= BANDS.map(() => 0) })
const r1 = (p: Poly) => p.map((v) => Math.round(v * 10) / 10)
const skipped: string[] = []

/** 切った形（切る必要がなければ null、切りすぎなら 'skip'） */
function cut(p: Poly, h: number, keep: number): Poly | 'skip' | null {
  if (depthOf(p, h) <= THRESHOLD) return null
  const f = fixBuilding(p, h, segs, ground)
  if (!f || !f.parts.length || f.action === 'fail') return 'skip'
  const best = f.parts.map((v) => v.poly).reduce((a, b) => (polyArea(b) > polyArea(a) ? b : a))
  return polyArea(best) < polyArea(p) * keep ? 'skip' : r1(best)
}

type Large = { name: string; h: number; shellH?: number; poly: Poly }
type LargeFit = { x: number; z: number; poly: Poly | null; hide?: Poly }
type LandmarkFit = { x: number; z: number; height?: number; poly?: Poly; hide?: Poly[] }
const { LARGE_FIT, LANDMARK_FIT } = (await import(pathToFileURL(fitPath).href)) as {
  LARGE_FIT: LargeFit[]
  LANDMARK_FIT: Record<string, LandmarkFit | null>
}
const fitted = (b: Large) => LARGE_FIT.some((f) => Math.abs(f.x - b.poly[0]) < 0.05 && Math.abs(f.z - b.poly[1]) < 0.05)

// ---- 大型施設（large.json と1kmタイル）。頂点の列だけを書き換える ----
const largeFiles = ['facilities/large.json']
const tileDir = 'facilities/large-tiles'
if (existsSync(join(dataDir, tileDir))) for (const f of readdirSync(join(dataDir, tileDir))) if (f !== 'manifest.json') largeFiles.push(`${tileDir}/${f}`)
for (const f of largeFiles) {
  const path = join(dataDir, f)
  let text = readFileSync(path, 'utf8')
  const list = (JSON.parse(text) as { buildings?: Large[] }).buildings ?? []
  const kind = f.includes('tiles') ? '大型施設（タイル）' : '大型施設'
  let changed = false
  for (const b of list) {
    if (fitted(b)) continue
    const h = Math.min(b.h, b.shellH ?? b.h)
    add(`${kind} 前`, depthOf(b.poly, h))
    const q = cut(b.poly, h, 0)
    if (q === 'skip') skipped.push(`${kind} ${b.name}`)
    if (q && q !== 'skip') {
      const sep = text.includes(b.poly.join(', ')) ? ', ' : ','
      const from = `[${b.poly.join(sep)}]`
      if (!text.includes(from)) throw new Error(`${f}: ${b.name} の形が見つかりません`)
      text = text.replace(from, `[${q.join(sep)}]`)
      changed = true
    }
    add(`${kind} 後`, depthOf(q && q !== 'skip' ? q : b.poly, h))
  }
  if (changed && write) writeFileSync(path, text)
}

// ---- 生成済みの表（1行1件）。該当する行だけを作り直す ----
let ts = readFileSync(fitPath, 'utf8')
const replaceLine = (start: string, next: string) => {
  const i = ts.indexOf(start)
  if (i < 0) throw new Error(`landmarkFit.ts に ${start} の行がありません`)
  ts = ts.slice(0, i) + next + ts.slice(ts.indexOf('\r\n', i) >= 0 ? ts.indexOf('\r\n', i) : ts.indexOf('\n', i))
}
for (const [name, f] of Object.entries(LANDMARK_FIT)) {
  if (!f?.poly) continue
  const abs = f.poly.map((v, i) => v + (i % 2 ? f.z : f.x))
  const h = f.height ?? 20
  add('ランドマーク 前', depthOf(abs, h))
  const q = cut(abs, h, KEEP)
  if (q === 'skip') skipped.push(`ランドマーク ${name}`)
  if (q && q !== 'skip') {
    const next = { ...f, poly: r1(q.map((v, i) => v - (i % 2 ? f.z : f.x))), hide: f.hide ?? [r1(abs)] }
    replaceLine(`  ${JSON.stringify(name)}: {`, `  ${JSON.stringify(name)}: ${JSON.stringify(next)},`)
  }
  add('ランドマーク 後', depthOf(q && q !== 'skip' ? q : abs, h))
}
for (const f of LARGE_FIT) {
  if (!f.poly) continue
  add('大型施設（切り直し済み） 前', depthOf(f.poly, 20))
  const q = cut(f.poly, 20, 0)
  if (q && q !== 'skip') replaceLine(`  {"x":${f.x},"z":${f.z},"poly":[`, `  ${JSON.stringify({ ...f, poly: q })},`)
  add('大型施設（切り直し済み） 後', depthOf(q && q !== 'skip' ? q : f.poly, 20))
}
console.table(Object.fromEntries(Object.entries(stat).map(([k, v]) => [k, Object.fromEntries(BANDS.map((b, i) => [`>${b}m`, v[i]]))])))
if (skipped.length) console.log(`切ると形が保てないため触らなかったもの ${skipped.length}: ${[...new Set(skipped)].join('、')}`)
if (write) writeFileSync(fitPath, ts)
console.log(write ? '書き換えました' : '数えただけ。--write で書き換え')
