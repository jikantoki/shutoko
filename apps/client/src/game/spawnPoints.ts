/**
 * 新規開始（保存位置なし）のスポーン地点。
 *
 * 以前は東京駅〜皇居の行幸通り1件だけだったが、初回の景色に変化を持たせるため
 * 10件追加し、行幸通りを含む全11件から等確率でランダムに選ぶ。
 *
 * 決めるタイミングが重要: タイル分割データがある環境では、ネットワークを
 * 読み込む前に地点を決め、そのアンカー座標をタイル常駐の中心にしないと、
 * 赤羽・葛西臨海公園のような遠い地点の道路が常駐範囲（原点中心・半径3.5km）に
 * 入らず、スポーン先のエッジが存在しない。Game 側は
 * 「地域再読み込み位置 → 保存位置 → 新規スポーン地点」の優先順位で
 * 読み込み前にこのモジュールから地点を1件決める。
 *
 * 各地点は「アンカー緯度経度（置きたい道路の中心線上の点）＋道路名＋
 * 進みたい向き」で定義し、読み込み後の実ネットワークから
 * sim 対象・2車線以上（simLanes >= 2）・ランプ／トンネル／高速でない
 * エッジを探して、一番左の車線（laneOffset(e, 0)）に道路の向きで置く。
 * edgeId を直接書かないのは、データ再生成で番号が変わっても
 * 同じ場所・同じ向きに置けるようにするため。
 * 交差点の真ん中や直後に置くと後続車・交差交通の邪魔になるので、
 * 区間の端から25m以上離れた位置に寄せる。
 */
import { lonLatToLocal, type Edge, type RoadNetwork } from '@shutoko/shared'

export interface SpawnPoint {
  id: string
  /** 地点の名前（ログ・ドキュメント用） */
  label: string
  /** アンカー（置きたい道路の中心線上の緯度経度） */
  lat: number
  lon: number
  /** 道路名（部分一致）。無名路の地点では省略し、向きと距離だけで選ぶ */
  roadName?: string
  /** 進みたい向き（x=東、z=南の単位ベクトルに近い値） */
  dirX: number
  dirZ: number
  /**
   * 行幸通りだけの従来方式: アンカー近傍ではなく、名前・向き・車線数が
   * 合う区間のうち一番長いものを選び、区間の45%地点に置く
   * （従来の開始位置をそのまま残すため）。
   */
  longestNamed?: boolean
}

export const SPAWN_POINTS: readonly SpawnPoint[] = [
  {
    id: 'gyoko',
    label: '東京駅〜皇居・行幸通り',
    lat: 35.68269,
    lon: 139.761028,
    roadName: '行幸通り',
    dirX: 0.964,
    dirZ: 0.266,
    longestNamed: true,
  },
  {
    id: 'shinjuku',
    label: '新宿駅西口ロータリー（京王百貨店周辺）',
    lat: 35.689962,
    lon: 139.698789,
    roadName: '四谷角筈線',
    dirX: 0.113,
    dirZ: 0.994,
  },
  {
    id: 'akabane',
    label: '赤羽駅東口側の大通り（補助第89号線）',
    lat: 35.778602,
    lon: 139.722691,
    roadName: '補助第89号線',
    dirX: 0.155,
    dirZ: 0.988,
  },
  {
    id: 'kasai-rinkai',
    label: '葛西臨海公園出口付近（公園前の道）',
    lat: 35.64359,
    lon: 139.86317,
    dirX: 0.924,
    dirZ: 0.382,
  },
  {
    id: 'daiba',
    label: '台場一丁目交差点付近（台場青海線）',
    lat: 35.62845,
    lon: 139.776005,
    roadName: '台場青海線',
    dirX: 0.831,
    dirZ: -0.556,
  },
  {
    id: 'gotanda',
    label: '五反田駅ロータリー付近（環状六号線）',
    lat: 35.625619,
    lon: 139.724076,
    roadName: '環状六号線',
    dirX: -0.852,
    dirZ: 0.524,
  },
  {
    id: 'sakuradamon',
    label: '桜田門駅付近（内堀通り）',
    lat: 35.677388,
    lon: 139.752067,
    roadName: '内堀通り',
    dirX: -0.944,
    dirZ: 0.33,
  },
  {
    id: 'akihabara',
    label: '秋葉原駅付近（中央通り）',
    lat: 35.698964,
    lon: 139.771395,
    roadName: '中央通り',
    dirX: -0.09,
    dirZ: 0.996,
  },
  {
    id: 'kachidoki',
    label: '勝どき駅付近（晴海通り）',
    lat: 35.65987,
    lon: 139.777229,
    roadName: '晴海通り',
    dirX: 0.616,
    dirZ: 0.788,
  },
  {
    id: 'shinagawa',
    label: '品川駅付近（第一京浜）',
    lat: 35.627643,
    lon: 139.737666,
    roadName: '第一京浜',
    dirX: 0.093,
    dirZ: 0.996,
  },
  {
    id: 'waseda',
    label: '早稲田大学付近（新目白通り）',
    lat: 35.711024,
    lon: 139.72195,
    roadName: '新目白通り',
    dirX: 0.947,
    dirZ: 0.322,
  },
]

