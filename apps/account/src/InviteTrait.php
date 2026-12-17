<?php

declare(strict_types=1);

namespace Shutoko\Account;

/**
 * 招待コード（2026-12-18 追加）。
 *
 * - 全アカウント（既存含む）が8文字の招待コードを1つ持つ
 *   （user_list.inviteCode。既存分は ensureEconomySchema が後から発行する）
 * - 新規登録時に招待コードを入れると、その場で新規側へ10万コイン。
 *   登録時に忘れても、登録から1ヶ月以内なら後から入れられる
 * - 招待した側は、招待された側の累計走行距離が100kmに達した時点で
 *   20万コイン（走行進捗の更新時に判定し、台帳の冪等キーで1回だけ）
 * - 使えるのは1アカウントにつき1回だけ。自分のコードは使えない
 * - 誰が使ったかは invite_redemptions に残り、所有者だけが一覧を見られる
 *   （メールアドレス・内部ID secretId は出さない）
 */
trait InviteTrait
{
    /** 招待コードの文字（紛らわしい 0/O・1/I/L を除く31文字） */
    private const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    private const INVITE_CODE_LENGTH = 8;
    /** 新規側の即時特典 */
    private const INVITE_INVITEE_BONUS = 100000;
    /** 招待した側の特典（新規側が100km走行した時点で付与） */
    private const INVITE_INVITER_BONUS = 200000;
    private const INVITE_INVITER_TARGET_KM = 100.0;

    /** 入力を正規化する（空白・ハイフンを除き大文字化）。形式が合わなければ空文字 */
    private static function normalizeInviteCode(string $code): string
    {
        $code = strtoupper(str_replace([' ', '-', '　'], '', trim($code)));
        return preg_match('/^[A-Z2-9]{8}$/', $code) ? $code : '';
    }

    /** まだ使われていない招待コードを1つ作る */
    private function generateInviteCode(): string
    {
        $stmt = $this->pdo->prepare('SELECT COUNT(*) FROM user_list WHERE inviteCode = ?');
        for ($try = 0; $try < 20; $try++) {
            $code = '';
            for ($i = 0; $i < self::INVITE_CODE_LENGTH; $i++) {
                $code .= self::INVITE_ALPHABET[random_int(0, strlen(self::INVITE_ALPHABET) - 1)];
            }
            $stmt->execute([$code]);
            if ((int) $stmt->fetchColumn() === 0) {
                return $code;
            }
        }
        throw new \RuntimeException('招待コードを発行できませんでした');
    }

