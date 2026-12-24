/**
 * 軽スーパーハイトワゴン（スズキ パレットSW）の詳細モデル。
 *
 * 自車・ほかのプレイヤー・車両プレビュー用（LOD0）。大量表示する交通・駐車車両は
 * 従来の軽量モデル（buildTrafficModel）を使い、遠距離は既存のクラスタリング LOD に任せる。
 * 寸法・車軸・タイヤ半径・当たり判定は共通のまま変えない。
 *
 * 構成:
 * - profile.ts … 寸法と曲面定義（側面・前面・後面・ボンネット・ルーフ・ガラス）
 * - body.ts    … ボディシェルとタイヤハウス
 * - glass.ts   … ガラス・ピラー・簡易車内
 * - lamps.ts   … ヘッド／テール／フォグの ASSY（内部構造 + 透明レンズ）
 * - details.ts … グリル・ミラー・ハンドル・スライドドアレール等の細部
 * - wheels.ts  … タイヤの立体形状（ホイールの絵は共通テクスチャ）
 */
import { buildBody } from './body.ts'
import { buildDetails } from './details.ts'
import { mergeParts, newCtx } from './geometry.ts'
import { buildGlass, buildInterior } from './glass.ts'
import { buildLamps } from './lamps.ts'

export { buildKeiWagonWheel } from './wheels.ts'

export function keiWagon() {
  const ctx = newCtx()
  buildBody(ctx)
  buildGlass(ctx)
  buildInterior(ctx)
  buildLamps(ctx)
  buildDetails(ctx)
  // body は後段でブレーキキャリパー（smoke 属性なし）と統合されるため smoke を外す。
  // glass / rearGlass / lens も既存モデルと同じ属性構成にそろえる
  const body = mergeParts(ctx.body)
  body.deleteAttribute('smoke')
  const glass = mergeParts(ctx.glass)
  glass.deleteAttribute('smoke')
  const rearGlass = mergeParts(ctx.rearGlass)
  rearGlass.deleteAttribute('smoke')
  const lens = mergeParts(ctx.lens)
  lens.deleteAttribute('smoke')
  return {
    body,
    glass,
    rearGlass,
    lens,
    lights: mergeParts(ctx.lights),
    heads: mergeParts(ctx.heads),
    reverse: mergeParts(ctx.reverse),
    fog: mergeParts(ctx.fog),
    indicatorsL: mergeParts(ctx.indL),
    indicatorsR: mergeParts(ctx.indR),
    // ナンバーは写真どおり前が左寄り、後ろが右寄り
    plateFront: { x: 1.682, y: 0.52, z: -0.17 },
    plateRear: { x: -1.695, y: 0.92, z: 0.19 },
    plateScale: 1,
  }
}
