/**
 * テクスチャ・GPUメモリ（Muse 10担当）の検証。
 *
 * 実ブラウザ・実GPUは使わず、Canvas を最小の偽物に差し替えて
 * TextureLayers / gpuOnly / textures のキャッシュ挙動を数える。
 * ここで測れるのは「生成回数・保持バイト数・解放の有無」であって
 * fps や GPU 実メモリではない（実機値は未測定。docs/r2-muse-textures.md）。
 *
 * 使い方: node --experimental-transform-types tools/test-r2-muse-textures-layers.ts
 */
import * as THREE from 'three'

// ---- 偽 Canvas -------------------------------------------------------------
// drawImage は最近傍コピー、getImageData はコピーを返す（実 Canvas と同じく
// 戻り値を書き換えても元絵は変わらない）。生成回数を数える。
let canvasCreations = 0
let getImageDataCalls = 0

class FakeCtx {
  data = new Uint8ClampedArray(0)
  private canvas: FakeCanvas
  constructor(canvas: FakeCanvas) {
    this.canvas = canvas
  }
  private ensure(): void {
    const need = this.canvas.width * this.canvas.height * 4
    if (this.data.length !== need) this.data = new Uint8ClampedArray(need)
  }
  clearRect(): void {
    this.ensure()
    this.data.fill(0)
  }
  drawImage(img: FakeCanvas, _x: number, _y: number, w: number, h: number): void {
    this.ensure()
    const src = img.ctx.data
    for (let y = 0; y < h; y++) {
      const sy = Math.min(img.height - 1, Math.floor((y * img.height) / h))
      for (let x = 0; x < w; x++) {
        const sx = Math.min(img.width - 1, Math.floor((x * img.width) / w))
        const si = (sy * img.width + sx) * 4
        const di = (y * this.canvas.width + x) * 4
        this.data.set(src.subarray(si, si + 4), di)
      }
    }
  }
  getImageData(_x: number, _y: number, w: number, h: number): { data: Uint8ClampedArray } {
    getImageDataCalls++
    this.ensure()
    if (w === this.canvas.width && h === this.canvas.height) {
      return { data: new Uint8ClampedArray(this.data) }
    }
    const out = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      out.set(this.data.subarray(y * this.canvas.width * 4, (y * this.canvas.width + w) * 4), y * w * 4)
    }
    return { data: out }
  }
  measureText(text: string): { width: number } {
    return { width: text.length * 10 }
  }
  createRadialGradient(): { addColorStop(): void } {
    return { addColorStop() {} }
  }
  createLinearGradient(): { addColorStop(): void } {
    return { addColorStop() {} }
  }
  createImageData(w: number, h: number): { data: Uint8ClampedArray } {
    return { data: new Uint8ClampedArray(w * h * 4) }
  }
  putImageData(img: { data: Uint8ClampedArray }): void {
    this.ensure()
    this.data.set(img.data.subarray(0, this.data.length))
  }
}

class FakeCanvas {
  ctx = new FakeCtx(this)
  private _width = 0
  private _height = 0
  constructor() {
    canvasCreations++
  }
  get width(): number {
    return this._width
  }
  set width(v: number) {
    this._width = v
    this.ctx.data = new Uint8ClampedArray(v * this._height * 4)
  }
  get height(): number {
    return this._height
  }
  set height(v: number) {
    this._height = v
    this.ctx.data = new Uint8ClampedArray(this._width * v * 4)
  }
  getContext(): FakeCtx {
    return this.ctx
  }
}

// 描画メソッド（fillRect 等）は何もしない受け皿にする
const ctxProxy = (ctx: FakeCtx): FakeCtx =>
  new Proxy(ctx, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver)
      if (v !== undefined) return typeof v === 'function' ? v.bind(target) : v
      return () => {}
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value)
    },
  })

for (const c of [FakeCanvas]) void c
const origGetContext = FakeCanvas.prototype.getContext
FakeCanvas.prototype.getContext = function (this: FakeCanvas) {
  return ctxProxy(origGetContext.call(this))
}

