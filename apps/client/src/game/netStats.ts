/**
 * 性能表示用の WebSocket 通信量計測。
 *
 * 測るのはこのクライアントが WebSocket で送受信したペイロードのバイト数だけ。
 * WebSocket／TCP／TLS のヘッダ、圧縮後の実転送量、HTTP で取得する道路・建物
 * タイルやアカウントAPIは含まない。サーバーとのリアルタイム通信が毎秒どの
 * 程度かを、表示側で1秒ごとに読み取るための軽いカウンタ。
 */

export interface NetStatsSample {
  /** アップロード（このクライアントからサーバーへ）のバイト/秒 */
  upBytesPerSec: number
  /** ダウンロード（サーバーからこのクライアントへ）のバイト/秒 */
  downBytesPerSec: number
}

/** 文字列を UTF-8 で送ったときのバイト数（確保なしで数える） */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        // サロゲートペアは UTF-8 で4バイト
        bytes += 4
        i++
      } else {
        // 対応する下位サロゲートが無い場合は置換文字として3バイト
        bytes += 3
      }
    } else bytes += 3
  }
  return bytes
}

/** WebSocket の送受信データ1件のペイロードバイト数 */
export function payloadByteLength(data: unknown): number {
  if (typeof data === 'string') return utf8ByteLength(data)
  if (data instanceof ArrayBuffer) return data.byteLength
  if (ArrayBuffer.isView(data)) return data.byteLength
  if (typeof Blob !== 'undefined' && data instanceof Blob) return data.size
  return 0
}

export class NetStatsMeter {
  private sentBytes = 0
  private receivedBytes = 0
  private lastSampleAt: number

  constructor(nowMs = 0) {
    this.lastSampleAt = nowMs
  }

  recordSent(data: unknown): void {
    this.sentBytes += payloadByteLength(data)
  }

  recordReceived(data: unknown): void {
    this.receivedBytes += payloadByteLength(data)
  }

  /**
   * 前回サンプルから1秒以上たっていれば、その間の平均バイト/秒を返す。
   * まだ1秒たっていなければ null（表示は前回値を保持する）。
   * タブ非表示等で間隔が長くなった場合は、その全期間の平均になる。
   */
  sample(nowMs: number): NetStatsSample | null {
    const elapsedMs = nowMs - this.lastSampleAt
    if (!Number.isFinite(elapsedMs) || elapsedMs < 1000) return null
    const sample = {
      upBytesPerSec: (this.sentBytes * 1000) / elapsedMs,
      downBytesPerSec: (this.receivedBytes * 1000) / elapsedMs,
    }
    this.sentBytes = 0
    this.receivedBytes = 0
    this.lastSampleAt = nowMs
    return sample
  }
}

/** バイト/秒を性能表示向けに短く整形する（1024基準） */
export function formatBytesPerSec(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s'
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`
  const kb = bytesPerSec / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB/s`
  const mb = kb / 1024
  return `${mb < 10 ? mb.toFixed(2) : mb < 100 ? mb.toFixed(1) : Math.round(mb)} MB/s`
}
