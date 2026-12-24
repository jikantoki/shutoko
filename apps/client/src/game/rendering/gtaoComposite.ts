/**
 * GTAO の出力合成（入力コピー＋乗算ブレンド）の融合。
 *
 * three.js の GTAOPass は出力時に
 *   1. 入力（本番描画）を writeBuffer へコピー
 *   2. AO テクスチャを DstColor 乗算ブレンドで重ねる
 * の2回のフルスクリーンパスを内部解像度で実行する。どちらも点演算
 * なので、「入力の色 × AO 係数」を1パスで writeBuffer へ書けば同じ
 * 結果になり、HalfFloat 描画先の読み書き1往復（WQHDで約59MB/フレーム）
 * が消える。アルファも従来どおり ao.a × color.a にする
 * （従来はコピーで dstAlpha=color.a、ブレンドで srcAlpha=ao.a）。
 *
 * 被写界深度がある最高画質では従来からコピー省略（入力へ直接乗算）が
 * 入っているため、この融合は被写界深度がない高画質側で使う。
 * 高画質で直接乗算が使えない理由（深度テクスチャのフィードバックで
 * 路面が真っ黒になった件）は quality.ts の useDirectGtaoBlend 参照。
 * 融合パスは深度テクスチャをサンプリングせず、書き先も入力とは別の
 * writeBuffer なので、そのフィードバック状態にはならない。
 */
import * as THREE from 'three'

export interface GtaoCompositeMaterial {
  material: THREE.ShaderMaterial
  /** 合成入力を設定する（color=本番描画、ao=GTAOのデノイズ結果） */
  setInputs(color: THREE.Texture, ao: THREE.Texture, intensity: number): void
  dispose(): void
}

export function createGtaoComposite(): GtaoCompositeMaterial {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      tColor: { value: null as THREE.Texture | null },
      tAo: { value: null as THREE.Texture | null },
      intensity: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tAo;
      uniform float intensity;
      varying vec2 vUv;
      void main() {
        vec4 color = texture2D(tColor, vUv);
        vec4 ao = texture2D(tAo, vUv);
        // GTAOBlendShader と同じ係数: mix(1, ao.rgb, intensity) を色へ乗算
        vec3 factor = mix(vec3(1.0), ao.rgb, intensity);
        gl_FragColor = vec4(color.rgb * factor, color.a * ao.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
  return {
    material,
    setInputs(color, ao, intensity) {
      material.uniforms.tColor.value = color
      material.uniforms.tAo.value = ao
      material.uniforms.intensity.value = intensity
    },
    dispose() {
      material.dispose()
    },
  }
}
