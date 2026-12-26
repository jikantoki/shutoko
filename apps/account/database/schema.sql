-- オンラインアカウント用スキーマ
--
-- ベース: jikantoki/nuxt4-capacitor-template-2026 の database.sql の構成
-- （user_list / user_secret_list / user_mail_list / user_profile_list /
--   user_accesstoken_list に、内部ID secretId と表示ID userId を分ける形）。
-- テンプレートにあった友達・位置情報・プッシュ通知・API管理のテーブルは
-- shutoko では使わないため入れず、代わりにプレイヤーデータ用テーブルを足した。
-- パスワードとアクセストークンはハッシュ化して保存する（平文は持たない）。
--
-- このファイルは常に最新のDB構造を表す（SQL側の構成を変えたら必ずここも更新する）。
-- 新規構築はこのファイルだけで完結する。
--
-- MySQL コンテナの初回起動時に docker-entrypoint-initdb.d 経由で実行される
-- （docker-compose.account.yml の mysql サービス、profile: account）。
-- 既存ボリュームがある場合は実行されない。その場合はアカウントAPIが
-- 起動時に不足テーブル・列を自動で足す（EconomyTrait::ensureEconomySchema、
-- ChatTrait::ensureChatSchema、AccessLogTrait::ensureAccessLogSchema 等）。
-- 手で追随させる場合の ALTER 手順は README「アカウントDBの移行」に書いてある。
-- 2026-12-22 の access_event_log 追加・chat_messages.secretId 追加分は
-- migration-2026-12-22-access-log.sql にも同じ定義がある。
--
-- 実績（コイン・購入済み車種・配達完了数・クエスト進捗・違反歴）は
-- サーバー側の列と台帳（coin_ledger）が正で、クライアント申告の
-- スナップショットでは更新しない（localStorage 書き換えでの偽装防止）。

