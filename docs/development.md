# 開発

（README.md から分割した詳細文書。目次と開発の約束は README.md 参照）

## 開発

### フォルダ構成

```
packages/shared/   サーバーとクライアントで共用（道路網・交通シミュレーション・通信形式・ナンバー・一般道の交差点の形 junctions.ts・風 wind.ts・天気 weather.ts・渋滞集計 congestion.ts・観覧用 MOB 配信 viewer.ts）
apps/server/       ゲームサーバー（Node.js + WebSocket）。Docker で動かす
apps/account/      オンラインアカウント API（PHP + MySQL + composer。登録・ログイン・データ同期。下記）
docker/account/    アカウント API の Dockerfile（PHP + Apache）
apps/client/       クライアント（Vue 3 + Three.js）。Web / Android（Capacitor）/ Windows（Electron）
  src/game/          3D 部分（Vue からは Game クラスだけを使う）
    world/             道路・建物・空・信号（外部モデルの街路樹をまとめて描く TreeBatch.ts、街のにぎやかさの格子 Bustle.ts（計算だけは three に依存しない bustleGrid.ts に分け、データ生成ツールと共有）、屋上の広告塔 RooftopBillboards.ts を含む）
    vehicles/          プレイヤーの車・MOB・ナンバー・エンジン（疑似AT の変速表と気筒数・排気系 engine.ts、エンジン音の物理モデル engineSynth.ts と AudioWorklet engineWorklet.ts）
    net/               サーバー接続・オフライン用シミュレーション
    assets/            外部アセットの登録簿 registry.ts と共通ローダー loader.ts（GLB・PBR・デカール・スカイボックス。未登録要素は手続き生成にフォールバック）
    audio.ts           効果音（クラクション・バック中の警告音・エンジン音・MOBとの衝突音。Web Audio で音を作る）
    windSound.ts       風の音・車種ごとの風切り音
    rainSound.ts       雨の音（雨粒・跳ね上げ）
    violations.ts      違反・交通事故の履歴（端末に保存）
  src/components/    画面の部品（HUD・ナンバー編集・設定）
  public/assets/     外部アセット置き場（models/・textures/・decals/・skybox/。手順書 README.md とライセンス台帳 LICENSES.md 付き。現在は街路樹 models/tree/street-trees.glb だけ導入済み）
tools/
  area.json              データ生成範囲の共通定義（current＝旧範囲・既定値のまま／tokyo23＝23区全域／tokyo-all＝東京都内全域・準備用／metro-expanded＝23区＋多摩30市町村＋埼玉11市＋千葉9市＋神奈川4市（アクアライン含む）・本番の現行範囲／metro12＝首都圏12都市圏・準備用／kanto1to3＝一都三県全域・準備用。road と context の2層。本番再生成は SHUTOKO_AREA=metro-expanded 必須）
  area.py / area.ts      area.json を Python / TypeScript から読む（SHUTOKO_AREA で切り替え）
  overpass.py            Overpass API の区画分割取得（3エンドポイントを失敗時に即切り替え・4分割再試行・IDで重複排除。区画の n/m・リトライ先・件数を表示）
  progress.py            データ生成スクリプト共通の進捗表示（経過時間つき・即時出力。Windows の cmd でも文字化けで落ちない）
  run-data.mjs           npm run data:* 共通の実行ラッパー（開始・実行中・完了／失敗と生成ファイルを表示。下記）
  run-python.mjs         実際に動く Python インタプリタを探してスクリプトを実行するラッパー（run-data の外でつなぐ段用。下記）
  deploy.sh              高速デプロイ（client / server / account / full / blue-green。docs/r2-muse-deploy.md）と道路網キャッシュの管理（cache-status / cache-build / cache-rebuild）
  network-file.ts        network.bin / network.json のどちらでも読む（生成ツール共通）
  qa/run.ps1・qa/run.sh  自動ゲームQAの入口（Windows／Linux・macOS）。中身は qa/r3/。起動・操作・自動運転・計測・撮影・比較・レポート（docs/r3-claude-automated-qa.md）
  traffic-map.ts         交通マッピング検証（実データで交通シミュレーションを回し、エッジごとの交通量・平均速度・遅れ・渋滞時間を集計。--area ginza|kasumigaseki / --near / --region で地域フィルタ、停止継続・待ち閉路・密度jam環などのデッドロック指標も集計。--out でJSON保存、--compare で変更前後比較。解析は deadlock-analysis.ts）
  r3-synthetic-network.ts サーバー用道路網の検証に使う合成ネットワーク（下の test-r3-* が使う）
  test-r3-sim-image.ts   道路網イメージ（直接構築）が従来の構築と完全一致することの検証（--real で実データ）
  test-r3-sim-cache.ts   道路網キャッシュの検証（破損・途中書き込み・容量不足・権限・同時起動・版違い）
  test-r3-density-thread.ts 密度の先行計算（別スレッド）が逐次計算と毎tick一致することの検証
  test-r3-many-players.ts 同時接続が多いときの配信範囲・基準点の探索が総当たりと一致することの検証
  bench-r3-server-load.ts ローカルの検証サーバーと合成クライアントによる同時接続の負荷試験（本番へは向けない）
  test-r4-opus6-landuse-worker.ts 土地利用の Worker 化が従来の形状と完全一致することと、所有権・順序逆転・破棄・異常時の検証。bench-r4-opus6-landuse.mjs は実ブラウザでの前後比較（docs/r4-opus6.md）
  test-r3-mob-realism.ts MOB の動き（車線変更・右左折・舵角・通信の揺れ・路面照射・メモリ）の回帰テスト。bench-r3-mob-realism.ts は変更前後の数値比較、r3-mob-scenes.ts / r3-mob-stub.ts は共用の合成道路と DOM の代わり、qa/r3-mob-view/ は目視確認ページ（docs/r3-claude-mob-realism.md）
  test-r4-opus7-streaming.ts 起動の収束（予算・台帳・取り直し）と走行中の先読み範囲の単体テスト（docs/r4-opus7.md）
  bench-r4-opus7-guide-plan.ts 案内標識の初期計画に要るCPU時間を実データで測る
  bench-r4-opus7-drive.ts 実データの道路タイルで連続走行・遠方ジャンプ・メモリ圧迫を早送りし、先読みを前後比較する
  qa/r4-boot-matrix.mjs  実機で各画質のコールド／ウォーム起動を繰り返し測り、表にする（測定は qa/r3/ を使う）
  test-signal-control.ts 信号制御（幹線優先の青配分・200m連動・渋滞方向優先）の合成ネットワーク検証
  test-junctions.ts 交差点の形（腕の口・横断歩道・点字ブロック・歩道の角）の合成ネットワーク検証
  test-heights.ts   道路の高さ決定（本線の下をくぐるランプ・一般道高架で本線にこぶを作らない、床版の段選択、本線の勾配上限6%・山岳最大7%の包絡線法・床版の孤立スパイク除去、可変半径こぶ・ループ交差の上下・一般道高架の横重なり）と路面判定（並走一般道を拾わない）と高さ検査器の合成検証（合成地形のため実データ不要）
  test-crosswalk-diamond.ts 横断歩道予告ダイヤマーク（信号付き・押しボタン式・未確定では引かず、無信号確定でのみ残る）の純粋関数＋合成ネットワーク検証（docs/r4-muse49.md）
  test-r4-frame-budget.ts 共通フレーム予算（優先度・分割・飢餓防止・取り消し・割り当て・GPU転送の先送り・タイルの先送り）の検証
  test-r4-road-slicer.ts 路面タイルの分割生成が元の作り方と完全に一致することの検証と停止時間の比較（実データ。要 --experimental-transform-types）
  qa/r4-frame-budget/   どの処理がどのフレームを止めたかの計測（run.mjs）と前後比較（compare.mjs）。docs/r4-opus5.md
  test-road-retention.ts 道路タイル保持マージン・破棄上限・farSurface判定（低画質メモリ削減）の検証
  test-blocker5-foundation.ts /view粗グラフ判定・データパックmanifest検証・部分構築＋CSR詰め替え＋TrafficSimの合成検証
  test-view-detail-tiles.ts /view拡大時生活道路タイルの読み込み判定（縮尺・範囲・上限）・取得・LRU解放の検証
  test-data-gating.ts 低画質データゲーティング（バス停・建物名看板・屋上広告・小物POI・営業時間・住所）の判定検証
  test-point-tiles.ts / test-tile-points.py 点データ1kmタイルの出力先分離・manifest検証・半径内選択・古いタイル掃除・にぎやかさ格子の焼き込み検証
  test-nearest-road.ts 最近傍道路索引（型付き配列化）が旧方式と同じ最近傍を返すかの検証
  test-r3-vehicle-feel.ts 運転フィールの検証（車線変更・ドリフト・雨・横風・二輪・長時間など）
  test-r3-shutoko-drive.ts 実際の首都高の道路データをキー操作だけで走る検証（ROOT= で変更前と比較）
  bench-vehicle-dynamics.ts 全車種の加速・制動・旋回・応答・処理時間の計測と前後比較
  test-player-history.ts プレイヤー履歴記録（走行距離・受注の緯度経度/時刻/完了可否）と統計・管理データ保持（消さない）の静的検証
  test-login-bonus.ts    ログインボーナス（日本時間で1日1回500コイン・台帳の冪等キー・受け取りバナー）の静的検証
  test-region-resume.ts  手動リロード等をまたぐ継続状態（配達・ナビ・高速入場地点等の保存形式・期限・版違い・別アカウント）の検証
  test-spawn-points.ts   新規スポーン地点11件（行幸通り＋10件）の等確率選択と、実データ network.bin・タイル常駐模擬でのエッジ解決（2車線以上・交差点から25m以上）の検証
  osm/extract_osm.py     OSM（.osm.pbf）から範囲内の道路と信号を取り出す（信号の点は名前と英語表記 name:en も）
  osm/revive_yaesu_kk.py 八重洲線・KK線を2025-01-01時点のOSM（Overpass attic か古いPBF抽出）から現行GeoJSONへ差分追加する（環二トンネルは消さない）
  test-revive-yaesu-kk.py 八重洲線・KK線復活の混ぜ方の合成データ検証
  test-overpass.ts       一般道オーバーパス（防音壁・中央分離帯・ラバーポール）の対象判定と寸法の検証
  test-median-barrier.ts 対向車線への中央バリア（上下線が重なる区間の境目）の合成ネットワーク検証（--experimental-transform-types が要る）
  test-roadside-setback.ts setback.bin の読み込み検証（タイル方式の部分構築でも全域分が採用され広い歩道・植樹帯が効くこと、本数不一致・形式違いの棄却）
  test-building-class.ts 建物分類（一軒家／アパート寄り／マンション寄り／その他）・規模・確度の判定と、BLU1/BLU3・旧形式タイルの読み取り検証
  osm/extract_water.py   OSM から海・川の水面を作り、2km四方タイル（data/water/manifest.json・tiles/・coarse.json）へ切り分けて書く（test-extract-water.py で、GeometryCollection から面だけを取り出し陸地を水面に混ぜないこととタイル分割で面積が保たれることを検証）
  osm/split_water_tiles.py 既存の旧 water.json をタイル分割形式へ変換する（移行用）
  osm/extract_rail.py    OSM から鉄道の線路（rail.json）を作る（既存より bbox が縮む生成は --allow-shrink なしでは上書きしない。SHUTOKO_AREA 付け忘れで線路だけ狭い範囲になる事故防止）
  osm/extract_stations.py OSM から駅の場所と名前（stations.json）を作る
  osm/extract_landuse.py OSM から土地利用（landuse.json）を作る
  osm/split_landuse_rail_tiles.py 既存の landuse.json / rail.json を2kmタイル＋coarse＋manifest へ切り分ける（docs/r4-muse41.md。従来JSONは残し、manifest が無い環境は旧形式フォールバック）
  osm/extract_parks.py  OSM から公園・緑地・運動場・園路・設備を1kmタイル（data/parks/manifest.json・tiles/）へ切り分けて書く（docs/r3-muse-parks.md。既存より範囲が縮む生成は --allow-shrink なしでは上書きしない）
  osm/extract_shops.py  OSM から店の場所（shops.json）を作る
  osm/extract_parking.py OSM の amenity=parking から駐車場（parking/parking.json）を作る
  osm/extract_facilities.py OSM の amenity/leisure/tourism/historic/office/craft 等から施設名看板用データ（facilities/facilities.json）を作る
  osm/extract_poi.py    OSM から小物 POI（ポスト・ベンチ・自販機・バス停など。facilities/poi.json）を作る
  osm/extract_extras.py OSM から未取り込み候補14カテゴリ（送電鉄塔・橋名・踏切・バス路線・地下鉄・地名・スポーツ面・店施設属性・駐車場属性・自転車歩行者網・barrier・小さい取りこぼし・建物属性・道路属性。extras/*.json）を作る
  osm/extract_address.py 住所引き用データ（extras/address.json）を作る。--pbf で関東PBFから一都三県全体を行政界の内包判定で、引数なしでは extras/place.json＋近傍住所点の多数決で（取得範囲まで）
  osm/extract_exits.py OSM の高速道路の出入口・JCT から出口番号・英語名（extras/exits.json）を作る（首都高の出口看板用）
  osm/extract_boundaries.py OSM の行政界ポリゴン（都県・市区町村・政令市区）から境界判定用データ（extras/boundaries.json）を作る（カントリーサインと東京都道の緑ガードレール用）
  osm/extract_toll.py OSM の料金所ノードを道路ネットワークと照合し、料金所の場所・向き・幅・役割（入口／本線／出口）の表（tollBoothsData.ts と extras/toll.json）を作る
  plateau/large-facilities.ts 大型施設（ドンキ・イオン・ヨーカドー等）の建物全体外装の対象棟（facilities/large.json）を決める
  plateau/landmark-fit.ts ランドマーク（landmarkRegistry.ts）と大型施設の外装を、建物の足元と道路に合わせた表（landmarkFit.ts）を作る
  osm/extract_auto.py   OSM からガソリンスタンド・ディーラー・整備工場（facilities/auto.json）を作る
  osm/extract_building_types.py OSM の building タグから建物の種類（osm-buildings.json）を作る
  osm/extract_building_names.py OSM の building＋name タグから建物名（buildings/building-names.json）を作る
  osm/extract_osm_buildings.py PLATEAU が無い8市＋千葉市中央区以外の5区向けに、関東PBFから OSM 建物の足元形状・高さ（タグ／階数／推定）・building種類コード・階数を補完入力JSONにする（行政界で対象だけに絞り、convert-bldg.ts --osm-supplement で LOD1 として足す。test-extract-osm-buildings.py で検証）
  osm/pbf_inputs.py     関東PBFから、各抽出スクリプトの --input 用JSON（Overpass応答形式）をステップ別に作る（範囲拡大時のOverpass代替。店・施設・駐車場・建物種類/名・extras・出口・鉄道・水面・土地利用・駅・行政界等）
  osm/tile_points.py    点データ（店・施設・auto・POI・大型施設・建物名・建物名看板・屋上広告・駐車場・営業時間・バス停）を1kmタイル＋manifestに分割し、にぎやかさ格子（shops/bustle.json）も焼く
  jartic/extract_jartic.py JARTIC の交通規制情報から範囲内の分を取り出す
  terrain/extract_terrain.py 国土地理院DEMから標高グリッド（heightmap）を作る
  terrain/convert_heightmap.py heightmap.json を heightmap.bin に変換する（再生成なしの移行用）
  terrain/split_heightmap_tiles.py heightmap をタイル形式（data/terrain/tiles/）へ分割する（npm run data:terrain-tiles）
  terrain/apply_terrain.py   道路ネットワークに標高を焼き込む（通常は不要。build-network.ts の --terrain が同じことをする）
  road/build-network.ts  道路ネットワーク（network.bin）を作る
  road/convert-network.ts 既存の network.json／旧版network.bin を現行版（版2）の network.bin に変換する（再生成なしの移行用）
  road/heights.ts        道路の高さを道路網全体でまとめて決める（地形・PLATEAU の橋・立体交差。build-network.ts から使う）
  road/audit-heights.ts  出荷済み network.bin の立体交差・横重なりの高さ離隔を再生成なしで検査する（場所・交差角・必要離隔・不足量・近傍勾配の一覧。平面交差と合流・分岐は除外）
  road/jartic.ts         JARTIC の交通規制を道路に当てはめる（build-network.ts から使う）
  road/signal-names.ts   交差点名の英語表記だけを network.bin に入れ直す
  road/split-network-tiles.ts network.bin を2kmタイル＋粗い全体グラフ（data/road/tiles/）に分割する（npm run data:network-tiles）
  road/setback.ts        一般道の車道の端から建物（か隣の道路）までのすき間を測る（setback.bin。広い歩道・植樹帯・中央分離帯の幅に使う）
  plateau/convert-bldg.ts PLATEAU の CityGML を建物タイルに変換（従来の work/plateau/bldg フラット配置と、自治体別 work/plateau/sources/<id>/udx/bldg の再帰入力の両対応）
  plateau/sources.json  一都三県拡大用の PLATEAU 元データ登録簿（自治体ごとの入手状態・置き場所。都区内分だけでは拡大先の建物は作れず、自治体ごとにダウンロードが必要）
  plateau/sourceRegistry.ts 登録簿の検証・棚卸し集計（計算だけ。test-plateau-sources.ts で検証）
  plateau/inventory.ts  PLATEAU 元データ棚卸し（npm run data:plateau-inventory。何が揃っていて何をダウンロードする必要があるかを表示）
  plateau/shop-fronts.ts  店の店先を置く建物の壁（位置・外向き・幅・壁の長さ・建物高さ・足元面積・壁中心へのずれ）を決める（shops/fronts.json。出店形態判定 shopForm.ts が使う）
  plateau/building-signs.ts 建物名の看板を置く建物の壁（位置・外向き・幅・高さ）を決める（buildings/signs.json）
  plateau/rooftop-billboards.ts 繁華街のビルの屋上に置く広告塔の位置・向き・大きさを決める（buildings/billboards.json）
  plateau/road-structures.ts 高架・JCT の構造物を建物として拾った棟の表（roadStructuresData.ts）を作る
  plateau/road-overlap.ts 車道にはみ出した建物を全域で数え、足元（LOD1・LOD2）を車道に沿って切る（docs/r4-opus8.md）
  plateau/roadOverlap.ts 上の判定と切り取りの本体（副作用なし）。plateau/roadContext.ts・road-segments.ts は車道の区間と標高の用意、plateau/bldgTile.ts は建物タイルの読み書き
  plateau/refit-walls.ts 切った壁へ店先・建物名看板・屋上広告を寄せる。plateau/refit-shells.ts は大型施設の外装とランドマークを同じ規則で切る
  test-r4-opus8-road-overlap.ts 建物×道路の判定・切り取りの検証（実データの再現例は plateau/fixtures/road-overlap.json）
  qa/r4-opus8-shots.mjs  建物タイルだけを差し替えて、代表地点を同じ構図で撮る
  qa/capture-points.ts  固定点撮影（G13）の道具。固定点8件の一覧・撮影URL生成・実写比較シート雛形（list / urls / url <id> / sheet。条件定義は apps/client/src/game/capturePoints.ts、詳細は docs/graphics.md の「固定点撮影」）
  plateau/extract_bridges.py PLATEAU の橋梁モデル（udx/brid）から橋の床版の高さ（bridge_decks.bin）を取り出す
  icons/make_icons.py    アプリのアイコンを作る（PWA・ファビコン、Android 用の元画像 apps/client/assets/、Windows 用 apps/client/build/icon.png / icon.ico）
  bench-expand.ts       範囲拡大（metro12／kanto1to3）を見越したデータ量・network.bin版1/版2・地形・構築メモリの計測と外挿見積もり（--networkでRoadNetwork構築も実測）
  release.mjs            実行ファイル成果物を GitHub Releases へ上げる（npm run release。下記「成果物を GitHub Releases へ上げる」）
  assets/build-tree-glb.mjs Free Game 3D Assets の樹木キットから街路樹の GLB（street-trees.glb。7樹種・LOD0〜2・葉アトラス）を作る（npm run assets:trees）
  assets/package.json      上の加工スクリプト用の依存（@gltf-transform・sharp。ゲーム本体のビルドには不要）
work/              元データ・一時ファイル置き場（git には入れない）
```

### 外部アセット（GLB・PBRテクスチャ等）

CC0等の外部アセットでグラフィックを強くするための仕組みです。現在差し替え済みなのは**街路樹だけ**で（Free Game 3D Assets の樹木モデル。上の「道路沿いの物」参照）、ほかの要素は手続き生成のままです。

- 置き場は `apps/client/public/assets/`（`models/`・`textures/`・`decals/`・`skybox/`）。既存の `public/data/` とは別系統です
- 「どの要素にどのアセットを使うか」は `apps/client/src/game/assets/registry.ts` の登録簿1か所で宣言します。要素ごとの接続点（街路樹・小物・信号・道路テクスチャ・スカイボックス等）と、未登録時のフォールバックは同ファイルの `ASSET_SLOTS` に棚卸ししてあります
- 読み込みは `apps/client/src/game/assets/loader.ts` の共通ローダー（GLTFLoader＋キャッシュ、スケール・向き・原点の正規化、InstancedMesh化の補助、PBRの色空間とタイル繰り返し）。起動時に先読みし、失敗した要素は手続き生成に戻ります
- 配線済み（登録すれば差し替わる）のは街路樹・植え込み・小物・信号の柱と灯器（全部品）・街灯・道路アスファルトの法線と粗さ・地面／歩道／コンクリートのPBR一式・スカイボックスです（このうち登録済みは街路樹。1つの GLB に複数の要素を入れて登録ごとに `nodePrefix` で抜き出せ、メッシュ名の末尾 `_LOD1`・`_LOD2` は詳細度の段として読まれます）。建物ファサード・車両・デカールは置き場と登録キーだけ用意してあり、差し替えには各要素側の切り出し作業が要ります。素材の出典は `/credits` と `apps/client/public/assets/LICENSES.md` に記録します
- 追加手順（置き場所、登録の書き方、スケール・向きの合わせ方、ライセンス記録、性能の目安）は `apps/client/public/assets/README.md` に、ライセンス台帳は同 `LICENSES.md` にあります。Free Game 3D Assets の素材には生成AIで作られたものが含まれるため、このゲームをストア等で公開・販売するときは、各ストアの規約に従って生成AIの使用を申告してください。アセットのバイナリファイルは Muse 経由ではpushできないため、Windows側の作業コピーで git に入れてください

### 必要なもの

- Node.js **22.18 以上**（`.ts` のツールやサーバーをそのまま実行するため）
- Python 3 と pyosmium（`pip install osmium`）… OSM の取り出しのときだけ。水面を作るときは shapely（`pip install shapely`）も要る
- Docker（サーバーを動かすとき。オンラインアカウントの MySQL + PHP も Docker で動かすため、ホストに PHP / MySQL / composer は不要）
- Android Studio（Android 版をビルドするとき）

### データを作る

`work/` に元データを置いてから実行します。

`npm run data:*` は共通ラッパー（`tools/run-data.mjs`）経由で実行され、コンソールに必ず状況が出ます。

