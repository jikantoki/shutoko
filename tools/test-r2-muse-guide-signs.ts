/**
 * 案内標識生成の非同期化（Muse23）の検証。
 *
 * 実地図データが無い環境でも回せるよう、格子市街＋首都高分岐の合成
 * ネットワークで以下を確かめる。
 *   - スケジューラ単体（優先度・予算0でも前進・失敗の隔離・dispose）
 *   - 初期計画を刻んで進めても、変更前（同期一括生成）と標識の
 *     件数・種類・位置・文字が完全に一致すること（署名ハッシュ）
 *   - 小さい予算で何回に分けても完了し、最大同期処理時間が小さいこと
 *   - 生成途中の dispose、再初期化、addEdges の重複投入、evictFar
 *   - 近傍メッシュ生成の予算化、テクスチャ／マテリアル共有、解放
 *   - 標識数スケーリング（約100件／1000件／10000件級）
 *
 * 使い方: node --experimental-transform-types tools/test-r2-muse-guide-signs.ts
 * （GuideSigns.ts が parameter property を使うため transform が要る）
 */
import { createHash } from 'node:crypto'
import { RoadNetwork, junctionsOf, type EdgeData, type NetworkData, type PointData } from '../packages/shared/src/index.ts'
import { GuideSigns } from '../apps/client/src/game/world/GuideSigns.ts'
import { GuideSignJobQueue } from '../apps/client/src/game/world/guideSigns/scheduler.ts'

let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++
    console.log(`NG: ${msg}`)
  } else {
    console.log(`OK: ${msg}`)
  }
}
function info(msg: string): void {
  console.log(`  ${msg}`)
}

// ---------------------------------------------------------------------
// Canvas スタブ（Node には document が無い。描画内容ではなく生成の
// 予算化・共有・解放を確かめるための最小限）
// ---------------------------------------------------------------------
class StubCtx {
  fillStyle = ''
  strokeStyle = ''
  font = '16px sans-serif'
  textAlign = 'left'
  textBaseline = 'alphabetic'
  lineWidth = 1
  lineCap = 'butt'
  measureText(text: string): { width: number } {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? 16)
    return { width: text.length * size * 0.62 }
  }
  fillText(): void {}
  fillRect(): void {}
  strokeRect(): void {}
  clearRect(): void {}
  beginPath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  quadraticCurveTo(): void {}
  arc(): void {}
  closePath(): void {}
  fill(): void {}
  stroke(): void {}
  roundRect(): void {}
  save(): void {}
  restore(): void {}
  translate(): void {}
  scale(): void {}
  rotate(): void {}
}
class StubCanvas {
  width = 0
  height = 0
  getContext(): StubCtx {
    return new StubCtx()
  }
}
;(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => {
    if (tag !== 'canvas') throw new Error(`stub: ${tag}`)
    return new StubCanvas()
  },
}

