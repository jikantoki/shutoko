/**
 * 首都高入口案内（一般道から入口ランプへ）の合成ネットワーク検証。
 *
 * - 一般道の進入方向の約100m手前に緑の入口案内を1枚出す
 * - 同じ進入方向から左右2方向の入口へ行ける場合は1枚にまとめる
 * - 出口ランプ側には入口案内を出さない
 * - evictFar で捨て、addEdges で再計画できる
 * - 近傍メッシュ生成（テクスチャ描画含む）が例外なく回る
 *
 * 使い方: node --experimental-transform-types tools/test-entrance-signs.ts
 */
import { RoadNetwork, junctionsOf, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'
import { GuideSigns } from '../apps/client/src/game/world/GuideSigns.ts'

let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++
    console.log(`NG: ${msg}`)
  } else {
    console.log(`OK: ${msg}`)
  }
}

// Canvas スタブ（描画内容ではなく生成が回ることの確認用）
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

const edges: EdgeData[] = []
let id = 0
function road(
  pts: [number, number][],
  kind: EdgeData['kind'],
  lanes: number,
  from: number,
  to: number,
  o: Partial<EdgeData> = {},
): EdgeData {
  const e: EdgeData = {
    id: id++,
    from,
    to,
    pts: pts.flatMap(([x, z]) => [x, o.bridge ? 12 : 0, z]),
    lanes,
    width: lanes * 3.5 + 1,
    limit: kind === 'motorway' ? 60 : 40,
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

// 一般道（東向き）が入口ノード 2 で終わり、左右2方向の入口ランプへ分かれる
const approach = road([[0, 0], [300, 0]], 'primary', 4, 1, 2, { name: '芝公園通り', ref: '301' })
const rampLeft = road([[300, 0], [520, -160], [700, -220]], 'motorway', 1, 2, 3, {
  link: true,
  oneway: true,
  bridge: true,
  dest: '羽田・横浜方面',
})
const mainLeft = road([[700, -220], [1300, -220]], 'motorway', 2, 3, 4, {
  name: '首都高速1号羽田線',
  ref: '1',
  oneway: true,
  bridge: true,
  dest: '羽田方面',
})
rampLeft.next = [mainLeft.id]
const rampRight = road([[300, 0], [520, 160], [700, 220]], 'motorway', 1, 2, 5, {
  link: true,
  oneway: true,
  bridge: true,
  dest: '銀座・上野方面',
})
const mainRight = road([[700, 220], [1300, 220]], 'motorway', 2, 5, 6, {
  name: '首都高速都心環状線',
  ref: 'C1',
  oneway: true,
  bridge: true,
})
rampRight.next = [mainRight.id]

// 出口ランプ（本線から一般道へ）には入口案内を出さない
const exitMain = road([[0, 900], [600, 900]], 'motorway', 2, 10, 11, {
  name: '首都高速5号池袋線',
  ref: '5',
  oneway: true,
  bridge: true,
})
const exitRamp = road([[600, 900], [820, 1040], [1000, 1100]], 'motorway', 1, 11, 12, {
  link: true,
  oneway: true,
  bridge: true,
  dest: '池袋方面',
})
exitMain.next = [exitRamp.id]
road([[1000, 1100], [1400, 1100]], 'primary', 2, 12, 13, { name: '出口先通り' })

const net = new RoadNetwork({
  edges,
  points: [{ kind: 'motorway_junction', x: 300, z: 0, name: '芝公園入口' }],
} as unknown as NetworkData)
junctionsOf(net)

const signs = new GuideSigns(
  net,
  undefined,
  [{ x: 300, z: 0, name: '芝公園入口', en: 'Shiba-koen Entrance', ref: '103' }],
  null,
  { autoStart: false },
)
while (!signs.initialPlanned) signs.pump(4)

interface EntranceSpecLike {
  kind: string
  x: number
  z: number
  entrance?: {
    header: string
    distLabel?: string
    entries: { name: string; route: string; ref: string; dest: string; arrow: string }[]
  }
}
const specs = (signs as unknown as { specs: EntranceSpecLike[] }).specs
const entrances = specs.filter((s) => s.kind === 'entrance')
assert(entrances.length === 1, `入口案内は進入方向ごとに1枚 (${entrances.length})`)
assert(signs.entranceCount === 1 && signs.entranceDirectionCount === 2, '入口案内1枚・2方向を数える')
const sign = entrances[0]
assert(!!sign?.entrance, '入口案内の中身がある')
assert(sign.entrance?.header === '首都高速入口', '見出しは首都高速入口')
assert(sign.entrance?.distLabel === '100m先', `約100m手前の予告距離を出す (${sign.entrance?.distLabel})`)
assert(Math.abs(sign.x - 200) < 25 && Math.abs(sign.z) < 25, `入口の約100m手前に置く (${sign.x.toFixed(0)}, ${sign.z.toFixed(0)})`)
const entries = sign.entrance?.entries ?? []
assert(entries.length === 2, '左右2方向を1枚にまとめる')
assert(entries[0].arrow === 'left' && entries[0].name === '芝公園' && entries[0].route === '1号羽田線', '左方向は芝公園入口・1号羽田線')
assert(entries[0].ref === '1' && entries[0].dest === '羽田・横浜方面', '左方向の路線記号と方面')
assert(entries[1].arrow === 'right' && entries[1].route === '都心環状線' && entries[1].ref === 'C1', '右方向は都心環状線 C1')
assert(!entrances.some((s) => s.z > 700), '出口ランプ側には入口案内を出さない')

// 近傍メッシュ生成（テクスチャ描画含む）
for (let i = 0; i < 100 && signs.progress.pendingMeshes > 0; i++) {
  signs.update(120, 0, 900, { x: 1, z: 0 })
}
signs.update(120, 0, 900, { x: 1, z: 0 })
assert(signs.progress.liveMeshes > 0, '入口案内のメッシュが作られる')
signs.setNight(1)
signs.setNight(0)

// evictFar で捨て、addEdges で再計画できる
signs.evictFar(100000, 100000, 500)
const afterEvict = (signs as unknown as { specs: EntranceSpecLike[] }).specs.filter((s) => s.kind === 'entrance')
assert(afterEvict.length === 0, 'evictFar で遠方の入口案内を捨てる')
const approachEdge = net.groundEdges.find((e) => e.id === approach.id)!
signs.addEdges([], [approachEdge], 200, 0, 2200)
for (let i = 0; i < 10000 && signs.progress.queuedJobs + signs.progress.runningJobs > 0; i++) {
  signs.pump(4)
}
const afterAdd = (signs as unknown as { specs: EntranceSpecLike[] }).specs.filter((s) => s.kind === 'entrance')
assert(afterAdd.length === 1, `addEdges で入口案内を再計画する (${afterAdd.length})`)

signs.dispose()
console.log(failures === 0 ? '\nall OK' : `\n${failures} 件 NG`)
if (failures > 0) process.exit(1)
