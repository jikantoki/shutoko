/**
 * 使い回す整数の並び。number[] を毎tick `length = 0` で空にすると、V8 は確保済みの領域を捨て、
 * push のたびに伸ばし直す（数万件では写しとゴミが毎tick出る）。これは空にしても領域を持ち続ける。
 * 有効なのは items の先頭から count 個。items は push で差し替わることがあるので、
 * push しながら回すときは毎回 list.items[i] と読むこと
 */
export class IntList {
  items: Int32Array
  count = 0
  constructor(capacity = 64) {
    this.items = new Int32Array(capacity)
  }
  push(v: number): void {
    if (this.count === this.items.length) {
      const next = new Int32Array(Math.max(64, this.count * 2))
      next.set(this.items)
      this.items = next
    }
    this.items[this.count++] = v
  }
  clear(): void {
    this.count = 0
  }
}
