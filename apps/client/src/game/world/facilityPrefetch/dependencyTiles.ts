/**
 * 施設配置が本当に必要とする参照タイル（店の重複確認・営業時間）の列挙と、
 * その取得を共有・優先順位付け・再試行するための小さなキュー。
 *
 * 以前は施設タイル1枚ごとに「タイル中心から半径810m分の店・営業時間」を
 * resident の onAdd の中で順番に待っていた。通信自体は10〜20msでも、
 * 低fpsでは await の再開が描画フレームをまたぎ、タイル枚数ぶんの
 * フレーム待機になっていた（docs/r2-claude-loading.md）。
 *
 * ここでは候補座標から、店は30m・営業時間は40m以内に入りうる参照タイル
 * だけを正確に列挙する。対象タイルが判明した時点で全候補分を一括で
 * キューへ入れ、同じ参照タイルは1つの Promise を共有する。配置は
 * 依存が揃ったタイルから進み、全件の完了を待つバリアにはしない。
 *
 * 取得そのものは共通基盤 pointTiles.ts（同時取得6件・取得中共有・
 * キャッシュ）に任せ、ここでは二重実装しない。このキューが担うのは
 * 「施設側で何を・どの順に・何回まで同時に要求するか」と、失敗した
 * 参照タイルを静止中でも取り直す再試行だけである。
 */

export interface RefPoint {
  x: number
  z: number
}

/**
 * 点群から radius 以内に入りうるタイルキーの集合。
 * タイル矩形までの最短距離が radius 以下のものだけを返すので、
 * 境界の向こう側の参照（店30m・営業時間40m）も漏らさず、
 * 無関係な隣接タイルは含めない。
 */
export function refTileKeysNearPoints(
  points: readonly RefPoint[],
  tileSize: number,
  radius: number,
): Set<string> {
  const out = new Set<string>()
  if (!(tileSize > 0) || !Number.isFinite(tileSize)) return out
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue
    const tx0 = Math.floor((p.x - radius) / tileSize)
    const tx1 = Math.floor((p.x + radius) / tileSize)
    const tz0 = Math.floor((p.z - radius) / tileSize)
    const tz1 = Math.floor((p.z + radius) / tileSize)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const nx = Math.max(tx * tileSize, Math.min(p.x, (tx + 1) * tileSize))
        const nz = Math.max(tz * tileSize, Math.min(p.z, (tz + 1) * tileSize))
        if (Math.hypot(nx - p.x, nz - p.z) <= radius) out.add(`${tx}_${tz}`)
      }
    }
  }
  return out
}

/** タイルキーの中心座標（ensure の中心に使う。半径0でそのタイルだけ読める） */
export function refTileCenter(key: string, tileSize: number): RefPoint {
  const [tx, tz] = key.split('_').map(Number)
  return { x: (tx + 0.5) * tileSize, z: (tz + 0.5) * tileSize }
}

/**
 * 参照タイルの優先度。小さいほど先に取得する。
 * プレイヤーに近いものを先にし、進行方向（front）が分かれば
 * 前方のタイルを少し繰り上げる。表示範囲外の先読みが
 * 足元の配置を塞がないようにするための順序付け。
 */
export function refTilePriority(
  key: string,
  tileSize: number,
  x: number,
  z: number,
  front?: { x: number; z: number } | null,
): number {
  const c = refTileCenter(key, tileSize)
  const dx = c.x - x
  const dz = c.z - z
  const d = Math.hypot(dx, dz)
  if (!front || d === 0) return d
  const dot = (dx * front.x + dz * front.z) / d
  return d - 300 * dot
}

export type RefLoadState = 'queued' | 'loading' | 'retry-wait'

export interface RefLoadStats {
  /** キューへ入れた一意な参照タイル数（累計） */
  enqueued: number
  /** 既に進行中の同じ参照タイルへ合流した回数（重複取得を防いだ分） */
  duplicateJoins: number
  /** 実際の取得試行回数（再試行含む） */
  attempts: number
  /** 取得に成功して完了した参照タイル数 */
  succeeded: number
  /** 取得に失敗した試行回数 */
  failedAttempts: number
  /** 遠ざかった等で取り消した参照タイル数 */
  cancelled: number
  /** 同時実行数の最大値 */
  maxActive: number
  /** 待機列の最大長 */
  maxQueue: number
  /** 現在の未完了数（待機・取得中・再試行待ちの合計） */
  pending: number
  queued: number
  loading: number
  retryWait: number
}

interface RefEntry {
  id: string
  cx: number
  cz: number
  priority: number
  load: () => Promise<boolean>
  state: RefLoadState
  attempts: number
  timer: ReturnType<typeof setTimeout> | null
  cancelled: boolean
  resolve: (ok: boolean) => void
  promise: Promise<boolean>
}

/** 失敗時の再試行間隔。pointTiles 側 resident（Muse02）と同じ刻みで、以後は上限で繰り返す */
const RETRY_DELAYS_MS = [500, 1500, 4000]

