# Muse 17: Electron / Capacitor ネイティブ性能

Windows 版 Electron と Android・iOS 版 Capacitor における、ネイティブ環境としての
性能最大化と安定動作の調査・実装記録。編集範囲は `apps/client/electron/`、
`apps/client/capacitor.config.ts`、`apps/client/src/native/`（新規）、
`tools/test-r2-native-*.ts`、本書のみ。Game.ts / memoryGuard.ts / quality.ts /
world / vehicles / Vite / Docker / package.json / ロックファイルは未編集。
新しい依存関係は追加していない。

## 結論: 現行ヒープ設定は 4096MB 超が無効だった

使用中 Electron は **45.6.1**（Chromium 156.0.8078.129 / V8 15.6 / Node 24 系）。
Electron は V8 ポインタ圧縮が有効で、1 アイソレートの JS ヒープは約 4GB の
「ケージ」に閉じ込められる。`--max-old-space-size` を 4096 より大きくしても
実効上限は上がらない（ビルド時決定で、実行時フラグでは変えられない）。

従来設定（RAM の 35%、4096MB 超のときだけ指定、最大 8192MB）の問題:

- 16GB 機では 5734MB、32GB 機では 8192MB を指定していたが、実効上限は
  ケージで頭打ち。指定値どおり使えるという誤解を生む
- 8GB 以下では未指定で既定任せ。既定のレンダラー上限は端末メモリで
  スケールするが、明示しないと画質・常駐量の予算と対応付けられない
- メインプロセスのヒープ上限には `js-flags` が効かない（下記実測）

### 実測（Electron 45.6.1、Linux x64、搭載 8GB の VM、Xvfb）

`app.commandLine.appendSwitch('js-flags', '--max-old-space-size=N')` を
変えてレンダラーの `performance.memory.jsHeapSizeLimit` を読んだ値:

| 指定 N | レンダラー上限 | メイン上限 |
|---|---|---|
| 未指定 | 3586MB | 4095MB |
| 2816 | 2995MB | 4095MB |
| 4096 | 3586MB | 4095MB |
| 5734 | 3586MB | 4095MB |
| 8192 | 3586MB | 4095MB |

読み取り: 小さくする方向は効く（2816 指定で上限も下がる）。4096 以上は
この端末では 3586MB で頭打ち（ケージ約4GBに加え、端末メモリによる
スケーリングも掛かる）。16GB 以上の Windows 実機では上限がもう少し
高く出るはずだが、4096 指定と 8192 指定で差は出ない。
Windows 実機での確認手順は後述（未検証）。

### 新プロファイル（搭載 RAM 別、nativeProfile.cjs / src/native/profile.ts）

| 搭載 RAM | old-space 上限 | 外部メモリ目安 | キャッシュ上限 | Worker 目安 |
|---|---|---|---|---|
| 4GB | 1536MB | 768MB | 256MB | 2 |
| 6GB | 2560MB | 1024MB | 384MB | 4 |
| 8GB | 3328MB | 1536MB | 512MB | 4 |
| 12GB | 3840MB | 2560MB | 768MB | 8 |
| 16GB | 4096MB | 4096MB | 1024MB | 8 |
| 32GB | 4096MB | 8192MB | 2048MB | 8 |
| 64GB+ | 4096MB | 12288MB | 4096MB | 8 |

考え方: JS ヒープはケージ上限までを明示し、低 RAM 機ではシステム圧迫で
落ちる前に memoryGuard の段階的劣化が効くよう下げる。余った RAM は
ヒープではなく次で使う。

- **ArrayBuffer / TypedArray / WASM メモリ**: JS ヒープ外（外部メモリ）で
  ケージの制約を受けない。ただし無制限ではなく、プロセス全体の
  コミット量と GPU メモリが実上限。外部メモリを ArrayBuffer で包む
  ネイティブモジュールはサンドボックスドポインタでクラッシュするため不可
- **Web Worker**: 別アイソレート＝別ケージ。地図解析等を分ければ
  レンダラー本体のケージを圧迫しない。ただし同一レンダラープロセスの
  物理メモリは共有する
- **utilityProcess**: 別プロセス＝別ケージ。OOM は exit イベントで
  検出できアプリは落ちない。重い CPU 処理はこちら
- **worker_threads（メイン内）**: 同一プロセスでケージを共有し、
  枯渇するとプロセスごと abort する。大きな処理には使わない

## Electron 実装内容

- `electron/nativeProfile.cjs`: プロファイル・GPU 状態分類・圧迫判定・
  キャッシュキー検証・Range 解釈・送信元検証・ウィンドウ位置正規化（純粋ロジック）
