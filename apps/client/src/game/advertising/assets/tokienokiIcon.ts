/**
 * ボカロP「ときえのき（刻夏P）」のアイコン原本（2026-12-25、Muse51）。
 *
 * エノキ電気の公式アイコンと同じ取り扱いにする:
 *   - アイコン画像そのものは改変しない。描き直し・再生成・模写・
 *     配色変更・背景透過・トリミング・縦横比変更・角丸・装飾追加はしない。
 *   - 許可するのは縦横比を維持した全体の表示サイズ変更、広告面内での配置、
 *     広告面全体への通常の3Dライティング、描画に必要なテクスチャ
 *     サンプリングだけ。アイコンの外側の文字・背景・装飾は自由。
 *   - 正方形のアイコンを横長に引き伸ばさない。
 *
 * 原本は 240×240 JPEG（18,142 bytes。受領時のファイル名は .webp だったが
 * 中身は JPEG）。push 経路が UTF-8 テキストのみのため、原本バイト列を
 * base64 テキスト（public/assets/advertising/tokienoki-icon-original.jpg.b64）
 * として独立保存し、実行時に復号して使う。復号後のバイト列は原本と
 * 完全に一致し、SHA-256 の一致をテストで確認する。再圧縮はしていない。
 */
import type { AdAssetRef } from '../types.ts'
import { loadIconAsset } from './enokiIcon.ts'

export const TOKIENOKI_ICON_ASSET: AdAssetRef = {
  id: 'tokienoki-icon-original',
  kind: 'image',
  path: 'assets/advertising/tokienoki-icon-original.jpg.b64',
  mimeType: 'image/jpeg',
  source: 'ボカロP「ときえのき」アイコン（権利者提供の原本 240×240 JPEG、2026-12-25 受領）',
  license: 'ときえのき本人のブランド素材。本ゲーム内の屋外広告での使用を権利者が指示。改変禁止（上記コメント参照）',
  sha256: '0a5cc7f1120e1092541e56a258a85f87f78fcc89fed5a28eaf555545adddcf69',
  width: 240,
  height: 240,
  bytes: 18142,
}

/** ときえのきアイコンを読み込む（同梱ファイルの取得のみ） */
export function loadTokienokiIcon(): Promise<CanvasImageSource | null> {
  return loadIconAsset(TOKIENOKI_ICON_ASSET)
}
