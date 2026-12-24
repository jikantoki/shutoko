/** ゲームの操作を1つずつ試す。入力は実際のキー・ボタンを使い、結果はゲームの状態と画面で確かめる */

const camera = () => /視点: ([^（]+(?:（遠）)?)/.exec(document.querySelector('.stats')?.textContent ?? '')?.[1]?.trim() ?? null

export async function runControls(s) {
  const { page } = s
  const key = page.keyboard
  const out = []
  const add = (name, verdict, detail) => { out.push({ name, verdict, detail }); s.log(`操作 ${name}: ${verdict} ${detail ?? ''}`) }
  const step = async (name, fn) => {
    try { await fn() } catch (e) {
      if (s.crashed) throw e
      // 何が邪魔をして押せなかったのかまで残す
      const lines = String(e.message).split('\n')
      const why = lines.find((l) => l.includes('intercepts pointer events'))
      add(name, 'FAIL', [lines[0], why?.trim()].filter(Boolean).join(' / ').slice(0, 300))
    }
  }
  const state = () => s.ev(() => { const g = window.__qa.game(); const p = g.player; return { kmh: p.speed * 3.6, h: p.heading, x: p.position.x, z: p.position.z, gt: g.time } })
  const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a))

  await step('アクセル', async () => {
    await key.down('KeyW')
    const v = await s.until(() => window.__qa.game().player.speed * 3.6 > 20, undefined, { wallSec: 60 })
    add('アクセル', v ? 'PASS' : 'FAIL', `時速${Math.round((await state()).kmh)}km`)
  })
  for (const [name, code, sign] of [['左操舵', 'KeyA', 1], ['右操舵', 'KeyD', -1]]) {
    await step(name, async () => {
      const a = await state()
      await key.down(code)
      await s.gameWait(0.5)
      await key.up(code)
      const d = turn(a.h, (await state()).h) * sign
      add(name, d > 0.01 ? 'PASS' : 'FAIL', `向きの変化 ${(d * 57.3).toFixed(1)}度`)
    })
  }
  await key.up('KeyW')
  await step('ブレーキ・停止', async () => {
    const a = await state()
    const ok = await s.brakeToStop(60)
    const b = await state()
    add('ブレーキ・停止', ok ? 'PASS' : 'FAIL', `時速${Math.round(a.kmh)}km → ${Math.round(b.kmh)}km、ゲーム内${(b.gt - a.gt).toFixed(1)}秒`)
  })
  await step('停止の維持', async () => {
    const a = await state()
    await s.gameWait(2)
    const b = await state()
    const m = Math.hypot(b.x - a.x, b.z - a.z)
    add('停止の維持', m < 0.5 ? 'PASS' : 'FAIL', `2秒で${m.toFixed(2)}m移動`)
  })
  await step('後退', async () => {
    await key.down('KeyS')
    const v = await s.until(() => window.__qa.game().player.speed < -1, undefined, { wallSec: 40 })
    const kmh = (await state()).kmh
    await key.up('KeyS')
    const gap = v ? null : await s.blocker(-1, 3)
    add('後退', v ? 'PASS' : gap === null ? 'FAIL' : 'INCONCLUSIVE', gap === null ? `時速${Math.round(kmh)}km` : `後ろの車（${gap}m）にふさがれて試せない`)
    await key.down('KeyW')
    await s.until(() => window.__qa.game().player.speed > -0.2, undefined, { wallSec: 30, everyMs: 80 })
    await key.up('KeyW')
  })
  await step('カメラ変更', async () => {
    const seen = [await s.ev(camera)]
    if (!seen[0]) return add('カメラ変更', 'INCONCLUSIVE', '性能表示から視点名を読めない')
    for (let i = 0; i < 3; i++) {
      await key.press('KeyC')
      await s.gameWait(0.6)
      seen.push(await s.ev(camera))
    }
    add('カメラ変更', new Set(seen).size === 3 && seen[0] === seen[3] ? 'PASS' : 'FAIL', seen.join(' → '))
  })
  await step('マップ表示', async () => {
    await key.press('KeyM')
    const open = await page.locator('canvas.map').waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false)
    await s.gameWait(0.5)
    if (open) await s.snapshot('ui-map', { title: '全体地図' })
    await key.press('KeyM')
    const closed = await page.locator('canvas.map').waitFor({ state: 'detached', timeout: 30000 }).then(() => true, () => false)
    add('マップ表示', open && closed ? 'PASS' : 'FAIL', open ? (closed ? '開閉できた' : '閉じない') : '開かない')
  })
  const toggle = (name, code, read) => step(name, async () => {
    const a = await s.ev(read)
    await key.press(code)
    const changed = await s.until(`(${read})() !== ${JSON.stringify(a)}`, undefined, { wallSec: 15 })
    const b = await s.ev(read)
    await key.press(code)
    const back = await s.until(`(${read})() === ${JSON.stringify(a)}`, undefined, { wallSec: 15 })
    add(name, changed && back ? 'PASS' : 'FAIL', `${a} → ${b} → ${await s.ev(read)}`)
  })
  await toggle('ライト切替', 'KeyL', () => window.__qa.game().player.lightsOn)
  await toggle('左ウインカー', 'KeyQ', () => window.__qa.game().manualIndicator)
  await toggle('右ウインカー', 'KeyE', () => window.__qa.game().manualIndicator)
  await toggle('ハザード', 'KeyX', () => window.__qa.game().hazardOn)
  await step('道路に戻る（リスポーン）', async () => {
    await s.ev(() => { window.__qa.expectTeleportUntil = performance.now() + 5000 })
    await key.press('KeyR')
    await s.gameWait(0.5)
    const r = await s.ev(() => { const p = window.__qa.game().player; return { on: !!p.hit, v: p.speed } })
    add('道路に戻る（リスポーン）', r.on && Math.abs(r.v) < 1 ? 'PASS' : 'FAIL', r.on ? '道路上で停止' : '道路上にいない')
  })
  // 画面の説明では、どちらの画面も Esc で閉じる
  for (const name of ['車・ナンバー', '設定']) {
    await step(`Escで「${name}」を閉じる`, async () => {
      await s.clearOverlays()
      await page.locator('.buttons').getByRole('button', { name, exact: true }).click()
      await page.locator('.panel').waitFor({ timeout: 30000 })
      const title = () => page.locator('.panel').first().innerText({ timeout: 5000 }).then((t) => t.trim().split('\n')[0].slice(0, 20), () => '')
      const before = await title()
      await key.press('Escape')
      const closed = await page.locator('.panel').waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false)
      const after = closed ? '' : await title()
      add(`Escで「${name}」を閉じる`, closed ? 'PASS' : 'FAIL', closed ? '閉じた' : after === before ? '閉じない' : `閉じずに別の画面へ替わった（${before} → ${after}）`)
      if (!closed) await closePanel(page)
    })
  }
  await step('車両選択', async () => {
    const before = await s.ev(() => window.__qa.game().player.model)
    const v = await changeCar(s, before === 'moped' ? 0 : 'moped')
    add('車両選択', v !== before ? 'PASS' : 'FAIL', `${before} → ${v}`)
    if (v !== before) await changeCar(s, before)
  })
  await step('画質設定変更', async () => {
    const start = s.cfg.quality
    const other = start === 'low' ? 'mid' : 'low'
    const a = await changeQuality(s, other)
    const b = await changeQuality(s, start)
    add('画質設定変更', a.applied && b.applied ? 'PASS' : 'FAIL', `${start} → ${a.actual} → ${b.actual}`)
  })
  return out
}

