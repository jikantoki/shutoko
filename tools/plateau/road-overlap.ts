/**
 * 車道にはみ出した建物を全域で数え、足元を車道に沿って切る（R4 Opus8）。
 *
 *   node tools/plateau/road-overlap.ts <apps/client/public/data> [--write] [--report 出力.json] [--tiles x_z,x_z]
 *   npm run data:road-overlap       … 数えるだけ（建物タイルは変えない）
 *   npm run data:road-overlap:write … bldg/ と bldg2/ を書き換え、店先・看板・外装も合わせる
 *
 * 判定と切り方は roadOverlap.ts、背景と実測は docs/r4-opus8.md。
 *
 * - 建物タイルの後処理なので、描画・当たり判定・店先などの全部に同じ形が効く
 * - 書き換えた後にもう一度実行すると 0 棟になる（何度実行しても同じ結果）
 * - 道路ネットワークを作り直して車道が狭く・遠くなった所は、切った建物が
 *   元に戻らない。その場合は data:bldg で建物タイルを作り直してから実行する
 * - 料金所キャノピー・道路構造物・ランドマークとして描画側が既に消している
 *   棟は、中心と高さで見分ける表（roadStructuresData.ts など）が外れない
 *   ように形を変えない
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ShapeUtils, Vector2 } from 'three'
import { insideLandmarkHide } from '../../apps/client/src/game/world/landmarkRegistry.ts'
import { insideRoadStructure, isRoadStructureBuilding } from '../../apps/client/src/game/world/roadStructuresData.ts'
import { insideTollBoothZone } from '../../apps/client/src/game/world/tollBoothsData.ts'
import { footprintCoversTollZone, triangleHitsTollZoneWide } from '../../apps/client/src/game/world/tollZone.ts'
import { decodeFootprints, decodeMesh, encodeFootprints, encodeMesh, type Footprint } from './bldgTile.ts'
import { loadRoadContext } from './roadContext.ts'
import {
  boxMesh, CLEARANCE, cutMesh, cutRoads, findHits, fixBuilding, freeSegments, polyArea, roadShapes, THRESHOLD, TOP_EXTRA,
  type Fixed, type Hit, type Mesh, type Poly,
} from './roadOverlap.ts'

const args = process.argv.slice(2)
const dataDir = args[0]
if (!dataDir || dataDir.startsWith('--')) {
  console.error('使い方: node tools/plateau/road-overlap.ts <public/data> [--write] [--report 出力.json] [--tiles x_z,...]')
  process.exit(1)
}
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const write = args.includes('--write')
const reportPath = opt('--report')
const only = opt('--tiles')?.split(',')

const t0 = Date.now()
const sec = () => ((Date.now() - t0) / 1000).toFixed(1)

const { segs, kindOf, meta, ground } = loadRoadContext(dataDir)
console.log(`車道の区間 ${segs.count} 本 (${sec()} 秒)`)

/** 描画側（buildingGeometry.ts の LOD1）が既に消している棟か。条件は描画側と同じ */
function hiddenBy(p: Poly, h: number): string | null {
  const xs: number[] = [], zs: number[] = []
  let cx = 0, cz = 0
  for (let i = 0; i < p.length; i += 2) {
    xs.push(p[i]); zs.push(p[i + 1])
    cx += p[i]; cz += p[i + 1]
  }
  cx /= xs.length; cz /= xs.length
  if (insideLandmarkHide(cx, cz)) return 'ランドマーク・大型施設の専用形状に置換'
  if (h > 4 && h <= 22 && (insideTollBoothZone(cx, cz) || xs.some((x, i) => insideTollBoothZone(x, zs[i])) || footprintCoversTollZone(xs, zs))) return '料金所キャノピー'
  if (isRoadStructureBuilding(cx, cz, h)) return '道路構造物の建物化'
  return null
}

