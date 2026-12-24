import { runControls } from '../controls.mjs'

/** 起動・ログイン・初期描画・操作の確認 */
export default [
  {
    id: 'boot', title: 'コールド起動', session: 'main',
    async run(s, { first }) {
      const rec = s.boots[0]
      // 起動そのものはセッションの開始時に済んでいる。ここでは結果をまとめるだけ
      await s.snapshot('boot', { title: '起動直後の画面' })
      return { boot: 0, start: first.id, details: { 判定: rec.verdict.label, 理由: rec.verdict.reason } }
    },
  },
  {
    id: 'warm-boot', title: 'ウォーム起動（同じプロファイルの2回目）', session: 'warm',
    async run(s) {
      const rec = s.boots[0]
      return { boot: 0, details: { 判定: rec.verdict.label, 理由: rec.verdict.reason } }
    },
  },
  {
    id: 'controls', title: '基本操作とゲーム機能', session: 'main',
    async run(s, { first }) {
      await s.jump(first.start, { name: 'controls-start' })
      const controls = await s.segment('controls', 'controls', () => runControls(s))
      return { controls }
    },
  },
]
