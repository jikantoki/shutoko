/**
 * データ取得先の抽象化（配布方式 D-1「初回ダウンロード」の基盤）。
 *
 * 背景: 一都三県全域ではデータが約1.4GB級になり、Android（Play上限約200MB）・
 * Electron とも dist/ への全量同梱が続けられない。将来「アプリ本体は最小同梱、
 * データは初回ダウンロード＋版管理manifestで差分更新」へ移るため、取得先を
 * 1か所に集約しておく。配布方式そのものの決定（D-1/D-2/D-3/D-4）は未決で、
 * ここでは方式によらず要る口だけを用意する:
 *
 * - DATA: 全データ取得の基点。既定は従来どおり `${BASE_URL}data`（同梱・
 *   サイト配信の相対パス）で、挙動は変わらない。ビルド時に
 *   VITE_DATA_BASE_URL を渡すと取得先を差し替えられる（例: 本番サイトの
 *   https://shutoko.enoki.xyz/data を指すアプリ版ビルドの検証用）。
 *   末尾スラッシュは落とす（呼び出し側は `${DATA}/road/...` とつなぐ前提）
 * - データパックmanifest（pack-manifest.json）の型・検証・取得。
 *   サーバー側に版数・ファイル一覧・サイズ・ハッシュを置き、アプリが版を
 *   見て取得要否を判断する受け口。生成側・保存層（Capacitor Filesystem /
 *   Electron userData）・進捗UIは配布方式の決定後に実装する
 *
 * Worker へは networkUrl として DATA 由来のURLが渡るため、Worker 側の
 * 変更なしで取得先の差し替えに追随する。
 */

/** データ取得の基点（末尾スラッシュなし） */
export const DATA: string = resolveDataBase()

function resolveDataBase(): string {
  // node のテストから import されても落ちないよう env の有無を確かめる
  const env = (import.meta as { env?: Record<string, string | undefined> }).env
  const override = env?.VITE_DATA_BASE_URL?.trim()
  if (override) return override.replace(/\/+$/, '')
  return `${env?.BASE_URL ?? '/'}data`
}

/** DATA 配下の相対パスからURLを作る（先頭スラッシュは落とす） */
export function dataUrl(path: string, base: string = DATA): string {
  return `${base}/${path.replace(/^\/+/, '')}`
}

/** データパックmanifestの1ファイル分 */
export interface DataPackFile {
  /** DATA 配下の相対パス（例: "road/tiles/coarse.bin"） */
  path: string
  bytes: number
  /** 内容ハッシュ（sha256 の16進。差分判定用、省略可） */
  sha256?: string
}

/**
 * データパックmanifest（DATA/pack-manifest.json）。
 * packVersion が変わったら files の差分（sha256 比較）だけ取り直す想定。
 */
export interface DataPackManifest {
  version: 1
  /** データの版（生成日時や連番など、生成側が決める不透明な文字列） */
  packVersion: string
  generatedAt?: string
  files: DataPackFile[]
}

/** 相対パスとして安全か（絶対パス・親参照・スキーム付きを弾く） */
function isSafePackPath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('://')) return false
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/**
 * manifest のJSONを検証して返す。形が合わなければ null
 * （古いサーバー・未配置・壊れた応答では従来動作にフォールバックする）。
 */
export function parseDataPackManifest(raw: unknown): DataPackManifest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const m = raw as Record<string, unknown>
  if (m.version !== 1) return null
  if (typeof m.packVersion !== 'string' || m.packVersion === '') return null
  if (!Array.isArray(m.files)) return null
  const files: DataPackFile[] = []
  for (const f of m.files) {
    if (typeof f !== 'object' || f === null) return null
    const file = f as Record<string, unknown>
    if (typeof file.path !== 'string' || !isSafePackPath(file.path)) return null
    if (typeof file.bytes !== 'number' || !Number.isFinite(file.bytes) || file.bytes < 0) return null
    if (file.sha256 !== undefined && typeof file.sha256 !== 'string') return null
    files.push({
      path: file.path,
      bytes: file.bytes,
      ...(typeof file.sha256 === 'string' ? { sha256: file.sha256 } : {}),
    })
  }
  return {
    version: 1,
    packVersion: m.packVersion,
    ...(typeof m.generatedAt === 'string' ? { generatedAt: m.generatedAt } : {}),
    files,
  }
}

/** データパックmanifestを取得する。無ければ・壊れていれば null */
export async function fetchDataPackManifest(base: string = DATA): Promise<DataPackManifest | null> {
  try {
    const res = await fetch(dataUrl('pack-manifest.json', base))
    if (!res.ok) return null
    return parseDataPackManifest(await res.json())
  } catch {
    return null
  }
}

/** manifest の合計バイト数（初回ダウンロード量の表示用） */
export function dataPackTotalBytes(manifest: DataPackManifest): number {
  return manifest.files.reduce((sum, f) => sum + f.bytes, 0)
}
