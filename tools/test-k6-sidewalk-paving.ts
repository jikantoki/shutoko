/**
 * 歩道舗装バリエーション（K6）の検証。
 * - 割り当ての決定性（同じ入力は常に同じ舗装。両側・逆向きでそろう）
 * - 分布（地区セル格子上の実分布が、地区で寄せた重みの平均に近い。
 *   幹線ほど平板、細い道ほどインターロッキング、都心は石張り、湾岸は平板）
 * - 連続性（同じ地区セル・同じ格では張り替え区間を除いてそろう）
 * - 点字ブロック帯の保持（UV 定数と、テクスチャ生成で全舗装共通に
 *   最後に上書きすること。平板の絵は従来のまま）
 * - 画質ゲート（低画質は常に平板。追加マテリアル/テクスチャは遅延生成）
 * - 予算（共有マテリアル最大3・テクスチャ最大3・歩道メッシュ最大3/タイル）
 * 使い方: node tools/test-k6-sidewalk-paving.ts
 */
import { readFileSync } from 'node:fs'
import {
  PAVING_BASE_WEIGHTS,
  PAVING_INTERLOCKING,
  PAVING_SLAB,
  PAVING_STONE,
  SIDEWALK_PAVING_BUDGET,
  SIDEWALK_PAVING_NAMES,
  SIDEWALK_UV,
  pavingHash01,
  sidewalkPavingVariant,
  sidewalkPavingWeights,
  type SidewalkPavingInput,
  type SidewalkRoadKind,
} from '../apps/client/src/game/world/sidewalkPaving.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const KINDS: SidewalkRoadKind[] = ['trunk', 'primary', 'secondary', 'tertiary']
const input = (over: Partial<SidewalkPavingInput>): SidewalkPavingInput => ({
  kind: 'primary', x: 1200, z: -800, edgeId: 42, lite: false, ...over,
})

// ---- 決定性 ----
{
  const a = sidewalkPavingVariant(input({}))
  let same = true
  for (let i = 0; i < 1000; i++) if (sidewalkPavingVariant(input({})) !== a) same = false
  check('同じ入力は常に同じ舗装', same, SIDEWALK_PAVING_NAMES[a])
  let hashOk = true
  for (let i = 0; i < 10000; i++) {
    const h = pavingHash01(i, i * 7 - 3000, 41)
    if (!(h >= 0 && h < 1)) hashOk = false
  }
  check('ハッシュは 0〜1 の範囲', hashOk)
}

// ---- 画質ゲートと対象外の格 ----
{
  let liteSlab = true
  for (const kind of [...KINDS, 'residential', 'motorway', 'service'] as SidewalkRoadKind[]) {
    for (let i = 0; i < 200; i++) {
      const v = sidewalkPavingVariant(input({
        kind, lite: true, edgeId: i, x: (i % 20) * 1300 - 12000, z: Math.floor(i / 20) * 1700 - 8000,
      }))
      if (v !== PAVING_SLAB) liteSlab = false
    }
  }
  check('低画質（lite）は常に平板＝従来表示', liteSlab)
  let noWalkSlab = true
  for (const kind of ['motorway', 'service'] as SidewalkRoadKind[]) {
    for (let i = 0; i < 200; i++) {
      if (sidewalkPavingVariant(input({ kind, edgeId: i, x: i * 613 - 60000 })) !== PAVING_SLAB) {
        noWalkSlab = false
      }
    }
  }
  check('歩道の無い格（motorway/service）は平板', noWalkSlab)
}

