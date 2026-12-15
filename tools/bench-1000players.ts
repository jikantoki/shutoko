/**
 * 同時接続1000人でのプレイヤー配信・基準点判定の計測。
 * 使い方: node tools/bench-1000players.ts [人数]
 *
 * 旧方式（全員フル情報を毎tick全員へ）と新方式（近傍2500mは毎tick・遠方は軽い形を
 * 2秒ごと、格子で符号化を使い回す）を、配置3ケースで比べる。
 * - 分散: 23区相当（20km×15km）に一様
 * - 拠点集中: 10拠点（半径500m）に集まる
 * - イベント集中: 全員が半径300mに集まる（最悪ケース）
 * あわせて交通シミュレーションの LOD 基準点判定（車ごとに全基準点を走査）と
 * 125m格子の重複除去、接続ごとの可視判定配列（旧 visible）のメモリも数える。
 */
import { PlayerDistributor, dedupeFocus, playerMeta, PLAYER_FAR_EVERY } from '../apps/server/src/distribution.ts'
import type { RemotePlayer } from '../packages/shared/src/protocol.ts'

const N = Number(process.argv[2] ?? 1000)
// 決定的な乱数（再現性のため）
let seed = 123456789
const rand = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

function makePlayers(pos: (i: number) => { x: number; z: number }): RemotePlayer[] {
  const out: RemotePlayer[] = []
  for (let i = 0; i < N; i++) {
    const { x, z } = pos(i)
    out.push({
      id: i + 1,
      name: `プレイヤー${i + 1}`,
      userId: `user${i + 1}`,
      model: 'sedan',
      color: '#3366cc',
      plate: { region: '品川', classNo: '300', kana: 'あ', number: '12-34', kind: 'private' } as RemotePlayer['plate'],
      opts: { smoke: true, fog: 'white', head: 'led', wheelAspect: 55, wheelMaterial: 'aluminum', wheelColor: 'silver', caliper: '#888888', rideHeightMm: 0 } as RemotePlayer['opts'],
      x, y: 12.345678, z, h: rand() * Math.PI * 2, v: rand() * 25,
      lights: true, brake: false, auto: false,
    } as RemotePlayer)
  }
  return out
}

const cases: { name: string; pos: (i: number) => { x: number; z: number } }[] = [
  { name: '分散（20km×15km一様）', pos: () => ({ x: (rand() - 0.5) * 20000, z: (rand() - 0.5) * 15000 }) },
  {
    name: '拠点集中（10拠点・半径500m）',
    pos: (i) => {
      const hub = i % 10
      const hx = (hub % 5 - 2) * 4000
      const hz = (Math.floor(hub / 5) - 0.5) * 6000
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 500
      return { x: hx + Math.cos(a) * r, z: hz + Math.sin(a) * r }
    },
  },
  {
    name: 'イベント集中（半径300m）',
    pos: () => {
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 300
      return { x: Math.cos(a) * r, z: Math.sin(a) * r }
    },
  },
]

const kb = (b: number) => `${(b / 1024).toFixed(1)}KB`
const mbps = (bytesPerSec: number) => `${((bytesPerSec * 8) / 1e6).toFixed(1)}Mbps`

