/**
 * 出荷済み network.bin の立体交差・横重なりの高さ離隔を、再生成なしで検査するオフライン検査器。
 *
 * 高さソルバー（tools/road/heights.ts）は生成時にしか動かず、未解決の場所は
 * DEBUG_HEIGHTS のログにしか出なかった。ここでは network.bin だけから
 * 「交差点でつながっていないのに平面上で交わる2本」と「ほぼ平行に横へ重なる2本」を
 * 見つけ直し、交差角・上下関係・必要離隔・不足量・近傍勾配を一覧化する。
 *
 * network.bin には OSM の layer・高さの目安（rel）が残っていないため、
 * 上下の「意図」は判定できない。上下は実際の高さで決め、構造物（橋・トンネル・
 * motorway）が相手より下にある／トンネルが上にあるものは「上下取り違え疑い」
 * として別分類する。平面交差（どちらも構造物でない）と、道路網をたどって
 * 近くでつながる合流・分岐（交差150m以内／重なり300m以内）は除外する。
 * 必要離隔はソルバーと同じ（6m、motorwayどうし6.5m、トンネル7m）。
 * ただしトンネル出入口付近の緩和（出入口から60mで7m）は、出入口の位置が
 * bin から分からないため適用しない。その分、トンネル交差の不足は多めに出る。
 *
 * 使い方:
 *   node tools/road/audit-heights.ts [network.bin] [--top 50] [--json out.json]
 * 既定は apps/client/public/data/road/network.bin。全域（約180万エッジ）では
 * 復号と走査で数十秒〜数分かかり、ヒープも数GB使うことがあるため、
 * 必要なら node --max-old-space-size=8192 を付ける。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { localToLonLat } from '../../packages/shared/src/geo.ts'
import type { EdgeData, NetworkData } from '../../packages/shared/src/network.ts'
import { decodeNetwork } from '../../packages/shared/src/networkCodec.ts'

export interface AuditEntry {
  kind: 'crossing' | 'overlap'
  /** 上下取り違え疑い（構造物が下／トンネルが上） */
  invertedSuspect: boolean
  x: number
  z: number
  lat: number
  lon: number
  /** 交差角（度。重なりは平行からのずれ） */
  angleDeg: number
  /** 必要離隔（m） */
  gap: number
  /** 実際の上下間隔（m。上の高さ−下の高さ） */
  clearance: number
  /** 不足量（m。gap−clearance） */
  short: number
  upperEdge: number
  lowerEdge: number
  upper: string
  lower: string
  upperY: number
  lowerY: number
  /** 交差点から前後100m以内の最大勾配（%。上／下） */
  upperGradePct: number
  lowerGradePct: number
}

export interface AuditResult {
  edges: number
  crossings: number
  crossingUnresolved: number
  /** うちトンネルが絡むもの（出入口付近の緩和を適用できないため多めに出る） */
  crossingTunnelUnresolved: number
  crossingMotorwayUnresolved: number
  overlaps: number
  overlapUnresolved: number
  overlapSameLevel: number
  invertedSuspects: number
  worstShort: number
  entries: AuditEntry[]
}

const isStructure = (e: EdgeData) => e.bridge || e.tunnel || e.kind === 'motorway'
const label = (e: EdgeData) =>
  `${e.kind}${e.link ? '_link' : ''}${e.bridge ? '/bridge' : ''}${e.tunnel ? '/tunnel' : ''} ${e.ref ?? ''} ${e.name ?? ''}`.trim()

/** 交差点（点 i と i+1 の間）から前後 limit m 以内の最大勾配（%） */
function nearGrade(e: EdgeData, i: number, limit = 100): number {
  const n = e.pts.length / 3
  let g = 0
  for (const dir of [-1, 1] as const) {
    let d = 0
    for (let k = dir > 0 ? i : i + 1; k + dir >= 0 && k + dir < n && d < limit; k += dir) {
      const len = Math.hypot(e.pts[(k + dir) * 3] - e.pts[k * 3], e.pts[(k + dir) * 3 + 2] - e.pts[k * 3 + 2])
      if (len > 0.5) g = Math.max(g, Math.abs(e.pts[(k + dir) * 3 + 1] - e.pts[k * 3 + 1]) / len)
      d += len
    }
  }
  return g * 100
}

