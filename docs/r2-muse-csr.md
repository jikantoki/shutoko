# 道路ネットワーク CSR 化（Muse 14 / feature/r2-muse-csr）

クライアントでも使える全属性保持の道路 CSR と、チャンク単位の常駐管理の記録。
編集範囲は `packages/shared/src/network.ts`、`packages/shared/src/csr/`、
`tools/test-r2-csr-*.ts`、`tools/bench-r2-csr-*.ts`、この文書のみ。
`Game.ts`・`world/`・`vehicles/`・タイル配信・バイナリ形式には触れていない
（接続方法は後述。バイナリ形式の改修は Muse 16 担当）。

## 背景と現行構造の調査結果

- 一都三県: 道路約180万本、有向エッジ 3,419,739本、折れ線 15,610,216点
  （docs/development.md L1 実測）。
- サーバー／オフライン Worker は `simOnly` 構築後に `compactForSimulation()` で
  型付き配列 CSR＋フライウェイトへ詰め替える。実測 CSR 約587MB、常駐は
  ヒープ約4.20GB＋外部約0.66GB → GC後ヒープ約0.42GB＋外部約1.02GB。
  ただし構築ピークは下がらない（全域構築してから詰め替えるため）。
- `compactForSimulation` はクライアントでは使えない:
  name / ref / dest・駐車／バス規制・制限速度の出どころ・テーパー・転回禁止を捨てる。
  またエッジごとにフライウェイトオブジェクトが残り、`xs` / `next` 等の getter が
  呼ぶたびに subarray オブジェクトを作る。
- クライアントのメインスレッドはタイル部分構築＋`addEdges` / `evictEdges` の
  連続走行化が入っているが、常駐分は通常の `Edge` オブジェクト
  （24枠＋next/prev 配列＋折れ線 subarray 4本）で、合成実測では
  約913〜1,045バイト／有向エッジ（ヒープ＋外部）だった。
- `edgeById` / `allEdgeById` は部分構築時に ID→Edge の `Map` を遅延構築して
  常駐させていた。ID 昇順のときは二分探索で引けるため、今回 Map を作らない
  形に変えた（タイル追加で順序が崩れたら従来の Map 方式へ戻る）。

## 実装したもの

### `packages/shared/src/csr/roadCsr.ts` — RoadCsrChunk

1チャンク分の Structure of Arrays。`Edge` の全属性を保持する。

