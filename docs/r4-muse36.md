# Muse36 追従カメラと運転感覚（第4弾）

共通基準 `96875de`、専用ブランチ `feature/r4-muse36-camera`。
担当は追従カメラの専用モジュールとテストで、`Game.ts` の直接編集は
統合担当（Opus5）のため、**このブランチでは未接続**。接続例は下記。

## 目的

神道 P3「速度感カメラ」（加速時の FOV キック、画面周辺だけの放射状
ブラー、カメラのスプリング遅延）を、既存の速度感と二重にせずに入れる。
あわせて、R3 車両物理の実運転感触の確認で「物理由来の違和感」と
「カメラ由来の違和感」を切り分けられる形にする（無効化すれば従来
カメラそのものに戻るので、同じ走行を ON/OFF で比べられる）。

## 現コードの追跡（既存の速度感）

監査時点の仮説ではなく、基準 `96875de` の現コードで確認した値。

| 項目 | 既存の実装 | 場所 |
|---|---|---|
| 定速 FOV | 目標 `62 + min(18, \|速度\| * 0.22)` 度（62〜80 度）。差が 0.05 度超のとき `min(1, dt * 3)` で寄せる | `Game.updateCamera` |
| 速度ブラー | `clamp((\|速度\| - 22) / 45)` を `grade.uniforms.speedBlur` へ。描かれるのは `fxLevel >= 3` のときだけ | `Game` の grade 更新、`rendering/outputGradePass.ts` |
| 画質と postFx | 低 0 / 中 0 / 高 2 / 最高 3。つまりブラーは最高画質のみで、低・中・高では元々なし | `quality.ts` |
| 追従の遅れ | `camPos.lerp(want, dragging ? 1 : 1 - exp(-dt * 6))`。半減期は ln2/6 ≒ 0.116 秒 | `Game.updateCamera` |
| 衝突の揺れ | `player.crashed * 0.25` の ±半分（最大 ±0.05m）を毎フレーム乱数で加算。Hz で揺れ方が変わる | `Game.updateCamera` |
| ジャンプ・スポーン | `camPos` を車の後方 8m・高さ +3m へ直接置く（5 箇所） | `Game` の jump / spawn / spectate / benchmark 復帰 |
| hood 視点 | 遅れなしでボンネット位置へ固定 | `Game.updateCamera` |

結論: 定速の FOV と放射状ブラーは既にある。足りないのは
「加速の瞬間だけの変化」と「Hz によらない追従」と
「停止・後退・衝突・ジャンプで残らないこと」だけなので、
新しいポスト処理や物理定数の変更はしない。

## 実装（`apps/client/src/game/camera/chaseCamera.ts`）

THREE に依存しない純粋モジュール。毎フレームの割当なし（出力は使い回し）。

- **追加 FOV キック 0〜3 度（既定上限 2 度）**: 加速度 1.2 m/s² 超で
  立ち上がり、5 m/s² で上限。速度 2 m/s 以下では出さず 8 m/s で全開、
  55 m/s（約 198 km/h）から 75 m/s で消す（高速域は既存 FOV が既に
  広く、標識の読みやすさ優先）。定速・減速・停止・後退・衝突中は 0。
  定速 FOV は従来目標そのままなので二重にならない。FOV 全体は
  80 度 + キック上限を超えない。
- **追従の半減期 0.08〜0.15 秒（既定 0.115 秒 = 従来と同等）**:
  want が等速で動く前提の指数追従の厳密解を使う。定速時の遅れ量
  （速度 × 半減期 / ln2）は従来と同じで、フレーム間隔による軌跡の
  ずれだけが小さくなる。視点切替・後方確認で want 自体が跳んだ
  フレームは速度として扱わない。hood とドラッグ中は従来どおり遅れなし。
- **ブラーは既存 uniform の値だけ整える**: 最高画質（postFx 3）のみ、
  前進 22 m/s 超で従来式。立ち上がり・戻りを平滑化し、後退・停止では
  消し、衝突の瞬間は即座に 0（揺れと重ねない）。低・中・高は常時 0。
  新しい描画パスは足さないので描画命令・三角形は増えない（構造上。
  実測は未接続のため未実施、下記）。
