# Docker構築・デプロイ高速化と502解消（第二弾 Muse 11）

構築開始から復旧まで5分超かかっていたデプロイを、変更範囲ごとの最小手順に
分けて高速化した記録。実装は `tools/deploy.sh` と Dockerfile / compose /
サーバー起動処理の最小変更。道路グラフ仕様・交通シミュレーションの挙動は
変えていない。

## 原因の検証結果

起点コミット（465500765）で確認した数字と構造:

- リポジトリ全65,727ファイル中、`apps/client/public/data` が65,188ファイル
  （99%・約1.3GB）。ビルドコンテキストとファイル走査を地図データが支配していた。
- ルート Dockerfile は `COPY . .` でデータごと取り込み、Vite が public/data を
  `dist/data` へ再コピーし、実行ステージへ dist 全体（データ含む）をもう一度
  コピーしていた。コード1行の変更でも、コンテキストのハッシュ計算・
  public コピー・GB級レイヤーのコミットが毎回走る構造だった。
- account 側 Dockerfile もコンテキストがリポジトリ全体で、実際に使う
  `apps/account` 以外（地図データ含む）が毎回走査対象だった。
- `--profile account up -d --build` は shutoko と account の両イメージを
  対象にするため、クライアントだけの変更でも全サービス再構築・再作成が走っていた。
- サーバーは network.bin 読み込み→道路網構築→TrafficSim 3系統初期化→
  CSR詰め替えが全部終わってから `http.listen` するため、コンテナ入替から
  起動完了まで丸ごと502になっていた。
- npm 依存は manifest 不変ならレイヤーキャッシュが効くため、差分ビルドの
  主犯ではなかった（ただしキャッシュマウントが無く、manifest 変更時は
  毎回フル取得だった）。

結論: 主犯は「地図データのイメージ同梱と重複コピー」「全サービス一括再構築」
「listen が全構築の後」の3点。

## 変更内容

### P0（即効）

- Dockerfile 別 `.dockerignore`（許可リスト方式）:
  `Dockerfile.dockerignore` は package.json / package-lock.json /
  tsconfig.base.json / packages/shared / apps/client（public/data 除く）/
  apps/server / docker/entrypoint.sh だけを通す。コンテキストは
  65,727ファイル→約315ファイル。
  `docker/account/Dockerfile.dockerignore` は apps/account だけを通し、
  `env.php`（実値）と vendor を除外する。従来は `.env` がコンテキストに
  入りうる形だったため、既定 `.dockerignore` でも秘密情報を除外した。
- Vite の public/data コピー排除: 環境変数 `SHUTOKO_SKIP_PUBLIC_DATA=1` の
  ときだけ `build.copyPublicDir` を止め、プラグインが data 以外の public
  （icons・images・assets・.well-known 等）だけをコピーする。
  環境変数が無い通常ビルド（Android / Electron 含む）は従来どおりで、
  アプリ版にはデータが同梱される。`publicDir: false` は
  `/images/...` 等の絶対パス import 解決を壊すため使っていない（実測で確認）。
- BuildKit キャッシュマウント: npm（build / server-deps 両ステージ）と
  composer（account）にキャッシュマウントを追加。
- マルチステージ最適化: build（クライアントのワークスペースだけ
  `npm ci --workspace @shutoko/client`）、server-deps（ws だけ。
  クライアントビルドと並行）、client-dist（dist 取り出し専用）、
  runtime（サーバー＋ws＋種付け用 dist）。実行ステージでの npm ci し直しを排除。
- 変更サービスだけ再構築: `tools/deploy.sh` の client / server / account /
  full モード。`--profile account` の罠（付けないと account が古いまま残る）は
  account / full モードが内部で正しい形を使うことで回避する。
- クライアント更新時のサーバー再起動排除: 下記 P1 の静的配信分離による。
- 工程別計測: `tools/deploy.sh measure` と、各モードの工程別秒数表示、
  サーバー起動ログの `[起動] 工程別: network-read-decode=… road-network-build=…
  traffic-sim-init=… post-init-compact=…`。

### P1（重要）

- 地図データの読み取り専用マウント化: compose が
  `./apps/client/public/data`（`.env` の `SHUTOKO_DATA_PATH` で変更可）を
  `/app/data:ro` へマウントし、サーバーは `DATA_DIR=/app/data` から読む。
  イメージにデータは入らない。データが無い場合は entrypoint が
  「何をすればよいか」付きで止める（黙って404を配らない）。
