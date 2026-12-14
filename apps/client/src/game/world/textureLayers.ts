/**
 * 種類ごとに別々だった看板の絵を、テクスチャ配列（sampler2DArray）の層にまとめる。
 *
 * 店看板は「チェーン・業種」ごとに絵（CanvasTexture）とマテリアルが別で、タイル×種類ごとに
 * 描画命令が出ていた（高画質・繁華街で約430回、全体の3割）。絵を1枚のテクスチャ配列の層に入れ、
 * インスタンスごとの層番号（aLayer）で引けば、マテリアルが1つになり、タイルごとに1回で描ける。
 *
 * - 層は使う種類が出てきたときに1枚ずつ足す（GPU には足した層だけ送る。addLayerUpdate）
 * - 1つの配列に CHUNK 層まで。あふれたら次の配列（チャンク）を作る（最初から全種類分の
 *   メモリを確保しないため）。描画命令はタイルごとに「使っているチャンクの数」になる
 * - JS 側には送る前の1層分だけを一時的に持ち、送ったら捨てる（配列全体の CPU コピーは持たない）
 */
import * as THREE from 'three'

export interface LayerRef {
  chunk: number
  layer: number
  /** acquire で借りている数（get で作った層は 0 のまま捨てない） */
  refs: number
}

interface Chunk {
  tex: THREE.DataArrayTexture
  material: THREE.MeshStandardMaterial
  used: number
  /** まだ GPU に送っていない層（層番号 → 画素） */
  pending: Map<number, Uint8Array>
}

export interface LayerMaterialOptions {
  /** マテリアルの設定（map・emissiveMap は置き換えるので渡さない） */
  params: THREE.MeshStandardMaterialParameters
  /** emissiveMap にも同じ絵を使う（看板が光る） */
  emissiveFromMap: boolean
  /** インスタンスごとの aLit で光り方を絞る（営業時間） */
  lit: boolean
  /** シェーダーのキャッシュ用の名前 */
  key: string
}

/** USE_MAP・USE_EMISSIVEMAP を立てて uv を流すためだけの 1×1 の絵（実際には配列から引く） */
let placeholder: THREE.DataTexture | null = null
function placeholderTexture(): THREE.DataTexture {
  if (!placeholder) {
    placeholder = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
    placeholder.needsUpdate = true
  }
  return placeholder
}

