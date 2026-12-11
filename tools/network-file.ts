/** network.bin / network.json のどちらでも読めるようにする（生成ツール共通）。 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { NetworkData } from '../packages/shared/src/network.ts'
import { decodeNetwork } from '../packages/shared/src/networkCodec.ts'

export function readNetworkFile(path: string): NetworkData {
  let file = path
  if (existsSync(path) && statSync(path).isDirectory()) {
    file = existsSync(join(path, 'network.bin')) ? join(path, 'network.bin') : join(path, 'network.json')
  } else if (path.endsWith('network.json') && !existsSync(path)) {
    const bin = path.replace(/network\.json$/, 'network.bin')
    if (existsSync(bin)) file = bin
  }
  if (file.endsWith('.bin')) {
    const buf = readFileSync(file)
    return decodeNetwork(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  }
  return JSON.parse(readFileSync(file, 'utf8')) as NetworkData
}
