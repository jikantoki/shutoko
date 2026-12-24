/**
 * ローディングTips・寄付案内（Muse50）の検証。
 *   node tools/test-r4-muse50-loading-tips.ts
 * ブラウザは使わず、選択ロジックと原稿データをモック入力で確かめる。
 */
import { DONATION_INFO, DONATION_TIPS, LOADING_TIPS } from '../apps/client/src/game/ui/loadingTips.ts'
import {
  LoadingTipSelector,
  isTipEligible,
  resolveTipText,
  tipDisplayMs,
  type LoadingTipContext,
  type LoadingTipStorage,
} from '../apps/client/src/game/ui/loadingTipSelector.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`ok: ${name}`)
  } else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

/** 決定的な疑似乱数（テストの再現性のため） */
function seededRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function memoryStorage(): LoadingTipStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  }
}

const pc: LoadingTipContext = { touch: false, gamepad: false, online: true, platform: 'browser', donationAllowed: true }
const phone: LoadingTipContext = { touch: true, gamepad: false, online: true, platform: 'mobile-app', donationAllowed: false }
const pad: LoadingTipContext = { touch: false, gamepad: true, online: true, platform: 'windows-app', donationAllowed: true }
const offline: LoadingTipContext = { ...pc, online: false }

// ---- 原稿データ ----
check('通常Tipsは150種類以上', LOADING_TIPS.length >= 150, `(${LOADING_TIPS.length})`)
check('Tipsのidは重複なし', new Set(LOADING_TIPS.map((t) => t.id)).size === LOADING_TIPS.length)
check('通常Tipsに寄付カテゴリが混ざっていない', LOADING_TIPS.every((t) => t.category !== 'donation'))
check('全Tipsに本文がある', LOADING_TIPS.every((t) => t.text.length >= 10))
const byCategory = new Map<string, number>()
for (const tip of LOADING_TIPS) byCategory.set(tip.category, (byCategory.get(tip.category) ?? 0) + 1)
check('カテゴリは10種類以上', byCategory.size >= 10, `(${[...byCategory.entries()].map(([k, v]) => `${k}:${v}`).join(' ')})`)
check('{key} を使うTipsには action と keyFallback がある',
  LOADING_TIPS.filter((t) => t.text.includes('{key}')).every((t) => t.action && t.keyFallback))

// ---- 寄付原稿 ----
check('寄付案内は5パターン', DONATION_TIPS.length === 5)
for (const tip of DONATION_TIPS.filter((t) => t.donationContact)) {
  check(`${tip.id}: 送付先と方法と任意の明記`,
    tip.text.includes(DONATION_INFO.email) &&
    tip.text.includes(DONATION_INFO.xAccount) &&
    tip.text.includes('Amazonギフトカード') &&
    tip.text.includes('PayPay') &&
    tip.text.includes('寄付は任意です'))
}
check('寄付案内は特典を約束しない', DONATION_TIPS.every((t) => !/特典|優遇|限定/.test(t.text)))

// ---- 端末別の出し分け ----
check('PCにタッチ専用Tipsを出さない',
  LOADING_TIPS.filter((t) => t.device === 'touch').every((t) => !isTipEligible(t, pc)))
check('スマホにキーボード専用Tipsを出さない',
  LOADING_TIPS.filter((t) => t.device === 'keyboard').every((t) => !isTipEligible(t, phone)))
check('ゲームパッドTipsは接続時のみ',
  LOADING_TIPS.filter((t) => t.device === 'gamepad').every((t) => !isTipEligible(t, pc) && isTipEligible(t, pad)))
check('オンライン専用Tipsはオフラインで出さない',
  LOADING_TIPS.filter((t) => t.onlineOnly).every((t) => !isTipEligible(t, offline) && isTipEligible(t, pc)))
check('ブラウザ専用Tipsはアプリ版で出さない',
  LOADING_TIPS.filter((t) => t.device === 'browser').every((t) => !isTipEligible(t, phone)))

// ---- 初回・1枚目 ----
{
  const sel = new LoadingTipSelector({ storage: memoryStorage(), random: seededRandom(1) })
  const first = sel.next(pc)
  check('初回の1枚目は初心者向けのゲームTips', !!first && !!first.beginner && first.category !== 'donation', first?.id)
}
{
  // 寄付確率を1にしても1枚目は寄付案内にならない
  const sel = new LoadingTipSelector({ storage: memoryStorage(), random: seededRandom(2), donationProbability: 1, donationCooldownMs: 0 })
  const first = sel.next(pc)
  check('寄付確率100%でも1枚目はゲームTips', !!first && first.category !== 'donation', first?.id)
  const second = sel.next(pc)
  check('2枚目以降は寄付案内が出うる', second?.category === 'donation', second?.id)
  const rest = Array.from({ length: 20 }, () => sel.next(pc))
  check('1ローディングで寄付案内は最大1回', rest.every((t) => t?.category !== 'donation'))
}

// ---- 連続重複・カテゴリ偏り ----
{
  const sel = new LoadingTipSelector({ storage: memoryStorage(), random: seededRandom(3), donationProbability: 0 })
  const drawn = Array.from({ length: 300 }, () => sel.next(pc)!)
  check('同じ文章が連続しない', drawn.every((t, i) => i === 0 || t.id !== drawn[i - 1].id))
  const sameCategory = drawn.filter((t, i) => i > 0 && t.category === drawn[i - 1].category).length
  check('同じカテゴリの連続が少ない', sameCategory <= 15, `(${sameCategory}/299)`)
  const counts = new Map<string, number>()
  for (const t of drawn) counts.set(t.category, (counts.get(t.category) ?? 0) + 1)
  check('全カテゴリがまんべんなく出る', counts.size >= 10 && Math.min(...counts.values()) >= 5,
    `(${[...counts.entries()].map(([k, v]) => `${k}:${v}`).join(' ')})`)
  const unique = new Set(drawn.slice(0, 100).map((t) => t.id)).size
  check('最初の100枚で重複が少ない（シャッフルバッグ）', unique >= 95, `(${unique})`)
}