- `electron/main.cjs`:
  - プロファイルの `js-flags` を ready 前に常時指定
  - `webPreferences` 明示: `contextIsolation: true` / `nodeIntegration: false` /
    `sandbox: true` / `webSecurity: true` / preload 指定 / spellcheck 無効
  - 二重起動防止（single instance lock）、ウィンドウ位置・サイズの保存と復元
    （画面外なら位置だけ捨てる）、`ready-to-show` まで非表示で白フラッシュ回避
  - 外部遷移・新規ウィンドウの遮断（外部 https は既定ブラウザへ）、
    権限要求は既定拒否
  - レンダラー異常終了（OOM/クラッシュ）の検出と指数バックオフ再読み込み
    （5分で3回を超えたらループ防止で停止）、GPU 等の子プロセス異常の記録と通知、
    unresponsive の記録
  - メモリ圧迫の変化（空き RAM 比率、15秒間隔）とサスペンド/復帰・
    ロック/アンロックをレンダラーへイベント通知
  - `app://` 配信をストリーミング化し **Range（部分読み込み）対応**、
    ETag/304、データ・素材の長期キャッシュ、HTML のみ再検証。
    巨大バイナリを全量メモリに載せず、必要な範囲だけ取得できる。
    パス境界判定も `dist` 接頭辞一致から区切り込み判定へ厳密化
  - GPU 起動フラグは追加していない。ハードウェアアクセラレーションは
    既定有効のまま、状態を計測してソフトウェア描画への移行を検出・警告する
- `electron/preload.cjs`: `window.shutokoNative` として安全な API だけ公開
  （getInfo / getMemory / onEvent / cache / utility）。Node は漏れない
  （実測で `window.require` は undefined）
- `electron/cacheStore.cjs`: `userData/native-cache` 配下だけの
  ネイティブキャッシュ。キー検証（`..`・絶対パス・許可外拡張子を拒否）、
  8MB チャンクの部分読み書き、原子的置換、総容量上限で古い順に整理
- `electron/utilityWorker.cjs`: utilityProcess でキャッシュファイルの
  SHA-256 と gzip 展開を実行。入出力はファイル経由で巨大 IPC コピーを避け、
  戻り値はハッシュ・バイト数だけ。展開後サイズ上限あり
- IPC は送信元フレーム（`app://game/` か開発サーバー）と送信元
  webContents の両方を検証。入力値もメイン側で再検証する

計測できるもの（`getMemory()`）: プロセス種別ごとのワーキングセット
（Browser=メイン / Tab=レンダラー / GPU / Utility）、メインの
rss・heap・external・arrayBuffers・heap_size_limit、空き RAM、圧迫レベル。
レンダラー自身のヒープは `performance.memory`（src/native の jsHeapInfo）。

### 高リフレッシュレート（144FPS）とフレームペーシング

Chromium の rAF はディスプレイのリフレッシュレートに同期するため、
144Hz 画面では追加フラグなしで 144FPS まで出る。ボトルネックは
描画側で、統合時に次を確認すること。

- quality.ts の `targetFps`（動的解像度の目標）が 60 固定だと、
  144Hz でも解像度制御が 60 前提になる。表示 Hz に合わせるのが統合課題
- `getInfo().displays[].displayFrequency` と src/native の
  `estimateRefreshRateHz()`（rAF 間隔の中央値）で実測 Hz を判定できる
- VSync 無効化フラグ（`--disable-gpu-vsync` 等）はティアリングと
  発熱の割に得が薄いため入れていない
- フルスクリーン・DPI スケーリングは Chromium 既定で処理される。
  リサイズ負荷はレンダラー側の再確保が主因で、メイン側の対策はない
- バックグラウンド復帰時の描画異常は resume イベントと
  WebGL コンテキストガード（src/native/lifecycle.ts）で受ける

### 起動・マップ読み込み高速化

- ウィンドウ位置復元・ready-to-show・spellcheck 無効・二重起動防止
- app:// の長期キャッシュ + Range で、再起動時の再読み込みと
  巨大ファイルの部分取得を速くする
- ネイティブキャッシュに地図タイルを置けば、次回起動はネットワーク
  なしで部分読み込みできる（統合側でキャッシュキー設計が必要）
- 配布パッケージ: electron-builder の asar は既定有効。package.json は
  編集範囲外のため未変更。容量削減が必要なら `files` の dist 内
  データ選別が本丸で、別担当のデータ分割と合わせて検討する

## Capacitor 実装内容

Android・iOS ネイティブプロジェクトはリポジトリに存在しない
（Android は `cap add android` 生成物に patch-android.mjs を当てる運用、
iOS は未生成）。生成物の大量コミットはせず、設定・アダプター・手順を用意した。

- `capacitor.config.ts`: 背景色、Android の WebView デバッグ無効明示・
  混在コンテンツ不許可・ログ無効、iOS の contentInset never
  （Safe Area は CSS env 側）・リンクプレビュー無効・ログ無効。
  型チェック済み。**注意**: `allowMixedContent: false` は実機未検証。
  ws:// は cleartext 許可側だが、https オリジンからの http サブリソースが
  必要な箇所があれば実機で読めなくなる。その場合はここを戻す
