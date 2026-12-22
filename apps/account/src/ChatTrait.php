<?php

declare(strict_types=1);

namespace Shutoko\Account;

/**
 * 全プレイヤー向けチャットの履歴。
 *
 * ゲームサーバーがチャットを配るたびに内部API（X-Internal-Key 必須）で送ってくる
 * 発言を chat_messages に1発言1行で保管する。残すのは発言ごとのランダムID
 * （randId）・表示ID（userId）・内部ID（secretId。記録時に userId から
 * user_list を引いて解決する）・送信時の名前・本文・IPアドレス・送信日時。
 * 行は消さず無期限に残す（保持期間による削除はしない）。
 * 閲覧は2経路: 管理画面の認証を通った /analysis（過去30日分、IPアドレス含む）と、
 * ログイン済みプレイヤー向けの公開履歴API（GET /me/chat/history、全期間を
 * ページング。IPアドレスと secretId は返さない）。
 */
trait ChatTrait
{
    /** 管理画面（/analysis）に出す日数（過去1ヶ月。DBの行自体は消さず無期限保持） */
    private const CHAT_DISPLAY_DAYS = 30;

    private bool $chatSchemaReady = false;

    /** chat_messages を用意する（既存ボリュームでも起動だけで追随できる形） */
    private function ensureChatSchema(): void
    {
        if ($this->chatSchemaReady) {
            return;
        }
        $this->chatSchemaReady = true;
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS chat_messages (
                randId VARCHAR(64) NOT NULL,
                userId VARCHAR(64) NOT NULL DEFAULT \'\',
                secretId VARCHAR(64) NULL,
                userName VARCHAR(64) NOT NULL DEFAULT \'\',
                message VARCHAR(255) NOT NULL,
                ip VARCHAR(45) NOT NULL DEFAULT \'\',
                sentAt BIGINT NOT NULL,
                PRIMARY KEY (randId),
                KEY idx_chat_sent (sentAt, randId),
                KEY idx_chat_user_sent (userId, sentAt),
                KEY idx_chat_secret_sent (secretId, sentAt)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        // 既存テーブルへの自動追随（secretId 列が無ければ足す。
        // 過去の行は NULL のまま残し、後埋めはしない）
        $stmt = $this->pdo->prepare(
            'SELECT COUNT(*) FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?'
        );
        $stmt->execute(['chat_messages', 'secretId']);
        if ((int) $stmt->fetchColumn() === 0) {
            try {
                $this->pdo->exec(
                    'ALTER TABLE chat_messages
                        ADD COLUMN secretId VARCHAR(64) NULL AFTER userId,
                        ADD KEY idx_chat_secret_sent (secretId, sentAt)'
                );
            } catch (\Throwable $e) {
                // 同時リクエストが先に足した場合はそのまま進む
                // （列が本当に無い場合は後続の INSERT でエラーになる）
                error_log('chat_messages secretId alter skipped: ' . $e->getMessage());
            }
        }
    }

    /**
     * ゲームサーバーからの発言をまとめて受け取る。
     * 送り直しで同じ発言が来ても randId が同じなので増えない。
     *
     * @param array<int,mixed> $messages
     * @return array{recorded:int}
     */
    public function recordChat(array $messages): array
    {
        $this->ensureChatSchema();
        $now = (int) (microtime(true) * 1000);
        $recorded = 0;
        $stmt = $this->pdo->prepare(
            'INSERT INTO chat_messages (randId, userId, secretId, userName, message, ip, sentAt)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE secretId = COALESCE(secretId, VALUES(secretId))'
        );
        // 表示ID→内部IDの解決（同じバッチ内ではキャッシュする。
        // ゲームサーバーは secretId を知らないため、ここで user_list を引く。
        // 引けない発言は secretId NULL で残す）
        $secretIdCache = [];
        $resolveSecretId = function (string $userId) use (&$secretIdCache): ?string {
            if ($userId === '') {
                return null;
            }
            if (!array_key_exists($userId, $secretIdCache)) {
                $lookup = $this->pdo->prepare('SELECT secretId FROM user_list WHERE userId = ?');
                $lookup->execute([$userId]);
                $found = $lookup->fetchColumn();
                $secretIdCache[$userId] = is_string($found) && $found !== '' ? $found : null;
            }
            return $secretIdCache[$userId];
        };
        foreach (array_slice($messages, 0, 500) as $m) {
            if (!is_array($m)) {
                continue;
            }
            $randId = self::accessText($m['randId'] ?? '', 64);
            $text = self::accessText($m['text'] ?? '', 255);
            if ($randId === '' || $text === '') {
                continue;
            }
            $userId = self::accessText($m['userId'] ?? '', 64);
            $stmt->execute([
                $randId,
                $userId,
                $resolveSecretId($userId),
                self::accessText($m['userName'] ?? '', 64),
                $text,
                self::accessText($m['ip'] ?? '', 45),
                self::accessTime($m['sentAt'] ?? null, $now),
            ]);
            $recorded++;
        }
        // 行は消さない（無期限保持。保持期間による削除はしない）
        return ['recorded' => $recorded];
    }

    /**
     * 管理画面用: 過去30日の発言を新しい順に返す（IPアドレス含む。
     * 30日より古い行もDBには無期限に残るが管理画面には出さない）。
     * 続きは最後の行の sentAt / randId を before に渡す。
     * $query は本文・名前・表示ID・IPアドレスの部分一致。
     *
     * @return array{messages:array<int,array<string,mixed>>,hasMore:bool,total:int,displayDays:int}
     */
    public function chatHistory(int $limit = 100, ?int $beforeAt = null, string $beforeId = '', string $query = ''): array
    {
        $this->ensureChatSchema();
        $now = (int) (microtime(true) * 1000);
        $limit = max(1, min(500, $limit));
        $where = 'sentAt >= ?';
        $args = [$now - self::CHAT_DISPLAY_DAYS * 86400_000];
        $query = mb_substr(trim($query), 0, 100);
        if ($query !== '') {
            // LIKE の特殊文字をそのままの文字として探す
            $like = '%' . strtr($query, ['!' => '!!', '%' => '!%', '_' => '!_']) . '%';
            $where .= ' AND (message LIKE ? ESCAPE \'!\' OR userName LIKE ? ESCAPE \'!\''
                . ' OR userId LIKE ? ESCAPE \'!\' OR ip LIKE ? ESCAPE \'!\')';
            array_push($args, $like, $like, $like, $like);
        }
        $count = $this->pdo->prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE {$where}");
        $count->execute($args);
        $total = (int) ($count->fetch()['n'] ?? 0);
        if ($beforeAt !== null) {
            $where .= ' AND (sentAt < ? OR (sentAt = ? AND randId < ?))';
            array_push($args, $beforeAt, $beforeAt, $beforeId);
        }
        $stmt = $this->pdo->prepare(
            "SELECT randId, userId, userName, message, ip, sentAt FROM chat_messages
             WHERE {$where} ORDER BY sentAt DESC, randId DESC LIMIT " . ($limit + 1)
        );
        $stmt->execute($args);
        $rows = $stmt->fetchAll();
        return [
            'messages' => array_map(
                static fn (array $r): array => [
                    'randId' => (string) $r['randId'],
                    'userId' => (string) $r['userId'],
                    'userName' => (string) $r['userName'],
                    'text' => (string) $r['message'],
                    'ip' => (string) $r['ip'],
                    'sentAt' => (int) $r['sentAt'],
                ],
                array_slice($rows, 0, $limit)
            ),
            'hasMore' => count($rows) > $limit,
            'total' => $total,
            'displayDays' => self::CHAT_DISPLAY_DAYS,
        ];
    }

    /**
     * ログイン済みプレイヤー向けの公開履歴（GET /me/chat/history）。
     * 全期間を新しい順にページングで返す。続きは最後の行の sentAt / randId を
     * before に渡す。IPアドレスと secretId は返さない。
     *
     * @return array{messages:array<int,array<string,mixed>>,hasMore:bool}
     */
    public function publicChatHistory(int $limit = 100, ?int $beforeAt = null, string $beforeId = ''): array
    {
        $this->ensureChatSchema();
        $limit = max(1, min(500, $limit));
        $where = '1 = 1';
        $args = [];
        if ($beforeAt !== null) {
            $where .= ' AND (sentAt < ? OR (sentAt = ? AND randId < ?))';
            array_push($args, $beforeAt, $beforeAt, $beforeId);
        }
        $stmt = $this->pdo->prepare(
            "SELECT randId, userId, userName, message, sentAt FROM chat_messages
             WHERE {$where} ORDER BY sentAt DESC, randId DESC LIMIT " . ($limit + 1)
        );
        $stmt->execute($args);
        $rows = $stmt->fetchAll();
        return [
            'messages' => array_map(
                static fn (array $r): array => [
                    'randId' => (string) $r['randId'],
                    'userId' => (string) $r['userId'],
                    'userName' => (string) $r['userName'],
                    'text' => (string) $r['message'],
                    'sentAt' => (int) $r['sentAt'],
                ],
                array_slice($rows, 0, $limit)
            ),
            'hasMore' => count($rows) > $limit,
        ];
    }
}