CREATE TABLE IF NOT EXISTS user_list (
  secretId VARCHAR(64) NOT NULL COMMENT '内部処理用ID',
  userId VARCHAR(64) NOT NULL COMMENT 'ログインID（表示用ID）',
  createdAt INT NOT NULL COMMENT '登録時間のunixtime',
  lastLoginAt INT NULL COMMENT '最終ログイン時間のunixtime（未ログインなら NULL）',
  status TEXT COMMENT 'ユーザーステータス（active / admin / review / disabled。review は審査用でメールコードなしログイン可、disabled は無効アカウント）',
  role VARCHAR(32) NOT NULL DEFAULT 'user' COMMENT 'ユーザー権限 (admin / user)',
  inviteCode VARCHAR(8) NULL COMMENT '自分の招待コード（8文字。全アカウントに発行。既存分はAPIが後付け）',
  PRIMARY KEY (secretId),
  UNIQUE KEY userId (userId),
  UNIQUE KEY uq_user_invite_code (inviteCode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_secret_list (
  secretId VARCHAR(64) NOT NULL COMMENT '内部処理用ID',
  password TEXT NOT NULL COMMENT 'password_hash() でハッシュされたパスワード',
  otp TEXT COMMENT 'ログイン用6桁コードの password_hash()（1回のみ有効）',
  otpExpiresAt INT NULL COMMENT '6桁コードの有効期限unixtime（発行から10分）',
  otpAttempts INT NOT NULL DEFAULT 0 COMMENT '6桁コードの入力失敗回数（5回で無効化）',
  otpSentAt INT NULL COMMENT '6桁コードの最終送信unixtime（再送は60秒あける）',
  resetOtp TEXT COMMENT 'パスワード再設定用6桁コードの password_hash()（1回のみ有効）',
  resetOtpExpiresAt INT NULL COMMENT '再設定コードの有効期限unixtime（発行から10分）',
  resetOtpAttempts INT NOT NULL DEFAULT 0 COMMENT '再設定コードの入力失敗回数（5回で無効化）',
  resetOtpSentAt INT NULL COMMENT '再設定コードの最終送信unixtime（再送は60秒あける）',
  deleteOtp TEXT COMMENT 'アカウント削除用6桁コードの password_hash()（1回のみ有効。2026-12-26追加）',
  deleteOtpExpiresAt INT NULL COMMENT '削除コードの有効期限unixtime（発行から10分）',
  deleteOtpAttempts INT NOT NULL DEFAULT 0 COMMENT '削除コードの入力失敗回数（5回で無効化）',
  deleteOtpSentAt INT NULL COMMENT '削除コードの最終送信unixtime（再送は60秒あける）',
  PRIMARY KEY (secretId),
  CONSTRAINT fk_user_secret_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_mail_list (
  secretId VARCHAR(64) NOT NULL COMMENT '内部処理用ID',
  mailAddress TEXT COMMENT 'メアド（任意。未設定なら NULL）',
  status TEXT NOT NULL COMMENT 'メアドの有効状態',
  token TEXT COMMENT 'ワンタイムトークン',
  PRIMARY KEY (secretId),
  CONSTRAINT fk_user_mail_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='ユーザーのメールアドレスを保存';

CREATE TABLE IF NOT EXISTS user_profile_list (
  secretId VARCHAR(64) NOT NULL COMMENT '内部処理用ID',
  icon TEXT COMMENT 'アイコンのURL',
  coverImg TEXT COMMENT 'カバー画像のURL',
  name TEXT COMMENT 'プレイヤー名',
  message TEXT COMMENT 'ステータスメッセージ',
  PRIMARY KEY (secretId),
  CONSTRAINT fk_user_profile_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- アクセストークン（セッション）。token は SHA-256 ハッシュで保存し、
-- クライアントへ渡す平文は発行時に1回だけ返す。
CREATE TABLE IF NOT EXISTS user_accesstoken_list (
  tokenId VARCHAR(64) NOT NULL COMMENT 'トークン管理用ID',
  secretId VARCHAR(64) NOT NULL COMMENT '内部処理用ID',
  token VARCHAR(64) NOT NULL COMMENT 'アクセストークンのSHA-256ハッシュ',
  createdAt INT NOT NULL COMMENT 'トークン発行時間unixtime',
  expiresAt INT NOT NULL COMMENT '有効期限unixtime',
  retryCount INT DEFAULT NULL COMMENT 'リトライした回数',
  lockedAt INT DEFAULT NULL COMMENT 'リトライ失敗につきロックをしたUNIXTIME',
  PRIMARY KEY (tokenId),
  UNIQUE KEY uq_token (token),
  KEY idx_token_user (secretId),
  CONSTRAINT fk_user_token_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ログイン試行の記録（総当たり対策。IP＋ログインIDで数える）
CREATE TABLE IF NOT EXISTS auth_attempt_list (
  attemptKey VARCHAR(128) NOT NULL COMMENT 'IPとログインIDのハッシュ',
  failedCount INT NOT NULL DEFAULT 0,
  lockedUntil INT NOT NULL DEFAULT 0,
  updatedAt INT NOT NULL,
  PRIMARY KEY (attemptKey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- プレイヤーの現在状態（1ユーザー1行。ランキング集計の元にもなる）
-- coins / questProgress / jobsCompleted / totalEarned はサーバー側の取引
-- （料金・購入・仕事報酬・運転コイン・イベント／管理者調整）でのみ変わる。
-- ownedCars / stateJson は旧形式（スナップショット同期）の名残で、
-- 移行元の読み取り専用。新規の書き込みはしない
-- （所有車種は owned_cars、設定は player_settings が正）。
CREATE TABLE IF NOT EXISTS player_state (
  secretId VARCHAR(64) NOT NULL,
  coins BIGINT NOT NULL DEFAULT 1000,
  ownedCars JSON NULL COMMENT '旧形式の購入済み車種（移行元として読むだけ。正は owned_cars）',
  carModel VARCHAR(32) NULL,
  questProgress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  jobsCompleted INT UNSIGNED NOT NULL DEFAULT 0,
  totalEarned BIGINT NOT NULL DEFAULT 0,
  licenseNumber VARCHAR(16) NULL,
  firstPlayedOn DATE NULL,
  stateJson MEDIUMTEXT NULL COMMENT '旧形式の同期スナップショット（移行元として読むだけ）',
  stateVersion BIGINT NOT NULL DEFAULT 0 COMMENT '設定更新の版',
  odometerKm DECIMAL(12,3) NOT NULL DEFAULT 0 COMMENT '累計走行距離（単調増加のみ）',
  fuelLevel DOUBLE NOT NULL DEFAULT 0.82 COMMENT '燃料 0.05〜1',
  posX DOUBLE NULL COMMENT '最後にいた位置（次回スポーン用）',
  posY DOUBLE NULL,
  posZ DOUBLE NULL,
  posHeading DOUBLE NULL,
  lastDrivingCoinAt INT NOT NULL DEFAULT 0 COMMENT '運転コインの最終付与unixtime（1分に1回まで）',
  lastProgressAt INT NOT NULL DEFAULT 0 COMMENT '走行距離・位置の最終更新unixtime',
  updatedAt INT NOT NULL DEFAULT 0,
  PRIMARY KEY (secretId),
  CONSTRAINT fk_player_state_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 違反歴（発生のたびに1件追加するだけ。削除・書き換えのAPIは無い）
CREATE TABLE IF NOT EXISTS violations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  secretId VARCHAR(64) NOT NULL,
  kind VARCHAR(64) NOT NULL,
  place VARCHAR(255) NOT NULL DEFAULT '',
  accident TINYINT(1) NOT NULL DEFAULT 0,
  occurredAt BIGINT NOT NULL COMMENT 'epoch ms',
  PRIMARY KEY (id),
  KEY idx_violations_user_time (secretId, occurredAt),
  CONSTRAINT fk_violations_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- プレイヤーごとの日別走行距離（日本時間の日付。累計は player_state.odometerKm が正で、
-- ここはその増加分を日ごとに積んだもの。消さない）
CREATE TABLE IF NOT EXISTS player_distance_daily (
  secretId VARCHAR(64) NOT NULL,
  day DATE NOT NULL COMMENT '日本時間の日付',
  distanceKm DECIMAL(12,3) NOT NULL DEFAULT 0 COMMENT 'その日に走った距離km',
  updatedAt INT NOT NULL DEFAULT 0,
  PRIMARY KEY (secretId, day),
  CONSTRAINT fk_distance_daily_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 配達・タクシー仕事の完了履歴（表示は直近100件だが、行自体は消さない）
CREATE TABLE IF NOT EXISTS job_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  secretId VARCHAR(64) NOT NULL,
  jobId BIGINT UNSIGNED NULL COMMENT 'jobs.id（旧形式の移行分は NULL）',
  kind VARCHAR(16) NOT NULL COMMENT 'delivery / taxi',
  mode VARCHAR(16) NOT NULL COMMENT 'legal / time',
  pickupName VARCHAR(255) NOT NULL DEFAULT '',
  dropoffName VARCHAR(255) NOT NULL DEFAULT '',
  pickupLat DOUBLE NULL COMMENT '開始地点（集荷）の緯度',
  pickupLon DOUBLE NULL COMMENT '開始地点（集荷）の経度',
  dropoffLat DOUBLE NULL COMMENT '終了地点（配達・降車）の緯度',
  dropoffLon DOUBLE NULL COMMENT '終了地点（配達・降車）の経度',
  acceptedAt INT NULL COMMENT '受注時刻unixtime（旧形式の移行分は NULL）',
  routeKm DECIMAL(8,2) NOT NULL DEFAULT 0,
  coins INT NOT NULL DEFAULT 0 COMMENT '報酬合計（クエストボーナスを除く）',
  questBonusCoins INT NOT NULL DEFAULT 0,
  baseCoins INT NOT NULL DEFAULT 0 COMMENT '基本報酬（サーバー計算）',
  bonusCoins INT NOT NULL DEFAULT 0,
  bonusRate DOUBLE NOT NULL DEFAULT 0 COMMENT 'ボーナス率（法定遵守は最大3.0）',
  autoUsed TINYINT(1) NOT NULL DEFAULT 0 COMMENT '自動運転使用（報酬70%）',
  elapsedSec INT NOT NULL DEFAULT 0 COMMENT '受注から完了までの秒（サーバー時刻）',
  violations INT NOT NULL DEFAULT 0 COMMENT '受注〜完了の違反件数（サーバー記録から集計）',
  accidents INT NOT NULL DEFAULT 0,
  completedAt BIGINT NOT NULL COMMENT 'epoch ms',
  PRIMARY KEY (id),
  KEY idx_job_history_user_time (secretId, completedAt),
  CONSTRAINT fk_job_history_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- プレイヤー設定（名前・ナンバー・色・装備・ホーン等を列に正規化）。
-- 端末固有の設定（画質・音量・メーター表示等）はブラウザ保存のままで、ここには無い。
CREATE TABLE IF NOT EXISTS player_settings (
  secretId VARCHAR(64) NOT NULL,
  playerName VARCHAR(64) NOT NULL DEFAULT '',
  plateKind VARCHAR(16) NOT NULL DEFAULT 'private' COMMENT 'private / commercial / kei / keiCommercial',
  plateRegion VARCHAR(16) NOT NULL DEFAULT '品川',
  plateClassNo VARCHAR(8) NOT NULL DEFAULT '300',
  plateKana VARCHAR(4) NOT NULL DEFAULT 'さ',
  plateNumber VARCHAR(8) NOT NULL DEFAULT '1',
  plateIlluminated TINYINT(1) NOT NULL DEFAULT 0 COMMENT '字光式ナンバー',
  carColor VARCHAR(16) NULL COMMENT '#rrggbb。NULL は車種既定色',
  optSmoke TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'スモークガラス',
  optFog VARCHAR(16) NOT NULL DEFAULT 'off' COMMENT 'off / yellow / white',
  optHead VARCHAR(16) NOT NULL DEFAULT 'white' COMMENT 'white / halogen / yellow',
  optWheelAspect INT NOT NULL DEFAULT 55 COMMENT 'タイヤ扁平率',
  optWheelMaterial VARCHAR(16) NOT NULL DEFAULT 'aluminum' COMMENT 'steel / aluminum',
  optWheelColor VARCHAR(16) NOT NULL DEFAULT 'silver' COMMENT 'silver / black',
  optCaliper VARCHAR(16) NOT NULL DEFAULT '#6b6e73' COMMENT 'ブレーキキャリパー色',
  optRideHeightMm INT NOT NULL DEFAULT 0 COMMENT '車高調整 -50〜50mm',
  hornType VARCHAR(16) NOT NULL DEFAULT 'spiral' COMMENT 'spiral / flat',
  hornCount INT NOT NULL DEFAULT 2 COMMENT 'ホーン音数 1〜3',
  hornFreq1 INT NOT NULL DEFAULT 400,
  hornFreq2 INT NOT NULL DEFAULT 500,
  hornFreq3 INT NOT NULL DEFAULT 600,
  deliveryEnabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT '配達依頼の受注オン/オフ',
  prefecture VARCHAR(16) NOT NULL DEFAULT '東京都' COMMENT '免許証の公安委員会表示用',
  tutorialDone TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'コインのチュートリアル完了',
  updatedAt INT NOT NULL DEFAULT 0,
  PRIMARY KEY (secretId),
  CONSTRAINT fk_player_settings_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 購入済み車種（1車種1行。軽自動車8車種は初期解放として行が無くても所有扱い）
CREATE TABLE IF NOT EXISTS owned_cars (
  secretId VARCHAR(64) NOT NULL,
  model VARCHAR(32) NOT NULL,
  acquiredAt INT NOT NULL DEFAULT 0,
  PRIMARY KEY (secretId, model),
  CONSTRAINT fk_owned_cars_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- コイン台帳（全ての増減を冪等キーつきで記録。二重課金・二重付与を防ぐ）
-- ログインボーナス（日本時間で1日1回500コイン）も専用テーブルは作らず、
-- 冪等キー login-bonus:YYYY-MM-DD（日本時間の日付）で1日1回に絞る
CREATE TABLE IF NOT EXISTS coin_ledger (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  secretId VARCHAR(64) NOT NULL,
  idempotencyKey VARCHAR(128) NOT NULL COMMENT '再送しても1回だけ計上するためのキー',
  delta BIGINT NOT NULL COMMENT '増減額（マイナスは料金・購入）',
  reason VARCHAR(64) NOT NULL COMMENT 'charge:horn / purchase:taxi / job:delivery / driving / login-bonus / invite:invitee / invite:inviter / event / admin 等',
  balanceAfter BIGINT NOT NULL COMMENT '取引後の残高',
  createdAt INT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ledger_key (secretId, idempotencyKey),
  KEY idx_ledger_user_time (secretId, createdAt),
  CONSTRAINT fk_coin_ledger_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 仕事（配達・タクシー）の受注記録と進行管理。提示→受注→集荷→完了の状態遷移と
-- 報酬計算をサーバー側で行い、完了時に job_history と coin_ledger へ残す。
-- 提示された依頼は、受注しなかったもの（expired）・取消（cancelled）も含めて
-- 1件1行で残し、開始地点（集荷）と終了地点（配達・降車）の緯度経度、提示・受注・
-- 集荷・終了の時刻、完了できたかどうか（status / isCompleted）を記録する。行は消さない。
-- 緯度経度はゲーム内座標（pickupX/Z・dropoffX/Z）からサーバー側で変換する
-- （packages/shared/src/geo.ts と同じ原点・式。クライアント申告は使わない）。
CREATE TABLE IF NOT EXISTS jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  secretId VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL COMMENT 'delivery / taxi',
  status VARCHAR(16) NOT NULL DEFAULT 'offered' COMMENT 'offered / accepted / picked / completed / cancelled / expired',
  isCompleted TINYINT(1) NOT NULL DEFAULT 0 COMMENT '案件が完了できたか（status=completed と同期）',
  mode VARCHAR(16) NULL COMMENT 'legal（法定遵守）/ time（タイムアタック）',
  pickupName VARCHAR(255) NOT NULL DEFAULT '',
  dropoffName VARCHAR(255) NOT NULL DEFAULT '',
  pickupX DOUBLE NOT NULL DEFAULT 0,
  pickupZ DOUBLE NOT NULL DEFAULT 0,
  dropoffX DOUBLE NOT NULL DEFAULT 0,
  dropoffZ DOUBLE NOT NULL DEFAULT 0,
  pickupLat DOUBLE NULL COMMENT '開始地点（集荷）の緯度',
  pickupLon DOUBLE NULL COMMENT '開始地点（集荷）の経度',
  dropoffLat DOUBLE NULL COMMENT '終了地点（配達・降車）の緯度',
  dropoffLon DOUBLE NULL COMMENT '終了地点（配達・降車）の経度',
  acceptedX DOUBLE NULL COMMENT '受注したときのプレイヤー位置（ゲーム内座標）',
  acceptedZ DOUBLE NULL,
  acceptedLat DOUBLE NULL COMMENT '受注したときのプレイヤー位置の緯度',
  acceptedLon DOUBLE NULL COMMENT '受注したときのプレイヤー位置の経度',
  routeM INT NOT NULL DEFAULT 0 COMMENT '集荷→配達の経路距離m',
  baseCoins INT NOT NULL DEFAULT 0 COMMENT '基本報酬（経路距離からサーバー計算。タクシーは3倍）',
  estSec INT NOT NULL DEFAULT 0 COMMENT '法定遵守ペースの見込み秒',
  targetSec INT NOT NULL DEFAULT 0 COMMENT '現在地→集荷→配達の見込み秒（タイムアタック判定用）',
  pickupDistM INT NOT NULL DEFAULT 0 COMMENT '受注地点→集荷地点の直線距離m（早すぎる集荷の判定用）',
  offeredAt INT NOT NULL DEFAULT 0 COMMENT '提示時刻unixtime',
  expiresAt INT NOT NULL DEFAULT 0 COMMENT '提示の期限（発行から70秒）',
  acceptedAt INT NULL COMMENT '受注時刻unixtime',
  pickedUpAt INT NULL COMMENT '集荷・乗車時刻unixtime',
  completedAt INT NULL COMMENT '完了時刻unixtime',
  cancelledAt INT NULL COMMENT '取消時刻unixtime',
  finishedAt INT NULL COMMENT '終了時刻unixtime（完了・取消・期限切れのいずれか）',
  bonusRate DOUBLE NOT NULL DEFAULT 0,
  bonusCoins INT NOT NULL DEFAULT 0,
  totalCoins INT NOT NULL DEFAULT 0,
  questBonusCoins INT NOT NULL DEFAULT 0,
  violations INT NOT NULL DEFAULT 0,
  accidents INT NOT NULL DEFAULT 0,
  autoUsed TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_jobs_user_status (secretId, status),
  KEY idx_jobs_user_offered (secretId, offeredAt),
  CONSTRAINT fk_jobs_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- アクセス統計（/analysis 用。ゲームサーバーが接続のたびに内部APIで記録する）
-- ページ表示（kind=page）と WebSocket 接続（connection → player / viewer）を
-- 1接続1行で持ち、IPアドレス・地域・開始／プレイ開始／最終生存確認／終了時刻を残す。
-- 地域はゲームサーバー側で逆プロキシのヘッダかローカルGeoIP CSVから決める
-- （外部サービスへIPは送らない）。閲覧は管理画面認証を通した /analysis のみで、
-- 公開APIは無い。行は消さずに残し、画面（/analysis）の集計だけ過去30日に絞る。
-- 異常切断で endedAt が無い行は lastSeenAt を終了時刻として扱う。
CREATE TABLE IF NOT EXISTS access_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sessionKey VARCHAR(64) NOT NULL COMMENT 'ゲームサーバーが発行する接続ごとのキー',
  kind VARCHAR(16) NOT NULL DEFAULT 'connection' COMMENT 'page / connection / player / viewer',
  ip VARCHAR(45) NOT NULL DEFAULT '' COMMENT '接続元IPアドレス（IPv4/IPv6）',
  country VARCHAR(64) NOT NULL DEFAULT '' COMMENT '国（地域判定の結果。不明は空）',
  region VARCHAR(128) NOT NULL DEFAULT '' COMMENT '都道府県／州（不明は空）',
  city VARCHAR(128) NOT NULL DEFAULT '' COMMENT '市区町村（不明は空）',
  regionSource VARCHAR(32) NOT NULL DEFAULT '' COMMENT 'proxy-header / geoip-csv / private / unknown',
  userId VARCHAR(64) NULL COMMENT 'ログイン済みプレイヤーの表示ID（観覧・ページ表示は NULL）',
  path VARCHAR(255) NOT NULL DEFAULT '' COMMENT 'ページ表示のパス（kind=page のみ）',
  startedAt BIGINT NOT NULL COMMENT '接続・表示開始 epoch ms',
  playStartedAt BIGINT NULL COMMENT 'プレイ参加 epoch ms（kind=player のみ）',
  lastSeenAt BIGINT NOT NULL COMMENT '最後の生存確認 epoch ms',
  endedAt BIGINT NULL COMMENT '切断 epoch ms（未終了・異常切断は NULL）',
  PRIMARY KEY (id),
  UNIQUE KEY uq_access_session (sessionKey),
  KEY idx_access_started (startedAt),
  KEY idx_access_kind_started (kind, startedAt),
  KEY idx_access_ip (ip)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 全プレイヤー向けチャットの履歴（ゲームサーバーが内部APIで記録する）
-- 1発言1行。表示ID（userId）と内部ID（secretId。記録時にアカウントAPIが
-- user_list を引いて解決。引けない発言と secretId 追加前の行は NULL）と
-- 発言ID（randId）を併記する。行は消さず無期限に残す
-- （保持期間による削除はしない）。
-- 閲覧は管理画面認証を通した /analysis（過去30日分、IPアドレス含む）と、
-- ログイン済みプレイヤー向け公開履歴API GET /me/chat/history
-- （全期間をページング。IPアドレスと secretId は返さない）の2経路。
CREATE TABLE IF NOT EXISTS chat_messages (
  randId VARCHAR(64) NOT NULL COMMENT '発言ごとのランダムID（UUID。再送の重複防止も兼ねる）',
  userId VARCHAR(64) NOT NULL DEFAULT '' COMMENT '送信者の表示ID',
  secretId VARCHAR(64) NULL COMMENT '送信者の内部ID（記録時に userId から解決。引けない場合・追加前の行は NULL）',
  userName VARCHAR(64) NOT NULL DEFAULT '' COMMENT '送信したときのプレイヤー名',
  message VARCHAR(255) NOT NULL COMMENT '本文',
  ip VARCHAR(45) NOT NULL DEFAULT '' COMMENT '送信元IPアドレス（IPv4/IPv6）',
  sentAt BIGINT NOT NULL COMMENT '送信日時 epoch ms',
  PRIMARY KEY (randId),
  KEY idx_chat_sent (sentAt, randId),
  KEY idx_chat_user_sent (userId, sentAt),
  KEY idx_chat_secret_sent (secretId, sentAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 登録・ログインイベントの記録（2026-12-22追加。アカウントAPIが直接記録する）
-- register（登録成功）/ register_ng（登録失敗）/ login（ログイン完了＝
-- 6桁コード確認成功）/ login_ng（パスワード失敗・無効アカウント・
-- ロック中・6桁コード失敗）を、時刻＋実IP＋表示ID（userId）＋
-- 内部ID（secretId）で1イベント1行に残す。片方しか分からない場合は
-- user_list を引いて補完する。失敗イベントのIDは試行の対象アカウントで
-- あって本人の操作の証明ではない（存在しないIDへの試行は secretId NULL）。
-- 実IPは、接続元が Cloudflare レンジまたはループバック／プライベートの
-- 時だけ CF-Connecting-IP を採用し、それ以外は REMOTE_ADDR を正とする
-- （ipSource は cf / remote）。記録は fail-open（失敗しても登録・
-- ログインは止めない）。行は消さず無期限に残す（保持期間による削除は
-- しない）。画面・APIへの公開は無い。
CREATE TABLE IF NOT EXISTS access_event_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  eventType VARCHAR(32) NOT NULL COMMENT 'register / register_ng / login / login_ng / account_delete',
  userId VARCHAR(64) NULL COMMENT '表示ID（分かる場合。失敗試行では入力されたID）',
  secretId VARCHAR(64) NULL COMMENT '内部ID（分かる場合。存在しないIDへの試行は NULL）',
  ipAddress VARCHAR(45) NOT NULL DEFAULT '' COMMENT '実クライアントIP（IPv4/IPv6）',
  ipSource VARCHAR(16) NOT NULL DEFAULT 'remote' COMMENT 'cf（CF-Connecting-IP採用）/ remote（REMOTE_ADDR）',
  userAgent VARCHAR(255) NOT NULL DEFAULT '' COMMENT 'User-Agent（先頭255文字）',
  createdAt BIGINT NOT NULL COMMENT 'イベント時刻 epoch 秒',
  PRIMARY KEY (id),
  KEY idx_access_event_created (createdAt),
  KEY idx_access_event_user_created (userId, createdAt),
  KEY idx_access_event_secret_created (secretId, createdAt),
  KEY idx_access_event_ip_created (ipAddress, createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 招待コードの使用記録（2026-12-18追加）。
-- 新規側は使用と同時に10万コイン、招待した側は新規側の累計走行距離が
-- 100kmに達した時点で20万コイン（inviterBonusPaidAt に支払時刻が入る）。
-- 使えるのは1アカウント1回だけ（主キーが inviteeSecretId）。自分のコードは使えない。
-- 登録時に忘れても登録から1ヶ月以内なら後から入れられる。行は消さない。
-- 付与は coin_ledger にも冪等キー（invite-invitee:{secretId} / invite-inviter:{secretId}）で残る。
CREATE TABLE IF NOT EXISTS invite_redemptions (
  inviteeSecretId VARCHAR(64) NOT NULL COMMENT '招待コードを使った側（新規アカウント）',
  inviterSecretId VARCHAR(64) NOT NULL COMMENT '招待コードの所有者',
  inviteCode VARCHAR(8) NOT NULL COMMENT '使われた招待コード',
  redeemedAt INT NOT NULL DEFAULT 0 COMMENT '使用時刻unixtime',
  inviteeBonusCoins INT NOT NULL DEFAULT 0 COMMENT '新規側の即時特典（100000）',
  inviterBonusCoins INT NOT NULL DEFAULT 0 COMMENT '招待した側の特典（200000。100km走行時）',
  inviterBonusPaidAt INT NULL COMMENT '招待した側へ特典を払った時刻unixtime（未払いは NULL）',
  PRIMARY KEY (inviteeSecretId),
  KEY idx_invite_inviter (inviterSecretId, redeemedAt),
  CONSTRAINT fk_invite_invitee FOREIGN KEY (inviteeSecretId) REFERENCES user_list (secretId) ON DELETE CASCADE,
  CONSTRAINT fk_invite_inviter FOREIGN KEY (inviterSecretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- チャット通報（2026-12-26追加。Google Play の通報機能必須対応）
-- ログイン済みプレイヤーが閲覧ページ／チャット履歴から発言を通報すると
-- 1通報1行で記録し、REPORT_NOTIFICATION_EMAIL 宛てにメール送信する。
-- 本文・投稿者は通報時点の chat_messages の写し（対象発言が後で消えても
-- 通報内容が分かるように）。同じ発言への通報は1人1回まで
-- （uq_chat_report）。アカウント削除時は、その人の通報とその人への
-- 通報を一緒に消す（FKは張らず、削除処理で明示的に消す）。
CREATE TABLE IF NOT EXISTS chat_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  randId VARCHAR(64) NOT NULL COMMENT '通報対象の発言ID（chat_messages.randId）',
  reporterSecretId VARCHAR(64) NOT NULL COMMENT '通報者の内部ID',
  reporterUserId VARCHAR(64) NOT NULL DEFAULT '' COMMENT '通報者の表示ID',
  targetUserId VARCHAR(64) NOT NULL DEFAULT '' COMMENT '対象投稿者の表示ID',
  targetUserName VARCHAR(64) NOT NULL DEFAULT '' COMMENT '対象投稿者の送信時名前',
  message VARCHAR(255) NOT NULL DEFAULT '' COMMENT '対象発言の本文（通報時点の写し）',
  messageSentAt BIGINT NOT NULL DEFAULT 0 COMMENT '対象発言の送信日時 epoch ms',
  reason VARCHAR(32) NOT NULL COMMENT 'spam / harassment / sexual / violence / personal_info / other',
  detail VARCHAR(500) NOT NULL DEFAULT '' COMMENT '通報者の詳細（任意）',
  createdAt INT NOT NULL COMMENT '通報時刻unixtime',
  PRIMARY KEY (id),
  UNIQUE KEY uq_chat_report (randId, reporterSecretId),
  KEY idx_chat_report_reporter (reporterSecretId, createdAt),
  KEY idx_chat_report_target (targetUserId, createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
