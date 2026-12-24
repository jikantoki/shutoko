/**
 * 共有広告アトラスの Three テクスチャ（2026-12-25、Muse51）。
 *
 * 屋上広告（RooftopBillboards）と壁面・縦長広告（buildingMaterial の
 * シェーダー）で同じ1枚を共有する。生成は起動後1回だけ。公式アイコンの
 * 読み込みが終わったら同じ Canvas へ描き直してテクスチャを更新する
 * （読めない場合は文字だけの面のまま。ロゴの模写はしない）。
 * 低画質では textureMemory の方針どおり半解像度で描く。
 */
import * as THREE from 'three'
import { textureFactor } from '../world/textureMemory.ts'
import { drawAtlas, packAtlas, type AtlasLayout } from './atlas.ts'
import { ENOKI_ICON_ASSET, loadIconAsset } from './assets/enokiIcon.ts'
import { TOKIENOKI_ICON_ASSET } from './assets/tokienokiIcon.ts'
import { ALL_CREATIVES } from './registry.ts'
import type { AdDrawAssets } from './types.ts'

export interface SharedAdAtlas {
  texture: THREE.CanvasTexture
  layout: AtlasLayout
  scale: number
}

let shared: SharedAdAtlas | null = null

export function getSharedAdAtlas(): SharedAdAtlas {
  if (shared) return shared
  const scale = textureFactor()
  const layout = packAtlas(ALL_CREATIVES, undefined, scale)
  if (layout.dropped.length > 0) {
    console.warn('[広告] アトラス上限のため落としたクリエイティブ（架空広告へ戻ります）:', layout.dropped)
  }
  const canvas = document.createElement('canvas')
  const emptyAssets: AdDrawAssets = { images: new Map() }
  drawAtlas(canvas, layout, ALL_CREATIVES, emptyAssets, scale)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  shared = { texture, layout, scale }
  const images = new Map<string, CanvasImageSource>()
  for (const asset of [ENOKI_ICON_ASSET, TOKIENOKI_ICON_ASSET]) {
    void loadIconAsset(asset).then((icon) => {
      if (!icon || !shared) return
      images.set(asset.id, icon)
      drawAtlas(canvas, layout, ALL_CREATIVES, { images }, scale)
      texture.needsUpdate = true
    })
  }
  return shared
}

/**
 * シェーダーへ渡す uniform 一式。
 * adCells[i] は ALL_CREATIVES[i] の UV 矩形（落とされたコマはゼロ矩形）、
 * adGlow[i] は (昼の明るさ, 夜の発光) 倍率。
 */
export function adAtlasUniforms(): {
  adAtlas: { value: THREE.Texture }
  adCells: { value: THREE.Vector4[] }
  adGlow: { value: THREE.Vector2[] }
} {
  const { texture, layout } = getSharedAdAtlas()
  const cells: THREE.Vector4[] = ALL_CREATIVES.map(() => new THREE.Vector4(0, 0, 0, 0))
  for (const cell of layout.cells) {
    cells[cell.index] = new THREE.Vector4(cell.uv[0], cell.uv[1], cell.uv[2], cell.uv[3])
  }
  const glow = ALL_CREATIVES.map((c) => new THREE.Vector2(c.dayBrightness, c.nightGlow))
  return {
    adAtlas: { value: texture },
    adCells: { value: cells },
    adGlow: { value: glow },
  }
}

/** シェーダー側の配列長（uniform 宣言に使う） */
export const AD_CELL_COUNT = ALL_CREATIVES.length
