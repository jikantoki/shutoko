/**
 * GPU に送った後は CPU 側で使わない形状の配列を手放す。
 *
 * three.js は BufferAttribute の配列（Float32Array 等）を GPU に送った後も持ち続けるので、
 * 建物・道路・地形のタイルの頂点データが JS のメモリ（ブラウザのタブのヒープ）に二重に残る。
 * 送った直後に配列を捨てれば、そのぶん GC の対象が減り、タブのメモリ上限からも遠ざかる。
 *
 * 使ってよいのは「作った後に頂点を書き換えない・CPU で読まない（当たり判定・レイキャスト・
 * 複製・結合をしない）」形状だけ。包み球（boundingSphere）と包み箱（boundingBox）は
 * 捨てる前に計算しておくこと（後段が未計算の包み箱を配列から作ろうとして落ちないため）。
 * インスタンス属性（InstancedBufferAttribute）とインターリーブ属性は、後から
 * 行列・色を更新する用途がありうるので手放さない。
 * WebGL のコンテキストが失われると作り直せないが、その場合はタイルの作り直しで復旧する
 * （タイルは距離で捨てて作り直す仕組みなので、遠ざかって戻れば元に戻る。
 * Game.ts は喪失時に描画を止めて再読み込みを案内する）
 */
import * as THREE from 'three'

function dropArray(this: THREE.BufferAttribute): void {
  // three.js の公式の使い方（onUpload で配列を捨てる）。count・itemSize は残る
  ;(this as unknown as { array: ArrayLike<number> | null }).array = null
}

export function releaseAfterUpload(geo: THREE.BufferGeometry): void {
  if (geo.userData.sharedAsset || geo.userData.gpuOnly) return
  if (!geo.boundingSphere) geo.computeBoundingSphere()
  if (!geo.boundingBox) geo.computeBoundingBox()
  geo.userData.gpuOnly = true
  for (const a of Object.values(geo.attributes)) {
    if ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) continue
    if ((a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) continue
    ;(a as THREE.BufferAttribute).onUpload(dropArray)
  }
  geo.index?.onUpload(dropArray)
}