// ---- 重みの健全性と地区バイアス ----
{
  check('基礎重みは全格で合計1', Object.values(PAVING_BASE_WEIGHTS).every(
    (w) => Math.abs(w[0] + w[1] + w[2] - 1) < 1e-9))
  const pts: [number, number][] = [[0, 0], [2500, -3700], [0, 9700], [15000, 6000], [-9000, -9000]]
  check('地区で寄せた重みも合計1', KINDS.every((kind) => pts.every(([x, z]) => {
    const w = sidewalkPavingWeights(kind, x, z)
    return Math.abs(w[0] + w[1] + w[2] - 1) < 1e-9 && w.every((v) => v >= 0)
  })))
  // 原点=東京駅付近（オフィス地区）、z+9700≒大井ふ頭（湾岸）、
  // (2500,-3700)≒浅草（下町）
  const centre = sidewalkPavingWeights('primary', 0, 0)
  const bay = sidewalkPavingWeights('primary', 0, 9700)
  const shitamachi = sidewalkPavingWeights('primary', 2500, -3700)
  console.log(`  重み primary 都心: ${centre.map((v) => v.toFixed(2)).join('/')}`
    + ` 下町: ${shitamachi.map((v) => v.toFixed(2)).join('/')}`
    + ` 湾岸: ${bay.map((v) => v.toFixed(2)).join('/')}`)
  check('都心は石張りが湾岸より多い', centre[PAVING_STONE] > bay[PAVING_STONE] + 0.1)
  check('湾岸は平板が都心より多い', bay[PAVING_SLAB] > centre[PAVING_SLAB] + 0.1)
  check('下町はインターロッキングが湾岸より多い',
    shitamachi[PAVING_INTERLOCKING] > bay[PAVING_INTERLOCKING] + 0.1)
  check('幹線ほど平板寄り（基礎重み）',
    PAVING_BASE_WEIGHTS.trunk[0] > PAVING_BASE_WEIGHTS.primary[0]
    && PAVING_BASE_WEIGHTS.primary[0] > PAVING_BASE_WEIGHTS.secondary[0]
    && PAVING_BASE_WEIGHTS.secondary[1] > PAVING_BASE_WEIGHTS.trunk[1])
}

// ---- 分布（地区セル格子上の実分布 vs 重み平均） ----
{
  for (const kind of KINDS) {
    const counts = [0, 0, 0]
    const expected = [0, 0, 0]
    let n = 0
    let id = 0
    // 600m セル中心を一都三県相当の範囲に敷き、セルごとに複数エッジを置く
    for (let x = -18000; x <= 18000; x += 600) {
      for (let z = -18000; z <= 18000; z += 600) {
        const w = sidewalkPavingWeights(kind, x, z)
        for (let k = 0; k < 4; k++) {
          counts[sidewalkPavingVariant(input({ kind, x, z, edgeId: id++ }))]++
          for (let v = 0; v < 3; v++) expected[v] += w[v]
          n++
        }
      }
    }
    const shares = counts.map((c) => c / n)
    const exp = expected.map((c) => c / n)
    console.log(`  分布 ${kind} (n=${n}): `
      + SIDEWALK_PAVING_NAMES.map((nm, i) =>
        `${nm}${(shares[i] * 100).toFixed(1)}%（重み平均${(exp[i] * 100).toFixed(1)}%）`).join(' / '))
    check(`${kind} は3種すべて出る`, counts.every((c) => c > 0))
    check(`${kind} の分布が重み平均に近い（±6pt）`,
      shares.every((s, i) => Math.abs(s - exp[i]) < 0.06))
  }
}

// ---- 連続性（同じ地区セル・同じ格では原則そろう） ----
{
  let modalShareSum = 0
  let cells = 0
  for (let x = -6000; x <= 6000; x += 600) {
    for (let z = -6000; z <= 6000; z += 600) {
      const counts = [0, 0, 0]
      for (let id = 0; id < 60; id++) {
        counts[sidewalkPavingVariant(input({ kind: 'secondary', x, z, edgeId: id * 131 + x + z }))]++
      }
      modalShareSum += Math.max(...counts) / 60
      cells++
    }
  }
  const modal = modalShareSum / cells
  console.log(`  同一セル内の最頻舗装の割合（平均）: ${(modal * 100).toFixed(1)}%`)
  check('同じ地区では舗装が原則そろう（最頻75%以上）', modal >= 0.75)
  check('張り替え区間の割合は予算どおり18%',
    SIDEWALK_PAVING_BUDGET.edgeOverrideShare === 0.18)
}

