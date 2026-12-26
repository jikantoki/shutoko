/**
 * K3 ヒーローJCT上書き（heroJct.ts の純粋関数＋登録簿）の検証。
 * 半径減衰、橋脚間隔・形式の内/外、遮音壁区間・案内標識移動の決定性、
 * 半径外で従来と完全一致すること（上書きが返らない）を数値で確かめる。
 * 実画面の見え方・実データタイルの有無は検証しない（未確認として残す）。
 *
 * 使い方: node tools/test-k3-hero-jct.ts
 */
import { readFileSync } from 'node:fs'
import {
  HERO_JCT_DENSE_STRENGTH,
  heroJctBarrierSection,
  heroJctGirderDepth,
  heroJctGirderKind,
  heroJctGuideSignShift,
  heroJctOverrideAt,
  heroJctPierKind,
  heroJctQualityFor,
  heroJctStrength,
} from '../apps/client/src/game/world/heroJct.ts'
import {
  HERO_JCT_SITES,
  LANDMARKS,
} from '../apps/client/src/game/world/landmarkRegistry.ts'
import {
  GIRDER_DEPTH_BOUNDS,
  GIRDER_HAUNCH_AMP,
  PIER_STEP,
  girderDepthAt,
  girderKindForEdge,
  pierKind,
} from '../apps/client/src/game/world/roadStructures.ts'
import { TOLL_BOOTHS } from '../apps/client/src/game/world/tollBoothsData.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// ---- 登録簿: JCT型が増え、港北JCTが1件だけ登録されている ----
{
  const types = new Set(LANDMARKS.map((l) => l.type))
  check(`ランドマーク型は12種（従来11＋jct）: ${[...types].join(',')}`,
    types.size === 12 && types.has('jct'))
  const jcts = LANDMARKS.filter((l) => l.type === 'jct')
  check('JCT型は横浜港北JCTの1件', jcts.length === 1 && jcts[0].name === '横浜港北JCT')
  check('座標は K13 固定点の概算 35.5174, 139.5924',
    jcts[0].lat === 35.5174 && jcts[0].lon === 139.5924)
  check('hide は付けない（PLATEAU の建物を消さない）', jcts[0].hide === undefined)
  check('HERO_JCT_SITES に解決済み1件', HERO_JCT_SITES.length === 1
    && HERO_JCT_SITES[0].name === '横浜港北JCT')
  const p = HERO_JCT_SITES[0].params
  check(`半径 ${p.radius}m・core ${p.coreRadius}m（core<半径）`,
    p.coreRadius > 0 && p.coreRadius < p.radius)
  check(`橋脚間隔 ${p.pierStep}m は従来${PIER_STEP}mの約数`,
    PIER_STEP % p.pierStep === 0 && p.pierStep < PIER_STEP)
  check('パラメータは上限内（太さ・桁高・標識移動・被覆率）',
    p.pierScale > 1 && p.pierScale <= 1.4
    && p.girderDepthScale > 1 && p.girderDepthScale <= 1.35
    && p.guideSignUpstreamM > 0 && p.guideSignUpstreamM <= 20
    && p.barrier.coverage > 0 && p.barrier.coverage <= 1
    && p.barrier.sectionLength >= 4)
  // 既存データとの照合: 港北料金所（OSM由来の tollBoothsData）が
  // 中心から core 内にある（概算座標が大きく外れていない傍証。
  // ただし料金所＝JCT中心ではないため精密化の根拠にはしない）
  const site = HERO_JCT_SITES[0]
  const kohoku = TOLL_BOOTHS.filter((t) => t.name === '港北')
  const dMin = Math.min(...kohoku.map((t) => Math.hypot(t.x - site.x, t.z - site.z)))
  check(`港北料金所 ${kohoku.length}件が中心から最短${dMin.toFixed(0)}m（core ${p.coreRadius}m内）`,
    kohoku.length > 0 && dMin < p.coreRadius)
}

// ---- 収録範囲: metro-expanded の矩形・対象市に横浜が入る ----
// （タイル自体の生成・配信はこの作業の対象外で未確認。ここでは
// tools/area.json の範囲定義だけを確かめる）
{
  const area = JSON.parse(readFileSync(new URL('./area.json', import.meta.url), 'utf8'))
  const prof = area.profiles['metro-expanded']
  const [lat0, lon0, lat1, lon1] = prof.road
  check('metro-expanded は production で横浜市を含む',
    prof.status === 'production' && prof.cities.includes('横浜市'))
  check(`港北JCT概算座標は道路範囲 [${lat0}..${lat1}]x[${lon0}..${lon1}] の内側`,
    35.5174 > lat0 && 35.5174 < lat1 && 139.5924 > lon0 && 139.5924 < lon1)
}