const BANDS = [0.05, 0.25, 0.5, 1, 1.5, 2.5, 4]
const bands = () => BANDS.map(() => 0)
const count = (a: number[], depth: number) => BANDS.forEach((v, i) => { if (depth > v) a[i]++ })
interface Case { x: number; z: number; tile: string; h: number; area: number; depth: number; overlap: number; rel: number; road: string; action: string; parts: number }
const before = { hit: bands(), max: 0, area: 0 }
const after = { hit: bands(), max: 0, area: 0 }
const excluded: Record<string, number[]> = {}
/** 除いた重なりの代表例（深い順に各20棟。目視と fixture 用） */
const examples: Record<string, { x: number; z: number; tile: string; h: number; depth: number; rel: number; road: string; poly: Poly }[]> = {}
const example = (reason: string, file: string, b: Footprint, h: Hit) => {
  const list = (examples[reason] ??= [])
  if (list.length >= 20 && h.depth <= list[19].depth) return
  list.push({ x: +h.x.toFixed(1), z: +h.z.toFixed(1), tile: file, h: b.height, depth: +h.depth.toFixed(2), rel: +h.rel.toFixed(1), road: roadName(h), poly: b.poly.map((v) => +v.toFixed(2)) })
  list.sort((p, q) => q.depth - p.depth)
  list.length = Math.min(20, list.length)
}
const byRoad: Record<string, number[]> = {}
const actions: Record<string, number> = {}
const cases: Case[] = []
const left: Case[] = []
const removed = { n: 0, area: 0, maxArea: 0 }
const debris = { n: 0, area: 0 }
let total = 0, duplicates = 0, split = 0, cutArea = 0, changedTiles = 0, cutTriangles = 0
const seen = new Set<string>()
const scratch: number[] = []

const worst = (hits: Hit[]) => hits.reduce((a, b) => (b.depth > a.depth ? b : a))
const roadName = (h: Hit) => meta.kinds[kindOf[segs.edge[h.seg]]]
/** 実際に車道の帯と重なる面積（区間どうしの重なりは二重に数えない） */
function overlapArea(p: Poly, hits: Hit[]): number {
  const rest = cutRoads(p, hits.map((h) => h.seg), segs, 0)
  return rest ? Math.max(0, polyArea(p) - rest.reduce((a, q) => a + polyArea(q), 0)) : 0
}

interface Change { b: Footprint; fix: Fixed; hidden?: boolean }
let hiddenMeshes: Footprint[] = []
/** いま処理しているファイルの、直す前の足元 */
let current: Footprint[] = []
let repaired = 0, strayTriangles = 0, lod2Tiles = 0
/** LOD2 で道路の上が空いていて、切らなかった（一部だけ切った）棟 */
const overhead = { whole: 0, partly: 0, list: [] as { x: number; z: number; tile: string; h: number; area: number }[] }
const bounds = (p: Poly) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < p.length; i += 2) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1])
  }
  return { x0, x1, z0, z1 }
}
const center = (p: Poly): [number, number] => {
  let x = 0, z = 0
  for (let i = 0; i < p.length; i += 2) { x += p[i]; z += p[i + 1] }
  return [(x * 2) / p.length, (z * 2) / p.length]
}

