/**
 * 一都三県拡大用の PLATEAU 元データ棚卸し。
 *
 * 使い方:
 *   npm run data:plateau-inventory
 *   node tools/plateau/inventory.ts --profile metro12
 *   node tools/plateau/inventory.ts --profile kanto1to3 --json
 *   node tools/plateau/inventory.ts --profile metro12 --strict
 *     （不足があると終了コード1。生成前の確認ゲート用）
 *
 * PLATEAU は自治体ごとに配布が分かれているため、都区内分だけでは
 * 拡大先（川崎・横浜・大宮・浦和・和光・新座・草加・越谷・八潮・
 * 市川・船橋・千葉）の建物は作れない。このツールは登録簿
 * （tools/plateau/sources.json）とローカル実物（work/plateau/sources/<id>/
 * 配下と、従来配置 work/plateau/bldg、work/*.zip）を照合し、
 * 何が揃っていて何をダウンロードする必要があるかを表示する。
 * ダウンロード自体はしない（入手可否・年度・zip名は自治体ごとに違うため、
 * PLATEAU の配布ページで確認して手で落とし、登録簿を実物に合わせて更新する）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isBuildingGmlPath,
  sourcesForProfile,
  summarizeInventory,
  uncoveredCities,
  validateRegistry,
  type PlateauRegistry,
} from './sourceRegistry.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : null
}
const profile = opt('--profile') ?? process.env.SHUTOKO_AREA ?? 'metro12'
const asJson = args.includes('--json')
const strict = args.includes('--strict')

const registry = JSON.parse(
  readFileSync(join(root, 'tools/plateau/sources.json'), 'utf8'),
) as PlateauRegistry
const area = JSON.parse(readFileSync(join(root, 'tools/area.json'), 'utf8')) as {
  profiles: Record<string, { label: string; cities?: string[]; status?: string }>
}
if (!area.profiles[profile]) {
  console.error(
    `--profile=${profile} は未定義です（使えるのは ${Object.keys(area.profiles).join(', ')}）`,
  )
  process.exit(1)
}
const problems = validateRegistry(registry)
if (problems.length > 0) {
  console.error('登録簿 tools/plateau/sources.json に問題があります:')
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}

/** フォルダ配下を再帰的に走査し、建物 .gml と zip の一覧を返す */
function scan(dir: string): { name: string; bytes: number }[] {
  if (!existsSync(dir)) return []
  const out: { name: string; bytes: number }[] = []
  const walk = (d: string, rel: string) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name)
      const r = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) walk(p, r)
      else if (isBuildingGmlPath(r) || ent.name.toLowerCase().endsWith('.zip')) {
        out.push({ name: ent.name, bytes: statSync(p).size })
      }
    }
  }
  walk(dir, '')
  return out
}

const filesBySource = new Map<string, { name: string; bytes: number }[]>()
for (const s of sourcesForProfile(registry, profile)) {
  const files = scan(join(root, s.localDir))
  // 東京23区は従来配置（work/plateau/bldg と work/ の zip）も数える。
  // sources/tokyo23 へ移し替えなくても棚卸しが合うようにするため
  if (s.id === 'tokyo23') {
    files.push(...scan(join(root, registry.legacyBldgDir)))
    const workDir = join(root, 'work')
    if (existsSync(workDir)) {
      for (const ent of readdirSync(workDir, { withFileTypes: true })) {
        if (ent.isFile() && s.zip && ent.name === s.zip) {
          files.push({ name: ent.name, bytes: statSync(join(workDir, ent.name)).size })
        }
      }
    }
  }
  filesBySource.set(s.id, files)
}

const summary = summarizeInventory(registry, profile, filesBySource)
const cities = area.profiles[profile].cities ?? []
const uncovered = uncoveredCities(registry, cities)

// PLATEAU 以外のローカル元データ（関東PBF・JARTIC県別）も合わせて見る
const other = registry.otherLocalSources.map((o) => {
  const dir = join(root, dirname(o.localPattern))
  const pattern = basename(o.localPattern)
  const matched: string[] = []
  if (existsSync(dir)) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile()) continue
      const hit = pattern.includes('*')
        ? ent.name.endsWith(pattern.slice(pattern.indexOf('*') + 1))
        : ent.name === pattern
      if (hit) matched.push(ent.name)
    }
  }
  return { ...o, matched }
})

if (asJson) {
  console.log(JSON.stringify({ ...summary, uncoveredCities: uncovered, other }, null, 2))
} else {
  const mb = (n: number) => `${(n / 1048576).toFixed(1)}MB`
  console.log(`PLATEAU 元データ棚卸し: ${profile}（${area.profiles[profile].label}）`)
  console.log(`配布ページ: ${registry.downloadPage}`)
  console.log(
    '注意: PLATEAU は自治体ごとに配布が分かれているため、都区内分だけでは拡大先の建物は作れません。',
  )
  console.log('不足分は自治体ごとにダウンロードし、登録簿の status / year / zip を実物に合わせて更新してください。')
  console.log('')
  const byId = new Map(registry.sources.map((s) => [s.id, s]))
  for (const inv of summary.sources) {
    const s = byId.get(inv.id)!
    const state = inv.gmlFiles > 0 ? 'あり' : s.status === 'unavailable' ? '無し（OSM代替）' : '不足'
    console.log(
      `- ${s.prefecture} ${s.municipality}（${s.id}）: ${state} / 建物gml ${inv.gmlFiles}件` +
        `（メッシュ${inv.meshCodes}）/ zip ${inv.zipFiles}件 / ${mb(inv.bytes)} / 置き場所 ${s.localDir}/`,
    )
    for (const w of inv.warnings) console.log(`    警告: ${w}`)
  }
  console.log('')
  console.log(
    `合計: 建物gml ${summary.totalGmlFiles}件 / ${mb(summary.totalBytes)}` +
      ` / 不足 ${summary.missing.length}自治体 / OSM代替 ${summary.unavailable.length}自治体`,
  )
  if (summary.missing.length > 0) {
    console.log('ダウンロード（入手可否の確認）が必要な自治体:')
    for (const s of summary.missing) {
      console.log(`  - ${s.prefecture} ${s.municipality} → ${s.localDir}/ へ zip と展開した udx/bldg/*.gml を置く`)
    }
  }
  if (uncovered.length > 0) {
    console.log(`警告: 登録簿に受け持ちの無い地域があります: ${uncovered.join('、')}`)
  }
  if (summary.duplicateNames.length > 0) {
    console.log(
      `警告: 同名の建物gmlが複数自治体に ${summary.duplicateNames.length}件あります` +
        '（フラット配置に混ぜると上書き・混同するため、自治体別フォルダのまま変換すること）',
    )
    for (const d of summary.duplicateNames.slice(0, 10)) {
      console.log(`  - ${d.name}: ${d.sourceIds.join(', ')}`)
    }
  }
  console.log('')
  console.log('その他のローカル元データ:')
  for (const o of other) {
    console.log(
      `- ${o.label}: ${o.matched.length > 0 ? `あり（${o.matched.join(', ')}）` : `不足（${o.localPattern}）`}`,
    )
    if (o.note) console.log(`    ${o.note}`)
  }
}

if (strict && (summary.missing.length > 0 || uncovered.length > 0)) {
  console.error('不足があるため終了コード1で終わります（--strict）')
  process.exit(1)
}