// ---- 画質段階: 高以上=全部、中=部分、低/lite=無効 ----
check('画質段階（詳細半径500/900/1400/2000・lite）',
  heroJctQualityFor(500, false) === 'off'
  && heroJctQualityFor(900, false) === 'mid'
  && heroJctQualityFor(1400, false) === 'high'
  && heroJctQualityFor(2000, false) === 'high'
  && heroJctQualityFor(2000, true) === 'off')

const site = HERO_JCT_SITES[0]
const p = site.params
const at = (d: number, q: 'off' | 'mid' | 'high') =>
  heroJctOverrideAt(HERO_JCT_SITES, site.x + d, site.z, q)

// ---- 半径減衰: core内1、半径で0、単調減少 ----
{
  let mono = true
  let prev = Infinity
  for (let d = 0; d <= p.radius + 100; d += 5) {
    const s = heroJctStrength(p, d)
    if (s > prev + 1e-9) mono = false
    prev = s
  }
  check('効きは距離に対して単調非増加', mono)
  check('core内は全力（1）', heroJctStrength(p, 0) === 1 && heroJctStrength(p, p.coreRadius) === 1)
  check('半径ちょうど・外側は0', heroJctStrength(p, p.radius) === 0
    && heroJctStrength(p, p.radius + 500) === 0)
  const midD = (p.coreRadius + p.radius) / 2
  check(`減衰の中点 ${midD}m で効き約0.5 (${heroJctStrength(p, midD).toFixed(3)})`,
    Math.abs(heroJctStrength(p, midD) - 0.5) < 0.01)
}

// ---- 半径外・off では上書きが返らない（＝従来表示と完全一致） ----
{
  check('半径外は null（高画質でも）',
    at(p.radius, 'high') === null && at(p.radius + 1, 'high') === null
    && heroJctOverrideAt(HERO_JCT_SITES, site.x + 5000, site.z + 5000, 'high') === null)
  check('off は中心でも null', at(0, 'off') === null)
  const out = at(p.radius + 100, 'high')
  check('半径外は橋脚形式・桁・遮音壁・標識とも従来値',
    heroJctPierKind(out, 7, 10.5, 'round') === 'round'
    && heroJctGirderKind(out, 10.5, 'steel') === 'steel'
    && heroJctGirderDepth(out, 0.9, true, 'box') === 0.9
    && heroJctBarrierSection(out, 7, 1, 100) === null
    && heroJctGuideSignShift(out) === 0)
}

// ---- 中心（高画質）: 全部入り。中画質: 橋脚・桁だけ半分 ----
{
  const hi = at(0, 'high')!
  check(`中心・高画質: 間隔${hi.pierStep}m・太さ${hi.pierScale}倍・桁${hi.girderKind}・深さ${hi.girderDepthScale}倍`,
    hi.pierStep === p.pierStep && hi.pierScale === p.pierScale
    && hi.girderKind === p.girderKind && hi.girderDepthScale === p.girderDepthScale
    && hi.barrier !== null && hi.guideSignUpstreamM === p.guideSignUpstreamM)
  const mid = at(0, 'mid')!
  check('中心・中画質: 間隔・遮音壁・標識は従来、太さ・桁高は半分の効き',
    mid.pierStep === PIER_STEP && mid.barrier === null && mid.guideSignUpstreamM === 0
    && Math.abs(mid.pierScale - (1 + (p.pierScale - 1) / 2)) < 1e-9
    && Math.abs(mid.girderDepthScale - (1 + (p.girderDepthScale - 1) / 2)) < 1e-9
    && mid.pierKinds !== null && mid.girderKind === p.girderKind)
  // 減衰の縁: 離散切替は閾値未満で切れ、連続量は弱く残る
  const edge = at(p.radius - 10, 'high')!
  check(`半径の縁（効き${edge.strength.toFixed(3)}）: 形式・区間・標識は切れ、太さは僅かに残る`,
    edge.pierKinds === null && edge.girderKind === null && edge.barrier === null
    && edge.guideSignUpstreamM === 0 && edge.pierStep === PIER_STEP
    && edge.pierScale > 1 && edge.pierScale < 1.02)
}

