/**
 * 一都三県拡大用の PLATEAU 元データ登録簿（tools/plateau/sources.json）の
 * 検証と、ローカル棚卸しの集計（計算だけ。ファイル走査は inventory.ts）。
 *
 * 背景（2026-12-17）: PLATEAU は自治体ごとに配布が分かれているため、
 * 都区内（東京23区）分だけでは川崎・横浜・大宮・浦和・和光・新座・草加・
 * 越谷・八潮・市川・船橋・千葉へ広げられない。拡大先の自治体ごとに
 * ローカルへダウンロードが必要で、その入手先・置き場所・状態を
 * 登録簿1か所に集約し、棚卸しツールで「何が揃っていて何が無いか」を
 * 生成前に数値で確認できるようにする。未確認の自治体を
 * 入手済み・整備済みと扱わない（status は実物を確認してから更新する）。
 */

export type PlateauSourceStatus = 'local' | 'needs-download' | 'unavailable'

export interface PlateauSource {
  id: string
  prefecture: string
  municipality: string
  /** この配布単位が受け持つ拡大先の地域名（area.json の cities と対応） */
  areas: string[]
  profiles: string[]
  status: PlateauSourceStatus
  year: number | null
  zip: string | null
  localDir: string
  note?: string
  legacyNote?: string
}

export interface OtherLocalSource {
  id: string
  label: string
  localPattern: string
  status: PlateauSourceStatus
  note?: string
}

export interface PlateauRegistry {
  schemaVersion: number
  downloadPage: string
  localRoot: string
  legacyBldgDir: string
  sources: PlateauSource[]
  otherLocalSources: OtherLocalSource[]
}

const STATUSES: PlateauSourceStatus[] = ['local', 'needs-download', 'unavailable']

/** 登録簿の形を検証する。問題があれば理由の一覧を返す（空なら正常） */
export function validateRegistry(reg: PlateauRegistry): string[] {
  const problems: string[] = []
  if (reg.schemaVersion !== 1) problems.push(`schemaVersion が 1 ではない: ${reg.schemaVersion}`)
  if (!reg.downloadPage?.startsWith('https://')) problems.push('downloadPage が https URL ではない')
  const ids = new Set<string>()
  const dirs = new Set<string>()
  for (const s of reg.sources ?? []) {
    if (!/^[a-z0-9-]+$/.test(s.id)) problems.push(`id の形が不正: ${s.id}`)
    if (ids.has(s.id)) problems.push(`id が重複: ${s.id}`)
    ids.add(s.id)
    if (dirs.has(s.localDir)) problems.push(`localDir が重複: ${s.localDir}`)
    dirs.add(s.localDir)
    if (!s.localDir.startsWith(`${reg.localRoot}/`)) {
      problems.push(`${s.id}: localDir が localRoot 配下ではない: ${s.localDir}`)
    }
    if (!STATUSES.includes(s.status)) problems.push(`${s.id}: status が不正: ${s.status}`)
    if (!s.areas?.length) problems.push(`${s.id}: areas が空`)
    if (!s.profiles?.length) problems.push(`${s.id}: profiles が空`)
    // 入手済みと書くなら年度と zip 名を実物で埋める（推測で local にしない）
    if (s.status === 'local' && (!s.year || !s.zip)) {
      problems.push(`${s.id}: status=local なのに year / zip が未記入`)
    }
  }
  for (const o of reg.otherLocalSources ?? []) {
    if (ids.has(o.id)) problems.push(`id が重複: ${o.id}`)
    ids.add(o.id)
    if (!STATUSES.includes(o.status)) problems.push(`${o.id}: status が不正: ${o.status}`)
  }
  return problems
}

/** プロファイル（metro12 / kanto1to3 等）に必要な PLATEAU 配布単位 */
export function sourcesForProfile(reg: PlateauRegistry, profile: string): PlateauSource[] {
  return reg.sources.filter((s) => s.profiles.includes(profile))
}

/**
 * area.json の cities が登録簿の areas で全部受け持たれているか。
 * 受け持ちの無い地域を返す（空なら全て対応済み）。
 * 大宮区・浦和区はさいたま市の1配布単位で受ける想定。
 */
export function uncoveredCities(reg: PlateauRegistry, cities: string[]): string[] {
  const covered = new Set(reg.sources.flatMap((s) => s.areas))
  return cities.filter((c) => !covered.has(c))
}

/**
 * 建物変換の入力として拾う .gml か（入力フォルダからの相対パスで判定）。
 * - 従来のフラット配置（work/plateau/bldg/*.gml）はそのまま拾う
 * - 自治体別配置（sources/<id>/udx/bldg/*.gml）は udx/bldg 配下だけ拾い、
 *   udx/brid 等の他レイヤーを建物として変換しない
 */
