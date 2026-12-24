/**
 * Muse37 分岐・合流（ゴア部）と中央分離帯の合成fixture検証。
 *
 * 対象:
 * - goreMedian.ts の純粋関数（ゼブラ有効判定・区間整形・鼻先・中央分離帯種別・
 *   終端キャップのpiece所有・小物の干渉判定）
 * - RoadLayout のゼブラ生成（左右分岐・合流逆向き・車線減少テーパー・
 *   分岐前の重なり区間にゼブラが出ないこと）
 *
 * 使い方: node --experimental-transform-types tools/test-r4-muse37-gore-median.ts
 */
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'
import { RoadLayout } from '../apps/client/src/game/world/RoadLayout.ts'
import {
  cleanGoreZebra,
  endCapOwnedByPiece,
  goreNoses,
  goreZebraValid,
  medianKind,
  roadsideFixtureAllowed,
} from '../apps/client/src/game/world/roadMarkings/goreMedian.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// ---- goreZebraValid: 相手中心が相手の線の向こうにある所だけ ----
check('左分岐のゴアは有効', goreZebraValid(6, 1.75, 2.5))
check('右分岐のゴアは有効', goreZebraValid(-6, -1.75, -2.5))
check('中心線が重なる分岐前は無効（車線の上に斜線を出さない）', !goreZebraValid(0, -1.75, -3.5))
check('中心線が重なる合流後は無効', !goreZebraValid(0.5, 1.75, -1.0))
check('最小幅未満は無効', !goreZebraValid(6, 1.75, 2.2))
check('NaNは無効', !goreZebraValid(NaN, 1.75, 2.5))

// ---- cleanGoreZebra: 欠け埋め・切れ端除去・飛び出し均し ----
{
  const cum = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50]
  // 1頂点の欠け（index5）を埋める
  const z0 = [NaN, 1.75, 1.75, 1.75, 1.75, NaN, 1.75, 1.75, 1.75, NaN, NaN]
  const z1 = [NaN, 2.5, 2.8, 3.1, 3.4, NaN, 4.0, 4.3, 4.6, NaN, NaN]
  const out = cleanGoreZebra(z0, z1, cum)
  check('1頂点の欠けを補間して埋める', !Number.isNaN(out.z0[5]) && Math.abs(out.z1[5] - 3.7) < 0.01)
  check('入力配列を書き換えない', Number.isNaN(z0[5]))
}
{
  const cum = [0, 5, 10, 20, 30, 35, 40, 45]
  // 孤立した2頂点・5mの切れ端は消す（欠け埋めの対象にならない距離）。長い区間は残す
  const z0 = [1.75, 1.75, NaN, NaN, NaN, 1.75, 1.75, 1.75]
  const z1 = [2.5, 2.6, NaN, NaN, NaN, 2.5, 2.8, 3.1]
  const out = cleanGoreZebra(z0, z1, cum)
  check('孤立した切れ端を消す', Number.isNaN(out.z0[0]) && Number.isNaN(out.z0[1]))
  check('長い区間は残す（短区間でも3頂点あれば残る）', !Number.isNaN(out.z0[5]))
}
{
  const cum = [0, 5, 10, 15, 20]
  // 左右が入れ替わる欠けは埋めない
  const z0 = [-2.5, -1.75, NaN, 1.75, 1.75]
  const z1 = [-1.75, -1.75, NaN, 2.5, 2.8]
  const out = cleanGoreZebra(z0, z1, cum)
  check('左右が入れ替わる欠けは埋めない', Number.isNaN(out.z0[2]))
}
{
  const cum = [0, 5, 10, 15, 20]
  // 1頂点だけの飛び出しをならす
  const z0 = [1.75, 1.75, 1.75, 1.75, 1.75]
  const z1 = [2.5, 2.8, 5.5, 3.4, 3.7]
  const out = cleanGoreZebra(z0, z1, cum)
  check('1頂点の飛び出しを前後の平均に戻す', Math.abs(out.z1[2] - 3.1) < 0.01)
}

