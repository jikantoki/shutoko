/**
 * 「更新1回につき数枚まで」で作っているタイルを、共通予算の作業へ1枚ずつ移す。
 *
 * 店・施設の update は、範囲に入ったタイルを1回で最大6枚（店の初回は無制限）作る。
 * 枚数の上限では時間が読めず、繁華街では合計で数百msになる（docs/r4-opus5.md）。
 * 系統側の buildTile をここで作った関数に差し替えると、update は「作って」と頼むだけになり、
 * 実際の生成は Game の共通予算で1フレームに分けて進む。
 *
 * 系統側に必要な条件: update が「未生成なら頼む」を繰り返し、生成済みかどうかを
 * タイル自身の印で判断すること（頼んだ直後に出来ていなくてもよいこと）。
 *
 * 1枚が重いのは、初めて出る店・施設の看板の絵をまとめて描くとき。layers を渡すと、
 * 1回で描く絵を時間で区切る。続きの絵が要る所で生成を中断し、描けた絵は借りたまま
 * 次の回に最初から作り直す（絵の用意は生成の冒頭にあるので、やり直しは軽い）。
 */
import type { TextureLayers } from '../world/textureLayers.ts'
import type { BudgetTask, UploadBudgetQueue } from './uploadBudget.ts'

export interface DeferTilesOptions<T extends object> {
  queue: UploadBudgetQueue
  kind: string
  /** 元の生成処理（1枚を作り切る） */
  build: (tile: T) => void
  /** まだ作る必要があるか。頼まれてから順番が来るまでに捨てられた・作られた分を除く */
  alive: (tile: T) => boolean
  /** 近いほど先（m） */
  distance: (tile: T) => number
  /** 失敗したときに途中の分を捨てる。次の update がまた頼む */
  discard: (tile: T) => void
  /** 生成中に看板の絵を借りる先。渡すと、描く量を1回ごとに区切る */
  layers?: TextureLayers[]
}

/** 1回で新しい絵を描く時間の目安（ms）。最低1枚は描く */
const DRAW_MS = 3
const PAUSE = Symbol('続きは次の回')

/** 絵を描く量を区切りながら build を実行する。途中で区切ったら false */
class LayerSlice {
  /** 続きのために借りたままにしている絵 */
  private held: [TextureLayers, string][] = []
  private readonly layers: TextureLayers[]

  constructor(layers: TextureLayers[]) {
    this.layers = layers
  }

  run(build: () => void): boolean {
    let drawn = 0
    const t0 = performance.now()
    const originals = this.layers.map((l) => l.acquire)
    this.layers.forEach((l, i) => {
      l.acquire = (key, make) => {
        if (!l['index'].has(key)) {
          if (drawn > 0 && performance.now() - t0 >= DRAW_MS) throw PAUSE
          drawn++
          originals[i].call(l, key, make)
          this.held.push([l, key])
        }
        return originals[i].call(l, key, make)
      }
    })
    try {
      build()
      return true
    } catch (e) {
      if (e === PAUSE) return false
      throw e
    } finally {
      this.layers.forEach((l, i) => { l.acquire = originals[i] })
    }
  }

  release(): void {
    for (const [l, key] of this.held) l.release(key)
    this.held = []
  }
}

export function deferTiles<T extends object>(o: DeferTilesOptions<T>): (tile: T) => void {
  const waiting = new Map<T, BudgetTask>()
  return (tile) => {
    const old = waiting.get(tile)
    if (old) {
      o.queue.reprioritize(old, o.distance(tile))
      return
    }
    const slice = new LayerSlice(o.layers ?? [])
    const task: BudgetTask = {
      kind: o.kind,
      priority: o.distance(tile),
      bytes: 0,
      relevant: () => o.alive(tile),
      run: () => {
        let done = true
        try {
          if (o.alive(tile)) done = slice.run(() => o.build(tile))
          // 途中まで借りた層と部品を返す。描けた絵は slice が借りているので消えない
          if (!done) o.discard(tile)
        } catch (e) {
          console.warn(`[予算] ${o.kind}のタイルを作れませんでした（次の更新でやり直します）`, e)
          o.discard(tile)
        }
        if (!done) return false
        waiting.delete(tile)
        slice.release()
        return true
      },
      cancel: () => { waiting.delete(tile); slice.release() },
    }
    waiting.set(tile, task)
    o.queue.enqueue(task)
  }
}