;(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => {
    if (tag !== 'canvas') throw new Error(`unexpected createElement: ${tag}`)
    return new FakeCanvas()
  },
}

let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++
    if (process.env.SOFT !== '1') throw new Error(`NG: ${msg}`)
    console.log(`NG: ${msg}`)
    return
  }
  console.log(`OK: ${msg}`)
}

const { TextureLayers } = await import('../apps/client/src/game/world/textureLayers.ts')
const { releaseAfterUpload } = await import('../apps/client/src/game/world/gpuOnly.ts')
const mem = await import('../apps/client/src/game/world/textureMemory.ts')

/** 行ごとに色が違う元絵（上下反転を検出できる） */
function sourceTexture(w: number, h: number): THREE.Texture {
  const c = new FakeCanvas()
  c.width = w
  c.height = h
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      c.ctx.data[i] = y * 40 + x // R: 行で変わる
      c.ctx.data[i + 1] = x * 30
      c.ctx.data[i + 2] = 7
      c.ctx.data[i + 3] = 255
    }
  }
  const t = new THREE.Texture(c as unknown as HTMLCanvasElement)
  return t
}

type ChunkPeek = {
  pending: Map<number, Uint8Array>
  live: number
  used: number
  tex: THREE.DataArrayTexture
  material: THREE.Material
}
const chunksOf = (l: InstanceType<typeof TextureLayers>): (ChunkPeek | null)[] =>
  (l as unknown as { chunks: (ChunkPeek | null)[] }).chunks
const pendingBytes = (l: InstanceType<typeof TextureLayers>): number =>
  chunksOf(l).reduce(
    (sum, c) => sum + (c ? [...c.pending.values()].reduce((s, p) => s + p.byteLength, 0) : 0),
    0,
  )

// ---- textureMemory（純粋判定） ---------------------------------------------
assert(mem.layerSpec(1024, 192, 64, 1).chunkSize === 64, '中画質: 層スペックは従来どおり')
assert(mem.layerSpec(1024, 192, 64, 0.5).width === 512, '低画質: 層の幅は半分')
assert(mem.layerSpec(1024, 192, 64, 0.5).chunkSize === 16, '低画質: チャンクは16層')
assert(mem.layerSpec(128, 128, 256, 0.5, 64).chunkSize === 64, '低画質: 日よけは64層まで')
assert(mem.atlasLayout(3, 8, 8, 240, 120, 1).rows === 1, 'アトラス: 件数ぶんの行だけ確保')
assert(mem.atlasLayout(0, 8, 8, 240, 120, 0.5).width === 960, 'アトラス: 低画質は半解像度')
assert(mem.retainedMargin(600, 0.5) === 200 && mem.retainedMargin(600, 1) === 600, '保持マージン: 低画質だけ200m')
assert(mem.guidePxPerM(false, 0.5) === 96 && mem.guidePxPerM(true, 1) === 256, '案内標識密度: 低画質だけ半分')
console.log(
  `METRIC chunkBytes shop-sign normal=${mem.layerChunkBytes(mem.layerSpec(1024, 192, 64, 1))} ` +
    `low=${mem.layerChunkBytes(mem.layerSpec(1024, 192, 64, 0.5))}`,
)

// ---- TextureLayers: 共有・解放 ----------------------------------------------
{
  const layers = new TextureLayers(4, 2, 4, {
    params: { roughness: 0.6 },
    emissiveFromMap: true,
    lit: true,
    key: 'test-share',
  })
  let makes = 0
  const make = () => {
    makes++
    return sourceTexture(4, 2)
  }
  const a = layers.acquire('a', make)
  const b = layers.acquire('a', make)
  assert(makes === 1 && a === b && a.refs === 2, '同じkeyは1回だけ生成して共有する')
  layers.release('a')
  assert(layers.chunkCount === 1, '参照が残る間はチャンクを解放しない')
  let texDisposed = 0
  let matDisposed = 0
  const chunk = chunksOf(layers)[a.chunk]!
  chunk.tex.addEventListener('dispose', () => texDisposed++)
  chunk.material.addEventListener('dispose', () => matDisposed++)
  layers.release('a')
  assert(layers.chunkCount === 0, '全層が空いたらチャンクを解放する')
  assert(texDisposed === 1 && matDisposed === 1, 'テクスチャとマテリアルを1回ずつ dispose する')
  layers.release('a') // 二重解放は無害
  assert(layers.chunkCount === 0, '二重 release は無害')
}