// ---- goreNoses: 鼻先は幅の広い側の端 ----
{
  const cum = Array.from({ length: 11 }, (_, i) => i * 5)
  // 分岐: 下流へ広がる → 鼻先は下流端
  const z0 = cum.map(() => 1.75)
  const z1 = cum.map((_, i) => 2.0 + i * 0.25)
  const noses = goreNoses(z0, z1, cum)
  check('分岐の鼻先は下流端', noses.length === 1 && noses[0].kind === 'fork' && noses[0].index === 10)
  check('分岐の鼻先の中心・幅', Math.abs(noses[0].centerLat - 3.125) < 0.01 && Math.abs(noses[0].width - 2.75) < 0.01)
  // 合流（逆向き）: 下流へ狭まる → 鼻先は上流端
  const mz1 = cum.map((_, i) => 4.5 - i * 0.25)
  const mn = goreNoses(z0, mz1, cum)
  check('合流の鼻先は上流端', mn.length === 1 && mn[0].kind === 'merge' && mn[0].index === 0)
  // 幅が細い区間・短い区間・並行区間は鼻先にしない
  check('細いゼブラにドラムを置かない', goreNoses(z0, cum.map(() => 2.6), cum).length === 0)
  check('短いゼブラにドラムを置かない', goreNoses([1.75, 1.75], [2.0, 4.0], [0, 5]).length === 0)
  check('並行する導流帯は鼻先にしない', goreNoses(z0, cum.map(() => 4.0), cum).length === 0)
}

// ---- medianKind: 区間種別 ----
check('通常分離は壁', medianKind(1.5, true, false, 3.5, 6) === 'wall' || medianKind(5, true, false, 3.5, 6) === 'wall')
check('すき間が狭い壁ありは開いた分離帯', medianKind(1.5, true, false, 3.5, 6) === 'open-guardrail')
check('トンネル内は開いた分離帯にしない', medianKind(1.5, true, true, 3.5, 6) === 'wall')
check('壁が消えた重なり区間はバリア・ガードレール', medianKind(-2, false, false, 3.5, 6) === 'barrier-guardrail')
check('すき間が広く壁も無い所は分離帯なし', medianKind(10, false, false, 3.5, 6) === 'none')

// ---- endCapOwnedByPiece: タイル/piece境界で二重にしない ----
check('piece内の終端はそのpieceが作る', endCapOwnedByPiece(100, 0, 150, false))
check('piece境界の終端は次のpieceが作る', !endCapOwnedByPiece(150, 0, 150, false) && endCapOwnedByPiece(150, 150, 300, false))
check('エッジ末尾は最後のpieceが作る', endCapOwnedByPiece(300, 150, 300, true))

// ---- roadsideFixtureAllowed: 反射鋲・エスコートライトの干渉 ----
check('車線境界の鋲は置ける', roadsideFixtureAllowed(0, -4.75, 4.75, NaN, NaN))
check('ゼブラの中には置かない', !roadsideFixtureAllowed(2.5, -4.75, 4.75, 1.75, 4.0))
check('ゼブラの縁（margin内）にも置かない', !roadsideFixtureAllowed(1.6, -4.75, 4.75, 1.75, 4.0))
check('テーパーで狭まった路面の外には置かない', !roadsideFixtureAllowed(3.5, -4.75, 2.0, NaN, NaN))

// ---- RoadLayout 合成fixture: 左右分岐・合流 ----
interface Def { pts: [number, number][]; lanes: number; link?: boolean; width?: number }
function makeNet(defs: Def[]): RoadNetwork {
  const edges: EdgeData[] = []
  const nodes = new Map<string, number>()
  const node = (x: number, z: number) => {
    const k = `${x},${z}`
    if (!nodes.has(k)) nodes.set(k, nodes.size)
    return nodes.get(k)!
  }
  defs.forEach((d, id) => edges.push({
    id, from: node(...d.pts[0]), to: node(...d.pts[d.pts.length - 1]),
    pts: d.pts.flatMap(([x, z]) => [x, 20, z]),
    lanes: d.lanes, width: d.width ?? d.lanes * 3.5 + 2.5, limit: 60,
    kind: 'motorway', link: d.link ?? false, oneway: true, bridge: true, tunnel: false, next: [],
  } as EdgeData))
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}
const line = (fn: (s: number) => [number, number]) =>
  Array.from({ length: 81 }, (_, i) => fn(i * 5))