function processFile(file: string): Change[] | null {
  const path = join(dataDir, 'bldg', `${file}.bin`)
  if (!existsSync(path)) return null
  const list = decodeFootprints(readFileSync(path))
  current = list
  const out: Footprint[] = []
  const changes: Change[] = []
  for (const b of list) {
    total++
    const hits = findHits(b.poly, b.height, segs, ground, BANDS[0], scratch)
    if (!hits.length) { out.push(b); continue }
    const real = hits.filter((h) => h.relation === 'hit')
    for (const r of new Set(hits.map((h) => h.relation))) {
      if (r === 'hit') continue
      const w = worst(hits.filter((h) => h.relation === r))
      count((excluded[r] ??= bands()), w.depth)
      example(r, file, b, w)
    }
    if (!real.length) { out.push(b); continue }
    const w = worst(real)
    const hidden = hiddenBy(b.poly, b.height)
    if (hidden) {
      count((excluded[hidden] ??= bands()), w.depth)
      example(hidden, file, b, w)
      out.push(b)
      // 足元は表との照合に要るので残し、LOD2 の三角形だけ外す。描画側は三角形の重心が
      // 足元の中かで消すため、縁の上に立つ側壁が消え残って車道を塞いでいた
      if (!insideLandmarkHide(...center(b.poly))) hiddenMeshes.push(b)
      continue
    }
    count(before.hit, w.depth)
    count((byRoad[roadName(w)] ??= bands()), w.depth)
    before.max = Math.max(before.max, w.depth)
    const overlap = overlapArea(b.poly, real)
    before.area += overlap
    if (w.depth > THRESHOLD) {
      const k = `${Math.round(b.poly[0] * 2)},${Math.round(b.poly[1] * 2)},${b.poly.length}`
      if (seen.has(k)) duplicates++
      else seen.add(k)
    }
    const fix = fixBuilding(b.poly, b.height, segs, ground)
    const area = polyArea(b.poly)
    const entry = (depth: number, ov: number, rel: number, action: string): Case => ({
      x: +w.x.toFixed(1), z: +w.z.toFixed(1), tile: file, h: b.height, area: +area.toFixed(1),
      depth: +depth.toFixed(2), overlap: +ov.toFixed(1), rel: +rel.toFixed(1), road: roadName(w), action, parts: fix?.parts.length ?? 1,
    })
    const parts: Footprint[] = fix ? fix.parts.map((p) => ({ ...b, poly: p.poly, height: p.height })) : [b]
    if (fix) {
      actions[fix.action] = (actions[fix.action] ?? 0) + 1
      if (fix.parts.length > 1) split++
      const kept = parts.reduce((a, p) => a + polyArea(p.poly), 0)
      cutArea += area - kept
      debris.n += fix.debris.length
      debris.area += fix.debris.reduce((a, p) => a + polyArea(p), 0)
      if (fix.action === 'remove') {
        removed.n++
        removed.area += area
        removed.maxArea = Math.max(removed.maxArea, area)
      }
      if (fix.action !== 'fail') changes.push({ b, fix })
      cases.push(entry(w.depth, overlap, w.rel, fix.action))
    }
    // 直した後をもう一度同じ判定に通す（保存形式と同じ f32 に丸めてから）
    let depth = 0, ov = 0
    for (const p of parts) {
      p.poly = Array.from(new Float32Array(p.poly))
      out.push(p)
      const h2 = findHits(p.poly, p.height, segs, ground, 0, scratch).filter((h) => h.relation === 'hit')
      if (!h2.length) continue
      depth = Math.max(depth, worst(h2).depth)
      ov += overlapArea(p.poly, h2)
    }
    if (depth > 0) {
      count(after.hit, depth)
      after.max = Math.max(after.max, depth)
      after.area += ov
      if (depth > THRESHOLD) left.push(entry(depth, ov, w.rel, fix?.action ?? 'none'))
    }
  }
  if (changes.length && write) {
    writeFileSync(path, encodeFootprints(out))
    counts.set(file, out.length)
  }
  if (changes.length) changedTiles++
  return changes
}
const counts = new Map<string, number>()

/**
 * LOD2 の三角形のうち車道を塞ぐもの（食い込みの深さごとの枚数）。
 * 描画側が消している範囲（ランドマーク・料金所など）の三角形は数えない
 */