| 項目 | 持ち方 |
|---|---|
| エッジID | 連番なら配列なし。疎IDは Int32＋二分探索（順序が崩れていれば検索用索引） |
| from / to | Int32（収まらなければ Float64） |
| lanes / limit / width | Uint8 / Uint16 / Uint16(mm、厳密な場合のみ。外れたら Float32） |
| kind + 真偽値8種 | Uint16 にビットパッキング |
| length | Float64（厳密保持） |
| cx / cz / radius | Float32（sim CSR と同じ。カリング用途） |
| reverseOf / reverseId | 符号付き Int32 1本に統合 |
| 折れ線 xs/ys/zs/cum | 連続 Float32 バッファ＋開始位置（元の Float32 をそのまま写す） |
| next / prev | Int32 CSR |
| 開始位置（折れ線/next/prev） | 256エッジごとの基準 Uint32＋ブロック内 Uint16。収まらなければ Uint32 全配列 |
| 信号 | 信号のあるエッジだけの疎行（行番号 Int32＋値 Int8＋offset/green/start Float64＋group Int32） |
| name / ref / dest | 文字列辞書（インターン）＋疎行の辞書番号 |
| 規制（駐車/バス/出どころ/時間帯）・テーパー | 文字列と同じ疎行に同居（ビットパッキング＋Int16 時間帯） |
| 方向規制 turnBans | ビットセット＋疎 CSR |
| 疎行の有無 | ビットセット＋64エッジごとのランク（約0.2バイト/エッジ） |
| 空間索引 | 任意構築の均一格子 CSR（`buildGrid` / `queryRadius` / `disposeGrid`） |

読み方:

- ホットパスは添字ベースのゼロアロケーション API
  （`nextCount` / `nextIdAt` / `pointX` / `sampleAt` / `bannedAt` / `laneOffsetAt` 等）。
- 既存コード互換は `RoadCsrEdgeView`（`Edge` と同じプロパティ名）。
  `chunk.viewAt(i)` は再利用カーソルでアロケーションなし（保持禁止）、
  `chunk.materializeView(i)` は保持できる個別ビュー。
  `xs` / `next` 等の subarray getter は呼ぶたびにビューを1つ作るので、
  全エッジ毎フレームのような使い方をしないこと。
- 経路探索 `chunk.route(startIdx, goalIdx)` は型付き配列 Dijkstra
  （費用は時間＝長さ/制限速度、または長さ。方向規制の時間帯判定つき）。
- 信号・sim・reverse はビュー経由で書き戻せる。ただし信号行の無いエッジへ
  信号を書くことはできない（例外）。テーパー・turnBans は構築時確定で読み取り専用。

座標精度: 折れ線は元の `Edge` の Float32 をそのまま写すため、継ぎ目・車線位置・
勾配・衝突判定の入力は従来とビット一致する（原点から約75km先の合成でも
サンプリング誤差 0 を確認）。Float32 の新規導入は cx/cz/radius と
mm に収まらない width のみで、どちらも表示・カリング用途。

### `packages/shared/src/csr/chunkedRoadCsr.ts` — ChunkedRoadCsr

チャンク単位の常駐管理。地図全体の規模に常駐が比例しないための層。

- `addChunk` / `evictChunk`: チャンク（タイル）単位で追加・破棄。
  破棄は型付き配列ごと解放対象になるため、エッジ単位破棄より GC スパイクが小さい想定
  （フレーム実測は未実施）。
- 同じ全域IDが複数チャンクにある場合（粗グラフ＋詳細タイル）は後から追加した方が
  優先され、詳細を破棄すると粗グラフ側が再び見える。
- `setResidentWindow(keys, loader, protectedKeys)`: 長距離移動・ジャンプ時に
  常駐ウィンドウを差し替える。取得失敗は `missing` で返し、保護チャンク
  （粗グラフ等）は破棄しない。
- 動的追加はオーバーレイ（通常 `Edge` の小さい Map）、削除は墓標。
  `compactOverlay` でオーバーレイをチャンク化して空にできる
  （静的グラフと動的追加部分の分離）。
- `viewById` / `materializeById` / `sampleById` / `route`（常駐全体の Dijkstra。
  一時メモリは探索範囲に比例）/ `forEach`（重複IDは新しい側だけ）/ `stats`。

### `network.ts` の変更

- `RoadNetwork.toChunkedCsr(chunkSize)` を追加。詰め替え後、呼び出し側が
  `RoadNetwork` への参照を捨てることで初めて常駐が減る（このメソッド自体は
  元のネットワークを変更しない）。
- CSR の公開 API を `network.ts` から re-export（`@shutoko/shared` 経由で使える）。
- `edgeById` / `allEdgeById`: ID 昇順なら二分探索（Map 常駐なし）。
  構築中に作られた Map も昇順なら捨てる。`addEdges` で順序が崩れたら Map 方式へ戻る。
- `compactForSimulation` 本体は変更していない（サーバーの性能・結果維持）。

## 実測（合成グリッド、Node 24、共有CPUのため時間はばらつく）

`node --expose-gc tools/bench-r2-csr-network.ts --large`。
メモリはベースラインとの差分。CSR 総量は ArrayBuffer＋文字列辞書見積もり
（ヒープから ArrayBuffer へ移しただけになっていないか、総量で比較している）。

| 有向エッジ | RoadNetwork 常駐 | CSR 総量 | 破棄後常駐 | 総量削減 | ヒープ削減 |
|---:|---:|---:|---:|---:|---:|
| 25,280 | 25.2MiB（1,045B/本） | 3.0MiB（124.6B/本） | 7.6MiB | 70.0% | 97.3% |
| 101,760 | 91.7MiB（945B/本） | 12.1MiB（124.7B/本） | 16.7MiB | 81.8% | 99.3% |
| 229,440 | 204.2MiB（933B/本） | 27.3MiB（124.8B/本） | 31.9MiB | 84.4% | 99.7% |
| 638,400 | 555.7MiB（913B/本） | 76.0MiB（124.8B/本） | 83.0MiB | 85.1% | 約100% |

- CSR 詰め替え時間は RoadNetwork 構築の約2〜5割（例: 638,400本で構築34.5秒・
  詰め替え7.1秒。共有CPUでばらつき大）。詰め替え自体は追加コストであり、
  「構築時間50%短縮」は全域構築→詰め替えの形では達成しない（後述）。
- sim CSR は同じ合成（格子160）で 162.8B/本（表示属性なし・フライウェイト別）。
  クライアントCSR は全属性込みで 124.7B/本と、sim CSR より小さい。
- ID引き約0.4〜1.6µs/件、サンプリング約1〜3µs/件（ランダムアクセスで
  キャッシュミス込み）。経路探索は対角横断で格子全体を確定させる条件のため
  638,400本で約4.7秒（実利用の近距離探索とは条件が違う）。
- 一都三県（有向3,419,739本）への外挿【推定】: 合成は折れ線3点/本、
  実データは約4.57点/本のため、点の差分（約1.57点×16B/本）を足すと
  約150B/本・合計約490MiB前後。信号密度・名前付き道路の割合でも増減する。
  実データでの実測は未実施（この環境に network.bin が無い）。

目標との対応:

- JSヒープ70%削減: 合成実測で約99%（達成見込み）。
- 総メモリ（ArrayBuffer込み）: 合成実測で約85%削減（638,400本）。
- 構築ピーク60%削減: 全域構築→詰め替えでは未達成（ピークはむしろ CSR 分増える）。
  タイル部分構築→チャンク化→RoadNetwork 破棄の運用にすると、ピークも常駐も
  タイル規模に比例する形になる（合成の常駐ウィンドウ試験で常駐が有界なことは確認。
  実データ・実画面でのピーク実測は未実施）。
- 構築時間50%短縮: 未達成。RoadNetwork 構築（信号割当等の派生計算）が支配的で、
  CSR 化はその後の詰め替え。根本短縮は派生属性の生成時事前計算（L7）と
  バイナリ形式（Muse 16）の領分。
- 地図規模に常駐が比例しない構造: チャンク常駐ウィンドウで実装済み
  （合成20タイル移動・連続ジャンプで常駐最大3タイル分を確認）。

## 検証

`node tools/test-r2-csr-network.ts`（15,719件）:

- 全エッジの属性・next/prev・車線情報・信号・規制・テーパー・折れ線・累積距離が一致
- サンプリング座標誤差 0（原点から約75km先でも 0）
- 経路探索が参照 Dijkstra と経路・費用とも一致（チャンク分割をまたいでも一致）
- 疎な全域ID・ID順でないチャンクの検索、空間格子と総当たりの一致
- チャンク追加／破棄、粗＋詳細の重複と破棄後の復帰、オーバーレイ追加／墓標／
  オーバーレイのチャンク化
- 長距離移動（20タイル）と連続ジャンプで常駐が有界、ジャンプ先が引ける
- `addEdges` / `evictEdges` / 疎IDの `edgeById` が従来どおり
- 既存交通シミュレーション200tickが `compactForSimulation` 前後で一致

既存回帰: `node tools/test-sim-network-compact.ts` 全て合格
（MOB 600tick・配信バイナリ・渋滞集計のバイト一致を含む）。
型チェック: `packages/shared/src/index.ts` と新規ツール2本を
TypeScript 5.9.3 strict で確認（合格）。クライアント全体のビルドは
sparse checkout のため未実施（統合時に通常の `npm run typecheck` / `npm run build` で確認すること）。

## Game.ts への接続方法（未実装・統合手順）

現行 `Game.ts` は `private net!: RoadNetwork`（447行付近）を保持し、
1031行付近で構築、`edgeById` を多数の場所で引き、タイル統合後は
5102行付近で索引・路面・信号等へ `added` を渡し、4867行付近で破棄を伝播する。
一気に置き換えず、段階移行を推奨する。

### 段階1: 読み取り経路だけ CSR へ（常駐は二重になるため計測用）

```ts
// Game.ts フィールド追加
private roadCsr: ChunkedRoadCsr | null = null
// 初期構築（1031行付近）の後
this.roadCsr = this.net.toChunkedCsr()
```

この段階では常駐は減らない。経路探索・サンプリング等の読み取りを
`roadCsr.route(...)` / `roadCsr.sampleById(...)` へ寄せて結果一致を確認する用途。

### 段階2: タイル統合・破棄と同期させる

- タイル統合完了時（`addEdgesSteps` の結果 `added` / `addedGround` を
  索引等へ渡す場所）で、同じエッジ列をチャンク化して追加する。
  逆向き含む有向エッジで持つ場合は `addedGround` と高速分を合わせること。

```ts
this.roadCsr?.addEdgesChunk(`tile-${tx}-${tz}`, result.addedGround)
```

- 破棄時（4867行付近の `evictEdges(ids)` 伝播と同じ場所）で対応チャンクを破棄する。

```ts
this.roadCsr?.evictChunk(`tile-${tx}-${tz}`)
```

- 粗グラフは保護チャンクとして最初に追加し、`setResidentWindow` の
  `protectedKeys` に入れる。詳細チャンクが粗グラフのIDを上書きし、
  破棄で粗グラフ側へ戻る。

### 段階3: RoadNetwork を捨てる

路面・交差点・信号柱などの構築側（`world/`）が `Edge` オブジェクト前提の間は
RoadNetwork を捨てられない。構築側をビュー／添字 API へ移した後:

- 一時的に引くだけの場所: `net.edgeById(id)` → `roadCsr.viewById(id)`（保持禁止）
- 保持する場所: `roadCsr.materializeById(id)`
- `net.sample(edge, s, lateral, out)` → `roadCsr.sampleById(id, s, lateral, out)`
- `RoadNetwork.laneOffset(edge, lanePos)` はビューでも同じ値になる
  （`chunk.laneOffsetAt(idx, lanePos)` のゼロアロケーション版もある）
- 注意: ビューの `next` / `prev` は `Int32Array`（`number[]` ではない）。
  `push` するコードは移行できない。`turnBans` / `taperStart` 等は読み取り専用。
  信号の書き換えは信号行のあるエッジのみ可能。

### 段階4: 構築ピークをタイル規模にする

タイルごとに部分構築した `RoadNetwork` からチャンクを作り、すぐに捨てる。
ただし信号・つながり等の派生属性は隣接タイルとの文脈で決まるため、
現行 `addEdges` の局所再計算と同等の文脈（粗グラフ＋近傍）を保ったまま
チャンク化する必要がある。ここは regionStream 側の設計変更を伴うため、
統合担当と調整すること。

## 残っているボトルネック

1. **構築ピークと構築時間**: `RoadNetwork` 構築（逆向き生成・信号割当・
   中心線ずらし）が支配的。CSR 化だけでは下がらない。派生属性の生成時
   事前計算（L7）とバイナリ形式（Muse 16）が本命。
2. **折れ線 16バイト/点**（xs/ys/zs/cum 各 Float32）が CSR の最大要素。
   cum の差分化・ys の量子化・タイル相対座標化でさらに削れるが、
   精度とサンプリング速度の検証が要るため今回は入れていない。
3. **next/prev の Int32**: チャンク内添字＋差分符号化で削れる余地があるが、
   ランダムアクセス速度とのトレードオフ。
4. **文字列辞書のチャンク間重複**: 破棄で解放できるようチャンクごとに持つため、
   同じ道路名がチャンク数分重複する。共有辞書＋参照カウントは将来課題。
5. **ビュー保持コード**: `materializeView` を全エッジ分保持すると
   オブジェクト分が戻る。保持箇所を ID 保持＋都度引きへ寄せる移行が要る。
6. **交差点・交通キャッシュ等**（junctions / edgeGeom / RoadIndex）は
   既に SoA 化されているものもあるが、CSR との統合は未実施。
7. **実データ未実測**: network.bin での常駐・ピーク・フレーム時間、
   実画面での長距離移動・ジャンプ時の GC スパイクは未確認。
   統合時に ENOMAIN 等で測ること。
8. 全国対応: ID・ノード番号は Int32 前提（収まらなければ Float64 へ自動切替）。
   チャンク分割と常駐ウィンドウは規模に依存しないが、粗グラフ自体が
   全国規模で常駐できるかは別途検証が要る。
