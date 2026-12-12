<?php

declare(strict_types=1);

namespace Shutoko\Account;

use PHPMailer\PHPMailer\PHPMailer;

/**
 * メール送信（ログイン用6桁コードとログイン検知のお知らせ）。
 *
 * テンプレート（nuxt4-capacitor-template-2026）の php/functions/mailFunctions.php
 * と同じく PHPMailer（composer）で SMTP 送信し、設定は env.php の定数
 * （SMTP_Server / SMTP_Username / SMTP_Password / SMTP_Port /
 *   SMTP_Mailaddress / SMTP_Name）か環境変数
 * （SMTP_HOST / SMTP_USERNAME / SMTP_PASSWORD / SMTP_PORT /
 *   SMTP_FROM_ADDRESS / SMTP_FROM_NAME）から読む。実値はリポジトリに書かない。
 *
 * SMTP が未設定の場合は送信せず例外にする（ログインコードを黙って
 * ログへ出すと本番で漏れるため）。開発時にコードをログで確認したい場合は
 * 環境変数 ACCOUNT_MAIL_MODE=log を明示的に設定する
 * （コードがサーバーログ＝docker compose logs account に出る）。
 */
final class Mailer
{
    public static function send(string $to, string $subject, string $htmlBody): void
    {
        if (Database::config('ACCOUNT_MAIL_MODE', 'Account_Mail_Mode') === 'log') {
            error_log("[account mail:log] to={$to} subject={$subject} body=" . strip_tags($htmlBody));
            return;
        }
        $host = Database::config('SMTP_HOST', 'SMTP_Server');
        $username = Database::config('SMTP_USERNAME', 'SMTP_Username');
        $password = Database::config('SMTP_PASSWORD', 'SMTP_Password');
        $from = Database::config('SMTP_FROM_ADDRESS', 'SMTP_Mailaddress', $username);
        if ($host === '' || $username === '' || $password === '' || $from === '') {
            throw new ApiException(
                503,
                'メール送信（SMTP）が設定されていません。管理者に連絡してください'
            );
        }
        if (!class_exists(PHPMailer::class)) {
            throw new ApiException(503, 'メール送信ライブラリ（PHPMailer）が入っていません');
        }
        $mail = new PHPMailer(true);
        $mail->CharSet = 'utf-8';
        $mail->isSMTP();
        $mail->SMTPAuth = true;
        $mail->Host = $host;
        $mail->Username = $username;
        $mail->Password = $password;
        $mail->Port = (int) Database::config('SMTP_PORT', 'SMTP_Port', '587');
        // 465 は暗黙TLS、それ以外（587等）は STARTTLS（テンプレートは587前提）
        $secure = Database::config('SMTP_SECURE', 'SMTP_Secure');
        $mail->SMTPSecure = $secure !== ''
            ? $secure
            : ($mail->Port === 465 ? PHPMailer::ENCRYPTION_SMTPS : PHPMailer::ENCRYPTION_STARTTLS);
        $mail->setFrom($from, Database::config('SMTP_FROM_NAME', 'SMTP_Name', 'Shutoko Drive'));
        $mail->isHTML(true);
        $mail->addAddress($to);
        $mail->Subject = $subject;
        $mail->Body = $htmlBody;
        $mail->AltBody = trim(strip_tags(str_replace(['<br>', '</p>', '</h1>'], "\n", $htmlBody)));
        try {
            $mail->send();
        } catch (\Throwable $e) {
            error_log('account mail send failed: ' . $e->getMessage());
            throw new ApiException(503, '確認コードのメールを送信できませんでした。しばらく待ってから試してください');
        }
    }
}
