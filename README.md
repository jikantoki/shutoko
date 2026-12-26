# Kei Drive ― 実在の街を、みんなで走る。

東京とその周辺（一都三県。23区＋多摩地域＋埼玉11市＋千葉9市＋神奈川4市、東京湾アクアライン含む）の首都高速と一般道（下道）を、実データの道路・建物で走れる 3D ドライブゲームです。核は「東京や首都高を下道含めて本当の意味で走れる」ことで、配達・タクシー・クエスト等のゲーム要素はその核を強める範囲で足しています。現在の本番範囲は `metro-expanded`（道路約180万本・建物約594万棟）で、エリアは今後も順次拡大していく前提のため、地図データは分割・遅延読み込みが基本です（全域一括読み込みは避ける。棚卸しは docs/development.md の L1〜L11）。

- **公開URL**: https://kei.enoki.xyz（旧 https://shutoko.enoki.xyz と https://keidrive.enoki.xyz からリダイレクト予定。APIは api-kei.enoki.xyz と api-shutoko.enoki.xyz を当面共存させ、どちらからでも同じバックエンドに入る）
- **技術構成**: クライアントは Vue 3 + Three.js（Web / Android（Capacitor）/ Windows（Electron））、サーバーは Node.js + WebSocket
- **データ**: 建物は PLATEAU、道路・鉄道・水面・土地利用・店は OpenStreetMap、地形は国土地理院の標高タイル、交通規制は JARTIC
- サーバーなしでも、ブラウザ内でシミュレーションを動かして1人で遊べます（オフライン）


- 正式名称は **Kei Drive**（2026-12-25決定。旧称 Shutoko Drive）。サブタイトルは「実在の街を、みんなで走る。」、アイコンは軽自動車の黄色ナンバープレートです。アプリIDは Android・Electron とも `xyz.enoki.kei` です（2026-12-25に旧IDから変更。Android では旧アプリとは別アプリ扱いになり、ログイン・端末設定は引き継がれません）。それ以外の内部識別子（`shutoko.*` 保存キー、DB名、`SHUTOKO_*` 環境変数、パッケージ／コンテナ名、protocol 2、リポジトリ名、Capacitor の hostname）は既存ユーザーの更新・ログイン・保存を壊さないため据え置きます。ライセンスは将来的に GPL にする予定です

## 目次（詳細は docs/ へ分割）

作業前に、関係する文書だけ読めば十分です。全体の前提はこの README と
「開発の約束」だけに集約してあります。

