/**
 * エスコートライトの位相・速度・区間定義のテスト。
 * 使い方: node tools/test-escort-lights.ts
 */
import {
  escortBrightness,
  escortChainLengthM,
  escortChainOffsets,
  escortFrontM,
  escortGroupPeriodM,
  escortLampPositionsM,
  escortPhaseM,
  escortPulse,
  escortRelativeSpeedMs,
  kmhToMs,
  msToKmh,
} from '../apps/client/src/game/world/roadEquipment/escortPhase.ts'
import {
  ESCORT_ROUTES,
  escortChainTotalM,
  escortEffectiveRangeM,
  headingVector,
  selectEscortChain,
  type EscortEdgeLike,
} from '../apps/client/src/game/world/roadEquipment/escortLightRoutes.ts'
import { lonLatToLocal } from '../packages/shared/src/geo.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps

// ---- km/h → m/s 変換 ----
check('60km/h = 16.666...m/s', near(kmhToMs(60), 60 / 3.6, 1e-12))
check('36km/h = 10m/s', near(kmhToMs(36), 10))
check('m/s → km/h が逆変換', near(msToKmh(kmhToMs(80)), 80))

// ---- 位相速度: 60km/h = 16.666...m/s なので10秒で166.7m、36秒で600m進む ----
check('60km/h誘導・10秒で山は166.7m先', near(escortFrontM(10, 60), (60 / 3.6) * 10, 1e-9))
check('60km/h誘導・36秒で山は600m先', near(escortFrontM(36, 60), 600, 1e-9))
check('36km/h誘導・10秒で山は100m先', near(escortFrontM(10, 36), 100))
// 位相が同じ場所は時刻とともに誘導速度で移動する（s - v*t = 一定）
{
  const cfg = { guideSpeedKmh: 60, spacingM: 8, simultaneous: 2, groupGapM: 24 }
  const s0 = 500
  const b0 = escortBrightness(s0, 0, cfg)
  const moved = escortFrontM(10, 60)
  check('10秒後に166.7m先で同じ明るさ', near(escortBrightness(s0 + moved, 10, cfg), b0, 1e-9))
  check('位相 = s - v*t', near(escortPhaseM(500, 10, 60), 500 - (60 / 3.6) * 10, 1e-9))
}

// ---- 発光パターン: 同時点灯・群間隔・立ち上がり/減衰 ----
{
  // 間隔8m・同時2灯・群間隔24m → 群幅24m、周期48m
  check('周期 = (同時+1)*間隔 + 群間隔', escortGroupPeriodM(8, 2, 24) === 48)
  check('群の中心は最大輝度', near(escortPulse(12, 8, 2, 24), 1))
  check('群間隔の中は消灯', escortPulse(36, 8, 2, 24) === 0)
  check('立ち上がりは単調', escortPulse(2, 8, 2, 24) < escortPulse(6, 8, 2, 24))
  check('減衰は単調', escortPulse(18, 8, 2, 24) > escortPulse(22, 8, 2, 24))
  check('周期で繰り返す', near(escortPulse(12, 8, 2, 24), escortPulse(12 + 48 * 7, 8, 2, 24)))
  check('負の位相でも壊れない', near(escortPulse(-36, 8, 2, 24), escortPulse(12, 8, 2, 24)))
  // 隣接2灯一組: 間隔ごとに並んだ灯のうち、明るい（>0.5）灯が2灯前後ある
  const cfg = { guideSpeedKmh: 60, spacingM: 8, simultaneous: 2, groupGapM: 24 }
  for (const t of [0, 0.3, 1.7, 5.25]) {
    const lit = escortLampPositionsM(0, 480, 8).filter((s) => escortBrightness(s, t, cfg) > 0.5).length
    // 480m / 周期48m = 10群、各群2灯前後
    check(`t=${t} で明るい灯は群あたり2灯前後（実測${lit}）`, lit >= 10 && lit <= 30)
  }
}

// ---- 相対速度の符号（停車/40/60/80km/h、誘導60km/h） ----
check('停車中は光が前方へ流れる（正）', escortRelativeSpeedMs(0, 60) > 0)
check('40km/hでは光が前方へ離れる（正）', escortRelativeSpeedMs(40, 60) > 0)
check('60km/hでは静止して見える（0）', near(escortRelativeSpeedMs(60, 60), 0))
check('80km/hではパターンを追い越す（負）', escortRelativeSpeedMs(80, 60) < 0)

// ---- fps 非依存: 30/60/120fps で同じ時刻の強度が一致 ----
{
  const cfg = { guideSpeedKmh: 60, spacingM: 8, simultaneous: 2, groupGapM: 24 }
  const atFps = (fps: number, tTarget: number) => {
    // フレーム時刻を刻んで tTarget ちょうどのフレームの強度を取る
    const frames = Math.round(tTarget * fps)
    return escortBrightness(123.4, frames / fps, cfg)
  }
  const b30 = atFps(30, 2.5)
  const b60 = atFps(60, 2.5)
  const b120 = atFps(120, 2.5)
  check('30/60/120fpsで同じ時刻の強度が一致', near(b30, b60, 1e-12) && near(b60, b120, 1e-12))
}

