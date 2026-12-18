/**
 * カントリーサイン（境界標識）の設置判定。
 *
 * 国道・都道・県道（trunk / primary / secondary）が区界・市界・県境を
 * またいだ所に、入る側の地名を出した標識を進む向きの左側に立てる。
 * 実物の地名標識と同じ考え方で、節度を守る:
 *   - 対象は幹線だけ（区道・生活道路には立てない。実物でもほぼ無い）
 *   - 境界をまたいだ直後（少し進んだ所）に立てる。橋・トンネルの中や
 *     交差点の中には立てず、前後で立てられる所を探す（描画側で判定）
 *   - 県境では県の標識の下に市・区の標識も併記する（描画側で2段にする）
 *   - 境界沿いに道がうねって何度もまたぐ所では、入った先がしばらく
 *     続く場合だけ立てる（短い出入りで標識が並ぶのを防ぐ）
 *   - 分離帯で分かれた上下線はそれぞれの向きに1枚ずつ（実物どおり）。
 *     側道など同じ向き・同じ遷移が近くに重なる場合は1枚に絞る
 *
 * 境界の判定は boundaries.ts の格子引きで遷移を見つけ、位置は正確な
 * ポリゴン判定の二分探索で詰める。
 */
import type { BoundaryIndex } from './boundaries.ts'

/** カントリーサインを立てる道路の種類（国道・主要都道県道・都道県道） */
export const COUNTRY_SIGN_KINDS = ['trunk', 'primary', 'secondary'] as const

/** 道路に沿って所属を見る間隔（m） */
export const COUNTRY_SIGN_STEP_M = 10
/** またいだ後、この距離だけ入った先が続く場合に立てる（m） */
export const COUNTRY_SIGN_STABLE_M = 90
/** 境界から標識までの距離（m。実物は境界のすぐ先） */
export const COUNTRY_SIGN_OFFSET_M = 10
/** 同じ遷移・同じ向きの標識を重ねない距離（m） */
export const COUNTRY_SIGN_DEDUPE_M = 150

/** 設置判定に必要なエッジの形（shared の Edge がそのまま入る） */
export interface CountrySignEdge {
  kind: string
  link: boolean
  tunnel: boolean
  length: number
  xs: ArrayLike<number>
  ys: ArrayLike<number>
  zs: ArrayLike<number>
  cum: ArrayLike<number>
  /** 次のエッジ（allEdges の番号。橋を渡った先へ配置を延ばすのに使う） */
  next?: ArrayLike<number>
}

export interface CountrySignSite {
  /** 境界をまたいだ地点（道路中心線上） */
  x: number
  y: number
  z: number
  /** 進む向き（単位ベクトル） */
  dx: number
  dz: number
  /** 入る側の行政界の番号（boundaries の areas） */
  area: number
  /** 出る側の行政界の番号（-1 = 範囲外から入る） */
  fromArea: number
  /** 県境か（県名＋市区町村名の2段表示にする） */
  prefectureBorder: boolean
  /** 対象エッジと、境界のエッジ内距離（描画側の配置調整用） */
  edge: CountrySignEdge
  s: number
}

/** エッジの距離 s の点と向き */
function pointAt(e: CountrySignEdge, s: number): { x: number; y: number; z: number; dx: number; dz: number } {
  const cum = e.cum
  const n = cum.length
  const sc = Math.min(Math.max(s, 0), e.length)
  let lo = 0
  let hi = n - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cum[mid] <= sc) lo = mid
    else hi = mid - 1
  }
  const segLen = Math.max(cum[lo + 1] - cum[lo], 1e-6)
  const t = Math.min(Math.max((sc - cum[lo]) / segLen, 0), 1)
  const x = e.xs[lo] + (e.xs[lo + 1] - e.xs[lo]) * t
  const y = e.ys[lo] + (e.ys[lo + 1] - e.ys[lo]) * t
  const z = e.zs[lo] + (e.zs[lo + 1] - e.zs[lo]) * t
  let dx = e.xs[lo + 1] - e.xs[lo]
  let dz = e.zs[lo + 1] - e.zs[lo]
  const l = Math.hypot(dx, dz) || 1
  dx /= l
  dz /= l
  return { x, y, z, dx, dz }
}

/**
 * 遷移の境界位置を二分探索で詰める。
 * 入る側のポリゴンに入った所を境界とし、入る側が範囲外（-1）のときは
 * 出る側のポリゴンから出た所を境界とする。
 */
function refineCrossing(
  e: CountrySignEdge,
  index: BoundaryIndex,
  s0: number,
  s1: number,
  fromArea: number,
  toArea: number,
): number {
  const inside = (s: number): boolean => {
    const p = pointAt(e, s)
    return toArea >= 0 ? index.contains(toArea, p.x, p.z) : !index.contains(fromArea, p.x, p.z)
  }
  let a = s0
  let b = s1
  // 格子引きと正確な判定がずれて両端とも同じ側になることがある。その場合は中点
  if (inside(a) === inside(b)) return (a + b) / 2
  for (let i = 0; i < 10; i++) {
    const m = (a + b) / 2
    if (inside(m) === inside(a)) a = m
    else b = m
  }
  return (a + b) / 2
}