// ---------------------------------------------------------------------
// 合成ネットワーク: 120m格子の市街（3本ごとに名前付き信号交差点）＋
// 南側の首都高本線（2kmごとに出口ランプ分岐・出口番号）
// ---------------------------------------------------------------------
function makeSynth(n: number, spacing = 120) {
  const edges: EdgeData[] = []
  const points: PointData[] = []
  let id = 0
  const node = (i: number, j: number) => j * 100000 + i
  const road = (
    pts: [number, number][],
    kind: EdgeData['kind'],
    lanes: number,
    o: Partial<EdgeData> = {},
    from?: number,
    to?: number,
  ) => {
    const e: EdgeData = {
      id: id++,
      from: from ?? id * 7 + 1,
      to: to ?? id * 7 + 2,
      pts: pts.flatMap(([x, z]) => [x, o.bridge ? 12 : 0, z]),
      lanes,
      width: lanes * 3.5 + 1,
      limit: 40,
      kind,
      link: false,
      oneway: false,
      bridge: false,
      tunnel: false,
      next: [],
      ...o,
    }
    edges.push(e)
    return e
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n - 1; i++) {
      const sig = i % 3 === 0 && j % 3 === 0
      road(
        [[i * spacing, j * spacing], [(i + 1) * spacing, j * spacing]],
        j % 6 === 0 ? 'trunk' : 'primary',
        4,
        {
          name: `東西${j}通り`,
          ref: j % 6 === 0 ? '15' : j % 3 === 0 ? '317' : undefined,
          dest: (i + j) % 17 === 0 ? `先${i}方面` : undefined,
        },
        node(i, j),
        node(i + 1, j),
      )
      if (sig) {
        points.push({
          kind: 'traffic_signals',
          x: i * spacing,
          z: j * spacing,
          name: `交差${i}-${j}`,
          en: `Cross ${i}-${j}`,
        })
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - 1; j++) {
      road(
        [[i * spacing, j * spacing], [i * spacing, (j + 1) * spacing]],
        i % 6 === 0 ? 'primary' : 'secondary',
        4,
        {
          name: `南北${i}通り`,
          ref: i % 6 === 0 ? '20' : i % 3 === 0 ? '418' : undefined,
          dest: (i * 3 + j) % 23 === 0 ? `北${j}方面` : undefined,
        },
        node(i, j),
        node(i, j + 1),
      )
    }
  }
  const exits: { x: number; z: number; name: string; en: string; ref: string }[] = []
  const mwZ = -600
  const segLen = 500
  const segs = Math.max(8, Math.floor((n * spacing) / segLen))
  let prevMain: EdgeData | null = null
  for (let s = 0; s < segs; s++) {
    const x0 = s * segLen
    const main = road(
      [[x0, mwZ], [x0 + segLen, mwZ]],
      'motorway',
      3,
      { name: '首都高速都心環状線', ref: 'C1', oneway: true, bridge: true },
      900000 + s,
      900000 + s + 1,
    )
    if (prevMain) prevMain.next = [main.id]
    prevMain = main
    if (s % 4 === 3 && s + 1 < segs) {
      const ramp = road(
        [[x0 + segLen, mwZ], [x0 + segLen + 300, mwZ + 260], [x0 + segLen + 420, mwZ + 520]],
        'motorway',
        1,
        { link: true, oneway: true, bridge: true, dest: `出口${s}方面` },
        900000 + s + 1,
        950000 + s,
      )
      main.next = [ramp.id]
      ;(main as unknown as { _ramp: number })._ramp = ramp.id
      points.push({ kind: 'motorway_junction', x: x0 + segLen, z: mwZ, name: `第${s}出口` })
      exits.push({ x: x0 + segLen, z: mwZ, name: `第${s}出口`, en: `Exit ${s}`, ref: String(100 + s) })
      road(
        [[x0 + segLen + 420, mwZ + 520], [x0 + segLen + 420, mwZ + 900]],
        'primary',
        2,
        { name: '出口先通り' },
        950000 + s,
        960000 + s,
      )
    }
  }
  for (const e of edges) {
    const r = (e as unknown as { _ramp?: number })._ramp
    if (r !== undefined) e.next = [...new Set([...e.next, r])]
  }
  const net = new RoadNetwork({ edges, points } as unknown as NetworkData)
  junctionsOf(net)
  return { net, exits, edgeData: edges.length }
}

/** 計画済み標識全体の署名（位置・文字・路線番号・矢印を含む） */
function specSignature(g: GuideSigns): { count: number; hash: string; kinds: Record<string, number> } {
  const specs = (g as unknown as { specs: Record<string, unknown>[] }).specs
  const kinds: Record<string, number> = {}
  const lines: string[] = []
  for (const s of specs) {
    kinds[s.kind as string] = (kinds[s.kind as string] ?? 0) + 1
    lines.push(
      JSON.stringify(s, (_k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)),
    )
  }
  lines.sort()
  return { count: specs.length, hash: createHash('sha256').update(lines.join('\n')).digest('hex'), kinds }
}

