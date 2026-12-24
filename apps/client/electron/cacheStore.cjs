/**
 * ネイティブキャッシュ（userData/native-cache 配下だけ）の読み書き。
 *
 * 地図タイル等の巨大バイナリを、ブラウザキャッシュ任せにせず
 * 部分読み込み（Range 相当）できる形で置くための基盤。
 * - キーは nativeProfile.isValidCacheKey で検証し、ルート外へは出られない
 * - 書き込みは一時ファイル→rename の原子的置換（チャンク追記は pwrite）
 * - 総容量上限を超えたら古い順（mtime）に削除する LRU 的整理
 * Electron 非依存（Node の fs のみ）で、tools/test-r2-native-cache.ts で検証する。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { isValidCacheKey } = require('./nativeProfile.cjs')

const MAX_CHUNK_BYTES = 8 * 1024 * 1024

function createCacheStore({ root, quotaBytes, maxFileBytes }) {
  if (!root || typeof root !== 'string') throw new Error('cache root required')
  const quota = Number.isFinite(quotaBytes) && quotaBytes > 0 ? quotaBytes : 512 * 1024 * 1024
  const maxFile = Number.isFinite(maxFileBytes) && maxFileBytes > 0 ? maxFileBytes : 256 * 1024 * 1024
  const rootAbs = path.resolve(root)

  function pathFor(key) {
    if (!isValidCacheKey(key)) return null
    const p = path.resolve(rootAbs, ...key.split('/'))
    // 検証済みキーでも二重に境界確認する（区切り文字差異の保険）
    if (p !== rootAbs && !p.startsWith(rootAbs + path.sep)) return null
    return p
  }

  function stat(key) {
    const p = pathFor(key)
    if (!p) return null
    try {
      const st = fs.statSync(p)
      if (!st.isFile()) return null
      return { key, bytes: st.size, modifiedAt: st.mtimeMs }
    } catch {
      return null
    }
  }

  /** 部分読み込み。length は 8MB まで（IPC コピーを有界にする） */
  function readRange(key, offset, length) {
    const p = pathFor(key)
    if (!p) throw new Error('invalid cache key')
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('invalid offset')
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_CHUNK_BYTES) {
      throw new Error('invalid length')
    }
    const fd = fs.openSync(p, 'r')
    try {
      const size = fs.fstatSync(fd).size
      if (offset >= size) return { data: new Uint8Array(0), bytes: size, eof: true }
      const want = Math.min(length, size - offset)
      const buf = Buffer.allocUnsafe(want)
      const read = fs.readSync(fd, buf, 0, want, offset)
      return {
        data: new Uint8Array(buf.buffer, buf.byteOffset, read),
        bytes: size,
        eof: offset + read >= size,
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  /**
   * チャンク書き込み。offset=0 かつ truncate=true で新規開始、
   * それ以外は指定位置へ pwrite する（巨大ファイルの分割転送用）。
   */
  function writeChunk(key, offset, data, { truncate = false } = {}) {
    const p = pathFor(key)
    if (!p) throw new Error('invalid cache key')
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > maxFile) {
      throw new Error('invalid offset')
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data ?? [])
    if (buf.length > MAX_CHUNK_BYTES) throw new Error('chunk too large')
    if (offset + buf.length > maxFile) throw new Error('cache file too large')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    if (truncate && offset === 0) {
      // 原子的置換: 一時ファイルへ書いてから rename（途中クラッシュで壊れない）
      const tmp = `${p}.tmp-${process.pid}-${Date.now()}`
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, p)
    } else {
      const fd = fs.openSync(p, fs.existsSync(p) ? 'r+' : 'w+')
      try {
        fs.writeSync(fd, buf, 0, buf.length, offset)
      } finally {
        fs.closeSync(fd)
      }
    }
    const st = stat(key)
    prune(key)
    return st
  }

  function remove(key) {
    const p = pathFor(key)
    if (!p) return false
    try {
      fs.unlinkSync(p)
      return true
    } catch {
      return false
    }
  }

  function listAll() {
    const out = []
    const walk = (dir) => {
      let entries
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.isFile() && !e.name.includes('.tmp-')) {
          try {
            const st = fs.statSync(p)
            out.push({
              key: path.relative(rootAbs, p).split(path.sep).join('/'),
              bytes: st.size,
              modifiedAt: st.mtimeMs,
            })
          } catch {
            // 競合で消えたファイルは無視
          }
        }
      }
    }
    walk(rootAbs)
    return out
  }

  /** 総容量が上限を超えたら古い順に消す。keepKey は直近書き込みとして残す */
  function prune(keepKey = null) {
    const files = listAll().sort((a, b) => a.modifiedAt - b.modifiedAt)
    let total = files.reduce((s, f) => s + f.bytes, 0)
    let removed = 0
    for (const f of files) {
      if (total <= quota) break
      if (f.key === keepKey) continue
      if (remove(f.key)) {
        total -= f.bytes
        removed++
      }
    }
    return { totalBytes: total, removed }
  }

  return { root: rootAbs, quotaBytes: quota, maxFileBytes: maxFile, pathFor, stat, readRange, writeChunk, remove, listAll, prune }
}

module.exports = { createCacheStore, MAX_CHUNK_BYTES }
