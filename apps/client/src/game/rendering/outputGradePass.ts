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
import { GRADE, GRADE_TUNING, HALATION } from './colorGrade.ts'

/** GLSL へ定数を埋め込む（小数点付きの float リテラルにする） */
const glslFloat = (v: number): string => v.toFixed(4)
const glslVec3 = (v: readonly number[]): string =>
  `vec3(${v.map(glslFloat).join(', ')})`

/** グレード側の uniform（従来 GradeShader と同じ名前・初期値） */
export function gradeUniforms(): Record<string, THREE.IUniform> {
  return {
    time: { value: 0 },
    night: { value: 1 },
    /** ポストプロセス段階（0 = 色調のみ / 1 = +周辺減光・粒子感 / 2 = +色収差・フレア / 3 = +速度ブラー） */
    fxLevel: { value: 1 },
    /** 太陽の画面位置（uv）とフレアの強さ */
    sunPos: { value: new THREE.Vector2(0.5, 0.5) },
    flare: { value: 0 },
    sunset: { value: 0 },
    /** 雲量 0〜1（曇天では夕焼けの暖色寄せを弱める。未接続でも快晴として動く） */
    cloud: { value: 0 },
    /**
     * 夏の昼の効き 0〜1（K4）。Game が
     * daylightFactorForSunElevation(sky.sunElevationDeg) を渡す。
     * 未接続（0）でも従来の昼として動く
     */
    daylight: { value: 0 },
    /** 速度感ブラーの強さ 0〜1（最高画質のみ） */
    speedBlur: { value: 0 },
    vignette: { value: 0.42 },
    /** 1テクセルの大きさ（ハレーション G2 の近傍タップ用。setSize で更新） */
    texel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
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
  uniform float cloud;
  uniform float daylight;
  uniform float speedBlur;
  uniform float vignette;
  uniform vec2 texel;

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


  // 時刻位相グレード（G1＋K4 夏の昼）。colorGrade.ts の
  // gradeParamsForPhase / applyGradeRgb と同じ数式・同じ係数表
  // （GRADE_TUNING）を埋め込む。色調は全画質段階で効く。低・中画質は
  // 素の OutputPass の代わりにこのパスを1枚通すだけで、パス数・
  // テクスチャは増えない（周辺減光・粒子感は段階1以上、色収差・
  // フレアは2以上に分離）。daylight は曇天で弱まり、夕方・夜で消え
  // 薄明でもほぼ消える（CPU 側と同じガード）
  vec3 applyTimeGrade(vec3 col) {
    float warm = clamp(sunset * (1.0 - ${glslFloat(GRADE_TUNING.warmNightDamp)} * night), 0.0, 1.0)
      * (1.0 - ${glslFloat(GRADE_TUNING.warmCloudDamp)} * cloud);
    float blueHour = clamp(4.0 * night * (1.0 - night), 0.0, 1.0)
      * (1.0 - ${glslFloat(GRADE_TUNING.blueHourCloudDamp)} * cloud);
    float daylightEff = clamp(daylight, 0.0, 1.0)
      * (1.0 - night)
      * (1.0 - sunset) * (1.0 - sunset)
      * (1.0 - blueHour) * (1.0 - blueHour)
      * (1.0 - ${glslFloat(GRADE_TUNING.daylightCloudDamp)} * cloud);
    float saturation = ${glslFloat(GRADE.saturation)}
      + ${glslFloat(GRADE_TUNING.saturationWarm)} * warm
      + ${glslFloat(GRADE_TUNING.saturationBlueHour)} * blueHour
      + ${glslFloat(GRADE_TUNING.saturationNight)} * night
      + ${glslFloat(GRADE_TUNING.saturationCloudDay)} * cloud * (1.0 - night)
      + ${glslFloat(GRADE_TUNING.saturationDaylight)} * daylightEff;
    float contrastMix = ${glslFloat(GRADE.contrastMix)}
      + ${glslFloat(GRADE_TUNING.contrastWarm)} * warm
      + ${glslFloat(GRADE_TUNING.contrastBlueHour)} * blueHour
      + ${glslFloat(GRADE_TUNING.contrastNight)} * night
      + ${glslFloat(GRADE_TUNING.contrastDaylight)} * daylightEff;
    float shoulder = ${glslFloat(GRADE_TUNING.shoulderBase)}
      + ${glslFloat(GRADE_TUNING.shoulderWarm)} * warm
      + ${glslFloat(GRADE_TUNING.shoulderBlueHour)} * blueHour
      + ${glslFloat(GRADE_TUNING.shoulderNight)} * night * (1.0 - warm)
      + ${glslFloat(GRADE_TUNING.shoulderDaylight)} * daylightEff;
    vec3 shadowTint = ${glslVec3(GRADE.shadowTint)}
      + ${glslVec3(GRADE_TUNING.shadowWarm)} * warm
      + ${glslVec3(GRADE_TUNING.shadowBlueHour)} * blueHour
      + ${glslVec3(GRADE_TUNING.shadowNight)} * night
      + ${glslVec3(GRADE_TUNING.shadowDaylight)} * daylightEff;
    vec3 highlightTint = ${glslVec3(GRADE.highlightTint)}
      + ${glslVec3(GRADE_TUNING.highlightWarm)} * warm
      + ${glslVec3(GRADE_TUNING.highlightBlueHour)} * blueHour
      + ${glslVec3(GRADE_TUNING.highlightNight)} * night
      + ${glslVec3(GRADE_TUNING.highlightDaylight)} * daylightEff;
    vec3 lift = ${glslVec3(GRADE_TUNING.liftBase)}
      + ${glslVec3(GRADE_TUNING.liftWarm)} * warm
      + ${glslVec3(GRADE_TUNING.liftBlueHour)} * blueHour
      + ${glslVec3(GRADE_TUNING.liftNight)} * night
      + ${glslVec3(GRADE_TUNING.liftDaylight)} * daylightEff;
    // 露出トリム（K4。明部は直後のショルダー増しが受ける）
    col *= 1.0 + ${glslFloat(GRADE_TUNING.gainDaylight)} * daylightEff;
    float lum0 = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(lum0), col, saturation);
    col = mix(col, col * col * (3.0 - 2.0 * col), contrastMix);
    // 明部ショルダー: 膝より上を圧縮してから暖色へ寄せる（白飛び防止）
    vec3 over = max(col - ${glslFloat(GRADE.shoulderKnee)}, 0.0);
    vec3 sh = smoothstep(${glslFloat(GRADE.shoulderKnee)}, 1.05, col);
    col -= shoulder * sh * sh * over;
    float shadow = 1.0 - smoothstep(0.0, 0.45, lum0);
    float highlight = smoothstep(0.55, 1.0, lum0);
    col += shadowTint * shadow + highlightTint * highlight + lift * shadow * shadow;
    return col;
  }

  // ハレーション（G2）。近傍8タップのリニア HDR 平均から、位相ごとの
  // 閾値を超えた光源の芯だけを暖色で薄く回す。定数と式は
  // colorGrade.ts の HALATION / halationParamsForPhase /
  // halationContribution と同じ。G1 の warm が強い夕方ほど暖色混ぜ率を
  // 下げ、二重に暖かくしない。fxLevel>=2（高・最高）でのみ呼ぶ
  vec3 halation(vec2 uv) {
    float warm = clamp(sunset * (1.0 - ${glslFloat(GRADE_TUNING.warmNightDamp)} * night), 0.0, 1.0)
      * (1.0 - ${glslFloat(GRADE_TUNING.warmCloudDamp)} * cloud);
    float evening = clamp(
        max(sunset, 3.6 * night * (1.0 - night)) * (1.0 - 0.3 * night), 0.0, 1.0)
      * (1.0 - 0.5 * cloud);
    float threshold = mix(
      mix(${glslFloat(HALATION.thresholdDay)}, ${glslFloat(HALATION.thresholdNight)}, night),
      ${glslFloat(HALATION.thresholdEvening)}, evening);
    float strength = mix(
      mix(${glslFloat(HALATION.strengthDay)}, ${glslFloat(HALATION.strengthNight)}, night),
      ${glslFloat(HALATION.strengthEvening)}, evening);
    // 半径は画面高さの約0.8%。texel 経由なので解像度が変わっても同じ見え方
    vec2 r = texel * max(4.0, ${glslFloat(HALATION.radiusScreenH)} / texel.y);
    vec3 acc = vec3(0.0);
    acc += texture2D(tDiffuse, uv + vec2(r.x, 0.0)).rgb;
    acc += texture2D(tDiffuse, uv - vec2(r.x, 0.0)).rgb;
    acc += texture2D(tDiffuse, uv + vec2(0.0, r.y)).rgb;
    acc += texture2D(tDiffuse, uv - vec2(0.0, r.y)).rgb;
    vec2 rd = r * 0.7071;
    acc += texture2D(tDiffuse, uv + rd).rgb;
    acc += texture2D(tDiffuse, uv - rd).rgb;
    acc += texture2D(tDiffuse, uv + vec2(rd.x, -rd.y)).rgb;
    acc += texture2D(tDiffuse, uv + vec2(-rd.x, rd.y)).rgb;
    vec3 src = acc * 0.125;
    float lum = dot(src, vec3(0.2126, 0.7152, 0.0722));
    float excess = max(lum - threshold, 0.0);
    float amount = excess / (1.0 + excess) * strength;
    vec3 srcN = src / max(lum, 0.000001);
    float warmMix = ${glslFloat(HALATION.warmMixBase)} - ${glslFloat(HALATION.warmMixWarmDamp)} * warm;
    return amount * mix(srcN, ${glslVec3(HALATION.warmTint)}, warmMix);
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
    col = applyTimeGrade(col);
    if (fxLevel >= 2.0) {
      // ハレーション（G2。夕方の街灯・反射の芯の暖色のにじみ）
      col += halation(vUv);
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
    // 周辺減光（レンズの自然な落ち込み。夜・トンネルでは少し強く。
    // 低・中画質（段階0）では付けない）
    if (fxLevel >= 1.0) col *= 1.0 - r2 * vignette;
    // 暗部だけ、わずかに青へ寄せる（夜の空気感）
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col += ${glslVec3(GRADE.nightTint)} * night * (1.0 - smoothstep(0.0, 0.35, lum));
    // 粒子感（夜のセンサー感度。明るい所では目立たせない）
    float grain = fxLevel >= 1.0
      ? (hash(vUv * vec2(1920.0, 1080.0) + fract(time) * 371.0) - 0.5)
        * ${glslFloat(GRADE.grain)} * (0.35 + 0.65 * night) * (1.0 - lum * 0.7)
      : 0.0;
    col += grain;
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

  /** composer のリサイズでハレーション（G2）のタップ間隔を実解像度へ合わせる */
  override setSize(width: number, height: number): void {
    super.setSize(width, height)
    const texel = this.uniforms.texel?.value as THREE.Vector2 | undefined
    if (texel && width > 0 && height > 0) texel.set(1 / width, 1 / height)
  }
}
