<?php

declare(strict_types=1);

namespace Shutoko\Account;

/**
 * 登録・ログインイベントの時刻＋実IP＋表示ID（userId）＋内部ID（secretId）の保管。
 *
 * access_event_log に1イベント1行で残す。行は消さず無期限に保持する
 * （保持期間による削除はしない。画面・APIへの公開もしない）。
 * イベント種別: register（登録成功）/ register_ng（登録失敗）/
 * login（ログイン完了＝6桁コード確認成功）/ login_ng（パスワード失敗・
 * 無効アカウント・ロック中・6桁コード失敗）。
 * 失敗イベントの userId / secretId は「試行の対象アカウント」であって、
 * 本人が操作した証明ではない（eventType で区別する）。
 *
 * 実IPの判定（共通ベース accessLog.php と同じ考え方）:
 * Cloudflare プロキシ／Tunnel 経由では REMOTE_ADDR がエッジIPや
 * 127.0.0.1（cloudflared）になるため、実IPは CF-Connecting-IP で受け取る。
 * ただしこのヘッダーは誰でも偽装して送れるので、接続元（REMOTE_ADDR）が
 * Cloudflare のIPレンジ、またはループバック／プライベートアドレス
 * （Tunnel・LAN内リバースプロキシ）の時だけ信頼する。それ以外
 * （直接オリジンに来たリクエスト）では REMOTE_ADDR を正とする。
 *
 * 記録は fail-open: ログ保存に失敗しても本処理（登録・ログイン）は
 * 止めない。失敗は error_log に残す。
 */
trait AccessLogTrait
{
    private bool $accessLogSchemaReady = false;