// ---- TextureLayers: 上下反転の正確さと写し取り用Canvas ----------------------
{
  const layers = new TextureLayers(4, 2, 4, {
    params: {},
    emissiveFromMap: false,
    lit: false,
    key: 'test-flip',
  })
  const before = canvasCreations
  const ref = layers.acquire('x', () => sourceTexture(4, 2))
  const scratch = canvasCreations - before - 1 // 元絵1枚を除く
  const pending = chunksOf(layers)[ref.chunk]!.pending.get(ref.layer)!
  // 元絵の最終行（R=40..43）が先頭行に来る
  assert(pending[0] === 40 && pending[4] === 41, '層の画素は上下反転されている')
  assert(pending[4 * 4] === 0 && pending[4 * 4 + 4] === 1, '反転後の2行目は元絵の先頭行')
  console.log(`METRIC exact-size scratchCanvases=${scratch} getImageDataCalls(total)=${getImageDataCalls}`)
  assert(scratch === 0, '元絵と層が同寸なら写し取り用Canvasを作らない')
  layers.release('x')
}

// ---- TextureLayers: 転送前に返した層の画素を保持しない ----------------------
{
  const layers = new TextureLayers(64, 32, 4, {
    params: {},
    emissiveFromMap: false,
    lit: false,
    key: 'test-pending',
  })
  const a = layers.acquire('a', () => sourceTexture(64, 32))
  layers.acquire('b', () => sourceTexture(64, 32))
  const bytesBefore = pendingBytes(layers)
  layers.release('a') // まだGPUへ送っていない（onUpdate未発火）
  const bytesAfter = pendingBytes(layers)
  const chunk = chunksOf(layers)[a.chunk]!
  console.log(`METRIC pendingBytes beforeRelease=${bytesBefore} afterRelease=${bytesAfter}`)
  assert(bytesAfter === bytesBefore / 2, '転送前に返した層の画素はCPU側に残さない')
  assert(!chunk.tex.layerUpdates.has(a.layer), '返した層は転送対象からも外す（無駄な再転送をしない）')
  layers.release('b')
  assert(layers.chunkCount === 0 && pendingBytes(layers) === 0, '全部返したら保持画素は0')
}

// ---- TextureLayers: 生成失敗時の巻き戻し ------------------------------------
{
  const layers = new TextureLayers(4, 2, 2, {
    params: {},
    emissiveFromMap: false,
    lit: false,
    key: 'test-throw',
  })
  let threw = false
  try {
    layers.acquire('bad', () => {
      throw new Error('make failed')
    })
  } catch {
    threw = true
  }
  assert(threw, 'make の例外は呼び出し側へ伝わる')
  const ok = layers.acquire('ok', () => sourceTexture(4, 2))
  layers.release('ok')
  assert(layers.chunkCount === 0, '生成失敗で借用数が漏れず、後続も解放できる')
  void ok

  // 画素化（getImageData）で失敗しても元絵を dispose して巻き戻す
  const layers2 = new TextureLayers(4, 2, 2, {
    params: {},
    emissiveFromMap: false,
    lit: false,
    key: 'test-throw2',
  })
  let srcDisposed = 0
  threw = false
  try {
    layers2.acquire('bad', () => {
      const t = sourceTexture(4, 2)
      const img = t.image as unknown as FakeCanvas
      img.getContext = () => {
        throw new Error('no ctx')
      }
      t.addEventListener('dispose', () => srcDisposed++)
      return t
    })
  } catch {
    threw = true
  }
  assert(threw && srcDisposed === 1, '画素化に失敗したら元絵を dispose する')
  const ok2 = layers2.acquire('ok', () => sourceTexture(4, 2))
  layers2.release('ok')
  assert(layers2.chunkCount === 0, '画素化失敗でも借用数が漏れない')
  void ok2
}

