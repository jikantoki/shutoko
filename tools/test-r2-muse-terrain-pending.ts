/**
 * Muse 07担当（地形・水面・鉄道・環境）の残作業カウンタと重複処理の検証。
 *
 * - 水面: 構築キューが予算を超えて残った状態で移動しても pending が
 *   漏れず、戻れば全タイルが構築される。取得失敗は再試行できる。
 * - 地形: pendingWork が取得中の詳細タイルも数える。範囲走査の
 *   update でも生成・表示・破棄が従来どおり。sample の直近タイル
 *   キャッシュがタイル境界でも sampleTiledCm と一致する。
 * - 鉄道: 地面標高は区間の点ごとに1回だけ引く。dispose で空になる。
 * - 環境: pendingWork が水面タイルの取得・構築待ちも数える。
 * - シェーダー: GLSL 予約語を識別子に使っていない、uniform 宣言と
 *   渡す値が一致する、水面の差し替え先チャンクが three に存在する。
 *   （実コンパイルは headless Chromium / SwiftShader で別途確認済み。
 *   手順と結果は docs/r2-muse-terrain.md）
 *
 * 使い方: node --experimental-transform-types tools/test-r2-muse-terrain-pending.ts
 */
import { readFileSync } from 'node:fs'

// canvas スタブ（textures.ts の手続き生成と環境マップを通すため）
const ctxStub: any = new Proxy({}, {
  get: (_t, p) => {
    if (p === 'createLinearGradient' || p === 'createRadialGradient') {
      return () => ({ addColorStop() {} })
    }
    if (p === 'createImageData' || p === 'getImageData') {
      return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h })
    }
    if (p === 'measureText') return () => ({ width: 10 })
    return () => undefined
  },
  set: () => true,
})
;(globalThis as any).document = {
  createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => ctxStub }),
}

let fail = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) fail++
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const THREE = await import('three')
const { parseHeightmapBin, sampleTiledCm, terrainTileKey } =
  await import('../apps/client/src/game/world/terrainData.ts')
const { loadWaterTile } = await import('../apps/client/src/game/world/waterData.ts')
const { Water } = await import('../apps/client/src/game/world/Water.ts')
const { Terrain } = await import('../apps/client/src/game/world/Terrain.ts')
const { Railway } = await import('../apps/client/src/game/world/Railway.ts')
const { LandUse } = await import('../apps/client/src/game/world/LandUse.ts')
const { Environment } = await import('../apps/client/src/game/world/Environment.ts')

const sky: any = {
  sunDir: new THREE.Vector3(0, 1, 0), moonDir: new THREE.Vector3(0, 1, 0),
  zenith: new THREE.Color(), horizon: new THREE.Color(), sunDisc: new THREE.Color(),
  fog: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(),
  hemiIntensity: 1, lightColor: new THREE.Color(), lightIntensity: 1,
  lightDir: new THREE.Vector3(0, 1, 0),
  day: 1, night: 0, sunset: 0, twilight: 0, cloud: 0, rain: 0, moon: 0,
}

// ---- heightmap.bin: 偶数ヘッダはコピーなし、奇数ヘッダも正しく読める ----
for (const pad of [0, 1, 2, 3]) {
  const meta = JSON.stringify({ cols: 4, rows: 2, pad: 'x'.repeat(pad) })
  const head = new TextEncoder().encode(meta + '\n')
  const body = new Int16Array([1, -2, 300, 4000, 5, 6, 7, 8])
  const buf = new ArrayBuffer(head.length + body.byteLength)
  new Uint8Array(buf).set(head)
  new Uint8Array(buf).set(new Uint8Array(body.buffer), head.length)
  const parsed = parseHeightmapBin(buf)
  check(`heightmap.bin pad=${pad} 値が一致`, [...parsed.cm].join() === [...body].join())
  check(
    `heightmap.bin pad=${pad} コピー有無`,
    head.length % 2 === 0 ? parsed.cm.buffer === buf : parsed.cm.buffer !== buf,
    `header=${head.length}`,
  )
}