// ---- 橋脚間隔: RoadBuilder の配置規則（36m格子＋追加候補）の再現 ----
{
  // 中心を通る直線エッジを想定し、s 位置ごとの上書きで置く位置を数える
  const positions = (x0: number, len: number, q: 'mid' | 'high'): number[] => {
    const out: number[] = []
    for (let s = 0; s < len; s += PIER_STEP) out.push(s)
    if (q === 'high') {
      // RoadBuilder と同じく、追加候補は位置そのもので判定する
      for (let s = 0; s < len; s += 6) {
        if (s % PIER_STEP === 0) continue
        const ov = heroJctOverrideAt(HERO_JCT_SITES, x0 + s, site.z, q)
        if (ov && ov.pierStep < PIER_STEP && s % ov.pierStep === 0) out.push(s)
      }
    }
    return out.sort((a, b) => a - b)
  }
  const inside = positions(site.x - 180, 360, 'high') // 全区間が core〜減衰内
  const gapsIn = inside.slice(1).map((v, i) => v - inside[i])
  check(`半径内360mの橋脚 ${inside.length}本（従来10本）・最小間隔${Math.min(...gapsIn)}m`,
    inside.length > 10 && Math.min(...gapsIn) === p.pierStep)
  const outside = positions(site.x + p.radius + 100, 360, 'high')
  check(`半径外360mの橋脚 ${outside.length}本（従来どおり36m間隔）`,
    outside.length === 10 && outside.every((v, i) => v === i * PIER_STEP))
  const midQ = positions(site.x - 180, 360, 'mid')
  check('中画質は半径内でも間隔を詰めない', midQ.length === 10)
  // 増分の上限: 1kmあたり追加は最大でも 1000/18-1000/36 本程度
  const perKm = positions(site.x - 500, 1000, 'high').length
  check(`中心を通る1kmでも橋脚 ${perKm}本以下（上限${Math.ceil(1000 / p.pierStep) + 1}本）`,
    perKm <= Math.ceil(1000 / p.pierStep) + 1)
  // 追加は効きが十分な所だけ（減衰の外側では増えない）
  const fringe = positions(site.x + p.radius - 72, 360, 'high')
  check('減衰の外側〜半径外では追加橋脚なし（36m格子のみ）',
    fringe.every((v) => v % PIER_STEP === 0))
  check(`追加の効き下限は ${HERO_JCT_DENSE_STRENGTH}`, HERO_JCT_DENSE_STRENGTH > 0.35)
}

// ---- 橋脚形式: 内は候補（幅広）／壁式（狭い）、外は従来 pierKind ----
{
  const hi = at(0, 'high')
  const kinds = new Set<string>()
  for (let id = 0; id < 2000; id++) kinds.add(heroJctPierKind(hi, id, 10.5, 'round'))
  check(`半径内・幅10.5mの形式は候補のみ: ${[...kinds].join(',')}`,
    [...kinds].every((k) => (p.pierKinds as readonly string[]).includes(k)) && kinds.size === 2)
  check('半径内・狭いランプ（幅6m）は壁式',
    [0, 1, 2, 3].every((id) => heroJctPierKind(hi, id, 6, 'round') === 'wall'))
  check('形式選択は決定的（エッジごと）',
    heroJctPierKind(hi, 42, 10.5, 'round') === heroJctPierKind(hi, 42, 10.5, 't'))
  // 外では従来 pierKind の分布そのまま
  const out = at(p.radius + 50, 'high')
  let same = true
  for (let id = 0; id < 500; id++) {
    const base = pierKind(9, 10.5, (id % 100) / 100)
    if (heroJctPierKind(out, id, 10.5, base) !== base) same = false
  }
  check('半径外の形式は従来 pierKind と一致', same)
}

// ---- 桁: 形式上書きと深さ倍率（K1 上限で頭打ち・狭幅ガード） ----
{
  const hi = at(0, 'high')
  check('半径内・幅10.5mは登録形式（箱桁）',
    heroJctGirderKind(hi, 10.5, 'steel') === 'box')
  check('半径内でも幅6.5m未満は K1 ガードで鋼桁のまま',
    heroJctGirderKind(hi, 6, 'steel') === 'steel')
  let bounded = true
  let deeper = 0
  let total = 0
  for (let id = 0; id < 200; id += 7) {
    for (let s = 36; s <= 684; s += 12) {
      const base = girderDepthAt(id, s, 0, 720, true, 'box', true)
      const d = heroJctGirderDepth(hi, base, true, 'box')
      const cap = GIRDER_DEPTH_BOUNDS.motorway.max * (1 + GIRDER_HAUNCH_AMP.box)
      if (d < base - 1e-9 || d > cap + 1e-9) bounded = false
      if (d > base + 1e-9) deeper++
      total++
    }
  }
  check(`桁高は K1 上限内で単調に深くなる（深くなった ${deeper}/${total}）`,
    bounded && deeper > total * 0.5)
  check('K1 形式選択（半径外の基準）は従来どおり',
    girderKindForEdge(3, true, 6) === 'steel')
}

