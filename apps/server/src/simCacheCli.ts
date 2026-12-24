/**
 * 道路網キャッシュの管理コマンド（サーバーは起動しない）。
 *
 *   node src/simCacheCli.ts status    いまの地図・処理に合うキャッシュがあるか（なければ終了コード 1）
 *   node src/simCacheCli.ts build     なければ作る（デプロイ前の事前生成。あれば検査だけ）
 *   node src/simCacheCli.ts rebuild   あっても作り直す
 *   node src/simCacheCli.ts clean     いまの条件に合わないキャッシュを消す
 *
 * 環境変数は DATA_DIR と SIM_CACHE_DIR（サーバー本体と同じ）。
 */
import { resolve } from 'node:path'
import { BootProfiler } from './bootProfile.ts'
import { buildImage, cacheKeyOf, coverageOf, readRoadInputs } from './roadBoot.ts'
import { cleanSimCache, listSimCache, loadSimCache, probeSimCacheDir, saveSimCache, simCacheDir } from './simCache.ts'

const command = process.argv[2] ?? 'status'
if (!['status', 'build', 'rebuild', 'clean'].includes(command)) {
  console.error('使い方: node src/simCacheCli.ts status|build|rebuild|clean')
  process.exit(64)
}
const dir = simCacheDir()
if (!dir) {
  console.error('SIM_CACHE_DIR が無効になっています')
  process.exit(2)
}
const inputs = readRoadInputs(resolve(process.env.DATA_DIR ?? '../client/public/data'))
if (!inputs || !inputs.networkFile.endsWith('.bin')) {
  console.error('network.bin がありません。DATA_DIR を確認してください')
  process.exit(2)
}
const key = cacheKeyOf(inputs)
console.log(`置き場: ${dir}`)
console.log(`いまの条件: ${key.id}`)
for (const [name, value] of Object.entries(key.parts)) console.log(`  ${name}: ${value}`)

if (command === 'status') {
  const entries = listSimCache(dir, key)
  if (!entries.length) console.log('キャッシュはありません')
  for (const e of entries) {
    const m = e.header?.meta
    console.log(`${e.current ? '◎ 使える' : e.problem ? '× 壊れている' : '－ 別の条件'}  ${e.name}  ${Math.round(e.bytes / 1048576)}MB  最終使用 ${e.usedAt.toISOString()}` +
      (m ? `  道路${m.edges}本・有向エッジ${m.allEdges}本` : '') + (e.problem ? `  ${e.problem}` : ''))
    if (!e.current && e.header) {
      const diff = Object.keys(key.parts).filter((k) => e.header!.key[k] !== key.parts[k])
      if (diff.length) console.log(`     違う条件: ${diff.join('、')}`)
    }
  }
  const hit = loadSimCache(dir, key)
  console.log(hit.image ? '検査: 全区画の検査値が一致しました' : `検査: ${hit.reason}`)
  process.exit(hit.image ? 0 : 1)
}
if (command === 'clean') {
  const removed = cleanSimCache(dir, key, 0)
  console.log(removed.length ? `消しました: ${removed.join('、')}` : '消すものはありません')
  process.exit(0)
}
if (command === 'build') {
  const hit = loadSimCache(dir, key)
  if (hit.image) {
    console.log('使えるキャッシュが既にあります（検査済み）')
    process.exit(0)
  }
  console.log(`作り直します: ${hit.reason}`)
}
const blocked = probeSimCacheDir(dir, inputs.network.length)
if (blocked !== null) {
  console.error(`置き場へ書けません: ${blocked}`)
  process.exit(1)
}
const prof = new BootProfiler()
const image = buildImage(inputs, coverageOf(inputs), (name, input, output) => prof.mark(name, input, output))
const saved = saveSimCache(dir, key, image)
prof.mark('cache-save')
for (const line of prof.finish()) console.log(line)
if (!saved.ok) {
  console.error(`保存できませんでした: ${saved.reason}`)
  process.exit(1)
}
console.log(`保存しました: ${saved.file}（${Math.round(saved.bytes / 1048576)}MB）`)
cleanSimCache(dir, key)
