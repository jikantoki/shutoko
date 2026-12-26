<?php

declare(strict_types=1);

namespace Shutoko\Account;

/**
 * アカウント削除とチャット通報（Google Play 必須機能、2026-12-26追加）。
 *
 * アカウント削除:
 * - プレイ画面を開かなくても使えるよう、ログイン不要の2段階APIにする。
 *   1) POST /auth/account-deletion/request {userId, password, mailAddress}
 *      パスワードと登録メールアドレスが合えば、登録メールへ6桁コードを送る。
 *   2) POST /auth/account-deletion {userId, password, mailAddress, code}
 *      パスワードとコードが合えば、アカウントと関連データを実際に削除する
 *      （無効化だけでは終わらせない）。
 * - 審査用アカウント（status='review'）とメール未登録の既存アカウントは
 *   コードを受け取れないため、パスワード確認だけで削除できる。
 * - 削除対象: user_list 本体と、FKカスケードで消える認証情報・メール・
 *   プロフィール・トークン・プレイヤー状態/設定・所有車・コイン台帳・
 *   仕事・違反・招待記録に加え、自分のチャット発言（chat_messages）と
 *   自分がした/自分への通報（chat_reports）、ログイン試行記録。
 * - 保持するもの: アクセスログ（access_event_log / access_sessions）。
 *   不正利用調査のための記録で、削除ページにもその旨を明示する。
 *   削除したこと自体も access_event_log へ account_delete として残す。
 *
 * チャット通報:
 * - POST /me/chat/report {randId, reason, detail?}（要ログイン）。
 *   対象は chat_messages の実在する発言だけ（本文はクライアント申告を
 *   使わずDBから取る）。自分の発言は通報できない。
 * - 通報内容は環境変数 REPORT_NOTIFICATION_EMAIL（env.php 定数
 *   Report_Notification_Email）の宛先へメール送信する。未設定・不正な
 *   場合は黙って成功にせず 503 を返し、通報も記録しない（再試行できる）。
 *   メール送信に失敗した場合も記録を取り消してエラーを返す。
 * - 同じ発言への重複通報は1人1回まで、通報は1時間に10件まで。
 */
trait ModerationTrait
{
    private bool $moderationSchemaReady = false;

    /** 通報理由（クライアントの選択肢と合わせる） */
    private const REPORT_REASONS = [
        'spam' => 'スパム・宣伝',
        'harassment' => '誹謗中傷・嫌がらせ',
        'sexual' => '性的・不適切な内容',
        'violence' => '暴力・脅迫',
        'personal_info' => '個人情報の公開',
        'other' => 'その他',
    ];
    private const REPORT_MAX_PER_HOUR = 10;

