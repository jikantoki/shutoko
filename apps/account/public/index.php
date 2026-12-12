<?php

declare(strict_types=1);

/**
 * オンラインアカウント API の入口。
 *
 * テンプレート（nuxt4-capacitor-template-2026）の php/ 配下の
 * createAccount.php / loginAccount.php / logoutAccount.php 等の役割を、
 * 1つの入口のルーティングにまとめたもの。
 *
 *   GET  /health          疎通確認
 *   POST /auth/register   {userId, password, mailAddress, playerName?, adminKey?}（メール認証なし）
 *   POST /auth/login      {userId, password} → 登録メールへ6桁コード送信（まだ未ログイン）
 *   POST /auth/login/otp  {userId, password, code} → コードが合えばトークンを返す
 *   POST /auth/login/mail {userId, password, mailAddress} → メール未登録の既存アカウント用
 *   POST /auth/password/request {userId, mailAddress} → 再設定用6桁コード送信（存在は漏らさない）
 *   POST /auth/password/reset   {userId, mailAddress, code, newPassword}
 *   POST /auth/logout     Authorization: Bearer <token>
 *   GET  /me              Authorization: Bearer <token>
 *   GET  /me/state        同期スナップショットの取得
 *   PUT  /me/state        {state, version} 同期スナップショットの保存
 *   GET  /users/{userId}  公開プロフィール（ログイン不要。無効・不存在は 404）
 *   GET  /admin/users     有効アカウント一覧（role=admin のみ。?includeDisabled=1 で無効も）
 *   POST /admin/users/{userId}/status  {disabled} 無効化・有効化（role=admin のみ）
 *
 * 認証はアクセストークン（Bearer）。トークンは DB に SHA-256 ハッシュで保存し、
 * 有効期限つき。ランキングはオンラインアカウント実装後の予定で、ここには無い。
 */

$autoload = dirname(__DIR__) . '/vendor/autoload.php';
if (is_file($autoload)) {
    require $autoload;
} else {
    // composer install 前でも動くよう、src/ を直接読む
    require dirname(__DIR__) . '/src/Database.php';
    require dirname(__DIR__) . '/src/Mailer.php';
    require dirname(__DIR__) . '/src/AccountService.php';
}

use Shutoko\Account\AccountService;
use Shutoko\Account\ApiException;
use Shutoko\Account\Database;

// CORS: ゲーム本体とは別オリジン（ポート違い等）から呼ばれるため。
// 認証は Bearer トークンで Cookie を使わないので、許可オリジンは
// ACCOUNT_CORS_ORIGIN（既定 *）でよい。絞りたい場合は環境変数で指定する。
$origin = getenv('ACCOUNT_CORS_ORIGIN') ?: '*';
header('Access-Control-Allow-Origin: ' . $origin);
header('Access-Control-Allow-Headers: Content-Type, Authorization');
header('Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code(204);
    return;
}

function respond(int $status, array $body): void
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
}

