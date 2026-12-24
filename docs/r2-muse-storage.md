# 地図データ永続キャッシュ（Muse 16 / feature/r2-muse-storage）

## 意図と背景

地図は一都三県で約1.3GB・約3.6万ファイルあり、将来は日本全国へ広がる。
毎回ネットワークから取り直すと起動・長距離ジャンプ・同一地域への再訪が遅く、
解析済みデータを RAM に常駐させると常駐メモリが地図全体の大きさに比例する。

この担当では、生バイト列を端末（OPFS / IndexedDB）に残し、必要なタイルだけを
その都度読み出すストレージ基盤を実装した。常駐メモリは「今いる地域」分だけで、
地図全体の大きさには比例しない。

編集範囲の制約により、既存の取得処理（Game.ts / networkTilesClient.ts /
regionStream.ts / world/dataCache.ts / Service Worker / Vite 設定）自体は
変更していない。接続はアダプター経由で、統合担当が下の手順で差し替える。

追記（2026-12-25、Muse40）: 道路タイル・粗グラフと地形タイル・
粗グリッドはアダプター経由で接続済みになった。世代は manifest ETag、
容量は最大768MiB・LRU、JSONはHTTP/SWを正とする切り分けと、
manifest失敗時の巨大読込ガードは [docs/r4-muse40.md](r4-muse40.md)。
SW runtimeCaching の /data/ 二重保持の解消は未実施のまま残る。

## 構成

| ファイル | 役割 |
|---|---|
| `apps/client/src/game/storage/backends.ts` | 保存層。OPFS → IndexedDB → メモリの順に自動選択 |
| `apps/client/src/game/storage/mapCache.ts` | 世代管理・LRU・整合性・manifest 差分・統計・部分読み込み |
| `apps/client/src/game/storage/adapter.ts` | 既存 fetch 処理への接続アダプター |
| `apps/client/src/game/storage/index.ts` | 公開口 |
| `packages/shared/src/networkCodec.ts` | view 直接復号・境界チェック・`peekNetworkHeader` 追加 |
| `tools/test-r2-storage-cache.ts` | 検証（12項目） |
| `tools/bench-r2-storage-cache.ts` | 性能比較（合成データ） |

### 保存層（backends.ts）

- **OPFS**: `shutoko-map-cache-v1/` 専用ディレクトリにファイル単位で保存。
  書き込みは一時ファイル → 本ファイルへの差し替え（`move` があれば原子的に、
  無ければ書き直し）なので、途中終了でも「半分だけ書かれた本ファイル」を読まない。
  Worker 環境で `createSyncAccessHandle` が使えれば同期読み書きを使う。
  ファイルハンドルは操作ごとに取得する（多重タブのロック競合を避けるため）。
- **IndexedDB**: OPFS 非対応（Safari の古い版・WebView）向けフォールバック。
  専用 DB `shutoko-map-cache-v1`、1レコード=1ファイル、put はトランザクションで原子的に差し替わる。
- **メモリ**: どちらも無い環境の最後の砦。同一セッション内の重複取得だけ防ぐ。
- どの層も、失敗時は例外ではなく `null` / `false` を返す。
  **キャッシュが無くても・壊れても・容量が無くても通常 fetch に戻る**のが絶対条件。
- 名前空間は地図キャッシュ専用。`clear()` が消すのはこの中だけで、
  ゲームのセーブデータ（localStorage 等）やアカウント情報には触れない。
  保存対象は地図データの URL と生バイト列のみで、認証ヘッダー付き要求は
  アダプター側で素通しする（キャッシュしない）。

### 本体（mapCache.ts）

- **キー**: URL + 世代識別子（sha256 優先、なければ packVersion）。
  同じ URL でも内容が変われば別ファイルになり、複数バージョンが混ざらない。
- **インデックス**: メタ情報（URL・サイズ・sha256・ETag・世代・最終アクセス）を
  保存層内の専用キーに JSON で保持。破損していたら空として扱い、実ファイルは
  孤児掃除（`sweepOrphans`）で回収、必要なものは取り直す。
