# R4 Muse44 共通ベンチと1% LOWの信頼性

ブランチ: `feature/r4-muse44-frame-pacing`（共通基準 `96875de`）
担当: `apps/client/src/game/frameStats.ts`、
`apps/client/src/game/performance/frameDiagnostics.ts`、`tools/qa/r4/`。
`Game.ts` は編集していない（生時刻フックは Opus5 接続用に用意、未接続）。

## 目的と再確認結果

監査時点の仮説を現コード（R3統合後）で再確認した。

- 従来の1% Low（`frameStats.ts` / `benchmark.ts`）は250ms超フレームを
  fps集計から外し、件数と最大値だけ残していた。タブ切替で表示が崩れない
  利点はあるが、**走行中の本物の停止（250ms超）が1% Low・p99・最大から
  消える**ため、信頼性の判定には使えなかった。
- 非表示中・初期ロード中のフレームも同じ記録に入っていた
  （`Game.ts` は `document.hidden` でも `frameStats.push` する）。
- 固定解像度と動的解像度の区別が集計になく、動的で下げて稼いだfpsを
  固定条件の実力と混ぜて読めた。
- R3 QA（`tools/qa/r3/frameAnalysis.mjs`）は全フレーム集計と
  ゲーム内定義（250ms超除外）の両方を既に持っていた。重複実装せず、
  そのルート・プリセット・閾値を再利用する。

## 変更内容（前後差）

計測だけで画質設定は変更しない。表示・描画の変更はない。

1. `frameStats.ts`: 生間隔の別集計 `snapshot().raw` を追加。
   走行中は250ms超も残し、最遅1%の該当件数・平均ms・換算fps、
   p95/p99/最大、250ms超件数、観測時間（生間隔の合計）を出す。
   非表示・初期ロードは別バケット、固定/動的解像度も分離する。
   純粋関数 `summarizeRawFrames()` を公開。従来表示の定義は不変。
2. `performance/frameDiagnostics.ts`: `RawFrameClockHook`
   （生時刻フック。初期化・`frame(nowMs)`・`reset()`・`dispose()`、
   接続例はファイル内コメント。**未接続**）、`resolutionModeFor()`、
   `heapCapabilityFor()`（ヒープ上限の確認可否）を追加。
3. `tools/qa/r4/`: 固定シーン4種×画質4段階の条件定義
   （`scenes.mjs`、R3ルート再利用）、生集計・±5%再現性・閾値ゲート・
   自動ベンチ妥当性・初回既定画質表（`analyze.mjs`）、入口
   （`run.mjs --plan / --selftest / --check`）。

合成試験での前後差（16ms×99件＋300ms×1件、固定解像度）:

| 項目 | 変更前（従来表示のみ） | 変更後（raw.driving） |
|---|---|---|
| 1% LOW | 62.5fps相当（300ms除外） | 最遅1%=1件・平均300ms → 約3.3fps |
| p99 / 最大 | 16ms / 16ms | 300ms / 300ms |
| 250ms超 | 件数1・最大300msのみ | 件数1・最大300ms＋上記全項目に反映 |
| 観測時間 | なし | 1,884ms（生間隔合計） |

## 判定項目

### 画質4段階の基準機再測定（未達・実機待ち）

この環境には基準機（スマホ／内蔵GPU／GTX1080／上限検証機）が無く、
実画面・実GPU計測はできていない。測れたふりをせず空欄にする。
実機では `node tools/qa/r4/run.mjs --plan` のコマンドを各基準機で実行し、
下表へ平均・1% LOW（raw）・p95/p99・描画命令・三角形・ヒープ・
解像度倍率・劣化段階を記入する。

| 基準機 | 画質 | 平均fps | 1% LOW | p95/p99 ms | 描画命令 | 三角形 | ヒープ | 状態 |
|---|---|---|---|---|---|---|---|---|
| スマホ | 低 |  |  |  |  |  |  | 未測定（実機なし） |
| 内蔵GPU | 中 |  |  |  |  |  |  | 未測定（実機なし） |
| GTX 1080・1080p | 高 |  |  |  |  |  |  | 未測定（実機なし） |
| 上限検証機 | 最高 |  |  |  |  |  |  | 未測定（実機なし） |

既存の実測から言える範囲（目安表記の実態）:

- 低「スマホで30fps目安」は**未達の実測がある**。vivo V27・低画質で
  10fps（上野三丁目・行幸通り夜間。docs/graphics.md）。その後の
  軽量化後の再測定は未実施のため、目安は目標であって実績ではない。
- 高「GTX 1080で1080p60fps目安」は過去の別地点・別条件の実測
  （大手町70〜80fps等）があるが、固定シーンでの再測定は未実施。
- 中・最高は固定シーン実測が無く、目安の裏付けは未確認。

`docs/graphics.md` の画質表にこの旨を注記した。

### Electron / 非Chromiumのヒープ上限

- Electron（Chromium系）は `performance.memory.jsHeapSizeLimit` で
  上限を実測できる。`--max-old-space-size`（総メモリ35%・上限8GB）の
  反映は**実機未確認**。取れない場合は `heapCapabilityFor()` が
  「上限緩和を前提にしない」と返す。