/** 新規スポーン地点を等確率で1件選ぶ（rng はテスト用に差し替え可能） */
export function pickSpawnPoint(rng: () => number = Math.random): SpawnPoint {
  const i = Math.min(SPAWN_POINTS.length - 1, Math.max(0, Math.floor(rng() * SPAWN_POINTS.length)))
  return SPAWN_POINTS[i]
}

/** アンカーのゲーム内座標（タイル常駐の中心に使う） */
export function spawnAnchorXz(point: SpawnPoint): { x: number; z: number } {
  const [x, z] = lonLatToLocal(point.lon, point.lat)
  return { x, z }
}

export interface ResolvedSpawn {
  point: SpawnPoint
  edge: Edge
  /** 区間始点からの距離（m）。交差点から離してある */
  s: number
  /** アンカーからエッジ中心線までの距離（m） */
  anchorDistM: number
}

/** アンカーからこの距離（m）以内のエッジだけを候補にする */
const SEARCH_RADIUS_M = 220
/** 区間の端（交差点）から最低限離す距離（m） */
const END_MARGIN_M = 25
/** 短すぎる区間は交差点に近すぎるので候補から外す */
const MIN_EDGE_LENGTH_M = 45

/** 点 (x,z) からエッジ中心線への最寄り位置と、その地点の進行方向 */
function closestOnEdge(
  edge: Edge,
  x: number,
  z: number,
): { dist: number; s: number; dx: number; dz: number } {
  let best = { dist: Infinity, s: 0, dx: 1, dz: 0 }
  for (let i = 0; i < edge.pointCount - 1; i++) {
    const x0 = edge.xs[i]
    const z0 = edge.zs[i]
    const vx = edge.xs[i + 1] - x0
    const vz = edge.zs[i + 1] - z0
    const len2 = vx * vx + vz * vz
    if (len2 <= 0) continue
    const t = Math.min(1, Math.max(0, ((x - x0) * vx + (z - z0) * vz) / len2))
    const dist = Math.hypot(x - (x0 + vx * t), z - (z0 + vz * t))
    if (dist < best.dist) {
      const segLen = edge.cum[i + 1] - edge.cum[i]
      const inv = 1 / Math.sqrt(len2)
      best = { dist, s: edge.cum[i] + segLen * t, dx: vx * inv, dz: vz * inv }
    }
  }
  return best
}

/** スポーンに使えるエッジか（2車線以上・地上の一般道・MOB が走る道） */
function usable(edge: Edge): boolean {
  return (
    edge.sim &&
    !edge.link &&
    !edge.tunnel &&
    edge.kind !== 'motorway' &&
    edge.kind !== 'service' &&
    edge.simLanes >= 2 &&
    edge.length >= MIN_EDGE_LENGTH_M
  )
}

/**
 * 読み込み済みネットワークの中で、地点に対応するエッジと置く位置を決める。
 * 見つからなければ null（呼び出し側が従来のフォールバックに落とす）。
 */
export function resolveSpawnPoint(net: RoadNetwork, point: SpawnPoint): ResolvedSpawn | null {
  const anchor = spawnAnchorXz(point)
  if (point.longestNamed) {
    // 従来の行幸通り: 東向き・3車線以上で一番長い区間の45%地点
    const edge = net.edges
      .filter(
        (e) =>
          usable(e) &&
          e.oneway &&
          e.lanes >= 3 &&
          point.roadName !== undefined &&
          e.name.includes(point.roadName) &&
          e.xs[e.pointCount - 1] > e.xs[0],
      )
      .sort((a, b) => b.length - a.length)[0]
    if (!edge) return null
    const s = edge.length * 0.45
    return { point, edge, s, anchorDistM: closestOnEdge(edge, anchor.x, anchor.z).dist }
  }

  let best: (ResolvedSpawn & { score: number }) | null = null
  for (const edge of net.edges) {
    if (!usable(edge)) continue
    if (point.roadName && !edge.name.includes(point.roadName)) continue
    // 外接円で大まかに弾いてから中心線との距離を測る
    if (Math.hypot(edge.cx - anchor.x, edge.cz - anchor.z) > SEARCH_RADIUS_M + edge.radius) continue
    const near = closestOnEdge(edge, anchor.x, anchor.z)
    if (near.dist > SEARCH_RADIUS_M) continue
    const dot = near.dx * point.dirX + near.dz * point.dirZ
    if (dot < 0.5) continue // 反対車線・交差する道を除く
    // アンカーに近く、向きが合い、長くて車線が多い区間を優先する
    const score = near.dist + (1 - dot) * 120 - Math.min(edge.length, 200) * 0.15 - edge.simLanes * 4
    if (best && score >= best.score) continue
    const margin = Math.min(END_MARGIN_M, edge.length * 0.35)
    const s = Math.min(edge.length - margin, Math.max(margin, near.s))
    best = { point, edge, s, anchorDistM: near.dist, score }
  }
  if (!best) return null
  const { score: _score, ...resolved } = best
  return resolved
}
