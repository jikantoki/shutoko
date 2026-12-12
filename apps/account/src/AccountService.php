<?php

declare(strict_types=1);

namespace Shutoko\Account;

use PDO;
use RuntimeException;

/**
 * オンラインアカウントの本体。
 *
 * テーブル構成はテンプレート（nuxt4-capacitor-template-2026）の database.sql を
 * ベースにした user_list / user_secret_list / user_mail_list /
 * user_profile_list / user_accesstoken_list（内部ID secretId と表示ID userId を
 * 分ける形）で、プレイヤーデータは player_state / violations / job_history に持つ。
 *
 * テンプレートとの違い（意図的なもの）:
 * - テンプレートは管理者専用だったが、shutoko は一般プレイヤーが登録できる形にする。
 *   ログインの6桁メールコード（登録はメール認証なし、ログインはパスワード後に
 *   メールへ6桁コードを送り、入力が合って初めて完了）はテンプレートどおり。
 *   そのため登録時にメールアドレス必須（認証自体はしない）。
 *   テンプレートに無かったコードの有効期限（10分）・入力失敗上限（5回）・
 *   再送間隔（60秒）はここで足した
 * - SQL はすべてプリペアドステートメント（テンプレートの文字列連結方式は使わない）
 * - アクセストークンは SHA-256 ハッシュで保存し、有効期限と失効（ログアウト）を持つ
 */
final class AccountService
{
    /** ログイン失敗がこの回数に達したら一時ロックする */
    private const MAX_LOGIN_FAILURES = 10;
    private const LOCK_SECONDS = 300;
    /** ログイン用6桁コードの有効期限・入力失敗上限・再送間隔（テンプレートには無く、ここで足した） */
    private const OTP_TTL_SECONDS = 600;
    private const OTP_MAX_ATTEMPTS = 5;
    private const OTP_RESEND_SECONDS = 60;
    /** 同期スナップショットの上限（バイト） */
    private const STATE_MAX_BYTES = 512 * 1024;

    public function __construct(private PDO $pdo)
    {
    }

    // ---------- 登録・ログイン・ログアウト ----------

