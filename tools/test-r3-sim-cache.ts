/**
 * サーバーの道路網キャッシュ（apps/server/src/simCache.ts・roadBoot.ts）の検証。合成データを使う。
 *
 * 初回生成・再利用・地図更新・生成処理の更新・形式違い・破損・途中切れ・書き込み失敗・容量不足・
 * 同時起動・書きかけの残り・フォールバック・掃除・管理コマンドを確認する。
 *
 * 使い方: node tools/test-r3-sim-cache.ts
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync, writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RoadNetwork, TrafficSim, decodeNetwork, encodeNetwork } from '../packages/shared/src/index.ts'
import { SIM_IMAGE_VERSION } from '../packages/shared/src/simnet/index.ts'
import { BootProfiler } from '../apps/server/src/bootProfile.ts'
import { bootRoads, cacheKeyOf, readRoadInputs, type RoadBoot } from '../apps/server/src/roadBoot.ts'
import { cleanSimCache, generatorId, listSimCache, loadSimCache, probeSimCacheDir, simCacheDir, simCacheFile, simCacheKey } from '../apps/server/src/simCache.ts'
import { syntheticNetwork } from './r3-synthetic-network.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'r3-sim-cache-'))
const data = join(work, 'data'), cache = join(work, 'cache')
mkdirSync(join(data, 'road'), { recursive: true })
mkdirSync(join(data, 'bldg'), { recursive: true })
const networkFile = join(data, 'road', 'network.bin')
writeFileSync(networkFile, encodeNetwork(syntheticNetwork(16, 1)))
console.warn = () => {} // 建物タイル索引を置かない検証なので、その警告は出さない

let n = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  n++
  console.log(`OK: ${msg}`)
}
const log = console.log
/** 起動処理を通す（子プロセスの出力は捨てられないので、通常は同じプロセス内で作る） */
function boot(env: Record<string, string> = {}): RoadBoot {
  const inputs = readRoadInputs(data)!
  const roads = bootRoads(inputs, new BootProfiler(), { ...process.env, SIM_CACHE_DIR: cache, SIM_BUILD_INPROCESS: '1', ...env })
  return roads
}
/** その起動の結果から作った交通を少し進めて要約する（どの経路でも同じになるはず） */
function fingerprint(roads: RoadBoot): string {
  const express = new TrafficSim(roads.net, { count: 300, entityCap: 100 })
  const ground = new TrafficSim(roads.net, { count: 1500, mode: 'ground', entityCap: 500, idBase: 1_000_000 })
  roads.afterSims([express, ground])
  for (const s of [express, ground]) s.setFocus([{ x: 700, z: 700 }])
  for (let i = 0; i < 60; i++) for (const s of [express, ground]) s.step(0.1)
  return JSON.stringify([express, ground].map((s) => s.vehicles.map((v) => [v.active, v.edge, v.next, v.lane, v.s, v.v]))) +
    roads.events.length + (roads.events.length ? roads.events.nameAt(0) + roads.events.idAt(0) : '')
}
const files = () => readdirSync(cache).sort()
const patch = (file: string, at: number, bytes: Uint8Array): void => {
  const fd = openSync(file, 'r+')
  writeSync(fd, bytes, 0, bytes.length, at)
  closeSync(fd)
}

