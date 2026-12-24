/**
 * Muse 17（ネイティブ性能）キャッシュストアと utility ワーカーの検証。
 * 部分読み書き・容量上限の整理・キー境界・ハッシュ・gzip 展開を
 * 一時フォルダで確認する（実機・Electron 本体は使わない）。
 *
 * 使い方: node tools/test-r2-native-cache.ts
 */
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const { createCacheStore } = require('../apps/client/electron/cacheStore.cjs') as {
  createCacheStore: (o: object) => {
    root: string
    stat: (k: string) => { bytes: number } | null
    readRange: (k: string, o: number, l: number) => { data: Uint8Array; bytes: number; eof: boolean }
    writeChunk: (k: string, o: number, d: Uint8Array, opt?: object) => { bytes: number } | null
    remove: (k: string) => boolean
    prune: (keep?: string) => { totalBytes: number; removed: number }
    pathFor: (k: string) => string | null
  }
}
const worker = require('../apps/client/electron/utilityWorker.cjs') as {
  handle: (msg: object) => Promise<Record<string, unknown>>
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
function assertThrows(fn: () => unknown, msg: string): void {
  try {
    fn()
  } catch {
    console.log(`OK: ${msg}`)
    return
  }
  throw new Error(`NG: ${msg}（例外が出なかった）`)
}

const root = mkdtempSync(join(tmpdir(), 'shutoko-native-cache-'))
try {
  const store = createCacheStore({ root, quotaBytes: 1024, maxFileBytes: 4096 })

  // チャンク書き込み→部分読み込み
  const data = new Uint8Array(1000).map((_, i) => i % 251)
  store.writeChunk('road/tile.bin', 0, data.subarray(0, 400), { truncate: true })
  store.writeChunk('road/tile.bin', 400, data.subarray(400))
  assert(store.stat('road/tile.bin')?.bytes === 1000, 'チャンク書き込みで1000バイト')
  const part = store.readRange('road/tile.bin', 990, 100)
  assert(part.data.length === 10 && part.eof && part.bytes === 1000, '末尾の部分読み込み')
  assert(part.data[0] === data[990], '部分読み込みの中身が一致')
  const beyond = store.readRange('road/tile.bin', 5000, 100)
  assert(beyond.data.length === 0 && beyond.eof, '範囲外読み込みは空で eof')

  // 境界・不正入力
  assert(store.pathFor('../escape.bin') === null, 'ルート外キーは pathFor が null')
  assertThrows(() => store.writeChunk('../escape.bin', 0, data), 'ルート外への書き込みを拒否')
  assertThrows(() => store.readRange('road/tile.bin', -1, 10), '負オフセットを拒否')
  assertThrows(
    () => store.readRange('road/tile.bin', 0, 9 * 1024 * 1024),
    '8MB超の読み込みを拒否（IPCコピー有界化）',
  )
  assertThrows(
    () => store.writeChunk('big.bin', 4000, new Uint8Array(200)),
    '最大ファイルサイズ超を拒否',
  )
  assert(!existsSync(join(root, '..', 'escape.bin')), 'ルート外にファイルが作られていない')

  // 容量上限の整理（古い順に削除、直近は残す）
  store.writeChunk('a.bin', 0, new Uint8Array(600), { truncate: true })
  // 上限1024を超えた時点で最古の road/tile.bin が整理されているはず
  assert(store.stat('road/tile.bin') === null, '上限超過で最古ファイルが整理される')
  // mtime の順序を確実にするため少し待つ代わりに明示的に古くする
  const { utimesSync } = require('node:fs') as typeof import('node:fs')
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(root, 'a.bin'), past, past)
  store.writeChunk('b.bin', 0, new Uint8Array(600), { truncate: true })
  const total = (store.stat('a.bin')?.bytes ?? 0) + (store.stat('b.bin')?.bytes ?? 0) +
    (store.stat('road/tile.bin')?.bytes ?? 0)
  assert(total <= 1024 + 600, `容量整理が働く（残り合計 ${total} バイト）`)
  assert(store.stat('b.bin') !== null, '直近書き込みは残る')

  // utility ワーカー: ハッシュと gzip 展開（ファイル経由、巨大IPCなし）
  const payload = Buffer.from('shutoko-native-utility-test'.repeat(100))
  writeFileSync(join(root, 'payload.bin'), payload)
  const hashRes = await worker.handle({ id: 1, type: 'sha256', root, key: 'payload.bin' })
  assert(
    hashRes.ok === true &&
      hashRes.sha256 === createHash('sha256').update(payload).digest('hex'),
    'utility: SHA-256 が一致',
  )
  writeFileSync(join(root, 'payload.bin.gz'), gzipSync(payload))
  const gzRes = await worker.handle({
    id: 2,
    type: 'gunzip',
    root,
    key: 'payload.bin.gz',
    outKey: 'payload-out.bin',
  })
  assert(gzRes.ok === true && gzRes.bytes === payload.length, 'utility: gzip 展開サイズ')
  assert(readFileSync(join(root, 'payload-out.bin')).equals(payload), 'utility: 展開内容が一致')
  const badRes = await worker.handle({ id: 3, type: 'sha256', root, key: '../secret.bin' })
  assert(badRes.ok === false, 'utility: ルート外キーを拒否')
  const unknownRes = await worker.handle({ id: 4, type: 'nope', root, key: 'payload.bin' })
  assert(unknownRes.ok === false, 'utility: 未知タスクを拒否')

  assert(store.remove('payload.bin'), '削除できる')
  assert(!store.remove('payload.bin'), '無いものの削除は false')
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log('全て合格')