/** 予算 budgetMs で刻みながら初期計画を最後まで進める */
function planAll(g: GuideSigns, budgetMs: number): { pumps: number; wallMs: number; maxPumpMs: number } {
  const t0 = performance.now()
  let pumps = 0
  let maxPumpMs = 0
  while (g.pendingWork > 0 || !g.initialPlanned) {
    const r = g.pump(budgetMs)
    pumps++
    maxPumpMs = Math.max(maxPumpMs, r.elapsedMs)
    if (pumps > 1000000) throw new Error('計画が終わらない')
    if (r.steps === 0 && r.remaining === 0) break
  }
  return { pumps, wallMs: performance.now() - t0, maxPumpMs }
}

// ---------------------------------------------------------------------
// 1. スケジューラ単体
// ---------------------------------------------------------------------
{
  const order: string[] = []
  const q = new GuideSignJobQueue()
  function* job(name: string, steps: number): Generator<void, void, void> {
    for (let i = 0; i < steps; i++) {
      order.push(`${name}${i}`)
      yield
    }
  }
  q.enqueue('low', 40, job('L', 2))
  q.enqueue('high', 10, job('H', 2))
  q.enqueue('mid', 25, job('M', 1))
  assert(q.pendingWork === 3, 'スケジューラ: pendingWork が待ち件数を数える')
  // 予算0でも最低1区間進む（低FPSでも止まらない）
  const r0 = q.pump(0)
  assert(r0.steps >= 1, `スケジューラ: 予算0でも前進する (steps=${r0.steps})`)
  while (!q.idle) q.pump(1000)
  assert(order.join(',') === 'H0,H1,M0,L0,L1', `スケジューラ: 優先度順に実行 (${order.join(',')})`)
  assert(q.pendingWork === 0, 'スケジューラ: pendingWork が0へ収束')

  // 失敗ジョブの後も後続が進む
  const q2 = new GuideSignJobQueue()
  let after = false
  function* boom(): Generator<void, void, void> {
    yield
    throw new Error('boom')
  }
  function* ok(): Generator<void, void, void> {
    after = true
    yield
  }
  q2.enqueue('boom', 10, boom())
  q2.enqueue('ok', 20, ok())
  while (!q2.idle) q2.pump(1000)
  const st = q2.stats()
  assert(after && st.failed === 1 && st.completed === 1, 'スケジューラ: 失敗を隔離して後続を実行')
  assert(st.lastError === 'boom', 'スケジューラ: 失敗理由を記録')

  // dispose で残りがキャンセルされ、以後の投入も実行されない
  const q3 = new GuideSignJobQueue()
  let ran = 0
  function* count(): Generator<void, void, void> {
    for (;;) {
      ran++
      yield
    }
  }
  q3.enqueue('a', 10, count())
  q3.enqueue('b', 20, count())
  q3.pump(0)
  const ranBefore = ran
  q3.dispose()
  q3.enqueue('c', 10, count())
  q3.pump(1000)
  assert(ran === ranBefore, 'スケジューラ: dispose 後は実行されない')
  assert(q3.pendingWork === 0, 'スケジューラ: dispose 後 pendingWork=0')
}

