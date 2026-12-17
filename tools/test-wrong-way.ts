/**
 * 一方通行逆走の違反判定のテスト。
 * 逆走した距離が50m以上になったときだけ違反として数え、
 * 切り返しや道を間違えてすぐ戻る短い逆向き走行は数えないことを確認する。
 * 使い方: node tools/test-wrong-way.ts
 */
import {
  WrongWayTracker,
  wrongWaySpeedMps,
  WRONG_WAY_VIOLATION_MIN_M,
} from '../apps/client/src/game/wrongWay.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

/** 一定速度で秒数だけ逆走状態を続け、違反が数えられた回数を返す */
const drive = (t: WrongWayTracker, speed: number | null, sec: number): number => {
  let counted = 0
  const dt = 1 / 60
  for (let elapsed = 0; elapsed < sec; elapsed += dt) {
    if (t.update(speed, dt)) counted++
  }
  return counted
}

// 逆走速度の判定（along: 車の前方と道路の進行方向の内積、speed: 前進速度）
check('逆向きに前進は逆走速度になる', wrongWaySpeedMps(-1, 10) === 10)
check('逆向きに停車中も逆走状態（速度0）', wrongWaySpeedMps(-1, 0) === 0)
check('逆向きに後退で戻る分は負になる', wrongWaySpeedMps(-1, -5) === -5)
check('正しい向きに後退は逆走速度になる', wrongWaySpeedMps(1, -5) === 5)
check('正しい向きに前進は逆走ではない', wrongWaySpeedMps(1, 10) === null)
check('横向き（交差点を横切る）は逆走ではない', wrongWaySpeedMps(0, 10) === null)
check('浅い角度の横切りは逆走ではない', wrongWaySpeedMps(-0.3, 10) === null)

// 50m未満の逆走は数えない
{
  const t = new WrongWayTracker()
  check('49mの逆走では数えない', drive(t, 10, 4.9) === 0)
  check('そのまま51mまで進むと1件数える', drive(t, 10, 0.2) === 1)
  check('同じ逆走を続けても数え直さない', drive(t, 10, 10) === 0)
}

// ちょうど50mで数える
{
  const t = new WrongWayTracker()
  check('50mちょうどで1件数える', t.update(WRONG_WAY_VIOLATION_MIN_M, 1) === true)
}

// 短い逆走をして戻れば数えず、積算もリセットされる
{
  const t = new WrongWayTracker()
  check('30m逆走しても数えない', drive(t, 10, 3) === 0)
  check('離れて3秒経てばリセットされる', drive(t, null, 3.1) === 0)
  check('リセット後の30m逆走も数えない', drive(t, 10, 3) === 0)
  check('続けて20m進んで合計50mで数える', drive(t, 10, 2.1) === 1)
}

// 交差点を横切る短い間（逆走状態でない）は積算が途切れない
{
  const t = new WrongWayTracker()
  drive(t, 10, 3) // 30m
  drive(t, null, 1) // 交差点横断中
  check('交差点を挟んでも積算が続いて50mで数える', drive(t, 10, 2.1) === 1)
}

// 後退で戻った分は差し引かれる
{
  const t = new WrongWayTracker()
  drive(t, 10, 4) // 40m逆走
  drive(t, -10, 3) // 30m戻る（残り10m）
  check('戻った分を差し引くと40m進んでも数えない', drive(t, 10, 3.9) === 0)
  check('さらに進んで50mに達すると数える', drive(t, 10, 0.2) === 1)
}

// 停車中は積算が進まず、リセットもされない
{
  const t = new WrongWayTracker()
  drive(t, 10, 4) // 40m
  check('逆向きのまま10秒停車しても数えない', drive(t, 0, 10) === 0)
  check('停車後に10m進むと数える', drive(t, 10, 1.1) === 1)
}

// 違反を数えた後、離れてから再び逆走すればまた数える
{
  const t = new WrongWayTracker()
  check('最初の50m逆走で数える', drive(t, 10, 5.1) === 1)
  drive(t, null, 3.1)
  check('離れた後の50m逆走でまた数える', drive(t, 10, 5.1) === 1)
}

if (fail > 0) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
