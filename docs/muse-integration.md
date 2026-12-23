# muse-integration 報告書（品質管理・統合担当 Muse⑤）

ブランチ `feature/muse-integration`、共通起点
`ee02a93c9128b38c24260646caa5cfa181eab93e`（main `ab683397` の子）。
実施日 2026-12-24。main へのマージはしていない。

## 結論

- Muse①road・②city・③nature・④street は報告書とコミットを確認して統合済み。
- 統合後の型チェック（client/server）・ビルドは成功。既存テストは
  68 件中 pass 64 / fail 1（既存の陳腐化、後述）/ data-missing 3。
- 起点 `ee02a93c` にあった Props のシェーダーコンパイル失敗（P1）を
  統合ブランチ上で修正した。
- Astra・Claude の正式統合は未実施（ユーザーの完了確認と指示待ち）。
  Astra との競合は実測で「競合なし」を確認済み（後述）。

## ブランチ状態と統合結果

| ブランチ | 先端 SHA | 状態 |
|---|---|---|
| feature/muse-integration | 本書のコミット | 統合先 |
| feature/muse-road | `8c1ec66d13c1080f74a7c3a8776ad7efe535100b` | 統合済み（merge `1bc6ddb`） |
| feature/muse-city | `23392e3fc9666950decd48296645d4770f7553bd` | 統合済み（merge `248dc84`） |
| feature/muse-nature | `52e1924a9e31df1689547434b49d3c152556bcf2` | 統合済み（merge `d81e4aa`） |
| feature/muse-street | `ab35340895bd914aa85bef7a125ac8f77daa2bc6` | 統合済み（merge `a8aefdb`） |
| feature/muse-graphics | `ba06c4b24ec5dd0ec07ff9dd54ceb338b56c339e` | 未統合（統合指示の対象外。競合調査のみ） |
| feature/astra-engine | `03f2e659559e63933f137299c9d94ffb0f615883` | 未統合（正式統合は指示待ち） |
| main | `ab68339783ee04c0030f1e7fde8cc3e7056c3c3d` | 変更なし |

road/city/nature/street の変更ファイルは互いに重ならず、競合なしでマージできた。
各マージ後に担当テスト（test-muse-road-structures /
test-muse-city-district / test-muse-nature / test-muse-street-shop-street）と
クライアント型チェックを実行し、全て成功した。
なお push は GitHub コネクタの snapshot 方式のため、リモート上は
統合内容が1コミットにまとまっている（ツリー内容はローカル統合結果と一致を確認済み）。

## 追加した QA 環境（tools/qa/）

本番ゲームの挙動は変えていない。既存の口だけを使う。

- `tools/qa/run-existing-tests.mjs` — `tools/test-*.ts` 一括実行。
  Node strip-only で読めない構文は `--experimental-transform-types` で
  1 回再実行して記録。実データ欠落（sparse checkout 等）の ENOENT は
  fail ではなく data-missing として分ける。
- `tools/qa/browser-qa.mjs` — Playwright（playwright-core）で
  起動・読み込み完了待ち・W キー走行・画質/時刻/天候指定・
  コンソール/ページエラー・シェーダーエラー・失敗リクエスト収集・
  スクリーンショットと真っ黒判定・WebGL コンテキスト喪失検出・
  フレーム統計（平均/1% Low/中央値/95/99%点/長時間フレーム）・
  draw calls/三角形/ジオメトリ/テクスチャ/JS ヒープの定期サンプル。
  設定は `shutoko.settings.v1` の部分指定、計測は既存の
  `shutoko.debug=1` → `window.__shutoko` フック経由。
  /play はログイン必須のため既定で account-api をハーネス側でスタブする
  （本番サーバーへは送らない。実トークンは環境変数 QA_TOKEN +
  `--no-account-stub`）。雨・曇りはデバッグフックで serverWeather を
  差し替える QA 専用経路で、結果 JSON に明記される。
- `tools/qa/serve.mjs` — dist 配信＋ `/data/*` 中継。
  道路ネットワーク取得は Web Worker からも行われ page.route では
  横取りできないため、ローカルビルド＋本番データ検証はこの中継を使う。
  データ欠落を HTML で返さない（magic 不一致の原因を隠さない）。
- `tools/qa/stats.mjs` + `tools/test-muse-qa-stats.ts` — 統計集計と真っ黒判定。
  250ms 超フレームの扱いは既存 benchmark.ts / frameStats.ts と同じ基準。

実行例:

```bash
npm install --ignore-scripts --no-bin-links   # root 環境で chown に失敗する場合
node tools/qa/run-existing-tests.mjs
npm run build
node tools/qa/serve.mjs --port 4173 --data-proxy https://shutoko.enoki.xyz/data &
QA_PLAYWRIGHT_CORE=<playwright-core のパス> \
  node tools/qa/browser-qa.mjs --url http://localhost:4173 \
  --quality low --hour 12 --drive-sec 15 --out result.json --screenshot shot.png
```

