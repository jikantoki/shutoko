-- オンラインアカウント用スキーマ
--
-- ベース: jikantoki/nuxt4-capacitor-template-2026 の database.sql の構成
-- （user_list / user_secret_list / user_mail_list / user_profile_list /
--   user_accesstoken_list に、内部ID secretId と表示ID userId を分ける形）。
-- テンプレートにあった友達・位置情報・プッシュ通知・API管理のテーブルは
-- shutoko では使わないため入れず、代わりにプレイヤーデータ用テーブルを足した。
-- パスワードとアクセストークンはハッシュ化して保存する（平文は持たない）。
--
-- MySQL コンテナの初回起動時に docker-entrypoint-initdb.d 経由で実行される
-- （docker-compose.account.yml の mysql サービス、profile: account）。
-- 既存ボリュームがある場合は実行されないため、作り直すときは
-- ボリュームを消してから起動し直すこと。

CREATE TABLE IF NOT EXISTS user_list (
  secretId VARCHAR(64) NOT NULL COMMENT '内部処理用ID',
  userId VARCHAR(64) NOT NULL COMMENT 'ログインID（表示用ID）',
  createdAt INT NOT NULL COMMENT '登録時間のunixtime',
  lastLoginAt INT NULL COMMENT '最終ログイン時間のunixtime（未ログインなら NULL）',
  status TEXT COMMENT 'ユーザーステータス（active / admin / disabled。disabled は無効アカウント）',
  role VARCHAR(32) NOT NULL DEFAULT 'user' COMMENT 'ユーザー権限 (admin / user)',
  PRIMARY KEY (secretId),
  UNIQUE KEY userId (userId)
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
-- stateJson はクライアントの同期用スナップショット全体
-- （設定・配達・違反歴・免許証など）。集計に使う値は列にも抜き出す。
CREATE TABLE IF NOT EXISTS player_state (
  secretId VARCHAR(64) NOT NULL,
  coins BIGINT NOT NULL DEFAULT 1000,
  ownedCars JSON NULL COMMENT '購入済み車種の配列',
  carModel VARCHAR(32) NULL,
  questProgress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  jobsCompleted INT UNSIGNED NOT NULL DEFAULT 0,
  totalEarned BIGINT NOT NULL DEFAULT 0,
  licenseNumber VARCHAR(16) NULL,
  firstPlayedOn DATE NULL,
  stateJson MEDIUMTEXT NULL COMMENT '同期用スナップショット全体（JSON）',
  stateVersion BIGINT NOT NULL DEFAULT 0 COMMENT '同期の版（楽観ロック用）',
  updatedAt INT NOT NULL DEFAULT 0,
  PRIMARY KEY (secretId),
  CONSTRAINT fk_player_state_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 違反歴（直近500件を同期のたびに置き換える）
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

-- 配達・タクシー仕事の履歴（直近100件。ランキングはアカウント実装後に集計）
CREATE TABLE IF NOT EXISTS job_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  secretId VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL COMMENT 'delivery / taxi',
  mode VARCHAR(16) NOT NULL COMMENT 'legal / time',
  pickupName VARCHAR(255) NOT NULL DEFAULT '',
  dropoffName VARCHAR(255) NOT NULL DEFAULT '',
  routeKm DECIMAL(8,2) NOT NULL DEFAULT 0,
  coins INT NOT NULL DEFAULT 0,
  questBonusCoins INT NOT NULL DEFAULT 0,
  completedAt BIGINT NOT NULL COMMENT 'epoch ms',
  PRIMARY KEY (id),
  KEY idx_job_history_user_time (secretId, completedAt),
  CONSTRAINT fk_job_history_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