- iPhone 11 / Safari（WebKit）は `performance.memory` が無く上限を
  測れない。遊べる範囲は現行仕様どおり**低画質固定＋省メモリ起動**
  （設定に関わらず低で起動、プレイ中の変更で上げられる。
  docs/pages-controls.md）。読み込み97%クラッシュ対策済みだが、
  固定シーンでのfps・安定性の実機確認は未実施。中画質以上は
  「遊べる」とは言わない。

### 固定シーン回帰計測の定常化

- 計測セット: `tools/qa/r4/scenes.mjs` の4シーン
  （C1昼 `c1` 12時 / 湾岸夕方 `bayshore` 17時 / トンネル夜 `yamate` 22時 /
  一般道昼 `urban` 12時、いずれも晴れ）×画質4段階。
  スポーン（ルート始点）・時刻・天候・ルート・交通（regional 1500台）・
  車種（kei）・カメラ（追従）・seed・解像度（renderScale 1、dpr 1）を固定。
- 運用: リリース候補ごとに各3回（`--runs 3`）。判定は
  `node tools/qa/r4/run.mjs --check result.json` の閾値ゲート
  （画質別: 低・中 平均30/1%LOW20、高 平均55/1%LOW35、最高 平均45/1%LOW25、
  p99上限、走行中250ms超0件、解像度倍率0.75以上）。
  閾値超えは終了コード1で止める。欠測項目は未判定として残し、
  通過扱いにしない。
- 比較計測（変更前後）は各2回、同一地点・時刻・天候・カメラ・台数・
  解像度で測り、±5%再現（平均・1% LOW・p99・描画命令・三角形・ヒープ）
  を `reproducibility()` で確認する。画質・描画半径・交通量・
  内部解像度を下げて改善扱いにしない。

### 自動ベンチマーク採用結果の妥当性

- 判定ロジックは `analyze.mjs` の `autoBenchValidity()`。
  手動最適＝固定シーン計測で閾値を満たす一番上の画質とし、
  自動採用と何段ずれたかを出す。基準機4種での実測比較は未実施
  （実機待ち）。自動ベンチ自体は250ms超除外・動的解像度込みの
  定義のままなので、採用結果は raw 集計の固定シーン結果と
  突き合わせて初めて妥当と言える。
- 初回既定画質（deviceMemory別）は現コードで確認済み:
  スマホ／タッチ端末は低、非タッチでも deviceMemory 2GB以下は低、
  それ以外（4GB・8GB・不明）は中。`initialQualityFor()` と
  QA側の表の一致をテストで固定した。

### 固定シーン比較基盤（SATM Phase 0 軽量版）

上記4シーン×4画質=16セル。スクショはR3 QAの撮影、draw calls・
三角形・フレームms・ヒープはR3 probe/集計＋本raw定義で記録する。
基準値表は実機計測後にこの節へ追記する（現在は全セル未測定、
理由は基準機がこの環境に無いため）。2回計測±5%再現の判定は
実装済み・合成試験済み。

## 再現手順

```sh
node tools/test-r4-muse44-frame-pacing.ts   # 合成検証42件
node tools/qa/r4/run.mjs --selftest         # QA側合成検証
node --test tools/qa/r4/tests/frame-pacing.test.mjs
node tools/qa/r4/run.mjs --plan             # 実機で回す16セルのコマンド
node tools/qa/r4/run.mjs --check result1.json result2.json  # 閾値＋再現性
node tools/test-r3-performance-recovery.ts  # 既存関連テスト（回帰確認）
```

実機計測は基準機で `--plan` のコマンド（`npm run qa:game -- ... --gpu hardware`）
を実行する。実写比較はR3 QAのスクショ比較を使う（表示変更はないため
今回は描画比較なし）。

## Opus5への接続依頼（未接続）

`Game.ts` 直接編集はOpus5担当。接続例は
`performance/frameDiagnostics.ts` の `RawFrameClockHook` コメント参照。
要点: 既存 `frameStats.push(nowMs, rawDt * 1000)` と二重記録しない、
局面は `document.hidden` / `finalLoading`、解像度モードは
`resolutionModeFor()`、タブ復帰時は `reset()` か局面明示、
`dispose()` で破棄。接続前は context 省略の従来記録のままで、
raw は「走行中・解像度不明」として集計される（250ms超は残る）。

## 残課題

- 基準機4種×固定シーンの実機再測定と基準値表の記入（最優先）。
- Electron実機でのヒープ上限（`--max-old-space-size` 反映）確認。
- iPhone 11実機での低画質固定シーン確認（fps・タブ再読み込み有無）。
- 自動ベンチ採用 vs 手動最適の基準機比較。
- Opus5による生時刻フック接続と、HUD/定期サンプルへの raw 表示要否判断。
- `benchmark.ts` の `summarizeFrames` は担当外のため未変更。
  採用判定を raw 定義へ寄せるかは統合時に判断（寄せる場合は
  過去の保存結果との比較可能性に注意）。
