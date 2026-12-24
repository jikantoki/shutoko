#!/usr/bin/env node
/**
 * 建物×道路の重なり（R4 Opus8）の代表地点を、同じ画面条件で撮る。
 *
 *   node tools/qa/r4-opus8-shots.mjs --label before --bldg work/orig [--quality mid] [--runs 2] [--only 名前,名前] [--no-bird]
 *   node tools/qa/r4-opus8-shots.mjs --label after
 *
 * --bldg には差し替えるフォルダ（bldg/・bldg2/・shops/・buildings/）を持つ場所を渡す（省略時は今のデータ）。
 * 変えるのは建物タイルと店先・看板の位置だけで、ゲームのビルドとほかのデータは同じものを使う。
 * 中画質以上の俯瞰は、メモリ8GB・ソフトウェア描画の環境では落ちることがある（--no-bird で車の視点だけにする）。
 * 出力は work/r4-opus8/shots/<label>-<回>/。GPU の無い環境の fps は実機の参考にならない。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buildCurrent, ensureDeps } from './r3/build.mjs'
import { buildConfig } from './r3/config.mjs'
import { loadPartialNetwork } from './r3/network.mjs'
import { DATA_DIR, REPO_ROOT } from './r3/paths.mjs'
import { FRAME_FIELDS } from './r3/probe.mjs'
import { Session } from './r3/scenario.mjs'
import { startServer } from './r3/server.mjs'

const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d }
const label = opt('label', 'after')
const bldg = opt('bldg')
const only = opt('only')?.split(',')

/** x, z は重なりの代表点。back = 手前に下がる距離（m）、high = 上から見下ろす高さ（m） */
const POINTS = [
  { id: 'ginza-trunk', x: -283.2, z: 1545.4, note: 'LOD2・国道をまたぐ棟（10片に分割）' },
  { id: 'odaiba-secondary', x: 961.1, z: 6460.2, note: 'LOD2・都道の上の駅舎の箱' },
  { id: 'nihonbashi-residential', x: 700.4, z: -157.6, note: 'LOD2・生活道路にはみ出した棟' },
  { id: 'elevated-motorway', x: 4279, z: 4017.9, note: 'LOD1・首都高の高架に刺さる棟', minY: 8 },
  { id: 'elevated-lower', x: -5483.8, z: -71, note: '高架下へ高さを下げた棟', minY: 4 },
  ...(opt('extra') ? JSON.parse(opt('extra')) : []),
].filter((p) => !only || only.includes(p.id))

let net = null
// 構図の計算は道路網を読むので約1.5GB使う。ゲームと同時に抱えないよう別プロセスで済ませる
if (args.includes('--poses')) {
  console.log(JSON.stringify(POINTS.map(poseOf)))
  process.exit(0)
}
const poses = JSON.parse(execFileSync(process.execPath, [import.meta.filename, ...args, '--poses'], { encoding: 'utf8', maxBuffer: 1 << 24 }))

const cfg = buildConfig(['--cloud', '--quality', opt('quality', 'mid'), '--traffic', 'none', '--no-unit', '--no-audio', '--login', 'token', '--traffic-count', '0', '--viewport', opt('viewport', '960x540')])
ensureDeps(console.log)
const build = buildCurrent({ log: console.log })

