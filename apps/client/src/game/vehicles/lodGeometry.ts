/**
 * 遠くの車用の簡略ジオメトリ（LOD）を作る。
 *
 * 頂点クラスタリング（格子に丸めて近い頂点をまとめる）で三角形を減らす。
 * 2万三角形の車体でも数ミリ秒で終わり、形の輪郭（大きさ・屋根・窓の位置）は保たれる。
 * まとめた頂点の位置・法線・色などは平均を取る（角の陰影は丸くなるが、遠くの車では分からない）。
 * 実際のレースゲーム（Assetto Corsa の LOD A〜D、The Crew 2 の距離別モデル）と同じく、
 * 遠くの車ほど三角形の少ないモデルに切り替えるためのもの
 *
 * 起動時に全車種分をまとめて作るため、割り当てを抑えている:
 * - インデックス付き形状は toNonIndexed() で展開コピーせず、インデックスを引いて読む
 *   （角の並びは展開した場合とまったく同じなので、結果の形状も同じになる）
 * - 格子のキーは文字列（`${x},${y},${z}`）ではなく、範囲内なら1つの数に詰める
 *   （頂点ごとに文字列を作ると、全車種で数十万個の使い捨て文字列になる）。
 *   格子座標が詰められる範囲を外れたら従来の文字列キーに切り替える
 * - 三角形の重複判定キーも、クラスタ数が範囲内なら数に詰める
 */
import * as THREE from 'three'

/** 格子座標を数キーに詰められる範囲（各軸 -2048〜2047。車の大きさと格子0.05mでも ±100m 相当） */
const GRID_MIN = -2048
const GRID_SIZE = 4096
/** 三角形キーに詰められるクラスタ数の上限（3つ詰めても 2^51 で安全整数の範囲） */
const TRI_KEY_LIMIT = 131072