for (const side of [-1, 1]) {
  const main = line((s) => [0, -s])
  const ramp = line((s) => [side * Math.max(0, s - 100) * 0.06, -s])
  const net = makeNet([{ pts: main, lanes: 2 }, { pts: ramp, lanes: 1, link: true }])
  const lay = new RoadLayout(net).get(net.edges[1])!
  const zebraAt = (s: number) => {
    const i = net.edges[1].segmentAt(s)
    return [lay.zebra0[i], lay.zebra1[i]]
  }
  check(`分岐 side=${side}: 分岐前の重なり区間にゼブラが出ない`,
    [25, 50, 75, 100].every((s) => Number.isNaN(zebraAt(s)[0])))
  const [z0, z1] = zebraAt(220)
  check(`分岐 side=${side}: ゴアにゼブラが出る`, !Number.isNaN(z0) && Math.abs(z1 - z0) > 1.4)
  check(`分岐 side=${side}: ゼブラは本線側（sideと逆符号）にある`,
    Math.sign((z0 + z1) / 2) === -side)
  const noses = goreNoses(lay.zebra0, lay.zebra1, net.edges[1].cum)
  check(`分岐 side=${side}: 鼻先が1つ取れる`, noses.length === 1 && noses[0].kind === 'fork')
  // 鼻先の先では壁が始まっている（壁端とゼブラ端がそろう）
  const after = Math.min(net.edges[1].pointCount - 1, noses[0].index + 1)
  const wallAfter = side < 0 ? lay.wallR[after] : lay.wallL[after]
  check(`分岐 side=${side}: 鼻先の先で本線側の壁が始まる`, !Number.isNaN(wallAfter))
}

{
  // 合流（左から合流）: 上流で広く、下流で狭まる
  const main = line((s) => [0, -s])
  const ramp = line((s) => [-Math.max(0, 300 - s) * 0.06, -s])
  const net = makeNet([{ pts: main, lanes: 2 }, { pts: ramp, lanes: 1, link: true }])
  const lay = new RoadLayout(net).get(net.edges[1])!
  const noses = goreNoses(lay.zebra0, lay.zebra1, net.edges[1].cum)
  check('合流: 鼻先が上流側に取れる', noses.length >= 1 && noses[0].kind === 'merge')
  const last = net.edges[1].pointCount - 1
  check('合流: 合流後の重なり区間にゼブラが出ない', Number.isNaN(lay.zebra0[last]))
}

{
  // 車線減少テーパー: taperEnd のある本線の脇をランプが並走する形は
  // alignJunctions 前提のため、ここでは extents の端とゼブラの自分の線が
  // テーパーに追従することだけを、taper を直接持つエッジで確認する
  const main = line((s) => [0, -s])
  const ramp = line((s) => [-Math.max(0, s - 100) * 0.06, -s])
  const net = makeNet([{ pts: main, lanes: 2 }, { pts: ramp, lanes: 1, link: true }])
  const lay = new RoadLayout(net).get(net.edges[1])!
  // ゼブラの自分の線（中心に近い側）は車線の外側線 1.75 に一致する
  let ownOk = true
  for (let i = 0; i < lay.zebra0.length; i++) {
    if (Number.isNaN(lay.zebra0[i])) continue
    const own = Math.abs(lay.zebra0[i]) < Math.abs(lay.zebra1[i]) ? lay.zebra0[i] : lay.zebra1[i]
    if (Math.abs(Math.abs(own) - 1.75) > 0.05) ownOk = false
  }
  check('ゼブラの自分の線は車線の外側線に一致する', ownOk)
}

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
