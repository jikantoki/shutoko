/**
 * 性能表示の WebSocket 通信量計測の検証。
 *   node tools/test-net-stats.ts
 */
import { formatBytesPerSec, NetStatsMeter, payloadByteLength, utf8ByteLength } from '../apps/client/src/game/netStats.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`ok: ${name}`)
  } else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

// UTF-8 バイト数（ASCII・日本語・絵文字のサロゲートペア）
check('ASCIIは1文字1バイト', utf8ByteLength('hello') === 5)
check('日本語は1文字3バイト', utf8ByteLength('通信量') === 9)
check('絵文字は4バイト', utf8ByteLength('🚗') === 4)
check('混在文字列', utf8ByteLength('↑ 1KB') === 3 + 1 + 1 + 1 + 1)

// ペイロード種別
check('文字列ペイロード', payloadByteLength('{"t":"state"}') === 13)
check('ArrayBufferペイロード', payloadByteLength(new ArrayBuffer(1234)) === 1234)
check('TypedArrayペイロード', payloadByteLength(new Uint8Array(99)) === 99)
check('不明な値は0', payloadByteLength(null) === 0 && payloadByteLength({}) === 0)

// 1秒サンプル: 1秒未満では返さず、1秒で平均を返してカウンタを戻す
const meter = new NetStatsMeter(1000)
meter.recordSent('a'.repeat(500))
meter.recordReceived(new ArrayBuffer(2048))
check('1秒未満はサンプルなし', meter.sample(1999) === null)
const first = meter.sample(2000)
check('1秒でアップ量', first?.upBytesPerSec === 500, JSON.stringify(first))
check('1秒でダウン量', first?.downBytesPerSec === 2048, JSON.stringify(first))
const second = meter.sample(3000)
check('次の1秒は0に戻る', second?.upBytesPerSec === 0 && second?.downBytesPerSec === 0, JSON.stringify(second))

// 間隔が2秒なら2秒平均になる（タブ非表示等で更新が遅れた場合）
meter.recordSent('a'.repeat(1000))
meter.recordReceived(new ArrayBuffer(10000))
const averaged = meter.sample(5000)
check('2秒間隔は平均化', averaged?.upBytesPerSec === 500 && averaged?.downBytesPerSec === 5000, JSON.stringify(averaged))

// 表示整形
check('0は0 B/s', formatBytesPerSec(0) === '0 B/s')
check('B/s表示', formatBytesPerSec(512) === '512 B/s')
check('KB/s表示（小さい値は小数1桁）', formatBytesPerSec(1536) === '1.5 KB/s')
check('KB/s表示（大きい値は整数）', formatBytesPerSec(85 * 1024) === '85 KB/s')
check('MB/s表示', formatBytesPerSec(1.25 * 1024 * 1024) === '1.25 MB/s')
check('不正値は0 B/s', formatBytesPerSec(Number.NaN) === '0 B/s')

if (failures > 0) {
  console.error(`${failures} 件失敗`)
  process.exit(1)
}
console.log('すべて合格')