export function auditNetwork(data: NetworkData): AuditResult {
  const edges = data.edges
  // ---- 点に番号を付ける（端はノードで共有。ソルバーと同じ） ----
  const nodeVid = new Map<number, number>()
  const vids: Int32Array[] = []
  let V = 0
  for (const e of edges) {
    const n = e.pts.length / 3
    const ids = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1) {
        const node = i === 0 ? e.from : e.to
        let v = nodeVid.get(node)
        if (v === undefined) nodeVid.set(node, (v = V++))
        ids[i] = v
      } else ids[i] = V++
    }
    vids.push(ids)
  }
  // 道路網の隣接（CSR）。合流・分岐の除外に使う
  const deg = new Int32Array(V)
  edges.forEach((e, ei) => {
    const ids = vids[ei]
    for (let i = 0; i + 1 < ids.length; i++) if (ids[i] !== ids[i + 1]) deg[ids[i]]++, deg[ids[i + 1]]++
  })
  const off = new Int32Array(V + 1)
  for (let v = 0; v < V; v++) off[v + 1] = off[v] + deg[v]
  const nb = new Int32Array(off[V])
  const nd = new Float32Array(off[V])
  const fill = new Int32Array(V)
  edges.forEach((e, ei) => {
    const ids = vids[ei]
    for (let i = 0; i + 1 < ids.length; i++) {
      const a = ids[i], b = ids[i + 1]
      if (a === b) continue
      const d = Math.hypot(e.pts[(i + 1) * 3] - e.pts[i * 3], e.pts[(i + 1) * 3 + 2] - e.pts[i * 3 + 2])
      nb[off[a] + fill[a]] = b; nd[off[a] + fill[a]++] = d
      nb[off[b] + fill[b]] = a; nd[off[b] + fill[b]++] = d
    }
  })
  const gdist = new Float64Array(V).fill(Infinity)
  const graphNear = (va: number, vb: number, limit: number): boolean => {
    if (va === vb) return true
    const visited: number[] = [va]
    const heapV: number[] = [va]
    const heapD: number[] = [0]
    gdist[va] = 0
    let found = false
    while (heapV.length && !found) {
      const v = heapV[0], d = heapD[0]
      const lv = heapV.pop()!, ld = heapD.pop()!
      if (heapV.length) {
        heapV[0] = lv; heapD[0] = ld
        for (let k = 0; ; ) {
          const l = k * 2 + 1, r = l + 1
          let m = k
          if (l < heapV.length && heapD[l] < heapD[m]) m = l
          if (r < heapV.length && heapD[r] < heapD[m]) m = r
          if (m === k) break
          ;[heapV[k], heapV[m]] = [heapV[m], heapV[k]]
          ;[heapD[k], heapD[m]] = [heapD[m], heapD[k]]
          k = m
        }
      }
      if (d > gdist[v]) continue
      if (v === vb) { found = true; break }
      for (let j = off[v]; j < off[v + 1]; j++) {
        const u = nb[j]
        const ndist = d + nd[j]
        if (ndist < gdist[u] && ndist <= limit) {
          if (gdist[u] === Infinity) visited.push(u)
          gdist[u] = ndist
          heapV.push(u); heapD.push(ndist)
          for (let k = heapV.length - 1; k > 0; ) {
            const p = (k - 1) >> 1
            if (heapD[p] <= heapD[k]) break
            ;[heapV[k], heapV[p]] = [heapV[p], heapV[k]]
            ;[heapD[k], heapD[p]] = [heapD[p], heapD[k]]
            k = p
          }
        }
      }
    }
    for (const v of visited) gdist[v] = Infinity
    return found
  }

  // ---- 区間の一覧と、構造物の区間だけの格子 ----
  const segEdge: number[] = []
  const segI: number[] = []
  edges.forEach((e, ei) => {
    for (let i = 0; i + 1 < e.pts.length / 3; i++) { segEdge.push(ei); segI.push(i) }
  })
  const S = segEdge.length
  const CELL = 40
  const grid = new Map<number, number[]>()
  const cellKey = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)
  for (let s = 0; s < S; s++) {
    const e = edges[segEdge[s]]
    if (!isStructure(e)) continue
    const i = segI[s]
    const x0 = e.pts[i * 3], z0 = e.pts[i * 3 + 2], x1 = e.pts[i * 3 + 3], z1 = e.pts[i * 3 + 5]
    for (let cx = Math.floor(Math.min(x0, x1) / CELL); cx <= Math.floor(Math.max(x0, x1) / CELL); cx++) {
      for (let cz = Math.floor(Math.min(z0, z1) / CELL); cz <= Math.floor(Math.max(z0, z1) / CELL); cz++) {
        const k = cellKey(cx, cz)
        const l = grid.get(k)
        if (l) l.push(s)
        else grid.set(k, [s])
      }
    }
  }

  const entries: AuditEntry[] = []
  let crossings = 0
  let overlaps = 0
  let overlapSameLevel = 0
  const overlapSeen = new Set<string>()
  const pushEntry = (
    kind: AuditEntry['kind'], ea: number, ia: number, ya: number,
    eb: number, ib: number, yb: number, x: number, z: number, angleDeg: number,
  ) => {
    const A = edges[ea], B = edges[eb]
    const aUp = ya >= yb
    const U = aUp ? { e: A, ei: ea, i: ia, y: ya } : { e: B, ei: eb, i: ib, y: yb }
    const L = aUp ? { e: B, ei: eb, i: ib, y: yb } : { e: A, ei: ea, i: ia, y: ya }
    const gap = L.e.tunnel || U.e.tunnel ? 7 : A.kind === 'motorway' && B.kind === 'motorway' ? 6.5 : 6
    const clearance = U.y - L.y
    const [lon, lat] = localToLonLat(x, z)
    entries.push({
      kind,
      invertedSuspect: U.e.tunnel || (isStructure(L.e) && !L.e.tunnel && !isStructure(U.e)),
      x, z, lat, lon, angleDeg, gap, clearance, short: gap - clearance,
      upperEdge: U.ei, lowerEdge: L.ei, upper: label(U.e), lower: label(L.e),
      upperY: U.y, lowerY: L.y,
      upperGradePct: nearGrade(U.e, U.i), lowerGradePct: nearGrade(L.e, L.i),
    })
  }

  for (let s = 0; s < S; s++) {
    const ea = segEdge[s], ia = segI[s]
    const A = edges[ea]
    const aStruct = isStructure(A)
    const ax0 = A.pts[ia * 3], az0 = A.pts[ia * 3 + 2], ax1 = A.pts[ia * 3 + 3], az1 = A.pts[ia * 3 + 5]
    const dax = ax1 - ax0, daz = az1 - az0
    const la = Math.hypot(dax, daz)
    if (la < 1e-3) continue
    for (let cx = Math.floor(Math.min(ax0, ax1) / CELL); cx <= Math.floor(Math.max(ax0, ax1) / CELL); cx++) {
      for (let cz = Math.floor(Math.min(az0, az1) / CELL); cz <= Math.floor(Math.max(az0, az1) / CELL); cz++) {
        for (const t of grid.get(cellKey(cx, cz)) ?? []) {
          if (t === s) continue
          // 構造物どうしは片方向だけ。構造物でない側から見たときは常に対象
          if (aStruct && t < s) continue
          const eb = segEdge[t], ib = segI[t]
          if (eb === ea) continue
          const B = edges[eb]
          if (A.from === B.from || A.from === B.to || A.to === B.from || A.to === B.to) continue
          const bx0 = B.pts[ib * 3], bz0 = B.pts[ib * 3 + 2], bx1 = B.pts[ib * 3 + 3], bz1 = B.pts[ib * 3 + 5]
          const dbx = bx1 - bx0, dbz = bz1 - bz0
          const lb = Math.hypot(dbx, dbz)
          if (lb < 1e-3) continue
          const sin = Math.abs(dax * dbz - daz * dbx) / (la * lb)
          const angleDeg = (Math.asin(Math.min(1, sin)) * 180) / Math.PI
          if (angleDeg >= 15) {
            // 立体交差
            const den = dax * dbz - daz * dbx
            const ta = ((bx0 - ax0) * dbz - (bz0 - az0) * dbx) / den
            const tb = ((bx0 - ax0) * daz - (bz0 - az0) * dax) / den
            if (ta < 0 || ta > 1 || tb < 0 || tb > 1) continue
            // 同じ区間の組が複数セルで見つかるため、交点が入るセルでだけ数える
            const x = ax0 + dax * ta, z = az0 + daz * ta
            if (Math.floor(x / CELL) !== cx || Math.floor(z / CELL) !== cz) continue
            if (graphNear(vids[ea][ia], vids[eb][ib], 150)) continue
            crossings++
            const ya = A.pts[ia * 3 + 1] * (1 - ta) + A.pts[ia * 3 + 4] * ta
            const yb = B.pts[ib * 3 + 1] * (1 - tb) + B.pts[ib * 3 + 4] * tb
            const gap = A.tunnel || B.tunnel ? 7 : A.kind === 'motorway' && B.kind === 'motorway' ? 6.5 : 6
            if (Math.abs(ya - yb) < gap - 0.5) pushEntry('crossing', ea, ia, ya, eb, ib, yb, x, z, angleDeg)
          } else if (aStruct && !A.tunnel && !B.tunnel) {
            // 横重なり（構造物どうし、トンネル除く。並ぶトンネルの上下線は別々の坑で、
            // 平面上で重なっていても上下に離す対象ではない。ソルバーと同じ扱い）。
            // A の中点から B までの距離で見る（ソルバーと同じ）
            const mx = (ax0 + ax1) / 2, mz = (az0 + az1) / 2
            if (Math.floor(mx / CELL) !== cx || Math.floor(mz / CELL) !== cz) continue
            const l2 = dbx * dbx + dbz * dbz
            const tb = Math.max(0, Math.min(1, ((mx - bx0) * dbx + (mz - bz0) * dbz) / l2))
            const d = Math.hypot(mx - (bx0 + dbx * tb), mz - (bz0 + dbz * tb))
            if (d > (A.width + B.width) / 2 + 2 * 0.3 - 1.0) continue
            const key = `${ea < eb ? `${ea}_${eb}` : `${eb}_${ea}`}_${Math.round(mx / 30)}_${Math.round(mz / 30)}`
            if (overlapSeen.has(key)) continue
            overlapSeen.add(key)
            const ya = (A.pts[ia * 3 + 1] + A.pts[ia * 3 + 4]) / 2
            const yb = B.pts[ib * 3 + 1] * (1 - tb) + B.pts[ib * 3 + 4] * tb
            const gap = A.kind === 'motorway' && B.kind === 'motorway' ? 6.5 : 6
            const clearance = Math.abs(ya - yb)
            if (clearance >= gap - 0.5) continue
            if (graphNear(vids[ea][ia], vids[eb][ib], 300)) continue
            overlaps++
            if (clearance <= 1.2) { overlapSameLevel++; continue }
            pushEntry('overlap', ea, ia, ya, eb, ib, yb, mx, mz, angleDeg)
          }
        }
      }
    }
  }
  entries.sort((a, b) => b.short - a.short)
  return {
    edges: edges.length,
    crossings,
    crossingUnresolved: entries.filter((e) => e.kind === 'crossing').length,
    crossingTunnelUnresolved: entries.filter((e) => e.kind === 'crossing' && (e.upper.includes('/tunnel') || e.lower.includes('/tunnel'))).length,
    crossingMotorwayUnresolved: entries.filter((e) => e.kind === 'crossing' && e.upper.startsWith('motorway') && e.lower.startsWith('motorway')).length,
    overlaps,
    overlapUnresolved: entries.filter((e) => e.kind === 'overlap').length,
    overlapSameLevel,
    invertedSuspects: entries.filter((e) => e.invertedSuspect).length,
    worstShort: entries.length ? entries[0].short : 0,
    entries,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--top' && args[i - 1] !== '--json')
  const path = positional[0] ?? 'apps/client/public/data/road/network.bin'
  const top = Number(args[args.indexOf('--top') + 1]) || 50
  const jsonAt = args.indexOf('--json')
  const t0 = Date.now()
  const data = decodeNetwork(readFileSync(path))
  console.log(`対象 ${path}: エッジ ${data.edges.length} 本（復号 ${((Date.now() - t0) / 1000).toFixed(1)}秒）`)
  const r = auditNetwork(data)
  console.log(
    `立体交差 ${r.crossings} か所（0.5m以上不足 ${r.crossingUnresolved} か所、うちトンネル絡み ${r.crossingTunnelUnresolved} か所・motorwayどうし ${r.crossingMotorwayUnresolved} か所） / ` +
    `横重なり ${r.overlaps} か所（1.2m超〜必要離隔未満 ${r.overlapUnresolved} か所、同高 ${r.overlapSameLevel} か所） / ` +
    `上下取り違え疑い ${r.invertedSuspects} か所 / 最大不足 ${r.worstShort.toFixed(1)}m（検査 ${((Date.now() - t0) / 1000).toFixed(1)}秒）`,
  )
  console.log('| 種別 | 場所 (lat, lon) | 交差角 | 必要 | 実際 | 不足 | 近傍勾配 上/下 | 上 | 下 |')
  console.log('|---|---|---|---|---|---|---|---|---|')
  for (const e of r.entries.slice(0, top)) {
    console.log(
      `| ${e.kind === 'crossing' ? '交差' : '重なり'}${e.invertedSuspect ? '（上下疑い）' : ''} | ${e.lat.toFixed(5)}, ${e.lon.toFixed(5)} | ` +
      `${e.angleDeg.toFixed(0)}° | ${e.gap.toFixed(1)}m | ${e.clearance.toFixed(1)}m | ${e.short.toFixed(1)}m | ` +
      `${e.upperGradePct.toFixed(1)}%/${e.lowerGradePct.toFixed(1)}% | ${e.upper} | ${e.lower} |`,
    )
  }
  if (jsonAt >= 0 && args[jsonAt + 1]) {
    writeFileSync(args[jsonAt + 1], JSON.stringify(r, null, 1))
    console.log(`一覧を ${args[jsonAt + 1]} に書きました（${r.entries.length} 件）`)
  }
}
