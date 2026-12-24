/**
 * MOB の停止線（エッジ終点から停止線までの距離）だけを型付き配列で求める。
 *
 * サーバーは junctions.ts の交差点形状のうち停止線の配列1本しか使わないが、以前は
 * 床・腕・歩道の角・歩道を止める範囲まで全域で計算して捨てており、起動時間の最大の要因だった
 * （一都三県の実測で計算71秒＋そのときの大きなヒープを走査する GC）。
 * ここでは停止線に効く計算だけを、junctions.ts の computeJunctionCoreSteps と同じ順・同じ式で行う。
 *
 * 規則は junctions.ts が正。あちらを変えたらここも直すこと。
 * 一致は tools/test-r3-sim-image.ts が全エッジで確認する。
 */
import { DEFAULT_STOP_LINE, JUNCTION_MERGE } from '../junctions.ts'
import { FLAT_BRIDGE, FLAT_LINK, FLAT_ONEWAY, FLAT_TUNNEL, UnsupportedNetworkError } from './flatNetwork.ts'

export interface StopLineInput {
  edgeCount: number
  allEdgeCount: number
  nodeCount: number
  from: Int32Array
  to: Int32Array
  kind: Uint8Array
  /** FLAT_* */
  flags: Uint8Array
  lanes: Uint16Array
  widthCm: Int32Array
  limit: Uint16Array
  length: Float64Array
  /** 元のエッジ → 逆向きのエッジ（-1 = なし） */
  reverseId: Int32Array
  ptStart: Uint32Array
  xs: Float32Array
  ys: Float32Array
  zs: Float32Array
  cum: Float32Array
  /** 有向エッジごと: 終点に信号がある（内側の信号として外したものを含む） */
  signalled: Uint8Array
  /** 有向エッジごと: 一時停止・内側の信号 */
  stopSign: Uint8Array
  innerSignal: Uint8Array
}

const MOTORWAY = 0, SERVICE = 6
/** junctions.ts の RANK（NETWORK_KINDS の番号順） */
const RANK = [6, 5, 4, 3, 2, 1, 0]
const COS40 = Math.cos((40 * Math.PI) / 180)
const COS30 = Math.cos((30 * Math.PI) / 180)
const COS8 = Math.cos((8 * Math.PI) / 180)
const CELL = 40
const NONE = 0, FORK = 1, JUNCTION = 2
/** 区間の格子の升目の上限（座標が極端に飛んだデータで巨大な配列を作らない） */
const MAX_CELLS = 120_000_000

