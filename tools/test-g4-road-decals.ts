/**
 * G4 路面近距離デカール（ひび・パッチ・マンホール・排水桝・汚れ筋）の
 * ヘッドレス検証。配置の決定性、密度・被覆の上限、距離／画質／標示
 * ゲート、濡れ・水たまりとの相互作用、シェーダー注入を GPU なしで確かめる。
 * 使い方: node tools/test-g4-road-decals.ts
 */
import * as THREE from 'three'
import {
  DECAL_CELL, DECAL_PROB_CAP, DECAL_QUALITY,
  decalDensityCapPerKm2, decalGate, decalMetalness, decalParamsForRoad,
  decalPlacement, decalRoughnessTarget, decalAlbedoMul, sampleRoadDecals,
  type DecalKind,
} from '../apps/client/src/game/world/asphalt/roadDecals.ts'
import { injectRoadShader } from '../apps/client/src/game/world/asphalt/asphaltShader.ts'
import {
  enhanceRoadMaterial, roadDecalQualityState,
  setAsphaltQuality, setRoadDecalQuality,
} from '../apps/client/src/game/world/asphalt/asphaltMaterial.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const KINDS: DecalKind[] = ['manhole', 'drain', 'crack', 'patch', 'dirt']
const res = decalParamsForRoad('residential')
const mw = decalParamsForRoad('motorway')
const mwTunnel = decalParamsForRoad('motorway', { tunnel: true })

// ---- 配置の決定性（ワールド座標セル。カメラ・タイルで泳がない） ----
{
  let same = true
  let varied = 0
  for (const kind of KINDS) {
    for (let i = -40; i < 40; i++) {
      const a = decalPlacement(kind, i, i * 3 + 1, res, 2)
      const b = decalPlacement(kind, i, i * 3 + 1, res, 2)
      if (JSON.stringify(a) !== JSON.stringify(b)) same = false
      const c = decalPlacement(kind, i + 1, i * 3 + 1, res, 2)
      if (a.cx !== c.cx || a.variant !== c.variant) varied++
    }
  }
  check('配置は決定的（同じセルでは常に同じ）', same)
  check('隣セルでは配置が変わる（一様な繰り返しでない）', varied > 300, `${varied}/400`)

  // 形状がセル内に収まる（境界で切れない）: 中心±最大半径がセル内
  const maxRadius: Record<DecalKind, number> = {
    manhole: 0.42, drain: 0.44, crack: 3.8, patch: 2.9, dirt: 4.4,
  }
  let inside = true
  for (const kind of KINDS) {
    const size = DECAL_CELL[kind].sizeM
    for (let i = -30; i < 30; i++) for (let j = -30; j < 30; j++) {
      const p = decalPlacement(kind, i, j, res, 3)
      if (p.cx - maxRadius[kind] < i * size - 0.01 || p.cx + maxRadius[kind] > (i + 1) * size + 0.01
        || p.cz - maxRadius[kind] < j * size - 0.01 || p.cz + maxRadius[kind] > (j + 1) * size + 0.01) inside = false
    }
  }
  check('形状はセル内に収まる（境界で切れない）', inside)

  // サンプルも決定的
  const s1 = sampleRoadDecals(123.4, -56.7, { params: res, level: 2, wet: 0.6, puddle: 0.4 })
  const s2 = sampleRoadDecals(123.4, -56.7, { params: res, level: 2, wet: 0.6, puddle: 0.4 })
  check('サンプルは決定的', JSON.stringify(s1) === JSON.stringify(s2))
}