    /** access_event_log を用意する（既存ボリュームでも起動だけで追随できる形） */
    private function ensureAccessLogSchema(): void
    {
        if ($this->accessLogSchemaReady) {
            return;
        }
        $this->accessLogSchemaReady = true;
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS access_event_log (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                eventType VARCHAR(32) NOT NULL,
                userId VARCHAR(64) NULL,
                secretId VARCHAR(64) NULL,
                ipAddress VARCHAR(45) NOT NULL DEFAULT \'\',
                ipSource VARCHAR(16) NOT NULL DEFAULT \'remote\',
                userAgent VARCHAR(255) NOT NULL DEFAULT \'\',
                createdAt BIGINT NOT NULL,
                PRIMARY KEY (id),
                KEY idx_access_event_created (createdAt),
                KEY idx_access_event_user_created (userId, createdAt),
                KEY idx_access_event_secret_created (secretId, createdAt),
                KEY idx_access_event_ip_created (ipAddress, createdAt)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
    }

    /**
     * 実クライアントIP（ログイン失敗ロックのキー等にも使う）。
     * 判定の詳細は冒頭コメント参照。
     */
    public function clientIp(): string
    {
        return self::accessLogClientIp()[0];
    }

    /**
     * 実クライアントIPと、その取得元を返す。
     *
     * @return array{0:string,1:string} [IPアドレス, 'cf'|'remote']
     */
    private static function accessLogClientIp(): array
    {
        $remote = $_SERVER['REMOTE_ADDR'] ?? '';
        $cf = $_SERVER['HTTP_CF_CONNECTING_IP'] ?? '';
        if (
            is_string($cf) && $cf !== ''
            && filter_var($cf, FILTER_VALIDATE_IP) !== false
            && self::accessLogRemoteIsTrustedProxy(is_string($remote) ? $remote : '')
        ) {
            return [$cf, 'cf'];
        }
        return [is_string($remote) && $remote !== '' ? $remote : 'unknown', 'remote'];
    }

    /** 接続元が「CF-Connecting-IPを信頼してよい経路」か */
    private static function accessLogRemoteIsTrustedProxy(string $remoteAddr): bool
    {
        if ($remoteAddr === '') {
            return false;
        }
        // Tunnel（cloudflared）・LAN内プロキシ経由
        $private = [
            '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
            '100.64.0.0/10', '::1/128', 'fc00::/7', 'fe80::/10',
        ];
        foreach (array_merge($private, self::accessLogCloudflareRanges()) as $cidr) {
            if (self::accessLogIpInCidr($remoteAddr, $cidr)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Cloudflare のIPレンジ（2026-12-22 に公式 https://www.cloudflare.com/ips/ で確認。
     * 共通ベース accessLog.php と同じ一覧。レンジが変わったら両方直す）
     *
     * @return array<int,string>
     */
    private static function accessLogCloudflareRanges(): array
    {
        return [
            // IPv4
            '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
            '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
            '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
            '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
            // IPv6
            '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
            '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
        ];
    }

    /** IPがCIDR範囲内か（IPv4/IPv6両対応） */
    private static function accessLogIpInCidr(string $ip, string $cidr): bool
    {
        $parts = explode('/', $cidr, 2);
        if (count($parts) !== 2) {
            return false;
        }
        $ipBin = @inet_pton($ip);
        $netBin = @inet_pton($parts[0]);
        if ($ipBin === false || $netBin === false) {
            return false;
        }
        if (strlen($ipBin) !== strlen($netBin)) {
            return false;
        }
        $prefix = (int) $parts[1];
        $bytes = intdiv($prefix, 8);
        $bits = $prefix % 8;
        if ($bytes > 0 && substr($ipBin, 0, $bytes) !== substr($netBin, 0, $bytes)) {
            return false;
        }
        if ($bits === 0) {
            return true;
        }
        $mask = chr(0xFF << (8 - $bits) & 0xFF);
        return (ord($ipBin[$bytes]) & ord($mask)) === (ord($netBin[$bytes]) & ord($mask));
    }

    /**
     * イベントを1件保管する。失敗しても例外を投げない（fail-open）。
     *
     * userId と secretId は、特定できる限り両方を一緒に保存する。
     * 片方しか渡されなかった場合は user_list を引いてもう片方を補う。
     * 失敗試行（login_ng / register_ng）では、入力された表示IDが既存
     * アカウントのものならその secretId が入る（試行の対象であり、
     * 本人の操作の証明ではない）。存在しないIDへの試行では secretId は
     * NULL、userId には入力されたIDが残る。
     * メールアドレス等、入力ID以外の手がかりでアカウントを特定して
     * 紐付けることはしない（個人情報の紐付けを増やさないため）。
     *
     * $ip を省略すると実IP判定（CF-Connecting-IP の信頼判定つき）で決める。
     * 呼び出し側が実IP判定済みの値を渡した場合はそれを使い、取得元は
     * 判定結果と一致すればその値（'cf' / 'remote'）、違えば 'remote' とする。
     */
    private function recordAccessEvent(string $eventType, ?string $userId, ?string $secretId, ?string $ip = null): void
    {
        try {
            $this->ensureAccessLogSchema();
            $norm = static function (?string $v): ?string {
                if ($v === null || trim($v) === '') {
                    return null;
                }
                return mb_substr(trim($v), 0, 64);
            };
            $userId = $norm($userId);
            $secretId = $norm($secretId);
            // 片方だけ分かる場合は user_list を引いてもう片方を補い、両方を一緒に残す
            if ($secretId === null && $userId !== null) {
                $stmt = $this->pdo->prepare('SELECT secretId FROM user_list WHERE userId = ?');
                $stmt->execute([$userId]);
                $found = $stmt->fetchColumn();
                $secretId = is_string($found) ? $norm($found) : null;
            }
            if ($userId === null && $secretId !== null) {
                $stmt = $this->pdo->prepare('SELECT userId FROM user_list WHERE secretId = ?');
                $stmt->execute([$secretId]);
                $found = $stmt->fetchColumn();
                $userId = is_string($found) ? $norm($found) : null;
            }
            [$detectedIp, $ipSource] = self::accessLogClientIp();
            if ($ip === null || trim($ip) === '') {
                $ip = $detectedIp;
            } else {
                $ip = trim($ip);
                if ($ip !== $detectedIp) {
                    $ipSource = 'remote';
                }
            }
            $ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
            if (!is_string($ua)) {
                $ua = '';
            }
            $this->pdo->prepare(
                'INSERT INTO access_event_log
                    (eventType, userId, secretId, ipAddress, ipSource, userAgent, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                mb_substr($eventType, 0, 32),
                $userId,
                $secretId,
                mb_substr($ip, 0, 45),
                $ipSource,
                mb_substr($ua, 0, 255),
                time(),
            ]);
            // 行は消さない（無期限保持。保持期間による削除はしない）
        } catch (\Throwable $e) {
            error_log('recordAccessEvent failed: ' . $e->getMessage());
        }
    }
}
