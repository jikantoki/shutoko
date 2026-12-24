/**
 * GPU 実時間の計測（EXT_disjoint_timer_query_webgl2）。
 *
 * フレーム時間だけでは「GPU に余力があるか」が分からない場面がある。
 * vsync 上限（60Hz なら16.7ms）でフレーム時間が張り付いていても、
 * GPU 自体は10msで終わって残りを待っているだけ、ということがあるため。
 * 最高画質で余力を内部解像度（スーパーサンプリング）に回す判定と、
 * 性能表示の GPU ms に使う。
 *
 * 1フレームの中の描画は本描画だけではない（車体反射・濡れ路面反射・
 * 水面反射が先にシーンを描く）。以前は本描画（composer.render）の前後
 * だけを挟んでいたため、反射のあるフレームの GPU 時間を過小評価し、
 * 余力判定が楽観的になっていた。現在は beginFrame/endFrame の間で
 * begin/end を複数区間（反射区間＋本描画区間）挟み、区間の合計を
 * そのフレームの GPU 実時間とする。区間の間の CPU 待ち（GPU が暇な
 * 時間）は含めない。begin/end だけの従来の呼び方もそのまま使える
 * （1区間だけのフレームとして扱う）。
 *
 * 負荷を増やさないための工夫:
 * - クエリオブジェクトはプールで使い回す（毎フレーム createQuery しない）
 * - 結果の回収（poll）はフレームに1回だけ（以前は begin と end の2回で、
 *   GPU_DISJOINT の getParameter も毎回払っていた）
 * - 未回収クエリが上限（32件＝反射込み約8フレーム分）に達したら発行を
 *   止める。旧上限8件は反射3系統＋本描画で実質2フレーム分しかなく、
 *   高fps時に飽和して emaMs が常時 null 化し、動的解像度がフレーム
 *   時間だけの判定へ落ちて単発スパイクで下がる経路があった（R3）。
 *   飽和・不連続では emaMs を即 null にせず、最終正常値と鮮度
 *   （emaAgeMs）を保持する。古い値かどうかは呼び出し側が鮮度で判断する
 * 拡張が無い環境では何もしない。
 */
import type * as THREE from 'three'

interface TimerQueryExt {
  TIME_ELAPSED_EXT: number
  GPU_DISJOINT_EXT: number
}

/** 未回収クエリの上限。これを超えたら発行を止めて未計測扱いにする */
const MAX_PENDING = 32
/** 1フレームで測れる区間の上限（反射3系統＋本描画＋予備） */
const MAX_SEGMENTS = 6

interface FrameSlot {
  /** このフレームで発行したクエリ（解決済みは null に戻す） */
  queries: (WebGLQuery | null)[]
  /** 発行した区間数 */
  issued: number
  /** 解決した区間数 */
  resolved: number
  /** 解決済み区間の合計（ns） */
  totalNs: number
  /** 発行を諦めた区間がある（合計が実態より小さいので捨てる） */
  incomplete: boolean
  /** endFrame 済み（これ以上区間を足さない） */
  sealed: boolean
}

function newSlot(): FrameSlot {
  return {
    queries: new Array<WebGLQuery | null>(MAX_SEGMENTS).fill(null),
    issued: 0,
    resolved: 0,
    totalNs: 0,
    incomplete: false,
    sealed: false,
  }
}

export class GpuTimer {
  /** GPU 実時間の移動平均（ms、区間合計）。未計測・拡張なしは null */
  emaMs: number | null = null
  /** 直近に解決したフレームの GPU 実時間（ms）。未計測は null */
  lastMs: number | null = null
  /** emaMs が最後に更新された時刻（performance.now 基準）。未計測は -Infinity */
  private emaUpdatedAtMs = -Infinity
  /** emaMs の鮮度（ms）。呼び出し側は古い値を余力判定に使わないこと */
  emaAgeMs(nowMs: number): number {
    return nowMs - this.emaUpdatedAtMs
  }
  private gl: WebGL2RenderingContext | null = null
  private ext: TimerQueryExt | null = null
  /** 解決待ちフレーム（古い順）。スロット自体も使い回す */
  private pending: FrameSlot[] = []
  private freeSlots: FrameSlot[] = []
  /** 解決済みクエリのプール（createQuery の繰り返しを避ける） */
  private queryPool: WebGLQuery[] = []
  private active: WebGLQuery | null = null
  /** 計測中のフレーム（beginFrame〜endFrame）。従来呼び方では begin で暗黙に開く */
  private current: FrameSlot | null = null
  private implicitFrame = false
  private pendingQueries = 0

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

  /** フレームの計測を始める。以後 endFrame までの begin/end 区間を合計する */
  beginFrame(): void {
    if (!this.gl || !this.ext || this.current) return
    this.current = this.freeSlots.pop() ?? newSlot()
    this.implicitFrame = false
  }