    /** 自分の招待コード（無ければその場で発行する。既存アカウントの後付けもここで拾う） */
    public function ensureInviteCode(string $secretId): string
    {
        $this->ensureEconomySchema();
        $stmt = $this->pdo->prepare('SELECT inviteCode FROM user_list WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $code = $stmt->fetchColumn();
        if (is_string($code) && $code !== '') {
            return $code;
        }
        $code = $this->generateInviteCode();
        // 同時に発行された場合は先に書かれた方を正にする
        $this->pdo->prepare(
            'UPDATE user_list SET inviteCode = ? WHERE secretId = ? AND (inviteCode IS NULL OR inviteCode = \'\')'
        )->execute([$code, $secretId]);
        $stmt->execute([$secretId]);
        return (string) $stmt->fetchColumn();
    }

    /**
     * 招待コードの所有者を引く（登録時の事前検証用）。
     * 形式不正・不存在・無効化されたアカウントはエラーにする
     * （打ち間違いのまま登録して特典を取り逃がさないため）。
     *
     * @return array{secretId:string, inviteCode:string}
     */
    private function inviteOwner(string $code): array
    {
        $normalized = self::normalizeInviteCode($code);
        if ($normalized === '') {
            throw new ApiException(400, '招待コードは8文字で入力してください');
        }
        $stmt = $this->pdo->prepare(
            'SELECT secretId, status FROM user_list WHERE inviteCode = ?'
        );
        $stmt->execute([$normalized]);
        $row = $stmt->fetch();
        if (!$row || ($row['status'] ?? '') === 'disabled') {
            throw new ApiException(404, '招待コードが見つかりません。入力を確認してください');
        }
        return ['secretId' => (string) $row['secretId'], 'inviteCode' => $normalized];
    }

    /** 登録から1ヶ月後の時刻（月末日は翌月の末日に丸める。例: 1/31 → 2/28） */
    private static function inviteRedeemDeadline(int $createdAt): int
    {
        $year = (int) gmdate('Y', $createdAt + 9 * 3600);
        $month = (int) gmdate('n', $createdAt + 9 * 3600) + 1;
        $day = (int) gmdate('j', $createdAt + 9 * 3600);
        if ($month > 12) {
            $month = 1;
            $year++;
        }
        $day = min($day, (int) gmdate('t', gmmktime(0, 0, 0, $month, 1, $year)));
        // 日本時間の同じ時刻の1ヶ月後
        $timeOfDay = ($createdAt + 9 * 3600) % 86400;
        return gmmktime(0, 0, 0, $month, $day, $year) + $timeOfDay - 9 * 3600;
    }

    /**
     * 自分の招待まわりの情報（コード・入力可否・使ってくれた人の一覧）。
     * トップ／プレイ画面のダイアログと招待ページ（/invite）で使う。
     *
     * @return array<string,mixed>
     */
    public function inviteInfo(string $secretId): array
    {
        $code = $this->ensureInviteCode($secretId);
        $stmt = $this->pdo->prepare('SELECT createdAt FROM user_list WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $createdAt = (int) $stmt->fetchColumn();
        $deadline = self::inviteRedeemDeadline($createdAt);

        // 自分が使った招待（あれば）
        $stmt = $this->pdo->prepare(
            'SELECT r.inviteCode, r.redeemedAt, r.inviteeBonusCoins,
                    u.userId AS inviterUserId, p.name AS inviterName
             FROM invite_redemptions r
             JOIN user_list u ON u.secretId = r.inviterSecretId
             LEFT JOIN user_profile_list p ON p.secretId = r.inviterSecretId
             WHERE r.inviteeSecretId = ?'
        );
        $stmt->execute([$secretId]);
        $used = $stmt->fetch() ?: null;

        // 自分のコードを使ってくれた人（新しい順。メール・内部IDは出さない）
        $stmt = $this->pdo->prepare(
            'SELECT u.userId, u.createdAt, p.name AS playerName,
                    r.redeemedAt, r.inviterBonusCoins, r.inviterBonusPaidAt,
                    COALESCE(ps.odometerKm, 0) AS odometerKm
             FROM invite_redemptions r
             JOIN user_list u ON u.secretId = r.inviteeSecretId
             LEFT JOIN user_profile_list p ON p.secretId = r.inviteeSecretId
             LEFT JOIN player_state ps ON ps.secretId = r.inviteeSecretId
             WHERE r.inviterSecretId = ?
             ORDER BY r.redeemedAt DESC'
        );
        $stmt->execute([$secretId]);
        $invitees = [];
        $paidCount = 0;
        foreach ($stmt->fetchAll() as $row) {
            $paid = $row['inviterBonusPaidAt'] !== null;
            if ($paid) {
                $paidCount++;
            }
            $invitees[] = [
                'userId' => $row['userId'],
                'playerName' => $row['playerName'] ?? '',
                'createdAt' => (int) $row['createdAt'],
                'redeemedAt' => (int) $row['redeemedAt'],
                'odometerKm' => (float) $row['odometerKm'],
                'targetKm' => self::INVITE_INVITER_TARGET_KM,
                'bonusCoins' => (int) $row['inviterBonusCoins'],
                'bonusPaid' => $paid,
                'bonusPaidAt' => $paid ? (int) $row['inviterBonusPaidAt'] : null,
            ];
        }

        return [
            'inviteCode' => $code,
            'inviteeBonusCoins' => self::INVITE_INVITEE_BONUS,
            'inviterBonusCoins' => self::INVITE_INVITER_BONUS,
            'inviterTargetKm' => self::INVITE_INVITER_TARGET_KM,
            // 後から招待コードを入れられるか（登録から1ヶ月以内・未使用のときだけ）
            'canRedeem' => $used === null && time() <= $deadline,
            'redeemDeadline' => $deadline,
            'redeemed' => $used === null ? null : [
                'inviteCode' => $used['inviteCode'],
                'inviterUserId' => $used['inviterUserId'],
                'inviterName' => $used['inviterName'] ?? '',
                'redeemedAt' => (int) $used['redeemedAt'],
                'bonusCoins' => (int) $used['inviteeBonusCoins'],
            ],
            'invitees' => $invitees,
            'inviteeCount' => count($invitees),
            'bonusPaidCount' => $paidCount,
        ];
    }

    /**
     * 招待コードを後から使う（登録から1ヶ月以内・1回だけ）。
     * 新規側へ即時10万コイン。既に100km走っていれば招待した側の特典もその場で付く。
     *
     * @return array<string,mixed> inviteInfo ＋ coins（付与後の残高）
     */
    public function redeemInvite(string $secretId, string $code): array
    {
        $this->ensureEconomySchema();
        $owner = $this->inviteOwner($code);
        if ($owner['secretId'] === $secretId) {
            throw new ApiException(400, '自分の招待コードは使えません');
        }
        $stmt = $this->pdo->prepare('SELECT createdAt FROM user_list WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $createdAt = (int) $stmt->fetchColumn();
        if (time() > self::inviteRedeemDeadline($createdAt)) {
            throw new ApiException(409, '招待コードを入れられるのは登録から1ヶ月以内です');
        }
        $stmt = $this->pdo->prepare(
            'SELECT COUNT(*) FROM invite_redemptions WHERE inviteeSecretId = ?'
        );
        $stmt->execute([$secretId]);
        if ((int) $stmt->fetchColumn() > 0) {
            throw new ApiException(409, '招待コードは既に使っています');
        }
        try {
            $this->pdo->prepare(
                'INSERT INTO invite_redemptions
                    (inviteeSecretId, inviterSecretId, inviteCode, redeemedAt, inviteeBonusCoins, inviterBonusCoins)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([
                $secretId, $owner['secretId'], $owner['inviteCode'], time(),
                self::INVITE_INVITEE_BONUS, self::INVITE_INVITER_BONUS,
            ]);
        } catch (\PDOException $e) {
            // 同時実行で先に使われた場合（主キー重複）は二重付与せず断る
            if ((string) $e->getCode() === '23000') {
                throw new ApiException(409, '招待コードは既に使っています');
            }
            throw $e;
        }
        // 台帳の冪等キーで二重付与を防ぐ（再送・同時実行でも1回だけ）
        $paid = $this->applyCoinDelta(
            $secretId,
            self::INVITE_INVITEE_BONUS,
            'invite:invitee',
            'invite-invitee:' . $secretId,
            self::INVITE_INVITEE_BONUS,
        );
        // 既に100km以上走っている場合は招待した側の特典もその場で判定する
        $stmt = $this->pdo->prepare('SELECT odometerKm FROM player_state WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $this->payInviterBonusIfReached($secretId, (float) ($stmt->fetchColumn() ?: 0));
        return ['coins' => $paid['coins']] + $this->inviteInfo($secretId);
    }

    /**
     * 招待された側の累計走行距離が100kmに達したら、招待した側へ20万コイン。
     * 走行進捗の更新（putProgress）と招待コード使用時に呼ぶ。
     * 付与は台帳の冪等キーで1回だけにし、付与できてから支払済み印を付ける
     * （途中で落ちても次回の判定で台帳側が二重付与を止める）。
     */
    private function payInviterBonusIfReached(string $inviteeSecretId, float $odometerKm): void
    {
        if ($odometerKm < self::INVITE_INVITER_TARGET_KM) {
            return;
        }
        $this->ensureEconomySchema();
        $stmt = $this->pdo->prepare(
            'SELECT inviterSecretId, inviterBonusCoins FROM invite_redemptions
             WHERE inviteeSecretId = ? AND inviterBonusPaidAt IS NULL'
        );
        $stmt->execute([$inviteeSecretId]);
        $row = $stmt->fetch();
        if (!$row) {
            return;
        }
        $bonus = (int) $row['inviterBonusCoins'];
        $this->applyCoinDelta(
            (string) $row['inviterSecretId'],
            $bonus,
            'invite:inviter',
            'invite-inviter:' . $inviteeSecretId,
            $bonus,
        );
        $this->pdo->prepare(
            'UPDATE invite_redemptions SET inviterBonusPaidAt = ?
             WHERE inviteeSecretId = ? AND inviterBonusPaidAt IS NULL'
        )->execute([time(), $inviteeSecretId]);
    }
}