- **停止・後退・衝突・ジャンプの残留抑制**:
  停止でキック・ブラー 0、FOV は 62 度へ、位置の残りの寄りは
  1cm 未満で打ち切る。後退では速度で FOV を広げない（従来は絶対値で
  広がっていた）。衝突中はキック目標 0・ブラー即時 0、揺れは従来と
  同じ上限 ±0.05m の決定的な減衰振動で、終われば残らない。
  ジャンプ（`teleported` または want が 120m 超）では位置を一気に
  合わせ、キック・ブラー・加速度履歴を持ち込まない。
- **無効時は従来挙動そのもの**: 位置 lerp、FOV 平滑化、ブラー式、
  揺れは従来ランダム方式を使う合図（`useLegacyShake`）まで含めて
  従来シミュレーションと一致することをテストで固定した。
  設定で切れる形の本体は `ChaseCameraOptions.enabled` と
  `sanitizeChaseCameraOptions`（真偽値だけの保存も受ける）。
- **切り分け用の出力**: 平滑化した加速度、現在のキック量、従来式の
  FOV 目標とブラー量を毎フレーム返す。実運転確認で違和感が出たら、
  まず設定 OFF（従来カメラ）で再現するかを見れば、物理由来か
  カメラ由来かが分かれる。

## 前後差（合成試験、`node tools/test-chase-camera.ts`）

同じ加速＋緩い旋回の want 軌跡（6 秒、0→約 90 km/h）を
30 / 60 / 120 Hz で刻み、共通時刻で比べた最大差。

| 項目 | 従来（無効時） | 有効時 |
|---|---|---|
| 位置の軌跡差（30 Hz 対 60/120 Hz） | 0.279 m | 0.025 m |
| FOV の軌跡差 | 0.038 度 | 0.088 度（キック分を含む） |
| 定速 FOV（25 m/s） | 67.50 度 | 67.50 度（キック消滅後） |
| 加速中の追加 FOV | 0 度 | 最大 2.00 度（既定上限） |
| 低・中・高のブラー | なし（シェーダー条件） | なし（値も 0） |
| update 計算量 | — | 10 万回 約74〜88ms（約 0.8 µs/回、合成計測） |

フレーム時間・1% LOW・描画命令・三角形・ヒープ・解像度倍率・
劣化段階の実測は**未測定**。理由: このブランチは未接続で、実画面・
実機（スマホ低画質 / 内蔵 GPU 中 / GTX 1080 高 / 最高）での比較は
統合後に同一地点・時刻・天候・カメラ・台数・解像度で変更前後各 2 回
行う必要がある。構造上は新しい描画パス・メッシュ・テクスチャを
足していないため、低・中での負荷増はない想定だが、実測で裏付けるまでは
想定として扱う。

## Game.ts 接続案（統合担当向け、未接続）

呼び出し位置は現行の 3 箇所だけ。幾何（dist / height / camYaw /
camPitch / lookAt）は従来のまま残し、遅れ・FOV・ブラー・揺れだけを
差し替える。

1. フィールドと初期化（`camPos` の隣）:

```ts
import { ChaseCamera } from './camera/chaseCamera.ts'
// ...
private chaseCamera = new ChaseCamera(settings.speedCamera)
private chaseOut: ReturnType<ChaseCamera['update']> | null = null
```

設定は `state.ts` の `Settings` に
`speedCamera: boolean`（既定 true）を足し、保存値の検証は
`sanitizeChaseCameraOptions(saved.speedCamera).enabled` を使う。
設定画面（`GraphicsSettings.vue` の alwaysDay の隣）に
「速度感カメラ（加速時の視野の広がり）」のチェックを置く。
`applySettings` 相当で `this.chaseCamera.setOptions(settings.speedCamera)`
を呼ぶと、切り替えで位置・FOV が跳ねない。

2. `updateCamera(dt)` の後半（want と camLook を求めた後）:

```ts
const out = this.chaseCamera.update({
  dt,
  mode,
  wantPosition: mode === 'hood' && !sp
    ? { x: p.x + fx * 1.7, y: p.y + 1.15, z: p.z + fz * 1.7 }
    : want,
  // 自車は符号つき速度、他プレイヤー視点は対象の v（符号つき）
  speedMps: sp ? sp.v : this.player.speed,
  postFx: this.quality.postFx,
  dragging,
  crashed: sp ? 0 : this.player.crashed,
  minY, // 従来のクランプ値をそのまま渡す（hood では省略）
  maxY: p.y + Math.max(height, minY - p.y) + 1,
})
this.chaseOut = out
this.camPos.set(out.position.x, out.position.y, out.position.z)
this.camera.position.copy(this.camPos)
if (out.useLegacyShake) {
  // 従来のランダム揺れをそのまま残す
  if (this.player.crashed > 0) { /* 従来コード */ }
} else {
  this.camera.position.x += out.shakeOffset.x
  this.camera.position.y += out.shakeOffset.y
}
this.camera.lookAt(this.camLook)
if (out.fovChanged || Math.abs(this.camera.fov - out.fov) > 0.005) {
  this.camera.fov = out.fov
  this.camera.updateProjectionMatrix()
}
```

従来の `camPos.lerp`・Y クランプ・乱数揺れ・FOV 平滑化のブロックは
この置き換えで不要になる。`updateCamera(1)` の初回呼び出しは
dt が 0.25 秒に丸められるため、初回は `reset` 済みの位置から
通常追従になる（スポーン直後に `reset` を呼ぶこと）。

3. ブラーの uniform（grade 更新ブロック）:

```ts
u.speedBlur.value = this.chaseOut?.speedBlur ?? 0
```

従来の `Math.min(1, Math.max(0, (Math.abs(this.player.speed) - 22) / 45))`
は削除する（式はモジュール側に移った）。

4. `camPos.set(...)` している 5 箇所（ジャンプ完了、他プレイヤー
視点開始、スポーン 2 箇所、ベンチマーク復帰）では、同じ座標で
`this.chaseCamera.reset({ x, y, z }, this.camera.fov)` も呼ぶ。
道路に戻る（R キー）等で車が置き直される経路も同様。
`Game.dispose()` で `this.chaseCamera.dispose()`。

注意: 他プレイヤー視点で対象が後退している場合、`sp.v` の符号が
取れない環境ではキックが出ないだけで壊れない。ベンチマーク中は
画質比較の条件を揃えるため、設定 OFF 相当
（`setOptions({ enabled: false })`）で測るのが安全。

## 判定項目への対応

- 【必須】R3 車両物理の実運転感触の確認と調整: 本人の実走行判定が
  必要なため未達。晴天/雨天・軽/セダン/FR・首都高合流と一般道
  交差点で、設定 ON/OFF の両方を走り、違和感が OFF でも出るか
  （物理由来）ON でだけ出るか（カメラ由来）を分けて記録する。
  調整は `maxFovKickDeg`（0〜3 度）と `followHalfLifeSec`
  （0.08〜0.15 秒）の数値変更＋`node tools/test-chase-camera.ts`
  再実行で完結する。
- 【推奨】速度感カメラ（神道 P3）: モジュールとテストは実装済み、
  設定で切れる形の本体も用意済み。ただし Game.ts 未接続のため、
  固定シーンでの酔い・標識の読みやすさ確認と低・中の負荷実測は
  統合後の残課題。

## 再現手順

```bash
node tools/test-chase-camera.ts
```

軌跡差と合成計測の数値が標準出力に出る。型検査は
`npm -w apps/client run typecheck`（未接続モジュールも対象に含まれる）。

## 残課題

- Game.ts・設定画面への接続（統合担当）。接続後に固定シーン
  （首都高合流・一般道交差点、昼/夜、晴天/雨天）で標識が読めるか、
  酔わないかを本人が確認し、キック上限と半減期を決める。
- 実機での変更前後比較（フレーム時間・1% LOW・描画命令・三角形・
  ヒープ・解像度倍率・劣化段階）。低はスマホ、中は内蔵 GPU、
  高は GTX 1080・1080p、最高は上限検証。画質・描画半径・交通量・
  内部解像度を下げて改善扱いにしない。
- 後退で FOV を広げない変更は従来と挙動が変わる点。後方確認の
  見やすさで問題があれば、後退時の基礎 FOV を従来式へ戻す選択肢を
  残す（モジュール内の 1 箇所）。