/** @return array<string,mixed> */
function jsonBody(): array
{
    $raw = file_get_contents('php://input') ?: '';
    if (strlen($raw) > 1024 * 1024) {
        throw new ApiException(413, 'リクエストが大きすぎます');
    }
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function bearerToken(): string
{
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    return preg_match('/^Bearer\s+(.+)$/i', $header, $m) ? trim($m[1]) : '';
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = rtrim(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/', '/') ?: '/';
// ゲームサーバー経由では接頭辞は外れるが、外部の逆プロキシがそのまま渡した場合にも備える
if ($path === '/account-api' || str_starts_with($path, '/account-api/')) {
    $path = substr($path, strlen('/account-api')) ?: '/';
}

try {
    if ($path === '/health' || $path === '/') {
        $db = 'unconfigured';
        if (Database::isConfigured()) {
            try {
                Database::connect()->query('SELECT 1');
                $db = 'ok';
            } catch (Throwable) {
                $db = 'error';
            }
        }
        respond($db === 'error' ? 503 : 200, [
            'ok' => $db !== 'error',
            'service' => 'account',
            'db' => $db,
        ]);
        return;
    }

    if (!Database::isConfigured()) {
        throw new ApiException(503, 'アカウントサーバーが設定されていません');
    }
    $service = new AccountService(Database::connect());

    if ($method === 'POST' && $path === '/auth/register') {
        $body = jsonBody();
        $result = $service->register(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            (string) ($body['mailAddress'] ?? ''),
            (string) ($body['playerName'] ?? ''),
            (string) ($body['adminKey'] ?? ''),
        );
        respond(201, ['ok' => true] + $result);
        return;
    }

    if ($method === 'POST' && $path === '/auth/login') {
        $body = jsonBody();
        $result = $service->login(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            (string) ($_SERVER['REMOTE_ADDR'] ?? ''),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }

    if ($method === 'POST' && $path === '/auth/login/otp') {
        $body = jsonBody();
        $result = $service->verifyLoginCode(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            (string) ($body['code'] ?? ''),
            (string) ($_SERVER['REMOTE_ADDR'] ?? ''),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }

    if ($method === 'POST' && $path === '/auth/login/mail') {
        $body = jsonBody();
        $result = $service->registerMailForLogin(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            (string) ($body['mailAddress'] ?? ''),
            (string) ($_SERVER['REMOTE_ADDR'] ?? ''),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }

    if ($method === 'POST' && $path === '/auth/password/request') {
        $body = jsonBody();
        $service->requestPasswordReset(
            (string) ($body['userId'] ?? ''),
            (string) ($body['mailAddress'] ?? ''),
        );
        respond(200, ['ok' => true]);
        return;
    }

    if ($method === 'POST' && $path === '/auth/password/reset') {
        $body = jsonBody();
        $service->resetPassword(
            (string) ($body['userId'] ?? ''),
            (string) ($body['mailAddress'] ?? ''),
            (string) ($body['code'] ?? ''),
            (string) ($body['newPassword'] ?? ''),
        );
        respond(200, ['ok' => true]);
        return;
    }

    // 公開プロフィール（/user/{userId} ページ用。ログイン不要）
    if ($method === 'GET' && preg_match('#^/users/([A-Za-z0-9_.-]{3,64})$#', $path, $m)) {
        $profile = $service->publicProfile(urldecode($m[1]));
        if ($profile === null) {
            throw new ApiException(404, 'ユーザーが見つかりません');
        }
        respond(200, ['ok' => true, 'profile' => $profile]);
        return;
    }

    // ここから先は要ログイン
    $token = bearerToken();
    $user = $service->userForToken($token);
    if ($user === null) {
        throw new ApiException(401, 'ログインが必要です');
    }
    $secretId = (string) $user['secretId'];
    unset($user['secretId']);

    if ($method === 'POST' && $path === '/auth/logout') {
        $service->logout($token);
        respond(200, ['ok' => true]);
        return;
    }
    if ($method === 'GET' && $path === '/me') {
        respond(200, ['ok' => true, 'user' => $user]);
        return;
    }
    if ($method === 'GET' && $path === '/me/state') {
        respond(200, ['ok' => true] + $service->getState($secretId));
        return;
    }
    if ($method === 'PUT' && $path === '/me/state') {
        $body = jsonBody();
        $state = $body['state'] ?? null;
        if (!is_array($state)) {
            throw new ApiException(400, 'state が必要です');
        }
        $result = $service->putState($secretId, $state, (int) ($body['version'] ?? 0));
        respond(200, ['ok' => true] + $result);
        return;
    }

    // 管理者向け（role=admin のアカウントだけ。ゲームサーバーの仮パスワードとは別）
    if ($method === 'GET' && $path === '/admin/users') {
        if (empty($user['isAdmin'])) {
            throw new ApiException(403, '管理者アカウントでログインしてください');
        }
        $includeDisabled = ($_GET['includeDisabled'] ?? '') === '1';
        respond(200, ['ok' => true, 'users' => $service->adminListUsers($includeDisabled)]);
        return;
    }
    if ($method === 'POST' && preg_match('#^/admin/users/([A-Za-z0-9_.-]{3,64})/status$#', $path, $m)) {
        if (empty($user['isAdmin'])) {
            throw new ApiException(403, '管理者アカウントでログインしてください');
        }
        $body = jsonBody();
        $service->setUserDisabled($secretId, urldecode($m[1]), !empty($body['disabled']));
        respond(200, ['ok' => true]);
        return;
    }

    throw new ApiException(404, 'not found');
} catch (ApiException $e) {
    respond($e->status, ['ok' => false, 'error' => $e->getMessage()]);
} catch (Throwable $e) {
    error_log('account api error: ' . $e->getMessage());
    respond(500, ['ok' => false, 'error' => 'サーバーエラーが発生しました']);
}