// ---- waterData: 失敗は再試行でき、同時呼び出しは共有される ----
{
  let fetches = 0
  let failing = true
  ;(globalThis as any).fetch = async () => {
    fetches++
    if (failing) return { ok: false, status: 500, json: async () => null }
    return { ok: true, status: 200, json: async () => ({ polygons: [] }) }
  }
  check('水面タイル取得失敗は null', (await loadWaterTile('http://t/w', '0_0')) === null)
  failing = false
  check('水面タイルは失敗後に再試行できる', (await loadWaterTile('http://t/w', '0_0')) !== null)
  fetches = 0
  await Promise.all([loadWaterTile('http://t/w', '1_0'), loadWaterTile('http://t/w', '1_0')])
  check('水面タイル同時呼び出しは1回だけ取得', fetches === 1, `fetches=${fetches}`)
}

// ---- Water: 構築待ちのまま移動しても pending が漏れない ----
{
  const keys: string[] = []
  for (let i = 0; i < 40; i++) keys.push(`${i}_0`)
  keys.push('100_0')
  const outer: number[] = []
  for (let i = 0; i < 2000; i++) {
    const a = (i / 2000) * Math.PI * 2
    outer.push(Math.cos(a) * 900, Math.sin(a) * 900)
  }
  const poly = { polygons: [{ outer, holes: [], y: 0.1 }] }
  ;(globalThis as any).fetch = async (url: string) => {
    if (url.endsWith('manifest.json')) {
      return { ok: true, json: async () => ({ version: 1, cell: 2000, tiles: keys }) }
    }
    if (url.includes('/tiles/')) return { ok: true, json: async () => poly }
    return { ok: false, status: 404, json: async () => null }
  }
  const water: any = await Water.load('http://t/water')
  check('Water.pendingWork が最初は0', water.pendingWork === 0)
  water.update(0, sky, new THREE.Vector3(40000, 0, 0), 2600)
  check('Water.pendingWork が取得中を数える', water.pendingWork > 0, `${water.pendingWork}`)
  await sleep(30)
  water.update(0, sky, new THREE.Vector3(40000, 0, 0), 2600) // 予算内で一部構築
  water.update(0, sky, new THREE.Vector3(201000, 0, 0), 2600) // 構築待ちのまま遠くへ
  await sleep(30)
  water.update(0, sky, new THREE.Vector3(201000, 0, 0), 2600)
  check('移動後に pending が漏れない', water.pending.size === 0, [...water.pending].join())
  for (let i = 0; i < 40; i++) {
    water.update(0, sky, new THREE.Vector3(40000, 0, 0), 2600)
    await sleep(5)
  }
  check(
    '戻れば近傍の水面タイルが全部構築される',
    water.tiles.size === 7 && water.pendingWork === 0,
    `tiles=${[...water.tiles.keys()].sort().join()} pendingWork=${water.pendingWork}`,
  )
  water.dispose()
  check('Water.dispose で空になる', water.tiles.size === 0 && water.pendingWork === 0)
  water.update(0, sky, new THREE.Vector3(40000, 0, 0), 2600)
  check('Water.dispose 後の update は何もしない', water.tiles.size === 0)
}

// ---- Water: 取得失敗タイルはバックオフ後に再試行される ----
{
  let failing = true
  ;(globalThis as any).fetch = async (url: string) => {
    if (url.endsWith('manifest.json')) {
      return { ok: true, json: async () => ({ version: 1, cell: 2000, tiles: ['0_0'] }) }
    }
    if (failing) return { ok: false, status: 500, json: async () => null }
    return {
      ok: true,
      json: async () => ({ polygons: [{ outer: [0, 0, 100, 0, 100, 100, 0, 100], holes: [], y: 0.1 }] }),
    }
  }
  const water: any = await Water.load('http://t/water-fail')
  water.update(0, sky, new THREE.Vector3(0, 0, 0), 2600)
  await sleep(20)
  check('失敗直後はタイルなし・pending なし', water.tiles.size === 0 && water.pendingWork === 0)
  failing = false
  water.update(0, sky, new THREE.Vector3(0, 0, 0), 2600)
  await sleep(20)
  check('バックオフ中は再取得しない', water.tiles.size === 0)
  // 再試行時刻を過去にして次回 update で洗い直させる
  for (const k of water.failedTiles.keys()) water.failedTiles.set(k, 0)
  water.update(0, sky, new THREE.Vector3(0, 0, 0), 2600)
  await sleep(20)
  water.update(0, sky, new THREE.Vector3(0, 0, 0), 2600)
  check('バックオフ後は再試行して構築される', water.tiles.size === 1)
  water.dispose()
}