- 開始時にコマンドと生成先、実行中は30秒ごとに経過時間、完了時は所要時間と生成ファイルのサイズ、失敗時は理由と終了コードを表示します。出力が空のまま終わることはありません
- Overpass 取得は区画の完了数（n/m区画）・累計件数、失敗時は「何回目／どのエンドポイントで失敗し、次にどのエンドポイントを試すか」、4分割して再取得するときも表示します（`tools/overpass.py` と店・建物名・建物種類の各スクリプト）。施設・小物POIはキーごとの取得も n/m で表示します
- Overpass のエンドポイントは `maps.mail.ru` → `overpass-api.de` → `overpass.private.coffee` の3つで、いずれも全世界カバーの公開インスタンスのため取得できる OpenStreetMap データは同じです（各インスタンスの更新の遅れが数分〜数時間ずれることはありますが、ゲーム用データ生成では問題にならない差です）。そのため失敗時は待たずに次のエンドポイントへすぐ切り替え、3つ全てで失敗したときだけ5秒（店・建物種類は10秒）待ってから再試行します
- Overpass 取得の負荷対策（2026-12-13、23区全域化で追加）: クエリごとに開始エンドポイントを回して3台に分散し、リクエスト開始間隔は全体で1秒以上空けます（`SHUTOKO_OVERPASS_MIN_INTERVAL` 秒で変更可）。並行数は既定2で `SHUTOKO_OVERPASS_WORKERS` で変更できます。429（rate limit）を返したエンドポイントは `Retry-After`（無ければ10分、`SHUTOKO_OVERPASS_429_COOLDOWN` 秒で変更可）の間使わず、残りのエンドポイントで試します。全てクールダウン中なら区画を細分化せず取得を打ち切るので、時間をおいて再実行してください。成功したクエリは `work/overpass-cache/` にキャッシュされ（既定7日、`SHUTOKO_OVERPASS_CACHE_TTL_HOURS` で変更、`SHUTOKO_OVERPASS_CACHE=0` で無効）、再実行では成功済み区画を再取得しません。店・建物種類は範囲の広さから区画数を決めるようになり（23区で8×9区画）、建物名も同じく最大で8×9区画・並行2が既定です
- スクリプトが成功扱いで終わっても生成ファイルが作られていない／更新されていない場合は、ラッパーが失敗として終了コード1にします
- Python は実際に動くインタプリタを探して使います。Windows では `python3` が Microsoft Store のエイリアス（何もせず終了する）になっていることがあり、そのまま使うと「出力なし・成功扱い」で終わってしまうため、実行前にバージョンを確認して `py -3` → `python` → `python3` の順で使えるものを選び、使った Python のパスとバージョンを表示します。明示したいときは環境変数 `SHUTOKO_PYTHON` に `python.exe` のパスを設定してください。run-data の外で `&&` でつなぐ後段（`data:street-lamps` のタイル分割段など）も素の `python3` は使わず、`tools/run-python.mjs` 経由で同じ解決を行います（2026-12-26、ENOMAIN で抽出成功後に後段の素の `python3` が Store エイリアスで終了コード1になったため）。この文書内の `python3 tools/...` という直接実行の例は、Windows では `python` か `py -3` に読み替えるか、`node tools/run-python.mjs tools/...` としてください。基本は `npm run data:*` の npm スクリプト経由が安全です
- 日本語の表示は Windows の cmd（cp932）でも落ちないよう、出せない文字は置き換えて表示します（`tools/progress.py`）
- 取得元が明確な場合は、開始時に取得元URLをそのままコピーできる形（URLだけの行）で表示します。Overpass は3エンドポイントのURLと、ブラウザで開いてJSONが返るか試せる `?data=` 付きGET URL（最初のクエリの例。実際の取得はクエリをPOSTし、最終的に失敗したクエリはそのGET URLも表示します）。国土地理院の標高タイルはURLの形（`https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/{z}/{x}/{y}.png`）と最初の1枚の例を表示し、取れなかったタイルはそのURLを表示します。取得元がローカルファイル（Geofabrik の関東 `.osm.pbf`、PLATEAU CityGML の zip、JARTIC の zip、`--input` で渡すJSON等）の場合は、そのパスを表示します（外部URLからは取得しません）

| 置くもの | 置き場所 |
|---|---|
| PLATEAU 東京都23区 CityGML の `udx/bldg/*.gml`（使う範囲だけ） | `work/plateau/bldg/` |
| PLATEAU 東京都23区 CityGML の zip（`13100_tokyo23-ku_2022_citygml_1_2_op.zip`。橋梁モデル `udx/brid` をそのまま読む。なくても作れる） | `work/` |
| PLATEAU 拡大先自治体（川崎・横浜・さいたま・和光・新座・草加・越谷・八潮・市川・船橋・千葉）の CityGML zip と展開した `udx/bldg/*.gml`（**都区内分だけでは足りないため自治体ごとにダウンロードが必要**。入手可否・年度・zip名は `tools/plateau/sources.json` の登録簿で管理） | `work/plateau/sources/<id>/` |
| JARTIC 交通規制情報の神奈川県・千葉県・埼玉県分（拡大時に必要。ファイル名は入手時に登録簿へ実名で記録） | `work/` |
| Geofabrik の関東 `.osm.pbf` | `work/` |
| JARTIC 交通規制情報（拡張版標準フォーマット）の東京都分 `typeD_tokyo.zip`（なくても作れる） | `work/` |

```bash
npm install

# OSM から道路を取り出す（ファイル名は手元のものに合わせる）
python tools/osm/extract_osm.py work/kanto-261207.osm.pbf work/osm/c1_area.geojson

# 八重洲線・KK線を復活させる場合（2025-01-01時点の高速道路だけ差分追加。環二トンネルはそのまま）
# Overpass attic が混雑して取れないときは、古い関東PBFから作ったGeoJSONを --old-geojson で渡す
npm run data:revive-yaesu-kk
# → work/osm/c1_area_revived.geojson を build-network の入力にする（下記 data:road の入力差し替え）

# JARTIC の交通規制から、範囲内の分だけ取り出す（zip のまま読める）
npm run data:jartic

# 海・川の水面を作る（Overpass API から取得するので元データは要らない）
# 出力はタイル分割形式 data/water/（manifest.json・tiles/・coarse.json）
npm run data:water
# 既存の旧 water.json をタイル形式へ変換するだけなら:
#   python3 tools/osm/split_water_tiles.py apps/client/public/data/water/water.json

# 地形の標高を作る（水面が先に要る）
npm run data:terrain
# 一都三県など広い範囲では、続けてタイル形式へ分割する（heightmap.bin が入力。
# 分割後の tiles/ をgitへ入れ、heightmap 本体は道路・鉄道生成用に手元へ残す）
npm run data:terrain-tiles

# PLATEAU の橋梁モデルから、橋の床版の高さを取り出す → work/plateau/bridge_decks.bin（約10秒）
npm run data:bridges

# PLATEAU 元データの棚卸し（拡大先自治体分がローカルに揃っているか確認。不足一覧が出る）
npm run data:plateau-inventory
# プロファイル指定・生成前ゲート（不足で終了コード1）:
#   node tools/plateau/inventory.ts --profile metro12 --strict

# 道路ネットワークと建物タイルを作る → apps/client/public/data/
# （道路の高さは、地形の標高と橋の床版の高さを使ってここで決める。先に data:terrain と data:bridges を実行しておく）
# 最後に道路と建物のすき間（road/setback.bin）も測る（npm run data:setback だけでもやり直せる。約5秒）

# 交差点名の英語表記だけを入れ直す（道路の形・高さは変えない）
python3 tools/osm/extract_osm.py work/kanto-xxxx.osm.pbf work/osm/c1_area.geojson --signal-names
npm run data:signal-names
npm run data

# 生成後の高さ離隔の検査（立体交差・横重なりの未解決一覧。全域は約20〜50秒）
node --max-old-space-size=8192 tools/road/audit-heights.ts --top 50 --json audit.json

# 鉄道の線路を作る（同じく Overpass API から取得）
# 23区全域の rail.json を作り直すときは SHUTOKO_AREA=tokyo23 を付けること。
# 付け忘れると既定 current 範囲（約16.3×17.8km）になり、道路・水面・駅は
# 23区全域なのに線路だけその約24%の面積で上書きされて、全体地図の端から
# 線路が欠ける（2026-12-22に実際に起きた）。そのため extract_rail.py は
# 既存 rail.json より bbox が縮む生成を、取得前に止めて上書きしない
# （範囲プロファイルと既存・新規 bbox をログに出す）。意図して狭い範囲へ
# 戻す場合だけ、スクリプトへ直接 --allow-shrink を付ける:
#   python3 tools/osm/extract_rail.py apps/client/public/data/rail/rail.json --allow-shrink
SHUTOKO_AREA=tokyo23 npm run data:rail

# 駅の場所と名前を作る（地図表示用。同じく Overpass API から取得）
npm run data:stations

# 土地利用（公園・農地・工業地帯などの色分け）を作る
npm run data:landuse

# 土地利用・鉄道をタイル形式（manifest.json / tiles/ / coarse.json）へ切り分ける
# landuse.json / rail.json を作り直したら続けて実行する（docs/r4-muse41.md）
python3 tools/osm/split_landuse_rail_tiles.py

# 公園・緑地・運動場の内部構造データ（data/parks/）を作る
# 範囲は SHUTOKO_AREA のプロファイルに従う。同梱分は tokyo23 で生成済み。
# 一都三県全域は SHUTOKO_AREA=metro-expanded npm run data:parks（長時間）
npm run data:parks

# 店の場所（看板・店先の表示用）を作る
# 続けて店先を沿わせる建物の壁（shops/fronts.json）も決める（建物タイルと道路が先に必要。npm run data:shop-fronts だけでもやり直せる）
npm run data:shops

# コインパーキング（地面・白線・会社看板）を作る
npm run data:parking

# 施設名看板用データ（学校・郵便局・警察・病院・銭湯・映画館・公園・神社仏閣・オフィス等）を作る
npm run data:facilities

# ガソリンスタンド・自動車ディーラー・整備工場を作る
npm run data:auto

# 小物 POI（ポスト・ベンチ・自販機・バス停などの実位置）を作る
npm run data:poi

# 実位置街灯（OSM highway=street_lamp）を作る（2026-12-26追加。未生成でも従来の等間隔街灯で動く）
npm run data:street-lamps

# 建物タイルへ航空写真の平均色 trailer を付ける（P5、2026-12-26追加。tools/plateau/aerial-tint.ts＋aerial_tile_pixels.py、python3+Pillow が必要。
# 写真タイルは work/aerial-cache に保存して再利用し、色付け済みタイルは飛ばすので中断・再開できる。road-overlap 等の後処理より後に、データ生成の最後に実行すること。
# 未生成でも手続き色で動く。出典＋加工注記はクレジットページに表示済み）
npm run data:aerial-tint

# 大型施設の建物全体外装の対象棟を決める（店・建物名データと建物タイルが先に必要）
npm run data:large

# ランドマークと大型施設の外装を、建物の足元と道路に合わせる → apps/client/src/game/world/landmarkFit.ts
# （landmarkRegistry.ts・道路ネットワーク・建物タイル・large.json を変えたら実行する。約1分）
npm run data:landmarks

# 繁華街のビルの屋上に置く広告塔の配置を決める → apps/client/public/data/buildings/billboards.json
# （店・建物タイル・道路ネットワーク・large.json が先に必要。約12秒。2026-12-14 実行で1,320基・約74KB）
npm run data:billboards

# OSM の building タグから建物の種類を作る（建物の用途推定用）
npm run data:building-types

# OSM の building＋name タグから建物名を取得し、続けて看板の配置（buildings/signs.json）も決める
# （Overpass API から取得。混んでいると時間がかかる。配置だけやり直すなら npm run data:building-signs）
npm run data:building-names

# 未取り込み候補14カテゴリをまとめて取得する → apps/client/public/data/extras/*.json
# （送電鉄塔・橋名/トンネル名・踏切/ホーム・バス停/バス路線・地下鉄・地名・スポーツ面・
#   店施設属性・駐車場属性/区画・自転車歩行者網・barrier・小さい取りこぼし・建物属性・道路属性。
#   Overpass API から取得。2026-12-13 実測で約17分・合計188,961件・約40MB。
#   一部だけなら python3 tools/osm/extract_extras.py apps/client/public/data/extras --only power,bus）
npm run data:extras

# extras/attributes-*.json から opening_hours だけを切り出す → extras/opening-hours.json
# （営業時間で店の明かりを点け消しする用。data:extras で attributes を作り直したら続けて実行）
npm run data:opening-hours

# 住所引き用データ → extras/address.json
# （座標→住所「都県＋市区町村＋町名」引き用。一都三県全体分は関東PBFから
#   行政界の内包判定で作る。pip install osmium が必要で、約1分半）
python3 tools/osm/extract_address.py --pbf work/kanto-xxxx.osm.pbf
# extras/place.json＋近傍住所点（misc）の多数決でも作れるが、範囲は
# extras の取得範囲（23区＋近隣）までで、一都三県版を上書きしてしまう
npm run data:address

# 首都高の出入口・JCT の出口番号と英語名を取得する → apps/client/public/data/extras/exits.json
# （Overpass API から取得。出口看板の「出口 502」「Iidabashi」用。約20秒）
npm run data:exits

# 行政界ポリゴン → extras/boundaries.json
# （カントリーサインの境界位置と、東京都道だけガードレールを緑にする判定用。
#   道路データと同じ範囲で生成する。Overpass API から取得、約1分）
SHUTOKO_AREA=tokyo23 npm run data:boundaries

# 範囲拡大時（metro-expanded 等）は、Overpass取得の代わりに関東PBFから
# 各抽出スクリプトの --input 用JSONをまとめて作る（2026-12-23追加。
# Overpassは区画数に比例して重く、ミラー混雑で詰まるため。pip install osmium が必要。
# 範囲は SHUTOKO_AREA の context。--only shops,extras,exits 等でステップを絞れる）
SHUTOKO_AREA=metro-expanded python3 tools/osm/pbf_inputs.py work/kanto-261207.osm.pbf work/metro-expanded/pbf-inputs
# → work/metro-expanded/pbf-inputs/ に shops.json / facilities.json / auto.json / poi.json /
#   parking.json / building-types.json / building-names.json / extras-geom.json /
#   extras-center.json / exits.json / rail.json / water.json / landuse.json /
#   stations.json / boundaries.json ができる。各抽出スクリプトへ --input で渡す
#   （extras だけ --input-geom と --input-center の2つ。opening-hours は extras の
#   attributes から切り出すだけなので入力は要らない）。例:
SHUTOKO_AREA=metro-expanded python3 tools/osm/extract_shops.py work/metro-expanded/shops.json --input work/metro-expanded/pbf-inputs/shops.json
SHUTOKO_AREA=metro-expanded python3 tools/osm/extract_building_types.py work/metro-expanded/osm-buildings.json --input work/metro-expanded/pbf-inputs/building-types.json
SHUTOKO_AREA=metro-expanded python3 tools/osm/extract_building_names.py work/metro-expanded/building-names.json --input work/metro-expanded/pbf-inputs/building-names.json
SHUTOKO_AREA=metro-expanded python3 tools/osm/extract_exits.py work/metro-expanded/exits.json --input work/metro-expanded/pbf-inputs/exits.json
SHUTOKO_AREA=metro-expanded python3 tools/osm/extract_extras.py work/metro-expanded/extras --input-geom work/metro-expanded/pbf-inputs/extras-geom.json --input-center work/metro-expanded/pbf-inputs/extras-center.json
# タグ条件・要素の形（center/geometry/members）・範囲判定は各スクリプトの
# Overpassクエリに合わせ、タグだけ受け取る側が読むキーに絞る（建物way等の
# 件数が多いもので入力JSONとメモリを膨らませないため。出力は変わらない）。
# PBFに無い構成点・メンバーは欠けた形で出し、件数を最後に警告表示する

# 街路樹の GLB を作る → apps/client/public/assets/models/tree/street-trees.glb
# （Free Game 3D Assets から樹木キット6つを work/assets/freegame3d/ に取得し、
#   7樹種を抜き出して LOD0〜2・葉アトラスつきの1ファイルにする。加工用の依存は
#   tools/assets/ にだけ入る。キットの取得にネット接続が要る。約1分）
npm run assets:trees

# OSM の料金所ノードを道路ネットワーク（network.bin。なければ network.json）と照合して料金所の表を作る
# → apps/client/src/game/world/tollBoothsData.ts と extras/toll.json
# （道路ネットワークを作り直したら続けて実行）
npm run data:toll

# 高架・JCT の構造物を PLATEAU が建物として拾った棟の表を作る
# → apps/client/src/game/world/roadStructuresData.ts
# （道路ネットワークか建物タイルを作り直したら続けて実行。約15秒）
npm run data:road-structures

# 車道にはみ出した建物の切り取り（data:road か data:bldg を作り直したら必ず実行。約3分）
npm run data:road-overlap        # 数えるだけ（一覧は work/r4-opus8/report.json）
npm run data:road-overlap:write  # 建物タイル・店先・看板・大型施設・ランドマークを書き換える
```

- `extras/*.json`（`npm run data:extras`）は、2026-12-13 の棚卸しで挙がった未取り込み候補14カテゴリの取得済みデータです。内訳は送電鉄塔等704件、橋名・トンネル名6,211件（bridge:name 668・tunnel:name 84・名前付き橋/トンネル区間5,459）、踏切・ホーム6,131件（踏切657・ホーム5,474。public_transport=platform を含む）、バス停・バス路線5,374件（バス停4,659・路線715）、地下鉄1,785件（線1,118・駅599・路線68）、地名1,960件、スポーツ面2,610件、店・施設属性41,727件（opening_hours / brand / operator / name:en / wikidata のいずれかを持つ shop/amenity 等。中心点のみ）、駐車場属性・区画4,251件、自転車・歩行者網17,717件（steps 8,493・cyclewayタグ3,749・pedestrian 2,689・sidewalkタグ2,443・cycleway 343。footway 全件は重いため含めない）、barrier 9,066件、小さい取りこぼし30,954件（住所19,824・入口3,504・消火栓/消火器等・無名の神社仏閣/公園/史跡/オフィス等・広告物・ヘリポート・路上盤・監視カメラ等。中心点のみ）、建物属性13,858件（building:part 11,175・色/屋根形状/素材2,683）、道路属性46,613件（surface 46,257・turn:lanes 356）です。形式はカテゴリごとに `{"items": [{"id", "t"（n/w/r）, "k"（種別）, "x", "z"（代表点）, "pts"（線・面の外形、1.5m簡略化）?, "lines"（relation の構成線）?, "stops"（路線の停留所点列）?, "tags"（描画・検索に使う分だけ）}]}` で、件数とファイル一覧は `extras/index.json` にまとめています。1.6MBを超えるカテゴリは `{カテゴリ}-01.json` 等に分割します（大きいJSONはpushが413になるため。橋名・トンネル名だけは分割前にpush済みのため単一ファイルのままです）。**描画側は地下鉄（地図の拡大表示）とバス停（ポール＋名前入り看板）と、attributes の opening_hours を切り出した opening-hours.json による店・施設の明かりの点け消しと、地名・住所点から作った address.json による抜き打ちイベントと配達／タクシー依頼の住所表示だけ実装済みで、残りは未実装です**（残りはデータだけ先に用意し、将来の描画・検索・MOB に使う前提。読まない分は初期読み込み量に影響しません）
- 地形の標高（heightmap.json）がないまま道路を作ったときは、道路の高さは「地面からの高さ」のまま出力され、ゲームが読み込み時に地形を足します（以前の方式）
- 橋の床版のデータ（bridge_decks.bin）がないときは、OSM のタグからの推定と立体交差の条件だけで高さを決めます

#### 取り出す範囲

範囲の定義は `tools/area.json` の1か所に集約しています（Python は `tools/area.py`、TypeScript は `tools/area.ts` が読みます）。プロファイルは6つで、既定（`defaultProfile`）は旧範囲 `current` のままですが、本番の現行範囲は `metro-expanded` です（下記の注意参照）。

| プロファイル | road（道路・JARTIC） | context（水面・地形・鉄道・駅・土地利用・店・建物種類・建物名・駐車場・施設） |
|---|---|---|
| `current`（既定） | 北緯35.600〜35.750・東経139.660〜139.805（池袋〜自由が丘、東は両国・豊洲まで） | 北緯35.595〜35.755・東経139.655〜139.835（端で地面や水面が切れて見えないよう道路より少し広い） |
| `tokyo23`（23区全域） | 北緯35.53〜35.82・東経139.56〜139.92 | 北緯35.525〜35.825・東経139.555〜139.95（現在の余白を付けた値） |
| `tokyo-all`（東京都内全域・2026-12-22追加） | 北緯35.53〜35.90・東経138.94〜139.92（東京23区＋多摩地域30市町村。伊豆・小笠原諸島は除く。矩形のため埼玉・神奈川・山梨の一部も含む） | 北緯35.525〜35.905・東経138.935〜139.95 |
| `metro-expanded`（2026-12-22追加、2026-12-23に本番投入済みの現行範囲） | 北緯35.30〜36.00・東経138.92〜140.30（東京23区＋多摩地域30市町村＋埼玉11市＋千葉9市（市原・袖ヶ浦・木更津含む）＋神奈川4市。東京湾アクアラインは川崎〜木更津を範囲に含め、木更津側の接続先まで対象にした。矩形のため対象外の市町村も一部含む） | 北緯35.27〜36.03・東経138.89〜140.33 |
| `metro12`（首都圏12都市圏・準備用） | 北緯35.34〜35.98・東経139.46〜140.22（川崎・横浜・大宮・浦和・和光・新座・草加・越谷・八潮・市川・船橋・千葉を含む。23区全域の次の拡張段階） | 北緯35.33〜35.99・東経139.44〜140.25（道路範囲へ約0.01〜0.03度の余白） |
| `kanto1to3`（一都三県・準備用） | 北緯34.60〜36.32・東経138.68〜140.90（東京都・神奈川県・千葉県・埼玉県の本土。伊豆・小笠原諸島は除く） | 北緯34.55〜36.37・東経138.63〜140.95（道路範囲へ0.05度の余白） |

