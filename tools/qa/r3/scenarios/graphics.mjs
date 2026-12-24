/** 画像の取得。性能測定とは別の走行（別のブラウザ起動）で行う */

async function shootRoute(s, route, conditions, poses, jumps) {
  let ok = 0
  for (const p of poses) {
    if (!p.edgeId && p.edgeId !== 0) continue
    const j = await s.jump(p, { name: `shot-${route.id}` })
    if (!j.ok) { jumps.push({ route: `${route.id} ${Math.round(p.at * 100)}%地点`, ok: false }); continue }
    for (const c of conditions) {
      await s.setConditions({ ...c, instant: true })
      await s.shot(`${route.id}-${Math.round(p.at * 100)}-${c.id}`, p, { route: route.id, title: `${route.name} ${Math.round(p.at * 100)}%地点・${c.title}`, condition: c.id })
      ok++
    }
  }
  return ok
}

const DAY = { id: 'day', title: '昼・晴れ', hour: 12, weather: 'clear' }
const ALL = [
  DAY, { id: 'sunset', title: '夕方', hour: 17.6, weather: 'clear' },
  { id: 'night', title: '夜', hour: 21, weather: 'clear' }, { id: 'rain', title: '雨', hour: 13, weather: 'rain' },
]

export default [
  {
    id: 'shots', title: '代表地点の撮影（昼）', session: 'images',
    async run(s, ctx) {
      await s.prepareForShots()
      let n = 0
      const jumps = []
      for (const r of ctx.routes) n += await shootRoute(s, r, [DAY], r.shots.slice(0, 2), jumps)
      return n || jumps.length ? { shotCount: n, jumps } : { skip: '撮影地点へ移動できない' }
    },
  },
  {
    id: 'graphics', title: '昼夜・雨・水面・トンネル・公園の撮影', session: 'images',
    async run(s, ctx) {
      await s.prepareForShots()
      let n = 0
      const jumps = []
      for (const r of ctx.routes) n += await shootRoute(s, r, r.id === 'tunnel' ? [DAY, ALL[2]] : ALL, r.shots.slice(0, 2), jumps)
      return n || jumps.length ? { shotCount: n, jumps } : { skip: '撮影地点へ移動できない' }
    },
  },
]
