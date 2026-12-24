/**
 * アスファルト／路面照明（Muse 20）のヘッドレス検証。
 * 配光・色温度・濡れ状態・水たまり・ヘッドライト・詳細テクスチャ生成・
 * シェーダー注入の組み立てを、GPUなしで確かめる。
 * 使い方: node tools/test-r2-asphalt-core.ts
 */
import {
  detailStats, generateDetailData, headlightBeam, lampColor, lampKindForSection,
  poolExtent, poolIrradiance, puddleMask, roadTypeParams, wetState,
} from '../apps/client/src/game/world/asphalt/asphaltCore.ts'
import { injectPoolShader, injectRoadShader, shaderStats } from '../apps/client/src/game/world/asphalt/asphaltShader.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const finite = (v: number) => Number.isFinite(v)

// ---- 色温度 ----
const lps = lampColor('lps'), hps = lampColor('hps'), white = lampColor('whiteLed'), tunnel = lampColor('tunnel')
check('低圧ナトリウムは橙で青がほぼ無い', lps[0] > 0.9 && lps[2] < 0.1, lps.map((v) => v.toFixed(2)).join(','))
check('高圧ナトリウムは低圧より白い', hps[2] > lps[2] && hps[1] > lps[1])
check('白色LEDは青成分が十分ある', white[2] > 0.7, white.map((v) => v.toFixed(2)).join(','))
check('トンネル本線は白色寄り（山手トンネル）', tunnel[2] > 0.65 && tunnel[0] > 0.9)
check('区間ごとの灯具色は決定的', lampKindForSection({ motorway: true, tunnel: false }, 42)
  === lampKindForSection({ motorway: true, tunnel: false }, 42))
check('トンネル分合流だけナトリウム色', lampKindForSection({ motorway: true, tunnel: true, caution: true }, 1) === 'hps'
  && lampKindForSection({ motorway: true, tunnel: true }, 1) === 'tunnel')
{
  const kinds = new Set<string>()
  for (let i = 0; i < 200; i++) kinds.add(lampKindForSection({ motorway: true, tunnel: false }, i))
  check('首都高は橙と白が混在する（区間差）', kinds.size >= 3, [...kinds].join('/'))
}

// ---- 街灯の配光 ----
const shape = { heightM: 8.5, proBeam: 0.3, acrossScale: 0.8 }
const under = poolIrradiance(0, 0, shape)
check('灯具直下が明るい', under > 0.7, under.toFixed(3))
let mono = true, prev = Infinity
for (let d = 0; d <= 30; d += 2) {
  const v = poolIrradiance(d + 4.25, 0, shape) // プロビームの中心から前方へ
  if (v > prev + 1e-9) mono = false
  prev = v
}
check('配光は距離とともに単調に落ちる', mono)
check('街灯間（17.5m先）は直下より暗い', poolIrradiance(17.5, 0, shape) < under * 0.35,
  poolIrradiance(17.5, 0, shape).toFixed(3))
check('プロビームは前方へ偏る', poolIrradiance(8, 0, shape) > poolIrradiance(-8, 0, shape))
check('横方向は縦より早く落ちる（楕円）', poolIrradiance(1.4, 10, shape) < poolIrradiance(11.4, 0, shape))
check('遠方ではゼロ（壁の向こうへ漏らさない）', poolIrradiance(60, 0, shape) === 0 && poolIrradiance(0, 60, shape) === 0)
check('低い灯具は狭く濃い', poolIrradiance(12, 0, { heightM: 5, proBeam: 0.3, acrossScale: 0.8 })
  < poolIrradiance(12, 0, shape))
check('プール寸法は間隔と高さから決まる', poolExtent(8.5, 35).along >= 35 && poolExtent(8.5, 35).across > 15)

// ---- 濡れ状態 ----
const dry = wetState(0), damp = wetState(0.35, 0.6), rain = wetState(1, 1), after = wetState(0.7, 0, 0.6)
check('乾燥は鏡にならない', dry.film === 0 && dry.puddle === 0 && dry.roughnessScale === 1)
check('降り始めは水膜が先、水たまりは後', damp.film > 0.3 && damp.puddle < damp.film)
check('雨天は黒くなり粗さが下がる', rain.darkening < 0.62 && rain.roughnessScale < 0.35)
check('骨材頂部の粗さ下限が残る（全面鏡にしない）', rain.roughnessScale > 0.2)
check('波紋は降っている間だけ', rain.ripple > 0.5 && after.ripple === 0 && dry.ripple === 0)
check('雨上がりは水たまりが残る', after.puddle > 0.3 && after.film < rain.film)
let wetMono = true, prevDark = 2
for (let w = 0; w <= 1.001; w += 0.1) {
  const s = wetState(w)
  if (s.darkening > prevDark + 1e-9 || !finite(s.roughnessScale)) wetMono = false
  prevDark = s.darkening
}
check('濡れの連続変化に段差・NaNがない', wetMono)

