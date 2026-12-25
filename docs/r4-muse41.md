# R4 Muse41 土地利用・鉄道の常駐削減（L3 / L5）

担当ブランチ `feature/r4-muse41-texture-budget`、共通基準
`96875de7445db7be9fe3aacaa3f07d3ae1604fd1`。
担当ファイルは `world/LandUse.ts`、`world/Railway.ts`、
`world/landuseData.ts`、`ui/landuseLayer.ts`、専用生成器
`tools/osm/split_landuse_rail_tiles.py`、新規の純粋ロジック
`world/tileResident.ts`。`Game.ts` は編集していない。

## 目的

全域一括読み込み棚卸し L3（土地利用・鉄道の一括）と L5
（常駐の見落とし分・キャッシュ上限）を解消する。見た目を消す
対処はせず、画質・描画半径・交通量・内部解像度も下げていない。
テクスチャ変換は後段のため対象外。

## 現コードで再確認した前提（監査時点の仮説との差分）

- 地図の土地利用は既に `BBoxGrid` 空間索引、地図の鉄道は既に
  2kmセル分割 Path2D だった（定常全件走査は解消済み）。残っていた
  のは取得・解析・構築・常駐の全域一括。
- プレイ画面では取得・構築が初回表示後の遅延タスクへ移行済み
  だったが、遅延後も全域分が常駐していた。
- 解析済み JSON は土地利用側のキャッシュ Promise に解放されず
  残り、地図は Minimap と WorldMap が全域 Path2D を二重に持っていた。
- 3D 鉄道は全1kmタイル分のジオメトリを同期構築して常駐させ、
  表示だけを切り替えていた。3D 土地利用も全域を同期で三角分割していた。

## 実装

水面（`waterData.ts`）と同じ形式に揃えた。URL は従来どおり
`landuse.json` / `rail.json` を受け取り、同じフォルダの
`manifest.json` / `tiles/{tx}_{tz}.json` / `coarse.json` を導くため
呼び出し側の変更は要らない。

- 生成器 `tools/osm/split_landuse_rail_tiles.py`: 既存 JSON から
  2kmタイル＋粗全体版（coarse）＋manifest を書く。従来 JSON は残す。
  - 土地利用: 重心のセルへ1回だけ。セルより大きい面は交わる
    全タイルへ id 付きで入れ、描画側が `TileDedup` で重複を除く
    （所有タイル破棄時は残タイルへ所有権移転＋再構築で欠落なし）。
  - 鉄道: 区間の折れ線をセル境界で切り分け、各小片を自分の
    セルへ入れる（合計長は元と一致、生成器が検証）。
  - coarse: 土地利用は面積30,000m²以上・50m簡略化・1m丸め、
    鉄道は側線を除き50m簡略化した [x, z] 列。
- 3D 土地利用（`LandUse.ts`）: カメラ半径6kmのタイルだけ
  取得・構築し、遠方（半径＋1.5セル超）と上限64タイル超過分は
  ジオメトリごと破棄。構築は1回6ms予算・取得は同時4件までで
  ジャンプ直後も固まらない。カメラ追従は `Environment.update` が
  毎フレーム、描画の前に `LandUse.tick(x, z)` を呼んで進める。
  当初は不可視メッシュの `onBeforeRender` で拾っていたが、
  反射の撮影中にタイルを捨てて例外になり、自車・MOB・信号・標識が
  消えたため廃止（2026-12-25、docs/graphics.md）。マテリアルは
  カテゴリ×variant で共有（従来はタイルごとに生成）。
  工業ヤードの上限は全域上限からタイル単位（900個・6基）へ。
- 3D 鉄道（`Railway.ts`）: 既存の `update(x, z, radius)` 配線の
  まま、近傍タイルだけ取得・構築し遠方を破棄（上限64タイル、
  構築6ms予算・取得同時4件）。構築済みジオメトリは
  `releaseAfterUpload` で CPU 側配列を手放す。
- 地図土地利用（`landuseLayer.ts`）: 実体を URL ごとに共有
  （Minimap / WorldMap の二重 Path2D を解消）。表示半径5km超は
  coarse、拡大時は表示範囲の詳細タイル（上限48件・16MBの LRU、
  id で境界重複排除）。詳細が届くまでは coarse で描くため
  ジャンプ・拡縮直後も欠けない。復帰時は LRU キャッシュが効く。
- 旧形式フォールバック（生成物なしでも安全）: manifest が無ければ
  従来 JSON を1回だけ読み、型付き配列へ compact 化して解析済み
  JSON を解放し、構築・常駐だけを近傍タイルに絞る。鉄道は
  セル境界で切り分けて Float32 化し、`releaseJsonCache` で
  解析済み JSON を外す。compact 化済みデータ自体は全域分が残る
  ため、タイル形式への再生成が本命（下記コマンド）。
- L5 キャッシュ上限: 土地利用タイル取得キャッシュ64件・24MB、
  鉄道タイル64件・16MB、地図詳細 Path2D 48件・16MB、3D 常駐
  タイル各64枚。すべて `BoundedLruCache` / 上限判定つきで、
  `landUseResidentStats()` / `LandUse.residentStats()` /
  `Railway.residentStats()` / `LandUseLayer.residentStats()` で
  常駐ヒープ内訳（型付き配列バイト数・件数・破棄件数）を読める。

## 前後値（実データ・同一地点=原点、Node 実測2回）

実データは現行 `landuse.json` 35,109,612B・202,836面・1,902,065点、
`rail.json` 9,962,959B・24,570区間・418,088点。

