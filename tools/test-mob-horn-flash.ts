/**
 * MOB がクラクションを鳴らすとき同時にパッシングする仕様の検証。
 * 連動自体（Game.ts の beep 直後の traffic.flash）は既にあったが、
 * TrafficRenderer.setNight が毎フレーム traffic.update の後に呼ばれ、
 * 昼間は heads.visible=false で上書きしていたため、昼間だけ
 * パッシングが見えなかった（2026-12-24 修正）。
 *
 * 使い方: node tools/test-mob-horn-flash.ts
 */
import { readFileSync } from 'node:fs'
import { mobFlashDone, mobFlashLit, mobHeadsVisible } from '../apps/client/src/game/vehicles/mobFlash.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// クラクションと同じパターンで点滅する（「プッ、プッ」= 2回）
const pattern = [0.16, 0.1, 0.16]
assert(mobFlashLit(pattern, 0), '鳴り始めと同時に点灯')
assert(mobFlashLit(pattern, 0.15), '1回目の鳴っている間は点灯')
assert(!mobFlashLit(pattern, 0.2), '鳴っていない間は消灯')
assert(mobFlashLit(pattern, 0.3), '2回目も点灯')
assert(!mobFlashLit(pattern, 0.43), 'パターン終了後は消灯')
assert(mobFlashDone(pattern, 0.43) && !mobFlashDone(pattern, 0.41), '終了判定はパターン合計時間')

// 長いクラクション（「プー」）は鳴っている間ずっと点灯
assert(mobFlashLit([0.75], 0.7) && !mobFlashLit([0.75], 0.75), '長押しパターンは鳴っている間点灯')

// 昼間ライト消灯時でもパッシング中はヘッドライトを表示する
assert(mobHeadsVisible(false, 1, 10), '昼間でもパッシング中は表示（setNight の上書き防止）')
assert(!mobHeadsVisible(false, 0, 10), '昼間・パッシングなしは非表示')
assert(mobHeadsVisible(true, 0, 10), '夜間は通常表示')
assert(!mobHeadsVisible(true, 1, 0), '台数0は非表示')
assert(!mobHeadsVisible(false, 1, 0), '昼間・パッシング中でも台数0は非表示')

// 配線: MOB クラクションの直後に同じパターンでパッシングさせる
const game = readFileSync(new URL('../apps/client/src/game/Game.ts', import.meta.url), 'utf8')
const beep = game.indexOf('this.mobHorn.beep(pattern, f.x, f.y, f.z)')
const flash = game.indexOf('this.traffic.flash(f.id, pattern, this.time)')
assert(beep >= 0 && flash > beep && flash - beep < 300, 'Game.ts: MOB クラクション直後に同じパターンでパッシング')
assert(!game.includes('this.myHorn.beep'), 'プレイヤー車のクラクションには連動を足していない')

// 配線: setNight が昼間のパッシングを上書きしない
const renderer = readFileSync(
  new URL('../apps/client/src/game/vehicles/TrafficRenderer.ts', import.meta.url),
  'utf8',
)
assert(
  /setNight[\s\S]*?m\.heads\.mesh\.visible = mobHeadsVisible\([^\n]*this\.flashes\.size/.test(renderer),
  'TrafficRenderer.setNight: パッシング中は昼間でも表示',
)
assert(!/m\.heads\.(mesh\.)?visible = on && m\.count > 0/.test(renderer), '旧来の昼間一律非表示が残っていない')

console.log('全て合格')
