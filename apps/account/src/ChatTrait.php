<?php

declare(strict_types=1);

namespace Shutoko\Account;

/**
 * 全プレイヤー向けチャットの履歴（管理者が /analysis で見る用）。
 *
 * ゲームサーバーがチャットを配るたびに内部API（X-Internal-Key 必須）で送ってくる
 * 発言を chat_messages に1発言1行で保管する。残すのは発言ごとのランダムID・
 * 表示ID・送信時の名前・本文・IPアドレス・送信日時だけ。
 * 閲覧できるのは管理画面の認証を通った /analysis だけ（公開APIは無い）。
 * 保持期間（30日）を過ぎた行は、記録・閲覧・アクセス統計の記録のついでに消す。
 */
trait ChatTrait
{
    /** 保持日数（過去1ヶ月） */
    private const CHAT_RETENTION_DAYS = 30;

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
                userName VARCHAR(64) NOT NULL DEFAULT \'\',
                message VARCHAR(255) NOT NULL,
                ip VARCHAR(45) NOT NULL DEFAULT \'\',
                sentAt BIGINT NOT NULL,
                PRIMARY KEY (randId),
                KEY idx_chat_sent (sentAt, randId),
                KEY idx_chat_user_sent (userId, sentAt)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
    }

    /** 保持期間を過ぎた発言を消す */
    private function purgeChat(int $now): void
    {
        $this->ensureChatSchema();
        $this->pdo->prepare('DELETE FROM chat_messages WHERE sentAt < ? LIMIT 5000')
            ->execute([$now - self::CHAT_RETENTION_DAYS * 86400_000]);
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
            'INSERT INTO chat_messages (randId, userId, userName, message, ip, sentAt)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE randId = randId'
        );
        foreach (array_slice($messages, 0, 500) as $m) {
            if (!is_array($m)) {
                continue;
            }
            $randId = self::accessText($m['randId'] ?? '', 64);
            $text = self::accessText($m['text'] ?? '', 255);
            if ($randId === '' || $text === '') {
                continue;
            }
            $stmt->execute([
                $randId,
                self::accessText($m['userId'] ?? '', 64),
                self::accessText($m['userName'] ?? '', 64),
                $text,
                self::accessText($m['ip'] ?? '', 45),
                self::accessTime($m['sentAt'] ?? null, $now),
            ]);
            $recorded++;
        }
        $this->purgeChat($now);
        return ['recorded' => $recorded];
    }

    /**
     * 過去30日の発言を新しい順に返す。続きは最後の行の sentAt / randId を before に渡す。
     * $query は本文・名前・表示ID・IPアドレスの部分一致。
     *
     * @return array{messages:array<int,array<string,mixed>>,hasMore:bool,total:int,retentionDays:int}
     */
    public function chatHistory(int $limit = 100, ?int $beforeAt = null, string $beforeId = '', string $query = ''): array
    {
        $now = (int) (microtime(true) * 1000);
        $this->purgeChat($now);
        $limit = max(1, min(500, $limit));
        $where = 'sentAt >= ?';
        $args = [$now - self::CHAT_RETENTION_DAYS * 86400_000];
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
            'retentionDays' => self::CHAT_RETENTION_DAYS,
        ];
    }
}
