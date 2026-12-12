<?php
/**
 * オンラインアカウント API の設定例（テンプレート env.example.php の形）。
 *
 * 使い方: このファイルを env.php にコピーして実値に書き換える。
 * env.php は git 管理外（.gitignore 済み）。実値をリポジトリに書かないこと。
 * Docker Compose では環境変数（DB_HOST 等）が優先され、env.php は
 * レンタルサーバー等で環境変数が使えない場合の置き場として使う。
 */

define('MySQL_Host', 'MySQLサーバー');
define('MySQL_DBName', 'DB名');
define('MySQL_User', 'DB操作ユーザー名');
define('MySQL_Password', 'DBパスワード');
define('MySQL_Port', 3306);

// 管理者登録設定（管理者専用アカウント作成用セキュリティ）
// 登録時に adminKey が一致し、管理者数が上限未満のときだけ role=admin になる。
define('Admin_Register_Key', '管理者登録用の秘密キー（半角英数記号）');
define('Admin_Register_Max', 1); // 登録可能な管理者アカウントの最大数
define('Admin_Allowed_Email', ''); // 特定のメールアドレスのみ許可する場合は指定（空欄ならキー検証のみ）

// ゲームサーバーからの内部付与キー（イベント報酬・管理画面のコイン増減を
// DBへ直接反映する。ゲームサーバー側の ACCOUNT_INTERNAL_KEY と同じ値にする。
// 未設定だとそれらの付与ができない）
define('Account_Internal_Key', '');

// アクセストークン（セッション）の有効期間（日）
define('Account_Token_Days', 30);

// メール送信（ログイン用6桁コード。テンプレート env.example.php と同じ定数名）
// 未設定だとログインコードを送れずログインできない。
// 開発時にコードをサーバーログへ出すだけにしたい場合は
// define('Account_Mail_Mode', 'log'); を追加する（本番では使わない）。
define('SMTP_Name', '自動メール送信時の差出名');
define('SMTP_Username', 'SMTPユーザー名');
define('SMTP_Mailaddress', '送信に使うメールアドレス');
define('SMTP_Password', 'SMTPパスワード');
define('SMTP_Server', 'SMTPサーバー');
define('SMTP_Port', 587); // 基本は587を使えば大丈夫（465は暗黙TLS）
