/**
 * 影マップの方式。
 *
 * three.js 0.187 では PCFSoftShadowMap が削除されており、指定すると
 * WebGLShadowMap が警告を出して PCFShadowMap へ書き換える。つまり
 * 高・最高画質の影は現行でも実際は PCF で描かれている。
 *
 * 問題は書き換えの副作用で、Game.applyQualityEffects は
 * 「現在の方式 !== 希望の方式（PCFSoft）」を毎回真と判定し、
 * 画質変更のたびにシーングラフ全マテリアルへ needsUpdate を立てて
 * 全プログラムを再コンパイルしていた。希望値を実態（PCF）に合わせる
 * ことで、見た目を変えずにその再コンパイルと警告をなくす。
 * three.js が PCFSoft を復活させたら、ここを戻すだけでよい。
 */
import * as THREE from 'three'
import type { QualityPreset } from '../quality.ts'

export function shadowMapTypeFor(_preset: Pick<QualityPreset, 'shadows' | 'postFx'>): THREE.ShadowMapType {
  return THREE.PCFShadowMap
}