// ---- 密度（出現率が確率どおりで、キャップを超えない） ----
{
  for (const kind of KINDS) {
    let present = 0
    const N = 220
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (decalPlacement(kind, i - 110, j - 110, res, 2).present) present++
    }
    const rate = present / (N * N)
    check(`${kind} の出現率が設定確率どおり`, Math.abs(rate - res[kind]) < 0.03,
      `${rate.toFixed(3)} vs ${res[kind]}`)
    check(`${kind} の密度がキャップ以下`,
      decalDensityCapPerKm2(kind, res, 3)
        <= (DECAL_PROB_CAP / (DECAL_CELL[kind].sizeM ** 2)) * 1_000_000 + 1,
      `${Math.round(decalDensityCapPerKm2(kind, res, 3))}/km2`)
  }
  // 蓋・桝は画質で増減しない（中でも同じ場所に同じ蓋）
  let coversSame = true
  for (let i = -50; i < 50; i++) for (let j = -50; j < 50; j++) {
    for (const kind of ['manhole', 'drain'] as const) {
      if (decalPlacement(kind, i, j, res, 1).present !== decalPlacement(kind, i, j, res, 3).present) coversSame = false
    }
  }
  check('マンホール・排水桝は中〜最高で同じ配置', coversSame)
  // ひび等は中では間引かれる
  let mid = 0, high = 0
  for (let i = 0; i < 160; i++) for (let j = 0; j < 160; j++) {
    if (decalPlacement('crack', i, j, res, 1).present) mid++
    if (decalPlacement('crack', i, j, res, 2).present) high++
  }
  check('ひびは中画質で間引かれる', mid < high * 0.9, `${mid} < ${high}`)
}

// ---- 道路種別の差（蓋・桝は下道中心、高速は少ない） ----
{
  check('マンホールは住宅街 >> 首都高', res.manhole > mw.manhole * 8,
    `${res.manhole} vs ${mw.manhole}`)
  check('排水桝は住宅街 >> 首都高', res.drain > mw.drain * 6, `${res.drain} vs ${mw.drain}`)
  check('ひび・汚れは住宅街 > 首都高', res.crack > mw.crack && res.dirt > mw.dirt)
  check('トンネルは蓋が少なく汚れが多い',
    mwTunnel.manhole < mw.manhole && mwTunnel.dirt > mw.dirt)
}

// ---- 被覆率（面として多すぎず、少なすぎない） ----
{
  const coverage = (params: typeof res) => {
    const sum = { manhole: 0, drain: 0, crack: 0, patch: 0, dirt: 0, combined: 0 }
    let n = 0
    for (let x = 0; x < 180; x += 0.3) for (let z = 0; z < 180; z += 0.3) {
      const s = sampleRoadDecals(x, z, { params, level: 2, distanceM: 10 })
      sum.manhole += s.manhole; sum.drain += s.drain; sum.crack += s.crack
      sum.patch += s.patch; sum.dirt += s.dirt; sum.combined += s.combined
      n++
    }
    return Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / n])) as typeof sum
  }
  const cr = coverage(res)
  const cm = coverage(mw)
  console.log('  被覆率 住宅街', Object.fromEntries(Object.entries(cr).map(([k, v]) => [k, +v.toFixed(4)])))
  console.log('  被覆率 首都高', Object.fromEntries(Object.entries(cm).map(([k, v]) => [k, +v.toFixed(4)])))
  check('住宅街の合計被覆は控えめ（路面を覆い尽くさない）',
    cr.combined > 0.03 && cr.combined < 0.4, cr.combined.toFixed(3))
  check('マンホール被覆は住宅街 >> 首都高', cr.manhole > cm.manhole * 5,
    `${cr.manhole.toFixed(4)} vs ${cm.manhole.toFixed(4)}`)
  check('排水桝被覆は住宅街 >> 首都高', cr.drain > cm.drain * 4)
  check('パッチ・汚れ・ひびが実際に現れる',
    cr.patch > 0.005 && cr.dirt > 0.005 && cr.crack > 0.0005,
    `patch=${cr.patch.toFixed(3)} dirt=${cr.dirt.toFixed(4)} crack=${cr.crack.toFixed(4)}`)
  check('首都高でもパッチ・汚れは現れる（蓋だけが稀）',
    cm.patch > 0.003 && cm.dirt > 0.003 && cm.manhole < 0.001)
}