// ---- 位相連続性: エッジ/タイル境界を跨いでも s が通算され、強度が跳ばない ----
{
  const lengths = [300, 250, 400]
  const offsets = escortChainOffsets(lengths)
  check('チェーン累積距離は通算', offsets[0] === 0 && offsets[1] === 300 && offsets[2] === 550)
  check('チェーン全長', escortChainLengthM(lengths) === 950)
  const cfg = { guideSpeedKmh: 60, spacingM: 8, simultaneous: 2, groupGapM: 24 }
  // エッジ1の末尾（s=300）とエッジ2の先頭（s=300）は同じ s なので強度一致。
  // 境界の前後1cmでも強度差はごく小さい（リセットされれば大きく跳ぶ）
  const before = escortBrightness(299.99, 3.3, cfg)
  const after = escortBrightness(300.01, 3.3, cfg)
  check('エッジ境界で強度が連続', Math.abs(before - after) < 0.01)
  // 灯具位置は境界を跨いでも間隔一定（境界で周期がリセットされない）
  const lamps = escortLampPositionsM(0, 950, 8)
  check('灯具間隔は境界を跨いでも一定', lamps.every((s, i) => i === 0 || near(s - lamps[i - 1], 8, 1e-9)))
}

// ---- 区間定義は実在2区間のみ ----
check('区間は2件だけ', ESCORT_ROUTES.length === 2)
check('3号渋谷線下り池尻〜三軒茶屋がある', ESCORT_ROUTES.some((r) => r.sectionId === 'shuto-3-ikejiri-sangenjaya-down'))
check('アクアライン上り浮島JCTがある', ESCORT_ROUTES.some((r) => r.sectionId === 'aqualine-ukishima-up'))
check('全区間に根拠資料がある', ESCORT_ROUTES.every((r) => r.source.includes('https://')))
check('仮値が明示されている', ESCORT_ROUTES.every((r) => r.provisional.length > 0))
{
  const shuto = ESCORT_ROUTES[0]
  check('3号は縦長・隣接2灯（公式資料）', shuto.shape === 'vertical' && shuto.simultaneous === 2)
  const aqua = ESCORT_ROUTES[1]
  check('アクアラインは青LED', aqua.color[2] > aqua.color[0] && aqua.color[2] > aqua.color[1])
  check('アクアラインは末尾から約1km', escortEffectiveRangeM(aqua, 3000).startM === 2000)
  check('チェーンが短ければ全体を使う', escortEffectiveRangeM(aqua, 600).startM === 0)
}

// ---- エッジ列の特定: 対向車線・別路線・ランプを混ぜない ----
{
  const route = ESCORT_ROUTES[0]
  const [hx, hz] = headingVector(route.headingDeg)
  const [ox, oz] = lonLatToLocal(route.fromLonLat[0], route.fromLonLat[1])
  // 進行方向へ200mずつ3本つながった本線（中間は名前なし）＋対向＋ランプ＋別路線
  const mk = (
    id: number,
    alongM: number,
    lateralM: number,
    dirSign: 1 | -1,
    name: string,
    link = false,
    next: number[] = [],
    prev: number[] = [],
  ): EscortEdgeLike => {
    const cx = ox + hx * alongM - hz * lateralM
    const cz = oz + hz * alongM + hx * lateralM
    const dx = hx * dirSign * 100
    const dz = hz * dirSign * 100
    return {
      id,
      kind: 'motorway',
      link,
      name,
      ref: '',
      cx,
      cz,
      length: 200,
      xs: [cx - dx, cx + dx],
      zs: [cz - dz, cz + dz],
      next,
      prev,
    }
  }
  const edges: EscortEdgeLike[] = [
    mk(1, 100, 0, 1, '首都高速3号渋谷線', false, [2], []),
    mk(2, 300, 0, 1, '', false, [3], [1]), // 名前が欠けた中間エッジ
    mk(3, 500, 0, 1, '首都高速3号渋谷線', false, [], [2]),
    mk(4, 300, 15, -1, '首都高速3号渋谷線', false, [], []), // 対向車線
    mk(5, 300, -20, 1, '首都高速3号渋谷線', true, [], []), // ランプ
    mk(6, 300, 40, 1, '首都高速2号目黒線', false, [], []), // 別路線（つながっていない）
  ]
  const chain = selectEscortChain(edges, route)
  check('本線3本だけがチェーンになる', chain.length === 3 && chain.map((c) => c.edge.id).join(',') === '1,2,3')
  check('累積距離が通算される', chain[1]?.offsetM === 200 && chain[2]?.offsetM === 400)
  check('チェーン全長600m', escortChainTotalM(chain) === 600)
  // 種（路線名一致）が無ければ何も置かない（無差別配置しない）
  const noSeed = edges.map((e) => ({ ...e, name: '' }))
  check('路線名の種が無ければ空', selectEscortChain(noSeed, route).length === 0)
  // bbox の外の同名エッジは入らない
  const far = mk(7, 5000, 0, 1, '首都高速3号渋谷線')
  check('bbox外は除外', selectEscortChain([...edges, far], route).length === 3)
}

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
