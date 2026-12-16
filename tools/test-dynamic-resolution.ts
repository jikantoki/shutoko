/**
 * 動的解像度（DynamicResolution）の検証。
 * 60fps を下回ると解像度を下げ始めること、倍率が0.05刻みで
 * 描画先の再確保回数が抑えられること、境目で振動しないことを確認する。
 *
 * 使い方: node tools/test-dynamic-resolution.ts
 */
import { DynamicResolution, QUALITY } from '../apps/client/src/game/quality.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// 60fps ちょうど（16.7ms）では解像度を変えない（黒いチラ付きの境目対策）
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 3600; i++) if (d.update(16.7, QUALITY.high)) changes++
  assert(changes === 0 && d.scale === 1, `60fps維持で変更なし（変更${changes}回・倍率${d.scale}）`)
}

// 重い（25ms＝40fps）状態が続くと下限まで下がるが、変更は0.05刻みで回数が限られる
{
  const d = new DynamicResolution()
  const scales: number[] = []
  for (let i = 0; i < 3600; i++) if (d.update(25, QUALITY.high)) scales.push(d.scale)
  assert(d.scale === QUALITY.high.minResolutionScale, `重い状態で下限まで下がる（倍率${d.scale}）`)
  assert(
    scales.every((s) => Math.abs(s / 0.05 - Math.round(s / 0.05)) < 1e-9),
    `倍率は0.05刻み（${scales.map((s) => s.toFixed(2)).join(' → ')}）`,
  )
  assert(scales.length <= 8, `下限までの変更回数が限られる（${scales.length}回）`)
}

// 余力がある最高画質では上限1.5まで上がるが、変更回数は限られる
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 7200; i++) if (d.update(10, QUALITY.ultra, 1.5, 5)) changes++
  assert(d.scale === 1.5, `余力で上限まで上がる（倍率${d.scale}）`)
  assert(changes <= 10, `上限までの変更回数が限られる（${changes}回）`)
}

// 負荷が境目を行き来しても、短時間に上下を繰り返さない
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 3600; i++) {
    const frameMs = Math.floor(i / 300) % 2 === 0 ? 22 : 12
    if (d.update(frameMs, QUALITY.high, 1, 8)) changes++
  }
  assert(changes <= 12, `境目の負荷でも変更が暴れない（60秒で${changes}回・倍率${d.scale.toFixed(2)}）`)
}

console.log('全て合格')