const lod2Before = bands(), lod2After = bands()
function meshHits(mesh: Mesh, t: number): Hit[] {
  const { pos, idx } = mesh
  const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3
  const p = [pos[a], pos[a + 2], pos[b], pos[b + 2], pos[c], pos[c + 2]]
  const top = Math.max(pos[a + 1], pos[b + 1], pos[c + 1]), low = Math.min(pos[a + 1], pos[b + 1], pos[c + 1])
  const hits = findHits(p, top - TOP_EXTRA, segs, ground, BANDS[0], scratch)
    .filter((h) => h.relation === 'hit' && low < h.rel + CLEARANCE)
  if (!hits.length) return hits
  const x = (p[0] + p[2] + p[4]) / 3, z = (p[1] + p[3] + p[5]) / 3
  if (insideLandmarkHide(x, z)) return []
  if (top <= 22 && (insideTollBoothZone(x, z, true) || triangleHitsTollZoneWide([p[0], p[2], p[4]], [p[1], p[3], p[5]]))) return []
  const s = insideRoadStructure(x, z)
  return s && top <= s.h + 2 ? [] : hits
}

const triangulate = (p: Poly): number[] => {
  const v: Vector2[] = []
  for (let i = 0; i < p.length; i += 2) v.push(new Vector2(p[i], p[i + 1]))
  return ShapeUtils.triangulateShape(v, []).flat()
}

