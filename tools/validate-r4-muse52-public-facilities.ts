/**
 * 実データ検証（R4 Muse52）: facilities.json の施設カテゴリ＋名前から
 * publicFacilityKind を判定し、種別ごとの件数と、カテゴリと名前が食い違う
 * 疑わしい件数を数える。合成テストとは分けて記録する。
 * 使い方: node tools/validate-r4-muse52-public-facilities.ts <facilities.json>
 */
import { readFileSync } from 'node:fs'
import {
  kindFromFacilityCategory,
  kindFromName,
  PUBLIC_FACILITY_NAMES,
} from '../packages/shared/src/publicFacility.ts'

const path = process.argv[2]
if (!path) {
  console.error('使い方: node tools/validate-r4-muse52-public-facilities.ts <facilities.json>')
  process.exit(1)
}
const data = JSON.parse(readFileSync(path, 'utf8')) as {
  facilities: { x: number; z: number; k: number; name?: string }[]
}
const counts = new Array(PUBLIC_FACILITY_NAMES.length).fill(0) as number[]
const examples = new Map<number, string[]>()
let publicTotal = 0
let mismatch = 0
const mismatchExamples: string[] = []
for (const f of data.facilities) {
  const byCat = kindFromFacilityCategory(f.k, f.name ?? '')
  if (!byCat) continue
  counts[byCat.kind]++
  publicTotal++
  const ex = examples.get(byCat.kind) ?? []
  if (ex.length < 3 && f.name) ex.push(f.name)
  examples.set(byCat.kind, ex)
  // カテゴリ判定と名前判定が大きく食い違うもの（誤判定候補）
  const byName = f.name ? kindFromName(f.name) : null
  if (byName && byName.kind !== byCat.kind) {
    const schoolish = (k: number) => [1, 2, 3, 4, 5, 6, 7, 8, 23].includes(k)
    if (!(schoolish(byName.kind) && schoolish(byCat.kind))) {
      mismatch++
      if (mismatchExamples.length < 10) {
        mismatchExamples.push(`k=${f.k} ${f.name} -> cat:${PUBLIC_FACILITY_NAMES[byCat.kind]} name:${PUBLIC_FACILITY_NAMES[byName.kind]}`)
      }
    }
  }
}
console.log(`施設総数 ${data.facilities.length} 件 / 公共施設として判定 ${publicTotal} 件`)
for (let i = 1; i < counts.length; i++) {
  if (!counts[i]) continue
  console.log(`  ${PUBLIC_FACILITY_NAMES[i]}: ${counts[i]} 件（例: ${(examples.get(i) ?? []).join(' / ')}）`)
}
console.log(`カテゴリと名前の食い違い（誤判定候補）: ${mismatch} 件`)
for (const m of mismatchExamples) console.log(`  ${m}`)
