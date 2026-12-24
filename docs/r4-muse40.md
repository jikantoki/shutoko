# 永続キャッシュと巨大読込防止（Muse40 / feature/r4-muse40-map-cache）

共通基準 `96875de` からの変更。担当は `storage/`・
`world/dataCache.ts`・`networkTilesClient.ts`・`world/terrainData.ts`
の取得側（地形の取得箇所 `world/Terrain.ts` は最小限の接続のみ）。
オフラインWorkerは Muse46、配信側は B1、Game.ts は Opus5 の担当で
触っていない。

## 目的と現コードの再確認結果

監査時点の仮説を現コードで確かめた結果:

- R2 の OPFS / IndexedDB 地図キャッシュ基盤（`storage/mapCache.ts`、
  世代管理・manifest差分・LRU・破損復旧）は**未接続**のままだった。
  `storage/adapter.ts` を使うのはテストだけで、道路タイル・地形タイル・
  JSON はすべて素の `fetch` だった。
- 道路は manifest 欠落・破損で `null` を返し、Game.ts が従来形式
  `network.bin` 全域（一都三県で約77MB級、docs/development.md L1）へ
  フォールバックしていた。地形も manifest 欠落・破損・粗グリッド失敗で
  `heightmap.bin`（一都三県約110MB）→ `heightmap.json`（約146MB）へ
  落ちていた。これが L9 の「データ配置ミスで静かに全域一括→OOM」。
- Workbox runtimeCaching は `/data/` 全体を StaleWhileRevalidate で
  掴んでいる（vite.config.ts）。永続キャッシュを接続すると .bin は
  SW の Cache Storage と OPFS/IDB の二重保持になる。

## 実装

### 巨大読込ガード（L9・必須）

新規 `storage/fetchGuard.ts` が取得側の共通ガード:

- `probeManifest`: manifest の取得結果を正常／欠落(404)／破損／
  旧版・未対応版／一時的通信失敗に分類。一時的失敗（通信断・5xx）
  だけ最大2回再試行し、欠落・破損は再試行しない。manifest は
  `cache:'no-store'` で毎回取り直し、ETag を世代判定に使う。
  manifest 自体にも 4MiB の上限がある。
- `assertLegacyFallbackAllowed`: フォールバック先の大きさを
  HEAD → Range の順で本文を読まずに確かめる。閾値以下と確認できた
  ときだけ従来方式を許し、**閾値超え・容量不明では巨大取得へ落ちず
  `DataLoadGuardError`（軽量な日本語の失敗文）で止める**。
  閾値は道路 `network.bin` 32MiB（23区約19.6MBを許す）、地形
  `heightmap.bin` 24MiB（23区約11.9MBを許す）で、既存小規模データの
  互換性は残る。地形は従来形式自体が無い場合だけ平坦継続する。
- `readBodyGuarded` / `fetchBytesGuarded`: Content-Length の事前判定と
  受信中の上限判定で打ち切る上限つきストリーム読み。4MiBごとに
  イベントループへ譲るので、大きなファイルの初回要求でも固まらない。
  `mapCache.ts` のネットワーク取得と `world/dataCache.ts` の JSON
  取得（上限64MiB、landuse.json 約35MB級まで許す）もこれを使う。
  巨大JSONは解析前に打ち切って null＋失敗理由
  （`lastJsonLoadFailure(url)`）を残す。失敗はキャッシュに残らない
  ので次回呼び出しが再試行になる。

接続箇所:

- `networkTilesClient.ts`: `loadTileNetwork` / `loadCoarseNetwork` が
  manifest 分類→フォールバック判定を行う。粗グラフが取れず全域が
  60万エッジ超の場合も全域取得へ落ちずエラーにする。Game.ts 経由では
  例外が PlayPage の既存の失敗表示＋省メモリ再読み込みボタンに乗る
  （Game.ts 無変更）。
- `world/Terrain.ts`（最小接続）: manifest 分類→フォールバック判定、
  従来形式は上限つき取得（上限超過時は heightmap.json へも落ちない）、
  粗グリッド・詳細タイルは永続キャッシュ経由。ガード例外は
  `Terrain.load` の従来形式フォールバックに飲まれず、そのまま
  失敗表示へ伝わる。詳細タイルの個別失敗は従来どおり粗グリッドで
  続け、10秒後に再試行する。
- `world/terrainData.ts`: manifest 検証（版・寸法・タイル上限）を
  純粋関数として追加。巨大な詳細タイル寸法は取得前に弾く。

