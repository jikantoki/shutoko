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
 * 分ける形）で、プレイヤーデータは player_state / player_settings / owned_cars / coin_ledger /
 * jobs / job_history / violations に正規化して持ち、実績はサーバー側を正とする
 * （EconomyTrait。クライアント申告のスナップショットでは実績を更新しない）。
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
    use EconomyTrait;
    use AccessTrait;
    use AccessLogTrait;
    use ChatTrait;
    use InviteTrait;
    use ModerationTrait;

    /** ログイン失敗がこの回数に達したら一時ロックする */
    private const MAX_LOGIN_FAILURES = 10;
    private const LOCK_SECONDS = 300;
    /** ログイン用6桁コードの有効期限・入力失敗上限・再送間隔（テンプレートには無く、ここで足した） */
    private const OTP_TTL_SECONDS = 600;
    private const OTP_MAX_ATTEMPTS = 5;
    private const OTP_RESEND_SECONDS = 60;

    public function __construct(private PDO $pdo)
    {
    }

    // ---------- 登録・ログイン・ログアウト ----------

    /**
     * アカウントを作ってアクセストークンを返す。
     * 招待コード（任意）が入っていれば、登録と同時に新規側へ10万コインを付ける。
     * 管理者アカウントの登録経路は2026-12-18に撤廃した（既存の管理者はそのまま。
     * 管理画面は ADMIN_USERS で判定する）。
     *
     * @return array{token:string, user:array<string,mixed>}
     */
    public function register(string $userId, string $password, string $mailAddress, string $playerName, string $inviteCode): array
    {
        try {
            return $this->registerInternal($userId, $password, $mailAddress, $playerName, $inviteCode);
        } catch (ApiException $e) {
            // 登録失敗も時刻＋実IP＋入力IDを残す（既存IDなら対象の secretId も併記。
            // 本人の操作の証明ではない。記録自体は fail-open）
            $this->recordAccessEvent('register_ng', trim($userId), null);
            throw $e;
        }
    }

    /** @return array{token:string, user:array<string,mixed>} */
    private function registerInternal(string $userId, string $password, string $mailAddress, string $playerName, string $inviteCode): array
    {
        $this->ensureEconomySchema();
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

        // 招待コードは登録前に検証する（打ち間違いのまま作って特典を取り逃がさない）
        $inviter = trim($inviteCode) !== '' ? $this->inviteOwner($inviteCode) : null;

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
        $ownInviteCode = $this->generateInviteCode();
        $this->pdo->beginTransaction();
        try {
            $this->pdo->prepare('INSERT INTO user_list (secretId, userId, createdAt, lastLoginAt, status, role, inviteCode) VALUES (?, ?, ?, ?, ?, ?, ?)')
                ->execute([$secretId, $userId, $now, $now, 'active', 'user', $ownInviteCode]);
            $this->pdo->prepare('INSERT INTO user_secret_list (secretId, password, otp) VALUES (?, ?, NULL)')
                ->execute([$secretId, password_hash($password, PASSWORD_DEFAULT)]);
            $this->pdo->prepare('INSERT INTO user_mail_list (secretId, mailAddress, status, token) VALUES (?, ?, ?, NULL)')
                ->execute([$secretId, $mailAddress !== '' ? $mailAddress : null, $mailAddress !== '' ? 'Uncertified' : 'None']);
            $this->pdo->prepare('INSERT INTO user_profile_list (secretId, icon, coverImg, name, message) VALUES (?, NULL, NULL, ?, NULL)')
                ->execute([$secretId, mb_substr(trim($playerName), 0, 64)]);
            $initialCoins = 1000 + ($inviter !== null ? self::INVITE_INVITEE_BONUS : 0);
            $this->pdo->prepare('INSERT INTO player_state (secretId, coins, totalEarned, updatedAt) VALUES (?, ?, ?, ?)')
                ->execute([$secretId, $initialCoins, $inviter !== null ? self::INVITE_INVITEE_BONUS : 0, $now]);
            if ($inviter !== null) {
                // 使用記録と特典の台帳を登録と同じ取引で残す（片方だけ残らないように）
                $this->pdo->prepare(
                    'INSERT INTO invite_redemptions
                        (inviteeSecretId, inviterSecretId, inviteCode, redeemedAt, inviteeBonusCoins, inviterBonusCoins)
                     VALUES (?, ?, ?, ?, ?, ?)'
                )->execute([
                    $secretId, $inviter['secretId'], $inviter['inviteCode'], $now,
                    self::INVITE_INVITEE_BONUS, self::INVITE_INVITER_BONUS,
                ]);
                $this->pdo->prepare(
                    'INSERT INTO coin_ledger (secretId, idempotencyKey, delta, reason, balanceAfter, createdAt)
                     VALUES (?, ?, ?, ?, ?, ?)'
                )->execute([
                    $secretId, 'invite-invitee:' . $secretId, self::INVITE_INVITEE_BONUS,
                    'invite:invitee', $initialCoins, $now,
                ]);
            }
            $this->pdo->commit();
        } catch (\Throwable $e) {
            $this->pdo->rollBack();
            throw $e;
        }

        // 登録成功を時刻＋実IP＋表示ID＋内部IDで残す（fail-open。無期限保持）
        $this->recordAccessEvent('register', $userId, $secretId);
        return ['token' => $this->issueToken($secretId), 'user' => $this->publicUser($secretId)];
    }

    /**
     * ログイン第1段階（テンプレートの requestToken.php 相当）。
     * パスワードが合ったら、登録メールアドレスへ6桁コードを送る。
     * この時点ではまだログイン完了ではなく、トークンは返さない。
     * メール未登録の既存アカウントは needsMailAddress=true を返し、
     * クライアントがメール登録（registerMailForLogin）へ進める。
     *
     * 例外: status='review' の審査用アカウント（Google Play 審査等で
     * メールコードを受け取れない審査員向けに運営がDBへ直接作る）だけは、
     * パスワード確認後にコードなしでトークンを返してログイン完了とする。
     * 審査終了後は status='disabled' にすれば即無効化できる
     * （disabled 判定は verifyPassword 内で先に効く）。
     *
     * @return array{otpRequired:bool, needsMailAddress:bool, mailHint:?string, expiresInSec:int, resendAfterSec:int, token?:string, user?:array<string,mixed>}
     */
    public function login(string $userId, string $password, string $ip): array
    {
        $row = $this->verifyPassword($userId, $password, $ip);
        if (($row['status'] ?? '') === 'review') {
            return $this->completeReviewLogin($row, $userId, $ip);
        }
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
     * 審査用アカウント（status='review'）のログイン完了処理。
     * メール6桁コードを省略し、パスワード確認だけでトークンを発行する。
     * 通常アカウントからは到達しない（status は運営がDBへ直接設定する値で、
     * 登録APIでは作れない）。ログイン完了の記録は通常経路と同じに残す。
     *
     * @param array<string,mixed> $row verifyPassword の行
     * @return array{otpRequired:bool, needsMailAddress:bool, mailHint:null, expiresInSec:int, resendAfterSec:int, token:string, user:array<string,mixed>}
     */
    private function completeReviewLogin(array $row, string $userId, string $ip): array
    {
        $this->clearLoginCode((string) $row['secretId']);
        $this->pdo->prepare('UPDATE user_list SET lastLoginAt = ? WHERE secretId = ?')
            ->execute([time(), $row['secretId']]);
        $this->recordAccessEvent('login', trim($userId), (string) $row['secretId'], $ip);
        return [
            'otpRequired' => false,
            'needsMailAddress' => false,
            'mailHint' => null,
            'expiresInSec' => 0,
            'resendAfterSec' => 0,
            'token' => $this->issueToken((string) $row['secretId']),
            'user' => $this->publicUser((string) $row['secretId']),
        ];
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
        // 審査用アカウントはメール登録経路に入れず、そのままログイン完了とする
        if (($row['status'] ?? '') === 'review') {
            return $this->completeReviewLogin($row, $userId, $ip);
        }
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
        // 審査用アカウントはコード確認経路でもコードなしでログイン完了とする
        if (($row['status'] ?? '') === 'review') {
            $done = $this->completeReviewLogin($row, $userId, $ip);
            return ['token' => $done['token'], 'user' => $done['user']];
        }
        $code = preg_replace('/\D/', '', $code) ?? '';
        $stmt = $this->pdo->prepare(
            'SELECT otp, otpExpiresAt, otpAttempts FROM user_secret_list WHERE secretId = ?'
        );
        $stmt->execute([$row['secretId']]);
        $secret = $stmt->fetch() ?: [];
        if (empty($secret['otp']) || (int) ($secret['otpExpiresAt'] ?? 0) < time()) {
            $this->clearLoginCode((string) $row['secretId']);
            $this->recordAccessEvent('login_ng', trim($userId), (string) $row['secretId'], $ip);
            throw new ApiException(401, '確認コードの有効期限が切れています。コードを再送してください');
        }
        if (!preg_match('/^\d{6}$/', $code) || !password_verify($code, (string) $secret['otp'])) {
            $attempts = (int) ($secret['otpAttempts'] ?? 0) + 1;
            if ($attempts >= self::OTP_MAX_ATTEMPTS) {
                $this->clearLoginCode((string) $row['secretId']);
                $this->recordAccessEvent('login_ng', trim($userId), (string) $row['secretId'], $ip);
                throw new ApiException(429, '確認コードの入力失敗が続いたため無効化しました。コードを再送してください');
            }
            $this->pdo->prepare('UPDATE user_secret_list SET otpAttempts = ? WHERE secretId = ?')
                ->execute([$attempts, $row['secretId']]);
            $this->recordAccessEvent('login_ng', trim($userId), (string) $row['secretId'], $ip);
            throw new ApiException(401, '確認コードが正しくありません');
        }

        $this->clearLoginCode((string) $row['secretId']);
        $this->pdo->prepare('UPDATE user_list SET lastLoginAt = ? WHERE secretId = ?')
            ->execute([time(), $row['secretId']]);
        // ログイン完了（パスワード＋6桁コード確認成功）を時刻＋実IP＋表示ID＋内部IDで残す
        // （fail-open。無期限保持。第1段階のパスワード確認だけでは記録しない）
        $this->recordAccessEvent('login', trim($userId), (string) $row['secretId'], $ip);
        // テンプレート同様、ログイン検知のお知らせを送る（失敗してもログインは止めない）
        if (!empty($row['mailAddress'])) {
            try {
                Mailer::send(
                    (string) $row['mailAddress'],
                    '【Kei Drive】ログイン検知のお知らせ',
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
                '【Kei Drive】パスワード再設定コードのお知らせ',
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
                '【Kei Drive】パスワード変更のお知らせ',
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
    private function verifyPassword(string $userId, string $password, string $ip, bool $allowDisabled = false): array
    {
        $attemptKey = hash('sha256', $ip . '|' . strtolower(trim($userId)));
        $stmt = $this->pdo->prepare('SELECT failedCount, lockedUntil FROM auth_attempt_list WHERE attemptKey = ?');
        $stmt->execute([$attemptKey]);
        $attempt = $stmt->fetch();
        if ($attempt && (int) $attempt['lockedUntil'] > time()) {
            // ロック中の試行も残す（既存IDなら対象の secretId を補完する）
            $this->recordAccessEvent('login_ng', trim($userId), null, $ip);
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
            // パスワード失敗（存在しないIDへの試行は secretId NULL のまま残る）
            $this->recordAccessEvent(
                'login_ng',
                trim($userId),
                $row ? (string) $row['secretId'] : null,
                $ip
            );
            throw new ApiException(401, 'ログインIDまたはパスワードが正しくありません');
        }

        // 無効化されたアカウントは、パスワードが合っていてもログインさせない
        // （アカウント削除だけは無効化中でも本人確認を通す）
        if (!$allowDisabled && ($row['status'] ?? '') === 'disabled') {
            $this->recordAccessEvent('login_ng', trim($userId), (string) $row['secretId'], $ip);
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
                '【Kei Drive】ログイン用確認コードのお知らせ',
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
        // 既存アカウントの招待コード後付けもここで拾う（自分のコードだけ返す）
        $inviteCode = $this->ensureInviteCode($secretId);
        $stmt = $this->pdo->prepare(
            'SELECT u.userId, u.createdAt, u.role, u.inviteCode, p.name AS playerName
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
            'inviteCode' => $inviteCode,
        ];
    }

    // ---------- プレイヤーデータ同期 ----------

    /**
     * サーバー側を正とする現在状態（設定・実績・進捗）。
     * 実績は DB の列と台帳から組み立て、クライアント申告値は使わない。
     */
    public function getState(string $secretId): array
    {
        return $this->authoritativeState($secretId);
    }

    /**
     * 旧形式の同期（PUT /me/state）。設定部分だけを取り込み、
     * 実績（コイン・所有車種・完了数・クエスト・違反歴）は無視する。
     * localStorage を書き換えて送っても実績は変わらない。
     *
     * @param array<string,mixed> $state
     */
    public function putState(string $secretId, array $state, int $baseVersion): array
    {
        $settings = is_array($state['settings'] ?? null) ? $state['settings'] : [];
        return $this->putSettings($secretId, $settings);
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
        $state = $this->authoritativeState((string) $row['secretId'])['state'];
        $settings = $state['settings'];
        $counts = $state['violations']['counts'];
        $accidentKinds = $state['violations']['accidentKinds'];
        $accidents = 0;
        $violations = 0;
        foreach ($counts as $kind => $n) {
            if (in_array($kind, $accidentKinds, true)) {
                $accidents += $n;
            } else {
                $violations += $n;
            }
        }
        return [
            'userId' => $row['userId'],
            'playerName' => $settings['playerName'] !== '' ? $settings['playerName'] : ($row['playerName'] ?? ''),
            'createdAt' => (int) $row['createdAt'],
            'coins' => $state['delivery']['coins'],
            'jobsCompleted' => $state['delivery']['completed'],
            'totalEarned' => $state['delivery']['totalEarned'],
            'questProgress' => $state['delivery']['questProgress'],
            'violations' => $violations,
            'accidents' => $accidents,
            'carModel' => $settings['carModel'],
            'carColor' => $settings['carColor'],
            'carOptions' => $settings['carOptions'],
            'ownedCars' => $settings['ownedCars'],
            'plate' => $settings['plate'],
            'licenseNumber' => $settings['licenseNumber'],
            'firstPlayedOn' => $settings['firstPlayDate'],
            'prefecture' => $settings['prefecture'],
            'odometerKm' => $state['progress']['odometerKm'],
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
        $this->ensureEconomySchema();
        $where = $includeDisabled ? '' : "WHERE u.status IS NULL OR u.status <> 'disabled'";
        $stmt = $this->pdo->query(
            "SELECT u.userId, u.createdAt, u.lastLoginAt, u.status, u.role,
                    p.name AS playerName,
                    ps.coins, ps.jobsCompleted, ps.carModel, ps.odometerKm,
                    (SELECT COUNT(*) FROM jobs j WHERE j.secretId = u.secretId AND j.acceptedAt IS NOT NULL) AS jobsAccepted,
                    (SELECT COUNT(*) FROM jobs j WHERE j.secretId = u.secretId AND j.status = 'cancelled') AS jobsCancelled,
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
                'jobsAccepted' => (int) ($row['jobsAccepted'] ?? 0),
                'jobsCancelled' => (int) ($row['jobsCancelled'] ?? 0),
                'odometerKm' => $row['odometerKm'] === null ? null : (float) $row['odometerKm'],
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

    /**
     * ゲームサーバー経由（ADMIN_USERS の管理セッション認証済み）の無効化・有効化。
     * 呼び出し側で内部キーと管理セッションを確認済みであることが前提で、
     * ここでは操作者アカウントの実在と、自分自身・管理者の無効化禁止だけを見る。
     */
    public function internalSetUserDisabled(string $actorUserId, string $userId, bool $disabled): void
    {
        $actor = $this->userRowByUserId($actorUserId);
        if ($actor === null) {
            throw new ApiException(404, '操作者のアカウントが見つかりません');
        }
        $this->setUserDisabled((string) $actor['secretId'], $userId, $disabled);
    }

    /** @return array<string,mixed>|null 表示IDで引いた行（内部用。secretId は外へ出さない） */
    private function userRowByUserId(string $userId): ?array
    {
        $stmt = $this->pdo->prepare(
            'SELECT u.secretId, u.userId, u.createdAt, u.status, p.name AS playerName,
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

}

/** HTTP ステータスつきのエラー（入口で JSON に変換する） */
final class ApiException extends RuntimeException
{
    public function __construct(public int $status, string $message)
    {
        parent::__construct($message);
    }
}
