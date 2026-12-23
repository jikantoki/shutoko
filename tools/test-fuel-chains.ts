/**
 * ガソリンスタンド系列（2026-12-24追加）の検証。
 *   node tools/test-fuel-chains.ts
 * 実データ（auto-tiles の k=16、2,592件）の系列名表記ゆれと、
 * 別業態（ENEOS Laundry・アポロ薬局・コスモ薬局等）を拾わないことを確認する。
 */
import { readFileSync } from 'node:fs'
import { fuelChainOf } from '../apps/client/src/game/world/shopChains.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`ok: ${name}`)
  else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

const cases: [string, string][] = [
  ['エネオス', 'eneos'], ['ENEOS', 'eneos'], ['Eneos', 'eneos'],
  ['ENEOS EneJet', 'eneos'], ['エネジェット', 'eneos'],
  ['ENEOS Dr.Driveトダ美女木店', 'eneos'], ['カーエネクス', 'eneos'],
  ['apollostation', 'apollo-station'], ['アポロステーション', 'apollo-station'],
  ['apollo station', 'apollo-station'],
  ['コスモ石油', 'cosmo-oil'], ['コスモ', 'cosmo-oil'], ['COSMO', 'cosmo-oil'],
  ['コスモ石油 (COSMO)', 'cosmo-oil'],
  ['出光', 'idemitsu'], ['IDEMITSU', 'idemitsu'], ['Idemitsu', 'idemitsu'],
  ['昭和シェル', 'shell'], ['昭和シェル石油', 'shell'], ['Shell', 'shell'], ['シェル', 'shell'],
  ['キグナス石油', 'kygnus'], ['キグナス', 'kygnus'], ['KYGNUS', 'kygnus'],
  ['Esso', 'esso'], ['ESSO', 'esso'], ['エッソ', 'esso'], ['Esso Express', 'esso'],
  ['Mobil', 'mobil'], ['モービルニュー練馬SS', 'mobil'],
  ['ゼネラル', 'general-oil'], ['ゼネラル石油', 'general-oil'],
  ['JA-SS', 'ja-ss'], ['JA', 'ja-ss'],
  ['宇佐美', 'usami'], ['三井石油', 'mitsui-oil'], ['JOMO', 'jomo'],
]
for (const [name, chain] of cases) {
  check(`${name} -> ${chain}`, fuelChainOf(name) === chain, `got ${fuelChainOf(name)}`)
}
for (const name of ['', 'ガソリンスタンド', 'セルフ', 'ENEOS Laundry', 'エネオスランドリー',
  'アポロ薬局', 'アポロ', 'コスモ薬局', 'ドラッグストアコスモス', 'Y!mobile', 'navi']) {
  check(`${name || '(無名)'} -> null`, fuelChainOf(name) === null, `got ${fuelChainOf(name)}`)
}

// 全系列に看板デザイン・キャノピー色・価格板の配線があること
const textures = readFileSync('apps/client/src/game/world/textures.ts', 'utf8')
const facilities = readFileSync('apps/client/src/game/world/Facilities.ts', 'utf8')
for (const chain of [...new Set(cases.map(([, c]) => c))]) {
  check(`${chain} のデザインがある`, textures.includes(`'${chain}': [`))
  check(`${chain} のキャノピー色がある`, textures.includes(`${chain}: '#`) || textures.includes(`'${chain}': '#`))
}
check('価格表示板がある', textures.includes('fuelPriceTexture') && facilities.includes('fuelPriceTexture'))
check('キャノピーがある', facilities.includes('buildFuelProps') && facilities.includes('FUEL_CANOPY_COLORS'))
check('k=16 で系列判定する', facilities.includes('if (k === 16) return fuelChainOf(name)'))

if (failures) {
  console.error(`${failures}件失敗`)
  process.exit(1)
}
console.log('全件合格')