// ---- Terrain: pendingWork・範囲走査・sample キャッシュ ----
{
  const manifest = {
    originX: -65000, originZ: -42000, spacing: 20, cols: 6511, rows: 4217,
    version: 1, tileCells: 250, tileCols: 27, tileRows: 17,
    coarse: { file: 'coarse.bin', spacing: 80, cols: 1628, rows: 1055 },
    coarseFactor: 4, minCm: -200, maxCm: 32000,
  }
  const binOf = (meta: any, n: number, fill: number) => {
    const head = new TextEncoder().encode(JSON.stringify(meta) + '\n')
    const buf = new ArrayBuffer(head.length + n * 2)
    new Uint8Array(buf).set(head)
    new Uint8Array(buf).set(new Uint8Array(new Int16Array(n).fill(fill).buffer), head.length)
    return buf
  }
  let detailDelay = 0
  ;(globalThis as any).fetch = async (url: string) => {
    if (url.endsWith('manifest.json')) return { ok: true, json: async () => manifest }
    if (url.endsWith('coarse.bin')) {
      return { ok: true, arrayBuffer: async () => binOf({ cols: 1628, rows: 1055 }, 1628 * 1055, 500) }
    }
    const m = url.match(/tile_(\d+)_(\d+)\.bin/)
    if (m) {
      if (detailDelay) await sleep(detailDelay)
      const tx = +m[1], tz = +m[2]
      return {
        ok: true,
        arrayBuffer: async () =>
          binOf({ tx, tz, ix0: tx * 250, iz0: tz * 250, cols: 251, rows: 251 }, 251 * 251 * 2, 600),
      }
    }
    return { ok: false, status: 404 }
  }
  const terrain: any = await Terrain.load('http://t/terrain', { x: 0, z: 0 })
  check('Terrain がタイル形式で読める', terrain !== null)
  for (let i = 0; i < 30; i++) terrain.update(0, 0, 3200)
  check('Terrain 落ち着けば pendingWork=0', terrain.pendingWork === 0, `${terrain.pendingWork}`)
  const builtAtOrigin = terrain.retainedTileCount
  check('Terrain 近傍メッシュが生成される', builtAtOrigin > 40, `${builtAtOrigin}`)
  // sample キャッシュ: 境界を含むランダム点で sampleTiledCm と一致
  let seed = 7
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
  let mismatch = 0
  for (let i = 0; i < 20000; i++) {
    const x = -8000 + rand() * 16000
    const z = -8000 + rand() * 16000
    const a = terrain.sample(x, z)
    const b = sampleTiledCm(manifest as any, terrain.coarseCm, terrain.dataTiles, x, z)
    if (a !== b) mismatch++
  }
  check('Terrain.sample が境界でも従来計算と一致', mismatch === 0, `mismatch=${mismatch}`)
  check('詳細タイル内は詳細値・外は粗い値', terrain.sample(0, 0) === 6 && terrain.sample(30000, 0) === 5)
  // ジャンプ直後: 詳細タイル取得中も pendingWork に数える
  detailDelay = 60
  terrain.update(40000, 20000, 3200)
  const during = terrain.pendingWork
  check('ジャンプ直後の pendingWork が取得中を含む', during > terrain.pendingWorkCount,
    `pendingWork=${during} meshWant=${terrain.pendingWorkCount}`)
  await sleep(120)
  detailDelay = 0
  for (let i = 0; i < 30; i++) terrain.update(40000, 20000, 3200)
  check('ジャンプ先でも落ち着けば pendingWork=0', terrain.pendingWork === 0, `${terrain.pendingWork}`)
  check('遠くの旧メッシュは破棄される', terrain.retainedTileCount === builtAtOrigin,
    `${terrain.retainedTileCount} vs ${builtAtOrigin}`)
  const u1 = terrain.uniforms()
  check('Terrain.uniforms は同じオブジェクトを返す', u1 === terrain.uniforms())
  terrain.dispose()
  check('Terrain.dispose で空になる', terrain.retainedTileCount === 0 && terrain.pendingWork === 0)
}