- 静的ファイルの独立配信と原子的切替: `./deploy-static`（`SHUTOKO_STATIC_PATH`
  で変更可）を `/app/static` へマウントし、サーバーは
  `STATIC_DIR=/app/static/current`（symlink 先）を配信する。
  `tools/deploy.sh client` が新しい dist を `releases/<日時>-<sha>` へ置き、
  `previous` に旧 current を残してから `current` symlink を rename で
  原子的に差し替える。サーバー再起動は不要で、反映は差し替えの瞬間。
  初回は entrypoint がイメージ内の種付け用 dist から自動で用意するため、
  素の `docker compose up -d --build` でも従来どおり起動する。
- 古いクライアント保護: サーバーは静的ファイルが current に無ければ
  `STATIC_FALLBACK_DIR=/app/static/previous` を見る。差し替え直後に
  古いクライアントが旧ハッシュ付き asset を取りに来ても404にならない。
  index.html のキャッシュ判定には realpath も入れ、同ミリ秒に作られた
  release 同士でも古い本文が残らないようにした。
- health / readiness / liveness 分離:
  - `/healthz/live`: 生存確認。
  - `/healthz/ready`: 準備完了確認（protocol・minProtocol・bootMs・uptimeSec）。
    Docker HEALTHCHECK と deploy.sh の切替判定はこちらを使う。
  - `/health`: 従来項目を維持し、ready / bootMs を追加（互換維持）。
    クライアントの設定画面・トップの状態表示は従来どおり使える。
  - listen は構築完了後なので、構築中は接続自体できない。
    準備未完了を正常と偽装しない。静的配信を先に返す listen-first 化は、
    同期構築がイベントループを塞ぐため単独では502を「待ち」に変えるだけで、
    index.ts の大規模リファクタ（他担当との競合・挙動変更リスク）に見合わない
    と判断し、blue-green（P2）で502自体を消す方針にした。
- 自動ロールバック: server / account / full は構築前に現行イメージを
  `:prev-deploy` へ退避し、ready 待ちに失敗したら退避イメージへ戻して
  再作成する。client は切替前 ready だったのに切替後確認に失敗したら
  前 release へ symlink を戻す。手動は `tools/deploy.sh rollback-client`。
- キャッシュバージョン管理と互換性: asset はハッシュ付きファイル名＋
  immutable キャッシュ、index.html / sw.js は no-cache（従来どおり）。
  PWA は autoUpdate で、sw.js が no-cache のため新クライアントへ追随する。
  通信規格は既存の protocol 確認（`PROTOCOL_VERSION` /
  `MIN_SUPPORTED_PROTOCOL`、`/health` と welcome で通知、古いクライアントは
  更新案内で切断）がそのまま効く。静的切替だけでは規格は変わらない。
- 終了処理: SIGTERM / SIGINT で WebSocket を 1012（Service Restart）で閉じて
  から終了する。クライアントの自動再接続（メンテナンス中表示→再接続）に乗る。

### P2（発展）

- Blue-Green 無停止切替: `tools/deploy.sh blue-green`。
  新サーバーを別ポート（8787⇔8797）で起動し、ready 確認後に Apache の
  転送先を書き換えて graceful reload、猶予後に旧を止める。
  新サーバーは既存 compose ネットワークへ相乗りさせるため、
  `http://account:80` の中継が切れない。状態は
  `deploy-static/.bluegreen-state` に保存し、次回は逆向きに切り替える。
  `APACHE_PROXY_CONF` 未設定時は切替を行わず手順を表示して両方起動したまま
  終わる（終了コード3）。公開URL確認（`SHUTOKO_PUBLIC_HEALTH_URL`）に
  失敗したら転送先を旧へ戻す。
  WebSocket の引き継ぎはしない。既存接続は旧に残り、旧停止時に1012で
  切断され、クライアントが自動再接続して新へ移る（既存の再接続実装による）。
  接続中のプレイヤーの位置・配達状態はサーバー側で保持されないため、
  切替の瞬間に一瞬切れる点は従来の再起動と同じ。ただしページ表示・
  データ取得・新規接続の502は無くなる。
- 新旧同時起動のメモリ: 第三弾で道路網キャッシュを入れてからは、切替前の
  キャッシュ生成で一時的に約2GB（旧サーバーは稼働したまま）、新サーバーの
  起動・常駐は約0.9GB（検証機の実測）。スクリプトは開始時に available
  メモリを表示し、3GB未満で警告する。本番機での同時起動は未実測。