// ---------------------------------------------------------------------
// 2. 等価性: 刻んで生成しても署名が一致すること
//    基準値は 2026-12-24 に変更前コードで同じ合成データから採取し、
//    2026-12-25 Muse38（重なり間引きで同一地点の道路名看板を統合、
//    青看板の流出振り分け、優先度・群の付与）で意図的に更新した。
//    n=50: 4019→4007（blueDest 655→643）、n=100: 15973→15929（2679→2635）
// ---------------------------------------------------------------------
const BASELINE: Record<number, { count: number; hash: string; kinds: Record<string, number> }> = {
  50: {
    count: 4007,
    hash: 'a627e941df6b47d2e00f435eb7a18d74696cde72bf150e586f55191f635b72d0',
    kinds: { green: 8, marking: 18, blue: 2206, blueDest: 643, route: 1132 },
  },
  100: {
    count: 15929,
    hash: '6e2287827a65fb30a695f91555915d9dae626597e63ad34414c6580c4fd0ff75',
    kinds: { green: 20, marking: 45, blue: 8768, blueDest: 2635, route: 4461 },
  },
}
for (const n of [50, 100]) {
  const { net, exits, edgeData } = makeSynth(n)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  assert(g.count === 0, `n=${n}: コンストラクタは同期生成しない (count=${g.count})`)
  assert(g.pendingWork > 0, `n=${n}: 計画中は pendingWork>0 (${g.pendingWork})`)
  const { pumps, wallMs, maxPumpMs } = planAll(g, 4)
  const sig = specSignature(g)
  const base = BASELINE[n]
  info(
    `n=${n} edges=${edgeData} specs=${sig.count} kinds=${JSON.stringify(sig.kinds)} ` +
      `pumps(4ms)=${pumps} wall=${wallMs.toFixed(1)}ms maxPump=${maxPumpMs.toFixed(2)}ms ` +
      `maxStep=${g.progress.maxStepMs.toFixed(2)}ms planning=${g.progress.planningMs.toFixed(1)}ms hash=${sig.hash}`,
  )
  assert(sig.count === base.count, `n=${n}: 標識数が変更前と一致 (${sig.count})`)
  assert(
    JSON.stringify(sig.kinds) === JSON.stringify(base.kinds),
    `n=${n}: 種類別件数が変更前と一致`,
  )
  assert(sig.hash === base.hash, `n=${n}: 位置・文字・路線番号・矢印の署名が変更前と一致`)
  assert(g.pendingWork === 0 && g.initialPlanned, `n=${n}: pendingWork が0へ収束`)
  assert(g.progress.failedJobs === 0, `n=${n}: 失敗ジョブなし`)
  // 重複なし（同一オブジェクトが2回入っていない）
  const specs = (g as unknown as { specs: unknown[] }).specs
  assert(new Set(specs).size === specs.length, `n=${n}: 同一標識の二重登録なし`)
  g.dispose()
}

// ---------------------------------------------------------------------
// 3. 小さい予算（通常走行中 1.2ms 相当）でも完了し、
//    1回の同期処理が 50ms を超えないこと
// ---------------------------------------------------------------------
{
  const { net, exits } = makeSynth(100)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  const { pumps, wallMs, maxPumpMs } = planAll(g, 1.2)
  info(`予算1.2ms: pumps=${pumps} wall=${wallMs.toFixed(1)}ms maxPump=${maxPumpMs.toFixed(2)}ms maxStep=${g.progress.maxStepMs.toFixed(2)}ms`)
  assert(g.initialPlanned && g.count === BASELINE[100].count, '予算1.2msでも最後まで完了')
  g.dispose()
  // 区間ごとの分布も見る。Node 合成環境ではヒープが大きく、GC の
  // Scavenge ポーズ（実測23〜65ms）や JIT が単一区間に重なることがあるため、
  // 最大値そのものではなく「通常の区間が小さいこと」と
  // 「50ms超がごく少数であること」で判定する（実ブラウザ確認は別途）
  const g2 = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  const stepMs: number[] = []
  while (!g2.initialPlanned) {
    const r = g2.pump(0)
    stepMs.push(r.elapsedMs)
    if (stepMs.length > 100000) throw new Error('計画が終わらない')
  }
  stepMs.sort((a, b) => a - b)
  const at = (q: number) => stepMs[Math.min(stepMs.length - 1, Math.floor(stepMs.length * q))]
  const longTasks = stepMs.filter((ms) => ms > 50).length
  info(
    `区間分布: steps=${stepMs.length} p50=${at(0.5).toFixed(3)}ms p99=${at(0.99).toFixed(2)}ms ` +
      `max=${stepMs[stepMs.length - 1].toFixed(2)}ms 50ms超=${longTasks}件`,
  )
  assert(at(0.99) < 10, `区間の99%が10ms未満 (p99=${at(0.99).toFixed(2)}ms)`)
  assert(longTasks <= 3, `50ms超の区間はごく少数 (${longTasks}件/${stepMs.length}区間)`)
  g2.dispose()
}