// ---- 距離・画質・標示ゲート ----
{
  check('低画質では無効', decalGate({ distanceM: 5, level: 0 }) === 0
    && sampleRoadDecals(10, 10, { params: res, level: 0 }).combined === 0)
  check('中画質は近距離で効く', decalGate({ distanceM: 20, level: 1 }) > 0.8)
  check('中画質は95mで消える（近距離だけ）', decalGate({ distanceM: 95, level: 1 }) === 0)
  check('高画質は中より遠くまで出る',
    decalGate({ distanceM: 110, level: 2 }) > 0 && decalGate({ distanceM: 110, level: 1 }) === 0)
  check('最高でも190mで消える', decalGate({ distanceM: 190, level: 3 }) === 0)
  let mono = true, prev = Infinity
  for (let d = 0; d <= 200; d += 5) {
    const g = decalGate({ distanceM: d, level: 2 })
    if (g > prev + 1e-9) mono = false
    prev = g
  }
  check('距離フェードは単調（ポップインしない）', mono)
  check('標示の上では強く抑える（白線が読める）',
    decalGate({ distanceM: 10, level: 2, marking: 1 })
      < decalGate({ distanceM: 10, level: 2, marking: 0 }) * 0.15)
  check('画質表は中以上だけ有効',
    !DECAL_QUALITY[0].enabled && DECAL_QUALITY[1].enabled
    && DECAL_QUALITY[2].fadeEndM > DECAL_QUALITY[1].fadeEndM
    && DECAL_QUALITY[3].fadeEndM > DECAL_QUALITY[2].fadeEndM)
}

// ---- 濡れ・水たまりとの相互作用 ----
{
  check('蓋は濡れると粗さが下がって少し映る（鏡にはしない）',
    decalRoughnessTarget('manhole', 1) < decalRoughnessTarget('manhole', 0) - 0.2
    && decalRoughnessTarget('manhole', 1) >= 0.18,
    `${decalRoughnessTarget('manhole', 0)} -> ${decalRoughnessTarget('manhole', 1)}`)
  check('蓋・桝は金属、ひび・汚れは非金属',
    decalMetalness('manhole', 1) > decalMetalness('manhole', 0)
    && decalMetalness('drain', 0) > 0.3
    && decalMetalness('crack', 1) === 0 && decalMetalness('dirt', 1) === 0)
  check('ひび・汚れは濡れると暗くなる',
    decalAlbedoMul('crack', 1) < decalAlbedoMul('crack', 0)
    && decalAlbedoMul('dirt', 1) < decalAlbedoMul('dirt', 0))
  check('新しいパッチは古いパッチより黒く滑らか',
    decalAlbedoMul('patch', 0, 1) < decalAlbedoMul('patch', 0, 0)
    && decalRoughnessTarget('patch', 0, 1) < decalRoughnessTarget('patch', 0, 0))
  check('汚れ・ひびは乾くと粗い（アスファルトより粗い側）',
    decalRoughnessTarget('dirt', 0) > 0.9 && decalRoughnessTarget('crack', 0) > 0.9)

  // 蓋の中心を探して、水たまり・濡れの効きを実サンプルで見る
  let found: { x: number; z: number } | null = null
  for (let i = 0; i < 60 && !found; i++) for (let j = 0; j < 60 && !found; j++) {
    const p = decalPlacement('manhole', i, j, res, 2)
    if (p.present) found = { x: p.cx, z: p.cz }
  }
  check('検証用の蓋が見つかる', found !== null)
  if (found) {
    const dry = sampleRoadDecals(found.x, found.z, { params: res, level: 2, wet: 0 })
    const wet = sampleRoadDecals(found.x, found.z, { params: res, level: 2, wet: 1 })
    const puddle = sampleRoadDecals(found.x, found.z, { params: res, level: 2, wet: 1, puddle: 1 })
    check('蓋の中心ではマンホールマスクが立つ', dry.manhole > 0.8, dry.manhole.toFixed(2))
    check('濡れた蓋は粗さが下がり金属度が上がる',
      (wet.roughnessTarget ?? 1) < (dry.roughnessTarget ?? 0)
      && wet.metalness > dry.metalness && dry.metalness > 0.3,
      `rough ${dry.roughnessTarget?.toFixed(2)}->${wet.roughnessTarget?.toFixed(2)} metal ${dry.metalness.toFixed(2)}->${wet.metalness.toFixed(2)}`)
    check('水たまりの下ではさらに滑らか（ただし蓋は水面より少し粗い）',
      (puddle.roughnessTarget ?? 1) < (wet.roughnessTarget ?? 0)
      && (puddle.roughnessTarget ?? 0) > 0.09,
      puddle.roughnessTarget?.toFixed(3))
    check('濡れた蓋は暗くなる', wet.albedoMul[0] < dry.albedoMul[0])
  }
}