- CSR 事前生成／起動時キャッシュ: 第三弾で実装した
  （[r3-claude-server-core.md](r3-claude-server-core.md)）。第二弾の時点では実装していない。
  理由は、compactForSimulation の内部構造（packages/shared）が他担当の
  領域と重なり、等価性検証なしに入れると交通挙動を変えるリスクがあること、
  blue-green で起動時間が利用者から見えなくなること。
  まず `[起動] 工程別` ログで post-init-compact と road-network-build の実測を
  取り、支配的であれば棚卸し L7（生成時CSR）として別途行うのが安全。
  設計案: データ生成時に network.bin と同じ場所へ CSR バイナリを置き、
  network.bin のハッシュ＋形式バージョンをヘッダに持たせ、破損・不一致時は
  従来構築へフォールバックする。読み取り専用マウントでも読める。
- GitHub Actions 事前ビルド: `.github/workflows/docker-build.yml` を追加。
  データがイメージに入らなくなったため CI でも本番 Dockerfile が構築できる。
  レジストリ push は配布方法が未定のため行わず、構築可否・型チェック・
  検証テストの回帰確認に留めた。GHCR 等へ push して本番は pull だけにする
  形は、配布先と認証の決定後に足せる。
- 開発環境と本番環境の分離: 未実装。dev サブドメインを Tunnel 経由で
  開発機の Vite dev へ向ける案はあるが、Tunnel 設定は本番インフラ変更に
  当たるため今回は行っていない。

## 高速デプロイ用コマンド

`bash tools/deploy.sh client` はルートに `node_modules` があり Node.js と npm が使える場合、ホストでビルドする。初回、ルートと各ワークスペースの package.json または package-lock.json の変更時、Node.js・npm・OS・CPU アーキテクチャの変更時に、ルートで `npm ci --include=dev --ignore-scripts --no-audit --no-fund` を自動実行する。Web 配信用のためインストール時のスクリプトは実行しない。node_modules を再作成するので、開発用・Electron 用と共用しないことを推奨する。

確認済みの状態を `node_modules/.shutoko-deploy-deps` に保存し、次回からは Vite の実行ファイルと client・shared の直接依存を検査する。不足やバージョン不一致があれば再インストールする。依存の復元や検査に失敗した場合は配信中の current を切り替えない。依存追加時は package-lock.json もコミットすること。

ホスト環境がない場合、または `DEPLOY_CLIENT_BUILD=docker bash tools/deploy.sh client` を指定した場合は従来の Docker ビルドを使う。依存復旧のテストは `bash tools/test-deploy-client-deps.sh` で実行できる。

```bash
# クライアントだけ（サーバー再起動なし。差し替えは一瞬）
tools/deploy.sh client

# ゲームサーバーだけ（account / mysql は触らない。失敗時は自動ロールバック）
tools/deploy.sh server

# アカウントAPIだけ
tools/deploy.sh account

# 全部（従来手順の置き換え）
tools/deploy.sh full

# 無停止切替（Apache 設定ファイルを指定）
APACHE_PROXY_CONF=/etc/apache2/sites-available/shutoko.conf \
SHUTOKO_PUBLIC_HEALTH_URL=https://shutoko.enoki.xyz/healthz/ready \
tools/deploy.sh blue-green

# クライアントを1つ前へ戻す / 状態確認 / 計測
tools/deploy.sh rollback-client
tools/deploy.sh status
tools/deploy.sh measure

# 実行せずコマンドだけ確認
tools/deploy.sh full --dry-run
```

従来手順もそのまま使える（互換維持）:

```bash
docker compose up -d --build
docker compose -f docker-compose.yml -f docker-compose.account.yml --profile account up -d --build
```

ただし従来手順でも、ホスト側チェックアウトに
`apps/client/public/data` が必要（イメージにデータが入らなくなったため）。
本番サーバーはチェックアウトから起動しているため、そのまま移行できる。

## 初回セットアップ手順（本番反映時）

1. `git pull` で本変更を取り込む（データは従来どおり
   `apps/client/public/data` にあること）。
2. 静的ファイル置き場を先に作る（Docker が root 所有で作るとホスト側から
   差し替えにくくなるため）: `mkdir -p deploy-static`
3. まず従来手順で一度起動し、移行が通ることを確認する:
   `docker compose -f docker-compose.yml -f docker-compose.account.yml --profile account up -d --build`
   初回は entrypoint が `deploy-static/` へ静的ファイルを種付けする。
4. `curl http://127.0.0.1:8787/healthz/ready` と
   `curl http://127.0.0.1:8788/health` と公開URLを確認する。
5. 以後は変更範囲に応じて `tools/deploy.sh client|server|account|full` を使う。
6. blue-green を使う場合は、Apache 設定ファイルの場所を確認し
   `APACHE_PROXY_CONF` に指定する（転送先が `127.0.0.1:8787` 形式で
   書かれていること。`localhost:8787` 形式にも対応）。

