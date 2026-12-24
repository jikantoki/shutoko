/**
 * 起動処理の計測。工程ごとに 時間・件数・メモリ・GC を記録する。
 *
 * 通常の起動では工程名と時間だけを1行で出す。BOOT_PROFILE=1 で詳しい表、
 * BOOT_PROFILE_JSON=ファイル名 で機械が読める形も書き出す。
 * 工程の境目で値を読むだけなので、計測の負荷は1工程あたり1ms未満。
 */
import { writeFileSync } from 'node:fs'
import { GCProfiler } from 'node:v8'

export interface BootPhase {
  name: string
  ms: number
  /** 同じ名前で呼ばれた回数（2回以上なら時間などは合計） */
  runs: number
  input: number | null
  output: number | null
  /** 工程の終わりの値（MB） */
  heapMb: number
  rssMb: number
  externalMb: number
  arrayBuffersMb: number
  /** 工程中の増減（MB。ヒープ＋ArrayBuffer） */
  deltaMb: number
  gcCount: number
  gcMs: number
}

const mb = (n: number) => Math.round((n / 1048576) * 10) / 10

export class BootProfiler {
  readonly startedAt = performance.now()
  readonly phases: BootPhase[] = []
  private last = this.startedAt
  private lastBytes: number
  private gc: GCProfiler | null

  constructor() {
    const m = process.memoryUsage()
    this.lastBytes = m.heapUsed + m.arrayBuffers
    this.gc = new GCProfiler()
    this.gc.start()
  }

  /** 直前の mark からここまでを1工程として記録する */
  mark(name: string, input: number | null = null, output: number | null = null): void {
    const now = performance.now()
    const m = process.memoryUsage()
    const stats = this.gc?.stop()?.statistics ?? []
    this.gc = new GCProfiler()
    this.gc.start()
    const bytes = m.heapUsed + m.arrayBuffers
    const row: BootPhase = {
      name, ms: now - this.last, runs: 1, input, output,
      heapMb: mb(m.heapUsed), rssMb: mb(m.rss), externalMb: mb(m.external), arrayBuffersMb: mb(m.arrayBuffers),
      deltaMb: mb(bytes - this.lastBytes), gcCount: stats.length,
      // cost はマイクロ秒
      gcMs: Math.round(stats.reduce((sum, s) => sum + s.cost, 0) / 100) / 10,
    }
    const same = this.phases.find((p) => p.name === name)
    if (same) {
      Object.assign(same, { ...row, ms: same.ms + row.ms, runs: same.runs + 1, deltaMb: same.deltaMb + row.deltaMb, gcCount: same.gcCount + row.gcCount, gcMs: same.gcMs + row.gcMs })
    } else this.phases.push(row)
    this.lastBytes = bytes
    this.last = performance.now()
  }

  /** 計測を終え、起動ログの行を返す */
  finish(): string[] {
    this.gc?.stop()
    this.gc = null
    const total = performance.now() - this.startedAt
    // maxRSS は KB（このプロセスが使った物理メモリの最大）
    const peakMb = Math.round(process.resourceUsage().maxRSS / 1024)
    const gcMs = this.phases.reduce((sum, p) => sum + p.gcMs, 0)
    const lines = [
      `[起動] 工程別: ${this.phases.map((p) => `${p.name}=${(p.ms / 1000).toFixed(2)}秒`).join(' ')}`,
      `[メモリ] 起動時のピークRSS 約${peakMb}MB / 起動中のGC ${(gcMs / 1000).toFixed(2)}秒`,
    ]
    if (process.env.BOOT_PROFILE === '1') {
      const head = ['工程', '秒', '入力件数', '出力件数', '増減MB', 'ヒープMB', 'AB_MB', 'external', 'RSS_MB', 'GC回', 'GCms']
      const rows = this.phases.map((p) => [
        p.name, (p.ms / 1000).toFixed(3), p.input ?? '-', p.output ?? '-', p.deltaMb.toFixed(1), p.heapMb, p.arrayBuffersMb, p.externalMb, p.rssMb, p.gcCount, p.gcMs.toFixed(1),
      ].map(String))
      for (const r of [head, ...rows]) lines.push(`[起動詳細] ${r.join('\t')}`)
    }
    const file = process.env.BOOT_PROFILE_JSON
    if (file) {
      try {
        writeFileSync(file, JSON.stringify({ totalMs: total, peakRssMb: peakMb, phases: this.phases }, null, 1))
      } catch (e) {
        lines.push(`[起動] 計測結果を書けませんでした（${file}）: ${(e as Error).message}`)
      }
    }
    return lines
  }
}
