# R2 独立計測・再現テスト（Muse 01担当）

本体コードを変えずに、起動から「ローディング最終処理」の正規完了／60秒打ち切りまでを
時系列で計測し、変更前後を同条件で比較するための道具と手順。担当範囲は
`tools/qa/r2/` とこの文書と `tools/test-r2-muse-qa-*.ts` のみ。

## 道具

| ファイル | 役割 |
|---|---|
| `tools/qa/r2/measure.mjs` | ブラウザ計測ランナー。時系列JSONを出す |
| `tools/qa/r2/compare.mjs` | 変更前後の比較／コールド・ウォーム集計 |
| `tools/qa/r2/lib.mjs` | 純粋関数（判定・マスク・同条件チェック・比較・集計） |
| `tools/test-r2-muse-qa-lib.ts` | 合成テスト（実ブラウザ不要） |

既存 `tools/qa/` の再利用: playwright-core の解決順、localStorage 設定プリセット、
account-api スタブ、`tools/qa/serve.mjs`（dist 配信＋`/data/*` 中継。Worker 経由の
取得も中継できる）、`tools/qa/stats.mjs`（フレーム時間の p95/p99・中央値）。
新規依存は足していない。

## 判定の前提（実物で確認済み）

- 最終処理の完了判定は `apps/client/src/game/finalLoading.ts`:
  残作業0 かつ「50ms超かつフレームEMAの2.2倍超の重いフレーム」が1.5秒出ないこと。
  60秒で `timedOut=true` になりダイアログは消えるが読み込みは続く。
  **ダイアログ消失＝完了ではない。**
- 計測ではコンソールの
  「[読み込み] 最終処理が完了しました」／
  「[読み込み] 最終処理は60秒で打ち切りました（残作業N件…）」
  を第一の判定材料にし、取れない場合は `finalLoading` の
  active→inactive 遷移時点の残作業で代替判定する（tracker が null になるのは
  完了か打ち切りのどちらかだけ）。
- 残作業カウンタは `Game.ts` の `finalLoadingWorkRemaining()` の系統別内訳
  （deferred / roads / terrain / buildings / props / env / railway / shops /
  parking / facilities / autoFacilities / poiProps / busStops / buildingSigns /
  rooftopBillboards / largeFacilities / streamQueue）。
  **単位が系統ごとに違う**: railway と pointTiles 系は「実行中/キューあり=1」の
  二値、他はタイル/生成件数、deferred はタスク件数、streamQueue は初回キューの
  残り（`firstStreamDone` 後は対象外として null）。合計は参考値であり、
  合計だけで主因を断定しない。系統別の last / max / lastNonZeroAtMs で見る。
- 取得できない系統は null（未取得）として記録し、0件と混同しない。
- `window.__game` は常時、`window.__shutoko` は `shutoko.debug=1` 時に公開される。
  ただしフックは初期化の早い段階で公開されるため、初回表示の判定には使わない
  （読み込み表示が消えた時点を初回表示とする）。
- 停止は無操作、走行は W キー、ジャンプは `__game.jumpTo(target, free=true)`
  （private だが実行時には呼べる。料金・精算なしの QA 専用移動として結果に明記。
  遠方ジャンプは準備処理を経て移るため、観測時間内に移動が終わらない場合がある）。

## 終了コードと status

タイムアウトを成功扱いしない。

| status | 意味 | 終了コード |
|---|---|---|
| `completed` | 最終処理が正規完了 | 0 |
| `error` | 起動失敗・未処理例外・コンテキスト喪失 | 1 |
| `timeout` | 60秒打ち切り、または観測上限まで未完了 | 2 |
| `incomplete` | 判定材料不足（成功ではない） | 3 |

複数 run では最も悪い status が全体の終了コードになる
（error > timeout > incomplete > completed）。

## 計測手順

前提: playwright-core が解決できること
（環境変数 `QA_PLAYWRIGHT_CORE` → `tools/qa/node_modules/playwright-core` →
通常 import）。ブラウザ本体は `QA_CHROMIUM_PATH` で明示もできる。

