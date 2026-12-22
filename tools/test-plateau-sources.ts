/**
 * 一都三県拡大用の PLATEAU 登録簿・棚卸し集計のテスト。
 * 使い方: node tools/test-plateau-sources.ts
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  cacheNameFor,
  isBuildingGmlPath,
  meshCodeOf,
  sourcesForProfile,
  summarizeInventory,
  uncoveredCities,
  validateRegistry,
  type PlateauRegistry,
} from './plateau/sourceRegistry.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const registry = JSON.parse(
  readFileSync(join(root, 'tools/plateau/sources.json'), 'utf8'),
) as PlateauRegistry
const area = JSON.parse(readFileSync(join(root, 'tools/area.json'), 'utf8')) as {
  profiles: Record<string, { cities?: string[] }>
}

// 登録簿自体が壊れていない
check('登録簿の検証を通る', validateRegistry(registry).length === 0)
check(
  'id が重複しない',
  new Set(registry.sources.map((s) => s.id)).size === registry.sources.length,
)

// metro12 の12地域は11自治体で受け持つ（大宮・浦和はさいたま市）
const metroCities = area.profiles.metro12.cities ?? []
check('metro12 は12地域', metroCities.length === 12)
check('metro12 の全地域に受け持ちがある', uncoveredCities(registry, metroCities).length === 0)
const metroSources = sourcesForProfile(registry, 'metro12')
check('metro12 は東京23区＋11自治体', metroSources.length === 12)
check(
  '拡大先は未入手として登録されている（入手済みと偽らない）',
  metroSources.filter((s) => s.id !== 'tokyo23').every((s) => s.status === 'needs-download'),
)
check(
  '東京23区だけ入手済みで年度・zip名がある',
  metroSources.find((s) => s.id === 'tokyo23')?.status === 'local' &&
    !!metroSources.find((s) => s.id === 'tokyo23')?.zip,
)
// 2026-12-22追加: 東京都内全域（東京23区＋多摩30市町村）
const tokyoAllCities = area.profiles['tokyo-all'].cities ?? []
check('tokyo-all は多摩30市町村', tokyoAllCities.length === 30)
check('tokyo-all の全自治体に受け持ちがある', uncoveredCities(registry, tokyoAllCities).length === 0)
const tokyoAllSources = sourcesForProfile(registry, 'tokyo-all')
check('tokyo-all は東京23区＋多摩30市町村', tokyoAllSources.length === 31)
check(
  'tokyo-all の多摩分は未入手（PLATEAUは後日用意）',
  tokyoAllSources.filter((s) => s.id !== 'tokyo23').every((s) => s.status === 'needs-download'),
)
// 2026-12-22追加: 東京23区＋多摩30市町村＋埼玉11市＋千葉6市
const expandedCities = area.profiles['metro-expanded'].cities ?? []
check('metro-expanded は54自治体（多摩30＋埼玉11＋千葉9＋神奈川4）', expandedCities.length === 54)
check(
  'metro-expanded の全自治体に受け持ちがある',
  uncoveredCities(registry, expandedCities).length === 0,
)
const expandedSources = sourcesForProfile(registry, 'metro-expanded')
check('metro-expanded は東京23区＋54自治体', expandedSources.length === 55)
check(
  'metro-expanded の拡大先は未入手（PLATEAUは後日用意）',
  expandedSources.filter((s) => s.id !== 'tokyo23').every((s) => s.status === 'needs-download'),
)
check(
  '一都三県は metro12 と metro-expanded の両方を含む',
  sourcesForProfile(registry, 'kanto1to3').length ===
    new Set([...metroSources, ...expandedSources].map((s) => s.id)).size,
)

// 変換入力の判定: 従来フラットと自治体別 udx/bldg だけを拾う
check('従来フラット配置を拾う', isBuildingGmlPath('53394611_bldg_6697_op.gml'))
check('自治体別 udx/bldg を拾う', isBuildingGmlPath('yokohama/udx/bldg/53391511_bldg_6697_op.gml'))
check('udx/brid は拾わない', !isBuildingGmlPath('yokohama/udx/brid/53391511_brid_6697_op.gml'))
check('zip は拾わない', !isBuildingGmlPath('yokohama/14100_yokohama_citygml.zip'))
check('Windows 区切りでも判定できる', isBuildingGmlPath('chiba\\udx\\bldg\\53402011_bldg.gml'))

// キャッシュ名: 従来名を維持し、自治体別では同名でも衝突しない
check('フラット配置は従来キャッシュ名', cacheNameFor('53394611_bldg.gml', 'v5') === '53394611_bldg.v5.bin')
check(
  '別自治体の同名ファイルでキャッシュが衝突しない',
  cacheNameFor('yokohama/udx/bldg/53391511_bldg.gml', 'v5') !==
    cacheNameFor('kawasaki/udx/bldg/53391511_bldg.gml', 'v5'),
)

// メッシュ番号
check('メッシュ番号を取り出す', meshCodeOf('53394611_bldg_6697_op.gml') === '53394611')
check('メッシュ番号が無ければ null', meshCodeOf('building.gml') === null)

// 棚卸し集計: 不足・警告・同名重複を数える
const files = new Map<string, { name: string; bytes: number }[]>([
  [
    'tokyo23',
    [
      { name: '53394611_bldg.gml', bytes: 100 },
      { name: '53394612_bldg.gml', bytes: 200 },
      { name: '13100_tokyo23-ku_2022_citygml_1_2_op.zip', bytes: 1000 },
    ],
  ],
  ['yokohama', [{ name: '53394611_bldg.gml', bytes: 50 }]],
  ['chiba', [{ name: '12200_chiba_citygml.zip', bytes: 500 }]],
])
const summary = summarizeInventory(registry, 'metro12', files)
check('建物gmlの合計を数える', summary.totalGmlFiles === 3)
check(
  '不足は横浜・東京23区以外（千葉はzipだけでも不足）',
  summary.missing.length === 10 && summary.missing.some((s) => s.id === 'chiba'),
)
check(
  'zipだけの自治体に展開警告が出る',
  summary.sources.find((s) => s.id === 'chiba')?.warnings.some((w) => w.includes('展開')) === true,
)
check(
  '入手済み登録なのに実物が無いと警告が出る',
  summarizeInventory(registry, 'metro12', new Map()).sources.find((s) => s.id === 'tokyo23')
    ?.warnings.length === 1,
)
check(
  '同名gmlの自治体間重複を検出する',
  summary.duplicateNames.length === 1 &&
    summary.duplicateNames[0].sourceIds.join(',') === 'tokyo23,yokohama',
)
check(
  '実物があるのに未入手登録だと更新警告が出る',
  summary.sources.find((s) => s.id === 'yokohama')?.warnings.some((w) => w.includes('更新')) ===
    true,
)

console.log(fail === 0 ? '全て合格' : `${fail}件不合格`)
process.exit(fail === 0 ? 0 : 1)