- 以前は `extract_osm.py` の範囲だけがC1周辺（北緯35.625〜35.715・東経139.715〜139.805）のままで、実データより狭く、再実行すると道路範囲が縮んでしまう不一致がありました。共通化で解消済みです（現在の範囲で再生成すれば従来データと同等になります）
- 23区全域で生成するときは、環境変数 `SHUTOKO_AREA=tokyo23` を付けます（PowerShell では `$env:SHUTOKO_AREA='tokyo23'`、戻すときは `Remove-Item Env:SHUTOKO_AREA`）。各スクリプトの引数は従来どおりです。`tokyo-all` / `metro12` / `kanto1to3` は `status: "preparation"`（準備用）で、`metro-expanded` は `status: "production"`（2026-12-23に一都三県として本番投入済みの現行範囲。道路1,799,929本・PLATEAU46/54自治体＋OSM補完241,947棟・建物5,938,293棟・protocol 2）です。いずれも都市・都県一覧（`cities` / `prefectures`）を持ちます。**注意: `tools/area.json` の `defaultProfile` は今も `current`（C1周辺の旧範囲）のままです。** 本番データを再生成するときは必ず `SHUTOKO_AREA=metro-expanded` を付けてください。付け忘れると範囲が縮んだデータで上書きしかねません（rail.json には縮小ガードがありますが、他の生成物全てにあるわけではありません）。全データ取得・生成は Windows 側（D:\Shutoko、関東PBFと PLATEAU 元データがある場所）で上のコマンド一式を回して行います。PLATEAU は入手可能な46自治体が揃い、不足は建物なし8市ちょうどです（無い自治体は建物なしでも変換が壊れません。建物の無い地域は地図でグレーアウトし、配達・タクシー・ゲリライベントの目的地から外します。docs/world.md 参照）。道路は関東PBFからのローカル抽出（extract_osm.py）を正とし、従来 Overpass 取得だったもの（店・施設・駐車場・建物種類/名・extras・出口・水面・鉄道・駅・土地利用・行政界等）は、2026-12-23から関東PBFから入力JSONを作って各スクリプトの `--input` へ渡す方式（`tools/osm/pbf_inputs.py`。建物種類・建物名・出口にも `--input` を追加）を正とします。Overpass 取得は差分確認程度にし、進捗・件数・失敗と生成ファイルの有無をコンソールで確認します。生成物（network.bin 等の巨大データ）は git へ直接入れるか zip で渡して Windows 側からコミットします。範囲が23区の数倍になるため、生成前に下記「範囲拡大を見越した軽量化と見積もり」の前提（タイル遅延読み込み等）も確認してください
- 東京都内全域（`tokyo-all`）は2026-12-22に、埼玉・千葉・神奈川へ広げる前に東京都内だけを生成・計測するために追加しました。PLATEAU多摩分は未入手のため、建物は23区分だけが既存で、多摩は建物なしでも変換・生成が壊れない形です。生成物は本番へ入れず、まず `work/tokyo-all/` 等へ出して件数・サイズ・構築メモリを測ってから投入を判断します。地形の標高は heightmap の int16（cm単位）の上限に合わせて320mで頭打ちにします（従来80m。多摩の山地が平らになるため。320mを超える山地はなお頭打ちです）。2026-12-22に `work/tokyo-all/` へ試し生成済みです（本番データは未変更・未push）。context系（鉄道・水面・駅・土地利用・行政界）はOverpassだと230区画で鉄道だけでも約70分かかる見込みだったため、関東PBFから入力JSONを作って各スクリプトの `--input` へ渡しました（駅・行政界にも `--input` を追加）。この入力JSON作りは2026-12-23に `tools/osm/pbf_inputs.py` として全ステップ分（店・施設・駐車場・建物種類/名・extras・出口を含む）へ一般化し、建物種類・建物名・出口にも `--input` を追加しました。結果は道路エッジ943,742本・点187,043個・network.bin 40,101,592バイト（版2、gzip 28,730,314バイト）、RoadNetwork構築5.9秒・ヒープ増分約1,666MB（復号済みデータ保持込み）でした。地形は4590×2109・heightmap.bin 38,721,430バイト、鉄道15,191区間、水面3,314面、駅712件、土地利用94,430面、行政界124件です。build-networkは既定ヒープで落ちるため `node --max-old-space-size=16384` が必要でした。現行の全件常駐方式ではメモリが重く、本番投入にはタイル／地域単位の遅延読み込みが前提になります
- 土地利用・鉄道・水面・駅の Overpass 取得は、店・建物種類・建物名と同じ区画分割方式です（`tools/overpass.py`。現在の範囲で4×4区画、23区で8×8程度に自動で増え、失敗した区画は4分割して再試行し、区画の境目をまたぐ要素はIDで重複を除きます）
- 範囲を変えたら、上のコマンドをすべてやり直してください（道路の高さは地形を使うので、地形 → 道路の順）。一部だけ古い範囲のデータと混ぜると不整合になります。実際に2026-12-22の再生成で `SHUTOKO_AREA=tokyo23` を付け忘れたとみられる鉄道（rail.json）だけが既定 current 範囲（約16.3×17.8km、23区 context の約24%の面積）になり、道路・水面・駅は23区全域なのに全体地図の端から線路が欠けました。描画側（railLayer.ts）は rail.json 全体を無条件に描くため、原因はデータ範囲だけです。再発防止として `extract_rail.py` は、範囲プロファイルと既存・新規 bbox（kmつき）をログに出し、既存 rail.json より bbox が縮む生成（1辺でも内側へ寄る場合）は取得前に止めて上書きしません。意図して狭くする場合だけ `--allow-shrink` を付けます。既存ファイルが無い・bbox が読めない場合は警告のみで進めます（初回生成・作り直しを止めないため）。判定は `tools/test-extract-rail.py` で検証します。2026-12-23に `SHUTOKO_AREA=tokyo23` で再生成し、rail.json は bbox 南35.525・西139.555・北35.825・東139.95、10,534区間・3,907,407バイトになりました（旧 current 版は6,308区間・2,090,703バイト。駅441件のうち線路点から400m以内にあるのは223件→438件）。この再生成は Overpass 取得（72区画）が遅かったため、関東PBFから `tools/osm/pbf_inputs.py --only rail` で入力JSONを作り、`extract_rail.py --input` へ渡す経路（上記のとおり2026-12-23から正とする方式）で行いました
- 建物は `work/plateau/bldg/` に置いた gml がすべて変換されます（今の範囲は 258 ファイル・約 74 万棟、うち LOD2 は約 3 万棟）。範囲にかかる 3次メッシュ（1km 四方）の番号を出して、23区の zip からその分だけ取り出してください（約 7GB）。拡大先自治体分は `work/plateau/sources/<id>/udx/bldg/` に自治体別に置き、入力を `work/plateau/sources` にすると配下の `udx/bldg` だけを再帰的に変換します（`udx/brid` 等は拾いません。同名メッシュファイルが複数自治体にあっても変換キャッシュは相対パスで分かれるため衝突しません）
- 変換結果は `bldg/`（LOD1、約 42MB）と `bldg2/`（LOD2、約 104MB）に出ます。途中結果は `work/plateau/cache/` に残るので、時間切れで止まっても続きから変換できます（`--max-seconds 秒` で時間制限）

#### 道路データの形式（network.bin）

道路ネットワークは `network.bin`（形式は `packages/shared/src/networkCodec.ts`）で出力します。2026-12-16に、川崎・横浜・大宮・浦和・和光・新座・草加・越谷・八潮・市川・船橋・千葉への拡大を見越して**版2**へ移行する形にしました（読み込みは版1・版2の両対応、書き出しは版2のみ）。

- 版1はエッジ1本の固定部だけで59バイトあり、23区全域（464,247本）で54,236,043バイト（gzip約23.4MB）でした。版2は整数をすべてvarintにし、座標をcm単位に量子化して差分で書き（誤差は最大5mm。現行データはcm丸め済みのため往復誤差0）、実行時に同一性判定にしか使わないOSMノードIDを出現順の連番へ置き換え、名前・路線番号・行き先・規制時間帯は有るものだけ書きます。実データでは19,635,893バイト（版1の36.2%、gzip約14.1MB）になりました。復号時の折れ線も `number[]` ではなく大きな `Float32Array` の切り出しで返し、一時ヒープを抑えます
- **新しい版2の network.bin は古いクライアント／サーバーでは読めません。** クライアント・サーバー・データを揃えて更新してください。新しいコードは版1も読めるため、先にコードを反映し、その後にデータを版2へ差し替える順序が安全です
- 再生成なしで移行する場合は、Windows側 `D:\Shutoko` で最新を取り込んでから `npm run data:network-convert` を実行します。`network.json` があればそれを、なければ既存の版1 `network.bin` をその場で版2へ書き換えます（件数一致を検証してから書きます）。`npm run data:road` / `npm run data:signal-names` で作り直した場合も版2を出力します
- バイナリファイルは Muse 経由ではpushできないため、版2 network.bin の git 投入はWindows側の作業コピーで行ってください。投入前にファイルサイズが約19.6MB（23区全域の場合）になっていることを確認してください

#### 遅延読み込み（全域化に向けた準備）

データ合計は23区全域の実績で約431MB（6,290ファイル。建物タイル約206MB、extras約86MB、道路約54MBを含む）です。初回に全部は読まず、次の形にしています。

- **建物**はタイル（500m）単位の遅延読み込み・破棄（従来どおり）。LOD2も同じ
- **道路ジオメトリ**は1kmタイル単位の遅延生成・破棄です。起動時はエッジと交差点をタイルに割り振るだけで、ジオメトリは近づいたタイルだけ作ります（初回とジャンプ直後は周りをまとめて、通常移動では近い順に1回の更新で2タイルまで）。表示範囲+1.5kmより遠ざかったタイルはジオメトリを破棄し、戻ってきたら作り直します。壁の当たり判定・案内看板が使う道路レイアウト（RoadLayout）は索引だけ最初に作り、エッジごとの計算は初回参照時に遅延します（2026-12-24。常駐全件の即時計算は約15.5秒かかっていました）
- **道路ネットワーク**はタイル分割・遅延読み込みに対応しました（2026-12-22）。`npm run data:network-tiles` で network.bin を2kmタイル群＋粗い全体グラフ（motorway/trunk/primary/secondary＋link、信号・一時停止・方向規制の全域分入り）へ分割し、`data/road/tiles/manifest.json`・`coarse.bin`・`tile_{tx}_{tz}.bin` を出します。クライアントは manifest があれば粗グラフ＋中心半径3,500mのタイルだけを読み込んで部分構築し（エッジ／ノード／逆向きエッジのIDは全域のままなので、サーバーMOBのエッジIDと一致します）、manifest がなければ従来どおり network.bin 全域読み込みにフォールバックします。**連続走行・ジャンプの画面なし先読み（2026-12-24）**: 常駐中心から離れてもページは再読み込みしません。同じ RoadNetwork へ、進行方向・現在地・目的地・ジャンプ先まわりの詳細タイル（2km）を裏で取得し、1フレーム予算（メモリ段階で2〜5ms）で少しずつ統合します（`apps/client/src/game/regionStream.ts`、`RoadNetwork.addEdgesSteps`/`evictEdges`、`extendJunctions`/`evictJunctions`）。統合後は交差点形状・道路索引・路面・信号柱・中央分離帯警告・案内/規制標識・小物・全体地図の索引を増分更新し、遠ざかった詳細タイルだけを保持半径・キャッシュ上限で破棄します（粗グラフは破棄しません）。配達・タクシー・ナビ・自動運転・高速入場地点はメモリ上の状態のまま途切れず、経路・目的地・追従先・ジャンプ先は破棄から保護します。遠方ジャンプ・遠方目的地のナビ/自動運転・追従は、現在の画面を止めず小さな表示だけ出して目的地まわりを準備し、揃ってから瞬間移動／経路探索します。先読みが追いつかない間は小さな「道路データを先読み中…」表示と表示半径0.85倍の遠方簡略化だけで、速度制限も初回読み込み画面も出しません（粗グラフの幹線は常駐し、詳細は後から埋まります。取得失敗は15秒の間隔を置いて再試行し、ジャンプ準備は20秒で諦めてその場に留まります）。信号の位相は方位軸で正規化し、タイル到着順で全域構築と逆転しないようにしました。ただし境界付近の信号オフセット・青時間・連動や中心線ずらし等の派生属性は全域構築と完全には一致しない場合があります（既存の常駐信号の色は急に変えないため、後から来た詳細で既存の位相・オフセットは書き換えません）。ジャンプ直後の重さとワープ先未描画への対策（2026-12-24）: 統合完了時の増分更新（交差点・索引・路面・信号・標識・小物）は予算外で一括実行せず、段階に分けた待ち行列を1フレーム予算（フレーム余力で調整）・近いタイル順で消化します。1回の統合 step で完了させるタイルも1枚までにし、ジャンプ直後は先読み半径を2,600mから約30秒かけて通常半径へ広げ、旧地域の破棄も小さく刻みます。周りの読み込み17系統もジャンプ直後に一斉消化しません。遠方ジャンプは目的地エッジが粗グラフで常駐していてもすぐには移らず、詳細タイルの統合完了（統合開始時点では完了扱いにしません）と統合後の索引・描画更新、移動先の路面・建物・地形の先行描画が終わってから瞬間移動します。準備中の「道路に戻る」は受け付けません。ジャンプ準備の固まり修正（2026-12-24 本番）: 準備完了後に `jumpTo` を呼ぶと600m超判定で準備を最初からやり直し、完了→再準備を繰り返して表示のままブラウザごと固まっていたため、準備済みフラグ（`prepared`）で再準備に入らないようにし、失敗時も保留と表示を必ず片付けます。あわせて統合後ジョブは段階の中も小分けにし（交差点再計算は `extendJunctionsSteps` のジェネレータ、常駐走査・信号/中央分離帯警告の投入は件数刻み、案内標識は常駐全走査ではなく近傍候補だけを見る）、移動先の先行描画（路面・建物・地形）は系統ごとにフレームを空けます。検証は `node tools/test-jump-prepare.ts`（再準備に入らない配線、分割版と同期版の交差点数一致、1ステップの上限）です。検証は `node tools/test-region-stream.ts`（合成グリッドで部分構築→タイル追加が全域構築と next/prev・信号有無/位相・一時停止・方向規制・trim/stopEnd 一致、破棄後の宙ぶらりん無し、24km模擬で常駐が有界、ジャンプ先準備が統合完了まで解決しないこと、1 step で完了するタイルが1枚まで）です。合成24km模擬の実測例: 統合70タイル・合計約3.6秒（1枚平均約51msを予算で刻む）、常駐最大3,399本（全域7,320本の半分未満）、破棄累計1,853本。ヒープ増分はGC依存で参考値です。実データ・実画面での高速走行・遠方ジャンプ確認は別途必要です。**地域再読み込み・手動リロード・プレイ画面の出入りをまたぐ状態引き継ぎ（2026-12-23）**: 配達・タクシーの提示中/受注中案件、ナビ目的地と自動運転中かどうか（自動運転は経路を引き直して再開し、速度も引き継ぎます。手動運転では止まった状態から再開します）、高速の入場地点（降りたときの料金精算の起点）、カメラ・ライト・ウィンカー/ハザード、運転コインの蓄積、チャットクールダウン、メモリ劣化段階を、版つき形式（`shutoko.regionResume.v1`、有効期限15分、別アカウント・壊れた保存は捨てる）で sessionStorage へ残し、復元します（`apps/client/src/game/regionResume.ts`）。報酬に直結する仕事の状態（基本報酬・モード・集荷済みか・経過時間・違反/事故件数・自動運転使用）はクライアント保存を信用せず、`/me/state` の `delivery.currentJob`（サーバーDBの `jobs` が正）と id で照合してサーバーの値で上書きします。クライアント保存は地点の詳細（edgeId・s・高さ・住所）だけに使います。自動運転使用は受注中に `POST /me/jobs/{id}/auto` でサーバーへ単調に申告し、再読み込みで70%減額を回避できないようにしました。タブを閉じて開き直した場合も、受注中の仕事はサーバーの現在仕事から復元します（地点は座標から近くの道路へ寄せます）。復元時はナビ・配達の目的地まわり半径700mのタイルも追加常駐させ、目的地エッジが常駐外で経路探索が失敗しないようにします（`NetworkTileLoader.ensureAreas`）。他プレイヤー追従・視点（切断・ID再割り当てがあり得る）、抜き打ちイベント（サーバーが途中参加者へ再通知）、チャットフィード（履歴はサーバー側）は引き継ぎません。手動リロード・プレイ画面の出入りでは従来どおりこの引き継ぎを使います（通常走行・ジャンプでは再読み込みしません）。あわせて一都三県で弾かれていたサーバー側の上限を広げました: 座標の妥当範囲20km→120km（現在位置保存・配達依頼登録）、配達経路距離50km→300km、見込み時間2時間→6時間、高速料金の直線距離上限60km→250km。直線距離との整合・発行間隔・最速到達時間の検証は従来どおりです。検証は `node tools/test-region-resume.ts` と `node tools/test-network-tiles.ts`（ensureAreas 分）です。サーバーは従来どおり全域 network.bin を使うため、元の network.bin は残してください（オフラインWorkerは2026-12-25からタイル部分構築。manifestが無い場合だけ全域構築へフォールバックします）。23区実データの計測では、タイル279枚・分割後合計26.2MB（元19.6MB、境界重複約3.2%）、粗グラフ41,436本・4.33MB、中心付近の常駐は半径3,500mで16〜18タイル・約6.7万本（全域464,310本）で、Node実測の構築ヒープ増分は全域約752MB→部分構築約168MB（分割済み全タイルを保持したままの計測なので実クライアントはこれ以下）、構築時間は約12.2秒→約4.6秒でした。注意: 部分構築では信号連動位相や境界付近の中心線ずらし等の派生属性が全域構築と完全には一致しない場合があります（常駐半径と粗グラフで緩和）。生成時に派生属性をタイルへ焼き込む方式は将来課題です
- **部分構築では全域IDを配列添字に使わない（2026-12-24）**: タイル部分構築では常駐エッジの添字と全域IDが一致しません。`findMedians` の格子と `packJunctions` の `armEdge` が全域IDを `edges` の添字として引いていたため、スタック溢れ対策後に読み込みが交差点構築まで進むようになった一都三県データで `Cannot read properties of undefined (reading 'xs')` となり、省メモリ（低画質）でも起動できませんでした。格子には候補配列の添字、`armEdge` には `net.edges` の添字を入れるよう直し、同根だった MOB 描画（スナップショットの全域IDを `allEdges` 添字で引いていた）とベンチマーク経路探索も全域ID引き（`allEdgeById` / ID→エッジMap）へ揃えました。回帰テストは `tools/test-network-tiles.ts` の疎な全域ID（1000〜1005）・部分構築ケースです。今後も `edges[id]` / `allEdges[id]` の形は、全域構築で添字=IDが保証される場合以外は使わないでください
- **巨大配列の `push(...配列)` 禁止（2026-12-23）**: スプレッド push は要素数ぶん関数引数としてスタックを使うため、V8 の引数上限（実測約12.5万）を超えると `Maximum call stack size exceeded` で落ちます。一都三県投入直後、粗グラフの全域 points 226,558件を `mergeNetworkData` で `points.push(...d.points)` していたため、省メモリ（低画質）でも読み込み自体が失敗しました（facilities 153,123件の同型も catch 内で静かに欠落していました）。データ件数に比例する配列の結合は必ず `for-of` ループ push にすること（配列リテラル `[...a]` や `new Set(a)` は反復子経由で安全）。union-find の `find` も再帰から反復（経路圧縮つき）へ変えました。青看板の交差点まとめ（GuideSigns）に残っていた再帰 `find` は、橋渡し順の挿入で parent 鎖が伸びて数万件で溢れる形だったため、2026-12-24に反復＋union by size へ直しました（読み込みで溢れると読み込み失敗画面になります）。鉄道区間の `Math.max(...点列)` もループ化済みです。回帰テストは `tools/test-network-tiles.ts` の points/turns 30万件マージです。読み込み失敗時は理由に加えてスタック先頭も画面に出します
- **観覧画面（/view）の粗グラフ化（2026-12-23）**: /view は道路網を地図・渋滞描画のためだけに持つため、全域60万本超では粗グラフのみを部分構築します（仕様は docs/pages-controls.md）。拡大時に表示範囲の生活道路タイルを追加読み込みする段階2も実装済みです（2026-12-23、静的レイヤーキャッシュ等の軽量化とセット。仕様は docs/pages-controls.md）
- **データ取得先の抽象化（2026-12-23、配布方式決定前の基盤）**: クライアントの全データ取得は apps/client/src/game/dataSource.ts の DATA を基点にし、既定は従来どおり `${BASE_URL}data`、ビルド時の VITE_DATA_BASE_URL で差し替えられます。データパックmanifest（data/pack-manifest.json、版数・ファイル一覧・サイズ・sha256）の型・検証・取得の受け口も同ファイルにあります。Android は2026-12-25に「データ同梱なし・本番 https://kei.enoki.xyz/data からオンライン取得」と決定し、`android:sync` に組み込み済みです（APKのzipエントリ上限対策。詳細は下記「Android 版（Capacitor）」）。Electron も2026-12-25に同方式へ切り替え済みです（インストーラー軽量化。詳細は下記「Windows 版（Electron）」）。保存層・進捗UI・manifest生成側は未実装です
- **オフラインWorkerのタイル部分構築（2026-12-25、Muse46・L8対策済み）**: 前提改修（compactForSimulation() のCSR添字分離・TrafficSimの全域ID引き）に続き、Worker自体を粗グラフ＋近傍タイル（半径3,500m）の部分構築へ切り替えました。常駐分は局所IDへ連番化するため、edgeGeom・停止線等の全域ID容量配列も常駐規模になります。スナップショット・渋滞・信号グループはWorker境界で全域IDへ変換し、中心から1,500m離れたら車両状態を引き継いでウィンドウを差し替えます（失敗時は旧ウィンドウで継続・15秒後再試行、全域構築へは落としません）。MOB台数の意味は「常駐グラフ上の総台数」と決定しました。詳細・検証・残課題は [docs/r4-muse46.md](r4-muse46.md)
- **店・施設・建物名看板・駐車場**は初回表示に必須ではないため、表示開始後に遅延タスクとして1つずつ用意します。遅延タスク自体は点データのmanifest確認と仕組みの初期化だけで、全域JSONは読みません（下記「点データのタイル分割」）。rail.json のように同じJSONを複数の仕組みが読む分は共有キャッシュ（world/dataCache.ts）で取得と解析を1回だけにします
- **地形**は heightmap.bin（メタJSON1行＋int16標高。23区で約11.9MB）があれば優先して読みます。標高2面（地表面・地面）は元データどおりint16のまま保持し（23区で約11.3MB。Float32×2面の約22.7MBから半減）、補間・メッシュ生成時にメートルへ変換します。建物シェーダーへ渡す標高テクスチャのスケールも、従来の-2〜100m固定から範囲内の最低・最高標高に合わせた動的スケールにし、横浜・大宮方面の丘陵や100m超の山間部でも飽和しないようにしています。`npm run data:terrain-bin` で既存JSONから変換できます（binのgit投入はWindows側）。メタJSONの長さ次第でint16の開始位置が奇数バイトになるため、クライアントは `buf.slice()` でコピーしてから読み、アライメント例外を吸収します（都区内全域化のbinはヘッダ189バイトで、直す前は地形全体が読めず、建物・看板等が標高0に置かれて道路だけ標高ぶん浮き、文京区など標高の高い場所で道路が建物の屋根の上を通って見えました）。binが読めない場合は heightmap.json にフォールバックします。変換スクリプト側でもヘッダを空白で詰めて開始位置を偶数バイトに揃えます
- **地形のタイル形式**（2026-12-23、一都三県本番投入の前提として追加）: 一都三県（metro-expanded、context 6511×4217セル・20m間隔）では heightmap.bin約110MB・heightmap.json約146MBで GitHub の単一ファイル100MB制限を超え、クライアント常駐も int16×2面約110MB＋標高テクスチャ約27MBになります。間隔を40mにすれば約27.5MB＋テクスチャ約6.9MBで収まりますが、地形メッシュと標高問い合わせの細かさが全域で落ちます（23区実データで標高誤差は平均0.06m・p95 0.30m、山間部ではさらに大きい）。圧縮（23区実測で gzip約0.62倍・brotli約0.47倍、metro換算で約68MB／約52MB）はファイル制限は解けても常駐メモリは解けません。そこで道路ネットワークと同じ「粗い全体＋近傍の詳細」にしました。`npm run data:terrain-tiles`（tools/terrain/split_heightmap_tiles.py）で heightmap.bin / .json を `data/terrain/tiles/`（manifest.json＋粗グリッド coarse.bin＋詳細タイル tile_{tx}_{tz}.bin）へ分割します。既定は詳細タイル250セル四方（5km、1枚約250KB）、粗グリッドは地面の標高だけを4間引き（80m間隔）。詳細タイルは隣と1セル重ね、補間とメッシュの縁がタイル内だけで閉じるようにしています。クライアントは manifest があれば粗グリッドを常駐し、常駐中心（スポーン・保存位置）から半径4,500mの詳細タイルを先読みして、移動に合わせて追加読み込み・破棄（7,500m超）します。manifest がなければ従来どおり heightmap.bin / .json を読むため、23区の既存データと本番はそのままです。manifest はあるのに粗グリッドが読めない場合は従来形式へ切り替えます。標高問い合わせ sample() は同期呼び出し（配置・物理・道路への標高足し）のため、詳細タイルがまだ無い場所は粗グリッドの値で答えます（23区実データで平均誤差0.21m・p95 0.96m。店・施設・看板等の全域配置は読み込み時にこの値で決まるため、遠方の配置は最大でその程度浮く／沈むことがあります。近傍の地形メッシュ・足元の標高は20m間隔の詳細どおりです）。地形メッシュは詳細タイルが届くまで作りません（粗グリッドで作ると水底が埋まるため）。建物シェーダーの標高テクスチャは粗グリッドから作り、標高範囲が広く8bitの刻みが0.5mを超える場合（一都三県は-2〜320mで約1.26m刻み）は half float テクスチャにして刻みを消します（線形補間できない環境では8bit）。metro同寸の合成データ（6511×4217）での実測は、入力109,827,654 bytes→461ファイル・合計114,147,912 bytes・最大ファイルは粗グリッド3,435,168 bytesで全て100MB未満、常駐は粗グリッド約3.4MB＋テクスチャ約3.4MB＋近傍詳細タイル約1〜2.3MBです。初回読み込みは粗グリッド約3.4MB＋近傍詳細約1MB（gzip前）です。検証は `python3 tools/test-terrain-tiles.py`（--metro で同寸合成）と `node tools/test-terrain-tiles.ts`（詳細有りで従来形式と完全一致、23区実データ含む）。注意: 道路・鉄道の生成（build-network --terrain、extract_rail --terrain）は従来どおり heightmap.json を読むため、一都三県の heightmap 本体は生成用に手元へ残し、gitへ入れるのは tiles/ の方にしてください。サーバーは地形を読まないため（道路の高さは network.bin に焼き込み済み）サーバー側の変更はありません。間隔40m化は予備として extract_terrain.py --spacing 40 でも作れますが、地形メッシュの細かさが落ちるため本命はタイル形式です
- **点データのタイル分割・遅延読み込み（2026-12-24、L2対策済み）**: `npm run data:tile-points` が shops（fronts同梱）・facilities・auto・poi・large・building-names・signs・billboards・parking・opening-hours・バス停（extras/bus-*.json から `k=bus_stop` だけを抜いた軽量版）を1kmタイル＋manifest（`{version:2, tileSize:1000, key, total, tiles:{キー:件数}}`）へ分割し、あわせて店のにぎやかさ格子 `shops/bustle.json`（40m格子・base64）を焼きます。出力先は shops/facilities/building-names が従来どおり各フォルダの `tiles/`、それ以外は `<名前>-tiles/`（signs-tiles・auto-tiles・poi-tiles・large-tiles・billboards-tiles・parking-tiles・opening-hours-tiles・bus-tiles）で、以前 signs と building-names が同じ `buildings/tiles/` へ書いて上書き衝突し signs タイルが消えていた問題を分離しました。古いタイルJSONは書き直し前に消すので、データが無くなったセルの孤児ファイルは残りません。クライアントは共通基盤 `world/pointTiles.ts`（URLごとの共有取得源＋仕組みごとの常駐管理、同時取得6件まで）で、店看板・店先小物・施設/auto看板（建物名由来含む）・駐車場・大型施設・建物名看板・屋上広告・バス停・小物POI・営業時間が、表示半径＋余裕（300〜400m）のタイルだけを取得して配置計画し、保持半径（取得半径＋600m）の外に出たら配置・ジオメトリ・取得キャッシュを捨てます。取得半径は各仕組みの実表示半径基準なので、低画質（detailRadius 500m）でも店・施設・駐車場・大型施設は従来どおり出ます（大型施設は表示半径の下限900mぶん読む）。低画質ゲート対象（バス停・建物名看板・屋上広告・小物POI・営業時間）は manifest も読まず従来どおり出ません。駐車場と大型施設は従来「全域ジオメトリを初期構築して常駐」だったのを近傍遅延構築＋遠方破棄に変えました。重複除去（店看板の汎用抑制・同名同チェーン、施設の同名50m・店30m・建物名100m格子、建物名看板の店30m）はタイル境界をまたいでも効くよう、抑制された候補も常駐中は保持して勝者タイルが破棄されたら昇格させる形にし、向き付け・営業時間はタイル追加時に近傍分だけ引きます。店先小物の乱数は全体添字依存から店座標由来の安定ハッシュへ変えたため、店先小物の種類・位置・色は従来と変わります（密度・確率の規則は同じ）。にぎやかさは焼き込み格子を読むだけになり、格子が無ければ建物の窓明かりのにぎやかさ補正なしで続けます（全域shopsは読まない）。manifest が無い旧データでは従来の全域JSONを疑似タイル1枚として読むフォールバックを残しています（バス停だけは extras/index.json の bus-*.json 一括読み）。検証は `python3 tools/test-tile-points.py` と `node tools/test-point-tiles.ts`。一都三県実データの実測（2026-12-24）: 従来の全域一括は点データ合計約81.5MB（shops/fronts・facilities・auto・poi・large・building-names・signs・billboards・parking・opening-hours 約57.0MB＋bus分割16ファイル約24.5MB）でした。タイル化後の初期取得は、manifest 11件合計約0.58MB＋中心(0,0)半径2,200m以内のタイル合計約1.67MB（実際の取得半径は仕組みごとに表示半径＋300〜400mでこれ以下）＋にぎやかさ格子約2.27MBで合計約4.5MB、約94%減です。生成物は shops159,621件・facilities153,123件・auto6,936件・poi140,451件・large2,339棟・building-names110,524件・signs47,660件・billboards12,565件・parking112,378件・バス停50,773件・opening-hours34,155件です。**データ生成の順序**: 点データ本体（data:shops / data:facilities 等）を再生成したら、最後に `npm run data:tile-points` を回してタイルと bustle.json を更新してください（タイルが古いとクライアントは古いタイル側を読むため、本体の更新が反映されません）
- 土地利用・鉄道は粗全体版（coarse）＋2km詳細タイル形式です（2026-12-25、docs/r4-muse41.md）。3Dは近傍タイルだけ取得・構築し遠方を破棄、地図の土地利用は全体表示で coarse・拡大時に詳細タイルを使います。manifest が無い旧データでは landuse.json（約35.1MB）・rail.json（約10.0MB）を1回読んで compact 化し解析済みJSONを解放するフォールバックで動きます。地図の鉄道（railLayer.ts）は未接続で従来どおり rail.json を読みます
- **水面のタイル化（2026-12-23）**: 従来は water.json 全域一括（約8.3MB・頂点約48万）で、海ポリゴン（輪郭168,948点＋穴856個）の三角分割が同期処理で約6〜7秒固まっていました。生成側で2km四方タイル2,630枚へ切り分け（data/water/manifest.json・tiles/{tx}_{tz}.json・地図全体表示用の coarse.json 約2.5MB）、3D水面はプレイヤー近傍半径6km以上・視距離＋1セル分のタイルだけ常駐させ、構築は1フレーム約8ms予算で少しずつ行います。地図は全体表示では coarse、拡大時は表示範囲のタイルだけ読みます。タイル境界で切られた断片には元の面積 area を付け、穏やかさ・泡帯判定を従来どおりにし、境界線上の人工の切断面には泡帯を張りません。実測: 近傍半径6kmで約40枚・約130〜190KB・構築合計約5〜38ms、最悪タイル単体でも約45ms、全タイル合計の構築でも約1.2秒（従来約7.0秒）。manifest が無い旧データでは旧 water.json 一括読み込みへフォールバックします（移行期用）

