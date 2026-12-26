/**
 * G14 hero-surface CC0 写真 PBR のヘッドレス検証。
 * 登録簿⇔ライセンス台帳の一致、サイズ予算、フォールバック判定、
 * 実寸タイリングの範囲、シェーダー注入（変調・濡れ）を GPU なしで確かめる。
 * 使い方: node tools/test-g14-hero-pbr.ts
 */
import * as THREE from 'three'
import { readFileSync, statSync } from 'node:fs'
import { ASSET_REGISTRY, ASSET_SLOTS, pbrEntry } from '../apps/client/src/game/assets/registry.ts'
import {
  HERO_BUDGET_BYTES, HERO_MAX_TEXTURE_PX, HERO_SPECS,
  applyHeroPbr, heroGate, heroRepeat, heroSelection, heroTileMetres,
  injectHeroShader, setHeroEnabled, setHeroWet,
  type HeroSurface,
} from '../apps/client/src/game/assets/heroPbr.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const SURFACES = Object.keys(HERO_SPECS) as HeroSurface[]
const ROOT = new URL('..', import.meta.url).pathname
const ledger = readFileSync(`${ROOT}apps/client/public/assets/LICENSES.md`, 'utf8')

/** WebP ヘッダから寸法を読む（VP8 / VP8L / VP8X） */
function webpSize(path: string): [number, number] {
  const b = readFileSync(path)
  const fourcc = b.toString('ascii', 12, 16)
  if (fourcc === 'VP8X') {
    return [1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16))]
  }
  if (fourcc === 'VP8L') {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)
    return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)]
  }
  // VP8 (lossy): フレームタグ3B + マジック3B の後に 14bit 寸法
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]
}