// ---- TextureLayers: 層の再利用で再転送は1層ぶんだけ -------------------------
{
  const layers = new TextureLayers(4, 2, 2, {
    params: {},
    emissiveFromMap: false,
    lit: false,
    key: 'test-reuse',
  })
  layers.acquire('a', () => sourceTexture(4, 2))
  const b = layers.acquire('b', () => sourceTexture(4, 2))
  const chunk = chunksOf(layers)[b.chunk]!
  // GPUへ送り終わった状態を模す（three が呼ぶ onUpdate）
  chunk.tex.onUpdate?.(chunk.tex)
  chunk.tex.clearLayerUpdates()
  assert(pendingBytes(layers) === 0, '転送後は保持画素が0になる')
  layers.release('a')
  const c = layers.acquire('c', () => sourceTexture(4, 2))
  assert(c.chunk === b.chunk && c.layer === 0, '空いた層を再利用する（チャンクを増やさない）')
  assert(chunk.tex.layerUpdates.size === 1, '再利用時はその1層だけ転送対象になる')
  layers.release('b')
  layers.release('c')
  assert(layers.chunkCount === 0, '再利用後も全解放できる')
}

// ---- gpuOnly -----------------------------------------------------------------
{
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2))
  const inst = new THREE.InstancedBufferAttribute(new Float32Array([1, 2, 3, 4]), 4)
  geo.setAttribute('instanceOffset', inst)
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1))
  releaseAfterUpload(geo)
  releaseAfterUpload(geo) // 二重呼び出しは無害
  // three の WebGLAttributes が転送後に呼ぶコールバックを模す
  for (const attr of Object.values(geo.attributes)) {
    ;(attr as THREE.BufferAttribute).onUploadCallback()
  }
  geo.index!.onUploadCallback()
  assert(geo.getAttribute('position').array === null, '転送後に position 配列を手放す')
  assert(geo.index!.array === null, '転送後に index 配列を手放す')
  assert(inst.array !== null, 'インスタンス属性は後から更新されうるので手放さない')
  assert(geo.boundingSphere !== null, '手放す前に boundingSphere を計算する')
  assert(geo.boundingBox !== null, '手放す前に boundingBox も計算する（後段の計算で落ちない）')

  const shared = new THREE.BufferGeometry()
  shared.userData.sharedAsset = true
  shared.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3))
  releaseAfterUpload(shared)
  shared.getAttribute('position').onUploadCallback()
  assert(shared.getAttribute('position').array !== null, '共有形状（sharedAsset）は手放さない')
}

// ---- textures: 画質（textureScale）切替でキャッシュを作り直す ---------------
{
  const tex = await import('../apps/client/src/game/world/textures.ts')
  tex.setTextureScale(1)
  const z1 = tex.zebraTexture()
  assert(tex.zebraTexture() === z1, '同じ画質ではキャッシュを共有する（再生成しない）')
  let disposed = 0
  z1.addEventListener('dispose', () => disposed++)
  tex.setTextureScale(0.5)
  const z2 = tex.zebraTexture()
  assert(z2 !== z1, 'textureScale が変わったら古いキャッシュを返さない')
  assert(disposed === 1, '古いテクスチャは dispose してGPU側を解放する')
  assert(tex.zebraTexture() === z2, '切替後は新しいキャッシュを共有する')
  tex.setTextureScale(0.5)
  assert(tex.zebraTexture() === z2, '同じ値の再設定では作り直さない（再入場で再生成しない）')
  tex.setTextureScale(1)
  assert(tex.zebraTexture() !== z2, '画質を戻しても作り直す')
}

console.log(failures === 0 ? 'ALL OK' : `FAILURES=${failures}`)
if (failures > 0 && process.env.SOFT !== '1') process.exit(1)
