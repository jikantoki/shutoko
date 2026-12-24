/** 検証用の仮想時刻（ms）。描画の時計（performance.now）をこれに差し替え、結果が計測機の速さに左右されないようにする */
export const virtualClock = { ms: 1000 }
/** 実時間（CPU 時間の計測用） */
export const realNow = performance.now.bind(performance)
export function installVirtualClock(): void {
  performance.now = () => virtualClock.ms
}

/** Node で TrafficRenderer を動かすための最小の DOM の代わり（ナンバー等の絵は描かない） */
export function installDomStub(): void {
  const g = globalThis as unknown as Record<string, unknown>
  if (g.document) return
  const ctx = (): unknown => new Proxy({}, {
    get: (_t, k) => k === 'measureText' ? () => ({ width: 40 })
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} })
      : k === 'getImageData' || k === 'createImageData' ? (a: number, b: number, w?: number, h?: number) => ({ data: new Uint8ClampedArray((w ?? a) * (h ?? b) * 4) })
      : () => {},
    set: () => true,
  })
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx(), style: {} }) }
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  g.window = globalThis
}