export function computeStopLines(d: StopLineInput): Float32Array {
  const { edgeCount: E, nodeCount: N, from, to, kind, flags, lanes, widthCm, limit, length, reverseId, ptStart, xs, ys, zs, cum } = d
  const stopEnd = new Float32Array(d.allEdgeCount).fill(DEFAULT_STOP_LINE)
  const width = (e: number) => widthCm[e] / 100
  const priority = (e: number) => RANK[kind[e]] * 1000 + Math.min(lanes[e], 9) * 100 + Math.min(limit[e], 99)
  const eligible = (e: number) =>
    kind[e] !== MOTORWAY && !(flags[e] & (FLAT_TUNNEL | FLAT_BRIDGE)) && ptStart[e + 1] - ptStart[e] >= 2 && from[e] !== to[e]
  const sidewalk = (e: number): number => {
    if (flags[e] & (FLAT_BRIDGE | FLAT_TUNNEL)) return 0
    switch (kind[e]) {
      case 1: return 2.4
      case 2: return 2.2
      case 3: return 1.9
      case 4: return 1.4
      case 5: return width(e) >= 7 ? 0.8 : 0
      default: return 0
    }
  }

  // ---- 点ごとの腕（CSR。並びはエッジ番号順） ----
  const armStart = new Int32Array(N + 2)
  for (let e = 0; e < E; e++) if (eligible(e)) { armStart[from[e] + 2]++; armStart[to[e] + 2]++ }
  for (let i = 2; i < N + 2; i++) armStart[i] += armStart[i - 1]
  /** エッジ×2＋（始点側0・終点側1） */
  const arms = new Int32Array(armStart[N + 1])
  const nx = new Float32Array(N), ny = new Float32Array(N), nz = new Float32Array(N)
  const seen = new Uint8Array(N)
  const rank = new Uint8Array(N), nodeSignal = new Uint8Array(N), type = new Uint8Array(N)
  for (let e = 0; e < E; e++) {
    if (!eligible(e)) continue
    for (let end = 0; end < 2; end++) {
      const n = end === 0 ? from[e] : to[e]
      const at = armStart[n + 1]++
      if (!seen[n]) {
        seen[n] = 1
        const p = end === 0 ? ptStart[e] : ptStart[e + 1] - 1
        nx[n] = xs[p]; ny[n] = ys[p]; nz[n] = zs[p]
      }
      arms[at] = e * 2 + end
      if (RANK[kind[e]] > rank[n]) rank[n] = RANK[kind[e]]
    }
  }
  for (let e = 0; e < E; e++) {
    if (d.signalled[e]) nodeSignal[to[e]] = 1
    const r = reverseId[e]
    if (r >= 0 && d.signalled[r]) nodeSignal[from[e]] = 1
  }
  const hasNode = (n: number) => armStart[n + 1] > armStart[n]

  // ---- エッジの端から t の点（junctions.ts の pointAt。結果は q* に入る） ----
  let qx = 0, qy = 0, qz = 0, qdx = 0, qdz = 0
  const pointAt = (e: number, atStart: boolean, t: number): void => {
    const len = length[e]
    const s = Math.max(0, Math.min(len, atStart ? t : len - t))
    const base = ptStart[e]
    let lo = base, hi = ptStart[e + 1] - 1
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1
      if (cum[m] <= s) lo = m
      else hi = m
    }
    const segLen = cum[lo + 1] - cum[lo] || 1
    const u = Math.max(0, Math.min(1, (s - cum[lo]) / segLen))
    const ex = xs[lo + 1] - xs[lo], ez = zs[lo + 1] - zs[lo]
    const dx = ex / segLen, dz = ez / segLen
    const l = Math.hypot(dx, dz) || 1
    qx = xs[lo] + ex * u
    qy = ys[lo] + (ys[lo + 1] - ys[lo]) * u
    qz = zs[lo] + ez * u
    qdx = dx / l
    qdz = dz / l
  }

  // ---- 点の種類（交差点・合流分岐） ----
  const dirX = new Float64Array(arms.length), dirZ = new Float64Array(arms.length)
  /** 束のほかの腕（主）の位置（arms の添字。-1 = 束の主・束に入っていない） */
  const branchOf = new Int32Array(arms.length).fill(-1)
  const jnodes: number[] = []
  const order: number[] = []
  const primaries: number[] = []
  for (let n = 0; n < N; n++) {
    const a0 = armStart[n], a1 = armStart[n + 1]
    if (a0 === a1) continue
    order.length = 0
    primaries.length = 0
    for (let a = a0; a < a1; a++) {
      const e = arms[a] >> 1
      pointAt(e, (arms[a] & 1) === 0, Math.min(8, length[e] / 2))
      const dx = qx - nx[n], dz = qz - nz[n]
      const l = Math.hypot(dx, dz) || 1
      dirX[a] = dx / l
      dirZ[a] = dz / l
      if (kind[e] !== SERVICE) order.push(a)
    }
    if (order.length < 2) continue // 交差点にも合流・分岐にもならない
    order.sort((a, b) => priority(arms[b] >> 1) - priority(arms[a] >> 1))
    let bundled = false
    for (const a of order) {
      const e = arms[a] >> 1
      const ow = (flags[e] & FLAT_ONEWAY) !== 0
      let joined = -1
      for (const pa of primaries) {
        if (dirX[a] * dirX[pa] + dirZ[a] * dirZ[pa] < COS40) continue
        const pow = (flags[arms[pa] >> 1] & FLAT_ONEWAY) !== 0
        if ((flags[e] & FLAT_LINK) || (ow && !pow) || (ow && pow && (arms[a] & 1) !== (arms[pa] & 1))) {
          joined = pa
          break
        }
      }
      if (joined >= 0) {
        branchOf[a] = joined
        bundled = true
      } else primaries.push(a)
    }
    if (primaries.length >= 3) {
      type[n] = JUNCTION
      jnodes.push(n)
    } else if (bundled) type[n] = FORK
  }

  // ---- 交差点をまとめる ----
  jnodes.sort((a, b) => rank[b] - rank[a] || (armStart[b + 1] - armStart[b]) - (armStart[a + 1] - armStart[a]) || a - b)
  const clusterOf = new Int32Array(N).fill(-1)
  const clusterStart: number[] = [0]
  const members: number[] = []
  for (const seed of jnodes) {
    if (clusterOf[seed] >= 0) continue
    const ci = clusterStart.length - 1
    const first = members.length
    members.push(seed)
    clusterOf[seed] = ci
    for (let k = first; k < members.length; k++) {
      const m = members[k]
      for (let a = armStart[m]; a < armStart[m + 1]; a++) {
        const e = arms[a] >> 1
        if (length[e] > JUNCTION_MERGE || (flags[e] & FLAT_LINK)) continue
        const other = (arms[a] & 1) === 0 ? to[e] : from[e]
        if (type[other] !== JUNCTION || clusterOf[other] >= 0) continue
        let far = false
        for (let i = first; i < members.length && !far; i++) {
          far = Math.hypot(nx[members[i]] - nx[other], nz[members[i]] - nz[other]) > JUNCTION_MERGE
        }
        if (far) continue
        clusterOf[other] = ci
        members.push(other)
      }
    }
    clusterStart.push(members.length)
  }
  const clusterCount = clusterStart.length - 1
  const clusterSignal = new Uint8Array(clusterCount)
  for (let ci = 0; ci < clusterCount; ci++) {
    for (let k = clusterStart[ci]; k < clusterStart[ci + 1]; k++) if (nodeSignal[members[k]]) clusterSignal[ci] = 1
  }
  // 信号だけの点: 道路で JUNCTION_MERGE 以内につながった交差点があれば、その交差点の信号
  const midblocks: number[] = []
  for (let n = 0; n < N; n++) {
    if (type[n] !== NONE || !nodeSignal[n] || armStart[n + 1] - armStart[n] < 2) continue
    let attached = false
    for (let a = armStart[n]; a < armStart[n + 1]; a++) {
      const e = arms[a] >> 1
      if (length[e] > JUNCTION_MERGE) continue
      const ci = clusterOf[(arms[a] & 1) === 0 ? to[e] : from[e]]
      if (ci >= 0) {
        clusterSignal[ci] = 1
        attached = true
      }
    }
    if (!attached) midblocks.push(n)
  }

  // ---- 相手の車道の区間の索引（区間 = 点 p と p+1。格子は CSR） ----
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let p = 0; p < ptStart[E]; p++) {
    if (xs[p] < minX) minX = xs[p]
    if (xs[p] > maxX) maxX = xs[p]
    if (zs[p] < minZ) minZ = zs[p]
    if (zs[p] > maxZ) maxZ = zs[p]
  }
  const gx0 = Math.floor(minX / CELL), gz0 = Math.floor(minZ / CELL)
  const gw = Math.floor(maxX / CELL) - gx0 + 1, gh = Math.floor(maxZ / CELL) - gz0 + 1
  if (!(gw * gh <= MAX_CELLS)) throw new UnsupportedNetworkError('道路の範囲が広すぎて停止線の格子を作れません')
  const eachSegCell = (fn: (cell: number, p: number) => void): void => {
    for (let e = 0; e < E; e++) {
      if ((flags[e] & FLAT_TUNNEL) || (kind[e] === MOTORWAY && !(flags[e] & FLAT_LINK))) continue
      for (let p = ptStart[e]; p < ptStart[e + 1] - 1; p++) {
        const x = xs[p], z = zs[p], ex = xs[p + 1] - x, ez = zs[p + 1] - z
        const n = Math.max(1, Math.ceil(Math.hypot(ex, ez) / 16))
        let last = -1
        for (let k = 0; k <= n; k++) {
          const u = k / n
          const cell = (Math.floor((x + ex * u) / CELL) - gx0) * gh + Math.floor((z + ez * u) / CELL) - gz0
          if (cell === last) continue
          last = cell
          fn(cell, p)
        }
      }
    }
  }
  const cellStart = new Int32Array(gw * gh + 2)
  eachSegCell((c) => { cellStart[c + 2]++ })
  for (let i = 2; i < cellStart.length; i++) cellStart[i] += cellStart[i - 1]
  const cellItems = new Int32Array(cellStart[gw * gh + 1])
  eachSegCell((c, p) => { cellItems[cellStart[c + 1]++] = p })
  const segEdge = new Int32Array(ptStart[E])
  for (let e = 0; e < E; e++) segEdge.fill(e, ptStart[e], ptStart[e + 1])
  const stamp = new Int32Array(ptStart[E])
  let gen = 0
  /** 交差点に直接つながっているエッジの印（施設内の道はこれだけを相手にする） */
  const connected = new Int32Array(E)
  let connGen = 0
  const fround = Math.fround

  // いま調べている腕の相手の区間。判定で毎回使う値を隣り合わせに写す
  // （minX, maxX, minZ, maxZ, ax, az, vx, vz, l2, ay, dy, hw, service）
  const C = 13
  let cand = new Float64Array(C * 256)
  let candN = 0
  /**
   * junctions.ts の armCandidates（回廊 = 端から maxT まで）。
   * 元と同じ条件で選んだうえで、断面（端から scanT まで・横 outer まで）が決して届かない相手は
   * 判定結果に影響しないので除く
   */
  const armCandidates = (e: number, atStart: boolean, maxT: number, hw: number, walk: number, scanT: number, outer: number): void => {
    let tx0 = Infinity, tx1 = -Infinity, tz0 = Infinity, tz1 = -Infinity
    {
      const n = ptStart[e + 1] - ptStart[e]
      const far = Math.max(scanT, maxT) + 0.5
      const base = ptStart[e], len = length[e]
      for (let i = 0; i < n; i++) {
        const p = atStart ? base + i : base + n - 1 - i
        if (xs[p] < tx0) tx0 = xs[p]
        if (xs[p] > tx1) tx1 = xs[p]
        if (zs[p] < tz0) tz0 = zs[p]
        if (zs[p] > tz1) tz1 = zs[p]
        // 届く所を越えた最初の点まで含めれば、途中の点はすべて範囲に入る
        if ((atStart ? cum[p] : len - cum[p]) > far) break
      }
      const pad = Math.max(hw, outer) + 0.25
      tx0 -= pad; tx1 += pad; tz0 -= pad; tz1 += pad
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (let t = 0; t <= maxT + 0.01; t += 8) {
      pointAt(e, atStart, Math.min(t, maxT))
      if (qx < x0) x0 = qx
      if (qx > x1) x1 = qx
      if (qz < z0) z0 = qz
      if (qz > z1) z1 = qz
      if (qy < y0) y0 = qy
      if (qy > y1) y1 = qy
    }
    const pad = hw + walk + 14
    x0 -= pad; x1 += pad; z0 -= pad; z1 += pad
    gen++
    candN = 0
    const cx1 = Math.min(gw - 1, Math.floor(x1 / CELL) - gx0), cz1 = Math.min(gh - 1, Math.floor(z1 / CELL) - gz0)
    for (let gx = Math.max(0, Math.floor(x0 / CELL) - gx0); gx <= cx1; gx++) {
      for (let gz = Math.max(0, Math.floor(z0 / CELL) - gz0); gz <= cz1; gz++) {
        const cell = gx * gh + gz
        // 埋め終わった cellStart は1つずれている（cellStart[c] = 升目 c の先頭）
        for (let k = cellStart[cell]; k < cellStart[cell + 1]; k++) {
          const p = cellItems[k]
          if (stamp[p] === gen) continue
          stamp[p] = gen
          const o = segEdge[p]
          if (o === e) continue
          const service = kind[o] === SERVICE
          if (service && connected[o] !== connGen) continue
          const ax = xs[p], az = zs[p], bx = xs[p + 1], bz = zs[p + 1]
          const ohw = width(o) / 2
          const sx0 = fround(Math.min(ax, bx) - ohw), sx1 = fround(Math.max(ax, bx) + ohw)
          if (sx0 > x1 || sx1 < x0 || sx0 > tx1 || sx1 < tx0) continue
          const sz0 = fround(Math.min(az, bz) - ohw), sz1 = fround(Math.max(az, bz) + ohw)
          if (sz0 > z1 || sz1 < z0 || sz0 > tz1 || sz1 < tz0) continue
          const ay = ys[p], by = ys[p + 1]
          if (Math.min(ay, by) > y1 + 3 || Math.max(ay, by) < y0 - 3) continue
          if ((candN + 1) * C > cand.length) {
            const next = new Float64Array(cand.length * 2)
            next.set(cand)
            cand = next
          }
          const i = candN++ * C
          const vx = bx - ax, vz = bz - az
          cand[i] = sx0; cand[i + 1] = sx1; cand[i + 2] = sz0; cand[i + 3] = sz1
          cand[i + 4] = ax; cand[i + 5] = az; cand[i + 6] = vx; cand[i + 7] = vz
          cand[i + 8] = vx * vx + vz * vz
          cand[i + 9] = ay; cand[i + 10] = by - ay; cand[i + 11] = fround(ohw); cand[i + 12] = service ? 1 : 0
        }
      }
    }
  }
  /**
   * 直前の pointAt の断面が相手の車道にかかっているか（junctions.ts の hitsSegs / sectionClear）。
   * 1 = 車道（左端・中心・右端のどれか）、2 = 歩道の外端（sides: 1 = 左・2 = 右）がかかっている。
   * 元の処理は点ごとに相手を全部見直すが、ここでは断面全体の範囲から外れる相手を先に1回で除く。
   * 車道がかかっていれば歩道の外端の結果は使われないので、その時点で返す
   */
  const section = (hw: number, outer: number, sides: number, parallelCos: number, roadsOnly: boolean): number => {
    const reach = (sides ? outer : hw) + 1e-6
    const mx = Math.abs(qdz) * reach + 0.2, mz = Math.abs(qdx) * reach + 0.2
    let result = 0
    for (let i = 0, end = candN * C; i < end; i += C) {
      if (qx + mx < cand[i] || qx - mx > cand[i + 1] || qz + mz < cand[i + 2] || qz - mz > cand[i + 3]) continue
      if (roadsOnly && cand[i + 12]) continue
      const vx = cand[i + 6], vz = cand[i + 7], l2 = cand[i + 8]
      if (parallelCos < 1 && l2 > 0 && Math.abs((vx * qdx + vz * qdz) / Math.sqrt(l2)) > parallelCos) continue
      if (hitsOne(i, -hw) || hitsOne(i, 0) || hitsOne(i, hw)) return 1
      if (result === 0 && (((sides & 1) && hitsOne(i, -outer)) || ((sides & 2) && hitsOne(i, outer)))) result = 2
    }
    return result
  }
  /** 断面の横 lat の点が、相手 i の車道の上か */
  const hitsOne = (i: number, lat: number): boolean => {
    const x = qx - qdz * lat, z = qz + qdx * lat
    if (x < cand[i] - 0.2 || x > cand[i + 1] + 0.2 || z < cand[i + 2] - 0.2 || z > cand[i + 3] + 0.2) return false
    const vx = cand[i + 6], vz = cand[i + 7], l2 = cand[i + 8]
    const ax = cand[i + 4], az = cand[i + 5]
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0
    const dx = x - ax - vx * t, dz = z - az - vz * t
    const hw = cand[i + 11] + 0.2
    return dx * dx + dz * dz < hw * hw && Math.abs(cand[i + 9] + cand[i + 10] * t - qy) < 2
  }

  // ---- 中央分離帯の側（歩道がないので、口の判定で歩道の外端として見ない）。要るエッジだけ計算する ----
  const median = new Int8Array(E).fill(-1)
  const medianStart = new Map<number, number[]>()
  const isMedianEdge = (e: number) => (flags[e] & FLAT_ONEWAY) !== 0 && kind[e] !== MOTORWAY && !(flags[e] & FLAT_TUNNEL)
  for (let e = 0; e < E; e++) {
    if (!isMedianEdge(e)) {
      median[e] = 0
      continue
    }
    for (let p = ptStart[e]; p < ptStart[e + 1] - 1; p++) {
      const ax = Math.floor(Math.min(xs[p], xs[p + 1]) / CELL), bx = Math.floor(Math.max(xs[p], xs[p + 1]) / CELL)
      const az = Math.floor(Math.min(zs[p], zs[p + 1]) / CELL), bz = Math.floor(Math.max(zs[p], zs[p + 1]) / CELL)
      for (let gx = ax; gx <= bx; gx++) {
        for (let gz = az; gz <= bz; gz++) {
          const key = (gx - gx0) * gh + gz - gz0
          const l = medianStart.get(key)
          if (l) l.push(p)
          else medianStart.set(key, [p])
        }
      }
    }
  }
  /** junctions.ts の findMedians と同じ判定（1 = 左、2 = 右） */
  const medianOf = (e: number): number => {
    if (median[e] >= 0) return median[e]
    let m = 0
    if (length[e] >= 20) {
      const hw = width(e) / 2
      let total = 0, left = 0, right = 0
      for (let s = 5; s <= length[e] - 5; s += 10) {
        pointAt(e, true, s)
        const x = qx, z = qz, dx = qdx, dz = qdz
        const rx = -dz, rz = dx
        total++
        let hitL = false, hitR = false
        const gx = Math.floor(x / CELL) - gx0, gz = Math.floor(z / CELL) - gz0
        for (let cx = Math.max(0, gx - 1); cx <= Math.min(gw - 1, gx + 1); cx++) {
          for (let cz = Math.max(0, gz - 1); cz <= Math.min(gh - 1, gz + 1); cz++) {
            const l = medianStart.get(cx * gh + cz)
            if (!l) continue
            for (const p of l) {
              const o = segEdge[p]
              if (o === e) continue
              const vx = xs[p + 1] - xs[p], vz = zs[p + 1] - zs[p]
              const len = Math.hypot(vx, vz) || 1
              if ((vx * dx + vz * dz) / len > -0.85) continue
              const t = Math.max(0, Math.min(1, ((x - xs[p]) * vx + (z - zs[p]) * vz) / (len * len)))
              const px = xs[p] + vx * t, pz = zs[p] + vz * t
              const lat = (px - x) * rx + (pz - z) * rz
              if (Math.abs((px - x) * dx + (pz - z) * dz) > 6) continue
              if (Math.abs(lat) - hw - width(o) / 2 > 25 || Math.abs(lat) < 1) continue
              if (lat > 0) hitR = true
              else hitL = true
            }
          }
        }
        if (hitL) left++
        if (hitR) right++
      }
      if (total > 0) m = (left / total >= 0.5 ? 1 : 0) | (right / total >= 0.5 ? 2 : 0)
    }
    return (median[e] = m)
  }

  // ---- 腕の口までの距離（junctions.ts の findMouth。結果は mouth / firstClear に入る） ----
  let mouth = 0, firstClear = 0, firstInner = 0
  const search = (e: number, atStart: boolean, maxT: number, hw: number, sides: number, outer: number, limitT: number, parallelCos: number): void => {
    let lastHit = -1
    let hitRun = false
    firstClear = -1
    firstInner = -1
    // t は増える一方なので、区間は前回の所から進めて探す（結果は pointAt の二分探索と同じ）
    const len = length[e], base = ptStart[e], last = ptStart[e + 1] - 2
    let lo = atStart ? base : last
    let seg = -1
    let segLen = 1, ex = 0, ez = 0
    for (let t = 1; t < maxT; t += 0.5) {
      if (firstClear >= 0 && t > firstClear + 10 && !hitRun) break
      if (firstClear < 0 && firstInner >= 0 && t > firstInner + 18) {
        mouth = firstClear = firstInner
        return
      }
      const s = Math.max(0, Math.min(len, atStart ? t : len - t))
      if (atStart) while (lo < last && cum[lo + 1] <= s) lo++
      else while (lo > base && cum[lo] > s) lo--
      if (lo !== seg) {
        seg = lo
        segLen = cum[lo + 1] - cum[lo] || 1
        ex = xs[lo + 1] - xs[lo]
        ez = zs[lo + 1] - zs[lo]
        const dx = ex / segLen, dz = ez / segLen
        const l = Math.hypot(dx, dz) || 1
        qdx = dx / l
        qdz = dz / l
      }
      const u = Math.max(0, Math.min(1, (s - cum[lo]) / segLen))
      qx = xs[lo] + ex * u
      qy = ys[lo] + (ys[lo + 1] - ys[lo]) * u
      qz = zs[lo] + ez * u
      const hit = section(hw, outer, sides, parallelCos, false)
      if (hit !== 1 && firstInner < 0) firstInner = t
      if (hit === 0) {
        if (firstClear < 0) firstClear = t
        hitRun = false
      } else {
        hitRun = true
        lastHit = t
      }
    }
    mouth = Math.max(1, Math.min(maxT, lastHit + 0.5))
    if (mouth > limitT) mouth = -1
  }
  const findMouth = (e: number, atStart: boolean, maxT: number, hw: number, walk: number, outer: number, limitT: number): void => {
    // 歩道のある側（1 = 左、2 = 右）。中央分離帯の側は見ない
    const sides = walk > 0 ? 3 & ~medianOf(e) : 0
    search(e, atStart, maxT, hw, sides, outer, limitT, 2)
    if (mouth < 0) {
      const foundClear = firstClear
      // 並んで走る道路にかかり続ける所は、ほぼ平行な相手だけを除いて探し直す
      search(e, atStart, maxT, hw, sides, outer, limitT, COS8)
      if (mouth < 0) {
        mouth = firstClear = firstInner >= 0 ? firstInner : foundClear >= 0 ? foundClear : 1
        return
      }
    }
    if (firstClear < 0) firstClear = mouth
  }
  /** 腕の停止線を書く。始点側の腕は、逆向きのエッジの終点にあたる */
  const write = (e: number, atStart: boolean, stop: number, armMouth: number): void => {
    const id = atStart ? reverseId[e] : e
    if (id < 0) return
    stopEnd[id] = !Number.isNaN(stop) ? stop + 0.2 : Math.max(DEFAULT_STOP_LINE, armMouth + 0.5)
  }
  const crossLen = (e: number) => (RANK[kind[e]] >= 4 ? 4 : width(e) < 5 ? 2.5 : 3)
  /** 停止線を引く向きがあるか（始点側の腕は、対面通行のときだけ入ってくる車がいる） */
  const hasStopRange = (e: number, atStart: boolean) => !(atStart && (flags[e] & FLAT_ONEWAY))

  const ext: number[] = []
  for (let ci = 0; ci < clusterCount; ci++) {
    connGen++
    ext.length = 0
    for (let k = clusterStart[ci]; k < clusterStart[ci + 1]; k++) {
      const m = members[k]
      for (let a = armStart[m]; a < armStart[m + 1]; a++) {
        const e = arms[a] >> 1
        connected[e] = connGen
        if (clusterOf[(arms[a] & 1) === 0 ? to[e] : from[e]] !== ci) ext.push(a)
      }
    }
    if (ext.length < 2) continue
    const signal = clusterSignal[ci] === 1
    for (const a of ext) {
      const e = arms[a] >> 1
      const atStart = (arms[a] & 1) === 0
      // 入ってくる車のない腕（一方通行の始点側）は停止線を持たない
      if (atStart && reverseId[e] < 0) continue
      const n = atStart ? from[e] : to[e]
      const other = atStart ? to[e] : from[e]
      const hw = width(e) / 2
      const walk = sidewalk(e)
      const pb = branchOf[a]
      const link = (flags[e] & FLAT_LINK) !== 0
      const slip = link || (pb >= 0 && !(flags[arms[pb] >> 1] & FLAT_ONEWAY))
      const short = length[e] < 15 && type[other] !== NONE
      let sliver = false
      for (let k = armStart[n]; k < armStart[n + 1]; k++) {
        if (k === a || branchOf[k] === a || pb === k || (pb >= 0 && branchOf[k] === pb)) continue
        const ke = arms[k] >> 1
        if (kind[ke] === SERVICE) continue
        if (dirX[k] * dirX[a] + dirZ[k] * dirZ[a] > COS30 && priority(ke) > priority(e)) sliver = true
      }
      const ok = kind[e] !== SERVICE && !slip && !short
      const wantCross = ok && signal && !sliver
      const into = atStart ? reverseId[e] : e
      let otherMax = -1
      for (const b of ext) {
        const be = arms[b] >> 1
        if (b !== a && kind[be] !== SERVICE && !(flags[be] & FLAT_LINK)) otherMax = Math.max(otherMax, priority(be))
      }
      const wantStop = ok && !d.innerSignal[into] && (signal || d.stopSign[into] === 1 || priority(e) < otherMax)
      const cw = wantCross ? crossLen(e) : 0
      const otherJ = hasNode(other) && (clusterOf[other] >= 0 || nodeSignal[other] === 1)
      const maxT = Math.max(0.5, Math.min(45, (otherJ ? length[e] / 2 : length[e] - 1) - 0.5))
      armCandidates(e, atStart, Math.min(maxT, 34) + cw, hw, walk, maxT + cw, hw + walk + 0.3)
      findMouth(e, atStart, maxT, hw, walk, hw + walk + 0.3, 32)
      const armMouth = mouth
      const cwBase = mouth - firstClear > 12 ? firstClear : mouth
      let stop = NaN
      const room = (otherJ ? length[e] / 2 : length[e] - 2) - cwBase
      if ((wantCross || wantStop) && room > cw + 2) {
        let cw0 = armMouth, cw1 = armMouth
        if (wantCross) {
          cw0 = cwBase + 0.3
          cw1 = cw0 + cw
          const mid = (cw0 + cw1) / 2
          for (const t of [cw0, mid, cw1]) {
            pointAt(e, atStart, t)
            if (section(hw, 0, 0, 2, true)) {
              cw0 = cw1 = cwBase
              break
            }
          }
        }
        if (wantStop && hasStopRange(e, atStart)) stop = cw1 > cw0 ? cw1 + 1.5 : cwBase + 1.0
      }
      write(e, atStart, stop, armMouth)
    }
  }

  // ---- 合流・分岐: 分かれていく道路の根元 ----
  for (let n = 0; n < N; n++) {
    if (type[n] !== FORK) continue
    connGen++
    for (let a = armStart[n]; a < armStart[n + 1]; a++) connected[arms[a] >> 1] = connGen
    for (let a = armStart[n]; a < armStart[n + 1]; a++) {
      if (branchOf[a] < 0) continue
      const e = arms[a] >> 1
      const atStart = (arms[a] & 1) === 0
      if (atStart && reverseId[e] < 0) continue
      const hw = width(e) / 2
      const walk = sidewalk(e)
      const other = atStart ? to[e] : from[e]
      const maxT = Math.max(0.5, Math.min(40, (type[other] !== NONE ? length[e] / 2 : length[e] - 1) - 0.5))
      armCandidates(e, atStart, maxT, hw, walk, maxT, hw + walk)
      findMouth(e, atStart, maxT, hw, walk, hw + walk, 42)
      write(e, atStart, NaN, mouth)
    }
  }

  // ---- 道路の途中の横断歩道（信号だけ） ----
  for (const n of midblocks) {
    for (let a = armStart[n]; a < armStart[n + 1]; a++) {
      const e = arms[a] >> 1
      const atStart = (arms[a] & 1) === 0
      if (kind[e] === SERVICE || (flags[e] & FLAT_LINK)) continue
      const cw = crossLen(e)
      if (length[e] < cw / 2 + 3) continue
      write(e, atStart, hasStopRange(e, atStart) ? cw / 2 + 1.5 : NaN, 0)
    }
  }
  return stopEnd
}
