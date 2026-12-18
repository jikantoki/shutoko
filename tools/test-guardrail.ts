/**
 * 歩道と車道の間のガードレールの、設置判定・区間・支柱・断面のテスト。
 * 使い方: node tools/test-guardrail.ts
 */
import {
  GUARDRAIL_FENCE_LAT,
  GUARDRAIL_FENCE_SPAN,
  GUARDRAIL_FENCE_TOP,
  GUARDRAIL_MIN_ROOM,
  GUARDRAIL_POST_LAT,
  GUARDRAIL_POST_R,
  GUARDRAIL_PROFILE,
  guardrailEligible,
  guardrailPosts,
  guardrailProfileNormals,
  guardrailRuns,
  guardrailTokyoGreen,
} from '../apps/client/src/game/world/guardrail.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const side = (over: Partial<Parameters<typeof guardrailEligible>[0]> = {}) => ({
  kind: 'primary', walk: 2.2, median: false, approach: false, ...over,
})

// 対象は歩道のある幹線の両側だけ
check('国道・主要都道は付ける', guardrailEligible(side({ kind: 'trunk', walk: 2.4 })))
check('都道は付ける', guardrailEligible(side({ kind: 'secondary', walk: 1.9 })))
check('区道クラスには付けない', !guardrailEligible(side({ kind: 'tertiary', walk: 1.4 })))
check('生活道路には付けない', !guardrailEligible(side({ kind: 'residential', walk: 0.8 })))
check('歩道なし（橋・トンネル含む）には付けない', !guardrailEligible(side({ walk: 0 })))
check('中央分離帯の側には付けない', !guardrailEligible(side({ median: true })))
check('アンダーパスの坂には付けない', !guardrailEligible(side({ approach: true })))

// 区間は横断歩道で途切れ、端は袖部の分だけ内側へ寄る
check('途切れがなければ1区間', guardrailRuns(10, 110, []).length === 1)
check('端は0.3m内側', guardrailRuns(10, 110, [])[0]?.[0] === 10.3 && guardrailRuns(10, 110, [])[0]?.[1] === 109.7)
const split = guardrailRuns(0, 100, [[40, 45]])
check('横断歩道で2区間に分かれる', split.length === 2 && split[0][1] === 40 && split[1][0] === 45)
check('端の横断歩道は区間を短くするだけ', guardrailRuns(0, 100, [[0, 5]]).length === 1 && guardrailRuns(0, 100, [[0, 5]])[0][0] === 5)
check('範囲外の途切れは無視', guardrailRuns(10, 110, [[0, 5], [200, 210]]).length === 1)
check('短い区間は落とす', guardrailRuns(0, 100, [[0, 97]]).length === 0)
check('ちょうど6mの区間は立てる', guardrailRuns(0, 6.6, []).length === 1)
check('複数の横断歩道で分かれる', guardrailRuns(0, 200, [[40, 45], [120, 125]]).length === 3)

// 支柱は4mおき＋両端。近すぎる支柱は重ねない
const posts = guardrailPosts(10.3, 50.3)
check('支柱は両端の近くにある', Math.abs(posts[0] - 10.55) < 1e-9 && Math.abs(posts[posts.length - 1] - 50.05) < 1e-9)
check('支柱は4mおき（エッジ座標で揃う）', posts.includes(12) && posts.includes(16) && posts.includes(48))
check('支柱同士が近すぎない', posts.every((s, i) => i === 0 || s - posts[i - 1] >= 1.2))
check('短い区間でも支柱は両端に置く', guardrailPosts(0, 6).length >= 2)

// 断面はW型（山が2つ）で、支柱はビームの後ろに収まる
const lats = GUARDRAIL_PROFILE.map((p) => p.lat)
check('断面は上から下へ下がる', GUARDRAIL_PROFILE.every((p, i) => i === 0 || p.y < GUARDRAIL_PROFILE[i - 1].y))
check('山（車道側へ出る点）が2つある', lats[1] < lats[0] && lats[1] < lats[2] && lats[3] < lats[2] && lats[3] < lats[4])
check('ビーム上端は路面から0.8m級', GUARDRAIL_PROFILE[0].y >= 0.75 && GUARDRAIL_PROFILE[0].y <= 0.9)
check('支柱はビームの後ろに接する', GUARDRAIL_POST_LAT - GUARDRAIL_POST_R >= Math.max(...lats) - 0.02)
check('必要なすき間は支柱の後ろまで含む', GUARDRAIL_MIN_ROOM > GUARDRAIL_POST_LAT + GUARDRAIL_POST_R)
const normals = guardrailProfileNormals()
check('法線は単位ベクトル', normals.every((n) => Math.abs(Math.hypot(n.lat, n.y) - 1) < 1e-9))
check('上の山の法線は車道側を向く', normals[1].lat < 0)
check('谷の法線も車道側を向く', normals[2].lat < 0)

// 東京都道のフェンスは細い金属柵（高さ0.88m、縁石の近く、アーチ2m繰り返し）
check('フェンス上端は0.8〜0.95m', GUARDRAIL_FENCE_TOP >= 0.8 && GUARDRAIL_FENCE_TOP <= 0.95)
check('フェンスは縁石の近くに立つ', GUARDRAIL_FENCE_LAT > 0.25 && GUARDRAIL_FENCE_LAT < GUARDRAIL_POST_LAT)
check('アーチの繰り返しは2m', GUARDRAIL_FENCE_SPAN === 2)

// 東京都道だけ緑フェンス（国道・他県の県道は白いまま）
check('東京都の主要都道は緑', guardrailTokyoGreen('primary', '東京都'))
check('東京都の都道は緑', guardrailTokyoGreen('secondary', '東京都'))
check('東京都内でも国道は白', !guardrailTokyoGreen('trunk', '東京都'))
check('埼玉県の県道は白', !guardrailTokyoGreen('primary', '埼玉県'))
check('神奈川県の県道は白', !guardrailTokyoGreen('secondary', '神奈川県'))
check('千葉県の県道は白', !guardrailTokyoGreen('secondary', '千葉県'))
check('行政界データが無ければ白', !guardrailTokyoGreen('primary', null))

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