- **起動処理の並行化・遅延化（2026-12-24）**: 「普通のパソコンで起動するくらいの処理量」への対策として、道路タイル取得と並行に外部アセット・地形・行政界・出口番号・setback.bin の取得を開始し（従来は全部直列）、土地利用（約35.1MB）・鉄道（約10.0MB）・案内/規制/カントリーサイン・小物の配置計画を初回表示後の遅延タスクへ移しました（標識と小物は別タスクにして間に描画を挟みます）。あわせて青看板の行き先探索が名前付き信号18,325件を約59,678回全件走査していたのを100m格子索引へ替えました。本番実データ・中心(0,0)・共有1.5CPUのVM実測では、案内標識生成が約36〜41秒→約3.9秒（青看板約37.4秒→約0.8秒、名前付き信号引き約32.8秒→約0.1秒、生成枚数53,101枚は不変）になりました。同じ実測で初期表示前に残る重い処理は RoadNetwork構築約5.7〜7.5秒、RoadBuilder約15.4〜15.6秒（交差点構築約9.1〜9.2秒を含む）、地形読み込み約3.9〜4.9秒、setback解析約2.5〜3.0秒で、粗グラフ取得＋復号は回線次第で約5.3〜14.1秒でした（VMはENOMAINより遅い前提の値）。常駐分（粗グラフ全域＋近傍タイル）に対する交差点・レイアウト・配置計画の全件処理自体は残るため、エリア拡大時は近傍タイルだけへ絞る分割が引き続き必要です
- **起動処理の近傍限定・遅延化 第2弾（2026-12-24）**: ENOMAINでも読み込みが重く省メモリ起動になる報告への対策。本番実データ・中心(0,0)・常駐半径3,500m（常駐159,623本、うち粗グラフ134,227本＝84%）のVM実測で、RoadLayout即時計算約15.5秒→遅延化で構築約0.6〜0.9秒（近傍1,500m分の参照でも約0.5秒）、交差点形状は `RoadNetworkOptions.focus`（中心＋半径7,000m。連続走行では先読み統合時に `extendJunctions` で範囲を広げます）で近傍だけ計算して約7.4秒→約3.0秒（交差点42,254件→11,845件、中心6km以内の交差点・腕・trim・median・stopEndは全域計算と完全一致を実データで確認）、道路索引（RoadIndex）も中心半径内だけ登録して約0.88秒→約0.07秒（区間参照3,357,585→455,162）、setback解析はDataView経由をやめて約0.10秒、信号機・中央分離帯警告の構築は初回表示後の遅延タスク先頭へ移しました（信号の色とMOB停止はサーバー計算が正で、柱が出るまでは見た目だけ欠けます）。道路タイルの初回生成も表示範囲全タイルを1フレームで作らず、中心1,200m以内（最低4枚）だけ即時生成して残りは近い順に回します。遠方の交差点形状・索引は連続走行の先読み統合時に増分計算されるため、画質を低くして読み込んでから上げる運用は不要な形に寄せました。残る重い処理は RoadNetwork構築約5.5〜6.2秒（うち信号割当を含む buildGround が約7割）と交差点近傍分約3.0秒、粗グラフ取得・復号（11.08MB）です。回帰テストは `tools/test-network-tiles.ts` の focus ケースです

初回読み込み量の目安（23区全域）: 必須分は道路ネットワーク（タイル方式では粗グラフ約4.3MB＋近傍タイル。従来方式では network.bin 版2約19.6MB、gzip約14.1MB）＋地形bin約11.9MB＋水面・土地利用・鉄道・建物インデックスと近傍タイルです。店・施設・看板・バス停・小物等は表示開始後の遅延読み込みに回ります。範囲拡大時は、必須分のうち道路ネットワークと地形が面積比例で膨らむため、タイル／地域単位の遅延構築・遅延読み込みが前提になります。

#### 全域一括読み込み棚卸し（2026-12-23）

エリアは今後も順次拡大していくため、分割遅延読み込みを各所に入れ、一括で全ての地図データを読む処理は基本的に避ける（2026-12-23に方針明示）。一都三県（道路1,799,929本・建物5,938,293棟・shops159,621件・facilities153,123件・信号52,143件・水面7,406面、最新main `d538ed03`）時点で、クライアント・サーバー・地図UI・データ生成の読み込み経路を棚卸しした結果が以下。件数・サイズのうち「推定」は、旧範囲の実測値と一都三県の既知値からの換算。番号は破綻が近い順の提案で、L4とL1（小修正群＋compact適用）は2026-12-23、L2は2026-12-24に対策済み（下表参照）。他は未着手（水面water.json一括・三角分割同期約6秒はタイル化で対策済みのため番号外）。

現状のパターンは「描画のタイル化はほぼ済んでいるが、取得と配置計画の全域化が残っている」。道路（2kmタイル＋粗グラフ）・建物（500mタイル）・地形（粗＋詳細タイル）・道路ジオメトリ（1kmタイル）・/view生活道路タイルは分割済みで問題なし。サーバーはタイル分割を一切使わず全域常駐が支配的。

| 番号 | 対象と現在の規模 | 拡大時の破綻 | 移行案 | 工数 |
|---|---|---|---|---|
| L1 | サーバー全域常駐（network.bin約77MB級を一括復号、有向エッジ推定約320万本をオブジェクト常駐、ヒープ約3,245MBの支配要因）。あわせて信号優先grantの全エッジ線形探索（`signals.ts`）、scatter初期配置の線形探索、eventCandidatesの旧Edge参照保持 | エリア2倍で常駐推定約6.2GB・構築ピーク約7.2〜8.4GBとなり、ヒープ上限6,144MBを超えて起動OOMがほぼ確実。grant探索は人数×信号通過でtickスパイク | **対策済み（2026-12-23、小修正群＋compact適用）**: grantの交差側代表を構築済み `groupReps` から引く形にし（同グループ・同現示は位相が全て同じため応答不変）、scatter初期配置の累積重み引きを二分探索化（`weightedPickIndex`、spawnと共通・線形探索と添字完全一致）、イベント候補は旧Edge参照でなくエッジID＋地点名（詰め替え前に写した `name`/`ref`）で保持。サーバーは `simOnly` で構築し、TrafficSim・信号優先・渋滞集計・イベント候補の構築後に `compactForSimulation()` でCSRへ詰め替えて `refreshEdgeRefs()` で旧参照を寄せ直す（オフラインWorkerと同じ手順）。欠ける属性は dest・駐車禁止・バスレーン・制限速度の出どころ・テーパー・転回禁止・points と詰め替え後の name/ref で、サーバーが使うのはイベント地点名だけ（候補側に保持）。MOB・信号・渋滞・配信は通常構築と完全一致（`tools/test-sim-network-compact.ts`）。起動ログに構築＋詰め替え所要・CSR容量・イベント候補件数を出す。本番実測（2026-12-23、一都三県・有向エッジ3,419,739本・折れ線15,610,216点・CSR約587MB・イベント候補501,561件）: 構築＋詰め替え159.2秒、常駐は `/stats.json` でヒープ使用約4.20GB＋外部約0.66GB → GC後ヒープ約0.42GB＋外部約1.02GB（合計約3.4GB減）、RSS約5.31GB → 約4.66GB（起動直後は旧Edgeのページ返却が進むにつれてさらに下がる）。起動直後のメモリログ行は旧Edge未回収のためヒープ約3,419MB・RSS約4,840MBと出る（対策前は約3,213MB・約4,104MB）ので、常駐の判定はGC後の `/stats.json` で行うこと。**ただし構築ピークは下がらない**（全域構築してから詰め替えるため。むしろ詰め替え中はCSR分が一時的に重なる）ので、ヒープ上限6,144MBは据え置きで、エリア2倍化にはL7（生成時CSR化）が別途必要。**第三弾で解消（2026-12-24）**: 起動時に有向エッジのオブジェクトを作らず、network.bin から型付き配列のイメージを直接作って保存し、次からは読むだけにしました（ヒープ約3.2GB→約0.1GB。[docs/r3-claude-server-core.md](r3-claude-server-core.md)） | 小〜中 |
| L2 | 点データ一括取得＋全件配置計画: shops159,621件＋fronts同数、facilities153,123件＋building-names推定9万件、parking推定7万件（全域ジオメトリ初期構築常駐）、バス停分割ファイル全部読み（使わない路線データ込み推定17〜25MB）、poi推定12万件、signs/billboards/large。描画は近傍タイル遅延生成済みだが、取得・最近傍引き・重複除去・配置オブジェクト常駐は全域分で、遅延タスク内部は無分割の同期処理。地域再読み込みのたびにやり直し | JSON.parseと全件計画の固まり（数百ms〜秒級）と100〜200MB級一時ピークが走行中に繰り返し来る。低画質でも店・施設・駐車場・大型施設は全域読む | **対策済み（2026-12-24）**: `tile_points.py` の出力先を分離して signs/building-names の上書き衝突を解消し、対応形式を auto・poi・large・billboards・parking・opening-hours・バス停（bus_stopのみの軽量版）へ拡張、にぎやかさ格子も焼き込み。クライアントは共通基盤 `world/pointTiles.ts` で表示半径＋余裕の1kmタイルだけ取得・配置計画し、保持半径外で配置・ジオメトリ・キャッシュを破棄。parking/large はジオメトリ生成も近傍遅延化。重複除去は境界対応（候補保持＋勝者破棄時の昇格）、向き付け・営業時間はタイル追加時の増分、店先小物は座標由来の安定ハッシュ化。低画質でも店・施設・駐車場・大型施設は従来どおり表示し、ゲート対象は manifest も読まない。manifest無しの旧データは全域JSON疑似タイルへフォールバック。詳細は上記「点データのタイル分割・遅延読み込み」 | 中 |
| L3 | 土地利用・鉄道の一括: landuse推定15〜21万面・10MB超（3Dは全ポリゴン同期三角分割して全域常駐、地図はMinimapとWorldMapが別々にPath2D全件構築、解析済みJSONは解放されず残る）、rail推定2〜3.4万区間・約8〜13MB（全1kmタイル分の3Dジオメトリ同期構築常駐、地図は全域単一Path2Dを毎回stroke） | 初期ダウンロード・ヒープ・三角分割の固まりが面積比例。ミニマップ15回/秒で土地利用全shapeのbbox判定（推定約315万回/秒）と鉄道全域strokeが定常負荷になる | 粗い全体版（簡略化ポリゴン・線形、地図用）と詳細タイル版（3D用、近傍のみ生成・破棄）に分け、表示範囲タイルをLRU遅延読み込み。暫定としてレイヤー実体の共有＋解析済みJSON解放＋空間グリッド索引だけでも定常負荷は大きく下がる。**対策済み（2026-12-25、docs/r4-muse41.md）**: 粗全体版（coarse）＋2km詳細タイルへ分割し、3Dは近傍だけ取得・構築・遠方破棄（上限64タイル）、地図は共有実体で coarse／詳細タイル切替、解析済みJSONは compact 化後に解放、キャッシュ上限つき。生成物（manifest/tiles/coarse）配置までは旧形式フォールバック（compact 化＋近傍構築）で動く。残り: 地図の鉄道（railLayer.ts）の coarse／タイル接続 | 中〜大（暫定は小〜中） |
| L4 | 地図UIの定常全件走査: ゲーム内全体地図は `cacheStatic` 未有効（/viewのみ有効）で10回/秒全再描画、ミニマップ道路の個別stroke、駅名・JCT名の重なり判定O(n²)、渋滞レイヤーの2回全走査と符号化65,535区間上限（超えると黙って切り捨て） | /viewで潰した負荷がゲーム内に残る。渋滞は拡大で上限に当たると遠方から欠ける | **対策済み（2026-12-23）**: ゲーム内全体地図でも `cacheStatic: true` を有効化、ミニマップ道路を種別×太さのバケット一括stroke化（点間引き込み）、駅名・JCT名の重なり判定を画面グリッド化（`labelGrid.ts`、総当たりと結果同一）、渋滞描画を1パス化。符号化上限は、現行クライアントが件数u32の差分形式（版2）で受けるため実質撤廃済みだった分に加え、オフラインWorkerも版2全区間形式（`encodeFull()`）へ切り替えて上限をなくし、旧形式（版1、compactを申し出ない旧クライアント向けのみ）は65,535区間超で赤優先に残すよう変更（形式自体は互換維持）。サーバーが旧形式用に `segments()` を再走査していた分も除去。検証は `node tools/test-map-ui-l4.ts`。残り: ミニマップの土地利用・鉄道・駅の全件走査はL3の範囲 | 小（符号化形式は中） |
| L5 | 見落とされやすい常駐: 粗グラフのpoints226,558件・turnsが全域分のまま（生活道路分含む）、全域ID容量基準の添字配列群（交差点trim等・経路探索作業配列・EdgeGrid stampで合計推定100MB超）、setback.binの添字配列込み常駐推定17〜19MB＋profileキャッシュ無上限、行政界25mラスタ推定約35MB、にぎやかさ格子の全域同期計算 | 合計で推定150MB級が「常駐外の分」まで確保され、ID容量・面積に比例して増える | points/turnsは粗エッジ分だけに絞る（生活道路分はタイル側を使う）、ID容量配列は常駐順連番へリマップか疎化、setbackは道路タイル同梱か疎な索引＋キャッシュ上限、行政界は100m化かタイル遅延生成、にぎやかさは生成時に焼いて配布 | 小〜中（ID容量配列は中〜大） |
| L6 | サーバーtickの全域走査: 密度セル（推定30〜50万セル）は分割判定のために毎tick全activeセルを3回走査、信号感応制御は毎tick全グループ（推定2〜3万）判定、渋滞集計・観覧配信も全セル走査して間引く形。実体MOB step自体は近傍限定＋LODで問題なし | 台数据え置きでも走査系がエリア比例でtickを圧迫し、4倍では100ms tick予算を脅かす（推定） | activeセルをslice別リストに分けて走査自体を分割、信号は次回判定時刻の優先度キュー化か分割走査、観覧は台数の多いセルだけ事前に拾う。**対策済み（2026-12-24）**: 密度の1歩を tick の合間に別スレッドで先行計算し、集計・配信の走査を平らな配列にしました（5人で平均38→17ms） | 小〜中 |
| L9 | フォールバックと配信: 道路・地形はmanifestが無いと全域一括読み込みに落ちる（地形は約110MB級）。サーバーの静的配信は初回要求時にファイル全体を同期読み込み＋同期圧縮 | データ配置ミス時に静かに全域一括へ落ちてOOM。大きなファイルの初回要求でイベントループが秒級止まる可能性（推定） | **クライアント側対策済み（2026-12-25、Muse40）**: manifest欠落・破損・旧版・通信失敗を分類して再試行し、従来形式の大きさを確認して閾値以下（道路32MiB・地形24MiB、23区級）だけフォールバック、超え・容量不明は取得せずエラー表示。取得は上限つきストリーム読みでイベントループへ譲る。道路・地形タイルはOPFS/IDB永続キャッシュ（世代＝manifest ETag、最大768MiB・LRU）に接続し、JSONはHTTP/SWを正とした。詳細は [docs/r4-muse40.md](r4-muse40.md)。残り: サーバー静的配信の同期読み込み＋同期圧縮（配信担当）と、SW runtimeCaching の /data/ 二重保持の解消（オフラインWorker担当） | 小 |
| L7 | 生成時CSR化（本命）: サーバーとオフラインWorkerが毎起動時に全域構築し、派生属性（逆向き・接続・信号割当・グループ・位相・停止線・密度セル・geom）を再計算している。交差点コア計算も起動時一括で一時メモリが大きい | エリア2倍化の前提条件。L1だけでは構築ピークが解けない | 派生データを生成側で事前計算してCSRバイナリで配布し、サーバー・Workerは型付き配列を読むだけにする。**サーバーは対策済み（2026-12-24）**: 生成側ではなくサーバーの初回起動時（またはデプロイ時）に作って保存する方式。オフラインWorkerはタイル部分構築＋連番化で対策済み（L8） | 大 |
| L8 | オフラインWorkerの道路網: メイン側がタイル部分構築でもWorkerはnetwork.bin全域構築（23区でヒープ約940MB級、一都三県は数倍と推定）。前提改修（CSR添字分離）は済み | オフライン・ベンチマーク時の構築時間とピークが線形以上。Android OOMの主因 | **対策済み（2026-12-25、Muse46）**: Workerも粗グラフ＋近傍タイル（半径3,500m）で部分構築し、常駐分を局所IDへ連番化してedgeGeom等の全域ID容量配列も常駐規模にした。境界で全域IDへ変換し、移動1,500mで車両状態を引き継いでウィンドウ差し替え。MOB台数は「常駐グラフ上の総台数」と決定（首都高は粗グラフ全線のため全域台数と同義、遠方生活道路MOBは無し）。常駐上限60万本の容量制限あり。詳細は [docs/r4-muse46.md](r4-muse46.md)。実データ・実機計測は未実施 | 大 |
| L10 | データ生成側の一括（オフラインのため優先度低）: build-network＋高さソルバーは全域一括で東京都内全域94万本でも `--max-old-space-size=16384` が必要だった。convert-bldgは全建物（約594万棟）を最後まで保持、PLATEAU後処理群は各ツールが全建物を再ロード、extract_waterは全域unary_union、分割ツール自体も全域保持してから書き出す | 次回拡大で生成時のヒープ増量か破綻の二択。実務上の壁はconvert-bldgの逐次flushが先 | タイル単位の逐次書き出し・flush、GeoJSONストリーミング読み＋型付き配列化、タイル＋マージン単位の逐次処理へ共通化 | 中〜大 |
| L11 | 地域分割シミュレーション（4倍級）: CSR化しても4倍では常駐推定約5〜6GB級 | 関東全域級では単一プロセス全域常駐が限界 | 粗グラフ常駐＋プレイヤー近傍タイルの詳細sim、遠方は密度のみ、境界は密度流量で受け渡し。拡大範囲の決定次第 | 大 |

