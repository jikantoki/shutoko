/**
 * JARTIC の交通規制情報（拡張版標準フォーマット）を、道路ネットワークに当てはめる。
 *
 * 規制は緯度経度（点・線・面）だけで、OSM の道路との対応は持っていないので、近くて向きのそろった道路に自動で当てはめる。
 *
 *   最高速度（線）       … 線に沿っている道路（距離9m以内・向きがそろっている所が6割以上）の制限速度を置き換える
 *   最高速度（区域）     … ゾーン30など。区域の中の生活道路・施設内の道の制限速度
 *   駐車禁止・駐停車禁止 … 道路に印（時間帯つき）
 *   路線バス等専用・優先通行帯 … 道路に印（時間帯つき）
 *   転回禁止             … 道路に印
 *   一時停止・信号機     … 点として追加（OSM の点と近いものは重ねない）
 *   指定方向外・右左折禁止 … 交差点の位置・進入する向き・進める向きの座標として残し、実行時に道路のつながりへ当てはめる
 *
 * 入力は tools/jartic/extract_jartic.py が書き出した、範囲内の規制だけの CSV（UTF-8）。
 */
import { readFileSync } from 'node:fs'
import { lonLatToLocal } from '../../packages/shared/src/geo.ts'
import type { EdgeData, PointData, TurnData } from '../../packages/shared/src/network.ts'

type XZ = [number, number]

/** CSV を読む（ダブルクォート・改行入りの値に対応） */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cur += '"'
          i++
        } else q = false
      } else cur += c
    } else if (c === '"') q = true
    else if (c === ',') {
      row.push(cur)
      cur = ''
    } else if (c === '\n') {
      row.push(cur)
      rows.push(row)
      row = []
      cur = ''
    } else if (c !== '\r') cur += c
  }
  if (cur || row.length) {
    row.push(cur)
    rows.push(row)
  }
  return rows
}

/** "経度 緯度;経度 緯度;…" → ゲーム内の座標 */
function coords(s: string): XZ[] {
  const out: XZ[] = []
  for (const p of s.split(';')) {
    const [a, b] = p.trim().split(/\s+/).map(Number)
    if (Number.isFinite(a) && Number.isFinite(b)) out.push(lonLatToLocal(a, b))
  }
  return out
}

/** 規制時間（"800"〜"2000"）。終日・指定なしは undefined */
function timeOf(r: Record<string, string>): [number, number] | undefined {
  const s = parseInt(r['規制時間1_開始'], 10)
  const e = parseInt(r['規制時間1_終了'], 10)
  if (!Number.isFinite(s) || !Number.isFinite(e)) return undefined
  if (s === 0 && e >= 2400) return undefined
  return [s, e]
}

function distToLine(line: XZ[], x: number, z: number): { d: number; dx: number; dz: number } {
  let best = { d: Infinity, dx: 1, dz: 0 }
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, az] = line[i]
    const [bx, bz] = line[i + 1]
    const sx = bx - ax, sz = bz - az
    const l2 = sx * sx + sz * sz
    if (l2 < 1e-6) continue
    const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
    const d = Math.hypot(x - ax - sx * t, z - az - sz * t)
    if (d < best.d) {
      const l = Math.sqrt(l2)
      best = { d, dx: sx / l, dz: sz / l }
    }
  }
  return best
}

function insidePolygon(poly: XZ[], x: number, z: number): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]
    const [xj, zj] = poly[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c
  }
  return c
}

/** エッジの上の点（10m おき）と、その場所の向き */
function edgeSamples(e: EdgeData): { x: number; z: number; dx: number; dz: number }[] {
  const out: { x: number; z: number; dx: number; dz: number }[] = []
  const p = e.pts
  for (let i = 0; i + 5 < p.length; i += 3) {
    const ax = p[i], az = p[i + 2], bx = p[i + 3], bz = p[i + 5]
    const l = Math.hypot(bx - ax, bz - az)
    if (l < 0.01) continue
    const n = Math.max(1, Math.ceil(l / 10))
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n
      out.push({ x: ax + (bx - ax) * t, z: az + (bz - az) * t, dx: (bx - ax) / l, dz: (bz - az) / l })
    }
  }
  return out
}

