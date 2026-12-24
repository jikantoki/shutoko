/**
 * アスファルト詳細テクスチャ生成のCPUコスト計測。
 * GPU負荷（ms）はここでは測れないため捏造しない。シェーダーの追加は
 * 詳細テクスチャ参照2回（低画質1回）＋解析計算のみで、新規パス・
 * ドローコール・ライトは増えない（docs/r2-muse-asphalt.md の性能節）。
 * 使い方: node tools/bench-r2-asphalt-core.ts
 */
import { detailStats, generateDetailData } from '../apps/client/src/game/world/asphalt/asphaltCore.ts'
import { shaderStats } from '../apps/client/src/game/world/asphalt/asphaltShader.ts'

const runs = 5
const times: number[] = []
for (let i = 0; i < runs; i++) {
  const t0 = performance.now()
  const d = generateDetailData(256)
  times.push(performance.now() - t0)
  if (i === 0) {
    const s = detailStats(d)
    console.log(`詳細テクスチャ 256x256 RGBA = ${(d.data.length / 1024).toFixed(0)}KB（1枚共有、ミップ込み約341KB）`)
    console.log(`チャンネル平均: ${s.mean.map((v) => v.toFixed(3)).join(' / ')}`)
    console.log(`チャンネル標準偏差: ${s.std.map((v) => v.toFixed(3)).join(' / ')}`)
  }
}
times.sort((a, b) => a - b)
console.log(`生成時間 中央値 ${times[Math.floor(runs / 2)].toFixed(1)}ms（起動時1回のみ、毎フレーム確保なし）`)
const ss = shaderStats()
console.log(`シェーダー追加: 路面 ${ss.roadFragmentChars} 文字・詳細参照 ${ss.detailFetchesRoad} 回 / プール ${ss.poolFragmentChars} 文字・詳細参照 1 回`)
console.log('GPU ms は実機計測が必要（目標: 低+0 / 中0.3 / 高0.7 / 最高1.2ms。未実測）')