export class TextureLayers {
  private chunks: Chunk[] = []
  private index = new Map<string, LayerRef>()
  /** release で空いた層（再利用する） */
  private free: { chunk: number; layer: number }[] = []
  private scratch: HTMLCanvasElement | null = null
  private readonly layerBytes: number

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly chunkSize: number,
    private readonly opts: LayerMaterialOptions,
  ) {
    this.layerBytes = width * height * 4
  }

  /** 種類 key の絵の層（無ければ make で作った絵を新しい層に写す）。種類が限られる物用で、捨てない */
  get(key: string, make: () => THREE.Texture): LayerRef {
    const ref = this.index.get(key)
    if (ref) return ref
    return this.create(key, make)
  }

  /**
   * 名前ごとに絵が違う物（施設名の看板など）用。使う間 acquire し、要らなくなったら release する。
   * 誰も使わなくなった層は空きとして次の絵に使い回す（長く走っても層が増え続けない）
   */
  acquire(key: string, make: () => THREE.Texture): LayerRef {
    const ref = this.index.get(key) ?? this.create(key, make)
    ref.refs++
    return ref
  }

  release(key: string): void {
    const ref = this.index.get(key)
    if (!ref || ref.refs <= 0) return
    if (--ref.refs > 0) return
    this.index.delete(key)
    this.free.push({ chunk: ref.chunk, layer: ref.layer })
  }

  private create(key: string, make: () => THREE.Texture): LayerRef {
    let slot = this.free.pop()
    if (!slot) {
      let chunk = this.chunks[this.chunks.length - 1]
      if (!chunk || chunk.used >= this.chunkSize) chunk = this.addChunk()
      slot = { chunk: this.chunks.length - 1, layer: chunk.used++ }
    }
    const chunk = this.chunks[slot.chunk]
    chunk.pending.set(slot.layer, this.pixelsOf(make()))
    chunk.tex.addLayerUpdate(slot.layer)
    chunk.tex.needsUpdate = true
    const ref: LayerRef = { chunk: slot.chunk, layer: slot.layer, refs: 0 }
    this.index.set(key, ref)
    return ref
  }

  material(chunk: number): THREE.MeshStandardMaterial {
    return this.chunks[chunk].material
  }

  get chunkCount(): number {
    return this.chunks.length
  }

  /** 絵を幅×高さに描き直し、上下を反転した RGBA の画素にする（配列テクスチャは flipY が効かないため） */
  private pixelsOf(tex: THREE.Texture): Uint8Array {
    const w = this.width, h = this.height
    if (!this.scratch) {
      this.scratch = document.createElement('canvas')
      this.scratch.width = w
      this.scratch.height = h
    }
    const ctx = this.scratch.getContext('2d', { willReadFrequently: true })!
    ctx.clearRect(0, 0, w, h)
    const img = tex.image as CanvasImageSource | undefined
    if (img) ctx.drawImage(img, 0, 0, w, h)
    const src = ctx.getImageData(0, 0, w, h).data
    const out = new Uint8Array(this.layerBytes)
    const row = w * 4
    for (let y = 0; y < h; y++) out.set(src.subarray(y * row, (y + 1) * row), (h - 1 - y) * row)
    return out
  }

  private addChunk(): Chunk {
    const pending = new Map<number, Uint8Array>()
    const layerBytes = this.layerBytes
    const empty = new Uint8Array(layerBytes)
    // three.js は層ごとの更新で image.data.subarray(層の範囲) しか読まないので、
    // 配列全体の画素を JS に持たず、送る層の画素だけを返す入れ物にする
    const data = {
      BYTES_PER_ELEMENT: 1,
      length: layerBytes * this.chunkSize,
      subarray: (start: number) => pending.get(Math.round(start / layerBytes)) ?? empty,
    }
    const tex = new THREE.DataArrayTexture(data as unknown as Uint8Array, this.width, this.height, this.chunkSize)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.magFilter = THREE.LinearFilter
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.generateMipmaps = true
    tex.anisotropy = 4
    // 送り終わった層の画素は捨てる
    tex.onUpdate = () => pending.clear()
    const material = new THREE.MeshStandardMaterial({
      ...this.opts.params,
      map: placeholderTexture(),
      emissiveMap: this.opts.emissiveFromMap ? placeholderTexture() : null,
    })
    const { lit, key } = this.opts
    material.onBeforeCompile = (shader) => {
      shader.uniforms.layerTex = { value: tex }
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\nattribute float aLayer;\nvarying float vLayer;${lit ? '\nattribute float aLit;\nvarying float vLit;' : ''}`,
        )
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvLayer = aLayer;${lit ? '\nvLit = aLit;' : ''}`)
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nuniform highp sampler2DArray layerTex;\nvarying float vLayer;${lit ? '\nvarying float vLit;' : ''}`,
        )
        .replace(
          '#include <map_fragment>',
          '#ifdef USE_MAP\n\tdiffuseColor *= texture( layerTex, vec3( vMapUv, vLayer ) );\n#endif',
        )
        .replace(
          '#include <emissivemap_fragment>',
          '#ifdef USE_EMISSIVEMAP\n\ttotalEmissiveRadiance *= texture( layerTex, vec3( vEmissiveMapUv, vLayer ) ).rgb;\n#endif' +
            (lit ? '\ntotalEmissiveRadiance *= vLit;' : ''),
        )
    }
    material.customProgramCacheKey = () => `layers-${key}`
    const chunk: Chunk = { tex, material, used: 0, pending }
    this.chunks.push(chunk)
    return chunk
  }
}