    /** 削除コード列と chat_reports を用意する（既存ボリュームでも追随できる形） */
    private function ensureModerationSchema(): void
    {
        if ($this->moderationSchemaReady) {
            return;
        }
        $this->moderationSchemaReady = true;
        $this->ensureChatSchema();
        $columns = [
            'deleteOtp' => 'TEXT NULL',
            'deleteOtpExpiresAt' => 'INT NULL',
            'deleteOtpAttempts' => 'INT NOT NULL DEFAULT 0',
            'deleteOtpSentAt' => 'INT NULL',
        ];
        foreach ($columns as $name => $definition) {
            $stmt = $this->pdo->prepare(
                'SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?'
            );
            $stmt->execute(['user_secret_list', $name]);
            if ((int) $stmt->fetchColumn() === 0) {
                try {
                    $this->pdo->exec("ALTER TABLE user_secret_list ADD COLUMN {$name} {$definition}");
                } catch (\Throwable $e) {
                    error_log("user_secret_list {$name} alter skipped: " . $e->getMessage());
                }
            }
        }
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS chat_reports (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                randId VARCHAR(64) NOT NULL,
                reporterSecretId VARCHAR(64) NOT NULL,
                reporterUserId VARCHAR(64) NOT NULL DEFAULT \'\',
                targetUserId VARCHAR(64) NOT NULL DEFAULT \'\',
                targetUserName VARCHAR(64) NOT NULL DEFAULT \'\',
                message VARCHAR(255) NOT NULL DEFAULT \'\',
                messageSentAt BIGINT NOT NULL DEFAULT 0,
                reason VARCHAR(32) NOT NULL,
                detail VARCHAR(500) NOT NULL DEFAULT \'\',
                createdAt INT NOT NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_chat_report (randId, reporterSecretId),
                KEY idx_chat_report_reporter (reporterSecretId, createdAt),
                KEY idx_chat_report_target (targetUserId, createdAt)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
    }

    // ---------- アカウント削除 ----------

    /**
     * 削除第1段階。パスワードと登録メールアドレスが合えば6桁コードを送る。
     * コード不要（審査用・メール未登録）の場合は otpRequired=false を返し、
     * クライアントはそのまま削除実行へ進める。
     *
     * @return array{otpRequired:bool, mailHint:?string, expiresInSec:int, resendAfterSec:int}
     */
    public function requestAccountDeletion(string $userId, string $password, string $mailAddress, string $ip): array
    {
        $this->ensureModerationSchema();
        $row = $this->verifyPassword($userId, $password, $ip, allowDisabled: true);
        $registeredMail = trim((string) ($row['mailAddress'] ?? ''));
        if ($registeredMail !== '' && strcasecmp($registeredMail, trim($mailAddress)) !== 0) {
            throw new ApiException(401, 'ログインID・パスワード・登録メールアドレスの組み合わせが正しくありません');
        }
        if (($row['status'] ?? '') === 'review' || $registeredMail === '') {
            return [
                'otpRequired' => false,
                'mailHint' => $registeredMail === '' ? null : self::maskMailAddress($registeredMail),
                'expiresInSec' => 0,
                'resendAfterSec' => 0,
            ];
        }
        $stmt = $this->pdo->prepare('SELECT deleteOtpSentAt FROM user_secret_list WHERE secretId = ?');
        $stmt->execute([$row['secretId']]);
        $sentAt = (int) ($stmt->fetchColumn() ?: 0);
        $wait = $sentAt + self::OTP_RESEND_SECONDS - time();
        if ($wait > 0) {
            throw new ApiException(429, "確認コードは送信済みです。{$wait}秒待ってから再送してください");
        }
        $code = sprintf('%06d', random_int(0, 999999));
        $now = time();
        $this->pdo->prepare(
            'UPDATE user_secret_list SET deleteOtp = ?, deleteOtpExpiresAt = ?, deleteOtpAttempts = 0, deleteOtpSentAt = ?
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
                $registeredMail,
                '【Kei Drive】アカウント削除用確認コードのお知らせ',
                '<p>アカウント削除用の確認コードはこちらです。</p>'
                . "<h1>{$formatted}</h1>"
                . '<p>このコードは10分間・1回のみ有効です。コードを入力して削除を実行すると、'
                . 'アカウントと関連データ（コイン・所有車・履歴・チャット発言等）は元に戻せません。</p>'
                . '<p>もし身に覚えがない場合は、このメールを無視し、パスワードを変更してください。</p>'
            );
        } catch (ApiException $e) {
            $this->clearDeleteCode((string) $row['secretId']);
            throw $e;
        }
        return [
            'otpRequired' => true,
            'mailHint' => self::maskMailAddress($registeredMail),
            'expiresInSec' => self::OTP_TTL_SECONDS,
            'resendAfterSec' => self::OTP_RESEND_SECONDS,
        ];
    }