// ---- Railway: 地面標高の重複引きなし・dispose ----
{
  let sampleCalls = 0
  const fakeTerrain: any = { sample: () => { sampleCalls++; return 0 } }
  const pts: number[] = []
  for (let i = 0; i < 2000; i++) pts.push(i * 10, -8, 0) // 掘割（橋脚なし）
  ;(globalThis as any).fetch = async () => ({
    ok: true, json: async () => ({ segments: [{ k: 0, g: 1067, f: 4, pts }] }),
  })
  const rail: any = new Railway('http://t/rail.json', fakeTerrain, null, false)
  check('Railway 読み込み中は pendingWork=1', rail.pendingWork === 1)
  while (rail.pendingWork > 0) await sleep(5)
  // 点2000個ぶん＋橋脚候補（28m間隔で約714回、地面より低いので不採用）のみ
  check('Railway 地面標高は点ごとに1回だけ', sampleCalls <= 2000 + 720, `sampleCalls=${sampleCalls}`)
  check('Railway タイルが構築される', rail.retainedTileCount === 20, `${rail.retainedTileCount}`)
  rail.update(0, 0, 3200)
  rail.dispose()
  check('Railway.dispose で空になる', rail.retainedTileCount === 0 && rail.pendingWork === 0)
  // 取得失敗でも pendingWork は 0 に戻り、部品が残らない
  ;(globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => null })
  const rail2: any = new Railway('http://t/rail-missing.json', fakeTerrain, null, false)
  while (rail2.pendingWork > 0) await sleep(5)
  check('Railway 取得失敗でも pendingWork=0', rail2.pendingWork === 0 && rail2.retainedTileCount === 0)
}

// ---- LandUse: ヤード構築の結果が決定的・dispose ----
{
  const polys: any[] = []
  for (let i = 0; i < 10; i++) {
    const cx = i * 3000, cz = 0
    const pts: number[] = []
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * Math.PI * 2
      pts.push(cx + Math.cos(a) * 600, cz + Math.sin(a) * 600)
    }
    polys.push({ k: 2, pts })
  }
  ;(globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ polygons: polys }) })
  const lu: any = await LandUse.load('http://t/landuse.json', null)
  let inst = 0
  lu.group.traverse((o: any) => { if (o.isInstancedMesh) inst += o.count })
  check('LandUse ヤードが配置される', inst > 0, `instances=${inst}`)
  lu.dispose()
  check('LandUse.dispose で空になる', lu.group.children.length === 0)
}

// ---- Environment: pendingWork が水面タイル分も数える ----
{
  let releaseTiles: () => void = () => {}
  const gate = new Promise<void>((r) => { releaseTiles = r })
  ;(globalThis as any).fetch = async (url: string) => {
    if (url.endsWith('manifest.json')) {
      return { ok: true, json: async () => ({ version: 1, cell: 2000, tiles: ['0_0'] }) }
    }
    if (url.includes('/tiles/')) {
      await gate
      return {
        ok: true,
        json: async () => ({ polygons: [{ outer: [0, 0, 100, 0, 100, 100, 0, 100], holes: [], y: 0.1 }] }),
      }
    }
    return { ok: false, status: 404, json: async () => null }
  }
  const scene = new THREE.Scene()
  const env: any = new Environment(scene, {} as any, 'http://t/env-water', null, '')
  check('Environment 読み込み中は pendingWork>0', env.pendingWork > 0, `${env.pendingWork}`)
  await sleep(20) // Water 本体は読めたがタイル取得はゲート待ち
  env.update(new THREE.PerspectiveCamera(), 0, 2600, sky, new THREE.Vector3(0, 0, 0))
  check('Environment が水面タイル取得中も数える', env.pendingWork > 0, `${env.pendingWork}`)
  releaseTiles()
  await sleep(20)
  env.update(new THREE.PerspectiveCamera(), 0.1, 2600, sky, new THREE.Vector3(0, 0, 0))
  check('Environment 水面が揃えば pendingWork=0', env.pendingWork === 0, `${env.pendingWork}`)
  env.dispose()
  check('Environment.dispose 後も pendingWork=0', env.pendingWork === 0)
}