export function clusterSimplify(src: THREE.BufferGeometry, cell: number): THREE.BufferGeometry {
  const pos = src.attributes.position as THREE.BufferAttribute
  const index = src.index
  // 角（三角形の頂点）の数と、角 → 元の頂点番号。toNonIndexed() の展開順と同じ並び
  const n = index ? index.count : pos.count
  const cornerVertex = index ? (i: number) => index.getX(i) : (i: number) => i
  const posArr = pos.array as ArrayLike<number>
  const names = Object.keys(src.attributes)
  const attrs = names.map((k) => src.attributes[k] as THREE.BufferAttribute)
  // 頂点 → クラスタ番号。まず格子座標の範囲を見て、数キーで済むか決める
  const gx = new Int32Array(n)
  const gy = new Int32Array(n)
  const gz = new Int32Array(n)
  let numeric = true
  for (let i = 0; i < n; i++) {
    const v = cornerVertex(i) * 3
    const x = Math.round(posArr[v] / cell)
    const y = Math.round(posArr[v + 1] / cell)
    const z = Math.round(posArr[v + 2] / cell)
    gx[i] = x; gy[i] = y; gz[i] = z
    if (x < GRID_MIN || x >= GRID_MIN + GRID_SIZE || y < GRID_MIN || y >= GRID_MIN + GRID_SIZE || z < GRID_MIN || z >= GRID_MIN + GRID_SIZE) numeric = false
  }
  const clusterOf = new Int32Array(n)
  let clusters = 0
  if (numeric) {
    const keyMap = new Map<number, number>()
    for (let i = 0; i < n; i++) {
      const k = ((gx[i] - GRID_MIN) * GRID_SIZE + (gy[i] - GRID_MIN)) * GRID_SIZE + (gz[i] - GRID_MIN)
      let c = keyMap.get(k)
      if (c === undefined) keyMap.set(k, (c = clusters++))
      clusterOf[i] = c
    }
  } else {
    const keyMap = new Map<string, number>()
    for (let i = 0; i < n; i++) {
      const k = `${gx[i]},${gy[i]},${gz[i]}`
      let c = keyMap.get(k)
      if (c === undefined) keyMap.set(k, (c = clusters++))
      clusterOf[i] = c
    }
  }
  // クラスタごとの属性の平均
  const sums = attrs.map((a) => new Float64Array(clusters * a.itemSize))
  const counts = new Uint32Array(clusters)
  for (let i = 0; i < n; i++) {
    const c = clusterOf[i]
    counts[c]++
    const v = cornerVertex(i)
    for (let ai = 0; ai < attrs.length; ai++) {
      const a = attrs[ai]
      const s = sums[ai]
      const arr = a.array as ArrayLike<number>
      const base = v * a.itemSize
      const dst = c * a.itemSize
      for (let j = 0; j < a.itemSize; j++) s[dst + j] += arr[base + j]
    }
  }
  for (let ai = 0; ai < attrs.length; ai++) {
    const size = attrs[ai].itemSize
    const s = sums[ai]
    for (let c = 0; c < clusters; c++) for (let j = 0; j < size; j++) s[c * size + j] /= counts[c] || 1
    if (names[ai] === 'normal') {
      for (let c = 0; c < clusters; c++) {
        const l = Math.hypot(s[c * 3], s[c * 3 + 1], s[c * 3 + 2]) || 1
        s[c * 3] /= l; s[c * 3 + 1] /= l; s[c * 3 + 2] /= l
      }
    }
  }
  // 3頂点が別のクラスタに残った三角形だけ残す（同じ三角形の重複も1つにする）
  const tris: number[] = []
  if (clusters < TRI_KEY_LIMIT) {
    const seen = new Set<number>()
    for (let i = 0; i + 2 < n; i += 3) {
      const a = clusterOf[i], b = clusterOf[i + 1], c = clusterOf[i + 2]
      if (a === b || b === c || a === c) continue
      // 向き（裏表）は保ったまま、回転させて最小の番号を先頭にしたものを重複判定のキーにする
      const m = Math.min(a, b, c)
      const k = m === a
        ? (a * TRI_KEY_LIMIT + b) * TRI_KEY_LIMIT + c
        : m === b
          ? (b * TRI_KEY_LIMIT + c) * TRI_KEY_LIMIT + a
          : (c * TRI_KEY_LIMIT + a) * TRI_KEY_LIMIT + b
      if (seen.has(k)) continue
      seen.add(k)
      tris.push(a, b, c)
    }
  } else {
    const seen = new Set<string>()
    for (let i = 0; i + 2 < n; i += 3) {
      const a = clusterOf[i], b = clusterOf[i + 1], c = clusterOf[i + 2]
      if (a === b || b === c || a === c) continue
      const m = Math.min(a, b, c)
      const k = m === a ? `${a},${b},${c}` : m === b ? `${b},${c},${a}` : `${c},${a},${b}`
      if (seen.has(k)) continue
      seen.add(k)
      tris.push(a, b, c)
    }
  }
  // 使われたクラスタだけを頂点にして、番号付き（インデックス）の形状にする
  const remap = new Int32Array(clusters).fill(-1)
  let used = 0
  for (const c of tris) if (remap[c] < 0) remap[c] = used++
  const out = new THREE.BufferGeometry()
  for (let ai = 0; ai < attrs.length; ai++) {
    const size = attrs[ai].itemSize
    const arr = new Float32Array(used * size)
    const s = sums[ai]
    for (let c = 0; c < clusters; c++) {
      const r = remap[c]
      if (r < 0) continue
      for (let j = 0; j < size; j++) arr[r * size + j] = s[c * size + j]
    }
    out.setAttribute(names[ai], new THREE.BufferAttribute(arr, size))
  }
  const idx = used < 65536 ? new Uint16Array(tris.length) : new Uint32Array(tris.length)
  for (let i = 0; i < tris.length; i++) idx[i] = remap[tris[i]]
  out.setIndex(new THREE.BufferAttribute(idx, 1))
  out.computeBoundingSphere()
  return out
}
