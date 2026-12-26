/**
 * 屋根材質（G6）の検証。
 * - 分類の分布と境界（一軒家=瓦/スレート、倉庫=金属、高層=陸屋根 等）
 * - 決定的であること（同じ入力は常に同じ材質）
 * - 勾配の寄せ直し（勾配面に防水なし、緩勾配に瓦/スレートなし）
 * - 模様の実寸スケールと距離フェード（モアレ防止のゲート）
 * - 航空写真色（P5）との関係（地色は写真色のまま、模様の明暗平均≒1で
 *   色相が保たれる。色が無い建物だけ材質パレットへ寄る）
 * - GLSL が分類表・定数から生成され、buildingMaterial へ接続されていること
 * 使い方: node tools/test-roof-material-g6.ts
 */
import { readFileSync } from 'node:fs'
import {
  ROOF_FLAT,
  ROOF_GLSL,
  ROOF_METAL,
  ROOF_NAMES,
  ROOF_PARAMS,
  ROOF_RULES,
  ROOF_SLATE,
  ROOF_TILE,
  classifyRoof,
  roofBaseColor,
  roofPatternFade,
  roofSeamWidthM,
  roofShade,
  roofSnowAmount,
  type RoofClassifyInput,
  type RoofKind,
} from '../apps/client/src/game/world/roofMaterial.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// 決定的な擬似乱数（検証用。分類自体は hash01 入力で決定的）
let seedState = 123456789
const rand = () => {
  seedState = (seedState * 1103515245 + 12345) & 0x7fffffff
  return seedState / 0x7fffffff
}

const base: RoofClassifyInput = {
  heightM: 7, usage: 0, bcls: 0, bscale: 0, pubKind: 0, style: 5, slopeNy: 1, hash01: 0.5,
}
const dist = (label: string, input: Partial<RoofClassifyInput>, n = 4000) => {
  const counts = [0, 0, 0, 0]
  for (let i = 0; i < n; i++) {
    counts[classifyRoof({ ...base, ...input, hash01: rand() })]++
  }
  const shares = counts.map((c) => c / n)
  console.log(`  ${label}: ${ROOF_NAMES.map((nm, i) => `${nm}${(shares[i] * 100).toFixed(1)}%`).join(' / ')}`)
  return shares
}

// ---- 分類表の健全性 ----
check('分類表の割合は全行合計1', ROOF_RULES.every((r) =>
  Math.abs(r.weights.reduce((a, b) => a + b, 0) - 1) < 1e-9), `${ROOF_RULES.length}行`)

// ---- 分布 ----
{
  const house = dist('一軒家 bh7', { bcls: 1, usage: 1, style: 13, heightM: 7 })
  check('一軒家は瓦+スレートが7割超', house[ROOF_TILE] + house[ROOF_SLATE] > 0.7)
  check('一軒家に陸屋根防水は出ない', house[ROOF_FLAT] === 0)
  check('一軒家は瓦・スレート・金属が全て出る',
    house[ROOF_TILE] > 0.3 && house[ROOF_SLATE] > 0.25 && house[ROOF_METAL] > 0.1)

  const apt = dist('アパート bh9', { bcls: 2, usage: 2, style: 14, heightM: 9 })
  check('低層アパートはスレート+金属が6割超', apt[ROOF_SLATE] + apt[ROOF_METAL] > 0.6)

  const mansion = dist('マンション bh30', { bcls: 3, usage: 2, style: 3, heightM: 30, bscale: 2 })
  check('中高層マンションは陸屋根が9割超', mansion[ROOF_FLAT] > 0.9)

  const warehouse = dist('倉庫 bh12 大', { usage: 9, style: 16, heightM: 12, bscale: 3 })
  check('倉庫は金属が7割超', warehouse[ROOF_METAL] > 0.7)

  const factory = dist('工場 bh10', { usage: 10, style: 6, heightM: 10, bscale: 2 })
  check('工場は金属が8割前後', factory[ROOF_METAL] > 0.75)

  const office = dist('オフィス bh40', { usage: 4, style: 0, heightM: 40, bscale: 2 })
  check('オフィス高層は陸屋根が9割超', office[ROOF_FLAT] > 0.9)

  const gym = dist('体育館 bh12', { usage: 7, pubKind: 20, style: 20, heightM: 12, bscale: 2 })
  check('体育館は金属が8割超', gym[ROOF_METAL] > 0.8)

  const school = dist('校舎 bh12', { usage: 7, pubKind: 1, style: 17, heightM: 12, bscale: 2 })
  check('校舎は防水+金属が8割超で瓦なし',
    school[ROOF_FLAT] + school[ROOF_METAL] > 0.8 && school[ROOF_TILE] === 0)

  const unknownLow = dist('用途不明 bh6', { usage: 0, bcls: 0, style: 5, heightM: 6 })
  check('用途不明低層は4材質とも出る', unknownLow.every((s) => s > 0.1))

  const unknownHigh = dist('用途不明 bh60', { usage: 0, bcls: 0, style: 0, heightM: 60, bscale: 3 })
  check('用途不明高層は陸屋根が9割超', unknownHigh[ROOF_FLAT] > 0.9)

  const parking = dist('立体駐車場 bh15', { usage: 11, style: 15, heightM: 15, bscale: 2 })
  check('立体駐車場は全て陸屋根（デッキ）', parking[ROOF_FLAT] === 1)
}

