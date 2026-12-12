<?php

declare(strict_types=1);

/**
 * オンラインアカウント API の入口（準備構造）。
 *
 * 本実装（登録・ログイン・データ同期・ランキング）はまだ行っていない。
 * 現時点では疎通確認用の /health だけを返す:
 *   GET /health -> { "ok": true, "service": "account", "db": "ok" | "unconfigured" | "error" }
 *
 * 将来の想定エンドポイント（README「オンラインアカウント（準備）」参照）:
 *   POST /auth/register, POST /auth/login, POST /auth/logout, GET /me
 *   GET/PUT /me/state（コイン・購入済み車種・クエスト進捗など）
 *   GET /ranking（オンラインアカウント実装後に追加）
 */

require dirname(__DIR__) . '/vendor/autoload.php';

use Shutoko\Account\Database;

header('Content-Type: application/json; charset=utf-8');

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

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
    echo json_encode([
        'ok' => $db !== 'error',
        'service' => 'account',
        'status' => 'preparation (auth not implemented yet)',
        'db' => $db,
    ], JSON_UNESCAPED_UNICODE);
    return;
}

http_response_code(501);
echo json_encode([
    'ok' => false,
    'error' => 'not implemented yet (online account is under preparation)',
], JSON_UNESCAPED_UNICODE);
