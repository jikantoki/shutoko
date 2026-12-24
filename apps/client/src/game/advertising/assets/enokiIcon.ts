/**
 * エノキ電気の公式アイコン原本（2026-12-25、Muse51）。
 *
 * 取り扱いの約束（権利者の指示）:
 *   - アイコン画像そのものは改変しない。描き直し・再生成・模写・簡略化・
 *     配色変更・背景透過・トリミング・縦横比変更・角丸・装飾追加は禁止。
 *   - 許可するのは縦横比を維持した全体の表示サイズ変更、広告面内での配置、
 *     広告面全体への通常の3Dライティング、描画に必要なテクスチャ
 *     サンプリングだけ。アイコンの外側の文字・背景・装飾は自由。
 *   - 正方形のアイコンを横長に引き伸ばさない。
 *
 * 保存形式について:
 *   原本は 512×512 PNG（122,195 bytes）。このリポジトリへの push 経路
 *   （GitHub コネクタのスナップショット）は UTF-8 テキストしか運べず、
 *   バイナリの PNG をそのまま置けないため、原本バイト列を base64 テキスト
 *   （public/assets/advertising/enoki-icon-original.png.b64）として独立保存し、
 *   実行時に復号して使う。復号後のバイト列は原本と完全に一致し、
 *   SHA-256 が下記の値と一致することをテストで確認する
 *   （tools/advertising/advertising.test.mjs）。
 *   再圧縮・上書きはしていない。バイナリとして置ける経路が用意できたら、
 *   この .b64 を復号した PNG に置き換えてよい（中身は同一）。
 */
import type { AdAssetRef } from '../types.ts'

export const ENOKI_ICON_ASSET: AdAssetRef = {
  id: 'enoki-icon-original',
  kind: 'image',
  path: 'assets/advertising/enoki-icon-original.png.b64',
  mimeType: 'image/png',
  source: 'エノキ電気公式アイコン（権利者提供の原本 512×512 PNG、2026-12-25 受領）',
  license: 'エノキ電気のブランド素材。本ゲーム内の屋外広告での使用を権利者が指示。改変禁止（上記コメント参照）',
  sha256: '7b0c4539235da2b3138baafd7ed62b410bd96a9c64c41f0d8e73bd52a9def28e',
  width: 512,
  height: 512,
  bytes: 122195,
}

/** base64 テキストを原本バイト列へ復号する（改変は一切しない） */
export function decodeBase64Bytes(text: string): Uint8Array {
  const binary = atob(text.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

const iconPromises = new Map<string, Promise<CanvasImageSource | null>>()

/**
 * base64 保存した画像素材の原本を読み込む（同梱ファイルの取得のみ。
 * 外部通信はしない）。読めなかった場合は null を返し、呼び出し側は
 * 文字だけの面で描き直す（素材の模写はしない）。
 */
export function loadIconAsset(asset: AdAssetRef): Promise<CanvasImageSource | null> {
  const cached = iconPromises.get(asset.id)
  if (cached) return cached
  const promise = (async () => {
    try {
      const base = import.meta.env?.BASE_URL ?? '/'
      const res = await fetch(`${base}${asset.path}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const bytes = decodeBase64Bytes(await res.text())
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: asset.mimeType ?? 'image/png' })
      if (typeof createImageBitmap === 'function') return await createImageBitmap(blob)
      const url = URL.createObjectURL(blob)
      try {
        const img = new Image()
        img.src = url
        await img.decode()
        return img
      } finally {
        // decode 済みの画像は URL を解放しても描画できる
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (e) {
      console.warn(`[広告] 広告素材 ${asset.id} が読めませんでした（文字だけの広告面で表示します）`, e)
      return null
    }
  })()
  iconPromises.set(asset.id, promise)
  return promise
}

/** エノキ電気公式アイコンを読み込む */
export function loadEnokiIcon(): Promise<CanvasImageSource | null> {
  return loadIconAsset(ENOKI_ICON_ASSET)
}
