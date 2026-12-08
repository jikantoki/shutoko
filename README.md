# Shutoko Drive（首都高ドライブ）デモ

夜の首都高（C1 都心環状線とその周辺）を走れる 3D ドライブゲームのデモです。

- 建物は PLATEAU（国土交通省の3D都市モデル）の LOD1 を「豆腐」として表示し、窓の明かりはシェーダーで描画
- 道路は OpenStreetMap から作った道路ネットワークに、路面・壁・高架・トンネル・街灯を自動生成
- MOB（自動運転の車）はサーバーで交通シミュレーション。合流部で自然に渋滞が起きる
- ナンバープレートは自由に書き換え可能。速度超過は検知してカウント
- サーバーなしでも、ブラウザ内でシミュレーションを動かして1人で遊べる（オフライン）

## フォルダ構成

```
packages/shared/   サーバーとクライアントで共用（道路網・交通シミュレーション・通信形式・ナンバー）
apps/server/       ゲームサーバー（Node.js + WebSocket）。Docker で動かす
apps/client/       クライアント（Vue 3 + Three.js）。Web / Android（Capacitor）/ Windows（Electron）
  src/game/          3D 部分（Vue からは Game クラスだけを使う）
    world/             道路・建物・空・信号
    vehicles/          プレイヤーの車・MOB・ナンバー
    net/               サーバー接続・オフライン用シミュレーション
  src/components/    画面の部品（HUD・ナンバー編集・設定）
tools/
  osm/extract_osm.py     OSM（.osm.pbf）から範囲内の道路と信号を取り出す
  road/build-network.ts  道路ネットワーク（network.json）を作る
  plateau/convert-bldg.ts PLATEAU の CityGML を建物タイルに変換
work/              元データ・一時ファイル置き場（git には入れない）
```

## 必要なもの

- Node.js **22.18 以上**（`.ts` のツールやサーバーをそのまま実行するため）
- Python 3 と pyosmium（`pip install osmium`）… OSM の取り出しのときだけ
- Docker（サーバーを動かすとき）
- Android Studio（Android 版をビルドするとき）

## 1. データを作る

`work/` に元データを置いてから実行します。

| 置くもの | 置き場所 |
|---|---|
| PLATEAU 東京都23区 CityGML の `udx/bldg/*.gml`（使う範囲だけ） | `work/plateau/bldg/` |
| Geofabrik の関東 `.osm.pbf` | `work/` |

```bash
npm install

# OSM から道路を取り出す（ファイル名は手元のものに合わせる）
python tools/osm/extract_osm.py work/kanto-261207.osm.pbf work/osm/c1_area.geojson

# 道路ネットワークと建物タイルを作る → apps/client/public/data/
npm run data
```

取り出す範囲は `tools/osm/extract_osm.py` の `BBOX` で変えられます。
建物は `work/plateau/bldg/` に置いた gml がすべて変換されます（C1 周辺は約 54 ファイル・8 万棟）。

## 2. 開発中に動かす

```bash
npm run dev:client      # http://localhost:5173 （オフライン・1人で遊べる）
npm run dev:server      # ゲームサーバー（ws://localhost:8787）
```

設定画面の「サーバー」に `ws://localhost:8787` を入れるとオンラインになります。

## 3. 自宅サーバー（Docker）で動かす

データを作ったあとで:

```bash
docker compose up -d --build
```

ブラウザで `http://サーバーのIP:8787` を開くと、そのまま遊べます（自動でそのサーバーに接続）。
MOB の台数は `docker-compose.yml` の `TRAFFIC_COUNT` で変えられます。

## 4. Android 版（Capacitor）

```bash
cd apps/client
npx cap add android     # 最初の1回だけ（android/ フォルダができる）
npm run android:sync    # ビルドして Android プロジェクトにコピー
npm run android:open    # Android Studio で開いてビルド・実行
```

アプリの設定画面で、サーバーに `ws://自宅サーバーのIP:8787` を入れます（空欄ならオフライン）。

## 5. Windows 版（Electron）

```bash
cd apps/client
npm run electron:dev     # 開発（先に npm run dev を起動しておく）
npm run electron:build   # apps/client/release/ にインストーラーができる
```

## 操作

| 操作 | キーボード | ゲームパッド・ハンコン |
|---|---|---|
| アクセル | W / ↑ | RT |
| ブレーキ・バック | S / ↓ | LT |
| ハンドル | A D / ← → | 左スティック・ハンドル |
| サイドブレーキ | Space | A |
| 道路に戻る | R | Y |
| 視点切り替え | C | Back |

スマホ・タブレットでは画面にボタンが出ます。

## 性能の確認

画面左上に fps・描画命令の数・三角形の数・表示中の MOB 台数・建物の数が出ます。
重いときは設定で画質を「低」にしてください（建物の読み込み範囲・解像度・光のにじみが減ります）。

## わかっている制限（デモ段階）

- 高さは OSM の `bridge`・`tunnel`・`layer` タグからの推定。JCT の立体交差の高さは実際と違うところがある
- MOB は高速道路だけ。一般道の MOB と、信号・一時停止を守る動きはまだ（信号機の表示だけある）
- 建物の地面の高さはすべて 0（山の手の起伏は無視）
- 座標は東京駅付近を原点にした簡易変換。50km 四方に広げるときは平面直角座標系（第IX系）に置き換える

## データの出典

- 建物: [PLATEAU](https://www.mlit.go.jp/plateau/)（国土交通省）
- 道路・信号: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors（ODbL）
