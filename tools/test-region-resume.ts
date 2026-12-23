/**
 * 地域再読み込みをまたぐ継続状態（regionResume.ts）の保存・復元検証。
 * - 正常な保存が往復する（仕事・ナビ・高速入場地点・車両まわり）
 * - 版違い・壊れたJSON・期限切れ・別アカウントは捨てる（例外にしない）
 * - 部分的に壊れた項目はその項目だけ落として他は活かす
 * - take は読んだら消す（二重復元防止）
 * - 目的地まわりの追加常駐中心が取り出せる
 * 使い方: node tools/test-region-resume.ts
 */
import {
  REGION_RESUME_TTL_MS,
  parseRegionResume,
  peekRegionResume,
  resumeExtraCenters,
  saveRegionResume,
  takeRegionResume,
  type RegionResume,
} from '../apps/client/src/game/regionResume.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

class FakeStorage {
  map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

const now = 1_800_000_000_000
const sample: Omit<RegionResume, 'version' | 'savedAt'> = {
  userId: 'tester',
  job: {
    id: 42, kind: 'taxi', state: 'active',
    pickup: { x: 100, y: 5, z: -200, edgeId: 123, s: 45, name: '中央通り', address: '東京都千代田区丸の内一丁目' },
    dropoff: { x: -30000, y: 12, z: 25000, edgeId: 456, s: 10, name: '県道1号', address: '埼玉県さいたま市大宮区' },
    routeM: 42000, baseCoins: 126000, estSec: 3600,
    mode: 'legal', phase: 'dropoff', targetSec: 3900,
    elapsedSec: 1800, violations: 2, accidents: 1,
    autoM: 8000, autoUsed: true, offerRemainSec: 0,
  },
  nav: { dest: { edgeId: 456, s: 10, x: -30000, z: 25000, name: '配達地点（県道1号）' }, autopilot: true },
  highway: { entry: { x: 1000, z: 2000 }, noticeShown: true },
  camera: 'far',
  lightsOn: false,
  indicator: -1,
  hazard: true,
  autopilotSpeed: 25,
  drivingCoinSec: 37,
  chatCooldownUntilMs: now + 30_000,
  memoryStage: 2,
}

// 往復
{
  const storage = new FakeStorage()
  saveRegionResume(sample, now, storage)
  const back = peekRegionResume(now + 10_000, 'tester', storage)
  check('保存が往復する', back !== null && back.job?.id === 42 && back.job.phase === 'dropoff')
  check('一都三県級の座標が通る', back?.job?.dropoff.x === -30000 && back?.nav?.dest.z === 25000)
  check('高速入場地点・車両状態が残る',
    back?.highway?.entry?.x === 1000 && back.camera === 'far' && back.lightsOn === false &&
    back.indicator === -1 && back.hazard === true && back.drivingCoinSec === 37)
  check('peek は消さない', peekRegionResume(now + 10_000, 'tester', storage) !== null)
  const taken = takeRegionResume(now + 10_000, 'tester', storage)
  check('take で読める', taken?.job?.autoUsed === true)
  check('take 後は消える', takeRegionResume(now + 10_000, 'tester', storage) === null)
  const centers = resumeExtraCenters(taken)
  check('追加常駐中心は目的地＋集荷＋配達の3点', centers.length === 3 &&
    centers.some((c) => c.x === -30000) && centers.some((c) => c.x === 100))
}

// 捨てる条件
{
  const storage = new FakeStorage()
  saveRegionResume(sample, now, storage)
  const raw = [...storage.map.values()][0]
  check('期限切れは捨てる', parseRegionResume(raw, now + REGION_RESUME_TTL_MS + 1, 'tester') === null)
  check('別アカウントは捨てる', parseRegionResume(raw, now, 'someone-else') === null)
  check('userId 不明なら照合しない', parseRegionResume(raw, now, '') !== null)
  check('壊れたJSONは捨てる', parseRegionResume('{oops', now) === null)
  check('空は捨てる', parseRegionResume(null, now) === null)
  const v0 = JSON.stringify({ ...JSON.parse(raw), version: 0 })
  check('古い版は捨てる', parseRegionResume(v0, now, 'tester') === null)
  const future = JSON.stringify({ ...JSON.parse(raw), savedAt: now + 10 * 60_000 })
  check('未来すぎる保存は捨てる', parseRegionResume(future, now, 'tester') === null)
}

// 部分的に壊れた項目
{
  const storage = new FakeStorage()
  saveRegionResume(sample, now, storage)
  const obj = JSON.parse([...storage.map.values()][0])
  obj.job.pickup.x = 'bad'
  obj.nav.dest.edgeId = -5
  obj.highway.entry = { x: 999_999, z: 0 }
  obj.camera = 'orbit'
  obj.memoryStage = 99
  const back = parseRegionResume(JSON.stringify(obj), now, 'tester')
  check('壊れた仕事だけ落ちる', back !== null && back.job === null)
  check('壊れたナビだけ落ちる', back !== null && back.nav === null)
  check('範囲外の入場地点は null 化', back?.highway?.entry === null && back.highway.noticeShown === true)
  check('未知のカメラは chase へ', back?.camera === 'chase')
  check('メモリ段階は範囲内へ丸める', back?.memoryStage === 0)
  check('追加常駐中心は空になる', resumeExtraCenters(back).length === 0)
}

// 仕事もナビも無い保存（通常の地域再読み込み）
{
  const storage = new FakeStorage()
  saveRegionResume({
    ...sample, job: null, nav: null, highway: null, autopilotSpeed: 0,
  }, now, storage)
  const back = takeRegionResume(now + 5000, 'tester', storage)
  check('仕事なしでも車両状態は残る', back !== null && back.job === null && back.camera === 'far')
}

console.log(failures ? `\n${failures}件失敗` : '\n全て合格')
process.exit(failures ? 1 : 0)