分割済みで問題ないもの: 道路ネットワーク本体（2kmタイル2,147枚＋粗グラフ、中心半径3,500m部分構築）、建物タイル13,964枚（Worker生成・近傍取得破棄）、地形タイル、道路ジオメトリ1kmタイル、/view生活道路タイル（LRU48枚。ただし上限が枚数基準でバイト基準ではない点だけ残る）、店名前アトラス等の描画実体の近傍生成・破棄、MOB実体stepのLOD・訪問スケジュール、プレイヤー配信の2段化、渋滞の差分配信、建物・shops・setback・地形をサーバーが保持しないこと、経路探索・配達生成がサーバーにないこと。

#### 都区内全域（23区）化の手順

準備（範囲の共通化・分割取得・network.bin）は済んでいます。2026-12-13 22:13（JST）に全域化を開始し、Muse側作業ツリーで地形（標高タイル1,258枚・グリッド1786×1665・heightmap.json 15.13MB／bin 11.34MB）と道路ネットワーク（関東PBFから道路207,356本・点43,980個を取り出し、エッジ464,279本・高速道路2,411本／延長734.2km・network.bin 48.38MB）を生成しました。ただしこの道路生成は JARTIC 交通規制と PLATEAU 橋梁床版なし（警告つきで生成）のため、最終版は Windows側で両方を入れて作り直してください。

**都区内全域の情報を取得するには20時間くらいかかります**（2026-12-13 22:13 開始 → 2026-12-14 18:24 完了の実績。Overpass の混雑による 502/504 の失敗・細分化・再試行込みで、429 は出ませんでした。取得プロセスの途中終了とキャッシュからの再開も含みます）。内訳は次のとおりです（件数は23区全域分）:

- 地形・道路: 地形生成約21分（水面反映の再実行含む）、道路ネットワークは関東PBFからの抽出・変換
- Overpass系（72区画分割・3エンドポイント分散・成功クエリのキャッシュあり）: 駅441件、水面1,445面、鉄道8,084区間、土地利用37,839面、駐車場34,076件、auto（ガソリンスタンド等）1,947件、小物POI55,119件、施設59,718件、店81,074件、建物種類847,012件、建物名42,267件、extras14カテゴリ合計400,185件、営業時間18,853件、住所（地名）5,271件。特に店（成功した回だけで約108分）・建物種類（約59分）・施設（約54分）・extras（1カテゴリ9〜24分）が支配的で、混雑時は同じカテゴリを何度も再試行することになります
- 建物（PLATEAU全gml）はこの環境に元データがないため未実施で、上記20時間には含まれません。生成物は未pushです

残りの手順は次のとおりです。

1. Windows側 `D:\Shutoko` で PLATEAU 23区 zip から `udx/bldg/*.gml` を全件（推定600〜700ファイル）`work/plateau/bldg/` に展開する。関東PBF・JARTIC zip・PLATEAU zip 本体（橋梁用）も `work/` にあることを確認する
2. `$env:SHUTOKO_AREA='tokyo23'` を設定し、通常の生成手順をすべて実行する（水面 → 地形 → 橋 → 道路・建物・setback → 鉄道・駅・土地利用 → 店・店先 → 建物種類 → 建物名・看板）。Overpass取得と建物変換が支配的で、合計数時間規模を見込む
3. 生成物一式をWindows側から git に入れる（network.bin を含むバイナリは Muse 経由でpushできない）。データ合計は450〜600MB規模になるため、リポジトリ容量（cloneの重さ）も確認する

注意点:

- 建物変換（convert-bldg.ts）は全建物をメモリに保持する作りのため、160〜200万棟ではNodeのヒープ不足になる可能性が高いです。`node --max-old-space-size=8192 tools/plateau/convert-bldg.ts ...` のように上限を上げるか、タイル単位の逐次書き出しへの改修が要ります
- 道路の高さソルバー（heights.ts）は網全体で反復するため、エッジが約3倍になると計算時間も数倍〜十数倍になる可能性があります
- 座標変換は原点（東京駅付近）からの正距円筒の簡易式で、23区の端（原点から最大約16km）では数十m規模の歪みが出ます。平面直角座標系へ変える場合は全データ再生成とセットになるため、まず歪みの実害（建物と道路のずれ）を評価してから判断してください
- MOBは密度を保つなら一般道9,500台→2.5万台前後、首都高もC2や放射線の全線分が増えます。tick処理は台数比例で増えるため、CPU最適化・遠方LOD（GPU化見送りの経緯参照）とセットで考える必要があります。首都高全線化では緑看板・分岐案内・経路選択が全線で正しく動くかの確認も要ります
- クライアントの描画負荷はタイル遅延読み込みと表示距離カリングでほぼ変わりません。道路ジオメトリは遅延生成・破棄に変更済みで、初期読み込みで重いのは network.bin の取得・解析（23区で約37〜45MB）と、道路レイアウト・小物配置・案内看板・規制標識の全域分の計画計算です。計画計算が数秒規模になったら、タイル単位の計画への切り替えを検討してください

#### 範囲拡大を見越した軽量化と見積もり（metro12／一都三県）

将来の追加予定（川崎・横浜・大宮・浦和・和光・新座・草加・越谷・八潮・市川・船橋・千葉）を `metro12` プロファイルとして用意し、その先の一都三県（`kanto1to3`）まで見越して、2026-12-16に次を先行実施しました。**まだ metro12 の全データ取得・生成はしていません。**

実施済み:

- `tools/area.json` に `metro12`（road: 北緯35.34〜35.98・東経139.46〜140.22、約71×69km／context: 北緯35.33〜35.99・東経139.44〜140.25、`status: "preparation"`、12都市と4都県の一覧つき）を追加。`tools/area.ts` の `AREA_CITIES` / `tools/area.py` の `PROFILE_CITIES` でも読めます
- network.bin版2（上記）。23区で54.2MB→19.6MB（gzip 23.4MB→14.1MB）、属性・規制・名前・ノード同一性の往復不一致0件
- 地形標高のint16保持（保持メモリ半減）と標高テクスチャの動的スケール（100m超でも飽和しない）
- バス停は bus_stop のみを抜いた1kmタイル（extras/bus-tiles/）の近傍読み込み（2026-12-24、L2。旧データでは extras/index.json の分割ファイル一括読みへフォールバック）と、遅延読み込みJSONのタスクごとの逐次解放（ピークメモリ対策、iPhone 11含む）
- PLATEAU 元データ登録簿（`tools/plateau/sources.json`）と棚卸しツール（`npm run data:plateau-inventory`、`tools/plateau/inventory.ts`）。**PLATEAU は自治体ごとに配布が分かれているため、都区内（東京23区）分だけでは拡大先の建物は作れず、川崎・横浜・さいたま（大宮・浦和）・和光・新座・草加・越谷・八潮・市川・船橋・千葉の11自治体分をローカルへダウンロードする必要がある**（2026-12-17にメモとして明記）。登録簿には自治体ごとの入手状態（東京23区だけ入手済み、拡大先は未入手）・置き場所（`work/plateau/sources/<id>/`）・年度・zip名を持ち、棚卸しは登録簿とローカル実物（自治体別配置＋従来の `work/plateau/bldg`＋`work/` の zip）を照合して不足一覧・同名ファイルの自治体間重複・zip未展開を警告します。入手可否・年度・zip名は自治体ごとに違うため未確認のものは未入手として登録し、ダウンロードしたら実物に合わせて更新します。建物変換（convert-bldg.ts）も自治体別配置の再帰入力に対応済みです。JARTIC の神奈川・千葉・埼玉分と関東PBFも同じ登録簿の `otherLocalSources` で棚卸し対象にしています
- `RoadNetwork` 構築時の割り当て削減（逆向き折れ線をFloat32Arrayへ直接書く、Uターン判定のfilter配列廃止、種類リストの線形探索廃止、大きな一時Mapの明示解放）。開発環境では構築約31秒→約27秒（GC都合でばらつくため目安）

計測・見積もりは `node tools/bench-expand.ts` で再現できます（`--network` で構築時間とヒープも実測。数十秒かかります）。23区全域の実績（エッジ464,247本、車線キロ約51,589＝首都高1,407＋一般道50,182、データ合計約431MB、地形2,973,690セル）からの外挿は次のとおりです。郊外ほど密度が低いためエッジ倍率は幅で示します。

| 項目 | metro12（エッジ×2.5〜4.6） | kanto1to3（エッジ×5.4〜8.6） |
|---|---|---|
| 道路エッジ | 約116万〜214万本 | 約251万〜399万本 |
| network.bin | 版1 約129〜238MB → **版2 約47〜86MB**（gzip約34〜62MB） | 版1 約279〜445MB → **版2 約101〜161MB**（gzip約73〜115MB） |
| RoadNetwork構築 | 約68〜126秒・ヒープ約2.1〜3.9GB（現行方式の単純比例） | 約147〜235秒・ヒープ約4.6〜7.4GB（同） |
| 地形（20mグリッド） | 約1,342万セル・bin／保持とも約51MB | 約1億624万セル・bin／保持とも約405MB |
| データ合計（単純比例の上限） | 約2.0GB | 約3.7GB |

結論として、ファイルサイズは版2で metro12 まで現実的な範囲に入りますが、**有向エッジオブジェクトを全域分作る現行方式のままでは、構築時間とヒープが metro12 でも数GB・分単位になり、クライアント（特にiPhone）とサーバー（RSS約2.7GB実績）のどちらにも収まりません**。範囲拡大の本実施前に、次が前提になります。

1. 派生データ（逆向きエッジ、next/prev、信号・一時停止・方向規制の割り当て、信号グループ）の生成時事前計算と、型付き配列（CSR等）での保持への移行。少なくとも、起動時に全域分をオブジェクトとして作らない形にする
2. 道路ネットワークのタイル／地域単位の遅延構築（経路探索・自動運転・全体地図・MOB密度モデルとの整合を含めて設計する。遠方MOBは密度、近傍だけ実体という方式と合わせ、実体化する地域だけ有向エッジを持つ）
3. 地形・建物・点データのタイルmanifest＋遅延読み込み・破棄への統一（建物は500mタイル、地形は2026-12-23、点データは2026-12-24にタイル形式を実装済み）
4. 座標変換の歪み評価（原点からmetro12端で約40km、一都三県端で約110km。平面直角座標系への移行は全データ再生成とセット）
5. 取得方式のPBFローカル抽出への移行（抽出器 `tools/osm/pbf_inputs.py` と全ステップの `--input` 対応は2026-12-23に用意済み。実生成での検証は範囲拡大時）と、配布方式（リポジトリ容量、GitHub Releases等）の確認

#### 一都三県化の準備（将来対応）

将来的に東京都・神奈川県・千葉県・埼玉県の本土（伊豆・小笠原諸島は除く）まで広げる予定のため、準備構造だけ先に用意しています。**まだ全データ取得・生成はしていません。** 先行対応済みなのは住所データと、Overpass系ステップのPBF入力抽出器（`tools/osm/pbf_inputs.py`）です。

用意済みのもの:

- `tools/area.json` の `kanto1to3` プロファイル（road: 北緯34.60〜36.32・東経138.68〜140.90、context: 0.05度の余白つき、`status: "preparation"`、`prefectures` つき）。`SHUTOKO_AREA=kanto1to3` で各生成スクリプトの範囲だけは切り替わります（Python は `tools/area.py` の `PROFILE_STATUS` / `PROFILE_PREFECTURES`、TypeScript は `tools/area.ts` の `AREA_PROFILE_STATUS` / `AREA_PREFECTURES` でも読めます）
- PLATEAU 元データ登録簿と棚卸し（上記 metro12 の項）。一都三県全体では250市区町村あり、PLATEAU の整備・配布はその一部だけの見込みのため、metro12 の11自治体以外は本実施の段階で自治体ごとに登録簿へ足し、無い地域は OSM 建物で代替する方針を決めます。登録簿に無い自治体を入手済みとみなさないでください
- 住所データ（extras/address.json）は一都三県全体に対応済みです。関東PBFから行政界（都県・郡・市区町村・政令市区）の内包判定で地名点25,555件・250市区町村（東京都61・神奈川県58・千葉県59・埼玉県72。政令市は区単位、町・村は郡つき）を焼き込み、約964KB（gzip約314KB）です。再生成は `python3 tools/osm/extract_address.py --pbf work/kanto-xxxx.osm.pbf`（pip install osmium が必要、約1分半）。経緯: 以前は23区の地名点に近傍住所点の区名を多数決で付けていたため、県境の外の西川口が「東京都北区西川口六丁目」と表示されていました

見積もり（23区全域の実績からの概算。陸地面積は23区約627km²に対して一都三県約13,500km²で約21倍、ただし郊外・山間部は密度が低い）:

| 項目 | 23区全域（実績・見込み） | 一都三県（概算） | 備考 |
|---|---|---|---|
| 道路エッジ | 464,247本 | 250〜400万本 | network.bin 版1 54.2MB→279〜445MB、版2でも101〜161MB（gzip73〜115MB）。単一ファイルのままではGitHubの100MB制限と初回読み込みに収まらず、タイル分割が前提 |
| Overpass取得 | 約20時間 | 単純比例で数週間 | 公開Overpassでは現実的でない。関東PBFからのローカル抽出へ寄せる必要がある |
| 建物（PLATEAU） | 160〜200万棟 | 600〜1,000万棟 | 自治体ごとに配布が分かれ、未整備の自治体もある。タイル合計はGB規模 |
| 地形（20mグリッド） | 1786×1665・bin約11.9MB | context全体では約1億624万セル・bin約405MB | 海・山間部を含むため。タイル化が前提。保持はint16×2面でbinと同程度 |
| MOB（密度維持） | 一般道9,500台・首都高4,500台 | 一般道8〜15万台規模 | tick処理が台数比例のため、遠方LODだけでは足りず地域分割シミュレーションが要る |
| 座標の歪み | 端で数十m | 原点から最大約110kmで数百m規模 | 平面直角座標系への移行を全データ再生成とセットで検討する |

将来やるときの段階手順（案）:

1. 取得方式をOverpassから関東PBFのローカル抽出へ寄せる（住所データで実証済みの方式。店・施設・建物名・extras等をPBFから取り出す抽出器 `tools/osm/pbf_inputs.py` と全ステップの `--input` 対応は2026-12-23に用意済みで、Overpassは差分確認程度にする。残りは実生成での件数・メモリ検証）
2. 道路ネットワークのタイル分割・地域単位の遅延読み込みを設計する（経路探索・自動運転・全体地図・MOBが全域を前提にしているため、地域をまたぐ経路の扱いを含めて一番大きい改修）。あわせて派生データの事前計算と型付き配列保持へ移し、全域分の有向エッジオブジェクトを作らない形にする（上記見積もり参照）
3. 地形・建物・点データをタイル単位のmanifest＋遅延読み込みへ統一する（建物は500mタイル、地形は2026-12-23、点データは2026-12-24に実装済み）
4. 座標変換（正距円筒の簡易式）の歪みを実測し、平面直角座標系へ移すか判断する（移す場合は全データ再生成）
5. MOBを地域分割・遠方集約のシミュレーションにし、サーバーメモリとtick予算を実測する
6. PLATEAUは自治体ごとの入手可否を棚卸しし（`npm run data:plateau-inventory -- --profile kanto1to3`。不足分は自治体ごとにダウンロードして `work/plateau/sources/<id>/` へ置き、登録簿を実物に合わせて更新する）、無い地域はOSM建物で代替する方針を決める。JARTIC交通規制も神奈川・千葉・埼玉分の入手と対象範囲を確認する
7. `$env:SHUTOKO_AREA='kanto1to3'` で生成し、生成物はリポジトリ容量（cloneの重さ）と配布方式（GitHub Releases等）を確認してから入れる

注意: 準備が整う前に `SHUTOKO_AREA=kanto1to3` で通常の生成手順を回すと、Overpass取得が数週間規模になり、生成物も現在の読み込み方式では収まりません。

### 開発中に動かす

```bash
npm run dev:client      # http://localhost:5173 （オフライン・1人で遊べる）
npm run dev:server      # ゲームサーバー（ws://localhost:8787）
```

設定画面の「サーバー」に `ws://localhost:8787` を入れるとオンラインになります。

### 変更前後を自動で確かめる（自動ゲームQA）

描画・性能・メモリ・走行に関わる変更は、型検査に加えて実際のゲームで確かめます。使い方と結果の読み方は [r3-claude-automated-qa.md](r3-claude-automated-qa.md)。

```bash
npm run qa:game                                          # 短時間の起動確認
npm run qa:compare -- --base origin/main --head current  # 変更前後の比較
```

### 自宅サーバー（Docker）で動かす

データを作ったあとで:

```bash
docker compose up -d --build
```

ブラウザで `http://サーバーのIP:8787` を開くと、そのまま遊べます（自動でそのサーバーに接続）。

地図データ（`apps/client/public/data`）とクライアント静的ファイルはイメージに
入れず、ホストからマウントします（データは読み取り専用、静的ファイルは
`deploy-static/` の `current` symlink 先）。そのため上記コマンドは
チェックアウト上で実行する必要があります。変更範囲ごとの高速デプロイ
（クライアントのみ無再起動反映、サービス別再構築、blue-green 無停止切替）は
`tools/deploy.sh` を使ってください。詳細・移行・ロールバックは
[docs/r2-muse-deploy.md](r2-muse-deploy.md)。

`docker-compose.yml` の環境変数で、サーバーの動きを変えられます。

| 変数 | 内容 | 既定 |
|---|---|---|
| `TRAFFIC_COUNT` | 首都高の MOB の台数（見た目台数。増やすほど渋滞しやすい。上限150,000。実体は8,000台までで遠方は密度） | 50000 |
| `GROUND_TRAFFIC` | 一般道の MOB の台数（見た目台数。上限850,000。実体は16,000台までで遠方は密度） | 200000 |
| `BICYCLE_TRAFFIC` | 自転車 MOB の台数（見た目台数。一般道の左端を時速15〜30kmで走る。上限30,000。実体は8,000台までで遠方は密度） | 30000 |

MOB 台数の既定は2026-12-16に都区内全域の面積に合わせて首都高15,000・一般道85,000・自転車5,000（全体105,000台）とし、2026-12-18に実画面の密度感から首都高12,000・一般道55,000・自転車5,000（全体72,000台）に変更しました。その後、一都三県（metro-expanded）へのエリア拡張で車が少なすぎたため、2026-12-24に首都高36,000・一般道210,000・自転車10,000（全体256,000台）へ変更しました（`MOB_COUNT_DEFAULT`）。根拠は、面積が23区約627km²から約4,300km²級へ約6.9倍でも山間・低密度部を含むため面積比は過大で、道路規模（エッジ数464,247本→1,799,929本、約3.88倍）に比例させるのが妥当という推論です（一般道55,000×約3.88倍≒210,000、首都高は密度が約1/3に薄まる見積もりから12,000×約3倍、自転車は密度化せず全て実体のため実体負荷を抑えて2倍）。`docker-compose.yml` では `.env` に書いた値が優先され、書いていなければこの既定で起動します。管理画面で変えた値は永続化されないため、サーバー再起動で既定（または環境変数）に戻ります。既定でも首都高・一般道は実体上限（8,000・16,000台）を超えるため、遠方は密度モデルで持ちます。同日、密度感を上げるため車・自転車とも1.5倍の首都高54,000・一般道315,000・自転車15,000（全体384,000台）へ変更しました。実体上限（首都高8,000・一般道16,000台）・見た目上限（首都高150,000・一般道850,000・自転車20,000台）・オフライン既定（首都高1,500・一般道1,200・自転車2,500台、端末負荷のため）は据え置きで、増えるのは主に遠方の密度分と自転車の実体です。サーバーtickは256,000台時点で平均約177〜196msと予算100ms/tickを超過しており（主因は一般道全域走査、棚卸しL6）、台数増でさらに悪化しうるため、次の対策はL6です。L6 は同日の第三弾で対策し、2コアの検証機で5人・384,000台のtickは平均約17msになりました（[docs/r3-claude-server-core.md](r3-claude-server-core.md)）。2026-12-26に本人の指示で既定を首都高50,000・一般道200,000・自転車30,000（全体280,000台）へ変更し、自転車は全て実体のため上限も20,000→30,000へ引き上げました。一般道・首都高は主に遠方の密度分が減り、自転車の実体は15,000→30,000台へ増える形でした。オフライン既定は据え置きです。同日に自転車も車と同じ「遠方は密度、近傍だけ実体」にし、実体上限を8,000台（`MOB_ENTITY_CAP.bicycle`）に分けました（既定・上限の見た目台数は不変。仕様は docs/graphics.md の「MOB 100万台規模」節）。道路網イメージの版が2になり、自転車の密度表を含むため、古いキャッシュは初回起動時に作り直されます。反映にはサーバー再起動が必要で、`.env` に台数を書いている場合はそちらが優先されます。
| `NODE_OPTIONS` | Nodeのヒープ上限等。道路網は起動時に型付き配列のイメージとして読むため、通常の起動はヒープ約0.1GB・RSS約0.9GBで足ります（一都三県・384,000台の実測）。直接構築が扱えないデータで従来の構築に切り替わったときだけヒープ約3GB・ピーク約6GBが要るので、その保険として既定を明示しています。`Dockerfile` と `docker-compose.yml` の両方に同じ既定があり、`.env` に書けば上書きできます。上限は確保量ではありません。実効上限・使用中・RSSは起動ログの `[メモリ]` 行で確認できます | `--max-old-space-size=6144` |
| `SIM_CACHE_DIR` | 道路網キャッシュの置き場（一都三県で約630MB。地図データとサーバーの版ごとに自動で作り直す派生データで、消しても次の起動で作られる）。`0` で使わない。詳細は [docs/r3-claude-server-core.md](r3-claude-server-core.md) | Docker では `/app/cache/sim`（名前付きボリューム `shutoko-sim-cache`）、それ以外は一時フォルダの `shutoko-sim-cache` |
| `SIM_NETWORK` | `legacy` で従来の道路網構築に切り替える（結果は同じ。不具合の切り分け用で、約3分半・約6.6GBかかる） | 空 |
| `DENSITY_THREAD` | `0` で遠方の密度計算の別スレッドを使わない（結果は同じ。CPUが1コアなら自動で使わない） | 空 |
| `START_HOUR` | 起動したときのゲーム内の時刻（0〜24） | 17 |
| `DAY_MINUTES` | ゲーム内の1日が現実の何分か（0 で時刻を止める） | 20 |
| `ADMIN_TOKEN` | 時刻を変える管理用URLの合言葉（空なら管理用URLは無効） | 空 |