```bash
npm ci
npm run build
# ローカルビルド＋本番データ（Worker 経由も中継できる serve.mjs を使う）
node tools/qa/serve.mjs --port 4173 --data-proxy https://shutoko.enoki.xyz/data &
```

基準版（変更前）をコールド/ウォーム各3回:

```bash
node tools/qa/r2/measure.mjs --url http://localhost:4173 \
  --scenario stop --quality low --viewport 848x480 --hour 12 --weather clear \
  --cache cold --runs 3 --swiftshader \
  --server-note local-serve+prod-data-proxy --data-note prod-data \
  --traffic-note offline-preset-serverUrl-empty \
  --out before-cold.json
node tools/qa/r2/measure.mjs --url http://localhost:4173 \
  --scenario stop --quality low --viewport 848x480 --hour 12 --weather clear \
  --cache warm --runs 3 --swiftshader \
  --server-note local-serve+prod-data-proxy --data-note prod-data \
  --traffic-note offline-preset-serverUrl-empty \
  --out before-warm.json
```

走行・ジャンプは `--scenario drive` / `--scenario jump`（`--observe-sec` で観測秒数）。
地点・時刻・天候を変える場合は `--location-note` / `--hour` / `--weather` を
変更前後で揃え、注記も同じにする。

**開始地点の固定**: 新規スポーンは候補地点からランダムに決まる
（`spawnPoints.ts`。今回の実測でも秋葉原付近と五反田付近に分かれた）。
同地点比較では `--spawn x,y,z,h` で account スタブの保存位置として固定すること
（例: `--spawn 808,0,-2159,0` は秋葉原付近の実測位置。y は地表付近の値を使う）。
固定しない場合も、実際の開始地点を `conditions.spawnPos` に記録し、
比較時の同条件チェックで不一致として警告する。

Claude 等の変更が push された後は、同じ条件で再ビルドして同じコマンドで
`after-cold.json` / `after-warm.json` を取り、比較する:

```bash
node tools/qa/r2/compare.mjs before-cold.json after-cold.json
node tools/qa/r2/compare.mjs --aggregate before-cold.json before-warm.json
node tools/qa/r2/compare.mjs --aggregate after-cold.json after-warm.json
```

比較は同条件チェック（シナリオ・画質・時刻・天候・viewport・キャッシュ・地点注記・
サーバー/データ/交通の注記・WebGL レンダラ）を行い、不一致と未記録を警告する。
未記録の条件は「一致」とは言わない。

合成テスト:

```bash
node tools/test-r2-muse-qa-lib.ts
node tools/test-muse-qa-stats.ts
npm run typecheck
npm run build
```

## 記録するもの／しないもの

記録する: 各段階の時刻、1秒間隔サンプル（系統別残作業・heap・renderer.info・
交通台数・自車位置/速度）、console（マスク済み・300字上限）、WebGL/シェーダー
エラー件数、pageerror、Long Tasks、実フレーム（要約と秒別集計。
`--keep-frames` で生配列も）、通信量（要求数・バイト数・秒別バケット・失敗要求）。

記録しない: 認証情報・個人データ。URL はクエリとフラグメントを落とし、
console は token/password/メールアドレス/長い英数字列を伏せる。
`QA_TOKEN` は結果に書かない。

注意: メインスレッドが長時間塞がると1秒間隔サンプル自体が遅れる
（evaluate が返らない）。サンプルには実時刻を付けるので、間隔の空き自体が
「塞がっていた」証拠になる。30秒返らなければサンプル失敗として記録し、
3回連続で計測を打ち切る（成功扱いにしない）。

## 前回測定の前提（引き継ぎ。今回の実測とは別）

- SwiftShader、848×480、低画質、サーバーは広域用道路データと交通1580台。
- 最終処理の60秒打ち切り時に残作業11件、別の回は0件。
- シェーダーエラーは統合後0件。
- タイムアウトの主因は未確定。最終処理は遅延タスク、周辺の各系統、
  初回キューと1.5秒の安定判定に依存する。

## 今回の実測（2026-12-24、基準版 4655007）

