/**
 * 地図（全体地図・ミニマップ・/view）で、立体の建物が入っていない地域を
 * グレーアウトする層（2026-12-24）。
 *
 * 判定は建物タイル索引（data/bldg/index.json）から作る BuildingCoverage
 * （@shutoko/shared）で、配達・タクシー・サーバーイベントの目的地除外と
 * 同じ判定を使う。索引は約0.5MBあるため、地図を初めて描くときに
 * 遅延読み込みし、届いたら version を上げて静的レイヤーを描き直させる。
 * 読めなければグレーアウトしない（従来表示のまま）。
 *
 * 描き方は、表示範囲の500mタイルのうち無建物地域のタイルへ、
 * 80%グレーアウト（明るさ約20%）になる灰色の幕を重ねる。横方向に連続するタイルは
 * 1つの矩形にまとめる（全体表示では表示範囲が数万タイルになるため）。
 * 幕は道路・鉄道の上、ラベル・ピン・自分の矢印の下に描く想定で、
 * 呼び出し側がその順序で呼ぶ。
 */
import { BuildingCoverage, type BuildingTileIndex } from '@shutoko/shared'

/** グレーアウトの幕（80%グレーアウト＝明るさ約20%＋灰色寄せ。2026-12-24に約50%から濃くした） */
const GRAYOUT_FILL = 'rgba(38, 42, 52, 0.8)'

export class BuildingCoverageLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private coverage: BuildingCoverage | null = null
  private started = false

  constructor(private indexUrl: string) {}

  /** 初回描画時に読み込みを始める（地図を開かないセッションでは読まない） */
  private start(): void {
    if (this.started || !this.indexUrl) return
    this.started = true
    void fetch(this.indexUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const index = (await res.json()) as BuildingTileIndex
        if (!index.tiles?.length) return
        this.coverage = new BuildingCoverage(index)
        this.version++
      })
      .catch((e) => {
        console.warn('[地図] 建物タイル索引が読めないため無建物地域のグレーアウトをしません', e)
      })
  }

  /**
   * 無建物地域へ幕を描く。matrix はゲーム内座標→画面座標の変換行列、
   * cx/cz は表示中心、halfWm/halfHm は表示範囲の半分の広さ（m）。
   * 回転するミニマップでも使えるよう、範囲は対角ぶん広めに取る。
   */
  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    cx: number,
    cz: number,
    halfWm: number,
    halfHm: number,
  ): void {
    this.start()
    const cov = this.coverage
    if (!cov) return
    const ts = cov.tileSize
    const reach = Math.hypot(halfWm, halfHm)
    const tx0 = Math.floor((cx - reach) / ts)
    const tx1 = Math.floor((cx + reach) / ts)
    const tz0 = Math.floor((cz - reach) / ts)
    const tz1 = Math.floor((cz + reach) / ts)
    ctx.save()
    ctx.setTransform(...matrix)
    ctx.fillStyle = GRAYOUT_FILL
    for (let tz = tz0; tz <= tz1; tz++) {
      // 横に連続する無建物タイルを1矩形にまとめる
      let runStart = -1
      for (let tx = tx0; tx <= tx1 + 1; tx++) {
        const gray = tx <= tx1 && !cov.tileHasBuildings(tx, tz)
        if (gray && runStart < 0) runStart = tx
        if (!gray && runStart >= 0) {
          ctx.fillRect(runStart * ts, tz * ts, (tx - runStart) * ts, ts)
          runStart = -1
        }
      }
    }
    ctx.restore()
  }
}
