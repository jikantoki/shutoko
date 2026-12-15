<?php

declare(strict_types=1);

namespace Shutoko\Account;

/**
 * アクセス統計（/analysis）の記録と集計。
 *
 * ゲームサーバーが接続のたびに内部API（X-Internal-Key 必須）で送ってくる
 * セッションを access_sessions に保管する。IPアドレスはそのまま保存するが、
 * 閲覧できるのは管理画面の認証を通った /analysis だけ（公開APIは無い）。
 * 地域（国・都道府県／州・市区町村）はゲームサーバー側で決めて送る
 * （逆プロキシのヘッダか、ローカルのGeoIP CSV。外部サービスへIPは送らない）。
 * 保持期間を過ぎた行は集計・記録のついでに消す（既定400日）。
 *
 * セッションの種類:
 *   page       ページ表示（index.html の配信。開始＝終了で1件）
 *   connection WebSocket接続直後（まだプレイヤー／観覧の区別なし）
 *   player     プレイ参加中（playStartedAt からプレイ時間を数える）
 *   viewer     観覧画面の接続
 */
trait AccessTrait
{
    private bool $accessSchemaReady = false;

    /** access_sessions を用意する（既存ボリュームでも起動だけで追随できる形） */
    private function ensureAccessSchema(): void
    {
        if ($this->accessSchemaReady) {
            return;
        }
        $this->accessSchemaReady = true;
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS access_sessions (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                sessionKey VARCHAR(64) NOT NULL,
                kind VARCHAR(16) NOT NULL DEFAULT \'connection\',
                ip VARCHAR(45) NOT NULL DEFAULT \'\',
                country VARCHAR(64) NOT NULL DEFAULT \'\',
                region VARCHAR(128) NOT NULL DEFAULT \'\',
                city VARCHAR(128) NOT NULL DEFAULT \'\',
                regionSource VARCHAR(32) NOT NULL DEFAULT \'\',
                userId VARCHAR(64) NULL,
                path VARCHAR(255) NOT NULL DEFAULT \'\',
                startedAt BIGINT NOT NULL,
                playStartedAt BIGINT NULL,
                lastSeenAt BIGINT NOT NULL,
                endedAt BIGINT NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_access_session (sessionKey),
                KEY idx_access_started (startedAt),
                KEY idx_access_kind_started (kind, startedAt),
                KEY idx_access_ip (ip)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
    }

    private static function accessText(mixed $v, int $max): string
    {
        return is_string($v) ? mb_substr(trim($v), 0, $max) : '';
    }

    private static function accessTime(mixed $v, int $fallback): int
    {
        // epoch ms。未来すぎる・古すぎる申告はサーバー時刻に寄せる
        if (!is_int($v) && !is_float($v)) {
            return $fallback;
        }
        $t = (int) $v;
        return ($t > $fallback - 7 * 86400_000 && $t < $fallback + 3600_000) ? $t : $fallback;
    }

    /**
     * ゲームサーバーからの記録をまとめて受け取る。
     * action: start（接続・ページ表示）/ update（player・viewer への移行）/
     *         heartbeat（生存確認）/ end（切断）
     *
     * @param array<int,mixed> $records
     * @return array{recorded:int}
     */
    public function recordAccess(array $records, int $retentionDays = 400): array
    {
        $this->ensureAccessSchema();
        $now = (int) (microtime(true) * 1000);
        $recorded = 0;
        foreach (array_slice($records, 0, 500) as $r) {
            if (!is_array($r)) {
                continue;
            }
            $key = self::accessText($r['sessionKey'] ?? '', 64);
            $action = self::accessText($r['action'] ?? '', 16);
            if ($key === '' || !in_array($action, ['start', 'update', 'heartbeat', 'end'], true)) {
                continue;
            }
            $at = self::accessTime($r['at'] ?? null, $now);
            if ($action === 'start') {
                $kind = self::accessText($r['kind'] ?? 'connection', 16);
                if (!in_array($kind, ['page', 'connection', 'player', 'viewer'], true)) {
                    $kind = 'connection';
                }
                $this->pdo->prepare(
                    'INSERT INTO access_sessions
                        (sessionKey, kind, ip, country, region, city, regionSource, userId, path,
                         startedAt, playStartedAt, lastSeenAt, endedAt)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE lastSeenAt = GREATEST(lastSeenAt, VALUES(lastSeenAt))'
                )->execute([
                    $key,
                    $kind,
                    self::accessText($r['ip'] ?? '', 45),
                    self::accessText($r['country'] ?? '', 64),
                    self::accessText($r['region'] ?? '', 128),
                    self::accessText($r['city'] ?? '', 128),
                    self::accessText($r['regionSource'] ?? '', 32),
                    ($u = self::accessText($r['userId'] ?? '', 64)) !== '' ? $u : null,
                    self::accessText($r['path'] ?? '', 255),
                    $at,
                    $kind === 'player' ? $at : null,
                    $at,
                    $kind === 'page' ? $at : null,
                ]);
                $recorded++;
            } elseif ($action === 'update') {
                $kind = self::accessText($r['kind'] ?? '', 16);
                if (!in_array($kind, ['player', 'viewer'], true)) {
                    continue;
                }
                $userId = self::accessText($r['userId'] ?? '', 64);
                // プレイ開始時刻は最初の player 移行だけ記録する（再送で上書きしない）
                $this->pdo->prepare(
                    'UPDATE access_sessions
                     SET kind = ?, userId = COALESCE(NULLIF(?, \'\'), userId),
                         playStartedAt = IF(? = \'player\', COALESCE(playStartedAt, ?), playStartedAt),
                         lastSeenAt = GREATEST(lastSeenAt, ?)
                     WHERE sessionKey = ? AND endedAt IS NULL'
                )->execute([$kind, $userId, $kind, $at, $at, $key]);
                $recorded++;
            } elseif ($action === 'heartbeat') {
                $this->pdo->prepare(
                    'UPDATE access_sessions SET lastSeenAt = GREATEST(lastSeenAt, ?)
                     WHERE sessionKey = ? AND endedAt IS NULL'
                )->execute([$at, $key]);
                $recorded++;
            } else {
                $this->pdo->prepare(
                    'UPDATE access_sessions
                     SET endedAt = COALESCE(endedAt, ?), lastSeenAt = GREATEST(lastSeenAt, ?)
                     WHERE sessionKey = ?'
                )->execute([$at, $at, $key]);
                $recorded++;
            }
        }
        // 保持期間を過ぎた行を消す（毎回やると重いので、記録のついでに軽く）
        $keepDays = max(31, min(3650, $retentionDays));
        $this->pdo->prepare('DELETE FROM access_sessions WHERE startedAt < ? LIMIT 5000')
            ->execute([$now - $keepDays * 86400_000]);
        // 誰も発言しない間もチャット履歴の保持期間（30日）を守る
        $this->purgeChat($now);
        return ['recorded' => $recorded];
    }

    /**
     * 過去 $days 日（既定30日）の集計。日付・時間帯は日本時間（UTC+9）で数える。
     * 異常切断・サーバー停止で endedAt が無いセッションは、最後の生存確認
     * （lastSeenAt）を終了時刻として扱い、10分以上途絶えたものはDB側も閉じる。
     *
     * @return array<string,mixed>
     */
    public function accessSummary(int $days = 30): array
    {
        $this->ensureAccessSchema();
        $days = max(1, min(366, $days));
        $now = (int) (microtime(true) * 1000);
        $from = $now - $days * 86400_000;
        $jst = 9 * 3600_000;

        // 生存確認が10分以上途絶えた未終了セッションを閉じる（異常切断の後始末）
        $this->pdo->prepare(
            'UPDATE access_sessions SET endedAt = lastSeenAt
             WHERE endedAt IS NULL AND lastSeenAt < ?'
        )->execute([$now - 600_000]);

        $one = function (string $sql, array $args = []): array {
            $stmt = $this->pdo->prepare($sql);
            $stmt->execute($args);
            return $stmt->fetch() ?: [];
        };
        $all = function (string $sql, array $args = []): array {
            $stmt = $this->pdo->prepare($sql);
            $stmt->execute($args);
            return $stmt->fetchAll();
        };

        $totals = $one(
            'SELECT
                SUM(kind = \'page\') AS pageAccesses,
                SUM(kind IN (\'connection\', \'player\', \'viewer\')) AS connections,
                SUM(kind = \'player\') AS playSessions,
                SUM(kind = \'viewer\') AS viewSessions,
                COUNT(DISTINCT ip) AS uniqueIps,
                COUNT(DISTINCT NULLIF(userId, \'\')) AS uniqueUsers
             FROM access_sessions WHERE startedAt >= ?',
            [$from]
        );

        // 日別（日本時間）。ページ表示・接続・プレイ開始・ユニークIP
        $dailyRows = $all(
            'SELECT FLOOR((startedAt + ?) / 86400000) AS dayIndex,
                    SUM(kind = \'page\') AS pageAccesses,
                    SUM(kind IN (\'connection\', \'player\', \'viewer\')) AS connections,
                    SUM(kind = \'player\') AS playSessions,
                    COUNT(DISTINCT ip) AS uniqueIps
             FROM access_sessions WHERE startedAt >= ?
             GROUP BY dayIndex ORDER BY dayIndex',
            [$jst, $from]
        );
        $dailyByIndex = [];
        foreach ($dailyRows as $r) {
            $dailyByIndex[(int) $r['dayIndex']] = $r;
        }
        $daily = [];
        $todayIndex = (int) floor(($now + $jst) / 86400_000);
        for ($i = $days - 1; $i >= 0; $i--) {
            $idx = $todayIndex - $i;
            $r = $dailyByIndex[$idx] ?? null;
            $daily[] = [
                'date' => gmdate('Y-m-d', $idx * 86400),
                'pageAccesses' => (int) ($r['pageAccesses'] ?? 0),
                'connections' => (int) ($r['connections'] ?? 0),
                'playSessions' => (int) ($r['playSessions'] ?? 0),
                'uniqueIps' => (int) ($r['uniqueIps'] ?? 0),
            ];
        }

        // 上位の接続地域（接続セッションのみ。ページ表示は二重になるので除く）
        $regions = array_map(
            static fn (array $r): array => [
                'country' => (string) $r['country'],
                'region' => (string) $r['region'],
                'city' => (string) $r['city'],
                'sessions' => (int) $r['sessions'],
                'uniqueIps' => (int) $r['uniqueIps'],
            ],
            $all(
                'SELECT country, region, city, COUNT(*) AS sessions, COUNT(DISTINCT ip) AS uniqueIps
                 FROM access_sessions
                 WHERE startedAt >= ? AND kind IN (\'connection\', \'player\', \'viewer\')
                 GROUP BY country, region, city
                 ORDER BY sessions DESC, uniqueIps DESC LIMIT 20',
                [$from]
            )
        );
        $regionSources = array_map(
            static fn (array $r): array => ['source' => (string) $r['regionSource'], 'sessions' => (int) $r['sessions']],
            $all(
                'SELECT regionSource, COUNT(*) AS sessions FROM access_sessions
                 WHERE startedAt >= ? AND kind IN (\'connection\', \'player\', \'viewer\')
                 GROUP BY regionSource ORDER BY sessions DESC',
                [$from]
            )
        );

        // プレイ時間（終了済みセッションの平均・中央値・合計）と時間帯
        $playRows = $all(
            'SELECT playStartedAt, COALESCE(endedAt, lastSeenAt) AS endAt, endedAt
             FROM access_sessions
             WHERE kind = \'player\' AND playStartedAt IS NOT NULL AND playStartedAt >= ?',
            [$from]
        );
        $durations = [];
        $hourlyPlayMinutes = array_fill(0, 24, 0.0);
        $hourlySessions = array_fill(0, 24, 0);
        $totalPlaySec = 0;
        foreach ($playRows as $r) {
            $start = (int) $r['playStartedAt'];
            $end = min($now, max($start, (int) $r['endAt']));
            // 1セッションの上限は24時間（閉じ忘れ・時計ずれの暴走防止）
            $end = min($end, $start + 86400_000);
            $sec = intdiv($end - $start, 1000);
            $totalPlaySec += $sec;
            if ($r['endedAt'] !== null) {
                $durations[] = $sec;
            }
            $hourlySessions[(int) gmdate('G', intdiv($start + $jst, 1000))]++;
            // プレイ時間を日本時間の時間帯へ配分する（跨いだ時間帯にも分ける）
            $cursor = $start;
            while ($cursor < $end) {
                $hourStart = intdiv($cursor + $jst, 3600_000) * 3600_000 - $jst;
                $chunkEnd = min($end, $hourStart + 3600_000);
                $hourlyPlayMinutes[(int) gmdate('G', intdiv($cursor + $jst, 1000))] += ($chunkEnd - $cursor) / 60000;
                $cursor = $chunkEnd;
            }
        }
        sort($durations);
        $completed = count($durations);
        $median = $completed === 0 ? 0 : $durations[intdiv($completed, 2)];

        // 時間帯別のアクセス（ページ表示＋接続の開始時刻、日本時間）
        $hourlyAccess = array_fill(0, 24, 0);
        foreach ($all(
            'SELECT FLOOR(MOD(startedAt + ?, 86400000) / 3600000) AS hour, COUNT(*) AS n
             FROM access_sessions WHERE startedAt >= ? GROUP BY hour',
            [$jst, $from]
        ) as $r) {
            $hourlyAccess[(int) $r['hour']] = (int) $r['n'];
        }
        $hourly = [];
        for ($h = 0; $h < 24; $h++) {
            $hourly[] = [
                'hour' => $h,
                'accesses' => $hourlyAccess[$h],
                'playSessions' => $hourlySessions[$h],
                'playMinutes' => round($hourlyPlayMinutes[$h], 1),
            ];
        }

        // ページ別アクセス上位
        $pages = array_map(
            static fn (array $r): array => ['path' => (string) $r['path'], 'accesses' => (int) $r['accesses']],
            $all(
                'SELECT path, COUNT(*) AS accesses FROM access_sessions
                 WHERE startedAt >= ? AND kind = \'page\' AND path <> \'\'
                 GROUP BY path ORDER BY accesses DESC LIMIT 15',
                [$from]
            )
        );

        return [
            'days' => $days,
            'from' => $from,
            'to' => $now,
            'totals' => [
                'pageAccesses' => (int) ($totals['pageAccesses'] ?? 0),
                'connections' => (int) ($totals['connections'] ?? 0),
                'playSessions' => (int) ($totals['playSessions'] ?? 0),
                'viewSessions' => (int) ($totals['viewSessions'] ?? 0),
                'uniqueIps' => (int) ($totals['uniqueIps'] ?? 0),
                'uniqueUsers' => (int) ($totals['uniqueUsers'] ?? 0),
            ],
            'daily' => $daily,
            'hourly' => $hourly,
            'regions' => $regions,
            'regionSources' => $regionSources,
            'pages' => $pages,
            'play' => [
                'completedSessions' => $completed,
                'averageSec' => $completed === 0 ? 0 : (int) round(array_sum($durations) / $completed),
                'medianSec' => $median,
                'totalSec' => $totalPlaySec,
            ],
        ];
    }
}
