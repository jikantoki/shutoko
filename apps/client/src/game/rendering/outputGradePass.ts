/**
 * OutputPass（トーンマッピング＋色空間変換）と仕上げグレード
 * （周辺減光・色収差・速度ブラー・レンズフレア・粒子感）の融合パス。
 *
 * 従来は OutputPass で内部解像度の HalfFloat 描画先へ書き、次に
 * グレードの ShaderPass がそれを読んで書き直していた。どちらも
 * フルスクリーンの点演算（色収差・速度ブラーのタップも「その位置の
 * トーンマッピング後の色」を読むだけ）なので、1パスに融合しても
 * 計算は同じで、内部解像度ぶんの描画先の読み書き1往復
 * （WQHD・HalfFloat で約59MB/フレーム）が消える。
 * 違いは中間値が HalfFloat へ丸められず float のまま渡る点だけで、
 * 見た目は従来と同等かわずかに正確になる（ピクセル比較は
 * docs/r2-muse-render-core.md 参照）。
 *
 * グレード定数は rendering/colorGrade.ts が正で、CPU 参照実装と
 * 同じ値を GLSL へ埋め込む（数値検証は tools/test-r4-color-grade.ts）。
 * 数式の形は従来 Game.ts の GradeShader と同一。順序も
 * 「トーンマッピング＋sRGB変換の後」にグレードをかける従来どおりで、
 * 後段の SMAA が見る絵も変わらない。
 */
import * as THREE from 'three'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { GRADE } from './colorGrade.ts'

/** GLSL へ定数を埋め込む（小数点付きの float リテラルにする） */
const glslFloat = (v: number): string => v.toFixed(4)
const glslVec3 = (v: readonly number[]): string =>
  `vec3(${v.map(glslFloat).join(', ')})`

/** グレード側の uniform（従来 GradeShader と同じ名前・初期値） */
export function gradeUniforms(): Record<string, THREE.IUniform> {
  return {
    time: { value: 0 },
    night: { value: 1 },
    /** ポストプロセス段階（1 = ブルーム+グレード / 2 = +色収差・フレア・色調 / 3 = +速度ブラー） */
    fxLevel: { value: 1 },
    /** 太陽の画面位置（uv）とフレアの強さ */
    sunPos: { value: new THREE.Vector2(0.5, 0.5) },
    flare: { value: 0 },
    sunset: { value: 0 },
    /** 速度感ブラーの強さ 0〜1（最高画質のみ） */
    speedBlur: { value: 0 },
    vignette: { value: 0.42 },
  }
}

const FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D tDiffuse;
  uniform float time;
  uniform float night;
  uniform float fxLevel;
  uniform vec2 sunPos;
  uniform float flare;
  uniform float sunset;
  uniform float speedBlur;
  uniform float vignette;

  #include <tonemapping_pars_fragment>
  #include <colorspace_pars_fragment>

  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  // OutputPass と同じ変換（トーンマッピング＋色空間）を1タップ分行う。
  // 従来は描画先へ書いてからグレードが読んでいた値を、その場で作る
  vec3 sampleOutput(vec2 uv) {
    vec4 col = texture2D(tDiffuse, uv);
    #ifdef LINEAR_TONE_MAPPING
      col.rgb = LinearToneMapping(col.rgb);
    #elif defined(REINHARD_TONE_MAPPING)
      col.rgb = ReinhardToneMapping(col.rgb);
    #elif defined(CINEON_TONE_MAPPING)
      col.rgb = CineonToneMapping(col.rgb);
    #elif defined(ACES_FILMIC_TONE_MAPPING)
      col.rgb = ACESFilmicToneMapping(col.rgb);
    #elif defined(AGX_TONE_MAPPING)
      col.rgb = AgXToneMapping(col.rgb);
    #elif defined(NEUTRAL_TONE_MAPPING)
      col.rgb = NeutralToneMapping(col.rgb);
    #elif defined(CUSTOM_TONE_MAPPING)
      col.rgb = CustomToneMapping(col.rgb);
    #endif
    #ifdef SRGB_TRANSFER
      col = sRGBTransferOETF(col);
    #endif
    return col.rgb;
  }

  void main() {
    vec2 d = vUv - 0.5;
    float r2 = dot(d, d);
    vec3 col;
    if (fxLevel >= 2.0) {
      // 色収差（レンズの色ずれ。画面の端ほど強い）
      vec2 ca = d * r2 * 0.0025;
      col = vec3(
        sampleOutput(vUv + ca).r,
        sampleOutput(vUv).g,
        sampleOutput(vUv - ca).b
      );
    } else {
      col = sampleOutput(vUv);
    }
    if (fxLevel >= 3.0 && speedBlur > 0.003) {
      // 速度感ブラー（中心から放射状に流す簡易モーションブラー）
      vec3 acc = col;
      for (int i = 1; i <= 5; i++) {
        float f = float(i) / 5.0;
        acc += sampleOutput(vUv - d * speedBlur * 0.035 * f);
      }
      col = acc / 6.0;
    }
    if (fxLevel >= 2.0) {
      // カラーグレーディング: 彩度とコントラストを少し上げ、暗部は青緑・明部は暖色へ
      float lum0 = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(lum0), col, ${glslFloat(GRADE.saturation)});
      col = mix(col, col * col * (3.0 - 2.0 * col), ${glslFloat(GRADE.contrastMix)});
      col += ${glslVec3(GRADE.shadowTint)} * (1.0 - smoothstep(0.0, 0.45, lum0));
      col += ${glslVec3(GRADE.highlightTint)} * smoothstep(0.55, 1.0, lum0) * (0.4 + sunset);
      // レンズフレア（太陽の反対側にゴーストが並ぶ）
      if (flare > 0.003) {
        vec2 toSun = sunPos - 0.5;
        float halo = (1.0 - smoothstep(0.0, 0.42, abs(length(d) - 0.34))) * 0.05;
        col += vec3(0.5, 0.62, 0.85) * halo * flare;
        for (int i = 1; i <= 4; i++) {
          vec2 gp = 0.5 - toSun * (float(i) * 0.55);
          float g = 1.0 - smoothstep(0.0, 0.16 - float(i) * 0.022, length(vUv - gp));
          col += vec3(0.45, 0.55, 0.8) * g * g * 0.055 * flare;
        }
        float core = 1.0 - smoothstep(0.0, 0.3, length(vUv - sunPos));
        col += vec3(1.0, 0.82, 0.55) * core * core * 0.12 * flare;
      }
    }
    // 周辺減光（レンズの自然な落ち込み。夜・トンネルでは少し強く）
    col *= 1.0 - r2 * vignette;
    // 暗部だけ、わずかに青へ寄せる（夜の空気感）
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col += ${glslVec3(GRADE.nightTint)} * night * (1.0 - smoothstep(0.0, 0.35, lum));
    // 粒子感（夜のセンサー感度。明るい所では目立たせない）
    float grain = hash(vUv * vec2(1920.0, 1080.0) + fract(time) * 371.0) - 0.5;
    col += grain * ${glslFloat(GRADE.grain)} * (0.35 + 0.65 * night) * (1.0 - lum * 0.7);
    // 表示参照色は [0, 1] に丸めて後段（SMAA / Sharpen）へ渡す。
    // 彩度・明部寄せ・フレア・粒子感で範囲外へ出た値が残ると、
    // SMAA のエッジ判定（LDR 前提）や最終段の丸めで色が跳ぶ
    col = clamp(col, 0.0, 1.0);
    gl_FragColor = vec4(col, 1.0);
  }
`

export class OutputGradePass extends OutputPass {
  constructor() {
    super()
    Object.assign(this.uniforms, gradeUniforms())
    this.material.fragmentShader = FRAGMENT
    // ゲームのレンダラー設定（ACES＋sRGB）で定義を先に当てておく。
    // OutputPass は初回描画で定義を作り直して needsUpdate を立てるため、
    // 事前コンパイル（shaderWarmup）したプログラムがそのまま使えない。
    // レンダラー設定が変われば描画時に検出して作り直される
    this.material.defines = { ACES_FILMIC_TONE_MAPPING: '', SRGB_TRANSFER: '' }
    const internals = this as unknown as { _outputColorSpace: string; _toneMapping: number }
    internals._outputColorSpace = THREE.SRGBColorSpace
    internals._toneMapping = THREE.ACESFilmicToneMapping
    this.material.needsUpdate = true
  }
}
