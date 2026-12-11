/**
 * アナログメーターのデザイン一覧（レジストリ）。
 *
 * 新しい見た目のメーターを追加するときは:
 * 1. ここに { id, name } を1件追加する
 * 2. HudPanel.vue の GAUGE_COMPONENTS に、同じ id で
 *    メーターのコンポーネントを1件追加する
 * それだけで、メーター左右の ◀ ▶ ボタンで切り替えられるようになる。
 * 選択中のデザインは settings.gaugeDesign に id で保存される。
 */
export interface GaugeDesign {
  id: string
  /** ボタンの説明などに出す名前 */
  name: string
}

export const GAUGE_DESIGNS: GaugeDesign[] = [
  { id: 'kei', name: '二眼（オレンジ照明）' },
  { id: 'triple', name: '三眼（青照明）' },
  { id: 'bike-lcd', name: 'バイク液晶' },
  { id: 'sport', name: '軽スポーツ三眼' },
]

/** 保存されていた id が一覧にないときは先頭のデザインに戻す */
export function sanitizeGaugeDesignId(id: unknown): string {
  return GAUGE_DESIGNS.some((d) => d.id === id) ? (id as string) : GAUGE_DESIGNS[0].id
}

/**
 * デザインを dir（+1: 次へ / -1: 前へ）だけ切り替えた id を返す。
 * 端まで行ったら反対側へ巡回する。デザインが1種類だけなら同じ id のまま。
 */
export function cycleGaugeDesignId(currentId: string, dir: 1 | -1, designs: GaugeDesign[] = GAUGE_DESIGNS): string {
  if (designs.length === 0) return currentId
  const i = designs.findIndex((d) => d.id === currentId)
  const from = i < 0 ? 0 : i
  return designs[(from + dir + designs.length) % designs.length].id
}
