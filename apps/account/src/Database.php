<?php

declare(strict_types=1);

namespace Shutoko\Account;

use PDO;

/**
 * MySQL への接続（PDO、プリペアドステートメント必須）。
 *
 * 接続情報は環境変数から読む（実値をコードやリポジトリに書かない）。
 *   DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD
 * Docker Compose では .env（リポジトリ直下、git 管理外）から渡す。
 * 環境変数がない場合は env.php（env.example.php の形、git 管理外）の
 * MySQL_Host 等の定数を読む（テンプレートの env.php 方式）。
 */
final class Database
{
    private static bool $envLoaded = false;

    private static function loadEnvFile(): void
    {
        if (self::$envLoaded) {
            return;
        }
        self::$envLoaded = true;
        $file = dirname(__DIR__) . '/env.php';
        if (is_file($file)) {
            require_once $file;
        }
    }

    /** 環境変数 → env.php の定数 → 既定値、の順で設定値を取る */
    public static function config(string $envName, string $constName, string $default = ''): string
    {
        $value = getenv($envName);
        if ($value !== false && $value !== '') {
            return $value;
        }
        self::loadEnvFile();
        if (defined($constName)) {
            return (string) constant($constName);
        }
        return $default;
    }

    public static function isConfigured(): bool
    {
        return self::config('DB_HOST', 'MySQL_Host') !== ''
            && self::config('DB_NAME', 'MySQL_DBName') !== '';
    }

    public static function connect(): PDO
    {
        $host = self::config('DB_HOST', 'MySQL_Host', 'mysql');
        $port = self::config('DB_PORT', 'MySQL_Port', '3306');
        $name = self::config('DB_NAME', 'MySQL_DBName', 'shutoko');
        $user = self::config('DB_USER', 'MySQL_User', 'shutoko');
        $password = self::config('DB_PASSWORD', 'MySQL_Password');

        return new PDO(
            "mysql:host={$host};port={$port};dbname={$name};charset=utf8mb4",
            $user,
            $password,
            [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                // SQLインジェクション対策: エミュレーションを切り、本物のプリペアドを使う
                PDO::ATTR_EMULATE_PREPARES => false,
            ],
        );
    }
}