/**
 * 参照タイル取得の共有キュー。
 *
 * - 同じ id は1つだけ実行し、後続の要求は同じ Promise へ合流する
 *   （複数施設タイル・複数 resident・先読みと配置時要求の重複を防ぐ）
 * - 同時実行は上限付き（既定6。pointTiles の全体上限と同じで、
 *   施設だけで通信スロットを占有し続けない）
 * - 待機中は優先度順に開始する。合流時に優先度が上がれば繰り上げる
 * - 失敗（load が false を返す／例外）は間隔を空けて再試行し、
 *   静止中でも復帰する。成功するまで Promise は解決しないので、
 *   呼び出し側は未到着のまま重複判定・配置を確定しない
 * - 遠ざかった分は cancelWhere で取り消し、タイマーも残さない。
 *   実行中の取得自体は止められないが、結果は捨てる
 *   （呼び出し側の add 系処理が遠方分を後で掃除する前提）
 * - 完了したエントリは保持しない。取得済みデータの再利用は
 *   pointTiles のキャッシュと呼び出し側の常駐集合に任せる
 */
export class RefLoadQueue {
  private entries = new Map<string, RefEntry>()
  private active = 0
  private maxActiveLimit: number
  private statsData = {
    enqueued: 0,
    duplicateJoins: 0,
    attempts: 0,
    succeeded: 0,
    failedAttempts: 0,
    cancelled: 0,
    maxActive: 0,
    maxQueue: 0,
  }

  constructor(maxActive = 6) {
    this.maxActiveLimit = Math.max(1, Math.floor(maxActive) || 1)
  }

  get pendingCount(): number {
    return this.entries.size
  }

  get stats(): RefLoadStats {
    let queued = 0
    let loading = 0
    let retryWait = 0
    for (const e of this.entries.values()) {
      if (e.state === 'queued') queued++
      else if (e.state === 'loading') loading++
      else retryWait++
    }
    return {
      ...this.statsData,
      pending: this.entries.size,
      queued,
      loading,
      retryWait,
    }
  }

  /**
   * 参照タイル1件の取得を要求する。成功で true、取り消しで false。
   * 失敗は内部で再試行するため、false は取り消しのときだけ返る。
   */
  enqueue(
    id: string,
    cx: number,
    cz: number,
    priority: number,
    load: () => Promise<boolean>,
  ): Promise<boolean> {
    const existing = this.entries.get(id)
    if (existing && !existing.cancelled) {
      this.statsData.duplicateJoins++
      if (priority < existing.priority) existing.priority = priority
      return existing.promise
    }
    let resolve!: (ok: boolean) => void
    const promise = new Promise<boolean>((r) => {
      resolve = r
    })
    const entry: RefEntry = {
      id,
      cx,
      cz,
      priority,
      load,
      state: 'queued',
      attempts: 0,
      timer: null,
      cancelled: false,
      resolve,
      promise,
    }
    this.entries.set(id, entry)
    this.statsData.enqueued++
    this.pump()
    const queued = [...this.entries.values()].filter((e) => e.state === 'queued').length
    if (queued > this.statsData.maxQueue) this.statsData.maxQueue = queued
    return promise
  }

  /** 条件に合う未完了エントリを取り消す（遠距離ジャンプ・破棄時） */
  cancelWhere(predicate: (entry: { id: string; cx: number; cz: number }) => boolean): number {
    let n = 0
    for (const entry of [...this.entries.values()]) {
      if (!predicate(entry)) continue
      this.cancelEntry(entry)
      n++
    }
    if (n) this.pump()
    return n
  }

  /** 全て取り消してタイマーを残さない（再初期化・破棄時） */
  dispose(): void {
    for (const entry of [...this.entries.values()]) this.cancelEntry(entry)
  }

  private cancelEntry(entry: RefEntry): void {
    if (entry.cancelled) return
    entry.cancelled = true
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id)
    this.statsData.cancelled++
    entry.resolve(false)
  }

  private pump(): void {
    while (this.active < this.maxActiveLimit) {
      let best: RefEntry | null = null
      for (const e of this.entries.values()) {
        if (e.state !== 'queued' || e.cancelled) continue
        if (!best || e.priority < best.priority) best = e
      }
      if (!best) return
      void this.run(best)
    }
  }

  private async run(entry: RefEntry): Promise<void> {
    entry.state = 'loading'
    entry.attempts++
    this.statsData.attempts++
    this.active++
    if (this.active > this.statsData.maxActive) this.statsData.maxActive = this.active
    let ok = false
    try {
      ok = await entry.load()
    } catch {
      ok = false
    }
    this.active--
    if (entry.cancelled) {
      this.pump()
      return
    }
    if (ok) {
      if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id)
      this.statsData.succeeded++
      entry.resolve(true)
      this.pump()
      return
    }
    this.statsData.failedAttempts++
    entry.state = 'retry-wait'
    const delay = RETRY_DELAYS_MS[Math.min(entry.attempts - 1, RETRY_DELAYS_MS.length - 1)]
    entry.timer = setTimeout(() => {
      entry.timer = null
      if (entry.cancelled) return
      entry.state = 'queued'
      this.pump()
    }, delay)
    // 静止中の復帰を保証するため unref しない。取り消し・dispose で必ず消す
    this.pump()
  }
}
