-- 2026-12-22 アクセスログ対応のマイグレーション（既存DB向け）
--
-- 内容:
--   1. chat_messages に secretId（送信者の内部ID）列と索引を追加する。
--      過去の行は NULL のまま残し、後埋めはしない。
--   2. access_event_log（登録・ログインイベントの時刻＋実IP＋表示ID＋
--      内部IDの記録）を新規作成する。
-- どちらのテーブルも行は消さず無期限に保持する（保持期間による削除はしない）。
-- 最新のDB構造の正は schema.sql（このファイルと同じ定義）。
--
-- 実行は任意: アカウントAPIが起動時に自動追随する
-- （ChatTrait::ensureChatSchema が secretId 列を、
--   AccessLogTrait::ensureAccessLogSchema が access_event_log を足す）。
-- 手で先に適用したい場合だけ実行すること。
-- なお ALTER TABLE ... ADD COLUMN は列が既にあるとエラーになるため、
-- 自動追随が済んだDBでは 1 の文は実行しないこと
-- （information_schema.COLUMNS で secretId の有無を確認できる）。
-- 2 の CREATE TABLE IF NOT EXISTS は何度実行してもよい。

-- 1. chat_messages へ secretId 列＋索引を追加（既にある場合は実行しない）
ALTER TABLE chat_messages
  ADD COLUMN secretId VARCHAR(64) NULL
    COMMENT '送信者の内部ID（記録時に userId から解決。引けない場合・追加前の行は NULL）'
    AFTER userId,
  ADD KEY idx_chat_secret_sent (secretId, sentAt);

-- 2. access_event_log の新規作成
CREATE TABLE IF NOT EXISTS access_event_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  eventType VARCHAR(32) NOT NULL COMMENT 'register / register_ng / login / login_ng',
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
