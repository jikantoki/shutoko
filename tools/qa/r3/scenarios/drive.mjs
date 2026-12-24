/** 走行の計測。ジャンプの区間と走行の区間は必ず分ける */

async function driveRoute(s, route, cfg, run) {
  const tag = cfg.runs > 1 ? `${route.id}#${run + 1}` : route.id
  const j = await s.jump(route.start, { name: `jump-${tag}` })
  if (!j.ok) return { route: route.id, run, result: 'jump-failed', reason: '開始地点へジャンプできない' }
  // 走り出しの揺れを計測へ入れない
  await s.gameWait(2)
  const drive = await s.segment('drive', `drive-${tag}`, () => s.autopilotTo(route, { sec: cfg.driveSec }))
  if (['stuck', 'cancelled', 'refused', 'no-move'].includes(drive.result)) await s.snapshot(`stop-${tag.replace('#', '-')}`, { title: `${route.name}: ${drive.reason}` })
  await s.stopAutopilot()
  return { route: route.id, run, ...drive }
}

const driveAll = (id, title, pick) => ({
  id, title, session: 'main',
  async run(s, ctx) {
    const drives = []
    for (let run = 0; run < ctx.cfg.runs; run++) for (const r of pick(ctx)) {
      ctx.log(`走行 ${r.name}（${run + 1}/${ctx.cfg.runs}）`)
      const d = await driveRoute(s, r, ctx.cfg, run)
      ctx.log(`  → ${d.result}: ${d.reason}（${d.distanceM ?? 0}m、最高${d.maxKmh ?? 0}km/h）`)
      drives.push(d)
    }
    return { drives }
  },
})

export default [
  driveAll('drive', '代表ルートの自動運転', (ctx) => ctx.routes),
  driveAll('drive-all', 'その他のルートの自動運転', (ctx) => ctx.otherRoutes),
  {
    id: 'tunnel-audio', title: 'トンネル進入・退出の音響', session: 'main',
    async run(s, ctx) {
      const r = ctx.route('tunnel')
      if (!r) return { skip: 'トンネルのルートを解決できない' }
      const d = await driveRoute(s, r, { ...ctx.cfg, driveSec: Math.max(ctx.cfg.driveSec, 240), runs: 1 }, 0)
      return { drives: [d] }
    },
  },
  {
    id: 'idle', title: '停止中の計測', session: 'main',
    async run(s, ctx) {
      await s.jump(ctx.first.start, { name: 'jump-idle' })
      await s.gameWait(2)
      await s.segment('idle', 'idle', () => s.gameWait(30))
      return {}
    },
  },
  {
    id: 'jumps', title: 'ジャンプの所要時間と復帰', session: 'main',
    async run(s, ctx) {
      const jumps = []
      for (const r of ctx.routes) {
        const j = await s.jump(r.start, { name: `jumps-${r.id}` })
        const seg = s.segments[s.segments.length - 1]
        jumps.push({ route: r.id, ok: j.ok, movedMs: seg.movedMs, settledMs: seg.settledMs, left: seg.left })
      }
      return { jumps }
    },
  },
]