// ---- 遮音壁区間: 決定的・被覆率どおり・素材は登録値 ----
{
  const hi = at(0, 'high')
  let present = 0
  let total = 0
  let deterministic = true
  let kindOk = true
  for (let id = 0; id < 400; id++) {
    for (const side of [-1, 1]) {
      for (let s = 0; s < 4800; s += p.barrier.sectionLength) {
        const a = heroJctBarrierSection(hi, id, side, s + 1)
        const b = heroJctBarrierSection(hi, id, side, s + p.barrier.sectionLength - 1)
        if (JSON.stringify(a) !== JSON.stringify(b)) deterministic = false
        if (a?.kind !== p.barrier.kind) kindOk = false
        if (a?.present) present++
        total++
      }
    }
  }
  const cov = present / total
  check(`遮音壁被覆率 ${cov.toFixed(3)}（登録 ${p.barrier.coverage}±0.03）`,
    Math.abs(cov - p.barrier.coverage) < 0.03)
  check('遮音壁区間は区間内で不変・決定的（piece分割で一致）', deterministic)
  check('遮音壁素材は登録値（金属パネル）', kindOk)
  check('中画質・半径外は遮音壁上書きなし（従来抽選）',
    heroJctBarrierSection(at(0, 'mid'), 1, 1, 0) === null
    && heroJctBarrierSection(at(p.radius + 10, 'high'), 1, 1, 0) === null)
}

// ---- 案内標識: 手前移動は半径内・高画質だけ、距離で減衰 ----
{
  const shifts = [0, 100, p.coreRadius, 320, 400, p.radius - 5].map(
    (d) => heroJctGuideSignShift(at(d, 'high')))
  check(`標識移動量は core内${shifts[0]}mから減衰: ${shifts.map((v) => v.toFixed(1)).join('→')}`,
    shifts[0] === p.guideSignUpstreamM
    && shifts.every((v, i) => i === 0 || v <= shifts[i - 1] + 1e-9)
    && shifts[shifts.length - 1] === 0)
  check('標識移動は決定的で上限内',
    heroJctGuideSignShift(at(0, 'high')) === heroJctGuideSignShift(at(0, 'high'))
    && shifts.every((v) => v >= 0 && v <= 20))
  check('中画質・半径外は標識を動かさない',
    heroJctGuideSignShift(at(0, 'mid')) === 0
    && heroJctGuideSignShift(at(p.radius + 10, 'high')) === 0)
}

// ---- 配線の静的確認（パラメータ接続であって形状分岐でないこと） ----
{
  const read = (rel: string) =>
    readFileSync(new URL(`../apps/client/src/game/${rel}`, import.meta.url), 'utf8')
  const rb = read('world/RoadBuilder.ts')
  check('RoadBuilder が heroJct のパラメータ関数を通す',
    rb.includes("from './heroJct.ts'") && rb.includes('heroJctOverrideAt(')
    && rb.includes('heroJctPierKind(') && rb.includes('heroJctGirderKind(')
    && rb.includes('heroJctGirderDepth(') && rb.includes('heroJctBarrierSection(')
    && rb.includes('setHeroJctQuality('))
  const gs = read('world/GuideSigns.ts')
  check('GuideSigns が緑看板だけを手前へ寄せる',
    gs.includes('heroJctGuideSignShift(') && gs.includes("spec.kind === 'green'")
    && gs.includes('setHeroJctQuality('))
  const lm = read('world/Landmarks.ts')
  check('Landmarks は jct 型に専用形状を作らない', lm.includes("case 'jct':"))
  const game = read('Game.ts')
  check('Game の接続は essential hook のみ（画質段階の受け渡し）',
    game.includes('heroJctQualityFor(this.quality.detailRadius, this.quality.lite)')
    && game.includes('this.roads.setHeroJctQuality(')
    && game.includes('this.guideSigns?.setHeroJctQuality('))
}

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