- [docs/world.md](docs/world.md) — 何が入っているか（世界・道路と交通の概要・ゲーム要素）、建物・土地利用・店
- [docs/pages-controls.md](docs/pages-controls.md) — ページ一覧、操作、地図
- [docs/ui-redesign-2026-12-26.md](docs/ui-redesign-2026-12-26.md) — UI全面再設計（案内標識・軽ナンバー由来のデザイン言語、全画面監査と統合・分割の判断）
- [docs/r3-muse-input-devices.md](docs/r3-muse-input-devices.md) — ゲームパッド・ハンコン・キーコンフィグ（操作設定）
- [docs/r4-muse39.md](docs/r4-muse39.md) — 入力の再接続・フォーカス喪失時の安全確認と走行回帰の検証記録（実機未検証の範囲を含む）
- [docs/vehicles.md](docs/vehicles.md) — 車（車種・車体・タイヤ・ライト・走行・ナンバー・映り込み）
- [docs/roads-traffic.md](docs/roads-traffic.md) — 道路と交通（高さの推定・交差点・MOB・信号・交通規制・標識）
- [docs/r4-muse38.md](docs/r4-muse38.md) — 標識の誤案内・重なりの間引き（投影矩形判定・実データ前後・生成区間の分割）
- [docs/graphics.md](docs/graphics.md) — 昼と夜・天候・画質、性能の確認
- [docs/r4-muse35.md](docs/r4-muse35.md) — 夜景発光の統一基準（店・建物名看板・窓の発光上限と昼夜ランプ）
- [docs/r4-muse52.md](docs/r4-muse52.md) — 公共施設の建物分類・専用外観・夜間点灯・広告除外（R4 Muse52）
- [docs/development.md](docs/development.md) — 開発（フォルダ構成・外部アセット・データを作る・動かし方・Docker・Android・Windows）
- [docs/r4-opus7.md](docs/r4-opus7.md) — 起動の最終処理の収束と走行中の先読み（原因・実測・接続手順）
- [docs/r3-claude-automated-qa.md](docs/r3-claude-automated-qa.md) — 自動ゲームQA（起動・走行・性能・画像の自動検証と変更前後の比較）
- [docs/r4-muse44.md](docs/r4-muse44.md) — 共通ベンチと1% LOWの信頼性（生フレーム集計・固定シーン計測・基準機再測定）
- [docs/r4-muse51.md](docs/r4-muse51.md) — 屋外広告システム（屋上・壁面・縦長の登録広告、エノキ電気広告、公共施設の除外、プレビュー）
- [docs/r4-muse50.md](docs/r4-muse50.md) — ローディング画面のTips・豆知識・寄付案内（173種＋寄付5パターン、シャッフルバッグ選択、端末別出し分け）
- [docs/r3-claude-server-core.md](docs/r3-claude-server-core.md) — サーバーの起動・メモリ・tick（道路網キャッシュの仕組みと管理コマンド、負荷試験の結果）
- [docs/r4-muse40.md](docs/r4-muse40.md) — 永続キャッシュと巨大読込防止（manifest失敗時のフォールバックガード、初期ダウンロード量の上限、OPFS/IDBとHTTP/SWの正の切り分け）
- [ビルド方法（ブラウザ版・スマホアプリ版・Windows版）](#ビルド方法ブラウザ版スマホアプリ版windows版)（この README 内。要点のみ、詳細は docs/development.md）
- [わかっている制限（ベータ版）](#わかっている制限ベータ版)（この README 内）
- [データの出典](#データの出典)（この README 内）

## ビルド方法（ブラウザ版・スマホアプリ版・Windows版）

前提は Node.js 22.18 以上。最初にリポジトリのルートで `npm install` しておきます
（ワークスペース構成なので、クライアント・サーバー・共有パッケージの依存がまとめて入ります）。
3形態とも同じクライアント（`apps/client`）をビルドしたものです。道路・建物等のデータ
（`apps/client/public/data/`）はブラウザ版ではビルド成果物に含まれますが、
スマホアプリ版（Android）とWindows版（Electron）には同梱しません（Androidはタイルが
6.5万ファイル超ありAPKのzipエントリ上限65,535件を超えるため、Windows版は
インストーラーが563MBになるため）。どちらも実行時に
`https://kei.enoki.xyz/data` からオンライン取得するので、初回表示に通信が必要です
（その分APK・インストーラーは軽くなります）。詳細・前提・生成物の場所は
[docs/development.md](docs/development.md) の「Android 版（Capacitor）」「Windows 版（Electron）」へ。

```bash
# ブラウザ版（Web）: apps/client/dist/ ができる。静的配信するか Docker で動かす
npm run build

# スマホアプリ版（Android / Capacitor）: 要 Android Studio
# （android:sync / android:open / electron:* はルートから実行できる転送スクリプト。
#   実体は apps/client/package.json 側にある）
cd apps/client
npx cap add android     # 最初の1回だけ（android/ フォルダができる）
cd ../..
npm run android:sync    # Webビルドして Android プロジェクトへコピー＋自動パッチ
                        #   （アプリID xyz.enoki.kei、compileSdk 37 / targetSdk 36、必要な権限はここで当たる。
                        #     地図データは同梱せず https://kei.enoki.xyz/data からオンライン取得）
npm run android:assets  # アイコン・スプラッシュ生成（元画像は apps/client/assets/。
                        #   作り直しは python tools/icons/make_icons.py apps/client/public/icons）
npm run android:open    # Android Studio で開いてビルド・実行・署名付きAAB作成

# Windows版（Electron）: apps/client/release/ に NSIS インストーラー（.exe）ができる
python tools/icons/make_icons.py apps/client/public/icons
                        # アプリアイコン生成（apps/client/build/icon.png / icon.ico。初回と
                        #   デザイン変更時。無いと既定の Electron アイコンになる）
npm run electron:build  # リポジトリのルートで実行（地図データは同梱せず
                        #   https://kei.enoki.xyz/data からオンライン取得）

# 成果物を GitHub Releases へ上げる（要 gh CLI + gh auth login）
npm run release -- --dry-run # まず何が上がるか確認だけ（アップロードしない）
npm run release         # Setup.exe / app-release.apk / app-release.aab を探して一発で上げる
                        #   （タグは apps/client/package.json の version から v<version>。
                        #     既存リリースがあれば資産を上書き。実行前に1回確認あり。
                        #     gh が PATH に無くても既知のインストール先を探す）
```

- スマホアプリ版・Windows版は、アプリの設定画面でサーバー
  （例: `ws://自宅サーバーのIP:8787`）を入れるとオンライン、空欄ならオフラインで遊べます
- スマホアプリ版は App Links（`https://kei.enoki.xyz/...` および旧 `https://shutoko.enoki.xyz/...` を開くとアプリが開く）と
  ログイン情報のオートフィルに対応しています。
  `apps/client/public/.well-known/assetlinks.json` には開発機のデバッグ用
  署名証明書のフィンガープリントを登録済みで、クライアントのデプロイで公開されます。
  リリース署名・Play 署名のアプリでも効かせる場合は、その SHA-256 を追加してください
  （手順は docs/development.md の「App Links とログイン情報のオートフィル」）
- `android/` と `apps/client/release/` は生成物でリポジトリに入っていません
  （`.gitignore` 済み。`*.apk` / `*.aab` / `*Setup*.exe` も同様）。成果物は
  100MBを超えて通常の push では上げられないため、配布は GitHub Releases へ
  `npm run release` で上げてください（詳細は docs/development.md の
  「成果物を GitHub Releases へ上げる」）。署名鍵もリポジトリには無いので、
  ストア提出用の署名は Android Studio 側で用意してください

## 開発の約束（人間・AI 共通）

- **ソースを修正したら、その機能と意図を関係する docs/ の文書に都度記載すること。** 別の AI や開発者が後から入っても、前提と背景を共有できる状態を保つため。新しい機能は該当文書へ追記し、仕様が変わったものは古い記述を書き換える（追記だけで矛盾を残さない）。README.md 自体は目次と要点だけに保ち、詳細は docs/ に書く
- データ生成スクリプトを足したら、フォルダ構成と「データを作る」のコマンド一覧にも書く
- 道路・鉄道・水面・地形の高さは実測ではなくタグ等からの推定である前提で、推定の根拠（何mにしたか等）を書く
- 見た目の調整は実写（ストリートビュー等）との比較が基準。比較で見つけた差分と直し方を残す
- **今後追加する車両は、指示がなくても全てハイポリゴン＋丸みで作る**（輪郭の点を細かく打った滑らかなプロファイル、ベベル分割多め、球・円柱・カプセル・チューブ等の丸いパーツ。三角形数は2万程度まで）


## わかっている制限（ベータ版）

現在ベータ版（バージョン 0.2.1）として公開しています。既知の問題として、動作が重い場面があること（画質設定「低」で軽くなります）、建物と道路が重なって見える箇所がまれにあること、分岐・合流の見た目が少しおかしい箇所があることが分かっています。不具合や感想は @jikantoki または info@enoki.xyz へお願いします（運営情報ページ `/info` にも同じ案内があります）。

- 高さは、PLATEAU の橋のモデルがある区間（首都高の約30%）は実測、それ以外は OSM の `bridge`・`tunnel`・`layer` タグからの推定。推定の区間（墨田区・台東区・千代田区の北側、新宿・渋谷・池袋などの西側全部）の JCT の立体交差の高さは実際と違うところがある。西新宿JCT（4号新宿線の上下2層とランプ）は OSM の layer どおりに積むと最大で地面から約28m になり、ランプの坂が急（20% 前後）
- 一般道の MOB は、交差点の中で曲がる車どうしの譲り合い（右折待ちなど）はしない。出口が詰まっている交差点には入らず停止線で待ち、110秒で7m未満しか進めない車は少数ずつ密度へ戻して循環待ちを解く
- JARTIC の規制は緯度経度だけで道路との対応がないので、交差点のすぐそばでは交わる道路に付いてしまうことがある。指定方向外進行禁止は約8,500件のうち約3,400件しか当てはめられていない（交差点の形が OSM と合わないもの、進める先が1つしかないものなど）
- オフライン（1人用）の MOB は、時間帯つきの方向規制を昼の12時として扱う
- 座標は東京駅付近（北緯35.6795・東経139.7625）を原点にした簡易変換（正距円筒。`packages/shared/src/geo.ts`）。当初は「50km 四方に広げるときは平面直角座標系（第IX系）に置き換える」想定でしたが、現在の一都三県（東西約125km・南北約78km）でもこの変換のまま本番稼働しています。全データ（道路・建物・店・地形等）と保存位置が同じ変換で揃っているため内部の整合は保たれますが、原点から離れるほど実距離との東西スケールのずれ（緯度による経度1度の長さの違いを原点で固定している分）が大きくなります。置き換える場合は全データの再生成と保存位置・ジャンプ先等の移行が要るため、軽くは替えられません。新規データ生成も必ず同じ変換（`tools/area.json` の origin）を使うこと

## データの出典

- 建物: [PLATEAU](https://www.mlit.go.jp/plateau/)（国土交通省）
- 道路・信号・水面・鉄道・駅: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors（ODbL）
- 地形: [国土地理院](https://www.gsi.go.jp/) 標高タイル（DEM5A）
- 街路樹モデル: Free Game 3D Assets（CC0。生成AI素材を含むため公開・販売時は各ストアの規約に従って申告。台帳は `apps/client/public/assets/LICENSES.md`）
- 歩道・縁石・コンクリート壁・ガードレールの写真PBR（G14 hero-surface、2026-12-26）: [Poly Haven](https://polyhaven.com/)（CC0。brushed_concrete_03・granular_concrete・concrete_wall_006・blue_metal_plate を加工した WebP 11枚・合計1,588,382バイト。高画質以上でのみ遅延読み込みし、無ければ手続き生成に戻ります。再生成は `python3 tools/assets/build-hero-pbr.py`。バイナリは snapshot push では送れないため Windows 側コピーで `git add` するか再生成してください。詳細は docs/graphics.md、台帳は `apps/client/public/assets/LICENSES.md`）