/** 画面を「閉じる」ボタンで閉じる。Esc の割り当ては変えられるので、ほかの試験の前提にしない */
async function closePanel(page) {
  await page.locator('.panel').getByRole('button', { name: '閉じる', exact: true }).last().click({ timeout: 30000 })
  await page.locator('.panel').waitFor({ state: 'detached', timeout: 60000 })
}

/** 「車・ナンバー」の画面から乗り換える。target は車種（モデル名）か、一覧の番号 */
export async function changeCar(s, target) {
  const { page } = s
  await s.clearOverlays()
  await page.getByRole('button', { name: '車・ナンバー' }).click()
  await page.locator('.panel .models .model').first().waitFor({ timeout: 30000 })
  // 一覧の並びは CAR_MODELS と同じ
  const { CAR_MODELS } = await import('../../../packages/shared/src/index.ts')
  const i = typeof target === 'number' ? target : CAR_MODELS.indexOf(target)
  await page.locator('.panel .models .model').nth(i).click()
  const ride = page.getByRole('button', { name: /に乗る$/ })
  if (await ride.count()) await ride.first().click()
  await closePanel(page)
  await s.until((m) => window.__qa.game().player.model === m, CAR_MODELS[i], { wallSec: 20 })
  return s.ev(() => window.__qa.game().player.model)
}

const LABEL = { low: '低', mid: '中', high: '高', ultra: '最高' }
/** 設定画面の「画質」から変える */
export function changeQuality(s, quality) {
  // 手動の画質変更は、ゲームがメモリ劣化段階を初期化する。自然な回復と混同しないよう区間を分ける
  return s.segment('settings', 'quality-change', () => selectQuality(s, quality))
}
async function selectQuality(s, quality) {
  const { page } = s
  await s.clearOverlays()
  await page.locator('.buttons').getByRole('button', { name: '設定', exact: true }).click()
  await page.locator('.panel select').first().selectOption(quality, { timeout: 30000 })
  const applied = await s.until((l) => window.__qa.game().quality?.label === l, LABEL[quality], { wallSec: 60 })
  await closePanel(page)
  return { applied: !!applied, actual: await s.ev(() => window.__qa.game().quality?.label) }
}