  /** 区間の計測を始める（反射の描画、本描画など） */
  begin(): void {
    if (!this.gl || !this.ext || this.active) return
    if (!this.current) {
      this.beginFrame()
      this.implicitFrame = true
      if (!this.current) return
    }
    const slot = this.current
    if (slot.issued >= MAX_SEGMENTS || this.pendingQueries >= MAX_PENDING || this.gl.isContextLost()) {
      // 測り切れないフレームの合計は実態より小さく出るため、そのサンプル
      // だけ捨てる。emaMs は最終正常値を保持し、鮮度で古さを判断する
      slot.incomplete = true
      return
    }
    const query = this.queryPool.pop() ?? this.gl.createQuery()
    if (!query) {
      slot.incomplete = true
      return
    }
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query)
    this.active = query
  }

  /** 区間の計測を終える */
  end(): void {
    if (!this.gl || !this.ext || !this.current) return
    if (!this.active) {
      // 発行を諦めた区間。従来呼び方（暗黙フレーム）ではここでフレームを閉じて
      // 回収まで進める（不連続の検出と後片付けを次のフレームへ持ち越さない）
      if (this.implicitFrame) this.endFrame()
      return
    }
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT)
    const slot = this.current
    slot.queries[slot.issued++] = this.active
    this.pendingQueries++
    this.active = null
    if (this.implicitFrame) this.endFrame()
  }

  /** フレームの計測を終え、解決済みフレームを回収する（GPU を待たない） */
  endFrame(): void {
    if (!this.gl || !this.ext) return
    this.implicitFrame = false
    if (this.active) this.end()
    if (this.current) {
      this.current.sealed = true
      // 区間が1つも無いフレーム（反射も本描画も無かった）は記録しない
      if (this.current.issued > 0 || this.current.incomplete) this.pending.push(this.current)
      else this.releaseSlot(this.current)
      this.current = null
      this.implicitFrame = false
    }
    this.poll()
  }

  /** 結果が出たフレームを古い順に回収する（準備できた分だけ。1フレームに1回だけ呼ぶ） */
  private poll(): void {
    if (!this.gl || !this.ext || this.pending.length === 0) return
    const disjoint = this.gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean
    if (disjoint) {
      // 不連続が起きた区間の結果は信用できない。未回収を全部捨てて測り直す。
      // emaMs は最終正常値を残すが鮮度を失効させ、余力判定には使わせない
      this.emaUpdatedAtMs = -Infinity
      for (const slot of this.pending) {
        for (let i = 0; i < slot.issued; i++) {
          const q = slot.queries[i]
          if (q) this.gl.deleteQuery(q)
        }
        this.releaseSlot(slot)
      }
      this.pending.length = 0
      this.pendingQueries = 0
      // プール分も捨てる（不連続の前後で状態が分からないため。次回から作り直す）
      for (const q of this.queryPool) this.gl.deleteQuery(q)
      this.queryPool.length = 0
      return
    }
    while (this.pending.length > 0) {
      const slot = this.pending[0]
      let blocked = false
      for (let i = 0; i < slot.issued; i++) {
        const q = slot.queries[i]
        if (!q) continue
        if (!this.gl.getQueryParameter(q, this.gl.QUERY_RESULT_AVAILABLE)) {
          blocked = true
          break
        }
        slot.totalNs += this.gl.getQueryParameter(q, this.gl.QUERY_RESULT) as number
        slot.queries[i] = null
        slot.resolved++
        this.pendingQueries--
        this.queryPool.push(q)
      }
      if (blocked) break
      this.pending.shift()
      const ms = slot.totalNs / 1e6
      if (!slot.incomplete && ms > 0 && ms < 250) {
        this.lastMs = ms
        this.emaMs = this.emaMs === null ? ms : this.emaMs + (ms - this.emaMs) * 0.05
        this.emaUpdatedAtMs = performance.now()
      }
      // 不完全・異常値のサンプルは捨てるだけ（emaMs は鮮度で判断）
      this.releaseSlot(slot)
    }
  }

  private releaseSlot(slot: FrameSlot): void {
    slot.queries.fill(null)
    slot.issued = 0
    slot.resolved = 0
    slot.totalNs = 0
    slot.incomplete = false
    slot.sealed = false
    if (this.freeSlots.length < MAX_PENDING + 2) this.freeSlots.push(slot)
  }

  dispose(): void {
    if (!this.gl) return
    if (this.active) this.gl.deleteQuery(this.active)
    for (const slot of this.pending) {
      for (let i = 0; i < slot.issued; i++) {
        const q = slot.queries[i]
        if (q) this.gl.deleteQuery(q)
      }
    }
    if (this.current) {
      for (let i = 0; i < this.current.issued; i++) {
        const q = this.current.queries[i]
        if (q) this.gl.deleteQuery(q)
      }
    }
    for (const q of this.queryPool) this.gl.deleteQuery(q)
    this.active = null
    this.current = null
    this.pending = []
    this.queryPool = []
    this.pendingQueries = 0
  }
}
