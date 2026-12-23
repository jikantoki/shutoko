/**
 * 大型商業施設の系列判定（郊外・田舎地域で増えた系列）の検証。
 * 使い方: node tools/test-large-facilities.ts
 */
import { readFileSync } from 'node:fs'
import { remapGenericChain } from '../apps/client/src/game/world/largeChain.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const base = { h: 10, poly: [0, 0, 10, 0, 10, 10] }
const cases: [string, string][] = [
  ['ヨークマート', 'yorkmart'],
  ['ヨークフーズ ちはら台店', 'yorkmart'],
  ['ララガーデン川口', 'lalagarden'],
  ['LaLaガーデン春日部', 'lalagarden'],
  ['ライフしらとり台店', 'life'],
  ['オーケーストア', 'okstore'],
  ['サミットストア成城店', 'summit'],
  ['マルエツ', 'maruetsu'],
  ['ヤオコー', 'yaoko'],
  ['西友', 'seiyu'],
  ['ベルクス', 'belx'],
  ['ベルク', 'belc'],
  ['ロピア', 'lopia'],
  ['東急ストア根岸店', 'tokyustore'],
  ['ベイシア', 'beisia'],
  ['三井アウトレットパーク　横浜ベイサイド', 'mitsuioutlet'],
  ['伊勢丹', 'isetan'],
  ['コジマ', 'kojima'],
  ['ジョイフル本田', 'joyfulhonda'],
  ['コメリ', 'komeri'],
  ['無印良品', 'muji'],
  ['ユニクロ', 'uniqlo'],
  ['atré vie', 'atrevi'],
  ['Odakyu OX', 'odakyuox'],
  ['BeL\'X', 'belx'],
]
for (const [name, chain] of cases) {
  const got = remapGenericChain({ ...base, chain: 'generic-mall', name }).chain
  assert(got === chain, `${name} → ${chain}（実際 ${got}）`)
}
// 系列が既に決まっている棟と、代表名で判定できない汎用棟は変えない
assert(remapGenericChain({ ...base, chain: 'aeon', name: 'ライフ' }).chain === 'aeon', '既存系列は変えない')
assert(
  remapGenericChain({ ...base, chain: 'generic-mall', name: 'ノジマ' }).chain === 'generic-mall',
  '複数系列の代表名は汎用のまま',
)
// 生成側パターンとクライアント側パターンが同じ系列集合を持つこと
const gen = readFileSync(new URL('./plateau/large-facilities.ts', import.meta.url), 'utf8')
const tex = readFileSync(new URL('../apps/client/src/game/world/textures.ts', import.meta.url), 'utf8')
for (const [, chain] of cases) {
  assert(gen.includes(`['${chain}',`), `生成側に ${chain} がある`)
  assert(tex.includes(`  ${chain}: [`), `テクスチャに ${chain} がある`)
}
console.log('全件合格')