- `src/native/`: 環境判定（electron / capacitor-android / capacitor-ios /
  browser）、搭載メモリとプロファイル、JS ヒープ、モバイルブリッジ JSON の
  検証パーサ、発熱段階、リフレッシュレート推定、ライフサイクル購読
  （visibility / pagehide / freeze / resume / Android trimMemory イベント /
  Electron イベント）、WebGL コンテキスト喪失ガード。ブラウザでも例外なく
  null フォールバックで動く。端末固有 ID 等は扱わない

### Android の制約とネイティブ側手順

- WebView レンダラは別プロセスで、メモリ上限は端末・WebView 版依存。
  `android:largeHeap` はアプリプロセス用でレンダラには効かない（既存判断どおり）
- 既存対応: onRenderProcessGone / onTrimMemory からの省メモリ復帰
  （patch-android.mjs + androidRecovery.ts）。前景逼迫では
  `shutoko:trimMemory` イベントが飛び、src/native が圧迫イベントに寄せる
- 追加で入れるとよいもの（patch-android.mjs は編集範囲外のため手順のみ。
  MainActivity へ注入する想定）:
  - `window.ShutokoNativeMemory.getMemoryInfoJson()` を JavascriptInterface で公開。
    `ActivityManager.getMemoryInfo()` の totalMem / availMem / lowMemory、
    `PowerManager.getCurrentThermalStatus()`（API 29+）を
    nominal/fair/serious/critical へ写像、Display の refreshRate を返す
  - `WebView.setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, true)` で
    バックグラウンドでもレンダラを落とされにくくする（メモリ圧迫時は逆効果にも
    なりうるため実機で A/B すること）
  - ハードウェアアクセラレーションは既定有効。`android:hardwareAccelerated`
    を false にしない。高リフレッシュレートは端末設定と WebView の rAF 同期に
    従うため、アプリ側で 60Hz に固定しないことが要点
  - ネイティブファイルキャッシュは `getCacheDir()` 配下に置き、
    Web 側からは Capacitor の Filesystem プラグインか上記ブリッジ経由で
    部分読み込みする。新規依存を入れる場合は下記参照

### iOS の制約とネイティブ側手順

- WKWebView の WebContent プロセスには厳しいメモリ上限があり、超過すると
  プロセスが終了してページが再読み込みされる。JS 側では検出できないため、
  再起動時に省メモリ判定で受けるのが基本（Android のチェックポイント方式を流用）
- `npx cap add ios` で生成後、AppDelegate / ViewController へ:
  - `webViewWebContentProcessDidTerminate` で再読み込みし、
    次回省メモリ起動のフラグを UserDefaults に残す
  - `didReceiveMemoryWarning` でキャッシュ解放を Web 側へ通知
    （`evaluateJavaScript` で CustomEvent を投げる）
  - `ShutokoNativeMemory` 相当を WKScriptMessageHandler か
    `WKUserScript` の注入で用意。`ProcessInfo.processInfo.physicalMemory`、
    `os_proc_available_memory()`（iOS 13+）、`thermalState` を返す
  - ProMotion（120Hz）は WKWebView の rAF が追従する。Info.plist の
    `CADisableMinimumFrameDurationOnPhone` を true にしないと 60Hz に
    制限される場合があるため、生成後に確認する
  - Safe Area は contentInset never + CSS env(safe-area-inset-*) で扱う

### 新規依存関係の提案（今回は未導入）

現時点で必須の新規依存はない。必要になった場合の候補:

- `@capacitor/filesystem`: モバイルのネイティブキャッシュ部分読み込み用。
  導入時は `npm install @capacitor/filesystem@^9`（既存 Capacitor 9 系に合わせる）
  の上、package.json / ロックファイル更新と `cap sync` が必要。
  ただし Cache API / OPFS で足りる可能性を先に検証すること
- `@capacitor/device`: 端末情報取得用だが、メモリ実値は取れないため
  上記自前ブリッジの方が正確。導入は推奨しない

## ブラウザ版との差異

| 項目 | ブラウザ | Electron | Capacitor |
|---|---|---|---|
| JS ヒープ上限 | 約4GBケージ（変更不可） | プロファイルで明示（下げる方向のみ実効） | WebView 依存（変更不可） |
| 搭載 RAM 実値 | deviceMemory（8GB頭打ち） | 実値が取れる | ブリッジ注入で実値 |
| プロセス別計測 | 不可 | getAppMetrics で可 | 不可（ブリッジで概算） |
| ネイティブキャッシュ | Cache API / OPFS | userData 配下・部分読み書き | cacheDir（手順のみ） |
| クラッシュ復旧 | 再読み込みのみ | 検出して自動再読み込み | Android 既存対応 / iOS 手順のみ |
| 圧迫通知 | なし | 空きRAM監視で通知 | trimMemory / メモリ警告 |

