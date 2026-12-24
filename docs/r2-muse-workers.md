# Web Worker 並列処理基盤（第二弾 Muse 15 担当）

ゲーム全体で使える Worker Pool + タスクスケジューラー + データ転送層。
最初の接続先は土地利用の組み立て（R4 Opus6）。計測・アダプタ・接続差分は
[r4-opus6.md](r4-opus6.md)（本体への適用は統合待ち）。ほかの処理は未接続で、
接続は各担当が本書の手順で行う。

## 背景と既存調査

- 既存 Worker は2本だけ。`world/buildingWorker.ts`（建物タイル1件ずつ、Worker 1本、
  キュー・優先度・キャンセルなし、エラー時はメイン実行へ切替）と
  `net/simWorker.ts`（交通シミュレーション常駐）。どちらも汎用タスク実行には使えない。
- `vite.config.ts` は `worker.format: 'es'` 設定済み。module worker はそのまま使える。
- `docs/graphics.md` の既存判断どおり、表示用道路網そのものの Worker 移行は
  描画・当たり判定との同期コストが大きい。本基盤は「短時間の計算タスク」
  （デコード・メッシュ生成・グループ化・座標変換）を対象とし、常駐グラフは移さない。
- SharedArrayBuffer は cross-origin isolation が前提で現行未設定のため、
  既定は Transferable 方式。SAB 経路は条件を満たす場合だけ有効になる（後述）。

## 構成（`apps/client/src/game/workers/`）

| ファイル | 内容 |
|---|---|
| `types.ts` | 共通型、優先度レーン、エラー型、転送量推定 |
| `pool.ts` | Worker Pool + スケジューラー（本体） |
| `tasks.ts` | 実際に動く計算タスク5種（純粋関数）とレジストリ |
| `bufferPool.ts` | `OwnedBuffer`（所有権管理）と `BufferPool`（再利用） |
| `sharedRing.ts` | SAB 判定と Atomics リングバッファ（任意経路） |
| `workerEntry.ts` | Worker エントリ（Vite module worker） |
| `index.ts` | ブラウザ用ファクトリと接続アダプター |
| `sharedPool.ts` | ゲーム全体で1つの Pool を貸す `borrowGameWorkerPool()`（R4） |
| `landUseMesh.ts` / `landUse.ts` | 土地利用の計算と呼出アダプタ（R4。[r4-opus6.md](r4-opus6.md)） |
| `fakeWorker.ts` | テスト用 WorkerLike（本番から import しない） |

## API 仕様

```ts
import { createGameWorkerPool, submitBoxMesh, laneForDistance } from './workers/index.ts'

const pool = createGameWorkerPool({
  memoryBudgetBytes: 256 * 1024 * 1024, // Pool 全体の予算（既定256MB）
  maxQueue: 512,                        // 待機キュー上限（既定512）
})

const result = await submitBoxMesh(pool, { boxes }, {
  lane: laneForDistance(distanceM, visible), // critical/visible/near/prefetch/background
  distanceM, visible,                        // 近い・画面内ほど優先
  dedupeKey: `boxMesh:${tileKey}`,           // 同じタイルの二重計算を統合
  generation,                                // 古い世代は破棄（ジャンプ時に pool.setGeneration(gen+1)）
  memoryBytes: boxes.byteLength * 8,         // 同時実行の予算判定に使う見込み量
  signal: abortController.signal,             // キャンセル
  timeoutMs: 5000,
})
```

汎用投入は `pool.submit<R>(kind, payload, { ...options, transfer: [buffer] })`。
アダプター（`submitTransformCoords` / `submitGroupPoints` / `submitBoxMesh` /
`submitTerrainGradient` / `submitDecodePoints`）は入力バッファの transfer を面倒みる。

### 規約（各担当が守ること）

- **所有権**: transfer したバッファは呼び側で detach され使えない。残したい入力は
  `.slice()` でコピーしてから渡す。同じバッファの二重転送・detach 済み転送は
  Pool が例外で弾く。`OwnedBuffer` を使うと手元でも検出できる。
- **retryable**: Worker 障害時に再投入してよいのは冪等で transfer 無しのタスクだけ。
  transfer 付きはバッファが消えているため再投入しない（Pool が自動判定）。