/**
 * 全エッジからカントリーサインの設置場所を探す。
 * edges は向きつき（対面通行は逆向きエッジも含む allEdges）で渡す。
 * 両方向の標識がそれぞれの向きの左側に立つ。
 */
export function findCountrySigns(
  edges: readonly CountrySignEdge[],
  index: BoundaryIndex,
): CountrySignSite[] {
  const sites: CountrySignSite[] = []
  for (const e of edges) {
    if (!(COUNTRY_SIGN_KINDS as readonly string[]).includes(e.kind)) continue
    if (e.link || e.tunnel || e.length < COUNTRY_SIGN_STEP_M) continue
    // 道路に沿って所属を並べる
    const samples: { s: number; area: number }[] = []
    for (let s = 0; s <= e.length; s += COUNTRY_SIGN_STEP_M) {
      const p = pointAt(e, s)
      samples.push({ s, area: index.areaIndexAt(p.x, p.z) })
    }
    const tail = pointAt(e, e.length)
    samples.push({ s: e.length, area: index.areaIndexAt(tail.x, tail.z) })

    for (let i = 1; i < samples.length; i++) {
      const from = samples[i - 1].area
      const to = samples[i].area
      if (from === to) continue
      // 入る側が範囲外（データの端）へ出る遷移は立てない。
      // 範囲外から入る遷移は、入る側の地名が分かるので立てる
      if (to < 0) continue
      // 同じ市区町村のまま都県だけ変わることは無いが、都県のポリゴンしか
      // 無い所（市区町村データの欠け）では市区町村名が出せないので立てない
      if (!index.areas[to].municipality) continue
      // またいだ後、入った先がしばらく続くか（境界沿いのうねりで並べない）。
      // エッジが短くて先が見えない場合は、見える範囲で判断する
      let stable = true
      for (let d = COUNTRY_SIGN_STEP_M; d <= COUNTRY_SIGN_STABLE_M && stable; d += COUNTRY_SIGN_STEP_M) {
        const p = pointAt(e, Math.min(e.length, samples[i].s + d))
        if (index.areaIndexAt(p.x, p.z) !== to) stable = false
      }
      if (!stable) continue
      // またぐ前も出る側が続いていたか（直前に別の境界をまたいだばかりなら
      // 標識が重なるので、後の遷移だけを残す）
      if (from >= 0) {
        for (let d = COUNTRY_SIGN_STEP_M; d <= COUNTRY_SIGN_STABLE_M && stable; d += COUNTRY_SIGN_STEP_M) {
          const p = pointAt(e, Math.max(0, samples[i - 1].s - d))
          if (index.areaIndexAt(p.x, p.z) !== from) stable = false
        }
        if (!stable) continue
      }

      const s = refineCrossing(e, index, samples[i - 1].s, samples[i].s, from, to)
      const p = pointAt(e, s)
      const prefectureBorder =
        from < 0 || index.areas[from].prefecture !== index.areas[to].prefecture
      sites.push({
        x: p.x,
        y: p.y,
        z: p.z,
        dx: p.dx,
        dz: p.dz,
        area: to,
        fromArea: from,
        prefectureBorder,
        edge: e,
        s,
      })
    }
  }

  // 同じ遷移（出る側→入る側）・同じ向きが近くに重なる場合は1枚に絞る
  // （側道・分岐の重なり対策。上下線は向きが逆なので両方残る）
  const kept: CountrySignSite[] = []
  const grid = new Map<string, CountrySignSite[]>()
  for (const site of sites) {
    const key = `${site.fromArea}>${site.area}`
    const cx = Math.floor(site.x / COUNTRY_SIGN_DEDUPE_M)
    const cz = Math.floor(site.z / COUNTRY_SIGN_DEDUPE_M)
    let dup = false
    for (let i = -1; i <= 1 && !dup; i++) {
      for (let j = -1; j <= 1 && !dup; j++) {
        for (const o of grid.get(`${key}:${cx + i}_${cz + j}`) ?? []) {
          if (
            o.dx * site.dx + o.dz * site.dz > 0.6 &&
            Math.hypot(o.x - site.x, o.z - site.z) < COUNTRY_SIGN_DEDUPE_M
          ) {
            dup = true
          }
        }
      }
    }
    if (dup) continue
    kept.push(site)
    const k = `${key}:${cx}_${cz}`
    const list = grid.get(k)
    if (list) list.push(site)
    else grid.set(k, [site])
  }
  return kept
}