## 統合方法（他担当への引き継ぎ）

1. 起動時に `getNativeEnvironment()`（src/native）を1回呼び、
   `totalMemoryBytes` と `profile` を常駐量判定へ渡す。
   特に memoryGuard の xlarge 条件「ヒープ上限 6GB 以上」は
   ポインタ圧縮ケージのため**どの環境でも到達不能**。搭載 RAM 実値
   （Electron は getInfo、モバイルはブリッジ）での判定へ置き換えること
2. `onNativeLifecycle()` で圧迫・hidden・resume を受け、
   キャッシュ解放や一時停止に使う。WebGL キャンバスには
   `attachWebGLContextGuard()` を付ける
3. 地図データのネイティブキャッシュは `window.shutokoNative.cache` の
   キー設計（例: `road/<tile>.bin`）をストレージ担当と決めてから使う。
   書き込みは 8MB チャンク、読み込みは Range 相当の部分読み込み
4. 動的解像度の目標 fps を表示 Hz（displayFrequency / 推定 Hz）に
   合わせると高リフレッシュレート機で 144FPS を狙える
5. ソフトウェア描画検出（getInfo の gpu.featureStatus.softwareWebgl）時は
   画質を落とすか警告表示に使う。GPU フラグ追加で直そうとしないこと

## 検証結果

実施済み:

- `node tools/test-r2-native-profile.ts`: RAM 4/8/16/32/64GB の
  プロファイル、cjs/ts 一致、GPU 分類、圧迫判定、キー検証、Range、
  送信元検証、ウィンドウ位置、モバイル JSON、Hz 推定 — 全て合格
- `node tools/test-r2-native-cache.ts`: チャンク部分読み書き、境界拒否、
  容量整理、utility のハッシュ/gzip/不正キー拒否 — 全て合格
- 型チェック: src/native + テスト2件（tsc strict）、capacitor.config.ts
  （@capacitor/cli 9.1.0 の型）— 合格
- Electron 45.6.1 実物（Linux/Xvfb、8GB VM）: ヒープ上限の実測表、
  実装 main/preload の起動、ブリッジ公開と Node 非漏洩、getInfo/getMemory、
  キャッシュ読み書き、utility ハッシュ、app:// Range 206、
  ソフトウェア描画警告の発火 — 確認済み

未検証（実機・実環境が必要）:

- Windows 実機（統合 GPU / 独立 GPU / GPU 使用不可）での GPU 状態、
  144FPS、フルスクリーン、DPI スケーリング、サスペンド復帰
- 搭載 RAM 16/32/64GB 実機でのレンダラー上限実値（VM は 8GB のみ）
- Android 実機: allowMixedContent false の影響、高リフレッシュレート、
  発熱スロットリング、WebGL コンテキスト喪失からの復旧
- iOS 実機全般（プロジェクト未生成。WKWebView 上限、ProMotion、
  WebContent 終了検出）
- 長時間プレイのメモリリーク（計測 API は用意したが soak テスト未実施）
- ウィンドウ再作成・アプリ再起動時の位置復元（ロジックは単体検証済み）

### 実機テスト手順

Windows:
1. `npm run electron:build` でビルドし、起動ログの
   `[shutoko-native] profile=... heapOldSpace=...` を確認
2. DevTools コンソールで `performance.memory.jsHeapSizeLimit` と
   `await window.shutokoNative.getInfo()` / `getMemory()` を確認。
   4096 指定と従来 8192 指定で上限が変わらないことを見る
3. 高画質で走行し、プロセス別メモリ（Tab / GPU）と fps を記録。
   144Hz 画面では rAF 間隔が約 6.9ms になるか確認
4. スリープ→復帰、最小化→復帰、フルスクリーン切替で描画異常がないか確認

Android:
1. `npm run android:sync` 後、実機で起動し地図・ログイン・WebSocket 接続を確認
   （allowMixedContent の影響確認）
2. 低画質で 30FPS、長時間走行で発熱時の劣化と落ちないことを確認
3. 他アプリでメモリを圧迫し、省メモリ復帰が働くことを確認

iOS:
1. `npx cap add ios` 後、上記手順の注入を行い、低画質 30FPS と
   Safe Area、回転、バックグラウンド復帰を確認

## 残課題

- memoryGuard の到達不能条件（ヒープ 6GB）の置き換えは統合担当
- patch-android.mjs へのメモリブリッジ注入は編集範囲外のため未実施
- iOS プロジェクト生成と注入は未実施
- ネイティブキャッシュのキー設計と地図データ連携はストレージ担当と調整
- 長時間 soak でのリーク計測（getMemory の定期記録）未実施