// ---- シェーダー静的検査 ----
{
  const world = new URL('../apps/client/src/game/world/', import.meta.url).pathname
  const envSrc = readFileSync(`${world}Environment.ts`, 'utf8')
  const waterSrc = readFileSync(`${world}Water.ts`, 'utf8')
  const waterGlsl = readFileSync(`${world}water/waterGlsl.ts`, 'utf8')
  const terrainSrc = readFileSync(`${world}Terrain.ts`, 'utf8')
  const glslBlocks = (src: string) =>
    [...src.matchAll(/\/\* glsl \*\/ `([\s\S]*?)`/g)].map((m) => m[1])
  const allGlsl = [...glslBlocks(envSrc), ...glslBlocks(waterGlsl), ...glslBlocks(terrainSrc)]
  check('GLSL ブロックが見つかる', allGlsl.length >= 6, `${allGlsl.length}`)
  // GLSL ES 3.0 の予約語を識別子に使わない（コメントは除く）
  const reserved = ['patch', 'sample', 'filter', 'common', 'partition', 'active', 'asm',
    'class', 'union', 'enum', 'typedef', 'template', 'this', 'goto', 'inline', 'noinline',
    'volatile', 'public', 'static', 'extern', 'external', 'interface', 'long', 'short',
    'half', 'fixed', 'unsigned', 'superp', 'input', 'output', 'hvec2', 'hvec3', 'hvec4',
    'fvec2', 'fvec3', 'fvec4', 'sampler3DRect', 'sizeof', 'cast', 'namespace', 'using']
  const stripComments = (s: string) => s.replace(/\/\/.*$/gm, '')
  const bad: string[] = []
  for (const block of allGlsl) {
    const code = stripComments(block)
    for (const word of reserved) {
      if (new RegExp(`\\b${word}\\b`).test(code)) bad.push(word)
    }
  }
  check('GLSL 予約語を識別子に使っていない', bad.length === 0, bad.join())
  // uniform 宣言と JS 側のキーが一致する（空・水面）
  const declared = (block: string) =>
    [...block.matchAll(/uniform\s+\w+\s+(\w+);/g)].map((m) => m[1]).sort()
  const skyFrag = glslBlocks(envSrc)[1]
  const skyUniformKeys = [...envSrc.matchAll(/^\s{8}(\w+): \{ value:/gm)].map((m) => m[1]).sort()
  check('空シェーダーの uniform が一致', declared(skyFrag).join() === skyUniformKeys.join(),
    `${declared(skyFrag)} vs ${skyUniformKeys}`)
  const { WATER_FRAGMENT_PARS: waterPars } = await import('../apps/client/src/game/world/water/waterGlsl.ts')
  const waterUniformKeys = [...waterSrc.matchAll(/^\s{4}(u\w+): \{ value:/gm)].map((m) => m[1]).sort()
  check('水面シェーダーの uniform が一致', declared(waterPars).join() === waterUniformKeys.join(),
    `${declared(waterPars)} vs ${waterUniformKeys}`)
  // 水面の onBeforeCompile 差し替え先が three の標準シェーダーに存在する
  const std = (THREE as any).ShaderLib.standard
  for (const chunk of ['common', 'worldpos_vertex', 'color_fragment',
    'roughnessmap_fragment', 'normal_fragment_maps', 'opaque_fragment']) {
    check(`差し替え先 #include <${chunk}> が存在`,
      std.vertexShader.includes(`#include <${chunk}>`) || std.fragmentShader.includes(`#include <${chunk}>`))
  }
  // 地形 GLSL の uniform と Terrain.uniforms() のキーが一致する
  const terrainGlsl = glslBlocks(terrainSrc)[0]
  check('地形 GLSL の uniform が一致',
    declared(terrainGlsl).join() === 'terrainBase,terrainMap,terrainOrigin,terrainScale,terrainSize',
    declared(terrainGlsl).join())
  void terrainTileKey
}

console.log(fail === 0 ? 'ALL OK' : `${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
