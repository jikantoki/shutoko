/**
 * 遠くの車用の簡略ジオメトリ（LOD）を作る。
 *
 * 頂点クラスタリング（格子に丸めて近い頂点をまとめる）で三角形を減らす。
 * 2万三角形の車体でも数ミリ秒で終わり、形の輪郭（大きさ・屋根・窓の位置）は保たれる。
 * まとめた頂点の位置・法線・色などは平均を取る（角の陰影は丸くなるが、遠くの車では分からない）。
 * 実際のレースゲーム（Assetto Corsa の LOD A〜D、The Crew 2 の距離別モデル）と同じく、
 * 遠くの車ほど三角形の少ないモデルに切り替えるためのもの
 */
import * as THREE from 'three'

export function clusterSimplify(src: THREE.BufferGeometry, cell: number): THREE.BufferGeometry {
  const geo = src.index ? src.toNonIndexed() : src
  const pos = geo.attributes.position as THREE.BufferAttribute
  const n = pos.count
  const names = Object.keys(geo.attributes)
  const attrs = names.map((k) => geo.attributes[k] as THREE.BufferAttribute)
  // 頂点 → クラスタ番号
  const clusterOf = new Int32Array(n)
  const keyMap = new Map<string, number>()
  let clusters = 0
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) / cell)},${Math.round(pos.getY(i) / cell)},${Math.round(pos.getZ(i) / cell)}`
    let c = keyMap.get(k)
    if (c === undefined) keyMap.set(k, (c = clusters++))
    clusterOf[i] = c
  }
  // クラスタごとの属性の平均
  const sums = attrs.map((a) => new Float64Array(clusters * a.itemSize))
  const counts = new Uint32Array(clusters)
  for (let i = 0; i < n; i++) {
    const c = clusterOf[i]
    counts[c]++
    for (let ai = 0; ai < attrs.length; ai++) {
      const a = attrs[ai]
      const s = sums[ai]
      for (let j = 0; j < a.itemSize; j++) s[c * a.itemSize + j] += a.array[i * a.itemSize + j]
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
  const seen = new Set<string>()
  for (let i = 0; i + 2 < n; i += 3) {
    const a = clusterOf[i], b = clusterOf[i + 1], c = clusterOf[i + 2]
    if (a === b || b === c || a === c) continue
    // 向き（裏表）は保ったまま、回転させて最小の番号を先頭にしたものを重複判定のキーにする
    const m = Math.min(a, b, c)
    const k = m === a ? `${a},${b},${c}` : m === b ? `${b},${c},${a}` : `${c},${a},${b}`
    if (seen.has(k)) continue
    seen.add(k)
    tris.push(a, b, c)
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
  out.setIndex(tris.map((c) => remap[c]))
  out.computeBoundingSphere()
  return out
}