条件: ローカルビルド（共通起点 `4655007652bd69f6c709b0a5c34f9c18814a2634`）＋
本番データ中継、SwiftShader、848×480、低画質、12時、晴れ、停止シナリオ、
コールド。交通はオフラインプリセット（serverUrl 空）で、前回の「交通1580台」とは
条件が違う。計測環境は共有CPU（1.5コア割り当て）で、同時並行の他作業により
load average が15〜24程度あった。**実機の値ではなく、環境負荷の影響を強く受ける。**

1回目（読み込み観測上限180秒）: status=`error`（読み込み未完了）。
180秒時点で「仕上げ中… 97%」。段階別（コンソールの読み込みログ）:

| 段階 | 時間 |
|---|---|
| prepare | 2.7秒 |
| networkFetch | 35.7秒 |
| networkBuild | 52.5秒 |
| environment | 1.5秒 |
| roads | 25.0秒 |
| propsRailway | 3.6秒 |
| buildings | 24.3秒 |
| finishing | 観測上限まで未完了 |

- 通信: 57要求、約34.7MB、失敗0。console エラー0、WebGL/シェーダーエラー0、
  pageerror 0。
- Long Tasks: 64件、最大52.8秒、合計約150.5秒（読み込み中のメインスレッド占有）。
- フレーム（読み込み中を含む）: 中央値16.7ms、p95 83.3ms、p99 116.8ms。
- 最終処理には到達しておらず、正規完了時間・残件内訳は**未測定**。

2回目（読み込み観測上限360秒、開始地点は五反田付近）: status=`error`。
段階は networkFetch 20.7秒 / networkBuild 29.5秒 / roads 19.5秒 /
buildings 10.0秒と1回目より速く、98秒時点で「初回描画の準備中… 98%」まで
進んだが、その後メインスレッドが塞がり続け、サンプル取得が30秒×3回
タイムアウトして計測を打ち切った（220秒時点。ゲーム側も
「45秒進捗がありません: 初回描画の準備中…」を警告）。
通信57要求・約33.9MB・失敗0、console/WebGL/pageerror 0、
Long Tasks 53件・最大29.5秒・合計約81.0秒、
フレーム中央値16.7ms・p95 66.7ms・p99 100ms。
最終処理には到達しておらず、正規完了時間・残件内訳は**未測定**。

つまりこの環境では、最終処理以前の読み込み段階（networkFetch / networkBuild /
roads / buildings / 初回描画準備）で詰まった。前回の
「最終処理60秒打ち切り・残11件」とは到達段階が違うため、主因の比較にはならない。
主因は引き続き未確定。次に測る場合は、環境負荷の小さい状態で
`--spawn` 固定＋コールド/ウォーム各3回を取ること。

コールド/ウォーム各3回、走行・ジャンプ、Claude版との比較は**未測定**
（1回あたり3分以上かかり、環境負荷も高いため。条件を揃えた再実行は上記手順で可能）。
計測結果JSONはサイズと環境依存性のためコミットせず、この要約のみを残す。

## 実機目標との区別

- 目標: 低画質スマホ30fps、高画質 GTX 1080・1080p で60fps。
- SwiftShader（ソフトウェア描画）の fps・フレーム時間は実機GPUの判断に使わない。
  結果JSONの `conditions.webglRenderer` と `deviceNote` に実レンダラと
  「実機ではない」旨を必ず残す。
- 検証用の縮小条件（848×480等）を製品設定へ反映しない。
  画質・密度・描画距離・更新頻度・機能・交通量・操作性は維持する。
  タイムアウト延長・非表示化・残件の除外・早すぎる完了扱いはしない。

## 他担当への依頼

- 本体変更は必須ではない。ただし最終処理の結果（timedOut かどうか、残件の
  系統別内訳）を QA から読める公開口があると、コンソール文言依存をなくせる。
  現状は完了時に tracker が null 化され、残件内訳は打ち切りログの合計件数しか
  残らない。公開口を作る場合は、完了/打ち切りの別と系統別内訳を
  最終処理終了後も読める形が望ましい（計測精度の話であり、製品挙動の変更ではない）。
- 読み込み段階の内訳（networkFetch / networkBuild / roads / buildings 等）は
  コンソールログで取れている。段階ごとの主因調査は各担当の範囲。