    /**
     * 削除実行。パスワード（と必要な場合は6桁コード）が合えば、
     * アカウントと関連データをトランザクションで実際に削除する。
     * アクセスログ（access_event_log / access_sessions）は保持する。
     *
     * @return array{deleted:bool, userId:string, counts:array<string,int>}
     */
    public function deleteAccount(string $userId, string $password, string $mailAddress, string $code, string $ip): array
    {
        $this->ensureModerationSchema();
        $this->ensureEconomySchema();
        $row = $this->verifyPassword($userId, $password, $ip, allowDisabled: true);
        $secretId = (string) $row['secretId'];
        $registeredMail = trim((string) ($row['mailAddress'] ?? ''));
        if ($registeredMail !== '' && strcasecmp($registeredMail, trim($mailAddress)) !== 0) {
            throw new ApiException(401, 'ログインID・パスワード・登録メールアドレスの組み合わせが正しくありません');
        }
        $needsCode = ($row['status'] ?? '') !== 'review' && $registeredMail !== '';
        if ($needsCode) {
            $stmt = $this->pdo->prepare(
                'SELECT deleteOtp, deleteOtpExpiresAt, deleteOtpAttempts FROM user_secret_list WHERE secretId = ?'
            );
            $stmt->execute([$secretId]);
            $secret = $stmt->fetch() ?: [];
            if (empty($secret['deleteOtp']) || (int) ($secret['deleteOtpExpiresAt'] ?? 0) < time()) {
                $this->clearDeleteCode($secretId);
                throw new ApiException(401, '確認コードの有効期限が切れています。コードを再送してください');
            }
            $code = preg_replace('/\D/', '', $code) ?? '';
            if (!preg_match('/^\d{6}$/', $code) || !password_verify($code, (string) $secret['deleteOtp'])) {
                $attempts = (int) ($secret['deleteOtpAttempts'] ?? 0) + 1;
                if ($attempts >= self::OTP_MAX_ATTEMPTS) {
                    $this->clearDeleteCode($secretId);
                    throw new ApiException(429, '確認コードの入力失敗が続いたため無効化しました。コードを再送してください');
                }
                $this->pdo->prepare('UPDATE user_secret_list SET deleteOtpAttempts = ? WHERE secretId = ?')
                    ->execute([$attempts, $secretId]);
                throw new ApiException(401, '確認コードが正しくありません');
            }
        }

        $counts = [];
        $this->pdo->beginTransaction();
        try {
            // FKの無い関連行を先に消す（自分の発言と、自分がした/自分への通報）
            $stmt = $this->pdo->prepare('DELETE FROM chat_messages WHERE secretId = ? OR userId = ?');
            $stmt->execute([$secretId, trim($userId)]);
            $counts['chat_messages'] = $stmt->rowCount();
            $stmt = $this->pdo->prepare(
                'DELETE FROM chat_reports WHERE reporterSecretId = ? OR targetUserId = ?'
            );
            $stmt->execute([$secretId, trim($userId)]);
            $counts['chat_reports'] = $stmt->rowCount();
            $attemptKey = hash('sha256', $ip . '|' . strtolower(trim($userId)));
            $stmt = $this->pdo->prepare('DELETE FROM auth_attempt_list WHERE attemptKey = ?');
            $stmt->execute([$attemptKey]);
            $counts['auth_attempt_list'] = $stmt->rowCount();
            // 本体を消すと、認証情報・メール・プロフィール・トークン・
            // プレイヤーデータ・招待記録はFKカスケードで一緒に消える
            $stmt = $this->pdo->prepare('DELETE FROM user_list WHERE secretId = ?');
            $stmt->execute([$secretId]);
            $counts['user_list'] = $stmt->rowCount();
            if ($counts['user_list'] !== 1) {
                throw new ApiException(404, 'アカウントが見つかりません');
            }
            $this->pdo->commit();
        } catch (\Throwable $e) {
            $this->pdo->rollBack();
            throw $e;
        }

        // 削除した事実はアクセスログへ残す（保持方針は削除ページに明示）
        $this->recordAccessEvent('account_delete', trim($userId), $secretId, $ip);
        if ($registeredMail !== '') {
            try {
                Mailer::send(
                    $registeredMail,
                    '【Kei Drive】アカウント削除完了のお知らせ',
                    '<p>Kei Driveのアカウントと関連データの削除が完了しました。</p>'
                    . '<p>不正利用調査のためのアクセスログ（登録・ログイン等の記録）は、'
                    . '運営方針により保持されます。</p>'
                    . '<p>ご利用ありがとうございました。</p>'
                );
            } catch (\Throwable $e) {
                error_log('account deletion notice mail failed: ' . $e->getMessage());
            }
        }
        return ['deleted' => true, 'userId' => trim($userId), 'counts' => $counts];
    }

    private function clearDeleteCode(string $secretId): void
    {
        $this->pdo->prepare(
            'UPDATE user_secret_list SET deleteOtp = NULL, deleteOtpExpiresAt = NULL, deleteOtpAttempts = 0, deleteOtpSentAt = NULL
             WHERE secretId = ?'
        )->execute([$secretId]);
    }

    // ---------- チャット通報 ----------

