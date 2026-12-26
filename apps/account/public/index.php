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
 *   POST /auth/register   {userId, password, mailAddress, playerName?, inviteCode?}（メール認証なし。招待コードで即時10万コイン。
 *                         成否とも access_event_log へ時刻＋実IP＋表示ID＋内部IDを無期限保管）
 *   POST /auth/login      {userId, password} → 登録メールへ6桁コード送信（まだ未ログイン。失敗は access_event_log へ login_ng）
 *   POST /auth/login/otp  {userId, password, code} → コードが合えばトークンを返す（完了は access_event_log へ login、失敗は login_ng）
 *   POST /auth/login/mail {userId, password, mailAddress} → メール未登録の既存アカウント用
 *   POST /auth/password/request {userId, mailAddress} → 再設定用6桁コード送信（存在は漏らさない）
 *   POST /auth/password/reset   {userId, mailAddress, code, newPassword}
 *   POST /auth/account-deletion/request {userId, password, mailAddress}
 *                         → 削除用6桁コードを登録メールへ送信（ログイン不要。
 *                         プレイ画面を開かなくても /account-deletion から使える）
 *   POST /auth/account-deletion {userId, password, mailAddress, code}
 *                         → アカウントと関連データを実際に削除
 *                         （アクセスログ access_event_log/access_sessions は保持）
 *   POST /auth/logout     Authorization: Bearer <token>
 *   GET  /me              Authorization: Bearer <token>
 *   GET  /me/invite       自分の招待コード・入力可否・使ってくれた人の一覧
 *   POST /me/invite/redeem {inviteCode} 登録から1ヶ月以内に招待コードを使う（即時10万コイン）
 *   GET  /me/chat/history ?limit=&beforeAt=&beforeId= チャット履歴（要ログイン。全期間を新しい順にページング。
 *                         randId/userId/userName/text/sentAt のみ返し、IP・secretId は返さない）
 *   POST /me/chat/report  {randId, reason, detail?} チャット通報（要ログイン。
 *                         REPORT_NOTIFICATION_EMAIL 宛てにメール送信。未設定は503）
 *   GET  /me/state        サーバー側を正とする現在状態（設定・実績・進捗）
 *   PUT  /me/state        旧形式。設定だけ取り込み、実績は無視する
 *   PUT  /me/settings     {settings} 設定（名前・ナンバー・車・装備等）だけ更新
 *   POST /me/coins/charge {kind, distanceM?, idempotencyKey} 料金（額はサーバー決定）
 *   POST /me/coins/driving {idempotencyKey} 運転コイン（1分に1回まで）
 *   POST /me/login-bonus  ログインボーナス（日本時間で1日1回500コイン。その日最初に開いたときに呼ぶ）
 *   POST /me/cars/purchase {model} 車両購入（残高・所有はサーバー判定）
 *   POST /me/violations   {kind, place, accident} 違反・事故の記録（追加のみ）
 *   POST /me/progress     {odometerKm, fuel, position} 走行距離・燃料・位置
 *   POST /me/jobs/offer   依頼の登録（基本報酬はサーバー計算）
 *   POST /me/jobs/{id}/accept|pickup|complete|cancel|auto  受注・集荷・完了・取消
 *   POST /internal/coins/adjust {userId, delta, reason, idempotencyKey}
 *                         ゲームサーバー専用（X-Internal-Key 必須）
 *   POST /internal/access/batch {records}
 *                         アクセス統計の記録（ゲームサーバー専用。接続ごとにIP・地域・
 *                         開始／生存確認／終了を access_sessions へ保管）
 *   POST /internal/access/summary {days?}
 *                         アクセス統計の集計（ゲームサーバー専用。/analysis が
 *                         管理画面の認証を通して中継する。公開APIは無い）
 *   POST /internal/chat/batch {messages}
 *                         チャット履歴の記録（ゲームサーバー専用。表示IDから内部ID secretId を解決して併記し、
 *                         行は消さず無期限保持。管理画面の表示は過去30日分）
 *   POST /internal/chat/list {limit?, beforeAt?, beforeId?, query?}
 *                         チャット履歴の取得（ゲームサーバー専用。/analysis が
 *                         管理画面の認証を通して中継する。IPを含むため管理用で、
 *                         プレイヤー向けは GET /me/chat/history）
 *   GET  /users/{userId}  公開プロフィール（ログイン不要。無効・不存在は 404）
 *   POST /internal/admin/users {includeDisabled?}
 *                         有効アカウント一覧（ゲームサーバー専用。/admin が
 *                         ADMIN_USERS の管理セッション認証を通して中継する）
 *   POST /internal/admin/users/status {actorUserId, userId, disabled}
 *                         無効化・有効化（ゲームサーバー専用。同上）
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
    require dirname(__DIR__) . '/src/EconomyTrait.php';
    require dirname(__DIR__) . '/src/AccessTrait.php';
    require dirname(__DIR__) . '/src/AccessLogTrait.php';
    require dirname(__DIR__) . '/src/ChatTrait.php';
    require dirname(__DIR__) . '/src/InviteTrait.php';
    require dirname(__DIR__) . '/src/ModerationTrait.php';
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
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Internal-Key');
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
    // Apache の設定によっては Authorization が $_SERVER に入らないため、
    // REDIRECT_ 付きや getallheaders() も見る（入らないと同期が全部 401 になる）
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if ($header === '' && function_exists('getallheaders')) {
        foreach (getallheaders() ?: [] as $name => $value) {
            if (strcasecmp($name, 'Authorization') === 0) {
                $header = $value;
                break;
            }
        }
    }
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
            (string) ($body['inviteCode'] ?? ''),
        );
        respond(201, ['ok' => true] + $result);
        return;
    }

    if ($method === 'POST' && $path === '/auth/login') {
        $body = jsonBody();
        $result = $service->login(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            $service->clientIp(), // 実IP（信頼できる経路の時だけ CF-Connecting-IP を採用。失敗ロックのキーも実IPになる）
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
            $service->clientIp(), // 実IP（信頼できる経路の時だけ CF-Connecting-IP を採用。失敗ロックのキーも実IPになる）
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
            $service->clientIp(), // 実IP（信頼できる経路の時だけ CF-Connecting-IP を採用。失敗ロックのキーも実IPになる）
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

    if ($method === 'POST' && $path === '/auth/account-deletion/request') {
        $body = jsonBody();
        $result = $service->requestAccountDeletion(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            (string) ($body['mailAddress'] ?? ''),
            $service->clientIp(),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }

    if ($method === 'POST' && $path === '/auth/account-deletion') {
        $body = jsonBody();
        $result = $service->deleteAccount(
            (string) ($body['userId'] ?? ''),
            (string) ($body['password'] ?? ''),
            (string) ($body['mailAddress'] ?? ''),
            (string) ($body['code'] ?? ''),
            $service->clientIp(),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }

    // ゲームサーバー専用（抜き打ちイベント報酬・管理画面のコイン増減）。
    // 共有秘密が未設定なら付与できない（クライアントからは呼べない）
    if ($method === 'POST' && $path === '/internal/coins/adjust') {
        $expected = Database::config('ACCOUNT_INTERNAL_KEY', 'Account_Internal_Key');
        $given = $_SERVER['HTTP_X_INTERNAL_KEY'] ?? '';
        if ($expected === '' || !hash_equals($expected, $given)) {
            throw new ApiException(403, '内部APIのキーが無効です');
        }
        $body = jsonBody();
        $result = $service->internalAdjust(
            (string) ($body['userId'] ?? ''),
            (int) ($body['delta'] ?? 0),
            (string) ($body['reason'] ?? 'internal'),
            (string) ($body['idempotencyKey'] ?? ''),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }

    // アクセス統計（ゲームサーバー専用）。記録も集計も内部キー必須で、
    // IPアドレスを含む生データ・集計を公開APIからは出さない
    if ($method === 'POST' && ($path === '/internal/access/batch' || $path === '/internal/access/summary')) {
        $expected = Database::config('ACCOUNT_INTERNAL_KEY', 'Account_Internal_Key');
        $given = $_SERVER['HTTP_X_INTERNAL_KEY'] ?? '';
        if ($expected === '' || !hash_equals($expected, $given)) {
            throw new ApiException(403, '内部APIのキーが無効です');
        }
        $body = jsonBody();
        if ($path === '/internal/access/batch') {
            $records = is_array($body['records'] ?? null) ? $body['records'] : [];
            $result = $service->recordAccess($records);
        } else {
            $result = $service->accessSummary((int) ($body['days'] ?? 30));
        }
        respond(200, ['ok' => true] + $result);
        return;
    }

    // チャット履歴（ゲームサーバー専用。記録も管理用取得も内部キー必須で、
    // IPを含む取得は公開APIからは出さない。プレイヤー向けは GET /me/chat/history）
    if ($method === 'POST' && ($path === '/internal/chat/batch' || $path === '/internal/chat/list')) {
        $expected = Database::config('ACCOUNT_INTERNAL_KEY', 'Account_Internal_Key');
        $given = $_SERVER['HTTP_X_INTERNAL_KEY'] ?? '';
        if ($expected === '' || !hash_equals($expected, $given)) {
            throw new ApiException(403, '内部APIのキーが無効です');
        }
        $body = jsonBody();
        if ($path === '/internal/chat/batch') {
            $result = $service->recordChat(is_array($body['messages'] ?? null) ? $body['messages'] : []);
        } else {
            $result = $service->chatHistory(
                (int) ($body['limit'] ?? 100),
                is_numeric($body['beforeAt'] ?? null) ? (int) $body['beforeAt'] : null,
                is_string($body['beforeId'] ?? null) ? $body['beforeId'] : '',
                is_string($body['query'] ?? null) ? $body['query'] : '',
            );
        }
        respond(200, ['ok' => true] + $result);
        return;
    }

    // 有効アカウント一覧・無効化（ゲームサーバー専用。管理画面 /admin は
    // ADMIN_USERS のアカウントだけが入れるため、その認証を通った中継だけを受ける。
    // role=admin でなくても ADMIN_USERS に載っていれば一覧を見られるようにするための経路で、
    // 内部キーが無い・合わない場合は一切返さない）
    if ($method === 'POST' && ($path === '/internal/admin/users' || $path === '/internal/admin/users/status')) {
        $expected = Database::config('ACCOUNT_INTERNAL_KEY', 'Account_Internal_Key');
        $given = $_SERVER['HTTP_X_INTERNAL_KEY'] ?? '';
        if ($expected === '' || !hash_equals($expected, $given)) {
            throw new ApiException(403, '内部APIのキーが無効です');
        }
        $body = jsonBody();
        if ($path === '/internal/admin/users') {
            respond(200, ['ok' => true, 'users' => $service->adminListUsers(!empty($body['includeDisabled']))]);
        } else {
            $service->internalSetUserDisabled(
                (string) ($body['actorUserId'] ?? ''),
                (string) ($body['userId'] ?? ''),
                !empty($body['disabled']),
            );
            respond(200, ['ok' => true]);
        }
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
    if ($method === 'GET' && $path === '/me/invite') {
        respond(200, ['ok' => true] + $service->inviteInfo($secretId));
        return;
    }
    if ($method === 'POST' && $path === '/me/invite/redeem') {
        $body = jsonBody();
        respond(200, ['ok' => true] + $service->redeemInvite($secretId, (string) ($body['inviteCode'] ?? '')));
        return;
    }
    if ($method === 'GET' && $path === '/me/chat/history') {
        // 全期間を新しい順にページング（IP・secretId は返さない）
        respond(200, ['ok' => true] + $service->publicChatHistory(
            is_numeric($_GET['limit'] ?? null) ? (int) $_GET['limit'] : 100,
            is_numeric($_GET['beforeAt'] ?? null) ? (int) $_GET['beforeAt'] : null,
            is_string($_GET['beforeId'] ?? null) ? mb_substr($_GET['beforeId'], 0, 64) : '',
        ));
        return;
    }
    if ($method === 'POST' && $path === '/me/chat/report') {
        $body = jsonBody();
        respond(201, ['ok' => true] + $service->reportChatMessage(
            $secretId,
            (string) ($body['randId'] ?? ''),
            (string) ($body['reason'] ?? ''),
            (string) ($body['detail'] ?? ''),
        ));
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

    if ($method === 'PUT' && $path === '/me/settings') {
        $body = jsonBody();
        $settings = $body['settings'] ?? null;
        if (!is_array($settings)) {
            throw new ApiException(400, 'settings が必要です');
        }
        respond(200, ['ok' => true] + $service->putSettings($secretId, $settings));
        return;
    }
    if ($method === 'POST' && $path === '/me/coins/charge') {
        $body = jsonBody();
        $result = $service->chargeCoins(
            $secretId,
            (string) ($body['kind'] ?? ''),
            (float) ($body['distanceM'] ?? 0),
            (string) ($body['idempotencyKey'] ?? ''),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }
    if ($method === 'POST' && $path === '/me/coins/driving') {
        $body = jsonBody();
        respond(200, ['ok' => true] + $service->drivingCoin($secretId, (string) ($body['idempotencyKey'] ?? '')));
        return;
    }
    if ($method === 'POST' && $path === '/me/login-bonus') {
        respond(200, ['ok' => true] + $service->claimLoginBonus($secretId));
        return;
    }
    if ($method === 'POST' && $path === '/me/cars/purchase') {
        $body = jsonBody();
        respond(200, ['ok' => true] + $service->purchaseCar($secretId, (string) ($body['model'] ?? '')));
        return;
    }
    if ($method === 'POST' && $path === '/me/violations') {
        $body = jsonBody();
        $result = $service->recordViolation(
            $secretId,
            (string) ($body['kind'] ?? ''),
            (string) ($body['place'] ?? ''),
            !empty($body['accident']),
        );
        respond(200, ['ok' => true] + $result);
        return;
    }
    if ($method === 'POST' && $path === '/me/progress') {
        respond(200, ['ok' => true] + $service->putProgress($secretId, jsonBody()));
        return;
    }
    if ($method === 'POST' && $path === '/me/jobs/offer') {
        respond(200, ['ok' => true] + $service->createJobOffer($secretId, jsonBody()));
        return;
    }
    if ($method === 'POST' && preg_match('#^/me/jobs/(\d+)/(accept|pickup|complete|cancel|auto)$#', $path, $m)) {
        $jobId = (int) $m[1];
        $body = jsonBody();
        $result = match ($m[2]) {
            'accept' => $service->acceptJob(
                $secretId, $jobId, (string) ($body['mode'] ?? ''),
                (int) ($body['targetSec'] ?? 0),
                (float) ($body['playerX'] ?? 0), (float) ($body['playerZ'] ?? 0),
            ),
            'pickup' => $service->pickupJob($secretId, $jobId),
            'auto' => $service->reportJobAuto($secretId, $jobId),
            'complete' => $service->completeJob($secretId, $jobId, !empty($body['autoUsed'])),
            default => $service->cancelJob($secretId, $jobId),
        };
        respond(200, ['ok' => true] + $result);
        return;
    }

    // 管理者向け（role=admin のアカウントだけ。ADMIN_USERS 経由は上の内部API中継を使う）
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