// ---- 点字ブロック帯の保持（UV ロジック） ----
{
  check('縁石帯と点字帯は重ならず車道側に寄る',
    SIDEWALK_UV.kerbV1 === 0.07
    && SIDEWALK_UV.tactileV0 > SIDEWALK_UV.kerbV1
    && SIDEWALK_UV.tactileV1 > SIDEWALK_UV.tactileV0
    && SIDEWALK_UV.tactileV1 < 0.3,
    `kerb v0〜${SIDEWALK_UV.kerbV1} / tactile v${SIDEWALK_UV.tactileV0}〜${SIDEWALK_UV.tactileV1}`)
  check('点字帯の幅は従来どおり v 0.17',
    Math.abs((SIDEWALK_UV.tactileV1 - SIDEWALK_UV.tactileV0) - 0.17) < 1e-9)
  check('突起は帯の中に2行、u 方向に等間隔',
    SIDEWALK_UV.tactileDotRows.length === 2
    && SIDEWALK_UV.tactileDotRows.every((r) => r > 0 && r < 1)
    && SIDEWALK_UV.tactileDotStepU === 0.125)
  check('点字・縁石の色は従来どおり',
    SIDEWALK_UV.tactileColor === '#c39a1f' && SIDEWALK_UV.kerbColor === '#b6b2a7')

  const tex = readFileSync(
    new URL('../apps/client/src/game/world/textures.ts', import.meta.url), 'utf8')
  const paintAt = tex.indexOf('paintTactileAndKerb(ctx, W, H)')
  check('点字・縁石帯は舗装模様の後に共通上書きされる',
    paintAt > tex.indexOf('paintInterlocking(ctx, W, H)')
    && paintAt > tex.indexOf('paintStone(ctx, W, H)')
    && tex.includes("seededRng('sidewalk')"))
  check('平板（variant 0）が既定で、種別ごとにキャッシュする',
    tex.includes('export function sidewalkTexture(variant: SidewalkPaving = 0)')
    && tex.includes('sidewalk[variant]'))
}

// ---- 接続と予算（RoadBuilder 側の不変条件） ----
{
  check('予算はマテリアル3・テクスチャ3・メッシュ3/タイル',
    SIDEWALK_PAVING_BUDGET.materials === 3
    && SIDEWALK_PAVING_BUDGET.textures === 3
    && SIDEWALK_PAVING_BUDGET.meshesPerTile === 3
    && SIDEWALK_PAVING_BUDGET.districtCellM === 600)
  const rb = readFileSync(
    new URL('../apps/client/src/game/world/RoadBuilder.ts', import.meta.url), 'utf8')
  check('ジオメトリは舗装種別バッファ3本に分ける（頂点数は不変）',
    rb.includes('curb: [new GeoBuffer(), new GeoBuffer(), new GeoBuffer()]'))
  check('追加マテリアルは遅延生成（初期値は null）',
    rb.includes('private curbMats: (THREE.MeshStandardMaterial | null)[] = [null, null, null]'))
  check('割り当ては lite を渡し、逆向きエッジIDを正規化する',
    rb.includes('lite: this.lite')
    && rb.includes('edgeId: e.reverseOf >= 0 ? e.reverseOf : e.id'))
  check('低画質へ切り替えると生成済みタイルも平板へ戻す',
    rb.includes('on ? this.curbMat : this.curbMaterial(v)'))
  check('hero PBR は舗装種別マテリアルにも適用する',
    rb.includes('this.heroSidewalkSet = sidewalk')
    && rb.includes('...this.curbMats.filter'))
}

console.log(failures ? `\n${failures}件 NG` : '\n全て OK')
process.exit(failures ? 1 : 0)
