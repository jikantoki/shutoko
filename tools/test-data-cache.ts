import assert from 'node:assert/strict'
import { loadJsonCached, releaseJsonCache } from '../apps/client/src/game/world/dataCache.ts'

const original = globalThis.fetch
const url = '/synthetic.json'
try {
  let calls = 0
  globalThis.fetch = async () => {
    if (++calls === 1) throw new Error('transient')
    return Response.json({ id: calls })
  }
  const failed = loadJsonCached(url)
  assert.equal(loadJsonCached(url), failed)
  assert.equal(await failed, null)
  const retry = loadJsonCached(url)
  assert.deepEqual(await retry, { id: 2 })
  assert.equal(loadJsonCached(url), retry)
  releaseJsonCache()
  const older = Promise.withResolvers<Response>()
  globalThis.fetch = () => older.promise
  const previous = loadJsonCached(url)
  releaseJsonCache()
  globalThis.fetch = async () => Response.json({ id: 3 })
  const current = loadJsonCached(url)
  older.reject(new Error('old request'))
  assert.equal(await previous, null)
  assert.equal(loadJsonCached(url), current)
  assert.deepEqual(await current, { id: 3 })
  console.log('cache coalescing, retry, stale rejection OK')
} finally {
  releaseJsonCache()
  globalThis.fetch = original
}
