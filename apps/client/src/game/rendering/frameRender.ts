/**
 * 1フレームの描画準備（シーングラフの行列更新を1回だけにする）。
 *
 * three.js は renderer.render() のたびに、scene.matrixWorldAutoUpdate が
 * 有効だとシーングラフ全体の updateMatrixWorld() を実行する。このゲームは
 * 1フレームに本描画のほかに車体反射・濡れ路面反射・水面反射で最大3回
 * 余分にシーンを描くため、オブジェクト数が数千〜数万あるシーンでは
 * 行列更新の走査がその回数だけ繰り返されていた（描画命令自体は
 * 反射側で対象を絞っていても、行列走査は visible=false の物も含め
 * 全子をたどる）。
 *
 * 対策: scene.matrixWorldAutoUpdate を切り、すべての変換が確定した後
 * （反射描画の直前）に prepareSceneForRender() で1回だけ更新する。
 * 以後の反射・影・本描画は同じ matrixWorld を使い回す。反射の前後で
 * 切り替わるのは visible や描画先だけで、変換は変わらない。
 * カメラはシーン外にあるため renderer 側で従来どおり更新される。
 *
 * 注意: ループ外でシーンを描く場合（初回コンパイル等）は、描く前に
 * prepareSceneForRender() を呼ぶこと。呼ばなくても matrixWorld は
 * 前フレームの値のまま描かれる（1フレーム古い位置になる）。
 */
import type * as THREE from 'three'

/** シーンの自動行列更新を切り、手動更新へ切り替える（初期化時に1回） */
export function useManualMatrixUpdate(scene: THREE.Scene): void {
  scene.matrixWorldAutoUpdate = false
}

/** そのフレームの描画用に行列を1回だけ更新する（変換確定後・最初の描画の直前） */
export function prepareSceneForRender(scene: THREE.Scene): void {
  scene.updateMatrixWorld()
}