- **キャンセル**: 待機中は即座に `AbortError`。実行中は同期計算を止められないため
  結果を破棄する（スロットは応答まで占有）。dedupe 統合されたタスクは
  最初の投入者の signal で全員キャンセルされる。
- **世代**: 長距離ジャンプ・表示範囲の大幅変更で `pool.setGeneration(n)` を呼ぶ。
  旧世代の待機タスクは即破棄、実行中は完了時に破棄（`StaleGenerationError`）。
  呼び側はこのエラーを握りつぶしてよい（正常系）。
- **バックプレッシャー**: キュー満杯時は既定 `drop-lowest`
  （低優先度を落として高優先度を通す。落とされた側は `BackpressureError`）。
  先読み系はこのエラーを握りつぶし、次フレームで再投入する想定。
- **タスク粒度**: 1件あたり最低でも数ms級の仕事にまとめること。
  小タスク1000件の計測では1件あたり約1.7msの往復オーバーヘッドがあった
  （fake worker 計測、実ブラウザでも同程度を見込む）。タイル単位が目安。
- **結果配送**: 既定で1 tick あたり16件・4msまでしか Promise を解決しない
  （メインスレッドへの集中回避）。`deliveryMaxPerTick: Infinity` で無効化できる。

### Worker 本数の決め方（`planWorkerCount`）

コア数−1（メイン＋描画用に1コア確保）、端末メモリ（2GB→1本、4GB→2本、6GB→4本）、
メモリ予算÷1本あたり64MB、上限8本、の最小値。既定予算256MBでは最大4本。
Worker は必要分だけ遅延生成し、アイドル30秒で停止する。
`pool.setMemoryBudget(bytes)` で実行中に絞れる（memoryGuard の劣化段階と連携想定）。
Worker が使えない・1コア・予算不足の環境では inline 実行（同一関数・同一結果）に落ちる。

### 実装済みタスク（`tasks.ts`）

| kind | 内容 | 主な接続先候補 |
|---|---|---|
| `transformCoords` | Float64座標→原点相対Float32（アフィン変換つき） | 道路・施設データ取り込み |
| `groupPointsByCell` | 点群のセル別グループ化（空間インデックス） | 店舗・施設・バス停・駐車場 |
| `buildBoxMesh` | 箱集合→頂点/法線/インデックス | 建物LOD1・小物・駐車車両の配置計画 |
| `terrainGradient` | 高さグリッド→法線・勾配 | 地形メッシュ・道路勾配 |
| `decodePoints` | 地点レコード12B/件→SoA TypedArray | 地点タイル読み込み |
| `buildLandUseMesh` | landuse.json のバイト列＋標高→色分け面・コンテナ配置（R4） | `world/LandUse.ts`（差分あり） |

起動時の実測では、上の5種に当てはまる重い処理は見つからなかった（R4。候補の比較は r4-opus6.md）。

新規タスクは `tasks.ts` の `TASK_HANDLERS` に純粋関数を足すだけ。
入力・出力は TypedArray 中心にし、結果バッファは自動で transfer 返却される。

## SharedArrayBuffer / COOP・COEP 調査

- SAB は `crossOriginIsolated === true` のときだけ使う（`detectSharedArrayBuffer()`）。
  条件を満たさなければ Transferable 方式のまま。メインスレッドで
  `Atomics.wait` は使わない（リングバッファは非ブロッキング push/pop のみ）。