// ---- 登録簿 ⇔ 台帳 ⇔ 実ファイルの一致と予算 ----
{
  let total = 0
  let files = 0
  for (const surface of SURFACES) {
    const spec = HERO_SPECS[surface]
    const entry = pbrEntry(spec.key)
    check(`${surface}: 登録簿に PBR 登録がある`, !!entry)
    if (!entry) continue
    check(`${surface}: lazy（起動時に読まない）`, entry.lazy === true)
    check(`${surface}: ライセンス CC0・入手元 Poly Haven`,
      entry.license === 'CC0' && entry.source.includes('polyhaven.com/a/'))
    check(`${surface}: ベースカラー置き換えなし（map 無し・detailMap 有り）`,
      !entry.maps.map && !!entry.maps.detailMap && !!entry.maps.roughnessMap)
    const repeat = heroRepeat(spec)
    check(`${surface}: 登録簿 repeat が実寸基準と一致`,
      !!entry.repeat
      && Math.abs(entry.repeat[0] - repeat[0]) < 0.01
      && Math.abs(entry.repeat[1] - repeat[1]) < 0.01,
      `registry=${entry.repeat} spec=${repeat.map((v) => v.toFixed(2))}`)
    check(`${surface}: normalScale が登録簿と一致`, entry.normalScale === spec.normalScale)
    for (const path of Object.values(entry.maps)) {
      if (!path) continue
      files++
      const rel = path.replace(/^assets\//, '')
      const abs = `${ROOT}apps/client/public/${path}`
      const size = statSync(abs).size
      total += size
      const [w, h] = webpSize(abs)
      check(`${rel}: 台帳に記録あり`, ledger.includes(rel))
      check(`${rel}: 1024px 以内`, w <= HERO_MAX_TEXTURE_PX && h <= HERO_MAX_TEXTURE_PX, `${w}x${h}`)
    }
  }
  check('hero ファイルは11点（縁石は法線共有で2点）', files === 11, `${files}点`)
  check('合計が予算 6MiB 以内', total <= HERO_BUDGET_BYTES,
    `${(total / 1048576).toFixed(3)} MiB`)
  check('ASSET_SLOTS に hero の接続点がある',
    ASSET_SLOTS.some((s) => s.key.includes('texture/hero-sidewalk')))
  // 台帳の hero 行が登録簿に無いファイルを指していない
  const registered = new Set(Object.values(ASSET_REGISTRY)
    .flatMap((e) => (e.kind === 'pbr' ? Object.values(e.maps) : []))
    .filter(Boolean).map((p) => (p as string).replace(/^assets\//, '')))
  const ledgerHero = [...ledger.matchAll(/\| (textures\/[^|]*hero-[^|]*\.webp) \|/g)]
    .map((m) => m[1].trim())
  check('台帳の hero 行はすべて登録簿にある',
    ledgerHero.length === 11 && ledgerHero.every((f) => registered.has(f)),
    `${ledgerHero.length}行`)
}

// ---- 画質ゲートとフォールバック ----
{
  check('低画質（detailRadius 500）では無効', !heroGate(500, false))
  check('中画質（900）では無効', !heroGate(900, false))
  check('高画質（1400）で有効', heroGate(1400, false))
  check('最高画質（2000）で有効', heroGate(2000, false))
  check('軽量シェーダーでは無効', !heroGate(2000, true))

  const all = new Set<HeroSurface>(SURFACES)
  const none = new Set<HeroSurface>()
  check('無効時は全て手続き生成',
    Object.values(heroSelection(false, all)).every((v) => v === 'procedural'))
  check('未読み込み時は全て手続き生成',
    Object.values(heroSelection(true, none)).every((v) => v === 'procedural'))
  check('全て読めれば全て hero',
    Object.values(heroSelection(true, all)).every((v) => v === 'hero'))
  const partial = heroSelection(true, new Set<HeroSurface>(['sidewalk', 'wall']))
  check('縁石セット欠落でも歩道マテリアルは hero（法線・detail は歩道側）',
    partial.curbMat === 'hero' && partial.wallMat === 'hero'
    && partial.guardBeamMat === 'procedural')
}

// ---- 実寸タイリングの範囲 ----
for (const surface of SURFACES) {
  const spec = HERO_SPECS[surface]
  const tile = heroTileMetres(spec)
  check(`${surface}: タイル実寸が写真の実寸と一致`,
    Math.abs(tile[0] - spec.tileM) < 1e-6 && Math.abs(tile[1] - spec.tileM) < 1e-6,
    `${tile.map((v) => v.toFixed(2))}m`)
  check(`${surface}: タイル実寸が妥当な範囲（1.2〜3.2m）`,
    spec.tileM >= 1.2 && spec.tileM <= 3.2)
  const secondTile = spec.tileM / spec.secondScale
  check(`${surface}: 2枚目は大きいタイルで重なる（繰り返し感の低減）`,
    spec.secondScale > 0.25 && spec.secondScale < 0.7 && secondTile > spec.tileM * 1.4,
    `2枚目 ${secondTile.toFixed(1)}m・回転 ${spec.secondRotDeg}°`)
  check(`${surface}: 変調の強さ・濡れ応答が範囲内`,
    spec.detailStrength > 0 && spec.detailStrength <= 0.7
    && spec.roughStrength > 0 && spec.roughStrength <= 1
    && spec.roughMean > 0.05 && spec.roughMean < 1
    && spec.wetRoughMul > 0.2 && spec.wetRoughMul < 1
    && spec.wetDarken >= 0 && spec.wetDarken <= 0.3)
}

// ---- シェーダー注入（変調であって置き換えでない・濡れ） ----
{
  const fake = () => ({
    vertexShader: '#include <common>\n#include <defaultnormal_vertex>\nvoid main() {}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <roughnessmap_fragment>\n}',
  })
  const plain = fake()
  injectHeroShader(plain, false)
  check('detail は色へ掛ける変調（置き換えでない）',
    plain.fragmentShader.includes('diffuseColor.rgb *= heroDetailMul'))
  check('粗さは平均で割った変調＋濡れ倍率',
    plain.fragmentShader.includes('hero.y / max(heroParams.z')
    && plain.fragmentShader.includes('uHeroWetRoughMul, uHeroWet'))
  check('2枚目サンプルを混ぜる', plain.fragmentShader.includes('mix(a, b, 0.35)'))
  const secondary = fake()
  injectHeroShader(secondary, true)
  check('縁石は面の向きで混ぜる',
    secondary.fragmentShader.includes('vHeroWorldNormal')
    && secondary.vertexShader.includes('vHeroWorldNormal'))
}

// ---- マテリアル適用と復帰（合成テクスチャ） ----
{
  const tex = () => new THREE.Texture()
  const set = { detailMap: tex(), roughnessMap: tex(), normalMap: tex(), normalScale: 0.35 }
  const bump = tex()
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, bumpMap: bump, bumpScale: 0.5 })
  check('適用できる', applyHeroPbr(mat, set, HERO_SPECS.sidewalk))
  check('法線が付きバンプは外れる（二重掛け防止）',
    mat.normalMap === set.normalMap && mat.bumpMap === null)
  check('元の粗さは変えない（変調はシェーダー側）', mat.roughness === 0.95)
  setHeroWet(mat, 2)
  const state = mat.userData.heroPbr as { uniforms: { uHeroWet: { value: number } } }
  check('濡れは 0〜1 に丸める', state.uniforms.uHeroWet.value === 1)
  setHeroEnabled(mat, false)
  check('無効化で手続き生成へ戻る（法線なし・バンプ復帰・define 削除）',
    mat.normalMap === null && mat.bumpMap === bump && !mat.defines?.HERO_PBR)
  setHeroEnabled(mat, true)
  check('再有効化で法線が戻る', mat.normalMap === set.normalMap && mat.defines?.HERO_PBR === 1)
  const empty = new THREE.MeshStandardMaterial()
  check('detail が無ければ適用しない（フォールバック）',
    !applyHeroPbr(empty, { normalScale: 1 }, HERO_SPECS.wall))
}

console.log(failures ? `\n${failures}件 NG` : '\n全て OK')
process.exit(failures ? 1 : 0)
