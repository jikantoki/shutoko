#!/usr/bin/env node
/**
 * G13 固定点撮影の道具: 固定点の一覧・撮影URLの生成・比較シートの雛形。
 *
 * 使い方:
 *   node tools/qa/capture-points.ts list
 *   node tools/qa/capture-points.ts url <id> [--base https://kei.enoki.xyz/play] [--quality ultra] [--hour 17.4] [--wx after-rain]
 *   node tools/qa/capture-points.ts urls [--base ...] [--quality ultra]
 *   node tools/qa/capture-points.ts settings <id>   # localStorage 用の設定パッチ JSON
 *   node tools/qa/capture-points.ts sheet [--base ...]  # 実写比較シート（Markdown）
 *
 * 撮影条件の定義は apps/client/src/game/capturePoints.ts。
 * URL を開いて実際にその条件で撮れるかは Game.ts 側の接続
 * （capturePoints.ts 冒頭の「Game.ts への接続」）が入ってから。
 * それまでは URL は条件の記録・共有用で、開いても通常プレイになる。
 *
 * 比較の進め方（sheet が雛形を出す）:
 * 1. 実写を撮る/用意する。撮影位置・向き・時刻・天候・焦点距離を記録する
 * 2. 同じ条件の撮影URLでゲーム画面を撮る（HUDなし・2枚撮って動く部分を切り分ける）
 * 3. 並べて「嘘っぽい」点を具体的に列挙する（色・明るさ・密度・大きさ・反射・影）
 * 4. 1点ずつ直して同じURLで撮り直す。条件を変えたら URL も更新して記録する
 * 5. プレビュー描画（ゲーム画面ではないもの）を出す場合は必ず明記する
 */
import {
  CAPTURE_POINTS,
  captureHourLabel,
  captureParamsOf,
  capturePointById,
  captureSettingsPatch,
  captureUrl,
  validateCaptureParams,
  type CaptureParams,
  type CapturePoint,
} from '../../apps/client/src/game/capturePoints.ts'

const args = process.argv.slice(2)
const cmd = args[0] ?? 'help'
const opt = (name: string, fallback = '') => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const base = opt('base', 'https://kei.enoki.xyz/play')

function withOverrides(point: CapturePoint): CaptureParams {
  const p = captureParamsOf(point)
  const quality = opt('quality')
  if (quality) p.quality = quality as CaptureParams['quality']
  const hour = opt('hour')
  if (hour) p.hour = Number(hour)
  const wx = opt('wx')
  if (wx) p.weather = wx as CaptureParams['weather']
  const issues = validateCaptureParams(p)
  if (issues.length) {
    console.error(`条件が不正です: ${issues.join(' / ')}`)
    process.exit(1)
  }
  return p
}

function pointOrExit(id: string | undefined): CapturePoint {
  const point = id ? capturePointById(id) : null
  if (!point) {
    console.error(
      `固定点が見つかりません: ${id ?? '(なし)'}（候補: ${CAPTURE_POINTS.map((p) => p.id).join(', ')}）`,
    )
    process.exit(1)
  }
  return point
}

switch (cmd) {
  case 'list': {
    for (const point of CAPTURE_POINTS) {
      const p = captureParamsOf(point)
      console.log(
        [
          point.id,
          point.label,
          `${point.lat}, ${point.lon}`,
          `方位${point.headingDeg}°`,
          captureHourLabel(point.hour),
          point.weather,
          `通日${point.dayOfYear}`,
          point.quality,
          `座標:${point.coordSource === 'repo' ? 'リポジトリ内' : '概ね（要精密化）'}`,
        ].join('\t'),
      )
      const issues = validateCaptureParams(p)
      if (issues.length) console.log(`  NG: ${issues.join(' / ')}`)
    }
    break
  }
  case 'url': {
    console.log(captureUrl(base, withOverrides(pointOrExit(args[1]))))
    break
  }
  case 'urls': {
    for (const point of CAPTURE_POINTS) {
      console.log(`${point.label}\t${captureUrl(base, withOverrides(point))}`)
    }
    break
  }
  case 'settings': {
    console.log(JSON.stringify(captureSettingsPatch(withOverrides(pointOrExit(args[1]))), null, 2))
    break
  }
  case 'sheet': {
    console.log('# 固定点撮影 比較シート（G13）')
    console.log('')
    console.log(
      '同じカメラ条件でゲーム画面と実写を並べ、「嘘っぽい」点を列挙して1点ずつ直すための記録。',
    )
    console.log(
      'プレビュー描画（ゲーム画面ではないもの）を貼る場合は、画像の近くに必ず「プレビュー」と明記する。',
    )
    console.log('')
    for (const point of CAPTURE_POINTS) {
      const p = withOverrides(point)
      console.log(`## ${point.label}（${point.id}）`)
      console.log('')
      console.log(`- 撮影URL: ${captureUrl(base, p)}`)
      console.log(
        `- 条件: ${point.lat}, ${point.lon} / 方位${point.headingDeg}° / 俯仰${point.pitchDeg}° / ` +
          `垂直画角${point.fovDeg}° / カメラ高${point.cameraHeightM}m / ${captureHourLabel(point.hour)} / ` +
          `${point.weather}（濡れ${point.wet}）/ 通日${point.dayOfYear} / 画質${p.quality} / 種${point.seed}`,
      )
      console.log(`- 座標: ${point.coordSource === 'repo' ? 'リポジトリ内' : '概ね（要精密化）'}。${point.coordNote}`)
      console.log(`- 実写: ${point.photoNote}`)
      console.log('- ゲーム画面: （画像を貼る。HUDなし・同じ条件で2枚）')
      console.log('- 実写画像: （撮影位置・向き・時刻・天候・焦点距離を記録して貼る）')
      console.log('- 嘘っぽい点:')
      for (const check of point.looksFakeChecks) console.log(`  - [ ] ${check}`)
      console.log('  - [ ] （その他、並べて気づいた差分）')
      console.log('- 直したこと / 撮り直しURL:')
      console.log('')
    }
    break
  }
  default: {
    console.log(
      [
        '使い方:',
        '  node tools/qa/capture-points.ts list',
        '  node tools/qa/capture-points.ts url <id> [--base URL] [--quality high|ultra] [--hour 17.4] [--wx after-rain]',
        '  node tools/qa/capture-points.ts urls [--base URL] [--quality ultra]',
        '  node tools/qa/capture-points.ts settings <id>',
        '  node tools/qa/capture-points.ts sheet [--base URL]',
        '',
        `固定点: ${CAPTURE_POINTS.map((p) => p.id).join(', ')}`,
      ].join('\n'),
    )
    if (cmd !== 'help' && cmd !== '--help' && cmd !== '-h') process.exit(1)
  }
}