// ---- 寄付案内の確率とクールダウン ----
{
  let now = 0
  const sel = new LoadingTipSelector({
    storage: memoryStorage(), random: seededRandom(4), now: () => now,
  })
  let draws = 0
  let donations = 0
  // 1セッション10枚 × 400セッション。セッション間はクールダウン以上空ける
  for (let session = 0; session < 400; session++) {
    sel.resetSession()
    now += 60 * 60 * 1000
    for (let i = 0; i < 10; i++) {
      const tip = sel.next(pc)
      if (i > 0) {
        draws++
        if (tip?.category === 'donation') donations++
      }
    }
  }
  const rate = donations / draws
  // 1セッション最大1回のため、単純な抽選確率より少し低く出る
  check('寄付案内の出現率が過度でない（抽選あたり約5〜8%相当）', rate > 0.02 && rate < 0.09,
    `(${(rate * 100).toFixed(2)}% ${donations}/${draws})`)
}
{
  let now = 1_800_000_000_000
  const sel = new LoadingTipSelector({
    storage: memoryStorage(), random: seededRandom(5), now: () => now,
    donationProbability: 1, donationCooldownMs: 45 * 60 * 1000,
  })
  sel.next(pc)
  check('寄付案内が出る', sel.next(pc)?.category === 'donation')
  sel.resetSession()
  now += 5 * 60 * 1000 // 5分後に再起動
  sel.next(pc)
  check('短時間の再起動では寄付案内が連続しない', sel.next(pc)?.category !== 'donation')
  sel.resetSession()
  now += 60 * 60 * 1000 // クールダウン経過後
  sel.next(pc)
  check('クールダウン後はまた出うる', sel.next(pc)?.category === 'donation')
}
{
  const sel = new LoadingTipSelector({ storage: memoryStorage(), random: seededRandom(6), donationProbability: 1, donationCooldownMs: 0 })
  const drawn = Array.from({ length: 30 }, () => sel.next(phone))
  check('寄付案内を出さない環境では出ない', drawn.every((t) => t?.category !== 'donation'))
  check('スマホでキーボード専用Tipsが出ない', drawn.every((t) => t?.device !== 'keyboard'))
}

// ---- 履歴の保存・localStorage不可 ----
{
  const storage = memoryStorage()
  const a = new LoadingTipSelector({ storage, random: seededRandom(7), donationProbability: 0 })
  const firstIds = Array.from({ length: 5 }, () => a.next(pc)!.id)
  const b = new LoadingTipSelector({ storage, random: seededRandom(8), donationProbability: 0 })
  check('履歴が保存され初回扱いにならない', !b.isFirstLaunch)
  const nextIds = Array.from({ length: 5 }, () => b.next(pc)!.id)
  check('再起動直後に直近のTipsを避ける', nextIds.every((id) => !firstIds.includes(id)), nextIds.join(','))
}
{
  const broken: LoadingTipStorage = {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('denied') },
  }
  const sel = new LoadingTipSelector({ storage: broken, random: seededRandom(9), donationProbability: 0 })
  const drawn = Array.from({ length: 10 }, () => sel.next(pc))
  check('localStorage利用不可でも動作する', drawn.every(Boolean))
  const noStorage = new LoadingTipSelector({ storage: null, random: seededRandom(10), donationProbability: 0 })
  check('storageなしでも動作する', !!noStorage.next(pc))
}

// ---- キー割り当ての反映 ----
{
  const tip = LOADING_TIPS.find((t) => t.id === 'basic-reset')!
  check('現在の割り当てを反映する', resolveTipText(tip, () => 'F9キー').includes('F9キー'))
  check('取得できない場合は初期設定と明記する',
    resolveTipText(tip, () => null).includes('初期設定ではRキー'))
}

// ---- 表示時間 ----
check('通常Tipsは約7秒', tipDisplayMs(LOADING_TIPS[0], '短い文') === 7000)
check('長文は最大12秒', tipDisplayMs(LOADING_TIPS[0], 'あ'.repeat(200)) === 12000)
check('寄付案内は12秒', tipDisplayMs(DONATION_TIPS[0]) === 12000)
check('中くらいの長さは7〜12秒の間', (() => {
  const ms = tipDisplayMs(LOADING_TIPS[0], 'あ'.repeat(70))
  return ms > 7000 && ms < 12000
})())

// ---- 長時間ロード相当（60秒以上 = 約9枚以上）でも破綻しない ----
{
  const sel = new LoadingTipSelector({ storage: memoryStorage(), random: seededRandom(11) })
  const drawn = Array.from({ length: 30 }, () => sel.next(pc))
  check('長時間ロードでもTipsが尽きない', drawn.every(Boolean))
  check('長時間でも寄付案内は最大1回', drawn.filter((t) => t?.category === 'donation').length <= 1)
}

if (failures > 0) {
  console.error(`\n${failures}件失敗`)
  process.exit(1)
}
console.log('\n全て成功')