/** 代表点に一番近い車道の、back m 手前から代表点を向く姿勢 */
function poseOf(p) {
  net ??= loadPartialNetwork(POINTS.map((q) => ({ x: q.x, z: q.z, radius: 600 })))
  let best = null
  for (const e of net.edges) {
    if (e.tunnel) continue
    for (let i = 0, s = 0; i + 1 < e.pointCount; i++) {
      const vx = e.xs[i + 1] - e.xs[i], vz = e.zs[i + 1] - e.zs[i]
      const l = Math.hypot(vx, vz)
      const t = l > 0 ? Math.max(0, Math.min(1, ((p.x - e.xs[i]) * vx + (p.z - e.zs[i]) * vz) / (l * l))) : 0
      const d = Math.hypot(e.xs[i] + vx * t - p.x, e.zs[i] + vz * t - p.z)
      if (d < (best?.d ?? 25) && (p.minY === undefined || e.ys[i] > p.minY)) best = { d, e, s: s + l * t }
      s += l
    }
  }
  if (!best) throw new Error(`${p.id}: 近くに道路がありません`)
  const at = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
  // 短い道路では前の道路へさかのぼる
  let { e, s } = best
  let back = p.back ?? 28
  while (back > s && e.prev.length) {
    const q = net.edges.find((v) => v.id === e.prev[0])
    if (!q) break
    back -= s
    e = q
    s = q.length
  }
  s = Math.max(0.5, s - back)
  net.sample(e, s, 0, at)
  return { edgeId: e.id, s, x: at.x, y: at.y, z: at.z, h: Math.atan2(-(p.z - at.z), p.x - at.x) }
}

let dataDir = DATA_DIR
if (bldg) {
  dataDir = join(REPO_ROOT, 'work/r4-opus8', `data-${label}`)
  rmSync(dataDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  for (const f of readdirSync(DATA_DIR)) symlinkSync(existsSync(resolve(bldg, f)) ? resolve(bldg, f) : join(DATA_DIR, f), join(dataDir, f))
}
const server = await startServer({ dist: build.dist, dataDir, seed: cfg.seed, traffic: { mode: 'none' } })
try {
  for (let run = 1; run <= Number(opt('runs', 2)); run++) {
    const dir = join(REPO_ROOT, 'work/r4-opus8/shots', `${label}-${run}`)
    mkdirSync(join(dir, 'shots'), { recursive: true })
    const s = new Session(cfg, server, { dir, log: console.log, name: label })
    const out = []
    try {
      await s.open()
      await s.boot({ start: poses[0], checkControl: false, settings: { showStats: false } })
      await s.prepareForShots()
      for (let i = 0; i < POINTS.length; i++) {
        const p = POINTS[i]
        await s.jump(poses[i], { name: p.id })
        const shot = await s.shot(`${p.id}-car`, poses[i])
        // 同じ場所を斜め上から。ゲームのカメラを1枚分だけ止めて動かす
        const bird = !args.includes('--no-bird') && await s.ev(([q, t]) => {
          const g = window.__qa.game()
          const y = g.terrain.sample(t.x, t.z) + (t.minY ?? 0)
          const a = Math.atan2(t.z - q.z, t.x - q.x)
          const cam = g.camera.clone()
          cam.position.set(t.x - Math.cos(a) * 45, y + 42, t.z - Math.sin(a) * 45)
          cam.lookAt(t.x, y, t.z)
          cam.updateMatrixWorld(true)
          g.renderer.setRenderTarget(null)
          g.renderer.render(g.scene, cam)
          return g.renderer.domElement.toDataURL('image/png').split(',')[1]
        }, [poses[i], p])
        if (bird) writeFileSync(join(dir, 'shots', `${p.id}-bird.png`), Buffer.from(bird, 'base64'))
        await s.drain()
        const last = s.frames.slice(-20)
        const mid = (k) => { const j = FRAME_FIELDS.indexOf(k); const v = last.map((f) => f[j]).filter((n) => n != null).sort((a, b) => a - b); return j < 0 || !v.length ? null : v[v.length >> 1] }
        const st = await s.sample()
        out.push({
          id: p.id, note: p.note, pose: poses[i], fields: Object.fromEntries(FRAME_FIELDS.map((k) => [k, mid(k)])),
          heapMb: Math.round(st.heap / 1048576), geometries: st.geometries, buildings: st.buildings, lod2: st.lod2, scale: st.scale, dynScale: st.dynScale, memoryStage: st.memoryStage, luma: shot.stats?.mean ?? null,
        })
      }
      if (s.errors.length) console.log('エラー', s.errors.slice(0, 5))
    } finally { await s.close() }
    writeFileSync(join(dir, 'metrics.json'), JSON.stringify(out, null, 1))
    console.log(`${label} ${run}回目: ${dir}`)
  }
} finally { await server.close() }