## 基準測定（起点 ee02a93c、統合前）

環境: Linux VM（4 vCPU / RAM 8GB）、Node v24.22.1、
Chromium headless shell（playwright-core 1.66.1）、
WebGL レンダラは **SwiftShader**（ソフトウェア描画）。
fps は実機 GPU の判断には使えない。詳細は docs/muse-benchmarks.md。

- クライアント型チェック（vue-tsc）成功（約21秒）、サーバー型チェック成功。
- ビルド成功（約10秒、データ除く dist 約7.5MB）。
- 既存テスト 64 件: pass 59 / fail 2 / data-missing 3。
  fail の内訳は下記 P2（plateau 陳腐化）と、並行負荷下での
  test-jump-prepare のタイミング失敗（単独再実行で合格。フレーク）。
- ブラウザ QA（低画質・昼・1280×720・本番データ中継）:
  読み込み完了まで約49.8秒、draw calls 中央値 272、
  三角形 約99.6万、ジオメトリ約210、テクスチャ 52、
  JS ヒープ使用 約703MB。フレームは全て 250ms 超で fps 集計対象なし
  （SwiftShader ＋ VM の CPU 制限。実機性能ではない）。
  スクリーンショットは真っ黒ではない（平均輝度 82、標準偏差 63）。

## 不具合一覧

### P0（起動不能・クラッシュ）

確定したものなし。型チェック・ビルド・起動（低画質）は通る。

### P1（重大な性能低下・描画破綻・リーク）

1. **Props シェーダーのコンパイル失敗（修正済み）**
   - 再現: 起点 `ee02a93c` で低画質起動。コンソールに
     `[シェーダー] コンパイルに失敗しました: ERROR: 0:1686: 'assign' :
     cannot convert from 'highp 4-component vector of float' to
     'highp 3-component vector of float'` が2回。
   - 原因: `apps/client/src/game/world/Props.ts` の発光注入が
     `totalEmissiveRadiance += max(vColor - 1.0, 0.0) * 0.22;` で、
     three.js の `vColor` は vec4、発光は vec3 のため型不一致。
   - 修正: `vColor.rgb` で受けるよう統合ブランチ上で修正。
     型チェック・ビルド成功。統合後ブラウザ QA（低画質・昼・960×540）で
     シェーダーエラー0・コンソールエラー0・読み込み完了を確認済み。
   - なお Astra 側も Props.ts を触る（駐車車両の軽量モデル化 2 行）が、
     変更箇所が離れており自動マージで両方残ることを確認済み。

2. **ポストプロセスのパス未解放（修正済み）**
   - `EffectComposer.dispose()` は描画先と copyPass しか解放せず、
     Bloom/GTAO/SMAA 等のパス描画先が画質変更・ベンチマークのたびに残っていた。
   - 修正: `setupPostprocessing()` と `dispose()` で旧 composer の
     `passes.forEach(p => p.dispose?.())` を先に呼ぶ。
3. **破棄後も `window.__game` が Game 全体を保持（修正済み）**
   - 修正: `dispose()` で自分のときだけ `__game` を削除。
     モジュール級キャッシュ（reflectiveMaterials、PointTileSource.shared 等）の
     セッション跨ぎ保持は未修正で、再入場時メモリは実機確認項目。
4. **RegSigns アトラス行数変更時に旧シェーダー再利用（修正済み）**
   - rows を埋め込んだ onBeforeCompile に customProgramCacheKey が無く、
     行数が変わっても同一プログラムが再利用され標識がずれ得た。
   - 修正: `customProgramCacheKey = () => 'reg-signs-' + rows`。
5. **WebGL コンテキスト復帰後に gpuOnly 形状が欠けたまま（未修正）**
   - gpuOnly はアップロード後に CPU 配列を捨てるため、復帰時の resize だけでは
     近傍の建物・道路・地形が戻らない。復帰時の常駐タイル再構築が要る。
     なお Astra 側は自動復帰を廃止し停止＋再読込ボタンにしているため、
     Astra 統合時はそちらの方針に寄せる判断が要る。
6. **起動中 dispose 競合（未修正）**
   - 読み込み途中で画面を離れると、dispose 後にリスナー・ResizeObserver・
     connect() が走り接続が残り得る。各 await 後と connect 直前の
     disposed 確認が要る。
7. **サーバー tick 予算超過（既知 L6 の悪化方向）**
   - 256,000 台時点で tick 平均177〜196ms（予算100ms、docs/development.md）。
     384,000 台化で悪化方向。対策は L6（active セル分割・信号キュー化）。

### P2（目立つ不具合・品質低下）

