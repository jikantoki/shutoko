/**
 * レンダラーへ公開する安全なネイティブ連携 API（contextBridge 経由）。
 *
 * - contextIsolation 有効・sandbox 有効・nodeIntegration 無効のまま、
 *   ここに列挙した関数だけを window.shutokoNative として渡す
 * - サンドボックス preload は相対 require ができないため単体で完結させる
 * - 入力の最終検証はメインプロセス側でも行う（ここは早期失敗用）
 * 型定義は apps/client/src/native/types.ts が正本。
 */
'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const MAX_CHUNK_BYTES = 8 * 1024 * 1024
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/

function assertKey(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key) || key.includes('..')) {
    throw new Error('invalid cache key')
  }
}
function assertChunk(offset, length) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('invalid offset')
  if (length !== undefined && (!Number.isSafeInteger(length) || length <= 0 || length > MAX_CHUNK_BYTES)) {
    throw new Error('invalid length')
  }
}

const api = Object.freeze({
  version: 1,
  /** 環境情報（OS・搭載RAM・プロファイル・GPU 状態・バージョン） */
  getInfo: () => ipcRenderer.invoke('shutoko-native:get-info'),
  /** メモリ計測（プロセス別・ヒープ・空きRAM・圧迫レベル） */
  getMemory: () => ipcRenderer.invoke('shutoko-native:get-memory'),
  /**
   * メモリ圧迫・サスペンド復帰・GPU プロセス異常等のイベント購読。
   * 戻り値は購読解除関数。
   */
  onEvent: (cb) => {
    if (typeof cb !== 'function') throw new Error('callback required')
    const listener = (_event, payload) => {
      try {
        cb(payload)
      } catch {
        // レンダラー側ハンドラの例外で preload を落とさない
      }
    }
    ipcRenderer.on('shutoko-native:event', listener)
    return () => ipcRenderer.removeListener('shutoko-native:event', listener)
  },
  cache: Object.freeze({
    stat: (key) => {
      assertKey(key)
      return ipcRenderer.invoke('shutoko-native:cache-stat', key)
    },
    /** 部分読み込み（最大 8MB/回）。戻り値 { data: Uint8Array, bytes, eof } */
    readRange: (key, offset, length) => {
      assertKey(key)
      assertChunk(offset, length)
      return ipcRenderer.invoke('shutoko-native:cache-read', key, offset, length)
    },
    /** チャンク書き込み（最大 8MB/回）。先頭は truncate=true で原子的開始 */
    writeChunk: (key, offset, data, truncate = false) => {
      assertKey(key)
      assertChunk(offset)
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
      if (bytes.byteLength > MAX_CHUNK_BYTES) throw new Error('chunk too large')
      return ipcRenderer.invoke('shutoko-native:cache-write', key, offset, bytes, truncate === true)
    },
    remove: (key) => {
      assertKey(key)
      return ipcRenderer.invoke('shutoko-native:cache-remove', key)
    },
  }),
  utility: Object.freeze({
    /** キャッシュファイルの SHA-256 を utilityProcess で計算（メインを塞がない） */
    sha256Cache: (key) => {
      assertKey(key)
      return ipcRenderer.invoke('shutoko-native:utility-sha256', key)
    },
    /** gzip キャッシュを utilityProcess で展開して別キーへ保存 */
    gunzipCache: (key, outKey) => {
      assertKey(key)
      assertKey(outKey)
      return ipcRenderer.invoke('shutoko-native:utility-gunzip', key, outKey)
    },
  }),
})

contextBridge.exposeInMainWorld('shutokoNative', api)