#### 遊んでいる途中で時刻を変える

`ADMIN_TOKEN` を設定しておくと、サーバーを止めずに時刻を変えられます。つないでいる全員にすぐ反映されます。

```bash
# 12時にする
curl "https://s.shutoko.enoki.xyz/admin/time?token=合言葉&hour=12"
# 22時にして、時間を止める
curl "https://s.shutoko.enoki.xyz/admin/time?token=合言葉&hour=22&day=0"
# 1日を60分にする（時刻はそのまま）
curl "https://s.shutoko.enoki.xyz/admin/time?token=合言葉&day=60"
```

今の時刻と天気は `/health` でも確認できます（天気は `weather` の `clear` / `cloudy` / `rain`）。

サーバーの CPU・メモリ・ネットワーク帯域は `/stats` の画面で見られます（1秒ごとに更新、直近3分のグラフ付き）。観覧画面 `/view` の下部にも同じ表示が出ます。数値だけ欲しいときは `/stats.json` です。

アクセス数・接続地域・平均プレイ時間・時間帯は `/analysis` の画面で見られます（管理画面と同じく `ADMIN_USERS` のアカウントだけが入れます。リアルタイム接続数は5秒ごとに更新、過去30日の集計はアカウント用 MySQL の `access_sessions` から取ります）。記録には `ACCOUNT_INTERNAL_KEY` が必要で、地域判定は逆プロキシのヘッダかローカルGeoIP CSV（`ACCESS_GEOIP_CSV`）だけで行い、外部サービスへIPアドレスは送りません。詳細は docs/pages-controls.md の「アクセス統計」を見てください。

#### オンラインアカウント

