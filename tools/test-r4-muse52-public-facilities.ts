/**
 * 公共施設詳細分類・外壁・夜間・広告除外の検証（R4 Muse52）。
 * 合成テスト（実データ検証は tools/validate-r4-muse52-public-facilities.ts）。
 * 使い方: node tools/test-r4-muse52-public-facilities.ts
 */
import {
  allowCommercialAdsForKind,
  classifyPublicFacility,
  kindFromFacilityCategory,
  kindWithinSite,
  publicNightProfile,
  PF_CITY_HALL,
  PF_CLINIC,
  PF_ELEMENTARY_SCHOOL,
  PF_FIRE_BRANCH,
  PF_FIRE_STATION,
  PF_GOVERNMENT_OFFICE,
  PF_HOSPITAL,
  PF_JUNIOR_HIGH_SCHOOL,
  PF_KINDERGARTEN,
  PF_LIBRARY,
  PF_NONE,
  PF_NURSERY,
  PF_OTHER_PUBLIC,
  PF_POLICE_BOX,
  PF_POLICE_STATION,
  PF_PUBLIC_HOSPITAL,
  PF_SCHOOL,
  PF_SCHOOL_ANNEX,
  PF_SCHOOL_GYM,
  PF_WARD_OFFICE,
} from '../packages/shared/src/publicFacility.ts'
import {
  packSeed2,
  packUsageField,
  publicKindFromSeed2,
  unpackUsageField,
} from '../packages/shared/src/buildingClass.ts'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'
import { readFileSync } from 'node:fs'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// ---- 直接タグ付け優先 ----
check('amenity=fire_station は消防署', classifyPublicFacility({ tags: { amenity: 'fire_station' } }).kind === PF_FIRE_STATION)
check('消防出張所は出張所に分ける',
  classifyPublicFacility({ tags: { amenity: 'fire_station' }, name: '○○消防署△△出張所' }).kind === PF_FIRE_BRANCH)
check('amenity=police＋交番名は交番', classifyPublicFacility({ tags: { amenity: 'police' }, name: '○○交番' }).kind === PF_POLICE_BOX)
check('amenity=police は警察署', classifyPublicFacility({ tags: { amenity: 'police' }, name: '○○警察署' }).kind === PF_POLICE_STATION)
check('警察署と交番を混同しない', PF_POLICE_STATION !== PF_POLICE_BOX)
check('building=school＋小学校名', classifyPublicFacility({ tags: { building: 'school' }, name: '○○小学校' }).kind === PF_ELEMENTARY_SCHOOL)
check('amenity=school 校種不明は学校汎用', classifyPublicFacility({ tags: { amenity: 'school' } }).kind === PF_SCHOOL)
check('office=government＋区役所名', classifyPublicFacility({ tags: { office: 'government' }, name: '○○区役所' }).kind === PF_WARD_OFFICE)
check('amenity=townhall＋市役所名', classifyPublicFacility({ tags: { amenity: 'townhall' }, name: '○○市役所' }).kind === PF_CITY_HALL)
check('amenity=library は図書館', classifyPublicFacility({ tags: { amenity: 'library' } }).kind === PF_LIBRARY)
check('amenity=clinic は診療所', classifyPublicFacility({ tags: { amenity: 'clinic' } }).kind === PF_CLINIC)
check('病院は所属未確認なら hospital', classifyPublicFacility({ tags: { amenity: 'hospital' }, name: '○○病院' }).kind === PF_HOSPITAL)
check('市立病院は publicHospital', classifyPublicFacility({ tags: { amenity: 'hospital' }, name: '○○市立病院' }).kind === PF_PUBLIC_HOSPITAL)
check('operator:type=public の病院は publicHospital',
  classifyPublicFacility({ tags: { amenity: 'hospital', 'operator:type': 'public' } }).kind === PF_PUBLIC_HOSPITAL)
check('幼稚園と保育園を分ける',
  classifyPublicFacility({ name: '○○幼稚園', usage: 7 }).kind === PF_KINDERGARTEN &&
  classifyPublicFacility({ name: '○○保育園', usage: 7 }).kind === PF_NURSERY)
check('中学校名', classifyPublicFacility({ name: '○○中学校', usage: 7 }).kind === PF_JUNIOR_HIGH_SCHOOL)

// ---- 誤分類防止 ----
check('近隣住宅は名前だけでは公共施設にならない',
  classifyPublicFacility({ name: '○○小学校前マンション', usage: 2 }).kind === PF_NONE)
check('店舗用途の「学校」名は変えない',
  classifyPublicFacility({ name: '○○自動車学校', usage: 3 }).kind === PF_NONE)
check('自動車学校・予備校は公立校舎にしない',
  classifyPublicFacility({ name: '○○自動車学校', usage: 7 }).kind === PF_SCHOOL ||
  classifyPublicFacility({ name: '○○自動車学校', usage: 7 }).kind === PF_NONE)
check('根拠なしは元の用途を維持', classifyPublicFacility({ usage: 1 }).kind === PF_NONE)
check('用途不明・施設データ欠落でも落ちない', classifyPublicFacility({}).kind === PF_NONE)