// ---- シェーダー注入・マテリアル接続 ----
{
  const lib = THREE.ShaderLib.standard
  const injected = injectRoadShader(lib.vertexShader, lib.fragmentShader)
  check('路面シェーダーへ注入できる（金属度アンカー含む）', injected.ok,
    injected.missing.join(','))
  check('デカールのハッシュ・距離フェード・標示抑制が入っている',
    injected.fragmentShader.includes('decHash')
    && injected.fragmentShader.includes('uDecalQuality')
    && injected.fragmentShader.includes('aspMarking')
    && injected.fragmentShader.includes('metalnessFactor = mix(metalnessFactor'))
  check('追加のテクスチャ取得はない（手続き生成のみ）',
    (injected.fragmentShader.match(/texture2D\(uAsphaltDetail/g) ?? []).length <= 2)

  const road = new THREE.MeshStandardMaterial({ roughness: 1 })
  enhanceRoadMaterial(road, { kind: 'residential', widthM: 6, lanes: 2 })
  const rs = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} as Record<string, { value: unknown }> }
  road.onBeforeCompile(rs as never, null as never)
  check('デカールユニフォームが揃う',
    ['uDecalQuality', 'uDecalParams', 'uDecalParams2'].every((k) => k in rs.uniforms))
  const params = rs.uniforms.uDecalParams.value as THREE.Vector4
  check('住宅街マテリアルは蓋・桝の確率が高い', params.x > 0.4 && params.y > 0.4,
    `${params.x},${params.y}`)

  const marking = new THREE.MeshStandardMaterial({ roughness: 0.85 })
  enhanceRoadMaterial(marking, { markingOnly: true, autoWet: false })
  const ms = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} as Record<string, { value: unknown }> }
  marking.onBeforeCompile(ms as never, null as never)
  const markingParams2 = ms.uniforms.uDecalParams2.value as THREE.Vector4
  check('標示専用マテリアルではデカール無効', markingParams2.y === 0)

  const motorway = new THREE.MeshStandardMaterial({ roughness: 1 })
  enhanceRoadMaterial(motorway, { kind: 'motorway', widthM: 11, lanes: 3 })
  const ws = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} as Record<string, { value: unknown }> }
  motorway.onBeforeCompile(ws as never, null as never)
  const mwParams = ws.uniforms.uDecalParams.value as THREE.Vector4
  check('首都高マテリアルは蓋・桝が稀', mwParams.x < 0.1 && mwParams.y < 0.1)

  // 画質API: 既定は中、低画質で停止し、戻すと元の段階へ
  setRoadDecalQuality(2)
  check('高画質へ上げられる', roadDecalQualityState().effective === 2)
  setAsphaltQuality(true)
  check('低画質ではデカール停止', roadDecalQualityState().effective === 0)
  setAsphaltQuality(false)
  check('低画質を解除すると元の段階へ戻る', roadDecalQualityState().effective === 2)
  setRoadDecalQuality(1)
}

if (failures > 0) {
  console.error(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