export function isBuildingGmlPath(relPath: string): boolean {
  const parts = relPath.split(/[\\/]/).filter(Boolean)
  const file = parts[parts.length - 1] ?? ''
  if (!file.toLowerCase().endsWith('.gml')) return false
  const udx = parts.indexOf('udx')
  if (udx >= 0) return parts[udx + 1] === 'bldg'
  return true
}

/**
 * 変換キャッシュのファイル名。従来のフラット配置は従来名のまま
 * （既存キャッシュを捨てない）。自治体別配置では相対パスを含め、
 * 別自治体の同名メッシュファイル同士でキャッシュが衝突しないようにする。
 */
export function cacheNameFor(relPath: string, version: string): string {
  const parts = relPath.split(/[\\/]/).filter(Boolean)
  const base = (parts[parts.length - 1] ?? '').replace(/\.gml$/i, '')
  if (parts.length <= 1) return `${base}.${version}.bin`
  const prefix = parts.slice(0, -1).join('__').replace(/[^\w.-]+/g, '_')
  return `${prefix}__${base}.${version}.bin`
}

/** PLATEAU のファイル名先頭にある3次メッシュ番号（8桁）を取り出す。無ければ null */
export function meshCodeOf(fileName: string): string | null {
  const m = /^(\d{8})(?=[_.-]|$)/.exec(fileName)
  return m ? m[1] : null
}

export interface SourceInventory {
  id: string
  /** ローカルで見つかった建物 .gml の数（従来配置分を含む） */
  gmlFiles: number
  /** ローカルで見つかった zip の数 */
  zipFiles: number
  bytes: number
  meshCodes: number
  /** 登録簿の状態と実物の食い違い（例: local と書いてあるのに無い） */
  warnings: string[]
}

export interface InventorySummary {
  profile: string
  sources: SourceInventory[]
  /** まだローカルに無く、ダウンロード（入手可否確認）が必要な自治体 */
  missing: PlateauSource[]
  /** PLATEAU に無いと確認済みで OSM 代替になる自治体 */
  unavailable: PlateauSource[]
  /** 同名 .gml が複数自治体にある（フラット配置だと上書き・混同する） */
  duplicateNames: { name: string; sourceIds: string[] }[]
  totalGmlFiles: number
  totalBytes: number
}

/**
 * 自治体ごとのローカル実物（ファイル名とサイズの一覧）から棚卸しをまとめる。
 * filesBySource は id → [{name, bytes}]（name はファイル名のみ）。
 */
export function summarizeInventory(
  reg: PlateauRegistry,
  profile: string,
  filesBySource: Map<string, { name: string; bytes: number }[]>,
): InventorySummary {
  const targets = sourcesForProfile(reg, profile)
  const sources: SourceInventory[] = []
  const missing: PlateauSource[] = []
  const unavailable: PlateauSource[] = []
  const nameOwners = new Map<string, Set<string>>()
  let totalGmlFiles = 0
  let totalBytes = 0
  for (const s of targets) {
    const files = filesBySource.get(s.id) ?? []
    const gml = files.filter((f) => f.name.toLowerCase().endsWith('.gml'))
    const zips = files.filter((f) => f.name.toLowerCase().endsWith('.zip'))
    const bytes = files.reduce((a, f) => a + f.bytes, 0)
    const meshes = new Set(gml.map((f) => meshCodeOf(f.name)).filter(Boolean))
    const warnings: string[] = []
    if (s.status === 'local' && gml.length === 0) {
      warnings.push('登録簿では入手済みだが、ローカルに建物 .gml が見つからない')
    }
    if (s.status === 'needs-download' && gml.length > 0) {
      warnings.push('ローカルに建物 .gml がある。登録簿の status / year / zip を実物に合わせて更新すること')
    }
    if (zips.length > 0 && gml.length === 0) {
      warnings.push('zip はあるが展開した udx/bldg/*.gml が無い（展開が必要）')
    }
    for (const f of gml) {
      let owners = nameOwners.get(f.name)
      if (!owners) nameOwners.set(f.name, (owners = new Set()))
      owners.add(s.id)
    }
    sources.push({
      id: s.id,
      gmlFiles: gml.length,
      zipFiles: zips.length,
      bytes,
      meshCodes: meshes.size,
      warnings,
    })
    totalGmlFiles += gml.length
    totalBytes += bytes
    if (gml.length === 0 && s.status === 'unavailable') unavailable.push(s)
    else if (gml.length === 0) missing.push(s)
  }
  const duplicateNames = [...nameOwners.entries()]
    .filter(([, owners]) => owners.size > 1)
    .map(([name, owners]) => ({ name, sourceIds: [...owners].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { profile, sources, missing, unavailable, duplicateNames, totalGmlFiles, totalBytes }
}