- 有効化には配信ヘッダーが必要（本担当の編集範囲外のため未設定）:
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`（または `credentialless`）
- 影響範囲の調査結果:
  - ゲームデータ・画像・GLB は同一オリジン配信が前提（`public/data`、`public/assets`）。
    これらは COEP の影響を受けない。
  - 外部オリジン参照はリンク（enoki.xyz、github.com 等）と
    PWA manifest のスクリーンショット（shutoko.enoki.xyz、同一オリジン）が中心。
    ただし外部画像・フォント・iframe 埋め込みを将来足すと、相手が
    `Cross-Origin-Resource-Policy` を返さない限り読み込めなくなる。
  - COOP `same-origin` は `window.opener` を切るため、外部サイトとの
    ポップアップ連携（ログイン等）を足す場合は要再検討。
  - Electron（app://）と Capacitor（http://localhost）ではヘッダー付与の可否が
    環境依存。SAB が無くても Transferable 経路で全機能が動くため、必須ではない。
- 段階導入案: (1) まず Transferable 経路のみで接続し実測する。
  (2) SAB が効く場面（常駐データの共有・リング経由の結果受け渡し）を特定する。
  (3) Web 版だけ COOP/COEP を付け、`crossOriginIsolated` をログで確認してから
  SAB 経路を有効化する。問題が出たらヘッダーを外すだけで戻せる（コード変更不要）。

## 検証結果

実行環境は CPU 1.5コア相当の共有VMのため、絶対値は実機より遅く振れ幅も大きい。
相対比較と上限挙動の確認として読むこと。

- `node tools/test-r2-workers-pool.ts` — 57項目全て合格。
  優先度・aging・dedupe・キャンセル（待機/実行中/100件連続）・世代破棄・
  バックプレッシャー（拒否/drop-lowest）・メモリ予算による同時実行制限・
  Worker 強制終了と再生成・retryable 再投入・タスク例外の隔離・タイムアウト・
  inline フォールバック・1200件処理・二重転送検出・SAB リング折り返し/満杯・
  アイドル停止・結果一致（Worker経由=inline）。
- `node tools/bench-r2-workers-pool.ts` — 主な数値:
  - inline 実行（メイン占有の目安）: 座標変換100万点 約90〜260ms、
    箱メッシュ5万箱 約330〜600ms、地点グループ化20万点 約230〜390ms、
    地点デコード50万件 約90〜110ms、地形勾配1024² 約410〜590ms。
    いずれも単発で 50ms Long Task を大きく超える規模で、Worker 化の対象として妥当。
  - Pool 並列度（遅延シミュレーション64件）: 並列1→16で所要時間が
    ほぼ反比例に短縮（スケジューラの振り分けが律速になっていない）。
  - 実並列（Node worker_threads、座標変換100万点）: 並列1 約200〜310ms →
    並列8 約100〜170ms。並列16は約380〜640ms・RSS約670MBまで悪化した。
    過剰並列が総メモリと時間を悪化させる実測であり、上限8本・予算連動の根拠。
  - 転送量は Pool 統計（`stats.transferBytes` / `copiedBytesEstimate`）で計測可能。
- 型チェック: クライアント全体 `vue-tsc -p tsconfig.json` 合格。
  新規ファイル単体の `tsc --strict` も合格。
- ビルド: アプリ全体の `vite build` は sparse checkout（public/data 等なし）と
  依存配置の都合でこの環境では完走できなかった（新規ファイル起因のエラーなし）。
  代わりに workers/index.ts を入口にした最小 Vite ビルドで、
  `workerEntry` が独立チャンク（約3.5kB）として生成されることを確認済み。

### 未測定・未確認

- 実ブラウザでの Worker 起動、FPS / 1% LOW / Long Task 削減率
  （目標「メインCPU 50%削減・Long Task 90%削減」は実ゲーム接続後に測る。
  接続前は達成を断定しない）
- スマホ実機（Android WebView / iOS Safari）での Worker 上限とメモリ挙動
- COOP/COEP 有効時の SAB 経路（ヘッダー未設定のため）
- Electron / Capacitor での module worker 読み込み

## 導入順序（接続担当向け）

1. **地点データ系**（店舗・施設・バス停）: `decodePoints` + `groupPointsByCell`。
   入力がバイナリで transfer しやすく、結果も TypedArray で完結する。
2. **建物・小物のメッシュ生成**: `buildBoxMesh`。既存 buildingWorker は当面併存させ、
   タイル単位 dedupe + 世代管理の効果を見てから置き換えを判断する。
3. **地形・座標変換**: `terrainGradient` / `transformCoords` をタイル生成へ。
4. **memoryGuard 連携**: 劣化段階に応じて `pool.setMemoryBudget()` で同時実行を絞る。
5. **SAB 経路**: 上記 COOP/COEP 段階導入の後に、常駐共有が要る箇所だけ。

接続時は `borrowGameWorkerPool()` で Pool を借り、終わったら `release()` すること。
担当ごとに `createGameWorkerPool()` で作ると Worker 本数が予算を超える。優先度レーンは画面内・近傍を優先し、先読みは
`prefetch`/`background` に置く。