    /**
     * チャット発言を通報する（要ログイン。呼び出し側でトークン確認済み）。
     * 対象の本文・投稿者はDBから取り、通報内容を
     * REPORT_NOTIFICATION_EMAIL 宛てにメール送信する。
     *
     * @return array{reported:bool, reportId:int}
     */
    public function reportChatMessage(string $reporterSecretId, string $randId, string $reason, string $detail): array
    {
        $this->ensureModerationSchema();
        $notifyTo = trim(Database::config('REPORT_NOTIFICATION_EMAIL', 'Report_Notification_Email'));
        if ($notifyTo === '' || !filter_var($notifyTo, FILTER_VALIDATE_EMAIL)) {
            error_log('chat report rejected: REPORT_NOTIFICATION_EMAIL is not configured');
            throw new ApiException(503, '通報の受付先が設定されていません。管理者に連絡してください');
        }
        if (!isset(self::REPORT_REASONS[$reason])) {
            throw new ApiException(400, '通報理由を選んでください');
        }
        $detail = mb_substr(trim($detail), 0, 500);
        $randId = mb_substr(trim($randId), 0, 64);
        $stmt = $this->pdo->prepare(
            'SELECT randId, userId, userName, message, sentAt, secretId FROM chat_messages WHERE randId = ?'
        );
        $stmt->execute([$randId]);
        $message = $stmt->fetch();
        if (!$message) {
            throw new ApiException(404, '通報対象のチャットが見つかりません');
        }
        $reporter = $this->publicUser($reporterSecretId);
        if ((string) ($message['secretId'] ?? '') === $reporterSecretId
            || (string) $message['userId'] === (string) $reporter['userId']) {
            throw new ApiException(400, '自分の発言は通報できません');
        }
        $now = time();
        $stmt = $this->pdo->prepare(
            'SELECT COUNT(*) FROM chat_reports WHERE reporterSecretId = ? AND createdAt >= ?'
        );
        $stmt->execute([$reporterSecretId, $now - 3600]);
        if ((int) $stmt->fetchColumn() >= self::REPORT_MAX_PER_HOUR) {
            throw new ApiException(429, '通報が続いたため、しばらく待ってから試してください');
        }
        try {
            $this->pdo->prepare(
                'INSERT INTO chat_reports
                    (randId, reporterSecretId, reporterUserId, targetUserId, targetUserName,
                     message, messageSentAt, reason, detail, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $randId,
                $reporterSecretId,
                (string) $reporter['userId'],
                (string) $message['userId'],
                (string) $message['userName'],
                (string) $message['message'],
                (int) $message['sentAt'],
                $reason,
                $detail,
                $now,
            ]);
        } catch (\PDOException $e) {
            if ((string) $e->getCode() === '23000') {
                throw new ApiException(409, 'この発言は既に通報済みです');
            }
            throw $e;
        }
        $reportId = (int) $this->pdo->lastInsertId();
        $esc = static fn (string $v): string => htmlspecialchars($v, ENT_QUOTES, 'UTF-8');
        $sentAtText = date('Y-m-d H:i:s', intdiv((int) $message['sentAt'], 1000));
        try {
            Mailer::send(
                $notifyTo,
                '【Kei Drive】チャット通報 #' . $reportId,
                '<p>Kei Driveのチャット通報を受け付けました。</p>'
                . '<ul>'
                . '<li>通報ID: ' . $reportId . '</li>'
                . '<li>理由: ' . $esc(self::REPORT_REASONS[$reason]) . '</li>'
                . '<li>対象の投稿者: ' . $esc((string) $message['userName'])
                . '（@' . $esc((string) $message['userId']) . '）</li>'
                . '<li>対象の発言: ' . $esc((string) $message['message']) . '</li>'
                . '<li>発言日時: ' . $esc($sentAtText) . '</li>'
                . '<li>発言ID: ' . $esc($randId) . '</li>'
                . '<li>通報者: @' . $esc((string) $reporter['userId']) . '</li>'
                . ($detail !== '' ? '<li>詳細: ' . $esc($detail) . '</li>' : '')
                . '</ul>'
            );
        } catch (\Throwable $e) {
            // 通知できなかった通報は記録も取り消し、再試行できるようにする
            $this->pdo->prepare('DELETE FROM chat_reports WHERE id = ?')->execute([$reportId]);
            error_log('chat report mail failed: ' . $e->getMessage());
            throw new ApiException(503, '通報を送信できませんでした。しばらく待ってから試してください');
        }
        return ['reported' => true, 'reportId' => $reportId];
    }
}