注意: 初回移行の1回だけは従来どおり再作成が走り、502が出る。
2回目以降のクライアント反映は無停止、サーバー更新は blue-green で無停止にできる。

## ロールバック手順

- クライアント: `tools/deploy.sh rollback-client`（symlink を戻すだけ。再起動なし）
- サーバー／アカウント: deploy.sh が health 失敗時に自動で戻す。
  手動の場合は退避イメージへ戻して再作成する:
  `docker tag shutoko-server:prev-deploy shutoko-server && docker compose up -d --no-build --force-recreate shutoko`
- blue-green: Apache 転送先を旧ポートへ戻して graceful reload し、
  `docker start <旧コンテナ名>`（旧は停止済みで残置されている）。
  状態ファイル `deploy-static/.bluegreen-state` も旧の値へ戻すこと。
- 全体を従来構成へ戻す場合: 本変更前のコミットへ戻して従来手順で再構築する。
  `deploy-static/` は残っていても害はない（旧イメージは参照しない）。
  DB・アカウント・セーブデータには触れていないため、データ移行は不要。

## 変更前後の比較

実測はこの開発環境（Docker なし、CPU 1.5コア制限）での値。
本番サーバー（i7-6700）での実測は未実施のため、推定と未測定を分けて書く。

| 項目 | 変更前 | 変更後 | 区分 |
|---|---|---|---|
| ビルドコンテキスト | 65,727ファイル（データ65,188含む） | 約315ファイル | 実測（git ls-files） |
| クライアント dist | データ込み約1.3GB超 | 7.7MB・108ファイル | 実測（データ無しビルド） |
| イメージ容量 shutoko-server | 約1.4GB級（データ1.3GB＋dist＋node） | 約65MB級（node:24-alpine＋dist 7.7MB＋server/ws） | 推定（Docker無しのため未実測） |
| Vite ビルド（データ無し） | built in 15.8秒 | built in 28.3秒（同条件・CPU制限下のばらつき） | 実測（この環境。差は誤差範囲） |
| public/data コピー | 毎回1.3GB・6.5万ファイルを dist へ | 0（コピーしない） | 実測（ダミーデータで dist/data が無いことを確認） |
| クライアント反映の停止 | 全再構築＋再作成＋起動待ち（5分超の一部） | 差し替え自体は1秒未満、停止なし。ビルド時間は別途 | 実測（テスト）＋推定 |
| サーバー更新の502 | 再作成〜listen まで全時間 | blue-green 使用時はほぼゼロ（旧が配信継続） | 設計＋スタブテスト。実機未実測 |
| account 再構築のコンテキスト | リポジトリ全体 | apps/account のみ | 実測（ファイル数） |
| 起動時間そのもの | 工程内訳不明 | `[起動] 工程別` ログで内訳が出る | 実測（合成データで表示確認） |

目標との対応:
- クライアントのみ変更反映10秒以内: 差し替えと反映は1秒未満。
  ただし Vite ビルド自体がこの環境で16〜28秒級のため、ビルド込み10秒は
  未達の可能性がある。ビルドを CI / 開発機で先に済ませる運用か、
  本番機での実測で判断すること（未測定）。
- 通常の差分ビルド30秒以内: コンテキストとコピーの主因は排除済み。
  残りは Vite ビルドとレイヤーコミットのみで、本番機実測待ち（未測定）。
- サーバー更新時502ほぼゼロ: blue-green で達成する設計。実機未実測。
- イメージ容量大幅削減: 約1.4GB級→約65MB級の推定（約95%減）。実測待ち。

## 検証

- `node tools/test-r2-muse-deploy.mjs`: 全件成功。
  合成ネットワークでサーバーを起動し、health分離・静的フォールバック・
  symlink差し替えの無再起動反映・SIGTERM正常終了、deploy.sh の
  client / rollback-client / blue-green（スタブ docker・curl）、
  Dockerfile / .dockerignore / compose の静的検証を含む。
- 型チェック: server（tsc）・client（vue-tsc）とも成功。
- クライアントビルド: `SHUTOKO_SKIP_PUBLIC_DATA=1` で成功し、
  precache 96 entries・dist 108ファイルで通常ビルドと一致。
  ダミーの public/data がある状態でも dist/data が作られないことを確認。
- entrypoint: 種付けとデータ欠落時のエラー終了を実地確認。
- compose / workflow YAML: 構文検証済み。`docker compose config` は
  この環境に Docker が無いため未実施。
- 実 Docker ビルド・本番デプロイは行っていない（禁止事項のため）。