for (const c of cases) {
  seed = 123456789
  const players = makePlayers(c.pos)
  const dist = new PlayerDistributor()
  dist.begin(players)

  // 旧方式: 1回符号化して全員へ毎tick（10Hz）
  let t0 = performance.now()
  let legacy = ''
  for (let i = 0; i < 20; i++) legacy = dist.legacyMessage()
  const legacyMs = (performance.now() - t0) / 20
  const legacyBytes = Buffer.byteLength(legacy)

  // 新方式: 近傍（格子キャッシュ）＋遠方（2秒ごと）
  t0 = performance.now()
  let nearTotal = 0
  let nearMax = 0
  const REPS = 20
  for (let rep = 0; rep < REPS; rep++) {
    dist.begin(players)
    nearTotal = 0
    nearMax = 0
    for (const p of players) {
      const b = dist.near(p.x, p.z, null).buf.byteLength
      nearTotal += b
      if (b > nearMax) nearMax = b
    }
  }
  const nearMs = (performance.now() - t0) / REPS
  const farBytes = dist.far().byteLength
  const metaBytes = Buffer.byteLength(JSON.stringify({ t: 'playersMeta', list: players.map(playerMeta) }))

  const legacyPerClient = legacyBytes * 10
  const newPerClient = (nearTotal / N) * 10 + farBytes / (PLAYER_FAR_EVERY / 10)
  console.log(`\n== ${c.name}（${N}人）==`)
  console.log(`旧方式: 1回 ${kb(legacyBytes)}・符号化 ${legacyMs.toFixed(2)}ms/tick → 1人 ${kb(legacyPerClient)}/s・全体 ${mbps(legacyPerClient * N)}`)
  console.log(
    `新方式: 近傍平均 ${kb(nearTotal / N)}/回（最大 ${kb(nearMax)}）・遠方 ${kb(farBytes)}/2秒・静的情報の差分は初回 ${kb(metaBytes)} のみ・符号化 ${nearMs.toFixed(2)}ms/tick → 1人 ${kb(newPerClient)}/s・全体 ${mbps(newPerClient * N)}`,
  )
}

// 基準点（focus）判定: 車56,389台のうち毎tick判定するのは1/5、基準点1000人を走査
{
  seed = 987654321
  const players = makePlayers(() => ({ x: (rand() - 0.5) * 20000, z: (rand() - 0.5) * 15000 }))
  const focus = players.map((p) => ({ x: p.x, z: p.z }))
  const deduped: { x: number; z: number }[] = []
  const nDedup = dedupeFocus(focus, deduped, new Set())
  const vehicles = 56389
  const judged = Math.ceil(vehicles / 5)
  const scan = (pts: { x: number; z: number }[]) => {
    let hits = 0
    for (let i = 0; i < judged; i++) {
      const ex = (rand() - 0.5) * 20000
      const ez = (rand() - 0.5) * 15000
      let k = 10
      for (const f of pts) {
        const dx = ex - f.x
        const dz = ez - f.z
        const d2 = dx * dx + dz * dz
        if (d2 <= 1800 * 1800) { k = 1; break }
        if (d2 <= 4500 * 4500) k = 5
      }
      if (k === 1) hits++
    }
    return hits
  }
  for (const [label, pts] of [['重複除去なし', focus], [`125m格子で重複除去（${nDedup}点）`, deduped]] as const) {
    seed = 555
    const t0 = performance.now()
    const REPS = 5
    for (let i = 0; i < REPS; i++) scan(pts)
    console.log(`\n基準点判定 ${label}: ${((performance.now() - t0) / REPS).toFixed(2)}ms/tick（1シミュレーション分・判定対象 ${judged.toLocaleString()}台）`)
  }
  // 集中ケースの重複除去
  seed = 123456789
  const clustered = makePlayers(() => {
    const a = rand() * Math.PI * 2
    const r = Math.sqrt(rand()) * 300
    return { x: Math.cos(a) * r, z: Math.sin(a) * r }
  })
  const out: { x: number; z: number }[] = []
  console.log(`イベント集中時の基準点: ${N}人 → ${dedupeFocus(clustered, out, new Set())}点`)
}

console.log(`\n旧 visible 配列（全エッジ約83万本×1バイト/接続）: ${N}人で約${((830000 * N) / 1e6).toFixed(0)}MB（未使用だったため削除）`)
console.log('MOB配信の目安: スナップショットは1台20バイト・5Hz。半径1500m内に600台なら約60KB/s/人、')
console.log('1000人で約480Mbps。画質の表示距離（500/700/1100m）に合わせて送る範囲を絞ると面積比で減る')
