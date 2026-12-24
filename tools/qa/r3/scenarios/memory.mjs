import { changeCar, changeQuality } from '../controls.mjs'

/**
 * メモリの検証。同じ地点・同じ状態へ戻るたびにGC後の値を取り、増え続けるかを見る。
 * 時間は --duration（既定10分）。往復の回数は、時間の範囲で繰り返す。
 */
const SESSION = 'memory'
const cycles = (min, sec) => Math.max(5, Math.round((min * 60) / sec))

function repeated(id, title, count, step) {
  return {
    id, title, session: SESSION,
    async run(s, ctx) {
      const home = ctx.first.start
      await s.jump(home, { name: `${id}-home` })
      const visits = [await s.visit('開始')]
      const n = count(ctx.cfg)
      const limit = Date.now() + ctx.cfg.durationMin * 60000 * ctx.cfg.wallFactor
      for (let i = 0; i < n; i++) {
        if (Date.now() > limit) { visits.stopped = `実時間の上限で ${i}/${n} 回`; break }
        await step(s, ctx, i)
        visits.push(await s.visit(`${i + 1}回目`))
        const v = visits[visits.length - 1]
        ctx.log(`${id} ${i + 1}/${n}: ヒープ ${v.heapMb ?? '不明'}MB 形状${v.geometries} 画像${v.textures} 段階${v.memoryStage}`)
      }
      return { visits: [...visits], stopped: visits.stopped ?? null, planned: n, done: visits.length - 1 }
    },
  }
}

export default [
  {
    id: 'memory-idle', title: '同じ地点で停止', session: SESSION,
    async run(s, ctx) {
      await s.jump(ctx.first.start, { name: 'memory-idle-home' })
      const visits = [await s.visit('開始')]
      const minutes = Math.min(5, ctx.cfg.durationMin)
      for (let i = 0; i < 5; i++) {
        await s.segment('idle', `memory-idle-${i + 1}`, () => new Promise((r) => setTimeout(r, (minutes / 5) * 60000)))
        visits.push(await s.visit(`${((minutes / 5) * (i + 1)).toFixed(1)}分`))
      }
      return { visits, planned: 5, done: 5, note: `${minutes}分` }
    },
  },
  {
    id: 'memory-drive', title: '長時間の連続走行', session: SESSION,
    async run(s, ctx) {
      const end = Date.now() + ctx.cfg.durationMin * 60000
      const visits = []
      const drives = []
      for (let i = 0; Date.now() < end; i++) {
        const r = ctx.routes[i % ctx.routes.length]
        await s.jump(r.start, { name: `memory-drive-jump-${i + 1}` })
        const left = Math.max(5, (end - Date.now()) / 1000)
        drives.push({ route: r.id, run: i, ...(await s.segment('drive', `memory-drive-${i + 1}-${r.id}`, () => s.autopilotTo(r, { sec: Math.min(left, Math.max(ctx.cfg.driveSec, 120)) }))) })
        await s.stopAutopilot()
        // 1周ごとに同じ地点で比べる
        if ((i + 1) % ctx.routes.length === 0) { await s.jump(ctx.first.start, { name: 'memory-drive-home' }); visits.push(await s.visit(`${visits.length + 1}周`)) }
      }
      return { visits, drives, planned: ctx.cfg.durationMin, done: ctx.cfg.durationMin, note: `${ctx.cfg.durationMin}分` }
    },
  },
  repeated('memory-laps', '同じルートを周回', (c) => cycles(c.durationMin, c.driveSec + 20), async (s, ctx, i) => {
    await s.segment('drive', `lap-${i + 1}`, () => s.autopilotTo(ctx.first, { sec: ctx.cfg.driveSec }))
    await s.stopAutopilot()
    await s.jump(ctx.first.start, { name: `lap-home-${i + 1}` })
  }),
  repeated('memory-jumps', '遠距離ジャンプの往復', (c) => (c.durationMin >= 30 ? 25 : 5), async (s, ctx, i) => {
    const far = ctx.routes.filter((r) => r.id !== ctx.first.id)
    const r = far[i % far.length]
    await s.jump(r.start, { name: `far-${i + 1}` })
    await s.jump(ctx.first.start, { name: `far-home-${i + 1}` })
  }),
  repeated('memory-menu', 'メニューとゲームの往復', () => 5, async (s) => {
    await s.clearOverlays()
    await s.page.locator('.buttons').getByRole('link', { name: 'メニュー' }).click()
    await s.page.waitForURL('**/settings', { timeout: 60000 })
    await s.page.getByRole('link', { name: '走りに行く' }).first().click()
    await s.until(() => { const g = window.__qa.game(); return g && !g.disposed && g.renderedFrames > 3 && !document.querySelector('.loading-label') && g.finalLoading === null }, undefined, { wallSec: s.cfg.loadTimeoutSec })
  }),
  repeated('memory-cars', '車両変更の繰り返し', (c) => Math.min(20, cycles(c.durationMin, 40)), async (s, ctx, i) => {
    await changeCar(s, ['sedan', 'minivan', 'truck', 'moped', 'sport-sedan'].filter((m) => m !== 'truck')[i % 4])
    await s.gameWait(1)
    await changeCar(s, s.cfg.car)
  }),
  repeated('memory-quality', '画質変更の繰り返し', () => 5, async (s) => {
    await changeQuality(s, s.cfg.quality === 'low' ? 'mid' : 'low')
    await s.settle(60)
    await changeQuality(s, s.cfg.quality)
  }),
  repeated('memory-weather', '天候切替の繰り返し', () => 5, async (s) => {
    for (const weather of ['rain', 'cloudy', 'clear']) { await s.setConditions({ weather }); await s.gameWait(6) }
  }),
  repeated('memory-daynight', '昼夜切替の繰り返し', () => 5, async (s) => {
    for (const hour of [21, 17.6, s.cfg.hour]) { await s.setConditions({ hour }); await s.gameWait(3) }
  }),
]