    /**
     * アカウントを作ってアクセストークンを返す。
     * adminKey が env.php / 環境変数の管理者登録キーと一致し、管理者数が
     * 上限未満のときだけ role=admin になる（テンプレートの管理者登録制限）。
     *
     * @return array{token:string, user:array<string,mixed>}
     */
    public function register(string $userId, string $password, string $mailAddress, string $playerName, string $adminKey): array
    {
        $userId = trim($userId);
        if (!preg_match('/^[A-Za-z0-9_.-]{3,64}$/', $userId)) {
            throw new ApiException(400, 'ログインIDは半角英数字と _ . - の3〜64文字にしてください');
        }
        if (strlen($password) < 8 || strlen($password) > 128) {
            throw new ApiException(400, 'パスワードは8〜128文字にしてください');
        }
        // 登録自体にメール認証は無いが、ログイン時に6桁コードを送るため必須
        // （テンプレートは管理者専用でメール登録済み前提だった）
        $mailAddress = trim($mailAddress);
        if ($mailAddress === '') {
            throw new ApiException(400, 'メールアドレスを入力してください（ログイン時に確認コードを送ります）');
        }
        if (!filter_var($mailAddress, FILTER_VALIDATE_EMAIL)) {
            throw new ApiException(400, 'メールアドレスの形式が正しくありません');
        }

        $role = 'user';
        if ($adminKey !== '') {
            $expected = Database::config('ADMIN_REGISTER_KEY', 'Admin_Register_Key');
            $max = (int) Database::config('ADMIN_REGISTER_MAX', 'Admin_Register_Max', '1');
            $allowedMail = Database::config('ADMIN_ALLOWED_EMAIL', 'Admin_Allowed_Email');
            if ($expected === '' || !hash_equals($expected, $adminKey)) {
                throw new ApiException(403, '管理者登録キーが無効です');
            }
            if ($allowedMail !== '' && strcasecmp($allowedMail, $mailAddress) !== 0) {
                throw new ApiException(403, '指定されたメールアドレスでは管理者登録できません');
            }
            $count = (int) $this->pdo->query("SELECT COUNT(*) FROM user_list WHERE role = 'admin'")->fetchColumn();
            if ($count >= max(1, $max)) {
                throw new ApiException(409, '管理者アカウントは既に作成されています');
            }
            $role = 'admin';
        }

        $stmt = $this->pdo->prepare('SELECT secretId FROM user_list WHERE userId = ?');
        $stmt->execute([$userId]);
        if ($stmt->fetch()) {
            throw new ApiException(409, 'このログインIDは既に使われています');
        }
        if ($mailAddress !== '') {
            $stmt = $this->pdo->prepare('SELECT secretId FROM user_mail_list WHERE mailAddress = ?');
            $stmt->execute([$mailAddress]);
            if ($stmt->fetch()) {
                throw new ApiException(409, 'このメールアドレスは既に使われています');
            }
        }

        $secretId = bin2hex(random_bytes(24));
        $now = time();
        $this->pdo->beginTransaction();
        try {
            $this->pdo->prepare('INSERT INTO user_list (secretId, userId, createdAt, lastLoginAt, status, role) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$secretId, $userId, $now, $now, $role === 'admin' ? 'admin' : 'active', $role]);
            $this->pdo->prepare('INSERT INTO user_secret_list (secretId, password, otp) VALUES (?, ?, NULL)')
                ->execute([$secretId, password_hash($password, PASSWORD_DEFAULT)]);
            $this->pdo->prepare('INSERT INTO user_mail_list (secretId, mailAddress, status, token) VALUES (?, ?, ?, NULL)')
                ->execute([$secretId, $mailAddress !== '' ? $mailAddress : null, $mailAddress !== '' ? 'Uncertified' : 'None']);
            $this->pdo->prepare('INSERT INTO user_profile_list (secretId, icon, coverImg, name, message) VALUES (?, NULL, NULL, ?, NULL)')
                ->execute([$secretId, mb_substr(trim($playerName), 0, 64)]);
            $this->pdo->prepare('INSERT INTO player_state (secretId, coins, updatedAt) VALUES (?, 1000, ?)')
                ->execute([$secretId, $now]);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            $this->pdo->rollBack();
            throw $e;
        }

        return ['token' => $this->issueToken($secretId), 'user' => $this->publicUser($secretId)];
    }

    /**
     * ログイン第1段階（テンプレートの requestToken.php 相当）。
     * パスワードが合ったら、登録メールアドレスへ6桁コードを送る。
     * この時点ではまだログイン完了ではなく、トークンは返さない。
     * メール未登録の既存アカウントは needsMailAddress=true を返し、
     * クライアントがメール登録（registerMailForLogin）へ進める。
     *
     * @return array{otpRequired:bool, needsMailAddress:bool, mailHint:?string, expiresInSec:int, resendAfterSec:int}
     */
    public function login(string $userId, string $password, string $ip): array
    {
        $row = $this->verifyPassword($userId, $password, $ip);
        if (empty($row['mailAddress'])) {
            return [
                'otpRequired' => false,
                'needsMailAddress' => true,
                'mailHint' => null,
                'expiresInSec' => 0,
                'resendAfterSec' => 0,
            ];
        }
        return $this->sendLoginCode($row);
    }

    /**
     * メール未登録の既存アカウント向け。パスワード確認のうえで
     * メールアドレスを登録し、そのまま6桁コードを送る。
     * （新規登録ではメール必須にしたため、これは移行用）
     *
     * @return array{otpRequired:bool, needsMailAddress:bool, mailHint:?string, expiresInSec:int, resendAfterSec:int}
     */
    public function registerMailForLogin(string $userId, string $password, string $mailAddress, string $ip): array
    {
        $row = $this->verifyPassword($userId, $password, $ip);
        if (!empty($row['mailAddress'])) {
            throw new ApiException(409, 'メールアドレスは既に登録されています');
        }
        $mailAddress = trim($mailAddress);
        if (!filter_var($mailAddress, FILTER_VALIDATE_EMAIL)) {
            throw new ApiException(400, 'メールアドレスの形式が正しくありません');
        }
        $stmt = $this->pdo->prepare('SELECT secretId FROM user_mail_list WHERE mailAddress = ?');
        $stmt->execute([$mailAddress]);
        if ($stmt->fetch()) {
            throw new ApiException(409, 'このメールアドレスは既に使われています');
        }
        $this->pdo->prepare(
            "INSERT INTO user_mail_list (secretId, mailAddress, status, token) VALUES (?, ?, 'Uncertified', NULL)
             ON DUPLICATE KEY UPDATE mailAddress = VALUES(mailAddress), status = VALUES(status)"
        )->execute([$row['secretId'], $mailAddress]);
        $row['mailAddress'] = $mailAddress;
        return $this->sendLoginCode($row);
    }

    /**
     * ログイン第2段階（テンプレートの loginAccount.php 相当）。
     * パスワードと6桁コードの両方が合って初めてトークンを発行する。
     * コードは1回のみ有効で、成功・期限切れ・試行上限で消える。
     *
     * @return array{token:string, user:array<string,mixed>}
     */
    public function verifyLoginCode(string $userId, string $password, string $code, string $ip): array
    {
        $row = $this->verifyPassword($userId, $password, $ip);
        $code = preg_replace('/\D/', '', $code) ?? '';
        $stmt = $this->pdo->prepare(
            'SELECT otp, otpExpiresAt, otpAttempts FROM user_secret_list WHERE secretId = ?'
        );
        $stmt->execute([$row['secretId']]);
        $secret = $stmt->fetch() ?: [];
        if (empty($secret['otp']) || (int) ($secret['otpExpiresAt'] ?? 0) < time()) {
            $this->clearLoginCode((string) $row['secretId']);
            throw new ApiException(401, '確認コードの有効期限が切れています。コードを再送してください');
        }
        if (!preg_match('/^\d{6}$/', $code) || !password_verify($code, (string) $secret['otp'])) {
            $attempts = (int) ($secret['otpAttempts'] ?? 0) + 1;
            if ($attempts >= self::OTP_MAX_ATTEMPTS) {
                $this->clearLoginCode((string) $row['secretId']);
                throw new ApiException(429, '確認コードの入力失敗が続いたため無効化しました。コードを再送してください');
            }
            $this->pdo->prepare('UPDATE user_secret_list SET otpAttempts = ? WHERE secretId = ?')
                ->execute([$attempts, $row['secretId']]);
            throw new ApiException(401, '確認コードが正しくありません');
        }

        $this->clearLoginCode((string) $row['secretId']);
        $this->pdo->prepare('UPDATE user_list SET lastLoginAt = ? WHERE secretId = ?')
            ->execute([time(), $row['secretId']]);
        // テンプレート同様、ログイン検知のお知らせを送る（失敗してもログインは止めない）
        if (!empty($row['mailAddress'])) {
            try {
                Mailer::send(
                    (string) $row['mailAddress'],
                    '【Shutoko Drive】ログイン検知のお知らせ',
                    '<p>アカウントで新規のログインを検知しました。</p>'
                    . '<p>もし身に覚えがない場合は、今すぐパスワードを変更してください。</p>'
                );
            } catch (\Throwable $e) {
                error_log('login notice mail failed: ' . $e->getMessage());
            }
        }
        return [
            'token' => $this->issueToken((string) $row['secretId']),
            'user' => $this->publicUser((string) $row['secretId']),
        ];
    }

    /**
     * パスワード再設定コードの送信（テンプレートの requestTokenForgotAccount.php 相当。
     * あちらは64文字トークンで有効期限・試行制限が無かったため、ログインと同じ
     * 6桁コード＋有効期限10分・試行5回・再送60秒に揃えた）。
     * アカウントの存在を漏らさないため、一致しなくても同じ応答を返す
     * （実際に送るのは表示IDとメールアドレスが一致した有効アカウントだけ）。
     */
    public function requestPasswordReset(string $userId, string $mailAddress): void
    {
        $stmt = $this->pdo->prepare(
            'SELECT u.secretId, u.status, s.resetOtpSentAt
             FROM user_list u
             JOIN user_secret_list s ON s.secretId = u.secretId
             JOIN user_mail_list m ON m.secretId = u.secretId
             WHERE u.userId = ? AND m.mailAddress = ?'
        );
        $stmt->execute([trim($userId), trim($mailAddress)]);
        $row = $stmt->fetch();
        if (!$row || ($row['status'] ?? '') === 'disabled') {
            return;
        }
        if ((int) ($row['resetOtpSentAt'] ?? 0) + self::OTP_RESEND_SECONDS > time()) {
            return; // 再送間隔内は黙って送らない（存在を漏らさない）
        }
        $code = sprintf('%06d', random_int(0, 999999));
        $now = time();
        $this->pdo->prepare(
            'UPDATE user_secret_list SET resetOtp = ?, resetOtpExpiresAt = ?, resetOtpAttempts = 0, resetOtpSentAt = ?
             WHERE secretId = ?'
        )->execute([
            password_hash($code, PASSWORD_DEFAULT),
            $now + self::OTP_TTL_SECONDS,
            $now,
            $row['secretId'],
        ]);
        $formatted = substr($code, 0, 3) . '-' . substr($code, 3, 3);
        try {
            Mailer::send(
                trim($mailAddress),
                '【Shutoko Drive】パスワード再設定コードのお知らせ',
                '<p>パスワード再設定用の確認コードはこちらです。</p>'
                . "<h1>{$formatted}</h1>"
                . '<p>このコードは10分間・1回のみ有効です。</p>'
                . '<p>もし身に覚えがない場合は、このメールを無視してください。</p>'
            );
        } catch (ApiException $e) {
            $this->clearResetCode((string) $row['secretId']);
            throw $e;
        }
    }

    /**
     * パスワード再設定の実行。再設定コードが合えば新しいパスワードに変え、
     * 既存のアクセストークンとログイン用コードをすべて失効させる。
     */
    public function resetPassword(string $userId, string $mailAddress, string $code, string $newPassword): void
    {
        if (strlen($newPassword) < 8 || strlen($newPassword) > 128) {
            throw new ApiException(400, 'パスワードは8〜128文字にしてください');
        }
        $stmt = $this->pdo->prepare(
            'SELECT u.secretId, u.status, s.resetOtp, s.resetOtpExpiresAt, s.resetOtpAttempts
             FROM user_list u
             JOIN user_secret_list s ON s.secretId = u.secretId
             JOIN user_mail_list m ON m.secretId = u.secretId
             WHERE u.userId = ? AND m.mailAddress = ?'
        );
        $stmt->execute([trim($userId), trim($mailAddress)]);
        $row = $stmt->fetch();
        // 存在しない・無効・コード無し・期限切れは同じエラーにする
        if (
            !$row || ($row['status'] ?? '') === 'disabled'
            || empty($row['resetOtp']) || (int) ($row['resetOtpExpiresAt'] ?? 0) < time()
        ) {
            if ($row) {
                $this->clearResetCode((string) $row['secretId']);
            }
            throw new ApiException(401, '確認コードが正しくないか、有効期限が切れています。再度コードを送ってください');
        }
        $code = preg_replace('/\D/', '', $code) ?? '';
        if (!preg_match('/^\d{6}$/', $code) || !password_verify($code, (string) $row['resetOtp'])) {
            $attempts = (int) ($row['resetOtpAttempts'] ?? 0) + 1;
            if ($attempts >= self::OTP_MAX_ATTEMPTS) {
                $this->clearResetCode((string) $row['secretId']);
                throw new ApiException(429, '確認コードの入力失敗が続いたため無効化しました。再度コードを送ってください');
            }
            $this->pdo->prepare('UPDATE user_secret_list SET resetOtpAttempts = ? WHERE secretId = ?')
                ->execute([$attempts, $row['secretId']]);
            throw new ApiException(401, '確認コードが正しくありません');
        }
        $this->pdo->prepare('UPDATE user_secret_list SET password = ? WHERE secretId = ?')
            ->execute([password_hash($newPassword, PASSWORD_DEFAULT), $row['secretId']]);
        $this->clearResetCode((string) $row['secretId']);
        $this->clearLoginCode((string) $row['secretId']);
        $this->pdo->prepare('DELETE FROM user_accesstoken_list WHERE secretId = ?')
            ->execute([$row['secretId']]);
        try {
            Mailer::send(
                trim($mailAddress),
                '【Shutoko Drive】パスワード変更のお知らせ',
                '<p>アカウントのパスワードが変更されました。</p>'
                . '<p>もし身に覚えがない場合は、管理者に連絡してください。</p>'
            );
        } catch (\Throwable $e) {
            error_log('password reset notice mail failed: ' . $e->getMessage());
        }
    }

    private function clearResetCode(string $secretId): void
    {
        $this->pdo->prepare(
            'UPDATE user_secret_list SET resetOtp = NULL, resetOtpExpiresAt = NULL, resetOtpAttempts = 0, resetOtpSentAt = NULL WHERE secretId = ?'
        )->execute([$secretId]);
    }

    /**
     * パスワード照合（失敗回数ロックつき）。合えばユーザー行を返す。
     *
     * @return array<string,mixed>
     */
    private function verifyPassword(string $userId, string $password, string $ip): array
    {
        $attemptKey = hash('sha256', $ip . '|' . strtolower(trim($userId)));
        $stmt = $this->pdo->prepare('SELECT failedCount, lockedUntil FROM auth_attempt_list WHERE attemptKey = ?');
        $stmt->execute([$attemptKey]);
        $attempt = $stmt->fetch();
        if ($attempt && (int) $attempt['lockedUntil'] > time()) {
            throw new ApiException(429, 'ログイン失敗が続いたため、しばらく待ってから試してください');
        }

        $stmt = $this->pdo->prepare(
            'SELECT u.secretId, u.status, s.password, m.mailAddress
             FROM user_list u
             JOIN user_secret_list s ON s.secretId = u.secretId
             LEFT JOIN user_mail_list m ON m.secretId = u.secretId
             WHERE u.userId = ?'
        );
        $stmt->execute([trim($userId)]);
        $row = $stmt->fetch();
        // ユーザーがいない場合も password_verify 相当の時間をかけて存在を漏らさない
        $hash = $row['password'] ?? '$2y$10$usesomesillystringfore7hnbRJHxXVLeakoG8K30oukPsA.ztMG';
        if (!$row || !password_verify($password, (string) $hash)) {
            $failed = ($attempt ? (int) $attempt['failedCount'] : 0) + 1;
            $lockedUntil = $failed >= self::MAX_LOGIN_FAILURES ? time() + self::LOCK_SECONDS : 0;
            $this->pdo->prepare(
                'INSERT INTO auth_attempt_list (attemptKey, failedCount, lockedUntil, updatedAt) VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE failedCount = VALUES(failedCount), lockedUntil = VALUES(lockedUntil), updatedAt = VALUES(updatedAt)'
            )->execute([$attemptKey, $lockedUntil > 0 ? 0 : $failed, $lockedUntil, time()]);
            throw new ApiException(401, 'ログインIDまたはパスワードが正しくありません');
        }

        // 無効化されたアカウントは、パスワードが合っていてもログインさせない
        if (($row['status'] ?? '') === 'disabled') {
            throw new ApiException(403, 'このアカウントは無効化されています');
        }
        $this->pdo->prepare('DELETE FROM auth_attempt_list WHERE attemptKey = ?')->execute([$attemptKey]);
        if (password_needs_rehash((string) $row['password'], PASSWORD_DEFAULT)) {
            $this->pdo->prepare('UPDATE user_secret_list SET password = ? WHERE secretId = ?')
                ->execute([password_hash($password, PASSWORD_DEFAULT), $row['secretId']]);
        }
        return $row;
    }

    /**
     * 6桁コードを発行してメール送信する。再送は前回送信から60秒あける
     * （テンプレートには再送制限・有効期限が無かったため、ここで足した）。
     *
     * @param array<string,mixed> $row verifyPassword の行
     * @return array{otpRequired:bool, needsMailAddress:bool, mailHint:?string, expiresInSec:int, resendAfterSec:int}
     */
    private function sendLoginCode(array $row): array
    {
        $stmt = $this->pdo->prepare('SELECT otpSentAt FROM user_secret_list WHERE secretId = ?');
        $stmt->execute([$row['secretId']]);
        $sentAt = (int) ($stmt->fetchColumn() ?: 0);
        $wait = $sentAt + self::OTP_RESEND_SECONDS - time();
        if ($wait > 0) {
            throw new ApiException(429, "確認コードは送信済みです。{$wait}秒待ってから再送してください");
        }
        $code = sprintf('%06d', random_int(0, 999999));
        $now = time();
        $this->pdo->prepare(
            'UPDATE user_secret_list SET otp = ?, otpExpiresAt = ?, otpAttempts = 0, otpSentAt = ? WHERE secretId = ?'
        )->execute([
            password_hash($code, PASSWORD_DEFAULT),
            $now + self::OTP_TTL_SECONDS,
            $now,
            $row['secretId'],
        ]);
        $formatted = substr($code, 0, 3) . '-' . substr($code, 3, 3);
        try {
            Mailer::send(
                (string) $row['mailAddress'],
                '【Shutoko Drive】ログイン用確認コードのお知らせ',
                '<p>ログイン用の確認コードはこちらです。</p>'
                . "<h1>{$formatted}</h1>"
                . '<p>このコードは10分間・1回のみ有効です。</p>'
                . '<p>もし身に覚えがない場合は、今すぐパスワードを変更してください。</p>'
            );
        } catch (ApiException $e) {
            // 送れなかったコードは残さない（再送待ちにもしない）
            $this->clearLoginCode((string) $row['secretId']);
            throw $e;
        }
        return [
            'otpRequired' => true,
            'needsMailAddress' => false,
            'mailHint' => self::maskMailAddress((string) $row['mailAddress']),
            'expiresInSec' => self::OTP_TTL_SECONDS,
            'resendAfterSec' => self::OTP_RESEND_SECONDS,
        ];
    }

    private function clearLoginCode(string $secretId): void
    {
        $this->pdo->prepare(
            'UPDATE user_secret_list SET otp = NULL, otpExpiresAt = NULL, otpAttempts = 0, otpSentAt = NULL WHERE secretId = ?'
        )->execute([$secretId]);
    }

    /** 送信先のヒント表示用に伏せる（例: a***@example.com） */
    private static function maskMailAddress(string $mailAddress): string
    {
        $at = strrpos($mailAddress, '@');
        if ($at === false || $at === 0) {
            return '***';
        }
        return substr($mailAddress, 0, 1) . '***' . substr($mailAddress, $at);
    }

    public function logout(string $token): void
    {
        $this->pdo->prepare('DELETE FROM user_accesstoken_list WHERE token = ?')
            ->execute([hash('sha256', $token)]);
    }

    /** トークンからユーザーを引く（期限切れは失効させる）。いなければ null */
    public function userForToken(string $token): ?array
    {
        if ($token === '') {
            return null;
        }
        $stmt = $this->pdo->prepare(
            'SELECT t.secretId, t.expiresAt, u.status FROM user_accesstoken_list t
             JOIN user_list u ON u.secretId = t.secretId WHERE t.token = ?'
        );
        $stmt->execute([hash('sha256', $token)]);
        $row = $stmt->fetch();
        if (!$row) {
            return null;
        }
        // 無効化されたアカウントのトークンは即失効させる
        if (($row['status'] ?? '') === 'disabled' || (int) $row['expiresAt'] < time()) {
            $this->logout($token);
            return null;
        }
        return $this->publicUser((string) $row['secretId']);
    }

    private function issueToken(string $secretId): string
    {
        $token = bin2hex(random_bytes(32));
        $days = max(1, (int) Database::config('ACCOUNT_TOKEN_DAYS', 'Account_Token_Days', '30'));
        $this->pdo->prepare(
            'INSERT INTO user_accesstoken_list (tokenId, secretId, token, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?)'
        )->execute([bin2hex(random_bytes(16)), $secretId, hash('sha256', $token), time(), time() + $days * 86400]);
        // 期限切れトークンの掃除（ついでに）
        $this->pdo->prepare('DELETE FROM user_accesstoken_list WHERE secretId = ? AND expiresAt < ?')
            ->execute([$secretId, time()]);
        return $token;
    }

    /** @return array<string,mixed> クライアントへ返してよいユーザー情報 */
    public function publicUser(string $secretId): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT u.userId, u.createdAt, u.role, p.name AS playerName
             FROM user_list u LEFT JOIN user_profile_list p ON p.secretId = u.secretId
             WHERE u.secretId = ?'
        );
        $stmt->execute([$secretId]);
        $row = $stmt->fetch();
        if (!$row) {
            throw new RuntimeException('user not found');
        }
        return [
            'secretId' => $secretId,
            'userId' => $row['userId'],
            'playerName' => $row['playerName'] ?? '',
            'role' => $row['role'],
            'isAdmin' => $row['role'] === 'admin',
            'createdAt' => (int) $row['createdAt'],
        ];
    }

    // ---------- プレイヤーデータ同期 ----------

    /** @return array{state:mixed, version:int, updatedAt:int} */
    public function getState(string $secretId): array
    {
        $stmt = $this->pdo->prepare('SELECT stateJson, stateVersion, updatedAt FROM player_state WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $row = $stmt->fetch();
        if (!$row || $row['stateJson'] === null) {
            return ['state' => null, 'version' => 0, 'updatedAt' => 0];
        }
        return [
            'state' => json_decode((string) $row['stateJson'], true),
            'version' => (int) $row['stateVersion'],
            'updatedAt' => (int) $row['updatedAt'],
        ];
    }

    /**
     * 同期スナップショットを保存する。集計用の列（コイン・購入済み車種・
     * クエスト進捗など）も抜き出し、違反歴・仕事履歴は表へ置き換える。
     * version が合わない場合は 409（別端末で更新されていた）。
     *
     * @param array<string,mixed> $state
     * @return array{version:int, updatedAt:int}
     */
    public function putState(string $secretId, array $state, int $baseVersion): array
    {
        $json = json_encode($state, JSON_UNESCAPED_UNICODE);
        if ($json === false || strlen($json) > self::STATE_MAX_BYTES) {
            throw new ApiException(413, '同期データが大きすぎます');
        }
        $delivery = is_array($state['delivery'] ?? null) ? $state['delivery'] : [];
        $settings = is_array($state['settings'] ?? null) ? $state['settings'] : [];
        $now = time();

        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare(
                'UPDATE player_state SET coins = ?, ownedCars = ?, carModel = ?, questProgress = ?,
                        jobsCompleted = ?, totalEarned = ?, licenseNumber = ?, firstPlayedOn = ?,
                        stateJson = ?, stateVersion = stateVersion + 1, updatedAt = ?
                 WHERE secretId = ? AND stateVersion = ?'
            );
            $stmt->execute([
                (int) ($delivery['coins'] ?? 1000),
                isset($settings['ownedCars']) ? json_encode($settings['ownedCars']) : null,
                isset($settings['carModel']) ? mb_substr((string) $settings['carModel'], 0, 32) : null,
                max(0, min(4, (int) ($delivery['questProgress'] ?? 0))),
                max(0, (int) ($delivery['completed'] ?? 0)),
                max(0, (int) ($delivery['totalEarned'] ?? 0)),
                isset($settings['licenseNumber']) ? mb_substr((string) $settings['licenseNumber'], 0, 16) : null,
                isset($settings['firstPlayDate']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $settings['firstPlayDate'])
                    ? $settings['firstPlayDate'] : null,
                $json,
                $now,
                $secretId,
                $baseVersion,
            ]);
            if ($stmt->rowCount() === 0) {
                // 行がない（初回）か、版が合わない（競合）かを見分ける
                $check = $this->pdo->prepare('SELECT stateVersion FROM player_state WHERE secretId = ?');
                $check->execute([$secretId]);
                if ($check->fetch()) {
                    $this->pdo->rollBack();
                    throw new ApiException(409, '別の端末で更新されています。再読み込みしてください');
                }
                $this->pdo->prepare('INSERT INTO player_state (secretId, stateJson, stateVersion, updatedAt) VALUES (?, ?, 1, ?)')
                    ->execute([$secretId, $json, $now]);
            }

            if (isset($settings['playerName'])) {
                $this->pdo->prepare('UPDATE user_profile_list SET name = ? WHERE secretId = ?')
                    ->execute([mb_substr((string) $settings['playerName'], 0, 64), $secretId]);
            }
            $this->replaceViolations($secretId, is_array($state['violations']['history'] ?? null) ? $state['violations']['history'] : []);
            $this->replaceJobs($secretId, is_array($delivery['history'] ?? null) ? $delivery['history'] : []);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }

        $stmt = $this->pdo->prepare('SELECT stateVersion, updatedAt FROM player_state WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $row = $stmt->fetch();
        return ['version' => (int) $row['stateVersion'], 'updatedAt' => (int) $row['updatedAt']];
    }

    // ---------- 公開プロフィール・管理者向け一覧 ----------

    /**
     * /user/{userId} 用の公開プロフィール。公開してよい項目だけを返す
     * （メールアドレス・内部ID secretId・トークンは含めない）。
     * 存在しないユーザーと無効化されたアカウントは、どちらも null
     * （無効化されていること自体を外へ漏らさない）。
     *
     * @return array<string,mixed>|null
     */
    public function publicProfile(string $userId): ?array
    {
        $row = $this->userRowByUserId($userId);
        if ($row === null || ($row['status'] ?? '') === 'disabled') {
            return null;
        }
        $settings = $this->syncedSettings($row['stateJson'] ?? null);
        $plate = is_array($settings['plate'] ?? null) ? $settings['plate'] : [];
        $carColor = (string) ($settings['carColor'] ?? '');
        $ownedCars = json_decode((string) ($row['ownedCars'] ?? '[]'), true);
        return [
            'userId' => $row['userId'],
            'playerName' => $row['playerName'] ?? '',
            'createdAt' => (int) $row['createdAt'],
            'coins' => (int) ($row['coins'] ?? 1000),
            'jobsCompleted' => (int) ($row['jobsCompleted'] ?? 0),
            'totalEarned' => (int) ($row['totalEarned'] ?? 0),
            'questProgress' => (int) ($row['questProgress'] ?? 0),
            'violations' => (int) $row['violationCount'],
            'accidents' => (int) $row['accidentCount'],
            'carModel' => $row['carModel'] ?? ($settings['carModel'] ?? null),
            'carColor' => preg_match('/^#[0-9a-fA-F]{6}$/', $carColor) ? $carColor : null,
            // 装備は見た目だけの項目。クライアント側で sanitizeCarOptions を通す
            'carOptions' => is_array($settings['carOptions'] ?? null) ? $settings['carOptions'] : null,
            'ownedCars' => is_array($ownedCars) ? array_values(array_filter($ownedCars, 'is_string')) : [],
            'plate' => [
                'kind' => (string) ($plate['kind'] ?? 'private'),
                'region' => mb_substr((string) ($plate['region'] ?? ''), 0, 16),
                'classNo' => mb_substr((string) ($plate['classNo'] ?? ''), 0, 8),
                'kana' => mb_substr((string) ($plate['kana'] ?? ''), 0, 4),
                'number' => mb_substr((string) ($plate['number'] ?? ''), 0, 8),
                'illuminated' => !empty($plate['illuminated']),
            ],
            'licenseNumber' => $row['licenseNumber'] ?? ($settings['licenseNumber'] ?? null),
            'firstPlayedOn' => $row['firstPlayedOn'] ?? ($settings['firstPlayDate'] ?? null),
            'prefecture' => isset($settings['prefecture']) ? mb_substr((string) $settings['prefecture'], 0, 16) : null,
        ];
    }

    /**
     * 管理者向けのアカウント一覧。既定は有効アカウントのみ
     * （無効化されたものは除く）。$includeDisabled で無効も含める
     * （有効化し直す操作のため）。
     *
     * @return array<int,array<string,mixed>>
     */
    public function adminListUsers(bool $includeDisabled): array
    {
        $where = $includeDisabled ? '' : "WHERE u.status IS NULL OR u.status <> 'disabled'";
        $stmt = $this->pdo->query(
            "SELECT u.userId, u.createdAt, u.lastLoginAt, u.status, u.role,
                    p.name AS playerName,
                    ps.coins, ps.jobsCompleted, ps.carModel,
                    (SELECT COUNT(*) FROM violations v WHERE v.secretId = u.secretId AND v.accident = 0) AS violationCount,
                    (SELECT COUNT(*) FROM violations v WHERE v.secretId = u.secretId AND v.accident = 1) AS accidentCount
             FROM user_list u
             LEFT JOIN user_profile_list p ON p.secretId = u.secretId
             LEFT JOIN player_state ps ON ps.secretId = u.secretId
             $where
             ORDER BY u.createdAt ASC"
        );
        $users = [];
        foreach ($stmt->fetchAll() as $row) {
            $users[] = [
                'userId' => $row['userId'],
                'playerName' => $row['playerName'] ?? '',
                'role' => $row['role'],
                'status' => $row['status'] ?? 'active',
                'disabled' => ($row['status'] ?? '') === 'disabled',
                'createdAt' => (int) $row['createdAt'],
                'lastLoginAt' => $row['lastLoginAt'] === null ? null : (int) $row['lastLoginAt'],
                'coins' => $row['coins'] === null ? null : (int) $row['coins'],
                'jobsCompleted' => (int) ($row['jobsCompleted'] ?? 0),
                'violations' => (int) $row['violationCount'],
                'accidents' => (int) $row['accidentCount'],
                'carModel' => $row['carModel'],
            ];
        }
        return $users;
    }

    /**
     * アカウントの無効化・有効化（管理者のみ。呼び出し側で role を確認する）。
     * 無効化するとログインできなくなり、既存トークンも失効し、
     * 公開プロフィールと有効アカウント一覧からも外れる。
     * 自分自身と管理者アカウントは無効化できない（締め出し防止）。
     */
    public function setUserDisabled(string $actorSecretId, string $userId, bool $disabled): void
    {
        $stmt = $this->pdo->prepare('SELECT secretId, role FROM user_list WHERE userId = ?');
        $stmt->execute([trim($userId)]);
        $row = $stmt->fetch();
        if (!$row) {
            throw new ApiException(404, 'アカウントが見つかりません');
        }
        if ($disabled && (string) $row['secretId'] === $actorSecretId) {
            throw new ApiException(400, '自分自身のアカウントは無効化できません');
        }
        if ($disabled && $row['role'] === 'admin') {
            throw new ApiException(400, '管理者アカウントは無効化できません');
        }
        $status = $disabled ? 'disabled' : ($row['role'] === 'admin' ? 'admin' : 'active');
        $this->pdo->prepare('UPDATE user_list SET status = ? WHERE secretId = ?')
            ->execute([$status, $row['secretId']]);
        if ($disabled) {
            $this->pdo->prepare('DELETE FROM user_accesstoken_list WHERE secretId = ?')
                ->execute([$row['secretId']]);
        }
    }

    /** @return array<string,mixed>|null 表示IDで引いた行（内部用。secretId は外へ出さない） */
    private function userRowByUserId(string $userId): ?array
    {
        $stmt = $this->pdo->prepare(
            'SELECT u.userId, u.createdAt, u.status, p.name AS playerName,
                    ps.coins, ps.ownedCars, ps.carModel, ps.questProgress,
                    ps.jobsCompleted, ps.totalEarned, ps.licenseNumber,
                    ps.firstPlayedOn, ps.stateJson,
                    (SELECT COUNT(*) FROM violations v WHERE v.secretId = u.secretId AND v.accident = 0) AS violationCount,
                    (SELECT COUNT(*) FROM violations v WHERE v.secretId = u.secretId AND v.accident = 1) AS accidentCount
             FROM user_list u
             LEFT JOIN user_profile_list p ON p.secretId = u.secretId
             LEFT JOIN player_state ps ON ps.secretId = u.secretId
             WHERE u.userId = ?'
        );
        $stmt->execute([trim($userId)]);
        $row = $stmt->fetch();
        return $row === false ? null : $row;
    }

    /**
     * 同期スナップショットから設定部分だけを取り出す（公開項目の抽出用）。
     *
     * @return array<string,mixed>
     */
    private function syncedSettings(mixed $stateJson): array
    {
        if (!is_string($stateJson) || $stateJson === '') {
            return [];
        }
        $state = json_decode($stateJson, true);
        return is_array($state) && is_array($state['settings'] ?? null) ? $state['settings'] : [];
    }

    /** @param array<int,mixed> $history */
    private function replaceViolations(string $secretId, array $history): void
    {
        $this->pdo->prepare('DELETE FROM violations WHERE secretId = ?')->execute([$secretId]);
        $stmt = $this->pdo->prepare(
            'INSERT INTO violations (secretId, kind, place, accident, occurredAt) VALUES (?, ?, ?, ?, ?)'
        );
        foreach (array_slice($history, 0, 500) as $entry) {
            if (!is_array($entry) || !isset($entry['kind'], $entry['at'])) {
                continue;
            }
            $stmt->execute([
                $secretId,
                mb_substr((string) $entry['kind'], 0, 64),
                mb_substr((string) ($entry['road'] ?? ''), 0, 255),
                !empty($entry['accident']) ? 1 : 0,
                (int) $entry['at'],
            ]);
        }
    }

    /** @param array<int,mixed> $history */
    private function replaceJobs(string $secretId, array $history): void
    {
        $this->pdo->prepare('DELETE FROM job_history WHERE secretId = ?')->execute([$secretId]);
        $stmt = $this->pdo->prepare(
            'INSERT INTO job_history (secretId, kind, mode, pickupName, dropoffName, routeKm, coins, questBonusCoins, completedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        foreach (array_slice($history, 0, 100) as $entry) {
            if (!is_array($entry) || !isset($entry['at'])) {
                continue;
            }
            $stmt->execute([
                $secretId,
                mb_substr((string) ($entry['kind'] ?? 'delivery'), 0, 16),
                mb_substr((string) ($entry['mode'] ?? 'legal'), 0, 16),
                mb_substr((string) ($entry['pickupName'] ?? ''), 0, 255),
                mb_substr((string) ($entry['dropoffName'] ?? ''), 0, 255),
                (float) ($entry['routeKm'] ?? 0),
                (int) ($entry['totalCoins'] ?? 0),
                (int) ($entry['questBonusCoins'] ?? 0),
                (int) $entry['at'],
            ]);
        }
    }
}

/** HTTP ステータスつきのエラー（入口で JSON に変換する） */
final class ApiException extends RuntimeException
{
    public function __construct(public int $status, string $message)
    {
        parent::__construct($message);
    }
}
