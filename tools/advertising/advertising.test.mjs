/**
 * 屋外広告システムの自動テスト（2026-12-25、Muse51）。
 *   node --test tools/advertising/advertising.test.mjs
 * Node の TypeScript 型剥がしでクライアント側モジュールを直接読む。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const adv = (name) => import(join(root, 'apps/client/src/game/advertising', name))

const { ADVERTISING_CONFIG, validateAdvertisingConfig } = await adv('config.ts')
const { allowCommercialAds, creativeFitsSlot } = await adv('placement.ts')
const { dedupeNeighborCreatives, pickWeighted, selectAd } = await adv('selector.ts')
const { AD_REGISTRY, ALL_CREATIVES, REGISTERED_CREATIVES, validateRegistry } = await adv('registry.ts')
const { atlasBytes, packAtlas } = await adv('atlas.ts')
const { ENOKI_ICON_ASSET, decodeBase64Bytes } = await adv('assets/enokiIcon.ts')
const { TOKIENOKI_ICON_ASSET } = await adv('assets/tokienokiIcon.ts')
const { advertisingGlsl, pickEntries } = await adv('wallAdGlsl.ts')

function slot(placement, i, extra = {}) {
  return {
    placement,
    slotId: `test:${placement}:${i}`,
    x: (i % 1000) * 37,
    z: Math.floor(i / 1000) * 53,
    widthM: placement === 'vertical' ? 1.2 : 12,
    heightM: placement === 'vertical' ? 4.8 : placement === 'wall' ? 12 : 5,
    ...extra,
  }
}

test('同一seedの再現性（タイル再生成・読み込み順に依存しない）', () => {
  for (const placement of ['rooftop', 'wall', 'vertical']) {
    for (let i = 0; i < 200; i++) {
      const a = selectAd(slot(placement, i), AD_REGISTRY)
      const b = selectAd(slot(placement, i), AD_REGISTRY)
      assert.deepEqual(a, b)
    }
  }
})

test('出現率10万件（屋上8%・壁面5%・縦長4%）', () => {
  for (const placement of ['rooftop', 'wall', 'vertical']) {
    const n = 100000
    let registered = 0
    const byCreative = new Map()
    for (let i = 0; i < n; i++) {
      const r = selectAd(slot(placement, i), AD_REGISTRY)
      if (r.kind === 'registered') {
        registered++
        byCreative.set(r.creative.id, (byCreative.get(r.creative.id) ?? 0) + 1)
      }
    }
    const rate = registered / n
    const expected = ADVERTISING_CONFIG.rates[placement]
    assert.ok(Math.abs(rate - expected) < 0.004, `${placement}: 実測 ${(rate * 100).toFixed(2)}% / 設定 ${expected * 100}%`)
    assert.ok(byCreative.size >= 3, `${placement}: クリエイティブの分布 ${[...byCreative.keys()]}`)
  }
})

test('広告主0件・無効化では架空広告へ戻る', () => {
  const empty = { advertisers: [], creatives: [] }
  for (let i = 0; i < 100; i++) {
    assert.equal(selectAd(slot('rooftop', i), empty, { forceRegistered: true }).kind, 'fictional')
  }
  const disabled = {
    advertisers: AD_REGISTRY.advertisers.map((a) => ({ ...a, enabled: false })),
    creatives: AD_REGISTRY.creatives,
  }
  for (let i = 0; i < 100; i++) {
    assert.equal(selectAd(slot('wall', i), disabled, { forceRegistered: true }).kind, 'fictional')
  }
})

test('出現率0%と100%', () => {
  const zero = { ...ADVERTISING_CONFIG, rates: { rooftop: 0, wall: 0, vertical: 0 } }
  const full = { ...ADVERTISING_CONFIG, rates: { rooftop: 1, wall: 1, vertical: 1 } }
  for (const placement of ['rooftop', 'wall', 'vertical']) {
    for (let i = 0; i < 200; i++) {
      assert.equal(selectAd(slot(placement, i), AD_REGISTRY, { config: zero }).kind, 'fictional')
      assert.equal(selectAd(slot(placement, i), AD_REGISTRY, { config: full }).kind, 'registered')
    }
  }
})

test('weightによる抽選（広告主・クリエイティブ）', () => {
  const items = [{ id: 'a', w: 3 }, { id: 'b', w: 1 }]
  let a = 0
  const n = 40000
  for (let i = 0; i < n; i++) {
    if (pickWeighted(items, (it) => it.w, (i + 0.5) / n).id === 'a') a++
  }
  assert.ok(Math.abs(a / n - 0.75) < 0.01)
  assert.equal(pickWeighted([], (it) => it.w, 0.5), null)
  assert.equal(pickWeighted(items, () => 0, 0.5), null)
})

test('不正な設定値の検出', () => {
  assert.deepEqual(validateAdvertisingConfig(ADVERTISING_CONFIG), [])
  const bad = { ...ADVERTISING_CONFIG, rates: { rooftop: 1.5, wall: -0.1, vertical: Number.NaN } }
  assert.equal(validateAdvertisingConfig(bad).length, 3)
  assert.deepEqual(validateRegistry(AD_REGISTRY), [])
  const dup = { advertisers: AD_REGISTRY.advertisers, creatives: [...AD_REGISTRY.creatives, AD_REGISTRY.creatives[0]] }
  assert.ok(validateRegistry(dup).some((e) => e.includes('重複')))
})

test('広告枠の縦横比・最小サイズで候補が絞られる', () => {
  const landscape = REGISTERED_CREATIVES.find((c) => c.id === 'enoki-main-landscape')
  const vertical = REGISTERED_CREATIVES.find((c) => c.id === 'enoki-vertical')
  assert.ok(creativeFitsSlot(landscape, slot('rooftop', 1)))
  assert.ok(!creativeFitsSlot(landscape, slot('vertical', 1)))
  assert.ok(creativeFitsSlot(vertical, slot('vertical', 1)))
  assert.ok(!creativeFitsSlot(landscape, slot('rooftop', 1, { widthM: 3, heightM: 1.2 })))
})

test('公共施設の除外（用途6/7/8・詳細分類・明示指定）', () => {
  for (const usageClass of [6, 7, 8]) {
    const r = selectAd(slot('rooftop', 1, { usageClass }), AD_REGISTRY, { forceRegistered: true })
    assert.deepEqual(r, { kind: 'none', reason: 'public-facility' })
    assert.equal(allowCommercialAds(slot('wall', 1, { usageClass })), false)
  }
  for (const kind of ['elementary-school', 'fire-station', 'police-box', 'hospital', 'religious-facility']) {
    assert.equal(allowCommercialAds(slot('wall', 1, { publicFacilityKind: kind })), false, kind)
  }
  // 明示指定が優先される（Muse52 の施設単位判定の受け口）
  assert.equal(allowCommercialAds(slot('wall', 1, { usageClass: 7, allowCommercialAds: true })), true)
  assert.equal(allowCommercialAds(slot('wall', 1, { usageClass: 3, allowCommercialAds: false })), false)
  // 通常の商業・業務用途は許可
  for (const usageClass of [0, 2, 3, 4, 5, 11]) {
    assert.equal(allowCommercialAds(slot('rooftop', 1, { usageClass })), true, `usage ${usageClass}`)
  }
})

test('アトラス上限と予算（超過時は重みの低い登録クリエイティブから落とす）', () => {
  const layout = packAtlas(ALL_CREATIVES)
  assert.equal(layout.cells.length, ALL_CREATIVES.length)
  assert.deepEqual(layout.dropped, [])
  assert.ok(layout.width <= ADVERTISING_CONFIG.atlas.budgetWidth, `幅 ${layout.width}`)
  assert.ok(layout.height <= ADVERTISING_CONFIG.atlas.budgetHeight, `高さ ${layout.height}`)
  // コマ同士が重ならない
  for (let i = 0; i < layout.cells.length; i++) {
    for (let j = i + 1; j < layout.cells.length; j++) {
      const a = layout.cells[i]
      const b = layout.cells[j]
      const overlap =
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      assert.ok(!overlap, `${a.creativeId} と ${b.creativeId} が重なる`)
    }
  }
  // 上限を小さくすると架空以外が落ちる
  const tiny = {
    ...ADVERTISING_CONFIG,
    atlas: { ...ADVERTISING_CONFIG.atlas, maxWidth: 1200, maxHeight: 700 },
  }
  const droppedLayout = packAtlas(ALL_CREATIVES, tiny)
  assert.ok(droppedLayout.dropped.length > 0)
  assert.ok(droppedLayout.dropped.every((id) => !id.startsWith('fictional-')))
  assert.ok(atlasBytes(layout) > 0)
})

test('素材読み込み失敗時は架空広告へ戻る', () => {
  const noneAvailable = new Set()
  for (let i = 0; i < 100; i++) {
    const r = selectAd(slot('rooftop', i), AD_REGISTRY, {
      forceRegistered: true,
      availableAssetIds: noneAvailable,
    })
    assert.equal(r.kind, 'fictional')
    assert.equal(r.fallbackReason, 'no-eligible-registered-creative')
  }
  const available = new Set([ENOKI_ICON_ASSET.id])
  assert.equal(
    selectAd(slot('rooftop', 1), AD_REGISTRY, { forceRegistered: true, availableAssetIds: available }).kind,
    'registered',
  )
})

test('近隣の同じクリエイティブを避ける（順序に依存しない）', () => {
  const slots = Array.from({ length: 60 }, (_, i) => slot('rooftop', i, { x: (i % 10) * 90, z: Math.floor(i / 10) * 90 }))
  const placed = slots.map((s) => ({ slot: s, selection: selectAd(s, AD_REGISTRY, { forceRegistered: true }) }))
  const deduped = dedupeNeighborCreatives(placed, AD_REGISTRY)
  const reversed = dedupeNeighborCreatives([...placed].reverse(), AD_REGISTRY)
  const keyOf = (list) =>
    list.map(({ slot: s, selection }) => `${s.slotId}:${selection.kind === 'registered' ? selection.creative.id : selection.kind}`).sort()
  assert.deepEqual(keyOf(deduped), keyOf(reversed))
  for (let i = 0; i < deduped.length; i++) {
    for (let j = i + 1; j < deduped.length; j++) {
      const a = deduped[i]
      const b = deduped[j]
      if (a.selection.kind !== 'registered' || b.selection.kind !== 'registered') continue
      if (a.selection.creative.id !== b.selection.creative.id) continue
      const d = Math.hypot(a.slot.x - b.slot.x, a.slot.z - b.slot.z)
      assert.ok(d >= ADVERTISING_CONFIG.neighbor.radiusM, `近隣で同一クリエイティブ: ${d}m`)
    }
  }
})

test('公式アイコン原本の一致（base64復号後のSHA-256・寸法・バイト数）', () => {
  const text = readFileSync(join(root, 'apps/client/public', ENOKI_ICON_ASSET.path), 'utf8')
  const bytes = decodeBase64Bytes(text)
  assert.equal(bytes.length, ENOKI_ICON_ASSET.bytes)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), ENOKI_ICON_ASSET.sha256)
  // PNG ヘッダと IHDR の寸法（原本が正方形512×512であること）
  assert.deepEqual([...bytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  assert.equal(view.getUint32(16), ENOKI_ICON_ASSET.width)
  assert.equal(view.getUint32(20), ENOKI_ICON_ASSET.height)
  assert.equal(ENOKI_ICON_ASSET.width, ENOKI_ICON_ASSET.height)
})

test('ときえのきアイコン原本の一致（base64復号後のSHA-256・JPEG・寸法）', () => {
  const text = readFileSync(join(root, 'apps/client/public', TOKIENOKI_ICON_ASSET.path), 'utf8')
  const bytes = decodeBase64Bytes(text)
  assert.equal(bytes.length, TOKIENOKI_ICON_ASSET.bytes)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), TOKIENOKI_ICON_ASSET.sha256)
  assert.deepEqual([...bytes.slice(0, 3)], [0xff, 0xd8, 0xff]) // JPEG SOI
  assert.equal(TOKIENOKI_ICON_ASSET.width, TOKIENOKI_ICON_ASSET.height)
})

test('登録広告はエノキ電気とときえのきでほぼ半々に分かれる（10万件）', () => {
  for (const placement of ['rooftop', 'wall', 'vertical']) {
    const byAdvertiser = new Map()
    let registered = 0
    for (let i = 0; i < 100000; i++) {
      const r = selectAd(slot(placement, i), AD_REGISTRY)
      if (r.kind === 'registered') {
        registered++
        byAdvertiser.set(r.advertiser.id, (byAdvertiser.get(r.advertiser.id) ?? 0) + 1)
      }
    }
    for (const id of ['enoki-electronics', 'tokienoki']) {
      const share = (byAdvertiser.get(id) ?? 0) / registered
      assert.ok(Math.abs(share - 0.5) < 0.04, `${placement} ${id}: ${(share * 100).toFixed(1)}%`)
    }
  }
})

test('壁面・縦長GLSLの候補生成（registryから自動生成される）', () => {
  const layout = packAtlas(ALL_CREATIVES)
  assert.ok(pickEntries(layout, 'wall', 'landscape').length >= 6)
  assert.ok(pickEntries(layout, 'wall', 'square').length >= 4)
  assert.ok(pickEntries(layout, 'vertical', 'vertical').length >= 4)
  const glsl = advertisingGlsl(layout)
  assert.ok(glsl.includes('AD_RATE_WALL = 0.050000'))
  assert.ok(glsl.includes('AD_RATE_VERTICAL = 0.040000'))
  assert.ok(glsl.includes('adPickWallSquare'))
  assert.ok(glsl.includes('adPickVertical'))
})

test('登録クリエイティブは広告主ごとに最低6デザイン', () => {
  for (const advertiserId of ['enoki-electronics', 'tokienoki']) {
    const designs = new Set(
      REGISTERED_CREATIVES.filter((c) => c.advertiserId === advertiserId).map((c) => c.name.split(' ')[0]),
    )
    assert.ok(designs.size >= 6, `${advertiserId} デザイン数 ${designs.size}`)
  }
  for (const placement of ['rooftop', 'wall', 'vertical']) {
    assert.ok(REGISTERED_CREATIVES.some((c) => c.placements.includes(placement)), placement)
  }
})