1. **test-plateau-sources.ts の期待値陳腐化（既存・未修正）**
   - PLATEAU 拡大先は取得済みになったが、テストは「未入手として
     登録されている」前提のままで 4 件 NG。実装ではなくテスト側の
     前提が古い。期待値を安易に緩和せず、登録簿（plateau sources）の
     現在の正を確認してから直すこと。担当はデータ生成側。
2. **test-jump-prepare.ts のタイミングフレーク**
   - 高負荷並行実行時に 38 秒かけて失敗、単独では 2.7 秒で合格。
     1 ステップ時間の上限判定が実行環境の負荷に弱い。
3. **Worker 経由データ取得の失敗が HTML で返ると原因が見えにくい**
   - データ欠落環境で `network.bin ではありません（magic=<!do）` という
     未処理例外になった（SPA フォールバックの HTML を読んだため）。
     本番配信では起きない想定だが、取得失敗時の表示は
     「読み込みに失敗しました」までで、どの URL かはコンソール頼み。

### P3（軽微）

1. `apps/server/src/index.ts` の MOB 既定台数コメントが旧値
   （36,000 / 210,000 / 10,000）のまま。実値は
   `MOB_COUNT_DEFAULT` と docker-compose.yml とも
   54,000 / 315,000 / 15,000 ＝ 合計 384,000 台で一致している。
2. 静的監査の件数: `addEventListener` 35 / `removeEventListener` 23、
   `setInterval` 20 / `clearInterval` 10。常駐前提のものが多いが、
   PlayPage の再入場（dispose → 再生成）で増えないかは実機確認項目。
   `new THREE.Mesh` 252 箇所に対し InstancedMesh 165 箇所で、
   大量表示は概ねインスタンス化されている。world 配下 83 ファイル中
   dispose を持つのは 27 ファイルで、タイル破棄経路の網羅は
   regionStream / dataCache 側の既存対策（棚卸し L1〜L11）に依存する。

## Astra / Claude 統合準備

- Astra `03f2e659` は main `ab683397` の子で、共通起点 `ee02a93c` を
  含まない。実変更は 19 ファイル +807/-87（曲面車両モデル、
  フレーム予算配分、地域読み込みの破棄、GPU タイマー、動的解像度判定、
  コンテキスト喪失時の停止＋省メモリ再読込ボタン等）。
- `git merge-tree` 実測: `ee02a93c` × Astra、muse-graphics × Astra とも
  **競合なし**。Props.ts（発光注入と駐車車両差し替え）と
  docs/graphics.md（冒頭案内と末尾の新節）は両方残る。
- API 互換: export は追加のみ（`limitRenderRatio`、`buildTrafficModel`）。
  ただし `buildCarModel` は 4 車種で詳細モデルを返すよう意味が変わり、
  大量表示側は軽量モデルへ振り分けられる。画質プリセット自体は不変。
- 注意点（仕様変更）: WebGL コンテキスト喪失時の自動復帰が廃止され、
  描画停止＋再読込ボタンになる。初回表示直後は小物・看板が
  数フレーム遅れて埋まる見え方になり得る。どちらも実画面確認項目。
- 統合順序の提案: Astra マージ（競合なし実測済みだが
  統合後は Props の2変更と graphics.md の2節の共存を grep 確認）→
  muse-graphics は road/city/nature とファイルが重なる
  （RoadBuilder / textures / Buildings / Terrain 等）ため最後に解く。
  Claude（車両物理・交通AI・操作・音響）はブランチ未確認のため未調査。
- Astra への引き継ぎ: 上記 P1 修正（vColor.rgb）は統合ブランチ側に
  入っている。Astra 側で Props.ts をさらに触る場合は取り込みを。
  画質段階を world へ渡す API、雨の強さを WetRoadReflection へ渡す API は
  muse-graphics 側の接続要望として未提供のまま。

## 未確認・実機確認項目

- 実機 GPU での fps（低=スマホ30 / 高=GTX1080 1080p60 / 最高）。
  本環境は SwiftShader のため未測定。
- 統合後（road/city/street）の実画面: 道路構造物・遮音壁・トンネル内装、
  建物の地域差・航空障害灯、店先・袖看板・夜間表示の見え方と密度。
- 昼/夕/夜/雨、都心/一般道/高速/湾岸/トンネル、高速走行・長時間走行、
  地域連続読み込みとタイル移動前後のメモリ変化。ハーネスは対応済みだが
  本環境（VM + SwiftShader）では完走できていない（読み込み約50秒、
  フレーム 250ms 超、スクリーンショット取得タイムアウト、OOM 1回）。
- モバイル実機（iPhone / Android）での起動・メモリ・コンテキスト喪失。

## リリース可否

統合ブランチとしては「条件付き可」。型チェック・ビルド・担当テストは
通り、P1 は修正済み。ただし Astra/Claude 未統合、
実機性能・実画面未確認のため、このまま本番へ出す判断はできない。
main へのマージはユーザーの指示を待つ。
