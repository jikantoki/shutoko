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