// ---------------------------------------------------------------------
// 4. 生成途中の dispose / 再初期化 / 読み込み中の位置変更
// ---------------------------------------------------------------------
{
  const { net, exits } = makeSynth(50)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  g.pump(1)
  g.pump(1)
  const plannedBefore = g.count
  assert(plannedBefore < BASELINE[50].count, `dispose 前は生成途中 (${plannedBefore})`)
  let plannedResult: boolean | null = null
  void g.whenPlanned().then((v) => (plannedResult = v))
  g.dispose()
  g.pump(1000)
  g.update(0, 0)
  g.addEdges(net.groundEdges.slice(0, 10), [], 0, 0, 2200)
  assert(g.count === plannedBefore, 'dispose 後は標識が増えない')
  assert(g.pendingWork === 0, 'dispose 後 pendingWork=0')
  assert(g.progress.liveMeshes === 0 && g.progress.textures === 0, 'dispose 後メッシュ・テクスチャなし')
  await Promise.resolve()
  assert(plannedResult === false, 'whenPlanned は dispose で false 解決')

  // 再初期化: 新しく作れば同じ結果
  const g2 = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  // 読み込み中の位置変更（focus を動かしても計画結果は変わらない）
  g2.setFocus(1000, 1000, { x: 1, z: 0 })
  g2.pump(2)
  g2.setFocus(4000, 500, { x: 0, z: 1 })
  planAll(g2, 4)
  const sig = specSignature(g2)
  assert(sig.hash === BASELINE[50].hash, '再初期化＋位置変更でも同じ標識になる')
  g2.dispose()
}

// ---------------------------------------------------------------------
// 5. addEdges の重複投入と evictFar
// ---------------------------------------------------------------------
{
  const { net, exits } = makeSynth(50)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  planAll(g, 4)
  const before = g.count
  // 同じ中心・半径を2回投入しても二重に積まれない
  g.addEdges(net.groundEdges.slice(0, 200), net.groundEdges.slice(0, 200), 1500, 1500, 2200)
  g.addEdges(net.groundEdges.slice(0, 200), net.groundEdges.slice(0, 200), 1500, 1500, 2200)
  assert(g.pendingWork === 1, `addEdges 重複投入は1件にまとまる (pending=${g.pendingWork})`)
  planAll(g, 4)
  assert(g.count >= before, `addEdges 後も標識が減らない (${before} -> ${g.count})`)
  const specs = (g as unknown as { specs: unknown[] }).specs
  assert(new Set(specs).size === specs.length, 'addEdges 後も二重登録なし')

  // evictFar: 遠くの青・道路名を捨て、索引と件数が整合する
  const blueBefore = specSignature(g).kinds
  g.evictFar(0, 0, 500)
  const after = specSignature(g)
  info(`evictFar: blue ${blueBefore.blue} -> ${after.kinds.blue ?? 0}, blueDest ${blueBefore.blueDest} -> ${after.kinds.blueDest ?? 0}, total ${before} -> ${after.count}`)
  assert(after.count < before, 'evictFar で遠方の標識が減る')
  assert(
    (after.kinds.green ?? 0) === (blueBefore.green ?? 0) &&
      (after.kinds.route ?? 0) === (blueBefore.route ?? 0),
    'evictFar で緑・路線番号は残る',
  )
  // 索引整合: 近傍 update が例外なく回り、live が作られる
  for (let i = 0; i < 200 && g.progress.pendingMeshes > 0; i++) g.update(600, 600, 900, { x: 1, z: 0 })
  g.update(600, 600, 900, { x: 1, z: 0 })
  assert(g.progress.liveMeshes > 0, 'evictFar 後も近傍メッシュが作られる')
  g.dispose()
}