// ---- 用途フォールバック（学校と病院を混同しない） ----
check('用途7 教育→学校汎用', classifyPublicFacility({ usage: 7 }).kind === PF_SCHOOL)
check('用途8 官公庁→官公庁', classifyPublicFacility({ usage: 8 }).kind === PF_GOVERNMENT_OFFICE)
check('用途6 文化厚生→汎用公共（病院にしない）', classifyPublicFacility({ usage: 6 }).kind === PF_OTHER_PUBLIC)
check('学校と病院の識別（名前）',
  classifyPublicFacility({ name: '○○小学校', usage: 6 }).kind === PF_ELEMENTARY_SCHOOL &&
  classifyPublicFacility({ name: '○○病院', usage: 6 }).kind === PF_HOSPITAL)

// ---- 敷地内の複数建物 ----
check('学校敷地内の大足元低層は体育館',
  kindWithinSite({ siteKind: PF_ELEMENTARY_SCHOOL, area: 1200, height: 11, aspect: 1.8 })?.kind === PF_SCHOOL_GYM)
check('学校敷地内の小足元低層は付属棟',
  kindWithinSite({ siteKind: PF_ELEMENTARY_SCHOOL, area: 120, height: 4, aspect: 1.6 })?.kind === PF_SCHOOL_ANNEX)
check('学校敷地内の校舎は校種を維持',
  kindWithinSite({ siteKind: PF_ELEMENTARY_SCHOOL, area: 900, height: 14, aspect: 3.2 })?.kind === PF_ELEMENTARY_SCHOOL)
check('体育館と校舎を混同しない', PF_SCHOOL_GYM !== PF_ELEMENTARY_SCHOOL)
check('消防敷地内の小付属棟は車庫外観にしない',
  kindWithinSite({ siteKind: PF_FIRE_STATION, area: 60, height: 3.5, aspect: 1.4 })?.kind === PF_OTHER_PUBLIC)

// ---- 施設カテゴリ ----
check('施設k=7 は交番', kindFromFacilityCategory(7, '○○交番')?.kind === PF_POLICE_BOX)
check('施設k=6 は警察署', kindFromFacilityCategory(6, '○○警察署')?.kind === PF_POLICE_STATION)
check('施設k=9 出張所', kindFromFacilityCategory(9, '○○消防出張所')?.kind === PF_FIRE_BRANCH)
check('施設k=27 民間ジムは公共スポーツにしない', kindFromFacilityCategory(27, '○○フィットネス') === null)
check('複数施設近接: カテゴリごとに独立判定',
  kindFromFacilityCategory(0, '○○小学校')?.kind === PF_ELEMENTARY_SCHOOL &&
  kindFromFacilityCategory(10, '○○病院')?.kind === PF_HOSPITAL)

// ---- 広告除外 ----
check('公共施設は商業広告不可',
  [PF_ELEMENTARY_SCHOOL, PF_FIRE_STATION, PF_POLICE_BOX, PF_CITY_HALL, PF_HOSPITAL, PF_LIBRARY]
    .every((k) => !allowCommercialAdsForKind(k)))
check('非公共は広告可（判定は別管理）', allowCommercialAdsForKind(PF_NONE))
check('classify 結果にも allowCommercialAds が付く',
  classifyPublicFacility({ tags: { amenity: 'fire_station' } }).allowCommercialAds === false)

// ---- 夜間プロファイル ----
check('学校は夜ほぼ消灯', publicNightProfile(PF_ELEMENTARY_SCHOOL).residual <= 0.06)
check('消防・警察・病院は一部点灯',
  publicNightProfile(PF_FIRE_STATION).residual > 0.25 &&
  publicNightProfile(PF_POLICE_STATION).residual > 0.25 &&
  publicNightProfile(PF_HOSPITAL).residual > 0.35)
check('交番は室内灯', publicNightProfile(PF_POLICE_BOX).residual > 0.7)
check('庁舎は夜ほぼ消灯', publicNightProfile(PF_CITY_HALL).residual <= 0.08)

// ---- 詰め込み（後方互換） ----
{
  const packed = packUsageField(7, { cls: 4, scale: 2, confidence: 2 }, PF_ELEMENTARY_SCHOOL)
  check('用途フィールド下位4bitは従来用途（旧クライアント互換）', (packed & 15) === 7)
  const u = unpackUsageField(packed)
  check('用途フィールド往復（種別含む）', u.usage === 7 && u.cls === 4 && u.publicKind === PF_ELEMENTARY_SCHOOL)
  const old = unpackUsageField(7)
  check('旧データは種別0で読める', old.usage === 7 && old.publicKind === 0)
  check('seed2 種別の往復', publicKindFromSeed2(packSeed2(63, 4, 2, PF_FIRE_STATION)) === PF_FIRE_STATION)
}

