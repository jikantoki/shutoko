<?php

declare(strict_types=1);

namespace Shutoko\Account;

use PDO;

/**
 * MySQL への接続（PDO）。
 *
 * 接続情報は環境変数から読む（実値をコードやリポジトリに書かない）。
 *   DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD
 * Docker Compose では .env（リポジトリ直下、git 管理外）から渡す。
 */
final class Database
{
    public static function isConfigured(): bool
    {
        return (getenv('DB_HOST') ?: '') !== '' && (getenv('DB_NAME') ?: '') !== '';
    }

    public static function connect(): PDO
    {
        $host = getenv('DB_HOST') ?: 'mysql';
        $port = getenv('DB_PORT') ?: '3306';
        $name = getenv('DB_NAME') ?: 'shutoko';
        $user = getenv('DB_USER') ?: 'shutoko';
        $password = getenv('DB_PASSWORD') ?: '';

        return new PDO(
            "mysql:host={$host};port={$port};dbname={$name};charset=utf8mb4",
            $user,
            $password,
            [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ],
        );
    }
}