// ---- 決定的 ----
{
  let same = true
  for (let i = 0; i < 2000; i++) {
    const input: RoofClassifyInput = {
      heightM: 3 + rand() * 80,
      usage: Math.floor(rand() * 12),
      bcls: Math.floor(rand() * 5),
      bscale: Math.floor(rand() * 4),
      pubKind: rand() < 0.2 ? 1 + Math.floor(rand() * 24) : 0,
      style: Math.floor(rand() * 29),
      slopeNy: 0.55 + rand() * 0.45,
      hash01: rand(),
    }
    if (classifyRoof(input) !== classifyRoof({ ...input })) same = false
  }
  check('分類は決定的（同じ入力は同じ材質）', same)
}

// ---- 勾配の寄せ直し ----
{
  let pitchedFlat = 0
  let gentleTileSlate = 0
  let towerNotFlat = 0
  for (let i = 0; i < 8000; i++) {
    const common = {
      heightM: 4 + rand() * 30,
      usage: Math.floor(rand() * 12),
      bcls: Math.floor(rand() * 5),
      bscale: Math.floor(rand() * 4),
      pubKind: 0,
      style: [0, 3, 5, 7, 13, 14][Math.floor(rand() * 6)],
      hash01: rand(),
    }
    if (classifyRoof({ ...common, slopeNy: 0.8 }) === ROOF_FLAT) pitchedFlat++
    const gentle = classifyRoof({ ...common, slopeNy: 0.98 })
    if (gentle === ROOF_TILE || gentle === ROOF_SLATE) gentleTileSlate++
    if (classifyRoof({ ...common, heightM: 40, usage: 4, slopeNy: 1 }) !== ROOF_FLAT) towerNotFlat++
  }
  check('勾配面（ny0.8）に陸屋根防水は出ない', pitchedFlat === 0, `${pitchedFlat}件`)
  check('緩勾配（ny0.98）に瓦・スレートは出ない', gentleTileSlate === 0, `${gentleTileSlate}件`)
  check('高層の水平面は陸屋根', towerNotFlat === 0, `${towerNotFlat}件`)

  // LOD1（箱・ny1）と LOD2（勾配・ny0.8）で一軒家の材質がそろう
  let lodMismatch = 0
  for (let i = 0; i < 2000; i++) {
    const h = rand()
    const lod1 = classifyRoof({ ...base, bcls: 1, usage: 1, style: 13, heightM: 7, slopeNy: 1, hash01: h })
    const lod2 = classifyRoof({ ...base, bcls: 1, usage: 1, style: 13, heightM: 7, slopeNy: 0.8, hash01: h })
    if (lod1 !== lod2) lodMismatch++
  }
  check('一軒家は LOD1/LOD2 で材質がそろう', lodMismatch === 0, `${lodMismatch}件`)
}