### 永続キャッシュの二重化整理（推奨）

どちらを正とするか（`storage/mapCachePolicy.ts` に明記）:

| 種類 | 正 | 世代・容量・追放 |
|---|---|---|
| 道路タイル・粗グラフ・地形タイル・粗グリッド（.bin） | OPFS / IndexedDB（MapDataCache） | 世代＝manifest ETag（無ければ指紋）。旧世代は返さない。容量は estimate 空きの50%かつ最大768MiB、超過分は LRU 追放。manifest bytes でサイズ検証、復号失敗時は破棄して取り直す |
| manifest | 保存しない | 毎回 no-store で取得し世代判定の正にする（道路0.19MiB・地形0.4KB） |
| JSON（点データ・鉄道・境界等） | HTTP キャッシュ／Service Worker | OPFS へ入れない。dataCache はメモリ内共有＋64MiB上限のみ |

残る二重保持: SW runtimeCaching が `/data/` を掴む間、.bin は
SW と OPFS/IDB の両方に残りうる（初期分18.08MiBなら保存は最大で
約2倍）。fetch 側は no-store を付けるが SW が優先される。
**SW 側の `/data/` 対象を .bin 以外へ絞る（または外す）のは
Muse46／B1 の範囲**で、統合時に解消すると二重保持が消える。
それまでは世代判定は manifest ETag が正で、SW が古いタイルを
返してもサイズ検証と復号検証で弾いて取り直す。

診断・掃除の口（初期化・dispose 不要の単一実体）:

```ts
import { clearMapCache, mapCacheStats } from './storage/mapCachePolicy.ts'
const stats = await mapCacheStats() // backend・件数・バイト・予算・命中/転送量
await clearMapCache()               // 地図キャッシュのみ消す（セーブは消えない）
```

未接続の接続例（/view の失敗表示。ViewPage.vue は担当外のため未実施）:

```ts
// 呼び出し位置: ViewPage.vue onMounted の manifest 取得〜粗グラフ取得
// 引数・戻り値は従来どおり。ガード時は DataLoadGuardError が飛ぶので
// 受けて status に出す（全域フォールバックはしない）
try {
  const manifest = await fetchTilesManifest(DATA)
  const coarse = shouldUseCoarseForView(manifest, override)
    ? await loadCoarseNetwork(DATA, manifest)
    : null
  // ...従来どおり
} catch (e) {
  status.value = e instanceof Error ? e.message : '道路データを読み込めませんでした'
  return
}
```

## 実測・算定（判定項目1: 初期DL量）

再現: `node tools/measure-r4-muse40-initial-download.mjs`
（実データ manifest の bytes 合計。sparse checkout では git show で読む。
圧縮前の値で、配信の Brotli/gzip で実転送はこれ以下）

一都三県（metro-expanded、道路1,799,929エッジ・タイル2,147枚）、
原点中心。道路常駐半径3,500m・地形詳細半径4,500mは画質によらない
ため、担当範囲（道路＋地形）は全画質で同値:

| 画質 | 初回表示まで（道路＋地形） | リクエスト数 | 正規完了まで | 10分走行（合成ルート） |
|---|---|---|---|---|
| 低（スマホ） | 18.08 MiB | 28 | 未測定（下記） | 21.10 MiB / 54件 |
| 中（内蔵GPU） | 18.08 MiB | 28 | 未測定（下記） | 21.10 MiB / 54件 |
| 高（GTX1080・1080p） | 18.08 MiB | 28 | 未測定（下記） | 21.10 MiB / 54件 |
| 最高（上限検証） | 18.08 MiB | 28 | 未測定（下記） | 21.10 MiB / 54件 |

内訳: 道路manifest 0.19MiB＋粗グラフ11.08MiB＋近傍タイル16枚
1.61MiB、地形manifest 0.4KB＋粗グリッド3.28MiB＋詳細タイル8枚
1.92MiB。10分走行は原点から東へ60km/h×10分＝10km直進の合成
ルートで必要タイルの和集合（道路36枚3.20MiB・地形14枚3.36MiB）。
道路全タイル＋粗グラフの合計は96.60MiBで、全域常駐にはならない。

**上限値として**: 担当範囲の初期DLは **20MiB・30リクエスト**、
10分走行は **24MiB・60リクエスト**を上限目安とする（実算定に
余裕を付けた値。超えたら常駐半径か粗グラフの肥大を疑う）。

