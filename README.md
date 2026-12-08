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
  icons/make_icons.py    アプリのアイコンを作る（PWA・ファビコン）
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

## ページ

| アドレス | 内容 |
|---|---|
| `/` | ゲームの紹介ページ（アプリ版では `/settings` に転送） |
| `/settings` | プレイヤー名・車の色・ナンバー・画質・サーバーの設定 |
| `/play` | プレイ画面 |

ブラウザ版は PWA に対応しています。「アプリとしてインストール」ボタン、またはブラウザのメニューからホーム画面に追加できます。
一度読み込んだ道路・建物データは端末に保存されるので、2回目からは早く起動します。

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

`docker-compose.yml` の環境変数で、サーバーの動きを変えられます。

| 変数 | 内容 | 既定 |
|---|---|---|
| `TRAFFIC_COUNT` | MOB の台数（増やすほど渋滞しやすい） | 2500 |
| `START_HOUR` | 起動したときのゲーム内の時刻（0〜24） | 17 |
| `DAY_MINUTES` | ゲーム内の1日が現実の何分か（0 で時刻を止める） | 20 |
| `ADMIN_TOKEN` | 時刻を変える管理用URLの合言葉（空なら管理用URLは無効） | 空 |

### 遊んでいる途中で時刻を変える

`ADMIN_TOKEN` を設定しておくと、サーバーを止めずに時刻を変えられます。つないでいる全員にすぐ反映されます。

```bash
# 12時にする
curl "https://s.shutoko.enoki.xyz/admin/time?token=合言葉&hour=12"
# 22時にして、時間を止める
curl "https://s.shutoko.enoki.xyz/admin/time?token=合言葉&hour=22&day=0"
# 1日を60分にする（時刻はそのまま）
curl "https://s.shutoko.enoki.xyz/admin/time?token=合言葉&day=60"
```

今の時刻は `/health` でも確認できます。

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
| 視点を回す | マウスでドラッグ | 画面をドラッグ（スマホ） |
| 地図を開く | M（ミニマップをクリック） | ミニマップをタップ |

スマホ・タブレットでは画面にボタンが出ます。

右上のミニマップは進行方向が上です。オレンジが首都高、灰色が一般道、白い点が MOB、青い点がほかのプレイヤーです。クリックすると全体地図が開きます（ドラッグで移動、ホイール・ピンチで拡大縮小）。
IC・JCT の名前は、半径1km以内のものだけ、その場所の上空に緑の看板で表示されます（遠いほど小さく見え、ビルに隠れることもあります）。

## 車

- 車種はセダン・軽自動車・ミニバン・クーペの4種類。初めて起動したときはランダムで、設定（または走行中の「車・ナンバー」）で変えられます。車種ごとに最高速・加速・グリップが違います
- ボディカラーは12色から選ぶか、好きな色を指定できます
- バックしているときはバックランプが点きます（ほかのプレイヤーの車も）
- 画質「高」では、車のガラスが透明度30%になって車内が見え、近くの MOB にランダムなナンバープレートが付きます

## 建物

PLATEAU の建物（LOD1）に、外壁パターンを6種類（オフィス・連続窓・ガラス張り・マンション・雑居ビル・低層タイル）用意し、建物ごとにランダムに割り当てています。高い建物ほどオフィス・ガラス張りが、低い建物ほどマンション・雑居ビルが出やすくなっています。

## 昼と夜

太陽は 6時に東から昇り、12時に南、18時に西へ沈みます。夜は街灯・トンネル照明・窓の明かり・ヘッドライトが点きます。画質「高」では、車の周り約200mに太陽の影が出ます。
オフライン（1人用）のときは、設定画面で時刻と1日の長さを変えられます。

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
