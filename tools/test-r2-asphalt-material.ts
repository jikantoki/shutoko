/**
 * アスファルト質感の three.js 接続検証（GPUなし）。
 * 実際の ShaderLib 文字列へ onBeforeCompile 注入が効くこと、
 * ユニフォームが揃うこと、二重適用されないことを確かめる。
 * 使い方: node tools/test-r2-asphalt-material.ts
 */
import * as THREE from 'three'
import {
  asphaltDetailTexture, asphaltEnvironmentState, enhancePoolMaterial, enhanceRoadMaterial,
  setAsphaltEnvironment, setAsphaltHeadlight, setAsphaltQuality,
} from '../apps/client/src/game/world/asphalt/asphaltMaterial.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

type FakeShader = {
  vertexShader: string
  fragmentShader: string
  uniforms: Record<string, { value: unknown }>
}
const fakeFrom = (lib: { vertexShader: string; fragmentShader: string }): FakeShader => ({
  vertexShader: lib.vertexShader,
  fragmentShader: lib.fragmentShader,
  uniforms: {},
})

// 路面マテリアル（MeshStandardMaterial = meshphysical シェーダー）
const road = new THREE.MeshStandardMaterial({ roughness: 1 })
enhanceRoadMaterial(road, { kind: 'motorway', widthM: 11, lanes: 3 })
const rs = fakeFrom(THREE.ShaderLib.standard)
road.onBeforeCompile(rs as never, null as never)
check('路面シェーダーへ注入できる', rs.fragmentShader.includes('uAsphaltDetail')
  && rs.fragmentShader.includes('aspPuddle'))
check('路面ユニフォームが揃う', ['uAsphaltDetail', 'uAsphaltWet', 'uAsphaltType', 'uAsphaltLane',
  'uAsphaltHeadIntensity'].every((k) => k in rs.uniforms))
check('プログラムキャッシュキーが固定', road.customProgramCacheKey() === 'r2-asphalt-road-v1')

// 二重適用しても注入は1回だけ
enhanceRoadMaterial(road, { kind: 'residential' })
const rs2 = fakeFrom(THREE.ShaderLib.standard)
road.onBeforeCompile(rs2 as never, null as never)
check('二重適用されない', (rs2.fragmentShader.match(/aspPerturbNormal\(vec3/g) ?? []).length === 1)

// 標示マテリアルと交差点床（mapなし）でも注入できる
const marking = new THREE.MeshStandardMaterial({ color: 0xe8e8e0, roughness: 0.85 })
enhanceRoadMaterial(marking, { markingOnly: true, autoWet: false })
const ms = fakeFrom(THREE.ShaderLib.standard)
marking.onBeforeCompile(ms as never, null as never)
check('標示マテリアルへ注入できる', ms.fragmentShader.includes('aspMarking'))

// 街灯プール（MeshBasicMaterial）
const pool = new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending })
enhancePoolMaterial(pool)
const ps = fakeFrom(THREE.ShaderLib.basic)
pool.onBeforeCompile(ps as never, null as never)
check('プールシェーダーへ注入できる', ps.fragmentShader.includes('uPoolHeight')
  && ps.fragmentShader.includes('cosInc'))
const tunnelPool = new THREE.MeshBasicMaterial({ transparent: true })
enhancePoolMaterial(tunnelPool, { tunnel: true })
const ts = fakeFrom(THREE.ShaderLib.basic)
tunnelPool.onBeforeCompile(ts as never, null as never)
check('トンネルプールは白色寄り', (ts.uniforms.uPoolWhiten.value as number) > 0.5
  && (ps.uniforms.uPoolWhiten.value as number) < 0.3)

// 詳細テクスチャは1枚共有・繰り返し・ミップあり
const tex = asphaltDetailTexture()
check('詳細テクスチャは共有される', tex === asphaltDetailTexture()
  && tex.wrapS === THREE.RepeatWrapping && tex.generateMipmaps)

// 接続API
setAsphaltEnvironment({ wet: 0.8, raining: 0.5, night: 1, shelter: 0.2 })
setAsphaltHeadlight({ position: { x: 0, y: 0.6, z: 0 }, direction: { x: 2, y: 0, z: 0 }, intensity: 1 })
setAsphaltQuality(true)
const st = asphaltEnvironmentState()
check('接続APIが共有ユニフォームへ反映される', st.wet === 0.8 && st.raining === 0.5
  && st.headlightIntensity === 1 && st.detailLevel === 0)
setAsphaltQuality(false)
setAsphaltHeadlight({ position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, intensity: 0 })

if (failures > 0) {
  console.error(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
