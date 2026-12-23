/**
 * 動的解像度（DynamicResolution）の検証。
 * 60fps を下回ると解像度を下げ始めること、倍率が0.05刻みで
 * 描画先の再確保回数が抑えられること、境目で振動しないことを確認する。
 *
 * 使い方: node tools/test-dynamic-resolution.ts
 */
import { DynamicResolution, QUALITY, preserveDrawingBufferFor } from '../apps/client/src/game/quality.ts'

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

// 負荷が境目を行き来しても、短時間に上下を繰り返さない（GPU も重い条件）
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 3600; i++) {
    const frameMs = Math.floor(i / 300) % 2 === 0 ? 22 : 12
    if (d.update(frameMs, QUALITY.high, 1, 18)) changes++
  }
  assert(changes <= 8, `境目の負荷でも変更が暴れない（60秒で${changes}回・倍率${d.scale.toFixed(2)}）`)
}

// 単発の長いフレーム（読み込み・コンパイル等のスパイク）では下げない。
// 下げると描画先の再確保でもう1回スパイクを作るため
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 3600; i++) {
    const frameMs = i % 60 === 0 ? 100 : 16.7
    if (d.update(frameMs, QUALITY.high, 1, 12)) changes++
  }
  assert(changes === 0 && d.scale === 1, `単発スパイクでは下げない（変更${changes}回・倍率${d.scale}）`)
}

// CPU 律速（GPU 実時間は目標内、フレーム時間だけ長い）では下げない。
// 内部解像度を下げても速くならず、再確保だけが繰り返されるため
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 3600; i++) if (d.update(25, QUALITY.high, 1, 8)) changes++
  assert(changes === 0 && d.scale === 1, `CPU律速では下げない（変更${changes}回・倍率${d.scale}）`)
}

// GPU も重い場合は従来どおり下げる（CPU 律速の判定で下げを止めすぎない）
{
  const d = new DynamicResolution()
  let changes = 0
  for (let i = 0; i < 3600; i++) if (d.update(25, QUALITY.high, 1, 20)) changes++
  assert(d.scale === QUALITY.high.minResolutionScale, `GPUも重ければ下限まで下がる（変更${changes}回・倍率${d.scale}）`)
}

// 描画バッファの保持はポストプロセスのある高・最高だけ（低・中はコピーコスト回避）
{
  assert(!preserveDrawingBufferFor(QUALITY.low), '低では描画バッファを保持しない')
  assert(!preserveDrawingBufferFor(QUALITY.mid), '中では描画バッファを保持しない')
  assert(preserveDrawingBufferFor(QUALITY.high), '高では描画バッファを保持する')
  assert(preserveDrawingBufferFor(QUALITY.ultra), '最高では描画バッファを保持する')
}

console.log('全て合格')

{
  const d = new DynamicResolution()
  d.scale = 0.8
  for (let i = 0; i < 180; i++) d.update(8, QUALITY.high, 1, 22)
  assert(d.scale === 0.8, 'GPU が重い間は CPU が軽くても上げない')
  for (let i = 0; i < 180; i++) d.update(30, QUALITY.high, 1, 6)
  assert(d.scale === 0.8, 'GPU が軽い間は CPU 負荷で下げない')
  for (let i = 0; i < 180; i++) d.update(30, QUALITY.high, 1, null)
  assert(d.scale < 0.8, 'GPU 計測消失時はフレーム時間へ戻す')
}
