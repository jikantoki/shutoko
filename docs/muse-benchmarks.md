# muse-benchmarks（性能測定手順と実測）

統合 QA（Muse⑤）の性能測定手順と実測記録。架空の数値は書かない。
取得できなかったものは「未測定」と明記する。

## 測定手順

前提: Node.js 22.18 以上、playwright-core と Chromium が用意できること。

```bash
# 1. 依存とビルド（root 環境で npm の chown に失敗する場合は --no-bin-links）
npm install --ignore-scripts --no-bin-links
npm run build

# 2. 既存テスト一括実行
node tools/qa/run-existing-tests.mjs --json result-tests.json

# 3. 配信（ローカルビルド＋本番データ。データ同梱環境では --data-proxy 不要）
node tools/qa/serve.mjs --port 4173 --data-proxy https://shutoko.enoki.xyz/data &

# 4. ブラウザ QA（画質・時刻・天候・走行時間を変えて繰り返す）
QA_PLAYWRIGHT_CORE=<playwright-core のパス> \
  node tools/qa/browser-qa.mjs --url http://localhost:4173 \
  --quality low --hour 12 --weather clear --drive-sec 15 \
  --out result-low-day.json --screenshot low-day.png
```

シナリオの回し方:

- 画質: `--quality low|mid|high|ultra`
- 時刻: `--hour 12`（昼）/ `17.5`（夕）/ `22`（夜）。オフライン時刻固定。
- 天候: `--weather clear|cloudy|rain`（雨・曇りはデバッグフック差し替え。
  結果 JSON の notes に明記される）
- 走行: `--drive-sec` の間 W キーを押し続ける。高速走行・長時間は
  `--drive-sec 120 --long-sec 600` のように伸ばす。
- 地域連続読み込み・タイル移動メモリ: 走行前後の `rendererInfo`
  （geometries / textures / heapUsedFirst / heapUsedLast）と比較する。
- 都心/一般道/高速/湾岸/トンネルの切り替えは、スポーン地点が
  ランダムなため現状は走行結果の位置（drive.from/to）で記録するに留まる。
  地点固定が要る場合は地図ジャンプの自動化が今後の課題。

取得できる数値（結果 JSON）:

- `loadMs` 読み込み完了までの時間
- `frames` 平均fps / 1% Low / フレーム時間 中央値・95%・99%点・最大 /
  長時間フレーム件数（50/100/250ms 超）。250ms 超は fps 集計から除外し
  件数だけ残す（benchmark.ts / frameStats.ts と同じ基準）
- `rendererInfo` draw calls / 三角形 / ジオメトリ / テクスチャ（中央値）、
  JS ヒープ（最初/最後/中央値）、最高速度
- `heap` used / total / limit（performance.memory がある環境のみ）
- `webglRenderer` 実レンダラ名。**SwiftShader の場合は実機 GPU の
  fps 判断に使わないこと**
- GPU メモリ実量は WebGL から取得できないため未測定
  （ジオメトリ/テクスチャ数とヒープで代替する）

## 実測（2026-12-24、起点 ee02a93c・統合前）

測定環境: Linux VM（4 vCPU / RAM 8GB）、Node v24.22.1、
Chromium headless shell、WebGL = ANGLE SwiftShader（ソフトウェア描画）、
1280×720、データは本番から中継取得。

| 項目 | 低画質・昼12時 | 備考 |
|---|---|---|
| 読み込み完了 | 約49.8秒 | データ中継＋SwiftShader。実機値ではない |
| 平均fps / 1% Low | 未測定 | 全フレーム 250ms 超で集計対象なし |
| フレーム時間 中央値/95/99 | 未測定 | 同上 |
| draw calls（中央値） | 272 | renderer.info |
| 三角形（中央値） | 約995,691 | 同上 |
| ジオメトリ / テクスチャ | 約210 / 52 | 同上 |
| JS ヒープ使用 | 約703MB | performance.memory |
| コンテキスト喪失 | なし | |
| シェーダーエラー | 2件（Props、P1） | 統合ブランチで修正済み |
| スクリーンショット | 真っ黒でない（輝度平均82・標準偏差63） | |

型チェック・ビルド・テストの所要（同環境）:

- クライアント型チェック約21秒、サーバー型チェック約4.5秒、ビルド約10秒
- 既存テスト 64 件一括で約43〜97秒（並行負荷で変動）

## 実測（統合後 road/city/street + Props修正、低画質・昼・960×540）

同環境。読み込み完了約66.9秒、draw calls 中央値約400、
三角形約130万、ジオメトリ268、テクスチャ約66、JS ヒープ約894MB、
シェーダーエラー0・コンソールエラー0・未処理例外0・真っ黒でない。
起点比で描画量は増えている（スポーン地点がランダムで条件が揃わないため
単純比較はできない）。fps は全フレーム 250ms 超で未測定（SwiftShader）。

## 未測定

- 実機 GPU の fps 全般（低=スマホ30fps、高=GTX1080 1080p60fps、最高）
- 標準/高/最高画質、夕方/夜間/雨天、湾岸/トンネル、高速走行、長時間走行
- 地域読み込み時の負荷とタイル移動前後のメモリ変化（完走できず）
- GPU メモリ実量（WebGL から取得不可）
- 統合前後の同地点・同条件比較（スポーンがランダムで条件が揃わない）。
  ハーネスは用意済みなので、  実機または GPU のある環境で上記手順を回して本書へ追記すること。
  本 VM では読み込み約50秒・フレーム 250ms 超・スクリーンショット
  タイムアウト・OOM が起き、安定した比較測定はできなかった。