export interface JarticStats {
  [k: string]: number
}

export function applyJartic(
  csvPath: string,
  edges: EdgeData[],
  points: PointData[],
): { turns: TurnData[]; stats: JarticStats } {
  const rows = parseCsv(readFileSync(csvPath, 'utf8'))
  const head = rows[0]
  const recs = rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])))
  const stats: JarticStats = {}
  const inc = (k: string, n = 1) => (stats[k] = (stats[k] ?? 0) + n)

  // ---- エッジの升目（線に近いエッジを探す） ----
  const CELL = 40
  const grid = new Map<number, number[]>()
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)
  for (const e of edges) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < e.pts.length; i += 3) {
      minX = Math.min(minX, e.pts[i]); maxX = Math.max(maxX, e.pts[i])
      minZ = Math.min(minZ, e.pts[i + 2]); maxZ = Math.max(maxZ, e.pts[i + 2])
    }
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz++) {
        const k = key(cx, cz)
        let l = grid.get(k)
        if (!l) grid.set(k, (l = []))
        l.push(e.id)
      }
    }
  }
  const samples = new Map<number, ReturnType<typeof edgeSamples>>()
  const samplesOf = (e: EdgeData) => samples.get(e.id) ?? samples.set(e.id, edgeSamples(e)).get(e.id)!

  /** 線に沿っている道路（向きがそろい、9m以内にある部分が 6 割以上） */
  function edgesAlong(line: XZ[], motorway: boolean, need = 0.6): EdgeData[] {
    const ids = new Set<number>()
    for (const [x, z] of line) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const id of grid.get(key(Math.floor(x / CELL) + dx, Math.floor(z / CELL) + dz)) ?? []) ids.add(id)
        }
      }
    }
    // 線の途中の点も（長い区間で、端の点だけだと拾えないため）
    for (let i = 0; i < line.length - 1; i++) {
      const [ax, az] = line[i], [bx, bz] = line[i + 1]
      const n = Math.floor(Math.hypot(bx - ax, bz - az) / CELL)
      for (let k = 1; k <= n; k++) {
        const x = ax + ((bx - ax) * k) / (n + 1), z = az + ((bz - az) * k) / (n + 1)
        for (const id of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) ids.add(id)
      }
    }
    const out: EdgeData[] = []
    for (const id of ids) {
      const e = edges[id]
      if ((e.kind === 'motorway') !== motorway) continue
      const ss = samplesOf(e)
      if (ss.length === 0) continue
      let ok = 0
      for (const s of ss) {
        const d = distToLine(line, s.x, s.z)
        if (d.d < 9 && Math.abs(d.dx * s.dx + d.dz * s.dz) > 0.85) ok++
      }
      if (ok / ss.length >= need) out.push(e)
    }
    return out
  }

  // ---- 最高速度（線） ----
  const jSpeed = new Map<number, number>()
  const zones: { poly: XZ[]; v: number }[] = []
  for (const r of recs) {
    const code = r['共通規制種別コード']
    if (code !== '112' && code !== '113' && code !== '114') continue
    const v = parseInt(r['速度'], 10)
    if (!Number.isFinite(v) || v <= 0) continue
    const geo = coords(r['規制場所の経度緯度'])
    if (geo.length < 2) continue
    if (r['点・線・面コード'] === '3' || code === '114') {
      zones.push({ poly: geo, v })
      continue
    }
    const motorway = r['県別規制種別名称'].includes('自動車道')
    for (const e of edgesAlong(geo, motorway)) {
      const cur = jSpeed.get(e.id)
      jSpeed.set(e.id, cur === undefined ? v : Math.min(cur, v))
    }
  }
  for (const [id, v] of jSpeed) {
    if (edges[id].limit !== v) inc('制限速度を変えた道路')
    edges[id].limit = v
    edges[id].ls = 1
  }
  inc('制限速度（線）を当てはめた道路', jSpeed.size)
  // ゾーン30など: 区域の中の細い道
  for (const e of edges) {
    if (jSpeed.has(e.id) || (e.kind !== 'residential' && e.kind !== 'service')) continue
    const m = Math.floor(e.pts.length / 6) * 3
    const x = e.pts[m], z = e.pts[m + 2]
    for (const zn of zones) {
      if (insidePolygon(zn.poly, x, z)) {
        if (e.limit !== zn.v) inc('制限速度を変えた道路')
        e.limit = zn.v
        e.ls = 2
        inc('ゾーン（区域）の制限速度を当てはめた道路')
        break
      }
    }
  }

  // ---- 駐車禁止・駐停車禁止・バス専用/優先・転回禁止（線） ----
  for (const r of recs) {
    const code = r['共通規制種別コード']
    const name = r['県別規制種別名称']
    if (r['点・線・面コード'] !== '2') continue
    let kind = ''
    if (code === '115' && name.startsWith('駐車禁止')) kind = 'np'
    else if (code === '65') kind = 'ns'
    else if ((code === '111' && name.includes('バス')) || code === '24') kind = code === '24' ? 'busP' : 'bus'
    else if (code === '51') kind = 'nu'
    if (!kind) continue
    const geo = coords(r['規制場所の経度緯度'])
    if (geo.length < 2) continue
    const t = timeOf(r)
    for (const e of edgesAlong(geo, false, 0.5)) {
      if (kind === 'np' || kind === 'ns') {
        // 駐停車禁止の方が強い
        if (kind === 'ns' || !e.np) {
          e.np = kind === 'ns' ? 2 : 1
          if (t) e.npt = t
          else delete e.npt
        }
        inc(kind === 'ns' ? '駐停車禁止の道路' : '駐車禁止の道路')
      } else if (kind === 'bus' || kind === 'busP') {
        e.bus = kind === 'bus' ? 1 : 2
        if (t) e.bust = t
        inc('バス専用・優先通行帯の道路')
      } else {
        e.nu = 1
        inc('転回禁止の道路')
      }
    }
  }

  // ---- 一時停止・信号機（点） ----
  const near = (list: PointData[], x: number, z: number, r: number) => list.some((p) => Math.hypot(p.x - x, p.z - z) < r)
  const osmSignals = points.filter((p) => p.kind === 'traffic_signals')
  const osmStops = points.filter((p) => p.kind === 'stop')
  for (const r of recs) {
    const code = r['共通規制種別コード']
    if (code !== '63' && code !== '98') continue
    const [p] = coords(r['規制場所の経度緯度'])
    if (!p) continue
    const [x, z] = p
    if (code === '98') {
      if (near(osmSignals, x, z, 25)) continue
      points.push({ kind: 'traffic_signals', x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 })
      inc('追加した信号')
    } else {
      if (near(osmStops, x, z, 8)) continue
      points.push({ kind: 'stop', x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 })
      inc('追加した一時停止')
    }
  }

  // ---- 指定方向外・右左折禁止（点＋向き） ----
  const turns: TurnData[] = []
  const r2 = (v: number) => Math.round(v * 10) / 10
  for (const r of recs) {
    if (r['共通規制種別コード'] !== '12') continue
    const [p] = coords(r['規制場所の経度緯度'])
    const [a] = coords(r['進入方向(座標)'])
    if (!p || !a) continue
    const allow = coords(r['指定する方向(座標)'])
    const name = r['県別規制種別名称']
    // 進める向きの座標がないときは、名前から禁止する曲がり方を決める
    const ban = allow.length
      ? undefined
      : name.includes('右折及び直進')
        ? 'RS'
        : name.includes('右折') && name.includes('左折')
          ? 'L'
          : name.includes('右折')
            ? 'R'
            : name.includes('左折')
              ? 'L'
              : ''
    if (!allow.length && !ban) continue
    const t: TurnData = { x: r2(p[0]), z: r2(p[1]), ax: r2(a[0]), az: r2(a[1]) }
    if (allow.length) t.allow = allow.map(([x, z]) => [r2(x), r2(z)])
    if (ban) t.ban = ban
    const time = timeOf(r)
    if (time) t.t = time
    turns.push(t)
  }
  inc('指定方向外・右左折禁止', turns.length)
  return { turns, stats }
}