// ---- 模様スケールと距離フェード ----
{
  check('瓦の段は実寸0.32m・幅0.30m',
    ROOF_PARAMS[ROOF_TILE].periodCoarse === 0.32 && ROOF_PARAMS[ROOF_TILE].periodFine === 0.3)
  check('スレートの段は0.24m', ROOF_PARAMS[ROOF_SLATE].periodFine === 0.24)
  check('防水シート継ぎ目は1.0m・砂利0.07m',
    ROOF_PARAMS[ROOF_FLAT].periodCoarse === 1.0 && ROOF_PARAMS[ROOF_FLAT].periodFine === 0.07)
  check('金属ハゼは住宅0.40m・倉庫/大規模0.60m',
    roofSeamWidthM(1, 0) === 0.4 && roofSeamWidthM(9, 0) === 0.6 && roofSeamWidthM(3, 2) === 0.6)

  for (const kind of [ROOF_FLAT, ROOF_TILE, ROOF_SLATE, ROOF_METAL] as RoofKind[]) {
    const period = ROOF_PARAMS[kind].periodFine
    const near = roofPatternFade(period, period * 0.1)
    const mid = roofPatternFade(period, period * 0.375)
    const far = roofPatternFade(period, period * 0.6)
    check(`${ROOF_NAMES[kind]}: フェードは近1→中間→遠0で単調`,
      near === 1 && mid > 0.3 && mid < 0.7 && far === 0,
      `near=${near.toFixed(2)} mid=${mid.toFixed(2)} far=${far.toFixed(2)}`)
  }
  // 遠景（1ピクセル0.5m）では瓦模様は消え、防水シート継ぎ目だけ残る
  check('遠景では細部が消えて粗部だけ残る',
    roofPatternFade(ROOF_PARAMS[ROOF_TILE].periodFine, 0.5) === 0
    && roofPatternFade(ROOF_PARAMS[ROOF_FLAT].periodCoarse, 0.5) > 0)
}

// ---- 模様の明暗（平均≒1・コントラスト・フェードで消える） ----
for (const kind of [ROOF_FLAT, ROOF_TILE, ROOF_SLATE, ROOF_METAL] as RoofKind[]) {
  let sum = 0
  let min = Infinity
  let max = -Infinity
  const n = 240
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const s = roofShade(kind, i * 0.037, j * 0.041, 1, 1, 0.4, 3.7).shade
      sum += s
      min = Math.min(min, s)
      max = Math.max(max, s)
    }
  }
  const mean = sum / (n * n)
  check(`${ROOF_NAMES[kind]}: 明暗の平均≒1（写真色の平均を壊さない）`,
    mean > 0.9 && mean < 1.08, `mean=${mean.toFixed(3)} range=${min.toFixed(2)}..${max.toFixed(2)}`)
  check(`${ROOF_NAMES[kind]}: 模様のコントラストがある`, max - min > 0.18,
    `range=${(max - min).toFixed(2)}`)

  let fadedDev = 0
  for (let i = 0; i < 60; i++) {
    for (let j = 0; j < 60; j++) {
      fadedDev = Math.max(fadedDev,
        Math.abs(roofShade(kind, i * 0.11, j * 0.13, 0, 0, 0.4, 3.7).shade - 1))
    }
  }
  check(`${ROOF_NAMES[kind]}: フェード0では明暗が消える`, fadedDev < 1e-9, `dev=${fadedDev}`)
}

// 粗さ・鏡面の材質差（金属は鋭く、防水は鈍い）
check('粗さは金属<スレート<瓦<防水',
  ROOF_PARAMS[ROOF_METAL].roughness < ROOF_PARAMS[ROOF_SLATE].roughness
  && ROOF_PARAMS[ROOF_SLATE].roughness < ROOF_PARAMS[ROOF_TILE].roughness
  && ROOF_PARAMS[ROOF_TILE].roughness < ROOF_PARAMS[ROOF_FLAT].roughness)
check('鏡面は金属が最も強い',
  ROOF_PARAMS[ROOF_METAL].specular > ROOF_PARAMS[ROOF_SLATE].specular
  && ROOF_PARAMS[ROOF_METAL].specular > ROOF_PARAMS[ROOF_FLAT].specular * 4)

