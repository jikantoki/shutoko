/**
 * utilityProcess 用ワーカー。重い CPU 処理（ハッシュ・gzip 展開）を
 * メインプロセスとレンダラーから切り離す。
 *
 * utilityProcess は別プロセス＝別 V8 ケージを持ち、OOM しても
 * アプリ全体は落ちず exit イベントで検出できる（worker_threads は
 * 同一プロセスのケージを共有し、枯渇するとプロセスごと abort する）。
 * 入出力はキャッシュファイル経由にし、巨大データの IPC コピーを避ける。
 * 戻り値はハッシュやバイト数など小さい値だけ。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')
const { isValidCacheKey } = require('./nativeProfile.cjs')

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024

function resolveInRoot(root, key) {
  if (!isValidCacheKey(key)) throw new Error('invalid cache key')
  const rootAbs = path.resolve(root)
  const p = path.resolve(rootAbs, ...key.split('/'))
  if (!p.startsWith(rootAbs + path.sep)) throw new Error('invalid cache key')
  return p
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256')
  let bytes = 0
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk)
    bytes += chunk.length
  }
  return { sha256: hash.digest('hex'), bytes }
}

async function gunzipFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  const tmp = `${dst}.tmp-${process.pid}-${Date.now()}`
  let bytes = 0
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) cb(new Error('decompressed too large'))
      else cb(null, chunk)
    },
  })
  try {
    await pipeline(fs.createReadStream(src), zlib.createGunzip(), counter, fs.createWriteStream(tmp))
    fs.renameSync(tmp, dst)
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // 後始末失敗は本エラーを優先
    }
    throw err
  }
  return { bytes }
}

async function handle(msg) {
  const { id, type, root, key, outKey } = msg ?? {}
  try {
    if (type === 'sha256') {
      const r = await sha256File(resolveInRoot(root, key))
      return { id, ok: true, ...r }
    }
    if (type === 'gunzip') {
      const r = await gunzipFile(resolveInRoot(root, key), resolveInRoot(root, outKey))
      return { id, ok: true, ...r }
    }
    return { id, ok: false, error: 'unknown task type' }
  } catch (err) {
    return { id, ok: false, error: String(err && err.message ? err.message : err) }
  }
}

if (process.parentPort) {
  process.parentPort.on('message', (e) => {
    void handle(e.data).then((res) => process.parentPort.postMessage(res))
  })
}

module.exports = { handle, resolveInRoot, MAX_OUTPUT_BYTES }
