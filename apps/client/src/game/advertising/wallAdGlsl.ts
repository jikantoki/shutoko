/**
 * 壁面・縦長広告の GLSL 生成（2026-12-25、Muse51）。
 *
 * buildingMaterial.ts のフラグメントシェーダーへ差し込む断片を、
 * registry とアトラス配置から生成する。広告主が増えても建物シェーダーを
 * 直接書き換える必要はなく、候補一覧・重み・出現率はここへ自動で反映される。
 *
 * 前提: 呼び出し側で uniform sampler2D adAtlas / vec4 adCells[N] /
 * vec2 adGlow[N] が宣言済みであること（adAtlasTexture.ts の uniform 一式）。
 *
 * 抽選は建物 seed と枠位置からの決定的ハッシュで行う（Math.random 相当の
 * 毎フレーム抽選はしない）。昼夜・再読み込み・他プレイヤーでも同じ広告になる。
 */
import { ADVERTISING_CONFIG } from './config.ts'
import type { AtlasLayout } from './atlas.ts'
import { ADVERTISERS, ALL_CREATIVES } from './registry.ts'
import type { AdAspectClass, AdPlacementKind } from './types.ts'

interface PickEntry {
  index: number
  cumulative: number
}

/** 配置種別・縦横比クラスごとの候補（アトラスに載っているものだけ）と累積重み */
export function pickEntries(
  layout: AtlasLayout,
  placement: AdPlacementKind,
  aspect: AdAspectClass,
): PickEntry[] {
  const inAtlas = new Set(layout.cells.map((c) => c.index))
  const candidates = ALL_CREATIVES.map((creative, index) => ({ creative, index })).filter(
    ({ creative, index }) =>
      creative.enabled &&
      creative.advertiserId !== 'fictional' &&
      creative.placements.includes(placement) &&
      creative.aspect === aspect &&
      inAtlas.has(index),
  )
  // 屋上側の二段抽選（広告主 weight → クリエイティブ weight）と
  // 同じ割合になるよう、実効重みへ広告主 weight を織り込む
  const advertiserWeight = new Map(ADVERTISERS.map((a) => [a.id, a.enabled ? a.weight : 0]))
  const weightByAdvertiser = new Map<string, number>()
  for (const { creative } of candidates) {
    weightByAdvertiser.set(
      creative.advertiserId,
      (weightByAdvertiser.get(creative.advertiserId) ?? 0) + creative.weight,
    )
  }
  const effective = candidates.map(({ creative, index }) => ({
    index,
    weight:
      ((advertiserWeight.get(creative.advertiserId) ?? 0) * creative.weight) /
      Math.max(weightByAdvertiser.get(creative.advertiserId) ?? 1, Number.EPSILON),
  }))
  const total = effective.reduce((sum, e) => sum + e.weight, 0)
  if (total <= 0) return []
  let acc = 0
  return effective.map(({ index, weight }) => {
    acc += weight / total
    return { index, cumulative: Math.min(1, acc) }
  })
}

function pickFunction(name: string, entries: PickEntry[]): string {
  if (entries.length === 0) return `int ${name}(float r) { return -1; }`
  const lines = entries.slice(0, -1).map((e) => `  if (r < ${e.cumulative.toFixed(6)}) return ${e.index};`)
  lines.push(`  return ${entries[entries.length - 1].index};`)
  return `int ${name}(float r) {\n${lines.join('\n')}\n}`
}

/** buildingMaterial のフラグメントシェーダーへ差し込む広告用 GLSL */
export function advertisingGlsl(layout: AtlasLayout): string {
  const wallLandscape = pickEntries(layout, 'wall', 'landscape')
  const wallSquare = pickEntries(layout, 'wall', 'square')
  const vertical = pickEntries(layout, 'vertical', 'vertical')
  return /* glsl */ `
  // ---- 屋外広告（advertising/wallAdGlsl.ts が registry から生成） ----
  const float AD_RATE_WALL = ${ADVERTISING_CONFIG.rates.wall.toFixed(6)};
  const float AD_RATE_VERTICAL = ${ADVERTISING_CONFIG.rates.vertical.toFixed(6)};
  float adHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  ${pickFunction('adPickWallLandscape', wallLandscape)}
  ${pickFunction('adPickWallSquare', wallSquare)}
  ${pickFunction('adPickVertical', vertical)}
  // p は広告面内の 0〜1 座標（y は下原点）。アトラスの矩形は上原点、
  // CanvasTexture は flipY 済みなので v を反転して合わせる
  vec3 adSample(int idx, vec2 p) {
    vec4 r = adCells[idx];
    vec2 uv = vec2(r.x + p.x * r.z, 1.0 - (r.y + (1.0 - p.y) * r.w));
    return texture2D(adAtlas, uv).rgb;
  }
  // 昼の明るさ・夜の発光倍率を windowGlow（夜の度合い）で混ぜる
  float adBrightness(int idx, float nightMix) {
    vec2 g = adGlow[idx];
    return mix(g.x, g.y, nightMix);
  }
`
}