オンラインアカウントは **MySQL + PHP + composer** で実装しています。ベースは
[jikantoki/nuxt4-capacitor-template-2026](https://github.com/jikantoki/nuxt4-capacitor-template-2026)
の `database.sql` / `env.example.php` / `php/` の構成で、内部ID `secretId` と
表示ID `userId` を分けるテーブル構成（`user_list` / `user_secret_list` /
`user_mail_list` / `user_profile_list` / `user_accesstoken_list`）と、
`env.php` に設定を置く形を取り入れています（管理者登録キーによる管理者登録は2026-12-18に撤廃）。
テンプレートにあった友達・位置情報・プッシュ通知・API管理のテーブルは使わないため入れず、
代わりにプレイヤーデータ用テーブル（`player_state` / `player_settings` / `owned_cars` / `coin_ledger` / `jobs` / `job_history` / `violations` / `player_distance_daily` / `invite_redemptions`）を足しました。

テンプレートとの違い（意図的なもの）:

- テンプレートは管理者専用でしたが、shutoko は一般プレイヤーが登録できる形にしました。
  ログインの6桁メールコードはテンプレートどおりで、**登録にメール認証は無く、
  ログインはパスワード入力後に登録メールへ6桁コード（`XXX-XXX` 形式）を送り、
  入力が合って初めてログイン完了**します。そのため登録時にメールアドレス必須です。
  テンプレートに無かったコードの有効期限（10分）・入力失敗上限（5回で無効化）・
  再送間隔（60秒）は足しました。コードは `user_secret_list.otp` にハッシュ保存し、
  1回のみ有効で、ログイン成功時は検知お知らせメールも送ります（テンプレート同様）
- SQL はすべてプリペアドステートメント（テンプレートの文字列連結方式は
  SQLインジェクションの危険があるため使っていません）
- パスワードは `password_hash()`、アクセストークンは SHA-256 ハッシュで保存し、
  有効期限（既定30日）とログアウトによる失効があります。ログイン失敗は
  IP＋ログインIDで数えて10回で5分ロックします

構成は既存のゲームサーバー（Node.js + WebSocket、MOB・チャット・抜き打ちイベント等）とは別サービスです:

| サービス | 中身 | 役割 |
|---|---|---|
| `shutoko`（既存） | Node.js + WebSocket | ゲーム本体のリアルタイム通信 |
| `account` | PHP 8.3 + Apache（`apps/account/`、composer 管理。PHPMailer でメール送信） | アカウント API（登録・6桁コードログイン・設定同期・実績の取引・公開プロフィール・管理者向け一覧） |
| `mysql` | MySQL 8.4 | アカウントとプレイヤーデータの保存。ポートはホストへ公開せず、`account` からのみ接続 |

アカウント側は `docker-compose.account.yml` に分けてあり、通常の `docker compose up -d --build` ではそのファイルを読み込まないため、MySQL のパスワード環境変数がなくても今までどおりゲームサーバーだけが起動します（Compose は無効な profile のサービス分も環境変数展開を行うため、profile だけで分ける形だと必須チェックが通常起動まで止めてしまうためです）。アカウント側を使うときだけ、`.env` を用意して明示的に重ねて起動します。この場合は `MYSQL_PASSWORD` / `MYSQL_ROOT_PASSWORD` が必須で、未設定なら空パスワードで起動せず、設定を促すエラーで止まります:

```bash
cp .env.example .env        # MYSQL_PASSWORD / MYSQL_ROOT_PASSWORD / SMTP_* を実値に書き換える（.env は git 管理外）
docker compose -f docker-compose.yml -f docker-compose.account.yml --profile account up -d --build
curl http://localhost:8788/health   # {"ok":true,"service":"account","db":"ok"} になれば疎通OK
curl https://api-kei.enoki.xyz/account-api/health   # 本番でブラウザが実際に叩く経路の確認
```

**本番（https）での経路**: ブラウザは同一オリジンの `/account-api/*` だけを叩き、
ゲームサーバー（Node.js）が `ACCOUNT_API_URL`（Docker では `http://account:80`、
既定は `http://127.0.0.1:8788`）へ中継します。以前の既定だった
「同じホストの8788番ポートへ直接 fetch」は、https ページから平文 HTTP の
8788 番へつなぐ形になり TLS 不一致・ポート未公開で必ず失敗して
「登録ボタンを押しても無反応」に見えたため廃止しました。アカウント側の
8788 番はホスト内（127.0.0.1）だけに公開し、外部へ開ける必要はありません。
アカウント側が起動していない場合は中継が理由つきの JSON（502/504）を返し、
画面にもエラーが表示されます。デプロイ時はゲームサーバー側も再ビルド・再起動が
必要です（中継とクライアントの経路変更を含むため）。

- 秘密情報（MySQL のパスワード等）は実値をリポジトリに書かず、`.env`（`.env.example` が雛形）から環境変数で渡します。PHP 側は `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` を読み、環境変数がない場合は `apps/account/env.php`（`env.example.php` の形、git 管理外）の `MySQL_Host` 等の定数を読みます（`apps/account/src/Database.php`）
- スキーマは `apps/account/database/schema.sql` で、**常に最新のDB構造**を表します（SQL側の構成を変えたら必ずこのファイルも更新し、新規構築はこのファイルだけで完結させます）。MySQL の初回起動時にだけ実行されます（データボリューム `mysql-data` が空のとき）。既存ボリュームでは実行されないため、アカウントAPIが不足テーブル・列を自動で足します（`EconomyTrait::ensureEconomySchema`）。手で追随させる手順は下記「アカウントDBの移行」に書いてあります
- composer の依存は PHPMailer（`phpmailer/phpmailer`）のみで、`vendor/` はイメージ内で作ってリポジトリには入れません。PHPMailer は 7.4.0 未満がセキュリティアドバイザリ（ヘッダーインジェクション等8件、2026-12-04公表）に該当し、テンプレートの `^6.8` 指定では 7.0 未満しか入らないため composer の advisories block でインストールが止まります。そのため `^7.4`（修正版 7.4.0 以降）を指定しています。アドバイザリを無視する設定では誤魔化しません。`composer.lock` がある場合は Docker ビルドでそれを使って固定します（再現性のため、生成したらリポジトリに入れてください。生成は `apps/account/` で `composer install`（または `composer update phpmailer/phpmailer`）を実行し、できた `composer.lock` をコミットします。lock が無い間はビルド時に `composer.json` から解決します）
- メール送信（ログイン用6桁コード）は SMTP 設定が必要です。環境変数 `SMTP_HOST` / `SMTP_PORT`（既定587、465は暗黙TLS）/ `SMTP_USERNAME` / `SMTP_PASSWORD` / `SMTP_FROM_ADDRESS` / `SMTP_FROM_NAME`、または `env.php` の定数 `SMTP_Server` / `SMTP_Port` / `SMTP_Username` / `SMTP_Password` / `SMTP_Mailaddress` / `SMTP_Name`（テンプレートと同じ名前）で受け取ります。実値は `.env` / `env.php`（どちらも git 管理外）に書き、リポジトリには書きません。**SMTP 未設定の場合はコードを送れずログインできません**（黙ってログへ出すと本番で漏れるため）。開発時にコードをサーバーログ（`docker compose logs account`）で確認したい場合だけ、明示的に `ACCOUNT_MAIL_MODE=log` を設定してください（本番では使わないこと）
- 管理者アカウントの登録経路（登録時の管理者登録キー）は2026-12-18に撤廃しました。既存の `role=admin` アカウントはそのまま使え、管理画面（`/admin`・`/analysis`）は従来どおり `ADMIN_USERS` で判定します。新規登録画面のその欄は招待コード入力になりました（下記）

用意が必要な設定項目（実値はユーザー側で `.env` / `env.php` に書く。雛形は `.env.example` と `apps/account/env.example.php`）:

| 項目（環境変数 / env.php 定数） | 用途 | 必須 |
|---|---|---|
| `MYSQL_PASSWORD` / `MYSQL_ROOT_PASSWORD` | MySQL のパスワード（Compose 用） | アカウント側起動時に必須 |
| `SMTP_HOST` / `SMTP_Server` | SMTP サーバー | ログインに必須 |
| `SMTP_PORT` / `SMTP_Port` | SMTP ポート（既定587。465は暗黙TLS） | 任意 |
| `SMTP_USERNAME` / `SMTP_Username` | SMTP ユーザー名 | ログインに必須 |
| `SMTP_PASSWORD` / `SMTP_Password` | SMTP パスワード | ログインに必須 |
| `SMTP_FROM_ADDRESS` / `SMTP_Mailaddress` | 送信元メールアドレス | ログインに必須 |
| `SMTP_FROM_NAME` / `SMTP_Name` | 差出名（既定 Kei Drive） | 任意 |
| `ACCOUNT_MAIL_MODE=log` / `Account_Mail_Mode` | 開発用にコードをログへ出す（本番では使わない） | 任意 |
| `ACCOUNT_PORT` | アカウントAPIの公開ポート（既定8788） | 任意 |
| `ACCOUNT_INTERNAL_KEY` / `Account_Internal_Key` | ゲームサーバー⇔アカウントAPIの内部付与キー（イベント報酬・管理画面増減をDBへ直接反映。両サービスに同じ値を設定） | 付与に必須 |
| `REPORT_NOTIFICATION_EMAIL` / `Report_Notification_Email` | チャット通報の通知先メールアドレス（通報内容がここへ届く） | 通報に必須（未設定だと通報を受け付けず503） |
| `ACCESS_LOG` | アクセス統計（`/analysis`）の記録。`0` で止める（ゲームサーバー側） | 任意（既定オン） |
| `ACCESS_GEOIP_CSV` | 地域判定用のローカルGeoIP CSVのパス（`開始IP,終了IP,国,都道府県／州,市区町村`、IPv4範囲。外部サービスへIPは送らない） | 任意 |
| `ADMIN_USERS` | 管理画面（`/admin`・`/analysis`）に入れるオンラインアカウントのユーザーID（カンマ区切り。例 `enoki,tanaka_01`）。空なら誰も入れない。**必ず登録済みのIDを書く**（未登録のIDは他人が登録すると入れてしまう） | 管理画面を使う場合 |
| `TRUST_PROXY` | `1` で `X-Forwarded-For` 等の逆プロキシ用ヘッダを常に信用する（Cloudflare等の外部逆プロキシ経由の場合。既定は接続元がローカルのときだけ信用） | 任意 |

API（`apps/account/public/index.php`）:

| メソッド・パス | 内容 |
|---|---|
| `GET /health` | 疎通確認 |
| `POST /auth/register` | 登録（`userId` / `password` / `mailAddress` 必須 / `playerName` / `inviteCode` 任意）。メール認証は無く、そのままトークンを返す。招待コードが合えば即時10万コイン。成否とも `access_event_log` へ時刻＋実IP＋表示ID＋内部IDを無期限保管（成功 `register` / 失敗 `register_ng`） |
| `POST /auth/login` | ログイン第1段階。パスワードが合うと登録メールへ6桁コードを送る（トークンは返さない。メール未登録の既存アカウントは `needsMailAddress`）。審査用アカウント（`status='review'`）だけはコードなしでトークンを返してログイン完了。パスワード失敗・無効アカウント・ロック中は `access_event_log` へ `login_ng` を記録 |
| `POST /auth/login/otp` | ログイン第2段階（`userId` / `password` / `code`）。コードが合えばトークンを返す。完了は `access_event_log` へ `login`、コード失敗・期限切れは `login_ng` を記録 |
| `POST /auth/login/mail` | メール未登録の既存アカウント向け。パスワード確認のうえメールを登録し、6桁コードを送る |
| `POST /auth/password/request` | パスワード再設定コードの送信（表示ID＋登録メールが一致した場合だけ送る。存在は漏らさない） |
| `POST /auth/password/reset` | パスワード再設定の実行（コード有効期限10分・試行5回・再送60秒。成功で既存トークンは全失効） |
| `POST /auth/account-deletion/request` | アカウント削除の第1段階（ログイン不要。`userId` / `password` / `mailAddress` が合えば登録メールへ削除用6桁コードを送る。審査用・メール未登録はコード不要） |
| `POST /auth/account-deletion` | アカウント削除の実行（ログイン不要。パスワード＋6桁コード確認のうえ、アカウントと関連データを実際に削除。自分のチャット発言・通報も消し、アクセスログ `access_event_log` / `access_sessions` は保持して削除自体を `account_delete` として記録） |
| `POST /auth/logout` | トークンを失効させる |
| `GET /me` | ログイン中のユーザー情報（`role` / `isAdmin` / 自分の `inviteCode` 含む） |
| `GET /me/invite` | 自分の招待コード・後入力の可否と期限・使ってくれた人の一覧（走行距離と特典支払い状況） |
| `POST /me/invite/redeem` | 招待コードを後から使う（登録から1ヶ月以内・1回だけ・自分のコード不可。即時10万コイン） |
| `GET /me/chat/history` | チャット履歴（要ログイン。`?limit=&beforeAt=&beforeId=` で全期間を新しい順にページング。`randId` / `userId` / `userName` / `text` / `sentAt` のみ返し、IPアドレスと内部ID `secretId` は返さない） |
| `POST /me/chat/report` | チャット通報（要ログイン。`randId` / `reason` / `detail` 任意。対象の本文・投稿者はDBから取り、`REPORT_NOTIFICATION_EMAIL` 宛てにメール送信して `chat_reports` へ記録。未設定・送信失敗は503で記録もしない。同じ発言は1人1回、1時間10件まで） |
| `GET /me/state` | サーバー側を正とする現在状態（設定・実績・進捗）の取得 |
| `PUT /me/state` | 旧形式。設定だけ取り込み、実績は無視する |
| `PUT /me/settings` | 設定（名前・ナンバー・車種・色・装備・ホーン等）だけ更新 |
| `POST /me/coins/charge` | 料金（ホーン・チャット・ジャンプ・高速。額はサーバー決定、冪等キーつき） |
| `POST /me/coins/driving` | 運転コイン（サーバー時刻で1分に1回まで） |
| `POST /me/login-bonus` | ログインボーナス（日本時間で1日1回500コイン。その日最初に開いたときに呼ぶ。付与済みなら `granted: false`） |
| `POST /me/cars/purchase` | 車両購入（残高・所有はサーバー判定） |
| `POST /me/violations` | 違反・事故の記録（追加のみ。削除APIは無い） |
| `POST /me/progress` | オドメーター・燃料・現在位置（オドメーターは単調増加と増加上限を検証。累計は `player_state.odometerKm`、増加分は日別に `player_distance_daily` へ積む） |
| `POST /me/jobs/offer` | 依頼の登録（基本報酬は経路距離からサーバー計算。開始地点＝集荷・終了地点＝配達/降車の緯度経度をゲーム内座標からサーバー側で変換して `jobs` へ記録） |
| `POST /me/jobs/{id}/accept`・`pickup`・`complete`・`cancel`・`auto` | 受注・集荷・完了・取消・自動運転使用の申告（報酬・クエスト・完了数はサーバー確定。`auto` は単調な記録で、地域再読み込み後も70%減額が効く。提示中・受注中の仕事は `GET /me/state` の `delivery.currentJob` で返り、再読み込み・再ログイン後の復元に使う） |
| `POST /internal/coins/adjust` | ゲームサーバー専用（`X-Internal-Key` 必須。イベント報酬・管理画面増減） |
| `POST /internal/access/batch` | ゲームサーバー専用（`X-Internal-Key` 必須。アクセス統計の記録。接続ごとにIP・地域・開始／生存確認／終了を `access_sessions` へ保管） |
| `POST /internal/access/summary` | ゲームサーバー専用（`X-Internal-Key` 必須。アクセス統計の集計。`/analysis` が管理画面認証を通して中継する。公開APIは無い） |
| `POST /internal/chat/batch` | ゲームサーバー専用（`X-Internal-Key` 必須。チャット履歴の記録。表示IDから内部ID `secretId` を解決して `chat_messages` へ併記し、行は消さず無期限保持。管理画面の表示は過去30日分だけ） |
| `POST /internal/chat/list` | ゲームサーバー専用（`X-Internal-Key` 必須。チャット履歴の管理用取得。IPアドレスを含むため `/analysis` が管理画面認証を通して中継する。プレイヤー向けは `GET /me/chat/history`） |
| `GET /users/{userId}` | 公開プロフィール（ログイン不要）。存在しない・無効化されたユーザーは 404 |
| `POST /internal/admin/users` | 有効アカウント一覧（ゲームサーバー専用。`X-Internal-Key` 必須。`/admin` が `ADMIN_USERS` の管理セッション認証を通して中継する。公開APIは無い） |
| `POST /internal/admin/users/status` | アカウントの無効化・有効化（ゲームサーバー専用。同上。自分自身・管理者・`ADMIN_USERS` のアカウントは無効化不可） |
| `GET /admin/users` | 有効アカウント一覧の従来経路（`role=admin` のみ。`?includeDisabled=1` で無効も含む） |
| `POST /admin/users/{userId}/status` | アカウントの無効化・有効化の従来経路（`role=admin` のみ。自分自身と管理者は無効化不可） |

クライアント側（`/account` ページ、`apps/client/src/game/account.ts`）:

- **プレイにはアカウント登録・ログインが必須**です。未ログインで `/play`・`/settings`・
  `/profile`・`/violations`・`/invite` を開くと `/account?redirect=...` へ送られ、ログイン後に元の画面へ戻ります。
  トップページ・観覧（`/view`）・サーバー状況（`/stats`）・公開プロフィールは未ログインでも見られます。
  ゲームサーバーへの WebSocket 参加も、hello のトークンをアカウントAPIで検証してから許可します
  （観覧接続は未ログイン可。オフライン交通モードでもプレイ画面自体はログイン必須です）
- パスワード再設定も `/account` の「パスワード再設定」タブからできます。表示IDと
  登録メールアドレスを入れると6桁コードが送られ（一致しない場合は送られませんが
  画面表示は同じです）、コードと新しいパスワードで変更します
- ログイン画面（`/account`）は2段階です。ID・パスワードを入れると登録メールへ6桁コードが
  送られ、コード入力画面（送信先は伏せ字表示、再送は60秒あけて可能）で合って初めて
  ログイン完了します。メール未登録の既存アカウントは、ログイン時にメール登録画面が出ます
- **審査用アカウント**: Google Play 審査のようにメール6桁コードを受け取れない審査員向けに、
  `user_list.status='review'` のアカウントだけはパスワード確認後にコードなしで
  ログイン完了します（2026-12-25追加）。登録APIでは作れず、運営がDBへ直接INSERTします
  （作成SQLは下記「審査用アカウントの作成・無効化」）。通常アカウントの挙動は変わりません。
  審査が終わったら必ず `status='disabled'` にして無効化してください
  （既存トークンも失効させるため、無効化SQLでトークンも消します）
- データは自動的にサーバーと同期されます。設定（プレイヤー名・ナンバー・車種・色・装備・
  ホーン・配達受注・公安委員会・チュートリアル完了）は変更のたびに即時（約0.8秒の
  デバウンス）送り、30秒ごとの定期取得で管理者増減・イベント付与・別端末の変更も取り込みます。
  画質・音量・メーター表示・サーバーURLなど端末固有の設定はブラウザ保存のままです
- **実績（コイン残高・購入済み車種・配達完了数・クエスト進捗・違反歴）はサーバーDBが正**で、
  localStorage や Cookie を書き換えても偽装できません。クライアント申告のスナップショットは
  送らず（旧 `PUT /me/state` でも実績は無視されます）、増減はすべて取引APIを通します:
  料金はサーバー側の定数（高速料金だけ直線距離から計算し上限つき）、車両購入は残高と所有を
  サーバー判定、仕事は提示→受注→集荷→完了の状態遷移と経過時間・違反件数をサーバー記録から
  数えて報酬を確定、運転コインはサーバー時刻で1分に1回まで、違反歴は追加のみで削除できません。
  全ての増減は `coin_ledger` に冪等キーつきで記録され、通信失敗時の再送でも二重計上されません。
  抜き打ちイベント報酬と管理画面の増減は、ゲームサーバーから内部APIでDBへ直接反映します
  （`ACCOUNT_INTERNAL_KEY` が必要。クライアント申告残高の `coins` メッセージは廃止しました）
- 限界も明記します。違反・事故の検出自体はクライアント側のため、改造クライアントが違反を
  申告しないことまでは防げません（法定遵守ボーナスはサーバーに記録された違反で数えます）。
  仕事の集荷・配達地点と経路距離はクライアントが道路データから作るため、サーバーは
  直線距離との整合・上限・発行間隔・最低所要時間で検証しますが、経路そのものの再計算はしません。
  運転コインも実際に運転していたかは完全検証できず、実時間1分に1コインへ制限する形です
- 既存データの移行: 既にサーバーへ同期済みのアカウントは、DBの列・履歴表にある値を
  そのまま引き継ぎます（過去に申告スナップショットで入った値が偽装だったかは遡って判定できません。
  旧スナップショットの設定・所有車種・免許証・履歴は初回アクセス時に列へ移行します）。
  サーバーに実績がなく端末の localStorage だけに実績がある場合は、偽装防止のため
  コイン・購入済み車種・完了数・クエスト・違反歴は取り込まず、初期コイン1000・軽自動車のみ解放・
  完了数0から開始します。プレイヤー名・ナンバー・車色・装備・免許証番号・初回プレイ日・
  都道府県など身元・見た目の設定は初回ログイン時に取り込み、免許証番号と初回プレイ日は
  以後サーバー側で固定します（未登録の場合はサーバーが発行します）
- オドメーター・燃料・最後の位置・チュートリアル完了もDBに保存します
  （localStorage の `shutoko.delivery.v1` / `shutoko.violations.v1` / `shutoko.gauges.v1` /
  `shutoko.position.v1` / `shutoko.coinTutorial.v1` への保存は廃止しました。
  ブラウザに残るのはアクセストークン、端末固有の設定、送信待ち取引の再送キューだけです）
- API の場所は既定で同一オリジンの `/account-api` です（ゲームサーバーが
  アカウントAPIへ中継。開発時の Vite も同じ経路を 8788 番へ中継します）。
  変える場合はビルド時の `VITE_ACCOUNT_API_URL` か、端末の localStorage
  `shutoko.accountApiUrl` で指定します。通信は15秒でタイムアウトし、
  接続できない・応答が想定外・入力が不正な場合は理由を画面に表示します
  （ボタンは通信中表示になります）
- 実績と設定はJSONスナップショットの丸ごと保存ではなく、テーブル・列に正規化して持ちます:
  `player_state`（コイン・クエスト・完了数・累計獲得・免許証・オドメーター・燃料・位置）、
  `player_settings`（名前・ナンバー・色・装備・ホーン・配達受注・都道府県・チュートリアル）、
  `owned_cars`（購入済み車種）、`coin_ledger`（コイン台帳）、`jobs`（仕事の受注記録と進行）、
  `job_history`（仕事の完了履歴）、`violations`（違反歴）、
  `player_distance_daily`（日別走行距離）。旧 `stateJson` / `ownedCars` 列は
  移行元の読み取り専用で、新規の書き込みはしません
- **プレイヤー履歴の記録（2026-12-17）**: 累計走行距離は `player_state.odometerKm` が正で、
  増加分を日本時間の日付ごとに `player_distance_daily` へも積みます。配送・タクシーの依頼は
  受注しなかったもの（期限切れ）・取消も含めて `jobs` に1件1行で残し、開始地点（集荷）と
  終了地点（配達・降車）の緯度経度（`pickupLat/Lon`・`dropoffLat/Lon`。ゲーム内座標から
  `packages/shared/src/geo.ts` と同じ原点・式でサーバー側変換）、受注時のプレイヤー位置
  （`acceptedLat/Lon`）、提示・受注・集荷・完了・取消・終了の時刻、完了できたかどうか
  （`status` と `isCompleted`）を記録します。完了分は `job_history` にも緯度経度・受注時刻・
  `jobId` つきで残ります。既存の `jobs` 行は列追加時にゲーム内座標から緯度経度を後埋めします。
  これらの行は消しません（表示側の直近100件等の絞り込みは従来どおり）
- **統計・管理データは消さない（2026-12-17）**: アクセス統計 `access_sessions`（旧: 既定400日で削除）と
  チャット履歴 `chat_messages`（旧: 30日で削除）は、行を消さずに残す形に変えました。
  画面（`/analysis`）の表示は従来どおり過去30日の集計・過去30日のチャットだけです。
  `ACCESS_RETENTION_DAYS` 環境変数は廃止しました（設定が残っていても無視されます）
- **登録・ログインとチャットのアクセスログ（2026-12-22）**: 登録の成否
  （`register` / `register_ng`）とログインの完了・失敗（`login` / `login_ng`。
  失敗はパスワード不一致・無効アカウント・ロック中・6桁コード失敗）を、
  アカウント用 MySQL の `access_event_log` へ時刻＋実IP＋表示ID（`userId`）＋
  内部ID（`secretId`）で1イベント1行に記録します（片方しか分からない場合は
  `user_list` を引いて補完。存在しないIDへの試行は `secretId` が NULL で、
  失敗イベントのIDは試行の対象であって本人の操作の証明ではありません）。
  チャット履歴 `chat_messages` にも `secretId` 列を足し、記録時に表示IDから
  解決して発言ID（`randId`）・表示IDと併記します（過去の行は NULL のまま）。
  どちらのテーブルも**行は消さず無期限保持**で、保持期間による削除はしません
  （管理画面の過去30日表示は表示側の絞り込みのまま）。
  実IPは、接続元（`REMOTE_ADDR`）が Cloudflare のIPレンジまたは
  ループバック／プライベートアドレス（Tunnel・LAN内リバースプロキシ）の時だけ
  `CF-Connecting-IP` を採用し、それ以外は `REMOTE_ADDR` を正とします
  （ヘッダー偽装対策。ログイン失敗ロックのキーもこの実IPで数えます。
  実装は `apps/account/src/AccessLogTrait.php`）。記録は fail-open で、
  失敗しても登録・ログイン・チャット記録は止めません。
  既存DBへの追随はアカウントAPIの自動追随（`ensureChatSchema` /
  `ensureAccessLogSchema`）でも、手動マイグレーション
  `apps/account/database/migration-2026-12-22-access-log.sql` でもできます
  （最新のDB構造の正は `apps/account/database/schema.sql`）。
  プレイヤー向けのチャット履歴はログイン必須の `GET /me/chat/history` で
  全期間を新しい順にページング取得でき、IPアドレスと `secretId` は返しません
- **招待コード（2026-12-18）**: 全アカウント（既存含む）が8文字の招待コードを1つ持ちます
  （`user_list.inviteCode`。紛らわしい 0/O・1/I/L を除く31文字から発行し、既存アカウント分は
  アカウントAPIが自動で後付けします）。新規登録時にコードを入れると新規側へ即時100,000コイン、
  登録時に忘れても**登録から1ヶ月以内**なら後から入れられます（1アカウント1回だけ、自分の
  コードは使用不可。打ち間違いは登録前に弾きます）。招待した側は、招待された側の**累計走行距離が
  100kmに達した時点**で200,000コイン（走行進捗の更新時に判定。既に100km以上走っていた場合は
  コード使用時に判定）。使用記録は `invite_redemptions` に残し、付与は `coin_ledger` の冪等キー
  （`invite-invitee:{secretId}` / `invite-inviter:{secretId}`）で二重付与を防ぎます。
  自分のコードはトップページとプレイ画面の「招待」ダイアログ（共有ボタン・コピーつき）と
  招待ページ `/invite` で見られ、`/invite` では使ってくれた人の一覧（名前・表示ID・登録日・
  コード使用日・累計走行距離・特典の支払い状況）も見られます。共有リンク
  （`/account?mode=register&invite=XXXXXXXX`）を開くと新規登録画面にコードが入った状態になります。
  メールアドレス・内部IDは一覧に出しません。実装は `apps/account/src/InviteTrait.php`、
  `apps/client/src/components/InviteDialog.vue`、`apps/client/src/pages/InvitePage.vue` です
- **車両価格（2026-12-18）**: 軽系8車種と原付以外は1車種30,000コインに変更しました
  （従来1,000コイン。クライアントとサーバーの `CAR_PRICE` を揃え、残高・所有の判定は
  従来どおりサーバー側です。購入済み車種はそのまま使えます）
- **ログインボーナス（2026-12-18）**: 日本時間で1日1回、500コインを付与します。
  トークンは30日有効で毎日ログインし直すとは限らないため、実際のログイン時だけでなく
  「その日最初に開いたとき」（ログイン直後・起動時のログイン復元・開いたまま日付が
  変わったときの定期同期）にクライアントが `POST /me/login-bonus` を呼びます。
  日付はサーバー時刻を日本時間に直して決め、専用テーブルは作らず `coin_ledger` の
  冪等キー `login-bonus:YYYY-MM-DD`（日本時間の日付）で二重付与を防ぐので、
  端末の時計をずらしたり何度呼んだりしても1日1回しか付きません（別端末・別タブで
  同時に初回が重なった場合も、片方は付与済みとして現在の残高を返します）。
  新規登録した日もその日の分が付きます。受け取ったときは画面上部に
  「ログインボーナス +500コイン（残高○コイン）」のバナーを出し、閉じるか10秒で消えます。
  実装は `EconomyTrait::claimLoginBonus`、`apps/client/src/game/account.ts` の
  `claimLoginBonus`、`apps/client/src/App.vue` のバナーです

管理画面（`/admin`）に入れるアカウントと、アカウント一覧・公開プロフィール:

- 管理画面に入れるのは、ゲームサーバーの環境変数 `ADMIN_USERS` に書いたユーザーIDのアカウントです。
  DB の `role` とは別の設定です
- **有効アカウント一覧**は管理画面（`/admin`）の下部にあります。アカウントデータは
  MySQL 側にあるため、ゲームサーバーが管理セッション（`ADMIN_USERS` のアカウントにだけ
  発行）の認証を通してアカウントAPIの内部APIへ中継し、**`ADMIN_USERS` に載っていれば
  `role=admin` でなくても表示されます**（2026-12-16。それ以前は `role=admin` の場合だけでした。
  中継には `ACCOUNT_INTERNAL_KEY` が必要で、未設定の場合は理由を表示し、`role=admin` の
  アカウントだけ従来の `GET /admin/users` 直接取得へ落ちます）。表示は表示ID・プレイヤー名・role・登録日・
  最終ログイン・コイン残高・累計走行距離・受注/完了/取消件数・違反/事故件数・状態で、表示IDから
  公開プロフィールへリンクします。既定は有効アカウントのみで、チェックで無効も表示できます
- **無効化・有効化**も一覧からできます（自分自身・管理者アカウント・`ADMIN_USERS` の
  アカウントは無効化不可）。
  無効化するとログインできなくなり、既存トークンも失効し、有効アカウント一覧と
  公開プロフィールからも外れます（`user_list.status = 'disabled'`）
- **公開プロフィール `/user/{userId}`** は表示IDで引く誰でも見られるページです。
  プレイヤー名・車種/色/装備・ナンバー・免許証風カード（番号・初回プレイ日・公安委員会・
  優良/一般）・コイン残高・配達完了数・累計獲得・違反/事故件数・クエスト進捗・所有車両・
  登録日を出します。メールアドレス・内部ID（`secretId`）・トークンは出しません。
  存在しないユーザーと無効化されたアカウントは、どちらも「見つかりません」になります
  （無効化されていること自体を漏らさないため）。リンクは管理画面の一覧と
  アカウントページ（自分のプロフィール）にあります

- **ランキング（配達・クエスト・コイン等の順位）はオンラインアカウント実装後にやる**
  （今回は土台までで、ランキング自体は未実装）。集計元は `player_state` と `job_history` です
- コインの増減はサーバー側の取引で検証・記録する形になりました（上記）。
  ランキングはその台帳と集計列を元に実装できます

#### アカウントDBの移行

新規構築は `apps/account/database/schema.sql` だけで完結します。既存ボリュームがある環境では
schema.sql が再実行されませんが、アカウントAPIが不足テーブル・列を自動で足すため、
通常はデプロイ（再ビルド・再起動）と `.env` への `ACCOUNT_INTERNAL_KEY` 追加だけで追随できます。
手で追随させる場合は、schema.sql の新しいテーブル（`player_settings` / `owned_cars` /
`coin_ledger` / `jobs` / `access_sessions` / `player_distance_daily` / `invite_redemptions`）の `CREATE TABLE` をそのまま実行し、列は以下を追加してください
（既にある列はエラーになるため、その列だけ飛ばしてください）:

```sql
ALTER TABLE player_state
  ADD COLUMN odometerKm DECIMAL(12,3) NOT NULL DEFAULT 0,
  ADD COLUMN fuelLevel DOUBLE NOT NULL DEFAULT 0.82,
  ADD COLUMN posX DOUBLE NULL, ADD COLUMN posY DOUBLE NULL,
  ADD COLUMN posZ DOUBLE NULL, ADD COLUMN posHeading DOUBLE NULL,
  ADD COLUMN lastDrivingCoinAt INT NOT NULL DEFAULT 0,
  ADD COLUMN lastProgressAt INT NOT NULL DEFAULT 0;
ALTER TABLE job_history
  ADD COLUMN baseCoins INT NOT NULL DEFAULT 0,
  ADD COLUMN bonusCoins INT NOT NULL DEFAULT 0,
  ADD COLUMN bonusRate DOUBLE NOT NULL DEFAULT 0,
  ADD COLUMN autoUsed TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN elapsedSec INT NOT NULL DEFAULT 0,
  ADD COLUMN violations INT NOT NULL DEFAULT 0,
  ADD COLUMN accidents INT NOT NULL DEFAULT 0,
  ADD COLUMN jobId BIGINT UNSIGNED NULL,
  ADD COLUMN pickupLat DOUBLE NULL, ADD COLUMN pickupLon DOUBLE NULL,
  ADD COLUMN dropoffLat DOUBLE NULL, ADD COLUMN dropoffLon DOUBLE NULL,
  ADD COLUMN acceptedAt INT NULL;
ALTER TABLE jobs
  ADD COLUMN isCompleted TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN pickupLat DOUBLE NULL, ADD COLUMN pickupLon DOUBLE NULL,
  ADD COLUMN dropoffLat DOUBLE NULL, ADD COLUMN dropoffLon DOUBLE NULL,
  ADD COLUMN acceptedX DOUBLE NULL, ADD COLUMN acceptedZ DOUBLE NULL,
  ADD COLUMN acceptedLat DOUBLE NULL, ADD COLUMN acceptedLon DOUBLE NULL,
  ADD COLUMN cancelledAt INT NULL, ADD COLUMN finishedAt INT NULL;
-- 既存の受注記録へ緯度経度・完了可否・終了時刻を後埋め（自動追随では列追加時に実行される）
UPDATE jobs SET pickupLat = 35.6795 - pickupZ / 110950,
  pickupLon = 139.7625 + pickupX / 90424.37455848884,
  dropoffLat = 35.6795 - dropoffZ / 110950,
  dropoffLon = 139.7625 + dropoffX / 90424.37455848884
 WHERE pickupLat IS NULL;
UPDATE jobs SET isCompleted = 1, finishedAt = COALESCE(finishedAt, completedAt)
 WHERE status = 'completed';
UPDATE jobs SET finishedAt = expiresAt WHERE status = 'expired' AND finishedAt IS NULL;
-- 招待コード（2026-12-18。既存アカウントへのコード発行はAPIが自動で行う）
ALTER TABLE user_list ADD COLUMN inviteCode VARCHAR(8) NULL,
  ADD UNIQUE KEY uq_user_invite_code (inviteCode);
-- さらに古い環境（ログイン試行まわりの列が無い場合）
ALTER TABLE user_list ADD COLUMN lastLoginAt INT NULL;
ALTER TABLE user_secret_list
  ADD COLUMN otpExpiresAt INT NULL, ADD COLUMN otpAttempts INT NOT NULL DEFAULT 0,
  ADD COLUMN otpSentAt INT NULL, ADD COLUMN resetOtp TEXT NULL,
  ADD COLUMN resetOtpExpiresAt INT NULL, ADD COLUMN resetOtpAttempts INT NOT NULL DEFAULT 0,
  ADD COLUMN resetOtpSentAt INT NULL;
```

#### 審査用アカウントの作成・無効化

Google Play 審査等でメール6桁コードを受け取れない審査員向けに、
`user_list.status='review'` のアカウントだけパスワード確認後にコードなしで
ログイン完了します（通常アカウントは従来どおり2段階）。登録APIでは作れないため、
サーバーのLinux上で以下のコマンドを実行してDBへ直接作成します。
パスワードは対話入力（履歴に残りません）で、ハッシュ化は `shutoko-account`
コンテナの PHP `password_hash()` で行います。DB接続情報は `shutoko-mysql`
コンテナ内の環境変数を使うため、コマンド内に実値は書きません。

```bash
REVIEW_USER_ID='play-review'   # ← ログインID（半角英数字と _ . - の3〜64文字）
REVIEW_NAME='Play Review'      # ← 表示名
read -rsp '審査用パスワード（8文字以上）: ' REVIEW_PASSWORD; echo
HASH=$(docker exec shutoko-account php -r 'echo password_hash($argv[1], PASSWORD_DEFAULT);' -- "$REVIEW_PASSWORD")
unset REVIEW_PASSWORD
docker exec -i shutoko-mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql --default-character-set=utf8mb4 -u"$MYSQL_USER" "$MYSQL_DATABASE"' <<SQL
START TRANSACTION;
SET @secretId = LOWER(HEX(RANDOM_BYTES(24)));
SET @now = UNIX_TIMESTAMP();
INSERT INTO user_list (secretId, userId, createdAt, lastLoginAt, status, role, inviteCode)
  VALUES (@secretId, '$REVIEW_USER_ID', @now, NULL, 'review', 'user', NULL);
INSERT INTO user_secret_list (secretId, password, otp) VALUES (@secretId, '$HASH', NULL);
INSERT INTO user_mail_list (secretId, mailAddress, status, token) VALUES (@secretId, NULL, 'None', NULL);
INSERT INTO user_profile_list (secretId, icon, coverImg, name, message) VALUES (@secretId, NULL, NULL, '$REVIEW_NAME', NULL);
INSERT INTO player_state (secretId, coins, totalEarned, updatedAt) VALUES (@secretId, 1000, 0, @now);
COMMIT;
SELECT userId, status FROM user_list WHERE userId = '$REVIEW_USER_ID';
SQL
```

審査が終わったら必ず無効化してください（ログイン不可＋既存トークン失効）:

```bash
REVIEW_USER_ID='play-review'   # ← 作成したログインID
docker exec -i shutoko-mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql --default-character-set=utf8mb4 -u"$MYSQL_USER" "$MYSQL_DATABASE"' <<SQL
UPDATE user_list SET status = 'disabled' WHERE userId = '$REVIEW_USER_ID';
DELETE t FROM user_accesstoken_list t
  JOIN user_list u ON u.secretId = t.secretId
 WHERE u.userId = '$REVIEW_USER_ID';
SELECT userId, status FROM user_list WHERE userId = '$REVIEW_USER_ID';
SQL
```

公開プロフィールの免許証表示も直しました。`/profile` と `/user/{userId}` で共通の
`LicenseCard.vue`（1200:757固定・カード幅比例）を使い、車プレビューは縦長枠でも
車全体が収まるよう画角からカメラ距離を決めます。免許証番号・初回プレイ日は
サーバー側で発行・固定して公開APIが返すため、登録直後で未同期でも「－」になりません
（以前は初期同期が届いていないと番号・交付日・ナンバーが既定値のまま出ていました。
Authorization ヘッダーが Apache で `$_SERVER` に入らない環境向けのフォールバックも入れました）。

### Android 版（Capacitor）

スマホアプリ版は、Web 版と同じクライアント（`apps/client`）を Capacitor で
Android アプリに包んだものです。設定は `apps/client/capacitor.config.ts`
（appId `xyz.enoki.kei`、アプリ名 `Kei Drive`、`webDir: 'dist'`。
ログイン情報のオートフィルと App Links のため、アプリ内のオリジンは
旧URLと同じ `https://shutoko.enoki.xyz` に据え置いています（正式URLは kei.enoki.xyz。オリジンを変えると保存済み localStorage・ログイン状態が引き継がれないため）
（`server.hostname: 'shutoko.enoki.xyz'`、`server.androidScheme: 'https'`。
中身は同梱の `dist/` をローカル配信するもので、サイトへ取りに行くわけでは
ありません）。自宅サーバーへ `ws://`（暗号化なし）でつなぐため
`cleartext: true` も有効にしています。オリジンが旧版（`http://localhost`）から
変わるため、旧版で保存したログイン状態・端末設定（localStorage）は
引き継がれません。アカウントAPIは同名ホストへの fetch がローカル配信に
吸われないよう、`game/account.ts` が CapacitorHttp（ネイティブHTTP）で呼びます）。

前提:

- Node.js 22.18 以上と、リポジトリのルートでの `npm install`（済んでいれば不要）
- Android Studio（Android SDK と JDK は Android Studio 同梱のものを使う。
  初回起動時に SDK のダウンロードが走ります）。compileSdk は **37**、
  targetSdk は **36（Android 16）**に固定しているので、Android Studio の
  SDK Manager で API 37 の SDK Platform を入れておいてください
  （compileSdk を 37 にするのは、Capacitor 9.1.1 の androidx.core 1.19.1 が
  compileSdk 37 以上を要求するためです。compileSdk は使える API の上限で、
  実行時の挙動を決める targetSdk とは別に上げられるので、targetSdk は
  36 のままにしています）
- アイコンの元画像を作り直すときだけ Python と Pillow（`pip install pillow`）

手順:

```bash
# リポジトリのルートで（初回だけ）
npm install

cd apps/client
npx cap add android     # 最初の1回だけ（android/ フォルダができる）
cd ../..
npm run android:sync    # ルートの転送スクリプト（実体は apps/client 側。
                        #   vite build → cap sync android → scripts/patch-android.mjs）
npm run android:open    # Android Studio で android/ を開く
```

アプリアイコンとスプラッシュ（`android/` を作り直したときと、デザインを変えたとき）:

```bash
# 元画像（apps/client/assets/ の icon.png 等 1024x1024、splash.png 等 2732x2732）を
# PWA アイコンと同じ図形から作る。リポジトリのルートで実行
python tools/icons/make_icons.py apps/client/public/icons

# 元画像から Android のランチャーアイコン・スプラッシュを生成する
# （@capacitor/assets は devDependencies に入っている。apps/client で実行するのが正本で、
#   ルートからは npm run android:assets でも同じ）
cd apps/client
npx capacitor-assets generate --android
cd ../..
npm run android:sync    # 生成後に同期し直してからアプリをビルドする
```

- 元画像は `apps/client/assets/`（`icon.png` / `icon-foreground.png` /
  `icon-background.png` / `splash.png` / `splash-dark.png`）。前景・背景を分けた
  アダプティブアイコンも生成されます。生成物は `android/app/src/main/res/` の
  `mipmap-*` / `drawable-*` で、`android/` ごと `.gitignore` 対象です。
  `cap sync` ではアイコンは上書きされませんが、`android/` を作り直したら
  上の生成をやり直してください
- 元画像の PNG 自体は、生成したマシンからコミットしておくと次回から
  `make_icons.py` の実行を省略できます（図形の正本は `tools/icons/make_icons.py`）

- `npm run android:sync` は Web ビルド（`apps/client/dist/`）を Android
  プロジェクトへコピーし、最後に自動パッチを当てます。**地図データ
  （`public/data/`）は Android 版に同梱しません**（2026-12-25決定）。
  タイルが6.5万ファイル超あり、同梱すると APK の zip エントリ上限
  65,535件を超えて `:app:packageDebug` が
  「Too many zip entries」で失敗するためです。`android:sync` は
  `SHUTOKO_SKIP_PUBLIC_DATA=1` で dist へのデータコピーを止め、
  `VITE_DATA_BASE_URL=https://kei.enoki.xyz/data` で取得先を本番配信へ
  向けます（取得の基点は `src/game/dataSource.ts` の `DATA`、Worker へも
  URL で渡るため追随します。本番 `/data/` は
  `Access-Control-Allow-Origin: *` 付きで配信されているため、アプリの
  オリジン `https://shutoko.enoki.xyz` からの fetch でも CORS で止まりません）。
  初回表示には通信が必要で、オフラインでは地図データが読めません。
  その分 APK は大幅に軽くなります。クライアントのソースを変えたら、
  毎回これを実行してからアプリをビルドし直してください（データだけの
  更新は本番配信側の反映で足り、アプリの再ビルドは不要です）
- 実機・実機確認用 APK は Android Studio の Run（▶）でビルド・インストールします。
  デバッグ APK の生成物は `apps/client/android/app/build/outputs/apk/debug/app-debug.apk`
- ストア提出用の署名付き AAB は Android Studio の
  Build → Generate Signed App Bundle / APK から作ります。署名鍵（keystore）は
  リポジトリに入っていないので、手元で用意して保管してください
  （生成物の `android/` 自体も `.gitignore` 対象でリポジトリに入っていません。
  別のマシンでは `npx cap add android` からやり直しになります）
- バージョンの正本は `apps/client/package.json` の `version`（現在 0.1.2）です。
  上げるときはここだけ変えてください。Android の `versionName` /
  `versionCode`（major×10000＋minor×100＋patch。例: 0.1.2 → 102）は
  `npm run android:sync` の自動パッチが `app/build.gradle` へ反映し、
  Electron のインストーラー名（`Kei Drive Setup <version>.exe`）と
  GitHub Releases のタグ（`v<version>`）も同じ値から作ります。
  サーバー・共有パッケージ（`apps/server/package.json` /
  `packages/shared/package.json`）の `version` も揃えて上げてください。
  バージョンを上げたら、Windows 側でアプリ（Android / Electron）を
  ビルドし直してください（インストーラー名が変わるため、古い成果物は
  リリーススクリプトが警告します）

アプリの設定画面で、サーバーに `ws://自宅サーバーのIP:8787` を入れます（空欄ならオフライン）。

Android アプリは向きを固定しません（トップ・ログイン・設定は縦画面、プレイだけ横向きに固定します。WebView 内では Web 側の `screen.orientation.lock` が効かないため、プレイ中だけ公式プラグイン `@capacitor/screen-orientation` で横向きに固定し、プレイを離れると解除します。実装は `LandscapeGate.vue`。大画面＝タブレット等では Android 16 以降この固定が無効になる場合があり、そのときは縦向き案内表示に任せます。`android:sync` のログ「向き固定なし」は仕様どおりという意味です）。`android/` フォルダは生成物でリポジトリに入っていないため、アプリID・SDK・権限などの設定の正本は `capacitor.config.ts` とパッチスクリプトに置き、`npm run android:sync` の最後に `apps/client/scripts/patch-android.mjs` が生成物へ自動でパッチを当てます（何度実行しても同じ結果。`android/` をリポジトリに入れる方式にしないのは、生成物の差分でリポジトリが膨らむのと、Capacitor の更新でテンプレートが変わるたびに手作業の追随が要るためです）。

- `AndroidManifest.xml` の `MainActivity` の向き固定を外す（`android:screenOrientation="unspecified"`。以前の `sensorLandscape` 固定もこれで解除されます。反映には `npm run android:sync` の再実行とアプリの再ビルドが必要です）
- `AndroidManifest.xml` に必要な権限だけを定義する（下表）と、自宅サーバーへの `ws://` 接続のための `android:usesCleartextTraffic="true"`（`capacitor.config.ts` の `server.cleartext: true` と対。暗号化なしの自宅サーバーにつなぐためのもので、サーバーを `wss://` 化したら両方外してください）
- `android/variables.gradle` の `compileSdkVersion` を **37**、`targetSdkVersion` を **36** に固定する（`app/build.gradle` に数値が直書きされている場合も同様。`rootProject.ext.*` 参照は触りません。compileSdk だけ 37 なのは、Capacitor 9.1.1 の androidx.core:core / core-ktx 1.19.1 が compileSdk 37 以上を要求し、36 だと AAR metadata チェックでビルドが止まるためです。targetSdk は実行時の挙動の対象なので 36 のままです。Capacitor 9 のテンプレートは `app/build.gradle` に targetSdk の行が無く、そのままだと compileSdk 扱いになるため、無い場合は `defaultConfig` に `targetSdkVersion rootProject.ext.targetSdkVersion` を足します。ビルドには Android Studio の SDK Manager で API 37 の SDK Platform が必要です）
- `app/build.gradle` の `applicationId` と `namespace` を `xyz.enoki.kei` に固定する（正本は `capacitor.config.ts` の `appId`。2026-12-25に旧アプリIDから変更し、既存 `android/` の Java パッケージも新ID配下へ自動で移す。Android では旧アプリとは別アプリ扱いになり、ログイン・端末設定は引き継がれず、Google Play でも新規アプリ登録になる。Electron の `build.appId` も同じ値に揃えてある）。あわせて `versionName` / `versionCode` を `apps/client/package.json` の `version`（正本。現在 0.1.2）に合わせる（`versionCode` は major×10000＋minor×100＋patch で、0.1.2 なら 102）
- `MainActivity.java` に、ステータスバーとナビゲーションバーを隠す没入モード（端からスワイプすると一時的に表示）と、WebView のオートフィル有効化（`setImportantForAutofill`）。生成直後の形（空のクラス、または Capacitor 9 のテンプレートの `EdgeToEdge.enable(this)` だけの `onCreate`。`EdgeToEdge` は消さずに残します）だけを置き換えます。旧パッチ適用済み（没入モードだけ）の形にはオートフィル有効化だけを足します
- `MainActivity.java` に、WebView レンダラ異常終了（`onRenderProcessGone`）とメモリ逼迫（`onTrimMemory`）からの省メモリ復帰（下記）。旧パッチ適用済みの形には不足分だけを足します。`android:largeHeap` は WebView のレンダラプロセスには効かないため入れません
- App Links とログイン情報共有の紐付け（下記）: `MainActivity` に `https://kei.enoki.xyz` と旧 `https://shutoko.enoki.xyz` の intent-filter（`android:autoVerify="true"`）と、`asset_statements` の meta-data＋`res/values/strings.xml` の定義（サイト側 `/.well-known/assetlinks.json` への参照）を入れます
- アプリ名（ランチャー／タスク表示名）を `Kei Drive` に固定する（正本は `capacitor.config.ts` の `appName`。`cap add` 時点の旧名が既存 `android/` の `strings.xml` / `AndroidManifest.xml` に残り `cap sync` では更新されないため、`strings.xml` の `app_name` / `title_activity_main` と manifest の `android:label` を毎回揃えます）

権限はゲームの実機能から必要なものだけに絞っています（いずれも通常権限で、実行時の許可ダイアログは出ません）:

| 権限 | 理由 |
|---|---|
| `android.permission.INTERNET` | ゲームサーバー（WebSocket）とオンラインアカウントAPIへの接続 |
| `android.permission.ACCESS_NETWORK_STATE` | オンライン／オフラインの判定 |
| `android.permission.WAKE_LOCK` | プレイ中に画面を消さない（Screen Wake Lock） |

通知（`POST_NOTIFICATIONS`）・位置情報・カメラ・マイク・ストレージ等は使っていないので入れていません。機能を足して必要になったら、`patch-android.mjs` の権限リストとこの表を一緒に更新してください。

`MainActivity.java` を手作業で書き換えている場合は上書きせず警告だけ出すので、その場合は没入モードを手作業で入れてください。

#### レンダラ異常終了・メモリ逼迫からの省メモリ復帰

WebView のレンダラプロセスがメモリ不足等で死ぬと、未処理（`onRenderProcessGone` で
true を返さない）ではアプリ本体も道連れで落ちます。自動パッチが `MainActivity.java` へ
入れる処理で、次のように省メモリ再起動へつなぎます（実装はパッチスクリプトの
`RECOVERY_METHODS` と、Web 側の `apps/client/src/androidRecovery.ts`）。

1. `onRenderProcessGone`（Capacitor の `WebViewListener` 経由）で、フラグ
   （`{"didCrash":…,"at":…,"count":…,"reason":"rendererGone"}`）を
   SharedPreferences（`shutoko_recovery`）へ `commit()` で確実に記録し、死んだ
   WebView を破棄して Activity を再生成します。5分以内に4回繰り返したら
   再生成ループを避けて終了します（フラグは残るので、次に手で起動したときは
   省メモリになります）
2. 再生成後の起動で、Web 側が JavascriptInterface
   （`window.ShutokoNative.consumeRendererGoneFlag()`。返すのはフラグ文字列だけで、
   取り出したら消えます）からフラグを受け取り、既存の省メモリ起動チェックポイント
   （localStorage の `shutoko.loadingCheckpoint`。iPhone の読み込みクラッシュ対策と
   共通）へ書き換えます。レンダラが死んだ時点では localStorage へ書けないため、
   この二段構えにしています
3. プレイ開始時に、設定の画質に関わらず「低」画質で起動し、読み込み画面に理由を
   出します。正常に数秒走ればチェックポイントは消えるため、次々回は通常画質に
   戻ります（設定自体は変えず、プレイ中の設定変更では上げられます）

あわせて `onTrimMemory` も処理します。`TRIM_MEMORY_COMPLETE`（バックグラウンドで
殺されそうな状態）では同じフラグ（`reason:"trimMemory"`）を残して次回起動を
省メモリにし、`TRIM_MEMORY_RUNNING_CRITICAL`（前景でメモリ逼迫）ではレンダラが
生きているうちにチェックポイントを直接書き、`shutoko:trimMemory` イベントを
Web 側へ通知します（現状イベントのハンドラは無く、将来のキャッシュ解放用です）。
通常のバックグラウンド遷移（`TRIM_MEMORY_UI_HIDDEN` 等）では書きません。

`android:largeHeap` はアプリプロセスのヒープ上限を上げるもので、WebView の
レンダラプロセスには効かないため入れていません。メモリ自体を減らす対策は
オフライン Worker の道路網CSR詰め替え（docs/graphics.md「軽量化」）側です。

実機確認手順（この開発環境では実機確認ができないため未確認）:

1. `npm run android:sync` のログに「レンダラ異常終了・メモリ逼迫からの省メモリ復帰」が
   出る（または「すでに…レンダラ復帰対応です」）ことを確認し、アプリを再ビルドして入れる
2. プレイ中に Android Studio の Logcat で `Shutoko` タグを見る。レンダラを落とす
   確実な手動手段は無いため、高画質＋オフラインで長時間走る・他アプリでメモリを
   圧迫する等で再現を試み、落ちた場合はアプリが再起動してトップ画面に戻り、
   次のプレイ開始時に「Androidの描画プロセスが…省メモリ再起動」と表示されて
   低画質で始まることを確認する
3. 省メモリ起動で数秒走ってから一度トップへ戻り、再度プレイすると通常画質に
   戻ることを確認する（チェックポイントが消えていること）
4. バックグラウンドへ回して他アプリを多数開き、戻ったときに通常どおり
   復帰すること（通常のバックグラウンド遷移で省メモリにならないこと）も確認する

#### App Links とログイン情報のオートフィル

`https://kei.enoki.xyz/...`（旧 shutoko.enoki.xyz も可）のリンクをスマホで開くとアプリが開き
（Android App Links）、ログイン画面ではブラウザで保存した
shutoko.enoki.xyz のログイン情報（ログインID＋パスワード）が
オートフィルの候補に出るようにしています。仕組みは次の組み合わせです。

- アプリ内のオリジンを `https://shutoko.enoki.xyz` にする
  （`capacitor.config.ts` の `server.hostname` / `server.androidScheme`。
  既定の `http://localhost` だと保存済みログイン情報のドメインと合わず候補に出ません）
- ログイン画面の入力欄に `autocomplete`（`username` / `current-password` /
  `new-password` / `email` / 6桁コードは `one-time-code`）と `name` を付ける
  （`AccountPage.vue`）
- `AndroidManifest.xml` の intent-filter（autoVerify）と
  `asset_statements`（`patch-android.mjs` が自動で入れます）
- サイト側の Digital Asset Links ファイル
  `https://shutoko.enoki.xyz/.well-known/assetlinks.json`
  （正本は `apps/client/public/.well-known/assetlinks.json`。Vite のビルドで
  `dist/.well-known/assetlinks.json` になり、通常のクライアントデプロイで
  そのまま公開されます。`handle_all_urls` が App Links、
  `get_login_creds` がログイン情報共有の宣言です）
- リンクで開かれたら `@capacitor/app` の `appUrlOpen` / `getLaunchUrl` で
  URL を受け取り、Web 版と同じパスとして開く（`apps/client/src/deepLinks.ts`。
  `/data/`・`/account-api/`・`/.well-known/` 等ページでないパスは開きません）

**署名証明書の SHA-256 フィンガープリントの登録**:
`assetlinks.json` の `sha256_cert_fingerprints` には、開発機の
デバッグ用 keystore（`~/.android/debug.keystore`、Android Studio の Run で
入れるアプリ）の SHA-256 を登録済みです。リリース用 keystore や
Google Play のアプリ署名鍵で署名したアプリでも効かせる場合は、その証明書の
SHA-256 を配列に追加してコミットし、クライアントをデプロイしてください
（不正な値が残ると検証に失敗します）。デバッグ用とリリース用は別物なので、
両方使う場合は両方を配列に入れます。別のマシンでデバッグビルドを入れる場合は、
そのマシンのデバッグ用 SHA-256 も追加が必要です。

```powershell
# デバッグ用（Android Studio の Run で入れるアプリ。パスワードは android）
keytool -list -v -keystore $env:USERPROFILE\.android\debug.keystore -alias androiddebugkey -storepass android -keypass android
# リリース用（自分の keystore とエイリアスに置き換える）
keytool -list -v -keystore <自分のkeystore> -alias <エイリアス>
```

`keytool` が見つからない場合は、Android Studio 同梱の JDK
（例: `C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe`。
インストール先のフォルダ名が `Android Studio1` 等になっていることもあります）
のものをフルパスで実行してください。

出力の「SHA256:」の値（コロン区切りの16進数）をそのまま入れます。
Google Play で配布する場合は、Play Console の
「テストとリリース → アプリの完全性 → アプリ署名鍵証明書」の SHA-256 も
必要です（アップロード鍵とは別物です）。

反映と確認の順序:

1. `assetlinks.json` に必要なフィンガープリントが入っていることを確認し（デバッグ用は登録済み）、クライアントをデプロイする
2. `curl https://shutoko.enoki.xyz/.well-known/assetlinks.json` が
   HTTP 200・`Content-Type: application/json` で返ることを確認する
   （リダイレクトがあると検証に失敗します）
3. `npm install` → `npm run android:sync` → アプリを再ビルドして実機へ入れ直す
   （App Links の検証はインストール時に行われます）
4. `adb shell pm get-app-links xyz.enoki.kei` で
   `shutoko.enoki.xyz` が `verified` になっていることを確認する
5. ブラウザや他アプリから `https://shutoko.enoki.xyz/play` 等を開いて
   アプリが開くこと、ログイン画面で保存済みログイン情報の候補が出ることを確認する

注意: Google パスワードマネージャーとのログイン情報共有は、配布形態や
端末側のオートフィル設定によって候補の出方が変わります。候補が出ない場合は、
端末の「設定 → パスワードとアカウント」でオートフィルサービスが有効か、
ブラウザ側で shutoko.enoki.xyz のログイン情報が保存されているかを確認してください。

### Windows 版（Electron）

Windows 版は、Web 版と同じクライアント（`apps/client`）を Electron で包んだものです。
起動ファイルは `apps/client/electron/main.cjs` で、製品版は `dist/` の中身を
`app://game/` として配信して開きます（`file://` だと fetch や Web Worker が
使えないため独自スキームを使います）。このスキームには `secure: true` を
付けています。付けないと安全な接続（セキュアコンテキスト）と見なされず
AudioWorklet が使えなくなり、エンジン音が物理モデル
（`vehicles/engineWorklet.ts`）ではなく従来の波形ループの音に落ちます
（2026-12-15 に「Electron 版だけエンジン音が古い」と報告され判明。
中身は同梱 `dist/` の配信だけなので https と同じ扱いにしています）。
インストーラーの設定は
`apps/client/package.json` の `build`（appId `xyz.enoki.kei`、
productName `Kei Drive`、出力先 `release/`、Windows ターゲットは NSIS）です。

前提:

- Node.js 22.18 以上と、リポジトリのルートでの `npm install`（済んでいれば不要）
- インストーラー作成（`electron:build`）は Windows 上で実行します
  （`electron-builder --win --x64`）

手順:

```bash
# リポジトリのルートで（初回だけ）
npm install

# アプリアイコン（apps/client/build/icon.png 1024x1024 と icon.ico）を生成する。
# PWA・Android と同じ図形（夜空＋オレンジの環状線＋テールランプ）で、
# electron:build の前に1回実行しておく（デザインを変えたときも再実行。
# Pillow が無ければ先に pip install pillow）
python tools/icons/make_icons.py apps/client/public/icons

# ルートの転送スクリプト（実体は apps/client/package.json 側）なので、
# リポジトリのルートからそのまま実行できます
npm run electron:dev     # 開発（先に別ターミナルで npm run dev:client を起動しておく。
                         #   http://localhost:5173 を Electron で開く）
npm run electron:build   # vite build（データ同梱なし）→ electron-builder --win --x64
```

- `npm run electron:build` の生成物は `apps/client/release/` の
  NSIS インストーラー（`Kei Drive Setup <バージョン>.exe`）です。
  バージョンは `apps/client/package.json` の `version` が使われるので、
  リリース時はそこを上げてください。`release/` は `.gitignore` 対象です
- インストーラーには Web ビルド成果物（`dist/`）と `electron/` が入ります。
  道路・建物等のデータ（`public/data/`）は同梱しません（2026-12-25決定。
  同梱するとインストーラーが563MBになるため）。`electron:build` が
  `SHUTOKO_SKIP_PUBLIC_DATA=1` と
  `VITE_DATA_BASE_URL=https://kei.enoki.xyz/data` を付けてビルドするので、
  実行時に本番サイトからオンライン取得します。初回表示に通信が必要で、
  オフラインでは地図データが読めません。その分インストーラーは数十MBに
  軽くなり、データ更新だけなら再配布も不要です。開発用の `electron:dev` は
  従来どおりローカルの dev サーバー（同梱データ参照）を使います
- アプリアイコンは `apps/client/build/icon.png`（1024x1024、角丸・透明背景）と
  `apps/client/build/icon.ico`（16〜256px の複数サイズ入り）を
  `apps/client/package.json` で指定しています。`build.win.icon` は `icon.png`
  （electron-builder が実行ファイル用に `.ico` へ変換する）、
  `build.nsis.installerIcon` / `uninstallerIcon` / `installerHeaderIcon` は
  `icon.ico` です。NSIS（makensis）は PNG を受け付けず、PNG を渡すと
  「Error while loading icon ... invalid icon file」でインストーラー作成が
  失敗するため、NSIS 用は最初から `.ico` で用意します（`make_icons.py` が
  両方生成します）。タスクバー等のウィンドウアイコンは `electron/main.cjs` が
  `build/icon.png`（製品版ではパッケージ内の `dist/icons/icon-512.png`）を指定します。
  `build/icon.png` が無いと「default Electron icon is used」と出て既定の
  Electron アイコンになるので、上の `make_icons.py` を先に実行してください。
  生成した PNG / ICO 自体は、生成したマシンからコミットしておくと次回から生成を
  省略できます（図形の正本は `tools/icons/make_icons.py`。Android の元画像と同じ方式）
- Electron のバージョンは `apps/client/package.json` の devDependencies と
  `build.electronVersion` の両方で固定版（現在 45.6.1）にしています。
  electron-builder はプラットフォーム別バイナリを落とすため `^45.6.0` のような
  範囲指定だと「Electron version ... is a range, not a fixed version」で失敗します。
  上げるときは両方と `package-lock.json` を一緒に更新してください
- コード署名の設定はリポジトリに入っていないため、配布時は Windows の
  SmartScreen 警告が出ることがあります。署名する場合は electron-builder の
  設定と証明書を別途用意してください
- アプリの設定画面で、サーバーに `ws://自宅サーバーのIP:8787` を入れると
  オンライン、空欄ならオフラインで遊べます（Android 版と同じ）
- `app://` スキームは `secure: true` の特権スキームとして登録します
  （モジュール Worker・AudioWorklet 等のセキュアコンテキスト前提の API を
  初回から使えるようにするため）。`/data/`・`/assets/`・拡張子のある
  ファイルが無い場合は `index.html` を 200 で返さず 404 にします
  （欠落が HTML として読み込まれて失敗が見えなくなるため。`/play` 等の
  ページだけ `index.html` を返します）。真っ黒・読み込み失敗の切り分け用に
  F12 / Ctrl+Shift+I で開発者ツールを開けます（メニューバーは隠しています）


### 成果物を GitHub Releases へ上げる

Windows インストーラー（`Kei Drive Setup <バージョン>.exe`、約250MB）と
Android の `app-release.apk` / `app-release.aab`（各約190MB）は、GitHub の
ファイルサイズ制限（100MB）を超えるため通常の `git push` では上げられません
（2026-12-15 に実際に弾かれました）。リポジトリには入れず
（`.gitignore` で `apps/client/release/`、`apps/client/android/`、`*.apk`、
`*.aab`、`*Setup*.exe` を除外済み）、GitHub Releases の添付ファイルとして
配布します。1ファイル2GBまで上げられます。

前提:

- GitHub CLI（`gh`、https://cli.github.com/）が入っていて
  `gh auth login` 済みであること。Windows で winget
  （`winget install --id GitHub.cli -e`）で入れた直後は、開いている
  PowerShell の PATH に `gh` が無く見つからないことがあります
  （2026-12-15 に実際に発生）。その場合もスクリプトが既知の
  インストール先（`C:\Program Files\GitHub CLI\gh.exe` 等）を探して
  フルパスで使うので、そのまま実行できます。PowerShell を開き直せば
  PATH も反映されます
- 成果物がビルド済みであること
  - Windows: `npm run electron:build` → `apps/client/release/Kei Drive Setup <バージョン>.exe`
  - Android APK: `apps/client/android/app/build/outputs/apk/release/app-release.apk`
  - Android AAB: `apps/client/android/app/build/outputs/bundle/release/app-release.aab`
    （APK/AAB は Android Studio の Build → Generate Signed App Bundle / APK で作ります。
    リポジトリ直下や `apps/client/` 直下に置いてあっても拾います）

使い方（リポジトリのルートで）:

```powershell
cd D:\Shutoko
npm run release -- --dry-run # まず探すだけ（何が上がるか確認。アップロードしない）
npm run release              # 成果物を探して GitHub Releases へ上げる（実行前に1回確認あり）
npm run release -- --yes     # 確認プロンプトを省略する
npm run release -- --draft   # 新規作成時に下書きにする
npm run release -- --help    # 使い方を表示する
```

- タグは `apps/client/package.json` の `version` から `v<バージョン>`
  （例: `v0.1.1`）を作ります。変えたい場合は
  `npm run release -- --tag=v0.2.0` のように指定できます
- 同じタグのリリースが既にあれば資産を上書き（`gh release upload --clobber`）、
  無ければ新規作成します。リリースノートは成果物一覧つきで自動生成します
- 見つからない成果物は警告して、あるものだけ上げます。全部無ければエラーで止まります
- 見つかった成果物はサイズと更新日時を表示します。クライアント／共有コードの
  最終コミットより古いファイルは、最新ソースを取り込む前にビルドした古い成果物の可能性がある
  ため警告します（バージョン違いの Setup.exe が複数ある場合は一番新しいものを
  拾います）
- アップロード直前に、対話端末では1回確認します（既存リリースの資産上書きは
  取り消せないため）。`--yes` で省略できます
- 手元の HEAD が `origin/main` と違う場合は警告します。タグはリモート側の
  コミットに付くため、ソースの変更は先に push しておくのがおすすめです
- 実体は `tools/release.mjs` です。対象リポジトリは `origin` の URL から
  決めます（取れなければ `jikantoki/shutoko`）

間違えて成果物をコミットして push が弾かれた場合の片付け
（成果物ファイル自体は消えません）:

```powershell
cd D:\Shutoko
git rm --cached -r --ignore-unmatch apps/client/release apps/client/android/app/build/outputs
git rm --cached --ignore-unmatch app-release.apk app-release.aab "Kei Drive Setup 0.1.1.exe"
git status --short   # 成果物が untracked / ignored 側に出ていないか確認
```

そのうえで `.gitignore` の変更と一緒にコミットし直して push してください。
既にコミット済みの巨大ファイルは、上の `git rm --cached` を含む新しい
コミットを作るだけでは履歴から消えず push が弾かれ続けます。その場合は
成果物を含むコミット自体を作り直す（例: `git reset --soft origin/main` で
変更をステージに戻し、成果物を外してからコミットし直す）必要があります。