// ---- 航空写真色（P5）との関係 ----
{
  const aerialRoof: [number, number, number] = [0.55, 0.3, 0.22] // 赤茶の屋根色
  for (const kind of [ROOF_FLAT, ROOF_TILE, ROOF_SLATE, ROOF_METAL] as RoofKind[]) {
    const withAerial = roofBaseColor(aerialRoof, kind, 0.3, true)
    check(`${ROOF_NAMES[kind]}: 写真色がある建物は地色が写真色のまま`,
      withAerial.every((v, i) => v === aerialRoof[i]))
    // 模様はスカラー倍なので色相（チャンネル比）が保たれる
    const shade = roofShade(kind, 1.23, 4.56, 1, 1, 0.4, 3.7).shade
    const ratioBefore = aerialRoof[0] / aerialRoof[1]
    const ratioAfter = (withAerial[0] * shade) / (withAerial[1] * shade)
    check(`${ROOF_NAMES[kind]}: 模様を掛けても色相が保たれる`,
      Math.abs(ratioBefore - ratioAfter) < 1e-9)
    const noAerial = roofBaseColor([0.3, 0.3, 0.3], kind, 0.3, false)
    check(`${ROOF_NAMES[kind]}: 写真色が無い建物は材質パレットへ寄る`,
      noAerial.some((v) => Math.abs(v - 0.3) > 0.02), noAerial.map((v) => v.toFixed(2)).join(','))
  }
}

// ---- 積雪の付き方 ----
check('雪は陸屋根>スレート>瓦>金属の順に残る',
  roofSnowAmount(ROOF_FLAT, 1, 1) > roofSnowAmount(ROOF_SLATE, 1, 1)
  && roofSnowAmount(ROOF_SLATE, 1, 1) > roofSnowAmount(ROOF_TILE, 1, 1)
  && roofSnowAmount(ROOF_TILE, 1, 1) > roofSnowAmount(ROOF_METAL, 1, 1))
check('急勾配では雪がほぼ残らない', roofSnowAmount(ROOF_TILE, 0.6, 1) < 0.05)
check('雪量0では常に0', roofSnowAmount(ROOF_FLAT, 1, 0) === 0)

// ---- GLSL 生成と接続 ----
{
  check('GLSL に分類・模様・フェード・パレットが入る',
    ROOF_GLSL.includes('int classifyRoof(')
    && ROOF_GLSL.includes('void roofPattern(')
    && ROOF_GLSL.includes('float roofFade(')
    && ROOF_GLSL.includes('vec3 roofPalette('))
  check('GLSL は LITE で分類・模様を外す',
    ROOF_GLSL.includes('#ifndef LITE') && ROOF_GLSL.trimEnd().endsWith('#endif'))
  check('GLSL の分類表は TS の行数と一致',
    (ROOF_GLSL.match(/else if \(|    if \(/g) ?? []).length >= ROOF_RULES.length,
    `${ROOF_RULES.length}行`)
  check('GLSL に実寸定数が入る（瓦0.32・スレート0.24・シート1.0）',
    ROOF_GLSL.includes('/ 0.32') && ROOF_GLSL.includes('/ 0.24') && ROOF_GLSL.includes('/ 1.0'))

  const material = readFileSync(
    new URL('../apps/client/src/game/world/buildingMaterial.ts', import.meta.url), 'utf8')
  check('buildingMaterial が ROOF_GLSL を差し込む', material.includes('${ROOF_GLSL}'))
  check('屋根分岐が分類と模様を呼ぶ',
    material.includes('classifyRoof(bh, usage, bcls, bscale, pubKind, style, n.y, rRoof)')
    && material.includes('roofPattern(roofKind, rp,'))
  check('写真色がある建物は地色を上書きしない接続',
    material.includes('vAerial.y > 0.5\n          ? roofCol'))
  check('設備パッド等は陸屋根防水の面だけ',
    material.includes('if (roofKind == 0 && style != 15)'))
  check('濡れは sky.rain から、積雪は setter から',
    material.includes('u.roofWet.value = sky.rain')
    && material.includes('export function setBuildingRoofSnow'))
  check('低画質は単色屋根のまま（模様は #ifndef LITE 内）',
    material.includes('col = roofCol * light;\n      #ifndef LITE'))
}

console.log(failures === 0 ? '\n全てOK' : `\n${failures}件NG`)
process.exit(failures === 0 ? 0 : 1)
