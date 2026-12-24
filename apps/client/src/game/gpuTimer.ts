/**
 * GPU 実時間の計測（EXT_disjoint_timer_query_webgl2）。
 *
 * フレーム時間だけでは「GPU に余力があるか」が分からない場面がある。
 * vsync 上限（60Hz なら16.7ms）でフレーム時間が張り付いていても、
 * GPU 自体は10msで終わって残りを待っているだけ、ということがあるため。
 * 最高画質で余力を内部解像度（スーパーサンプリング）に回す判定と、
 * 性能表示の GPU ms に使う。
 *
 * 計測はポストプロセス一式（composer.render）の前後だけを挟む。
 * 反射の撮影など、その前に描いた分は含まない（余力判定は少し楽観的になるため、
 * 動的解像度側で刻みを抑えて相殺する）。拡張が無い環境では何もしない。
 */
import type * as THREE from 'three'

interface TimerQueryExt {
  TIME_ELAPSED_EXT: number
  GPU_DISJOINT_EXT: number
}

export class GpuTimer {
  /** GPU 実時間の移動平均（ms）。未計測・拡張なしは null */
  emaMs: number | null = null
  private gl: WebGL2RenderingContext | null = null
  private ext: TimerQueryExt | null = null
  private pending: WebGLQuery[] = []
  private active: WebGLQuery | null = null

  constructor(renderer: THREE.WebGLRenderer) {
    try {
      const gl = renderer.getContext() as WebGL2RenderingContext
      const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null
      if (ext) {
        this.gl = gl
        this.ext = ext
      }
    } catch {
      // 取れない環境では計測なし（フレーム時間だけで判定する）
    }
  }

  begin(): void {
    if (!this.gl || !this.ext || this.active) return
    this.poll()
    if (this.pending.length >= 8 || this.gl.isContextLost()) {
      this.emaMs = null
      return
    }
    const query = this.gl.createQuery()
    if (!query) return
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query)
    this.active = query
  }

  end(): void {
    if (!this.gl || !this.ext || !this.active) return
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT)
    this.pending.push(this.active)
    this.active = null
    this.poll()
  }

  /** 結果が出たクエリを回収する（GPU を待たない。古い順に、準備できた分だけ） */
  private poll(): void {
    if (!this.gl || !this.ext) return
    const disjoint = this.gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean
    if (disjoint) {
      this.emaMs = null
      for (const query of this.pending) this.gl.deleteQuery(query)
      this.pending.length = 0
      return
    }
    while (this.pending.length > 0) {
      const query = this.pending[0]
      if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) break
      this.pending.shift()
      const ms = (this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) as number) / 1e6
      if (ms > 0 && ms < 250) {
        this.emaMs = this.emaMs === null ? ms : this.emaMs + (ms - this.emaMs) * 0.05
      } else this.emaMs = null
      this.gl.deleteQuery(query)
    }

  }

  dispose(): void {
    if (!this.gl) return
    if (this.active) this.gl.deleteQuery(this.active)
    for (const query of this.pending) this.gl.deleteQuery(query)
    this.active = null
    this.pending = []
  }
}