// ---- 水たまりマスク ----
{
  let drySum = 0, wetSum = 0, rutSum = 0, flatSum = 0
  const N = 60
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = i * 3.7, z = j * 3.1
    drySum += puddleMask(x, z, 0)
    wetSum += puddleMask(x, z, 1)
    rutSum += puddleMask(x, z, 0.55, { rut: 0 })
    flatSum += puddleMask(x, z, 0.55, { rut: 1 })
  }
  const n = N * N
  check('乾燥時に水たまりは無い', drySum / n < 0.01, (drySum / n).toFixed(3))
  check('雨天でも全面が水たまりではない（排水性舗装）', wetSum / n > 0.25 && wetSum / n < 0.92, (wetSum / n).toFixed(3))
  check('轍から先に水が溜まる', rutSum > flatSum, `${(rutSum / n).toFixed(3)} > ${(flatSum / n).toFixed(3)}`)
}

// ---- 道路種別 ----
const mw = roadTypeParams('motorway'), res = roadTypeParams('residential')
const tun = roadTypeParams('motorway', { tunnel: true })
check('首都高は排水性・粗い骨材・汚れ少なめ', mw.porous && mw.aggregateScale > res.aggregateScale && mw.grime < res.grime)
check('住宅街は古く明るく汚れ多め', res.albedoScale > mw.albedoScale && res.shoulderDust > mw.shoulderDust)
check('トンネルは排水性でなく排気汚れ', !tun.porous && tun.grime > mw.grime)

// ---- ヘッドライト（日本・左側通行） ----
check('手前は照らす', headlightBeam(0, 15) > 0.25, headlightBeam(0, 15).toFixed(3))
check('左（路肩側）は右（対向側）より遠くまで届く', headlightBeam(3, 42) > headlightBeam(-3, 42))
check('遠方はカットオフで落ちる', headlightBeam(0, 90) < headlightBeam(0, 25) * 0.4)
check('真横・後方は照らさない', headlightBeam(14, 12) < 0.05 && headlightBeam(0, -5) === 0)
check('ハイビームは遠くまで届く', headlightBeam(0, 70, { highBeam: true }) > headlightBeam(0, 70))

// ---- 詳細テクスチャ生成 ----
const d1 = generateDetailData(256)
const d2 = generateDetailData(256)
check('詳細テクスチャは決定的', d1.data.every((v, i) => v === d2.data[i]))
check('詳細テクスチャは256px・256KB（1枚共有）', d1.data.length === 256 * 256 * 4)
const stats = detailStats(d1)
check('全チャンネルに十分なむらがある', stats.std.every((s) => s > 0.08),
  stats.std.map((s) => s.toFixed(3)).join(','))
check('骨材高さの平均が中庸（真っ黒・真っ白でない）', stats.mean[0] > 0.25 && stats.mean[0] < 0.65,
  stats.mean[0].toFixed(3))
{
  // 継ぎ目: 左右端・上下端の差が内部の差と同程度か（周期ノイズ）
  let seam = 0, inner = 0
  const S = d1.size
  for (let y = 0; y < S; y++) {
    seam += Math.abs(d1.data[(y * S) * 4] - d1.data[(y * S + S - 1) * 4])
    inner += Math.abs(d1.data[(y * S + 100) * 4] - d1.data[(y * S + 101) * 4])
  }
  check('テクスチャ端に継ぎ目の段差がない', seam / S < (inner / S) * 3 + 12,
    `seam=${(seam / S).toFixed(1)} inner=${(inner / S).toFixed(1)}`)
}

// ---- シェーダー注入 ----
const fakeVertex = 'void main() {\n#include <begin_vertex>\n#include <project_vertex>\n}'
const fakeRoadFragment = [
  'uniform float roughness;',
  'void main() {',
  '#include <map_fragment>',
  '#include <roughnessmap_fragment>',
  '#include <normal_fragment_maps>',
  '#include <emissivemap_fragment>',
  '}',
].join('\n')
const road = injectRoadShader(fakeVertex, fakeRoadFragment)
check('路面シェーダー注入が組み立てられる', road.ok, road.missing.join(','))
check('注入後も元のアンカーが残る', road.fragmentShader.includes('#include <map_fragment>')
  && road.fragmentShader.includes('#include <normal_fragment_maps>'))
check('ワールド座標とUVの varying がある', road.vertexShader.includes('vAsphaltWorld')
  && road.fragmentShader.includes('vAsphaltWorld'))
const broken = injectRoadShader(fakeVertex, 'void main() {}')
check('アンカー欠落時は ok:false（真っ黒にしない）', !broken.ok && broken.missing.length >= 4)
const pool = injectPoolShader(fakeVertex, 'void main() {\n#include <map_fragment>\n#include <color_fragment>\n}')
check('プールシェーダー注入が組み立てられる', pool.ok, pool.missing.join(','))
const ss = shaderStats()
check('詳細テクスチャ参照は路面2回まで', ss.detailFetchesRoad <= 2, `${ss.detailFetchesRoad}回`)
console.log(`INFO シェーダー追加量: 路面 ${ss.roadFragmentChars} 文字 / プール ${ss.poolFragmentChars} 文字`)

if (failures > 0) {
  console.error(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
