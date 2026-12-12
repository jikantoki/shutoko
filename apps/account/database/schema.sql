-- オンラインアカウント用スキーマ（草案・準備構造）
--
-- 本実装はまだ行っていない。アカウントに紐付ける想定データの整理を兼ねた草案で、
-- 実装時に見直す。MySQL コンテナの初回起動時に docker-entrypoint-initdb.d 経由で
-- 実行される想定（docker-compose.account.yml の mysql サービス、profile: account）。
--
-- 現在これらのデータは端末の localStorage に保存されている:
--   コイン残高・完了件数・クエスト進捗・配達履歴 … shutoko.delivery.v1
--   購入済み車種（ownedCars）・車種・色・ナンバー等の設定 … settings
--   違反歴 … violations / 免許証カード（番号・初回プレイ日・公安委員会）… profile
-- アカウント実装時は、初回ログイン時に端末側データを移行するか決める。

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- ログインID（メールアドレス等。本実装時に決める）
  login_id VARCHAR(255) NOT NULL,
  -- password_hash() の結果を入れる（平文は保存しない）
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(64) NOT NULL DEFAULT '',
  -- 管理者フラグ（将来、管理画面 /admin の仮パスワード認証を置き換える）
  is_admin TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_login_id (login_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- プレイヤーの現在状態（1ユーザー1行。ランキング集計の元にもなる）
CREATE TABLE IF NOT EXISTS player_state (
  user_id BIGINT UNSIGNED NOT NULL,
  coins BIGINT NOT NULL DEFAULT 1000,
  -- 購入済み車種（CarModel の配列を JSON で持つ想定）
  owned_cars JSON NULL,
  car_model VARCHAR(32) NULL,
  car_color VARCHAR(16) NULL,
  plate JSON NULL,
  car_options JSON NULL,
  -- クエスト進捗（0〜4）と仕事の累計
  quest_progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  jobs_completed INT UNSIGNED NOT NULL DEFAULT 0,
  total_earned BIGINT NOT NULL DEFAULT 0,
  -- 免許証カード（番号・初回プレイ日・公安委員会）
  license_number VARCHAR(16) NULL,
  first_played_on DATE NULL,
  license_authority VARCHAR(32) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_player_state_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 違反歴（現在は端末に直近500件）
CREATE TABLE IF NOT EXISTS violations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL,
  place VARCHAR(255) NOT NULL DEFAULT '',
  occurred_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_violations_user_time (user_id, occurred_at),
  CONSTRAINT fk_violations_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 配達・タクシー仕事の履歴（現在は端末に直近100件。ランキングはアカウント実装後に集計）
CREATE TABLE IF NOT EXISTS job_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(16) NOT NULL, -- delivery / taxi
  mode VARCHAR(16) NOT NULL, -- legal / time
  pickup_name VARCHAR(255) NOT NULL DEFAULT '',
  dropoff_name VARCHAR(255) NOT NULL DEFAULT '',
  route_km DECIMAL(8, 2) NOT NULL DEFAULT 0,
  coins INT NOT NULL DEFAULT 0,
  quest_bonus_coins INT NOT NULL DEFAULT 0,
  completed_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_job_history_user_time (user_id, completed_at),
  CONSTRAINT fk_job_history_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;