try {
  // ---- 初回生成と再利用 ----
  const first = boot()
  const want = fingerprint(first)
  assert(first.source === 'build', '初回は直接構築になる')
  assert(files().length === 1 && files()[0].endsWith('.bin'), 'キャッシュが1つでき、一時ファイルは残らない')
  const second = boot()
  assert(second.source === 'cache', '2回目はキャッシュから起動する')
  assert(fingerprint(second) === want, 'キャッシュ起動の交通が初回と完全に一致する')
  const legacy = boot({ SIM_NETWORK: 'legacy' })
  assert(legacy.source === 'legacy' && fingerprint(legacy) === want, '従来の構築とも完全に一致する')

  const key = cacheKeyOf(readRoadInputs(data)!)
  const file = simCacheFile(cache, key)
  const good = readFileSync(file)
  const headerEnd = 32 + good.readUInt32LE(12)
  const sections = listSimCache(cache, key)[0].header!.sections
  const rebuilt = (msg: string): void => {
    const r = boot()
    assert(r.source === 'build' && fingerprint(r) === want, `${msg}: 使わずに作り直し、結果は同じ`)
    assert(boot().source === 'cache' && readFileSync(file).equals(good), `${msg}: 作り直した中身が元と同じで、次から使える`)
  }

  // ---- 破損・途中切れ・別の形式 ----
  for (const [msg, at] of [
    ['識別子の破損', 0], ['ヘッダーの破損', 200], ['先頭の区画の破損', sections[0].offset],
    ['中ほどの区画の破損', sections[Math.floor(sections.length / 2)].offset], ['最後の区画の破損', sections[sections.length - 1].offset],
  ] as const) {
    writeFileSync(file, good)
    patch(file, at, Uint8Array.of(good[at] ^ 0x5a))
    rebuilt(msg)
  }
  for (const size of [0, 10, headerEnd - 5, Math.floor(good.length * 0.6), good.length - 1]) {
    writeFileSync(file, good)
    truncateSync(file, size)
    const r = loadSimCache(cache, key)
    if (r.image) throw new Error(`NG: ${size}バイトに切れたファイルを読んだ`)
  }
  rebuilt('途中で切れたファイル')
  writeFileSync(file, Buffer.concat([good, Buffer.from([1, 2, 3])]))
  rebuilt('余分なバイトの付いたファイル')
  writeFileSync(file, good)
  patch(file, 8, Uint8Array.of(SIM_IMAGE_VERSION + 1, 0, 0, 0))
  rebuilt('別の形式の版')

  // ---- 生成条件の違い ----
  const other = simCacheKey({ network: good.subarray(0, 10), buildingIndex: null })
  copyFileSync(file, simCacheFile(cache, other))
  const wrong = loadSimCache(cache, other)
  assert(wrong.image === null && wrong.reason.includes('生成条件'), '名前だけ合っていて中身の条件が違うファイルは使わない')
  rmSync(simCacheFile(cache, other))
  assert(simCacheKey({ network: good }, 'a').id !== simCacheKey({ network: good }, 'b').id, '生成処理が変われば別のキャッシュになる')
  assert(generatorId() === generatorId() && generatorId().includes(process.versions.v8), '生成処理の識別子は安定していて、V8 の版を含む')

  // ---- 地図の更新 ----
  const oldMap = readFileSync(networkFile)
  writeFileSync(networkFile, encodeNetwork(syntheticNetwork(16, 2)))
  const updated = boot()
  assert(updated.source === 'build' && updated.net.allEdgeCount !== first.net.allEdgeCount, '地図を更新すると、古いキャッシュを使わず新しい地図で起動する')
  assert(files().length === 2, '前の地図のキャッシュは切り戻し用に残る')
  writeFileSync(networkFile, oldMap)
  assert(boot().source === 'cache', '地図を戻すと、残っていたキャッシュがそのまま使える')
  writeFileSync(join(data, 'bldg', 'index.json'), JSON.stringify({ tiles: [] }))
  assert(boot().source === 'build', '建物タイル索引（イベント候補の条件）の更新でも作り直す')
  rmSync(join(data, 'bldg', 'index.json'))

  // ---- 書けない・容量不足・無効 ----
  const blocked = join(work, 'not-a-dir')
  writeFileSync(blocked, '')
  const nowrite = boot({ SIM_CACHE_DIR: join(blocked, 'x') })
  assert(nowrite.source === 'build' && fingerprint(nowrite) === want, '置き場を作れなくても正常に起動する')
  assert(nowrite.notes.some((s) => s.includes('書けない')), '書けなかったことが起動ログに出る')
  assert(probeSimCacheDir(cache, 1e15)?.includes('空き容量') === true, '空き容量の不足を構築の前に見つける')
  assert(boot({ SIM_CACHE_DIR: 'off' }).source === 'build', 'キャッシュを無効にしても起動する')
  assert(simCacheDir({ SIM_CACHE_DIR: '' }) === null && simCacheDir({})?.startsWith(tmpdir()) === true, '置き場の既定と無効化')

  // ---- 直接構築が扱えない入力 → 従来の構築 ----
  const json = join(work, 'json')
  mkdirSync(join(json, 'road'), { recursive: true })
  writeFileSync(join(json, 'road', 'network.json'), JSON.stringify(syntheticNetwork(8, 5)))
  const fromJson = bootRoads(readRoadInputs(json)!, new BootProfiler(), { SIM_CACHE_DIR: cache })
  assert(fromJson.source === 'legacy' && fromJson.net.allEdgeCount > 0, 'network.json は従来の構築で読む')
  const sparse = syntheticNetwork(8, 5)
  for (const e of sparse.edges) { e.id += 1000; e.next = e.next.map((id) => id + 1000) }
  writeFileSync(networkFile, encodeNetwork(sparse))
  const fallback = boot()
  assert(fallback.source === 'legacy' && fallback.notes.some((s) => s.includes('従来の構築')), '番号が連番でないデータは従来の構築へ切り替わる')
  assert(fallback.net.allEdgeCount === new RoadNetwork(decodeNetwork(readFileSync(networkFile))).allEdges.length, '切り替わっても道路数が正しい')
  writeFileSync(networkFile, oldMap)

  // ---- 掃除 ----
  const stale = join(cache, '.simnet-dead.1.tmp'), fresh = join(cache, '.simnet-live.2.tmp')
  writeFileSync(stale, 'x')
  writeFileSync(fresh, 'x')
  const longAgo = new Date(Date.now() - 3 * 3600_000)
  utimesSync(stale, longAgo, longAgo)
  for (let i = 0; i < 4; i++) writeFileSync(join(cache, `simnet-old${i}.bin`), 'x')
  cleanSimCache(cache, key)
  assert(!existsSync(stale) && existsSync(fresh), '古い書きかけだけを消し、他のプロセスが書いている途中のものは消さない')
  assert(existsSync(file) && files().filter((f) => f.endsWith('.bin')).length === 3, '現在のキャッシュと、最近の2つだけを残す')
  rmSync(fresh)
  assert(listSimCache(cache, key).some((e) => e.current), '一覧で現在のキャッシュが分かる')

  // ---- 管理コマンドと同時起動（別プロセス） ----
  rmSync(cache, { recursive: true })
  const cli = join(root, 'apps/server/src/simCacheCli.ts')
  const env = { ...process.env, DATA_DIR: data, SIM_CACHE_DIR: cache }
  const run = (cmd: string) => spawnSync(process.execPath, [cli, cmd], { env, encoding: 'utf8' })
  assert(run('status').status === 1, 'status: キャッシュがなければ終了コード1')
  const codes = await Promise.all(Array.from({ length: 4 }, () => new Promise<number | null>((done) => {
    spawn(process.execPath, [cli, 'build'], { env, stdio: 'ignore' }).on('exit', done)
  })))
  assert(codes.every((c) => c === 0), '4つのプロセスが同時に作っても全部成功する')
  assert(files().length === 1 && readFileSync(file).equals(good), '同時に作っても、できるファイルは1つで中身も同じ')
  assert(run('status').status === 0 && run('build').stdout.includes('既にあります'), 'status / build が使えるキャッシュを認識する')
  const before = statSync(file).ino
  assert(run('rebuild').status === 0 && statSync(file).ino !== before, 'rebuild は別のファイルを作って差し替える（読んでいる側に影響しない）')

  // ---- 書いている途中で強制終了 ----
  rmSync(cache, { recursive: true })
  // 固定時間待ちでは速い環境で exit を取り逃がす。テスト用の子だけで
  // キャッシュの最初の書き込み直後に停止し、rename 前の状態を検証する。
  const interrupt = join(work, 'interrupt.cjs')
  writeFileSync(interrupt, `
    const fs = require('node:fs')
    const write = fs.writeSync
    fs.writeSync = function(fd, ...args) {
      const n = write.call(this, fd, ...args)
      if (fd > 2 && n > 0 && fs.readdirSync(process.env.SIM_CACHE_DIR)
        .some(name => name.startsWith('.simnet-') && name.endsWith('.tmp') && !name.includes('probe'))) {
        process.kill(process.pid, 'SIGKILL')
      }
      return n
    }
    require('node:module').syncBuiltinESMExports()
  `)
  const killed = spawnSync(process.execPath, ['--require', interrupt, cli, 'build'], { env, stdio: 'ignore', timeout: 30000 })
  assert(!killed.error && killed.signal === 'SIGKILL' && files().some(f => f.endsWith('.tmp')), '一時ファイルの書き込み中に子プロセスが終了した')
  const left = loadSimCache(cache, key)
  assert(left.image === null && left.reason === 'まだありません', '書きかけのファイルは起動に使わない')
  // 子プロセスに作らせる通常の経路
  console.log = () => {}
  const child = bootRoads(readRoadInputs(data)!, new BootProfiler(), { ...process.env, SIM_CACHE_DIR: cache })
  console.log = log
  assert(fingerprint(child) === want && boot().source === 'cache', '子プロセスで作る経路でも同じ結果になり、次はキャッシュから起動する')
  console.log(`全て合格（${n}件）`)
} finally {
  console.log = log
  rmSync(work, { recursive: true, force: true })
}