/** LOD2 のタイルから、_h の足元と同じ範囲を切る */
function processMesh(key: string, changes: Change[]): void {
  const path = join(dataDir, 'bldg2', `${key}.bin`)
  if (!existsSync(path)) return
  let tile = decodeMesh(readFileSync(path))
  const { mesh } = tile
  const triCount = mesh.idx.length / 3
  for (let t = 0; t < triCount; t++) {
    const h = meshHits(mesh, t)
    if (h.length) count(lod2Before, worst(h).depth)
  }
  const taken = new Uint8Array(triCount)
  const added: number[] = []
  let dirty = false
  const box = new Float32Array(triCount * 4)
  for (let t = 0; t < triCount; t++) {
    const a = mesh.idx[t * 3] * 3, b = mesh.idx[t * 3 + 1] * 3, c = mesh.idx[t * 3 + 2] * 3
    box[t * 4] = Math.min(mesh.pos[a], mesh.pos[b], mesh.pos[c])
    box[t * 4 + 1] = Math.max(mesh.pos[a], mesh.pos[b], mesh.pos[c])
    box[t * 4 + 2] = Math.min(mesh.pos[a + 2], mesh.pos[b + 2], mesh.pos[c + 2])
    box[t * 4 + 3] = Math.max(mesh.pos[a + 2], mesh.pos[b + 2], mesh.pos[c + 2])
  }
  const own = (p: Poly, clamped = false, reach = 1): number[] => {
    const b = bounds(p)
    const out: number[] = []
    // この棟の三角形: 全部の頂点が足元の中か縁から 1m（ひさし）以内。
    // 座標が切り詰められた棟は、タイルの原点に張り付いた三角形も含める
    for (let t = 0; t < triCount; t++) {
      if (taken[t] || box[t * 4] > b.x1 + 1 || box[t * 4 + 1] < b.x0 - 1 || box[t * 4 + 2] > b.z1 + 1 || box[t * 4 + 3] < b.z0 - 1) continue
      const stuck = clamped && ((b.x0 < tile.originX && box[t * 4] <= tile.originX) || (b.z0 < tile.originZ && box[t * 4 + 2] <= tile.originZ))
      if (stuck || tile.belongs(t, p, reach)) out.push(t)
    }
    for (const t of out) taken[t] = 1
    return out
  }
  const isClamped = (p: Poly) => { const b = bounds(p); return b.x0 < tile.originX || b.z0 < tile.originZ }

  let ox = tile.originX, oz = tile.originZ
  for (const b of current.filter((v) => isClamped(v.poly))) {
    const fix = changes.find((c) => c.b === b)?.fix
    const tris = own(b.poly, true)
    if (!tris.length) continue
    repaired++
    dirty = true
    const seed = mesh.seed[mesh.idx[tris[0] * 3]]
    for (const p of fix ? fix.parts : [b]) {
      for (const v of boxMesh(mesh, p.poly, p.height, seed, triangulate)) added.push(v)
      const q = bounds(p.poly)
      ox = Math.min(ox, Math.floor(q.x0))
      oz = Math.min(oz, Math.floor(q.z0))
    }
  }
  for (const { b, fix: footprintFix, hidden } of changes) {
    if (isClamped(b.poly)) continue
    const tris = own(b.poly, false, hidden ? 0.1 : 1)
    if (!tris.length) continue
    let fix: Fixed | null = footprintFix
    if (!hidden) {
      // 道路の上に浮いている駅・連絡通路は、足元が重なっていても LOD2 では切らない
      const hits = findHits(b.poly, b.height, segs, ground, 0.02).filter((h) => h.relation === 'hit')
      const free = freeSegments(mesh, tris, b.poly, hits, segs)
      if (free.size) {
        fix = fixBuilding(b.poly, b.height, segs, ground, free)
        if (fix) overhead.partly++
        else overhead.whole++
        if (!fix) overhead.list.push({ x: +center(b.poly)[0].toFixed(1), z: +center(b.poly)[1].toFixed(1), tile: key, h: b.height, area: +polyArea(b.poly).toFixed(0) })
      }
      if (!fix || fix.action === 'fail') {
        for (const t of tris) added.push(mesh.idx[t * 3], mesh.idx[t * 3 + 1], mesh.idx[t * 3 + 2])
        continue
      }
    }
    dirty = true
    cutTriangles += tris.length
    if (fix.action === 'remove') continue
    const height = fix.parts[0].height
    if (fix.action === 'lower') {
      // 高架下へ下げた棟は、天端より上の頂点を床版の下へ押し下げる
      for (const t of tris) for (let k = 0; k < 3; k++) {
        const v = mesh.idx[t * 3 + k] * 3 + 1
        mesh.pos[v] = Math.min(mesh.pos[v], height)
      }
    }
    if (fix.action === 'lower' && !fix.cuts.length) for (const t of tris) added.push(mesh.idx[t * 3], mesh.idx[t * 3 + 1], mesh.idx[t * 3 + 2])
    else for (const v of cutMesh(mesh, tris, fix.cuts, b.poly, fix.parts.map((p) => p.poly), height, fix.debris)) added.push(v)
  }
  const idx: number[] = []
  for (let t = 0; t < triCount; t++) if (!taken[t]) idx.push(mesh.idx[t * 3], mesh.idx[t * 3 + 1], mesh.idx[t * 3 + 2])
  for (const v of added) idx.push(v)
  mesh.idx = idx
  tile.originX = ox
  tile.originZ = oz
  // 足元の外へ張り出した屋根・看板枠など、棟に結び付かなかった三角形は1枚ずつ切る。
  // 保存形式（2cm 単位）を通した形で調べ、読み直しても残らないことまで確かめる
  if (dirty) tile = decodeMesh(encodeMesh(tile))
  for (let pass = 0; pass < 8; pass++) {
    const { mesh } = tile
    const n = mesh.idx.length / 3
    const next: number[] = []
    let hit = 0
    for (let t = 0; t < n; t++) {
      const h = meshHits(mesh, t)
      if (!h.length || worst(h).depth <= THRESHOLD) { next.push(mesh.idx[t * 3], mesh.idx[t * 3 + 1], mesh.idx[t * 3 + 2]); continue }
      hit++
      // 2cm の丸めより細くて切れない切れ端は、残さず捨てる
      if (pass >= 3) continue
      for (const v of cutMesh(mesh, [t], roadShapes(h, segs), [], [], 0)) next.push(v)
    }
    if (!hit) break
    if (pass === 0) strayTriangles += hit
    dirty = true
    mesh.idx = next
    tile = decodeMesh(encodeMesh(tile))
  }
  for (let t = 0; t < tile.mesh.idx.length / 3; t++) {
    const h = meshHits(tile.mesh, t)
    if (h.length) count(lod2After, worst(h).depth)
  }
  if (!dirty) return
  lod2Tiles++
  if (write) writeFileSync(path, encodeMesh(tile))
}