// ---- ジオメトリ経由（LOD1/LOD2・タイル境界・再生成一致） ----
function lod1Tile(field: number, height = 14, ox = 0, oz = 0): ArrayBuffer {
  const buf = new ArrayBuffer(8 + 6 + 4 * 8)
  const dv = new DataView(buf)
  new Uint8Array(buf).set([0x42, 0x4c, 0x55, 0x31], 0)
  dv.setUint32(4, 1, true)
  dv.setUint16(8, 4, true)
  dv.setUint16(10, height * 10, true)
  dv.setUint16(12, field, true)
  const pts = [ox, oz, ox + 40, oz, ox + 40, oz + 12, ox, oz + 12]
  pts.forEach((v, i) => dv.setFloat32(14 + i * 4, v, true))
  return buf
}
{
  const field = packUsageField(7, { cls: 4, scale: 2, confidence: 2 }, PF_ELEMENTARY_SCHOOL)
  const a = buildTile('0_0', lod1Tile(field))
  check('LOD1: 詳細分類が seed2 に入る', publicKindFromSeed2(a.seed2[0]) === PF_ELEMENTARY_SCHOOL)
  const b = buildTile('1_0', lod1Tile(field, 14, 500, 0))
  check('タイル境界でも種別は欠落しない', publicKindFromSeed2(b.seed2[0]) === PF_ELEMENTARY_SCHOOL)
  const a2 = buildTile('0_0', lod1Tile(field))
  check('再生成時の外観一致（seed/seed2 同一）',
    a.seed[0] === a2.seed[0] && a.seed2[0] === a2.seed2[0])
  const legacy = buildTile('0_0', lod1Tile(7))
  check('旧データ用途7は学校汎用に寄る（既存データ改善）',
    publicKindFromSeed2(legacy.seed2[0]) === PF_SCHOOL)
  const legacyGov = buildTile('0_0', lod1Tile(8))
  check('旧データ用途8は官公庁に寄る', publicKindFromSeed2(legacyGov.seed2[0]) === PF_GOVERNMENT_OFFICE)
  const house = buildTile('0_0', lod1Tile(1, 6))
  check('住宅は公共施設にならない', publicKindFromSeed2(house.seed2[0]) === PF_NONE)
}
function lod2Tile(seedLow: number): ArrayBuffer {
  const vc = 3, ic = 3
  const posBytes = vc * 6, seedBytes = vc * 2
  const pad = (posBytes + seedBytes) % 4 === 0 ? 0 : 4 - ((posBytes + seedBytes) % 4)
  const buf = new ArrayBuffer(28 + posBytes + seedBytes + pad + ic * 4)
  const dv = new DataView(buf)
  new Uint8Array(buf).set([...'BLU3'].map((c) => c.charCodeAt(0)), 0)
  dv.setUint32(4, 1, true)
  dv.setUint32(16, vc, true)
  dv.setUint32(20, ic, true)
  const pos = [0, 0, 0, 2000, 0, 0, 2000, 700, 600]
  pos.forEach((v, i) => dv.setUint16(28 + i * 2, v, true))
  for (let i = 0; i < vc; i++) dv.setUint16(28 + posBytes + i * 2, 14 * 256 + seedLow, true)
  const io = 28 + posBytes + seedBytes + pad
  ;[0, 1, 2].forEach((v, i) => dv.setUint32(io + i * 4, v, true))
  return buf
}
{
  const school = buildTile('0_0', lod2Tile(4 * 16 + 7))
  check('LOD2 用途7は学校汎用に寄る', publicKindFromSeed2(school.seed2[0]) === PF_SCHOOL)
  const gov = buildTile('0_0', lod2Tile(4 * 16 + 8))
  check('LOD2 用途8は官公庁に寄る', publicKindFromSeed2(gov.seed2[0]) === PF_GOVERNMENT_OFFICE)
}

// ---- シェーダー接続（文字列検査。コンパイルはプレビュー/ビルドで確認） ----
{
  const mat = readFileSync('apps/client/src/game/world/buildingMaterial.ts', 'utf8')
  const glsl = readFileSync('apps/client/src/game/world/publicFacilities/facade.glsl.ts', 'utf8')
  check('公共施設スタイル17〜28が定義されている',
    mat.includes('style >= 17') && glsl.includes('publicStyleForKind'))
  check('公共施設では busy=0（繁華街広告を止める）', mat.includes('busy = 0.0'))
  check('公共施設では店舗・バルコニーを戻さない', mat.includes('shops = 0.0; balcony = 0.0'))
  check('低画質でも上描きが共通（LITE分岐の外）',
    mat.indexOf('publicFacadeOverlay(') > mat.indexOf('#endif'))
  check('消防車庫は正面のみ', glsl.includes('publicFrontFace') && glsl.includes('style == 21 && front'))
  check('交番赤色灯は emissive のみ', glsl.includes('kind == 12') && !glsl.includes('PointLight'))
  check('夜間残存点灯がシェーダーにある', glsl.includes('publicNightResidual'))
}

console.log(failures === 0 ? '全て合格' : `${failures} 件失敗`)
process.exit(failures === 0 ? 0 : 1)