- **多重タブ**: Web Locks（`navigator.locks`）があればインデックス更新を排他区間で行い、
  書き込み前に読み直して他タブの更新を取り込む。無い環境でも最悪インデックスが
  古くなるだけで、データ自体はキー分離により壊れない。
- **整合性**: サイズ不一致は破損として破棄・再取得。sha256 は manifest 由来の
  期待値があるときに検証する（命中ごとに全バイトをハッシュし直すコストを避けるため。
  サイズ不一致と復号側の境界チェックでも破損は検出できる）。
  ネットワーク応答が manifest の期待サイズ・ハッシュと違う場合は保存しない
  （古い配信・途中切断の混入防止）。
- **世代管理**: `syncManifest(manifest, baseUrl)` が pack-manifest
  （`dataSource.ts` の `DataPackManifest` と同形）と突き合わせ、
  不変ファイルは世代だけ付け替えて保持（再取得しない）、変更・新規だけを
  取得対象にし、旧世代・対象外エントリを破棄する。
  世代が違うキャッシュは、更新が確認できている場合は返さない
  （古い道路・建物の誤表示防止）。通信失敗時の他世代代替は
  `allowStaleOnError: true` を明示したときだけ。
- **再検証**: `revalidate: 'never'`（既定、命中時はネットワークに出ない）/
  `'etag'`（If-None-Match、304 ならキャッシュ使用）/ `'always'`（常に取り直し、
  通信失敗時は同世代キャッシュで代替）。
- **再試行**: 通信失敗・5xx は指数バックオフで既定2回再試行。4xx は再試行しない。
  同一キーの同時要求は1本に統合する。
- **容量制御**: 予算は `navigator.storage.estimate()` の空き容量から端末ごとに
  決める（空き＋自キャッシュ分の既定80%）。**固定値を全端末に強制しない。**
  estimate が取れない環境では予算なしで、保存失敗時に LRU の古い方から
  25% 回収して1回だけ再試行し、それでも駄目なら保存を諦める（取得結果は返る）。
  予算超過時は最終アクセスの古い順に破棄する（LRU）。
  ブラウザに自動消去されても、インデックス・実ファイルのどちらが欠けても
  取り直しで正常復旧する。`requestPersistentStorage()` で永続化要求もできる。
- **部分読み込み**: `fetchRange(url, start, end)`。キャッシュ済みなら
  必要範囲の view を返す（コピーなし）。未キャッシュなら Range 取得を試み、
  サーバーが 200 で全量を返したら全量を保存してから範囲を切り出す。
- **先読み**: `prefetch(urls, { concurrency })`。長距離ジャンプ先・再訪地域の
  温め用。同時実行数を絞り、失敗は個別に握って全体を止めない。
- **統計**: `stats()` で backend 種別・エントリ数・バイト数・世代・予算・
  estimate・命中/不命中・ネットワーク取得バイト・省けた転送バイト・
  破棄数・破損検出数を返す。設定画面等への表示は統合担当が接続する。
- **クリア**: `clear()`（地図キャッシュのみ）、`evict(url)`（1件）、
  `pruneGenerations(keep)`（旧世代一括）。

### networkCodec の高速化

既存形式（版1・版2）と公開 API は維持したまま:

- `decodeNetwork` が `Uint8Array` view を直接受け付けるようになった。
  従来の `buf.buffer.slice(buf.byteOffset, ...)` コピーが不要
  （OPFS / IndexedDB から取り出したバイト列をそのまま渡せる）。
- varint 復号を DataView 経由の1バイト読みから Uint8Array 直接走査に変更。
- 全読み取りに境界チェックを追加。途中切断・magic 不一致・件数偽装・
  文字列ID/種別の範囲外・長すぎる varint は、巨大確保や無限ループの前に
  例外で弾く（破損キャッシュを掴んでも起動処理が暴走しない）。
- `peekNetworkHeader(buf)` 追加: エッジ本文を展開せずに
  版・件数・area・origin だけ読む。キャッシュ保存前の整合性確認や
  件数表示に使う。