未測定の理由: 「正規完了まで」（遅延タスク含む全系統）と画質差分は、
建物・点データ・水面等の manifest に bytes が無く、実ブラウザでの
転送実測もこの環境ではできないため空欄。既知の参考値として、
点データ初期取得は約4.5MB（2026-12-24実測、docs/development.md）、
landuse.json 約35.1MB・rail.json 約10.0MBは初回表示後の遅延
読み込み（同 L3）。実画面・実機での初回表示までの転送量と
リクエスト数は統合後の QA（tools/qa）で測ること。

再訪時（合成試験、`tools/test-r4-muse40-map-cache.ts`）:
初期タイル相当16枚・約1.4MBで初回78.8〜189.8ms／1,433,600B →
再訪3.2〜14.5ms／**0B**（2回測定）。実データでは再訪時の担当範囲
転送は manifest 分（約0.19MiB）だけになる想定だが、実ブラウザ
OPFS 読み出し時間は未測定。

## 実測（判定項目2: イベントループ）

合成試験（64MiBを64KiBチャンクで流す上限つきストリーム読み、
2回測定）: 303ms・イベントループ最大遅延47ms／705ms・同35ms。
どちらも100ms未満で、大きなファイルの初回要求で画面が秒級
止まることはない。受信上限超過時は上限＋1チャンク程度で
打ち切ることも確認した（1MiB上限で送信1,114,112Bで停止）。
サーバー側の同期読み込み＋同期圧縮（L9後半）は配信担当 B1 の範囲で
未実施。復号（decodeNetwork）の同期コストは従来どおりで、
粗グラフ11.08MiB分の復号時間は実機未測定。

## 前後差

| 項目 | 変更前 | 変更後 |
|---|---|---|
| manifest欠落・破損時 | 全域 network.bin（約77MB級）／heightmap（約110〜146MB）へ静かにフォールバック | 大きさを確認し、閾値以下（23区級）だけ従来方式。超え・不明は取得せず軽量エラー表示＋再読み込み |
| 一時的通信失敗 | 即フォールバック／失敗 | manifest は最大2回再試行してから判定 |
| タイル・粗グラフ取得 | 毎回 fetch（HTTP/SW任せ） | OPFS/IDB 永続キャッシュ＋世代（manifest ETag）＋サイズ検証＋容量上限768MiB・LRU追放 |
| 再訪転送（担当範囲） | HTTP/SW の状態依存 | manifest 約0.19MiBのみ（合成試験でタイル転送0を確認） |
| 巨大JSON | 全量取得＋解析 | 64MiB上限で解析前に打ち切り、失敗理由を保持 |
| 表示・描画 | — | 変更なし（描画比較は対象外。フレーム時間・1% LOW・描画命令・三角形・ヒープ・解像度倍率・劣化段階は未測定＝描画経路に触れていないため） |

## 検証

- `node tools/test-r4-muse40-map-cache.ts`: 25項目通過
  （manifest分類・再試行、フォールバック判定、ストリーム上限と
  イベントループ、dataCache上限、永続キャッシュの世代・予算・
  追放・再訪、loadTileNetwork配線、地形manifest検証）
- 既存回帰: `test-r2-storage-cache.ts` 全通過、
  `test-data-cache.ts` 通過、`test-r2-muse-stream-queues.ts` 全通過、
  `test-terrain-tiles.ts` 通過（実データ分は sparse のため skip）
- 型検査: クライアント `vue-tsc -p tsconfig.json` 通過
- 実写比較: 表示変更が無いため対象外。生成コマンドの追加も無い
  （計測スクリプトのみ追加）

## 残課題・統合時の注意

- SW runtimeCaching の `/data/` 対象を .bin 以外へ絞る／外す
  （Muse46・B1）。解消までは .bin の二重保持が残る。
- /view（ViewPage.vue）のガード例外の失敗表示接続（上記接続例）。
  現状は巨大取得へ落ちない代わりに未処理例外になる。
- 実ブラウザ・実機での OPFS/IDB 読み出し、再訪時の起動時間、
  Safari/WebView、多重タブ、正規完了までの転送量は未測定。
- サーバー静的配信の同期読み込み＋同期圧縮（L9後半）は B1。
- オフラインWorkerの network.bin 全域取得（L8）は Muse46。
  Worker 経由の取得にはこのガードは効いていない。
- 点データ・水面・建物等の manifest 欠落時フォールバック
  （全域JSON疑似タイル等）は担当外のため未ガード。dataCache 経由の
  JSON だけ64MiB上限が効く。