const keys = new Set(
  readdirSync(join(dataDir, 'bldg')).filter((f) => f.endsWith('.bin')).map((f) => f.replace(/(_h)?\.bin$/, '')),
)
let done = 0
for (const key of keys) {
  if (only && !only.includes(key)) continue
  processFile(key)
  hiddenMeshes = []
  const lod2 = processFile(`${key}_h`)
  if (lod2) {
    for (const b of hiddenMeshes) lod2.unshift({ b, hidden: true, fix: { action: 'remove', parts: [], cuts: [], debris: [] } })
    processMesh(key, lod2)
  }
  if (++done % 3000 === 0) console.log(`  ${done} / ${keys.size} タイル (${sec()} 秒)`)
}
if (write && counts.size) {
  const path = join(dataDir, 'bldg/index.json')
  const index = JSON.parse(readFileSync(path, 'utf8')) as { tiles: { x: number; z: number; count: number; lod2: number }[] }
  for (const t of index.tiles) {
    t.count = counts.get(`${t.x}_${t.z}`) ?? t.count
    if (t.lod2) t.lod2 = counts.get(`${t.x}_${t.z}_h`) ?? t.lod2
  }
  writeFileSync(path, JSON.stringify(index))
}

// ---- 結果 ----
const row = (a: number[]) => Object.fromEntries(BANDS.map((v, i) => [`>${v}m`, a[i]]))
console.log(`建物 ${total} 棟・${done} タイルを調べました (${sec()} 秒)${write ? '' : '（数えただけ。--write で書き換え）'}`)
console.log('食い込みの深さごとの棟数（描画されている棟だけ）')
console.table({ 修正前: row(before.hit), 修正後: row(after.hit) })
console.log(`重なり面積 ${before.area.toFixed(0)} → ${after.area.toFixed(0)} m²、最大の食い込み ${before.max.toFixed(2)} → ${after.max.toFixed(2)} m`)
console.log('直し方', actions, `分かれた棟 ${split}、切り取った面積 ${cutArea.toFixed(0)} m²、二重登録 ${duplicates}`)
console.log(`捨てた切れ端 ${debris.n}（${debris.area.toFixed(0)} m²）、描かない棟 ${removed.n}（計 ${removed.area.toFixed(0)} m²、最大 ${removed.maxArea.toFixed(0)} m²）、変わるタイル ${changedTiles}、作り直した LOD2 の三角形 ${cutTriangles}`)
console.log('直す対象から除いた重なり'); console.table(Object.fromEntries(Object.entries(excluded).map(([k, v]) => [k, row(v)])))
console.log('修正前の道路の種別ごと'); console.table(Object.fromEntries(Object.entries(byRoad).sort((a, b) => b[1][3] - a[1][3]).slice(0, 20).map(([k, v]) => [k, row(v)])))
{
  console.log('LOD2 の三角形のうち車道を塞ぐ枚数')
  console.table({ 修正前: row(lod2Before), 修正後: row(lod2After) })
  console.log(`道路の上に浮いている（LOD2 は切らない）棟 ${overhead.whole}、一部の道路だけ上が空いている棟 ${overhead.partly}`)
  console.log(`変わる LOD2 タイル ${lod2Tiles}、座標が切り詰められていて箱に置き換えた棟 ${repaired}、棟の外の張り出しを切った三角形 ${strayTriangles}`)
}
if (left.length) { console.log(`残った棟 ${left.length}`); console.table(left.slice(0, 40)) }
if (reportPath) {
  mkdirSync(dirname(reportPath), { recursive: true })
  cases.sort((a, b) => b.depth - a.depth || b.overlap - a.overlap)
  writeFileSync(reportPath, JSON.stringify({ threshold: THRESHOLD, total, bands: BANDS, before, after, excluded, examples, byRoad, actions, split, cutArea, debris, duplicates, removed, left, lod2: { before: lod2Before, after: lod2After }, overhead, cases }))
  console.log(`一覧を書きました: ${reportPath}（${cases.length} 棟）`)
}