## 統合方法（具体的な呼び出し）

### 1. Service Worker との二重キャッシュを先に解消する（必須）

現行 `vite.config.ts` の Workbox runtimeCaching は `/data/` を
StaleWhileRevalidate（`shutoko-data`、最大2000件）で掴んでいる。
そのまま統合すると SW 側が先に古い応答を返し、世代管理が効かない。
統合担当（Vite 設定の所有者）は、`/data/` の runtimeCaching を外すか、
永続キャッシュ対象外のパスだけに絞ること。アダプターは fetch に
`cache: 'no-store'` を付けるが、SW の runtimeCaching はそれより優先される。

### 2. 道路タイル取得の差し替え（networkTilesClient.fetchBin）

```ts
import { loadNetworkCached } from './storage/index.ts'

async function fetchBin(url: string): Promise<NetworkData | null> {
  return loadNetworkCached(url)
}
```

復号に失敗したらキャッシュを破棄して1回だけ取り直すので、
破損キャッシュでタイルが読めなくなることはない。

### 3. JSON 取得の差し替え（world/dataCache.loadJsonCached）

```ts
import { loadJsonCachedPersistent } from '../storage/index.ts'
// 既存の loadJsonCached<T>(url) と同形。失敗時は null
const shops = await loadJsonCachedPersistent<ShopsData>(url)
```

解析済みオブジェクトは保持せず生バイト列だけ永続化するので、
常駐メモリは呼び出し側が手放せば解放される。
lite ゲート（dataGating）は呼び出し側で従来どおり先に判定すること。

### 4. fetch 互換アダプター（その他の取得箇所）

```ts
import { cachedFetch } from './storage/index.ts'
const res = await cachedFetch(`${DATA}/road/setback.bin`)
```

GET の `.bin` / `.json` だけキャッシュ経由になり、POST・API・
認証ヘッダー付き要求は素通しする。キャッシュ経路の失敗時は通常 fetch に戻る。

### 5. manifest 同期と差分取得（起動時）

```ts
import { fetchDataPackManifest, DATA } from './dataSource.ts'
import { sharedMapCache } from './storage/index.ts'

const manifest = await fetchDataPackManifest()
if (manifest) {
  const plan = await sharedMapCache().syncManifest(manifest, DATA)
  // plan.keep: そのまま使える / plan.fetch: 取得が必要 / plan.pruned: 破棄数
  // 取得は lazy（必要タイルだけ）でも、prefetch で先回りでもよい
  await sharedMapCache().prefetch(
    plan.fetch.map((p) => `${DATA}/${p}`),
    { generation: manifest.packVersion, concurrency: 4 },
  )
}
```

pack-manifest.json が未配置の現行配信では `fetchDataPackManifest` が
null を返し、従来動作のままになる。manifest 生成側が用意でき次第、
差分取得が効き始める。

### 6. ジャンプ・再訪の先読み（regionStream 側）

```ts
import { sharedMapCache } from './storage/index.ts'
// ジャンプ先周辺タイルの URL を先に温める。取得済みは命中で即返る
void sharedMapCache().prefetch(tileUrlsAround(destination), { concurrency: 4 })
```

### 7. 統計表示とキャッシュクリア（設定画面）

```ts
import { sharedMapCache } from './storage/index.ts'
const stats = await sharedMapCache().stats()
// stats.backend / entries / bytes / budgetBytes / hits / savedBytes など
await sharedMapCache().clear() // 地図キャッシュのみ。セーブデータは消えない
```

## 検証

`node tools/test-r2-storage-cache.ts`（12項目、全て通過）:

| 項目 | 確認内容 |
|---|---|
| 初回アクセス | ネットワーク取得→保存 |
| 2回目のアクセス | キャッシュ命中でネットワークに出ない |
| 同時要求 | 同一キーは1本に統合 |
| キャッシュ破損 | sha 不一致を検出して破棄・再取得 |
| データ更新 | ETag 再検証（304 / 更新時取り直し）、manifest 差分（不変は保持・変更だけ取得・旧世代破棄） |
| 通信切断 | 同世代キャッシュで代替、無ければ例外、再試行、404 は再試行しない |
| 容量不足 | 保存失敗でも取得結果は返り、次回取り直して保存後は命中。LRU 予算で古い順に破棄 |
| 複数タブ | Web Locks 排他＋書き込み前読み直し（実ブラウザ2タブでの確認は未実施） |
| ブラウザ再起動 | OPFS / IndexedDB とも新インスタンスで命中（フェイク実装で確認） |
| OPFS 非対応環境 | IndexedDB フォールバック、さらに無ければメモリ |
| 巨大バイナリ | 合成20万エッジ（6.2MB）で復号・peek を計測（bench） |
| 旧形式互換 | 版1を手組みして復号確認。版2 roundtrip、view 直接復号、途中切断・件数偽装の検出 |

型チェック: クライアント（vue-tsc）・サーバー（tsc）とも通過。
ビルド: `vite build` 通過（storage はまだ本体から import されていないため
バンドルには含まれない。統合時に含まれる）。
既存 `tools/test-data-cache.ts` 通過。`tools/test-compact.ts` は実データ
（network.bin）が sparse checkout に無いため未実行。

実ブラウザでの OPFS / IndexedDB / 多重タブ / Safari・WebView の実機確認は
未実施。統合後に、初回起動→再起動で命中すること、設定画面の統計で
`savedBytes` が増えること、キャッシュクリア後に通常取得へ戻ることを
実画面で確認すること。

## 性能比較（合成データ、共有CPU環境での相対値）

`node tools/bench-r2-storage-cache.ts` の実測（絶対値は環境依存、比率を見る）:

- decodeNetwork: 従来 slice コピー経由 1,425ms → view 直接 1,146ms
  （約17〜20%短縮。コピー自体と GC 負荷の削減）
- peekNetworkHeader: 約1ms（全復号の約0.1%）。整合性確認・件数表示は
  本文展開なしで済む
- タイル40枚（各256KB、遅延30ms模擬）: 初回 826ms → 2回目 11ms
  （約99%短縮、2回目のネットワーク取得 0 回、省けた転送 10.5MB）

目標に対する見立て:

- 2回目読み込み80%短縮: 命中時はネットワーク遅延と転送が消えるため、
  実機 OPFS/IndexedDB 読み出しでも十分届く見込み（実機計測は統合後）
- 重複ダウンロード90%削減: 命中・manifest 差分により、更新されていない
  ファイルは再取得しない。削減率は更新頻度に依存する
- 解析ピークメモリ50%削減: view 直接復号で入力コピーが消え、
  peek で不要な全展開を避けられる。ただし復号結果（Edge オブジェクト群）
  自体のメモリは従来どおりで、そこはタイル遅延読み込み側の担当
- 長距離ジャンプ・再訪: prefetch + 命中で、既訪地域はネットワーク待ちなし

## 制限と注意

- OPFS の同期アクセス（createSyncAccessHandle）は Worker 専用。
  メインスレッドでは非同期 API を使う。simWorker 側で使う場合は
  Worker 内で MapDataCache を生成すること（インデックスは Web Locks で排他）。
- Safari / WebView では OPFS が使えない場合があり IndexedDB に落ちる。
  IndexedDB は大きな ArrayBuffer の保存でメモリを一時的に使うため、
  巨大ファイル（network.bin 全域など）はタイル単位の保存が前提。
- 保存時の sha256 計算は裏で行う（awaitStore: false が既定）が、
  CPU は使う。巨大ファイルで気になる場合は manifest の sha を渡すと
  計算を省ける。
- 予算は estimate ベースのため、端末や他オリジンの使用状況で変わる。
  予算が小さい端末では LRU 破棄が頻繁に起き、命中率が下がる。
  それでも通常 fetch に戻るだけで、起動は止まらない。
- 新しいバイナリ形式は提案していない。既存形式のまま高速化のみ。