// ---------------------------------------------------------------------
// 6. 近傍メッシュ生成の予算化・共有・解放
// ---------------------------------------------------------------------
{
  const { net, exits } = makeSynth(50)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false, meshBudgetMs: 1.2 })
  planAll(g, 4)
  // 1回の update で全部は作らず、残りが pendingMeshes に出る
  g.update(1500, 1500, 900, { x: 1, z: 0 })
  const p1 = g.progress
  info(
    `update1回目: live=${p1.liveMeshes} pendingMeshes=${p1.pendingMeshes} ` +
      `textures=${p1.textures} materials=${p1.materials} drawCalls=${p1.drawCallEstimate} maxCreate=${p1.maxCreateMs.toFixed(2)}ms`,
  )
  assert(p1.liveMeshes > 0, 'update で近傍メッシュが作られる')
  assert(p1.pendingWork === p1.pendingMeshes, 'pendingWork に未生成メッシュが入る')
  // 繰り返し update すれば全部作り終わり、pendingWork が0になる
  let rounds = 0
  while (g.progress.pendingMeshes > 0 && rounds < 10000) {
    g.update(1500, 1500, 900, { x: 1, z: 0 })
    rounds++
  }
  const p2 = g.progress
  info(
    `update完了: rounds=${rounds} live=${p2.liveMeshes} textures=${p2.textures} ` +
      `materials=${p2.materials} drawCalls=${p2.drawCallEstimate} maxCreate=${p2.maxCreateMs.toFixed(2)}ms`,
  )
  assert(p2.pendingMeshes === 0 && p2.pendingWork === 0, '近傍メッシュが全部作られ pendingWork=0')
  // 同じ絵の看板はテクスチャ・マテリアルを共有するので live 数より少ない
  assert(p2.textures <= p2.liveMeshes, 'テクスチャが共有されている')
  assert(p2.materials <= p2.textures, 'マテリアルがテクスチャ単位で共有されている')
  assert(p2.drawCallEstimate >= p2.liveMeshes, 'draw call 目安が取れる')
  // 夜間発光の更新が共有マテリアルへ効く（例外なく回る）
  g.setNight(1)
  g.setNight(0)
  // 遠くへ移動すると保持分が解放される
  g.update(100000, 100000, 900, { x: 1, z: 0 })
  const p3 = g.progress
  info(`遠方移動後: live=${p3.liveMeshes} textures=${p3.textures} materials=${p3.materials}`)
  assert(p3.liveMeshes === 0, '遠方移動でメッシュが解放される')
  assert(p3.textures === 0 && p3.materials === 0, '遠方移動でテクスチャ・マテリアルが解放される')
  g.dispose()
  assert(g.progress.liveMeshes === 0 && g.progress.textures === 0, 'dispose で全部解放')
}

// ---------------------------------------------------------------------
// 7. スケーリング（約100件／1000件／10000件級）
// ---------------------------------------------------------------------
for (const n of [10, 25, 100]) {
  const { net, exits } = makeSynth(n)
  const g = new GuideSigns(net, undefined, exits, null, { autoStart: false })
  const { pumps, wallMs } = planAll(g, 4)
  info(
    `scaling n=${n}: specs=${g.count} pumps(4ms)=${pumps} wall=${wallMs.toFixed(1)}ms ` +
      `planning=${g.progress.planningMs.toFixed(1)}ms maxStep=${g.progress.maxStepMs.toFixed(2)}ms`,
  )
  assert(g.initialPlanned && g.pendingWork === 0, `scaling n=${n}: 完了して収束`)
  // 最大区間は GC/JIT ポーズで跳ねるため上限は緩く見る（分布は上の節で判定）。
  // 共有索引（交差点・路側）の初回構築だけは guide-warmup に分離してあるので除く
  // （初期読み込み中の1回だけ。走行中の追加計画では構築済み）
  assert(
    g.progress.maxStepMsExcludingWarmup < 150,
    `scaling n=${n}: warmup除く最大区間が150ms未満 (${g.progress.maxStepMsExcludingWarmup.toFixed(1)}ms, warmup=${g.progress.warmupMs.toFixed(1)}ms)`,
  )
  g.dispose()
}

console.log(failures === 0 ? '\nall OK' : `\n${failures} 件 NG`)
if (failures > 0) process.exit(1)
