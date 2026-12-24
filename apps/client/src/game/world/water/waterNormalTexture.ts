/**
 * 水面専用法線テクスチャ（waterNormalData.ts の生成結果を GPU へ）。
 * 既存の共通テクスチャ処理（textures.ts）には触らず、水面だけの
 * 生成・保持・破棄をここに閉じる。512² RGBA + ミップマップで約1.4MB。
 */
import * as THREE from 'three'
import { generateWaterNormalData } from './waterNormalData.ts'

let cached: THREE.DataTexture | null = null

export function waterSurfaceNormalTexture(): THREE.DataTexture {
  if (cached) return cached
  const { size, data } = generateWaterNormalData(512)
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  // ミップマップ＋異方性: 斜め視点・低内部解像度でのモアレ対策の土台。
  // 実際の高周波抑制はシェーダーのフットプリントフェードと併用する
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 8
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  cached = tex
  return tex
}

/** GPU リソースの破棄（水面を作り直す場合用） */
export function disposeWaterSurfaceNormalTexture(): void {
  cached?.dispose()
  cached = null
}