| 項目 | 変更前 | 変更後（タイル形式） |
|---|---|---|
| 土地利用 初期ダウンロード | 35,109,612B 全域 | 半径6km分 40タイル 831,121B（-97.6%） |
| 土地利用 解析対象 | 202,836面 | 近傍 5,697面（coarse は別途 11,050面・3,188,600B） |
| 土地利用 JSON解析後ヒープ増分 | 約47.6MB 常駐（解放なし） | 近傍 compact 509,705B＋coarse compact 2,114,958B |
| 土地利用 地図 Path2D | 全域分×2（Minimap/WorldMap） | 共有1組（coarse 11,050面＋詳細 LRU 上限48タイル） |
| 土地利用 3D ジオメトリ | 全域分を同期三角分割・常駐 | 半径6km・上限64タイルだけ構築、遠方破棄 |
| 鉄道 初期ダウンロード | 9,962,959B 全域 | 半径3km分 16タイル 622,943B（-93.7%） |
| 鉄道 解析対象 | 24,570区間・418,088点 | 近傍 1,950小片・26,432点 |
| 鉄道 JSON解析後ヒープ増分 | 約12.2MB（キャッシュ常駐） | 近傍タイル分のみ（上限16MB LRU） |
| 鉄道 3D ジオメトリ | 全1kmタイル分を同期構築・常駐 | 近傍タイルだけ構築、遠方破棄（上限64） |
| タイル境界の重複 | — | 土地利用 割当203,756件中 重複920件を id で排除 |
| 生成物合計 | — | 土地利用タイル2,290枚・41,396,394B（最大197,658B）、鉄道タイル1,097枚・10,603,464B（最大136,272B）、鉄道小片29,525本・合計長7,850,882mで元と一致 |

旧形式フォールバック時の常駐は、土地利用 compact 全域
20,287,424B（型付き配列合計）＋近傍ジオメトリ、鉄道は
切り分け済み小片の Float32 全域分。解析済み JSON
（土地利用約47.6MB・鉄道約12.2MBのヒープ増分）は解放される。

合成シーン検証（実タイルデータを Node + THREE で構築、描画なし）:
原点で土地利用40タイル・641メッシュ・56,981三角形、鉄道
（半径3km）16タイル・329メッシュ・439,082三角形。遠方
（30km, -20km）へジャンプすると土地利用40タイル・329メッシュ、
鉄道6タイル・72メッシュへ入れ替わり、原点へ戻ると両者とも
初期と完全一致した。旧形式フォールバックでも同じ数値で一致
（見た目の欠落・重複なしの根拠）。dispose 後は常駐0。

未測定（理由つき空欄）: フレーム時間・1% LOW・描画命令・三角形数・
実機ヒープ・解像度倍率・劣化段階は、この環境に実画面・実機が
無いため未測定。描画命令は土地利用が「カテゴリ×variant 最大30」
から「近傍タイル数×バケット数」へ増える代わりに視錐台カリングが
タイル単位で効く形になる（実画面での確認が要る）。実写比較も
未実施（合成・実データ件数比較で代替）。

## 再現手順

```bash
# 生成（Windows側の本番データでも同じ。従来JSONは残る）
python3 tools/osm/split_landuse_rail_tiles.py
#   landuse/rail の manifest.json・tiles/・coarse.json ができる
#   生成物は巨大なため、このブランチには含めていない。
#   本番反映時は生成物をデータとしてコミット／配置すること。

# 回帰テスト
node --experimental-transform-types tools/test-r4-muse41-landuse-rail.ts
python3 tools/osm/test_split_landuse_rail_tiles.py

# 型検査（担当ファイル。全体は統合担当が実施）
./node_modules/.bin/tsc --noEmit --skipLibCheck --strict \
  --target es2022 --module nodenext --moduleResolution nodenext \
  --allowImportingTsExtensions \
  apps/client/src/game/world/tileResident.ts \
  apps/client/src/game/world/landuseData.ts \
  apps/client/src/game/ui/landuseLayer.ts
```

## 未接続・統合時の注意

- 生成物（manifest / tiles / coarse）は未配置。配置されるまでは
  旧形式フォールバックで動く（初期ダウンロードは従来どおりだが、
  解析済み JSON 解放と近傍構築・常駐上限は効く）。本番データで
  生成器を回して生成物を入れるのが残作業。
- 地図の鉄道（`ui/railLayer.ts`）は担当外のため未接続で、従来
  `rail.json` 全域を読む。生成器の鉄道 coarse（1,654,751B・
  15,010本、[x, z] 列）と詳細タイルは用意済みなので、railLayer
  側で coarse / タイルへ切り替えれば地図側の初期ダウンロードも
  解消する。接続例: `landuseLayer.ts` の共有実体＋
  `ensureDetailTiles` と同じ形で、`rail.json` の URL から
  `manifest.json` を導いて読む。
- `LandUse.pendingWork` / `residentStats` は用意したが、
  `Environment.pendingWork` への接続は担当外のため未実施。
  接続例: `Environment` の `pendingWork` に
  `+ (this.landUse?.pendingWork ?? 0)` を足すだけ。
- `LandUse.update(x, z, radius)` は明示呼び出しも可能。ただし
  `tick` と同じく、描画の途中（`onBeforeRender` 等）では呼ばない。
- 土地利用の詳細半径は6km固定（画質非依存）。低画質でも同じ
  タイル経路で初期ダウンロードが近傍分に収まるため、低画質で
  読まない対処は入れていない（見た目を消さないため）。
- 地図 coarse は面積30,000m²未満の面を落とすため、表示半径
  5km超の全体表示では小さい公園等が出ない（拡大すれば詳細
  タイルで出る）。実画面で粗さが気になる場合は生成器の
  `COARSE_MIN_AREA` / `COARSE_SIMPLIFY_M` を調整する
  （面積10,000m²・50m簡略化だと coarse は約7.6MBになる実測）。
