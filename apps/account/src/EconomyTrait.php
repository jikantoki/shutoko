<?php

declare(strict_types=1);

namespace Shutoko\Account;

use PDO;

/**
 * サーバー側を正とする実績・経済処理。
 *
 * コイン残高・購入済み車種・配達完了数・クエスト進捗・違反歴は
 * クライアントの申告スナップショットでは一切更新しない。増減はすべて
 * この trait の取引（料金・購入・仕事報酬・運転コイン・イベント／管理者調整）
 * を通し、coin_ledger に冪等キーつきで記録する。localStorage や Cookie を
 * 書き換えても、サーバー側の列と台帳は変わらない。
 *
 * 設定（プレイヤー名・ナンバー・色・装備・ホーン等）は player_settings の
 * 列に正規化して持つ。JSON スナップショット（stateJson）は旧形式の移行元
 * として読むだけで、新規の書き込みはしない。
 */
trait EconomyTrait
{
    /** 最初から解放されている車種（軽系8車種＋原付。クライアントの FREE_MODELS と同じ） */
    private const FREE_MODELS = [
        'kei', 'kei-round', 'kei-wagon', 'kei-truck',
        'kei-van', 'kei-offroad', 'kei-special', 'kei-basic', 'moped',
    ];
    private const CAR_MODELS = [
        'sedan', 'sedan-round', 'sport-sedan', 'classic-sedan', 'matsuroku',
        'compact-sport', 'eco-car', 'compact-car', 'kei', 'kei-round',
        'kei-wagon', 'kei-truck', 'kei-van', 'kei-offroad', 'kei-special',
        'kei-basic', 'minivan', 'luxury-minivan', 'one-box', 'taxi', 'coupe', 'bike', 'super-bike', 'moped',
    ];
    /** 車両購入価格（2026-12-18に1000→30000コインへ変更。クライアントの CAR_PRICE と合わせる） */
    private const CAR_PRICE = 30000;
    private const QUEST_GOAL = 5;
    private const QUEST_BONUS = 5000;
    /** ログインボーナス（2026-12-18追加。日本時間で1日1回、その日最初に開いたとき） */
    private const LOGIN_BONUS_COINS = 500;
    private const FEES = ['horn' => 1, 'chat' => 5, 'jump' => 200];
    /**
     * ゲーム内座標の妥当範囲（m）。23区時代は 20,000 だったが、一都三県
     * （原点から端まで約110km）では現在位置の保存も配達依頼の登録も
     * 弾かれてしまうため、クライアントの validSavedPosition と同じ
     * 120,000 へ広げた。直線距離との整合・発行間隔・最速到達時間の
     * 検証は従来どおりで、報酬の水増し防止はそちらが担う。
     */
    private const COORD_LIMIT = 120000;
    /** 集荷→配送先の経路距離の上限（m）。配達・タクシー共通で20kmまで（クライアントの DELIVERY_MAX_ROUTE_M と同じ） */
    private const JOB_ROUTE_MAX_M = 20000;

    private bool $economySchemaReady = false;

    /**
     * 新しいテーブル・列を用意する（既存ボリュームでも起動だけで追随できる形）。
     * 最新の構造そのものは database/schema.sql が正で、ここは既存環境向けの
     * 追加分だけを冪等に足す。
     */
    private function ensureEconomySchema(): void
    {
        if ($this->economySchemaReady) {
            return;
        }
        $this->economySchemaReady = true;
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS player_settings (
                secretId VARCHAR(64) NOT NULL,
                playerName VARCHAR(64) NOT NULL DEFAULT \'\',
                plateKind VARCHAR(16) NOT NULL DEFAULT \'private\',
                plateRegion VARCHAR(16) NOT NULL DEFAULT \'品川\',
                plateClassNo VARCHAR(8) NOT NULL DEFAULT \'300\',
                plateKana VARCHAR(4) NOT NULL DEFAULT \'さ\',
                plateNumber VARCHAR(8) NOT NULL DEFAULT \'1\',
                plateIlluminated TINYINT(1) NOT NULL DEFAULT 0,
                carColor VARCHAR(16) NULL,
                optSmoke TINYINT(1) NOT NULL DEFAULT 0,
                optFog VARCHAR(16) NOT NULL DEFAULT \'off\',
                optHead VARCHAR(16) NOT NULL DEFAULT \'white\',
                optWheelAspect INT NOT NULL DEFAULT 55,
                optWheelMaterial VARCHAR(16) NOT NULL DEFAULT \'aluminum\',
                optWheelColor VARCHAR(16) NOT NULL DEFAULT \'silver\',
                optCaliper VARCHAR(16) NOT NULL DEFAULT \'#6b6e73\',
                optRideHeightMm INT NOT NULL DEFAULT 0,
                hornType VARCHAR(16) NOT NULL DEFAULT \'spiral\',
                hornCount INT NOT NULL DEFAULT 2,
                hornFreq1 INT NOT NULL DEFAULT 400,
                hornFreq2 INT NOT NULL DEFAULT 500,
                hornFreq3 INT NOT NULL DEFAULT 600,
                deliveryEnabled TINYINT(1) NOT NULL DEFAULT 1,
                prefecture VARCHAR(16) NOT NULL DEFAULT \'東京都\',
                tutorialDone TINYINT(1) NOT NULL DEFAULT 0,
                updatedAt INT NOT NULL DEFAULT 0,
                PRIMARY KEY (secretId),
                CONSTRAINT fk_player_settings_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS owned_cars (
                secretId VARCHAR(64) NOT NULL,
                model VARCHAR(32) NOT NULL,
                acquiredAt INT NOT NULL DEFAULT 0,
                PRIMARY KEY (secretId, model),
                CONSTRAINT fk_owned_cars_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS coin_ledger (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                secretId VARCHAR(64) NOT NULL,
                idempotencyKey VARCHAR(128) NOT NULL,
                delta BIGINT NOT NULL,
                reason VARCHAR(64) NOT NULL,
                balanceAfter BIGINT NOT NULL,
                createdAt INT NOT NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_ledger_key (secretId, idempotencyKey),
                KEY idx_ledger_user_time (secretId, createdAt),
                CONSTRAINT fk_coin_ledger_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS jobs (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                secretId VARCHAR(64) NOT NULL,
                kind VARCHAR(16) NOT NULL,
                status VARCHAR(16) NOT NULL DEFAULT \'offered\',
                isCompleted TINYINT(1) NOT NULL DEFAULT 0,
                mode VARCHAR(16) NULL,
                pickupName VARCHAR(255) NOT NULL DEFAULT \'\',
                dropoffName VARCHAR(255) NOT NULL DEFAULT \'\',
                pickupX DOUBLE NOT NULL DEFAULT 0,
                pickupZ DOUBLE NOT NULL DEFAULT 0,
                dropoffX DOUBLE NOT NULL DEFAULT 0,
                dropoffZ DOUBLE NOT NULL DEFAULT 0,
                pickupLat DOUBLE NULL,
                pickupLon DOUBLE NULL,
                dropoffLat DOUBLE NULL,
                dropoffLon DOUBLE NULL,
                acceptedX DOUBLE NULL,
                acceptedZ DOUBLE NULL,
                acceptedLat DOUBLE NULL,
                acceptedLon DOUBLE NULL,
                routeM INT NOT NULL DEFAULT 0,
                baseCoins INT NOT NULL DEFAULT 0,
                estSec INT NOT NULL DEFAULT 0,
                targetSec INT NOT NULL DEFAULT 0,
                pickupDistM INT NOT NULL DEFAULT 0,
                offeredAt INT NOT NULL DEFAULT 0,
                expiresAt INT NOT NULL DEFAULT 0,
                acceptedAt INT NULL,
                pickedUpAt INT NULL,
                completedAt INT NULL,
                cancelledAt INT NULL,
                finishedAt INT NULL,
                bonusRate DOUBLE NOT NULL DEFAULT 0,
                bonusCoins INT NOT NULL DEFAULT 0,
                totalCoins INT NOT NULL DEFAULT 0,
                questBonusCoins INT NOT NULL DEFAULT 0,
                violations INT NOT NULL DEFAULT 0,
                accidents INT NOT NULL DEFAULT 0,
                autoUsed TINYINT(1) NOT NULL DEFAULT 0,
                PRIMARY KEY (id),
                KEY idx_jobs_user_status (secretId, status),
                KEY idx_jobs_user_offered (secretId, offeredAt),
                CONSTRAINT fk_jobs_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS player_distance_daily (
                secretId VARCHAR(64) NOT NULL,
                day DATE NOT NULL,
                distanceKm DECIMAL(12,3) NOT NULL DEFAULT 0,
                updatedAt INT NOT NULL DEFAULT 0,
                PRIMARY KEY (secretId, day),
                CONSTRAINT fk_distance_daily_user FOREIGN KEY (secretId) REFERENCES user_list (secretId) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        // 招待コード（2026-12-18追加）: 全アカウントに8文字コードを持たせ、
        // 使用記録を invite_redemptions に残す（詳細は InviteTrait）
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS invite_redemptions (
                inviteeSecretId VARCHAR(64) NOT NULL,
                inviterSecretId VARCHAR(64) NOT NULL,
                inviteCode VARCHAR(8) NOT NULL,
                redeemedAt INT NOT NULL DEFAULT 0,
                inviteeBonusCoins INT NOT NULL DEFAULT 0,
                inviterBonusCoins INT NOT NULL DEFAULT 0,
                inviterBonusPaidAt INT NULL,
                PRIMARY KEY (inviteeSecretId),
                KEY idx_invite_inviter (inviterSecretId, redeemedAt),
                CONSTRAINT fk_invite_invitee FOREIGN KEY (inviteeSecretId) REFERENCES user_list (secretId) ON DELETE CASCADE,
                CONSTRAINT fk_invite_inviter FOREIGN KEY (inviterSecretId) REFERENCES user_list (secretId) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        );
        $stmt = $this->pdo->prepare(
            'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?'
        );
        $stmt->execute(['user_list']);
        if (!in_array('inviteCode', array_column($stmt->fetchAll(), 'COLUMN_NAME'), true)) {
            $this->pdo->exec('ALTER TABLE user_list ADD COLUMN inviteCode VARCHAR(8) NULL');
        }
        $stmt = $this->pdo->prepare(
            'SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?'
        );
        $stmt->execute(['user_list', 'inviteCode']);
        if ($stmt->fetch() === false) {
            $this->pdo->exec('ALTER TABLE user_list ADD UNIQUE KEY uq_user_invite_code (inviteCode)');
        }
        // 既存アカウントへ招待コードを発行する（コードの無い分だけ発行する）
        $missing = $this->pdo->query(
            "SELECT secretId FROM user_list WHERE inviteCode IS NULL OR inviteCode = ''"
        )->fetchAll();
        foreach ($missing as $row) {
            $this->pdo->prepare('UPDATE user_list SET inviteCode = ? WHERE secretId = ?')
                ->execute([$this->generateInviteCode(), $row['secretId']]);
        }
        $columns = [
            'player_state' => [
                'odometerKm' => 'DECIMAL(12,3) NOT NULL DEFAULT 0',
                'fuelLevel' => 'DOUBLE NOT NULL DEFAULT 0.82',
                'posX' => 'DOUBLE NULL',
                'posY' => 'DOUBLE NULL',
                'posZ' => 'DOUBLE NULL',
                'posHeading' => 'DOUBLE NULL',
                'lastDrivingCoinAt' => 'INT NOT NULL DEFAULT 0',
                'lastProgressAt' => 'INT NOT NULL DEFAULT 0',
            ],
            'job_history' => [
                'baseCoins' => 'INT NOT NULL DEFAULT 0',
                'bonusCoins' => 'INT NOT NULL DEFAULT 0',
                'bonusRate' => 'DOUBLE NOT NULL DEFAULT 0',
                'autoUsed' => 'TINYINT(1) NOT NULL DEFAULT 0',
                'elapsedSec' => 'INT NOT NULL DEFAULT 0',
                'violations' => 'INT NOT NULL DEFAULT 0',
                'accidents' => 'INT NOT NULL DEFAULT 0',
                'jobId' => 'BIGINT UNSIGNED NULL',
                'pickupLat' => 'DOUBLE NULL',
                'pickupLon' => 'DOUBLE NULL',
                'dropoffLat' => 'DOUBLE NULL',
                'dropoffLon' => 'DOUBLE NULL',
                'acceptedAt' => 'INT NULL',
            ],
            'jobs' => [
                'isCompleted' => 'TINYINT(1) NOT NULL DEFAULT 0',
                'pickupLat' => 'DOUBLE NULL',
                'pickupLon' => 'DOUBLE NULL',
                'dropoffLat' => 'DOUBLE NULL',
                'dropoffLon' => 'DOUBLE NULL',
                'acceptedX' => 'DOUBLE NULL',
                'acceptedZ' => 'DOUBLE NULL',
                'acceptedLat' => 'DOUBLE NULL',
                'acceptedLon' => 'DOUBLE NULL',
                'cancelledAt' => 'INT NULL',
                'finishedAt' => 'INT NULL',
            ],
        ];
        $jobsColumnsAdded = false;
        foreach ($columns as $table => $defs) {
            $stmt = $this->pdo->prepare(
                'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?'
            );
            $stmt->execute([$table]);
            $existing = array_column($stmt->fetchAll(), 'COLUMN_NAME');
            foreach ($defs as $name => $def) {
                if (!in_array($name, $existing, true)) {
                    $this->pdo->exec("ALTER TABLE {$table} ADD COLUMN {$name} {$def}");
                    if ($table === 'jobs') {
                        $jobsColumnsAdded = true;
                    }
                }
            }
        }
        // 既存の受注記録へ緯度経度・完了可否・終了時刻を後から埋める
        // （ゲーム内座標が残っているので、過去分も同じ式で変換できる。
        //   列を足した直後だけ実行し、通常のリクエストでは走査しない）
        if ($jobsColumnsAdded) {
        $this->pdo->exec(
            'UPDATE jobs SET
                pickupLat = 35.6795 - pickupZ / 110950,
                pickupLon = 139.7625 + pickupX / 90424.37455848884,
                dropoffLat = 35.6795 - dropoffZ / 110950,
                dropoffLon = 139.7625 + dropoffX / 90424.37455848884
             WHERE pickupLat IS NULL'
        );
        $this->pdo->exec(
            "UPDATE jobs SET isCompleted = 1, finishedAt = COALESCE(finishedAt, completedAt)
             WHERE status = 'completed'"
        );
        $this->pdo->exec(
            "UPDATE jobs SET finishedAt = expiresAt
             WHERE status = 'expired' AND finishedAt IS NULL"
        );
        }
    }

    /**
     * ゲーム内座標（x=東、z=南がプラス、単位m）から緯度経度へ。
     * packages/shared/src/geo.ts の localToLonLat と同じ原点・式。
     *
     * @return array{0:float,1:float} [緯度, 経度]
     */
    private static function localToLatLon(float $x, float $z): array
    {
        return [35.6795 - $z / 110950.0, 139.7625 + $x / 90424.37455848884];
    }

    /** player_state 行と軽自動車の解放を用意し、旧スナップショットがあれば一度だけ移行する */
    private function ensurePlayerRows(string $secretId): void
    {
        $this->ensureEconomySchema();
        $now = time();
        $this->pdo->prepare(
            'INSERT INTO player_state (secretId, coins, updatedAt) VALUES (?, 1000, ?)
             ON DUPLICATE KEY UPDATE secretId = secretId'
        )->execute([$secretId, $now]);
        $stmt = $this->pdo->prepare('SELECT secretId FROM player_settings WHERE secretId = ?');
        $stmt->execute([$secretId]);
        if ($stmt->fetch()) {
            $stmt = $this->pdo->prepare('SELECT licenseNumber, firstPlayedOn FROM player_state WHERE secretId = ?');
            $stmt->execute([$secretId]);
            $cur = $stmt->fetch() ?: [];
            if (empty($cur['licenseNumber']) || empty($cur['firstPlayedOn'])) {
                $first = $cur['firstPlayedOn'] ?? date('Y-m-d');
                $license = $cur['licenseNumber'] ?? sprintf(
                    '%02d%s%011d0', random_int(0, 99), substr((string) $first, 2, 2), random_int(0, 99999999999)
                );
                $this->pdo->prepare('UPDATE player_state SET licenseNumber = ?, firstPlayedOn = ? WHERE secretId = ?')
                    ->execute([$license, $first, $secretId]);
            }
            return;
        }
        // 初回だけ: 旧 stateJson（設定・所有車種・免許証・履歴）を列へ移す。
        // 実績の列（コイン等）は既にサーバー側にある値が正で、ここでは触らない。
        $stmt = $this->pdo->prepare('SELECT stateJson, ownedCars, carModel, licenseNumber, firstPlayedOn FROM player_state WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $row = $stmt->fetch() ?: [];
        $settings = $this->syncedSettings($row['stateJson'] ?? null);
        if (empty($settings['playerName'])) {
            // 登録時のプレイヤー名を引き継ぐ（別端末の初期名で上書きしないため）
            $stmt = $this->pdo->prepare('SELECT name FROM user_profile_list WHERE secretId = ?');
            $stmt->execute([$secretId]);
            $name = $stmt->fetchColumn();
            if (is_string($name) && $name !== '') {
                $settings['playerName'] = $name;
            }
        }
        $this->insertSettingsRow($secretId, $settings);
        $owned = self::FREE_MODELS;
        $legacyOwned = json_decode((string) ($row['ownedCars'] ?? '[]'), true);
        if (is_array($legacyOwned)) {
            $owned = array_merge($owned, array_filter($legacyOwned, 'is_string'));
        }
        if (is_array($settings['ownedCars'] ?? null)) {
            $owned = array_merge($owned, array_filter($settings['ownedCars'], 'is_string'));
        }
        if (!empty($row['carModel'])) {
            $owned[] = (string) $row['carModel'];
        }
        $ins = $this->pdo->prepare('INSERT IGNORE INTO owned_cars (secretId, model, acquiredAt) VALUES (?, ?, ?)');
        foreach (array_unique($owned) as $model) {
            if (in_array($model, self::CAR_MODELS, true)) {
                $ins->execute([$secretId, $model, $now]);
            }
        }
        $license = $row['licenseNumber'] ?? ($settings['licenseNumber'] ?? null);
        $first = $row['firstPlayedOn'] ?? ($settings['firstPlayDate'] ?? null);
        $this->pdo->prepare(
            'UPDATE player_state SET licenseNumber = COALESCE(licenseNumber, ?),
                    firstPlayedOn = COALESCE(firstPlayedOn, ?),
                    carModel = COALESCE(carModel, ?)
             WHERE secretId = ?'
        )->execute([
            is_string($license) && preg_match('/^\d{16}$/', $license) ? $license : null,
            is_string($first) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $first) ? $first : null,
            isset($settings['carModel']) && in_array($settings['carModel'], self::CAR_MODELS, true) ? $settings['carModel'] : 'kei',
            $secretId,
        ]);
        $this->migrateLegacyHistory($secretId, $row['stateJson'] ?? null);
        // 免許証番号・初回プレイ日はサーバー側で一度だけ発行して固定する
        // （登録直後で未同期でも公開プロフィールに「－」が出ないように）
        $stmt = $this->pdo->prepare('SELECT licenseNumber, firstPlayedOn FROM player_state WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $cur = $stmt->fetch() ?: [];
        $first = $cur['firstPlayedOn'] ?? date('Y-m-d');
        $license = $cur['licenseNumber'] ?? sprintf(
            '%02d%s%011d0',
            random_int(0, 99),
            substr((string) $first, 2, 2),
            random_int(0, 99999999999)
        );
        $this->pdo->prepare('UPDATE player_state SET licenseNumber = ?, firstPlayedOn = ? WHERE secretId = ?')
            ->execute([$license, $first, $secretId]);
    }

    /** @param array<string,mixed> $settings */
    private function insertSettingsRow(string $secretId, array $settings): void
    {
        $v = $this->settingsValues($settings);
        $cols = array_keys($v);
        $sql = 'INSERT INTO player_settings (secretId, ' . implode(', ', $cols) . ', updatedAt) VALUES (?, '
            . implode(', ', array_fill(0, count($cols), '?')) . ', ?)
            ON DUPLICATE KEY UPDATE secretId = secretId';
        // updatedAt=0 は「まだ本人が設定を保存していない」印（初回ログイン時の身元取り込み判定用）
        $this->pdo->prepare($sql)->execute([$secretId, ...array_values($v), 0]);
    }

    /**
     * 設定の入力を列の値へ整える（許可した項目だけ。実績は含めない）。
     *
     * @param array<string,mixed> $s
     * @return array<string,mixed>
     */
    private function settingsValues(array $s): array
    {
        $plate = is_array($s['plate'] ?? null) ? $s['plate'] : [];
        $opt = is_array($s['carOptions'] ?? null) ? $s['carOptions'] : [];
        $freqs = is_array($s['hornFreqs'] ?? null) ? array_values($s['hornFreqs']) : [];
        $str = static fn (mixed $v, int $len, string $default): string =>
            is_string($v) && $v !== '' ? mb_substr($v, 0, $len) : $default;
        $pick = static fn (mixed $v, array $allowed, string $default): string =>
            in_array($v, $allowed, true) ? $v : $default;
        $int = static fn (mixed $v, int $min, int $max, int $default): int =>
            is_numeric($v) ? max($min, min($max, (int) round((float) $v))) : $default;
        return [
            'playerName' => $str($s['playerName'] ?? null, 64, ''),
            'plateKind' => $pick($plate['kind'] ?? null, ['private', 'commercial', 'kei', 'keiCommercial'], 'private'),
            'plateRegion' => $str($plate['region'] ?? null, 16, '品川'),
            'plateClassNo' => $str($plate['classNo'] ?? null, 8, '300'),
            'plateKana' => $str($plate['kana'] ?? null, 4, 'さ'),
            'plateNumber' => $str($plate['number'] ?? null, 8, '1'),
            'plateIlluminated' => !empty($plate['illuminated']) ? 1 : 0,
            'carColor' => isset($s['carColor']) && preg_match('/^#[0-9a-fA-F]{6}$/', (string) $s['carColor'])
                ? strtolower((string) $s['carColor']) : null,
            'optSmoke' => !empty($opt['smoke']) ? 1 : 0,
            'optFog' => $pick($opt['fog'] ?? null, ['off', 'yellow', 'white'], 'off'),
            'optHead' => $pick($opt['head'] ?? null, ['white', 'halogen', 'yellow'], 'white'),
            'optWheelAspect' => $int($opt['wheelAspect'] ?? null, 35, 65, 55),
            'optWheelMaterial' => $pick($opt['wheelMaterial'] ?? null, ['steel', 'aluminum'], 'aluminum'),
            'optWheelColor' => $pick($opt['wheelColor'] ?? null, ['silver', 'black'], 'silver'),
            'optCaliper' => isset($opt['caliper']) && preg_match('/^#[0-9a-fA-F]{6}$/', (string) $opt['caliper'])
                ? strtolower((string) $opt['caliper']) : '#6b6e73',
            'optRideHeightMm' => $int($opt['rideHeightMm'] ?? null, -50, 50, 0),
            'hornType' => $pick($s['hornType'] ?? null, ['spiral', 'flat'], 'spiral'),
            'hornCount' => $int($s['hornCount'] ?? null, 1, 3, 2),
            'hornFreq1' => $int($freqs[0] ?? null, 300, 1200, 400),
            'hornFreq2' => $int($freqs[1] ?? null, 300, 1200, 500),
            'hornFreq3' => $int($freqs[2] ?? null, 300, 1200, 600),
            'deliveryEnabled' => ($s['deliveryEnabled'] ?? true) === false ? 0 : 1,
            'prefecture' => $str($s['prefecture'] ?? null, 16, '東京都'),
            'tutorialDone' => !empty($s['tutorialDone']) ? 1 : 0,
        ];
    }

    private function migrateLegacyHistory(string $secretId, mixed $stateJson): void
    {
        if (!is_string($stateJson) || $stateJson === '') {
            return;
        }
        $state = json_decode($stateJson, true);
        if (!is_array($state)) {
            return;
        }
        $count = $this->pdo->prepare('SELECT COUNT(*) FROM violations WHERE secretId = ?');
        $count->execute([$secretId]);
        $history = $state['violations']['history'] ?? null;
        if ((int) $count->fetchColumn() === 0 && is_array($history)) {
            $ins = $this->pdo->prepare(
                'INSERT INTO violations (secretId, kind, place, accident, occurredAt) VALUES (?, ?, ?, ?, ?)'
            );
            foreach (array_slice($history, 0, 500) as $e) {
                if (is_array($e) && isset($e['kind'], $e['at'])) {
                    $ins->execute([$secretId, mb_substr((string) $e['kind'], 0, 64),
                        mb_substr((string) ($e['road'] ?? ''), 0, 255), !empty($e['accident']) ? 1 : 0, (int) $e['at']]);
                }
            }
        }
        $count = $this->pdo->prepare('SELECT COUNT(*) FROM job_history WHERE secretId = ?');
        $count->execute([$secretId]);
        $jobs = $state['delivery']['history'] ?? null;
        if ((int) $count->fetchColumn() === 0 && is_array($jobs)) {
            $ins = $this->pdo->prepare(
                'INSERT INTO job_history (secretId, kind, mode, pickupName, dropoffName, routeKm, coins,
                        questBonusCoins, baseCoins, bonusCoins, bonusRate, autoUsed, elapsedSec, violations, accidents, completedAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            foreach (array_slice($jobs, 0, 100) as $e) {
                if (is_array($e) && isset($e['at'])) {
                    $ins->execute([$secretId, mb_substr((string) ($e['kind'] ?? 'delivery'), 0, 16),
                        mb_substr((string) ($e['mode'] ?? 'legal'), 0, 16),
                        mb_substr((string) ($e['pickupName'] ?? ''), 0, 255),
                        mb_substr((string) ($e['dropoffName'] ?? ''), 0, 255),
                        (float) ($e['routeKm'] ?? 0), (int) ($e['totalCoins'] ?? 0),
                        (int) ($e['questBonusCoins'] ?? 0), (int) ($e['baseCoins'] ?? 0),
                        (int) ($e['bonusCoins'] ?? 0), (float) ($e['bonusRate'] ?? 0),
                        !empty($e['autoUsed']) ? 1 : 0, (int) ($e['elapsedSec'] ?? 0),
                        (int) ($e['violations'] ?? 0), (int) ($e['accidents'] ?? 0), (int) $e['at']]);
                }
            }
        }
    }

    /** @return string[] */
    private function ownedModels(string $secretId): array
    {
        $stmt = $this->pdo->prepare('SELECT model FROM owned_cars WHERE secretId = ?');
        $stmt->execute([$secretId]);
        $owned = array_column($stmt->fetchAll(), 'model');
        return array_values(array_unique([...self::FREE_MODELS, ...$owned]));
    }

    /** サーバー側の現在状態（設定・実績・進捗）。クライアントはこれで上書きする */
    public function authoritativeState(string $secretId): array
    {
        $this->ensurePlayerRows($secretId);
        $stmt = $this->pdo->prepare(
            'SELECT ps.*, st.*, st.updatedAt AS settingsUpdatedAt FROM player_state ps
             LEFT JOIN player_settings st ON st.secretId = ps.secretId WHERE ps.secretId = ?'
        );
        $stmt->execute([$secretId]);
        $r = $stmt->fetch() ?: [];
        $owned = $this->ownedModels($secretId);
        $carModel = in_array($r['carModel'] ?? null, self::CAR_MODELS, true) ? $r['carModel'] : 'kei';
        if (!in_array($carModel, $owned, true)) {
            $carModel = 'kei';
        }
        $settings = [
            'playerName' => $r['playerName'] ?? '',
            'carModel' => $carModel,
            'ownedCars' => $owned,
            'plate' => [
                'kind' => $r['plateKind'] ?? 'private',
                'region' => $r['plateRegion'] ?? '品川',
                'classNo' => $r['plateClassNo'] ?? '300',
                'kana' => $r['plateKana'] ?? 'さ',
                'number' => $r['plateNumber'] ?? '1',
                'illuminated' => !empty($r['plateIlluminated']),
            ],
            'carColor' => $r['carColor'] ?? null,
            'carOptions' => [
                'smoke' => !empty($r['optSmoke']),
                'fog' => $r['optFog'] ?? 'off',
                'head' => $r['optHead'] ?? 'white',
                'wheelAspect' => (int) ($r['optWheelAspect'] ?? 55),
                'wheelMaterial' => $r['optWheelMaterial'] ?? 'aluminum',
                'wheelColor' => $r['optWheelColor'] ?? 'silver',
                'caliper' => $r['optCaliper'] ?? '#6b6e73',
                'rideHeightMm' => (int) ($r['optRideHeightMm'] ?? 0),
            ],
            'hornType' => $r['hornType'] ?? 'spiral',
            'hornCount' => (int) ($r['hornCount'] ?? 2),
            'hornFreqs' => [(int) ($r['hornFreq1'] ?? 400), (int) ($r['hornFreq2'] ?? 500), (int) ($r['hornFreq3'] ?? 600)],
            'deliveryEnabled' => ($r['deliveryEnabled'] ?? 1) != 0,
            'firstPlayDate' => $r['firstPlayedOn'] ?? null,
            'licenseNumber' => $r['licenseNumber'] ?? null,
            'prefecture' => $r['prefecture'] ?? '東京都',
            'tutorialDone' => !empty($r['tutorialDone']),
        ];
        $stmt = $this->pdo->prepare(
            'SELECT * FROM job_history WHERE secretId = ? ORDER BY completedAt DESC, id DESC LIMIT 100'
        );
        $stmt->execute([$secretId]);
        $history = array_map(static fn (array $j): array => [
            'kind' => $j['kind'], 'mode' => $j['mode'],
            'routeKm' => (float) $j['routeKm'], 'baseCoins' => (int) $j['baseCoins'],
            'bonusRate' => (float) $j['bonusRate'], 'bonusCoins' => (int) $j['bonusCoins'],
            'autoUsed' => !empty($j['autoUsed']), 'totalCoins' => (int) $j['coins'],
            'questBonusCoins' => (int) $j['questBonusCoins'], 'elapsedSec' => (int) $j['elapsedSec'],
            'violations' => (int) $j['violations'], 'accidents' => (int) $j['accidents'],
            'at' => (int) $j['completedAt'], 'pickupName' => $j['pickupName'], 'dropoffName' => $j['dropoffName'],
            'pickupLat' => isset($j['pickupLat']) ? (float) $j['pickupLat'] : null,
            'pickupLon' => isset($j['pickupLon']) ? (float) $j['pickupLon'] : null,
            'dropoffLat' => isset($j['dropoffLat']) ? (float) $j['dropoffLat'] : null,
            'dropoffLon' => isset($j['dropoffLon']) ? (float) $j['dropoffLon'] : null,
            'acceptedAt' => isset($j['acceptedAt']) ? (int) $j['acceptedAt'] : null,
        ], $stmt->fetchAll());
        $stmt = $this->pdo->prepare(
            'SELECT kind, place, accident, occurredAt FROM violations WHERE secretId = ?
             ORDER BY occurredAt DESC, id DESC LIMIT 500'
        );
        $stmt->execute([$secretId]);
        $counts = [];
        $accidentKinds = [];
        $vHistory = [];
        foreach ($stmt->fetchAll() as $v) {
            $counts[$v['kind']] = ($counts[$v['kind']] ?? 0) + 1;
            if (!empty($v['accident']) && !in_array($v['kind'], $accidentKinds, true)) {
                $accidentKinds[] = $v['kind'];
            }
            $vHistory[] = ['kind' => $v['kind'], 'at' => (int) $v['occurredAt'], 'road' => $v['place'],
                'accident' => !empty($v['accident'])];
        }
        // 累計は履歴500件の窓ではなく全件で数える
        $stmt = $this->pdo->prepare(
            'SELECT kind, accident, COUNT(*) AS n FROM violations WHERE secretId = ? GROUP BY kind, accident'
        );
        $stmt->execute([$secretId]);
        $counts = [];
        $accidentKinds = [];
        foreach ($stmt->fetchAll() as $v) {
            $counts[$v['kind']] = ($counts[$v['kind']] ?? 0) + (int) $v['n'];
            if (!empty($v['accident'])) {
                $accidentKinds[] = $v['kind'];
            }
        }
        return [
            'state' => [
                'settings' => $settings,
                'delivery' => [
                    'coins' => (int) ($r['coins'] ?? 1000),
                    'completed' => (int) ($r['jobsCompleted'] ?? 0),
                    'questProgress' => (int) ($r['questProgress'] ?? 0),
                    'totalEarned' => (int) ($r['totalEarned'] ?? 0),
                    'history' => $history,
                    // 提示中・受注中の仕事（地域再読み込み・再ログイン後の復元用。
                    // 報酬に直結する値はこのサーバー側の値が正で、クライアントの
                    // 保存は地点の詳細（edgeId 等）の表示・継続用に限る）
                    'currentJob' => $this->currentJob($secretId),
                ],
                'violations' => ['counts' => $counts, 'history' => $vHistory, 'accidentKinds' => $accidentKinds],
                'progress' => [
                    'odometerKm' => (float) ($r['odometerKm'] ?? 0),
                    'fuel' => (float) ($r['fuelLevel'] ?? 0.82),
                    'position' => isset($r['posX'], $r['posY'], $r['posZ'], $r['posHeading'])
                        ? ['x' => (float) $r['posX'], 'y' => (float) $r['posY'],
                            'z' => (float) $r['posZ'], 'h' => (float) $r['posHeading']]
                        : null,
                ],
            ],
            'version' => (int) ($r['stateVersion'] ?? 0),
            'updatedAt' => (int) ($r['updatedAt'] ?? 0),
            'settingsUpdatedAt' => (int) ($r['settingsUpdatedAt'] ?? 0),
            'authoritative' => true,
        ];
    }

    /**
     * 設定だけを更新する。実績（コイン・所有車種・完了数・違反歴）は
     * 入力に含まれていても無視する。免許証番号・初回プレイ日は
     * サーバーに未登録のときだけ取り込み、以後は変更できない。
     *
     * @param array<string,mixed> $settings
     */
    public function putSettings(string $secretId, array $settings): array
    {
        $this->ensurePlayerRows($secretId);
        $v = $this->settingsValues($settings);
        $sets = implode(', ', array_map(static fn (string $c): string => "{$c} = ?", array_keys($v)));
        $this->pdo->prepare("UPDATE player_settings SET {$sets}, updatedAt = ? WHERE secretId = ?")
            ->execute([...array_values($v), time(), $secretId]);
        $owned = $this->ownedModels($secretId);
        $carModel = $settings['carModel'] ?? null;
        $license = $settings['licenseNumber'] ?? null;
        $first = $settings['firstPlayDate'] ?? null;
        $this->pdo->prepare(
            'UPDATE player_state SET
                carModel = CASE WHEN ? IS NOT NULL THEN ? ELSE carModel END,
                licenseNumber = COALESCE(licenseNumber, ?),
                firstPlayedOn = COALESCE(firstPlayedOn, ?),
                stateVersion = stateVersion + 1, updatedAt = ?
             WHERE secretId = ?'
        )->execute([
            in_array($carModel, $owned, true) ? $carModel : null,
            in_array($carModel, $owned, true) ? $carModel : null,
            is_string($license) && preg_match('/^\d{16}$/', $license) ? $license : null,
            is_string($first) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $first) ? $first : null,
            time(), $secretId,
        ]);
        if ($v['playerName'] !== '') {
            $this->pdo->prepare('UPDATE user_profile_list SET name = ? WHERE secretId = ?')
                ->execute([$v['playerName'], $secretId]);
        }
        return $this->authoritativeState($secretId);
    }

    /** 台帳つきでコインを増減する（冪等キーで二重計上を防ぐ） */
    private function applyCoinDelta(
        string $secretId,
        int $delta,
        string $reason,
        string $idempotencyKey,
        int $totalEarnedDelta = 0,
    ): array {
        $this->ensurePlayerRows($secretId);
        $key = mb_substr(preg_replace('/[^A-Za-z0-9:_-]/', '', $idempotencyKey) ?: bin2hex(random_bytes(8)), 0, 128);
        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare(
                'SELECT delta, balanceAfter FROM coin_ledger WHERE secretId = ? AND idempotencyKey = ?'
            );
            $stmt->execute([$secretId, $key]);
            $existing = $stmt->fetch();
            if ($existing) {
                $this->pdo->commit();
                return ['coins' => (int) $existing['balanceAfter'], 'delta' => (int) $existing['delta'], 'applied' => false];
            }
            $stmt = $this->pdo->prepare('SELECT coins FROM player_state WHERE secretId = ? FOR UPDATE');
            $stmt->execute([$secretId]);
            $balance = (int) $stmt->fetchColumn() + $delta;
            $this->pdo->prepare(
                'UPDATE player_state SET coins = ?, totalEarned = totalEarned + ?, updatedAt = ? WHERE secretId = ?'
            )->execute([$balance, max(0, $totalEarnedDelta), time(), $secretId]);
            $this->pdo->prepare(
                'INSERT INTO coin_ledger (secretId, idempotencyKey, delta, reason, balanceAfter, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([$secretId, $key, $delta, mb_substr($reason, 0, 64), $balance, time()]);
            $this->pdo->commit();
            return ['coins' => $balance, 'delta' => $delta, 'applied' => true];
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * ログインボーナス（日本時間で1日1回、500コイン）。
     *
     * トークンは30日有効で毎日ログインし直すとは限らないため、実際のログイン時
     * だけでなく「その日最初に開いたとき」にクライアントが呼ぶ形にする。
     * 日付はサーバー時刻を日本時間に直して決め、coin_ledger の冪等キー
     * （login-bonus:YYYY-MM-DD）で二重付与を防ぐので、端末の時計をずらしたり
     * 何度呼んだりしても1日1回しか付かない。
     *
     * @return array{coins:int, bonusCoins:int, granted:bool, day:string}
     */
    public function claimLoginBonus(string $secretId): array
    {
        $day = gmdate('Y-m-d', time() + 9 * 3600);
        try {
            $result = $this->applyCoinDelta(
                $secretId,
                self::LOGIN_BONUS_COINS,
                'login-bonus',
                'login-bonus:' . $day,
                self::LOGIN_BONUS_COINS,
            );
        } catch (\PDOException $e) {
            // 別端末・別タブと同時にその日の初回が重なると、台帳の一意キーで
            // 片方が弾かれる。その場合は付与済みとして現在の残高を返す
            if ((string) $e->getCode() !== '23000') {
                throw $e;
            }
            $result = ['coins' => 0, 'delta' => self::LOGIN_BONUS_COINS, 'applied' => false];
        }
        $coins = (int) $result['coins'];
        if (!$result['applied']) {
            // 付与済みのとき台帳が返すのは付与直後の残高で古いため、現在残高を取り直す
            $stmt = $this->pdo->prepare('SELECT coins FROM player_state WHERE secretId = ?');
            $stmt->execute([$secretId]);
            $coins = (int) $stmt->fetchColumn();
        }
        return [
            'coins' => $coins,
            'bonusCoins' => self::LOGIN_BONUS_COINS,
            'granted' => (bool) $result['applied'],
            'day' => $day,
        ];
    }

    /** 料金の徴収（額はサーバー側で決める。高速料金だけ直線距離から計算し上限を付ける） */
    public function chargeCoins(string $secretId, string $kind, float $distanceM, string $key): array
    {
        if ($kind === 'highway' || $kind === 'highway-other') {
            // 首都高速は直線1kmあたり100コイン、それ以外の高速道路は
            // その25%の25コイン。乗り継いだ場合はクライアントが区間ごとに
            // 区分を分けて申告する。上限は一都三県の端から端の直線でも
            // 収まる値（23区時代は60kmだった）
            $perKm = $kind === 'highway-other' ? 25 : 100;
            $amount = (int) round(max(0.0, min(250000.0, $distanceM)) / 1000 * $perKm);
        } elseif (isset(self::FEES[$kind])) {
            $amount = self::FEES[$kind];
        } else {
            throw new ApiException(400, '不明な料金の種類です');
        }
        if ($amount <= 0) {
            $state = $this->authoritativeState($secretId);
            return ['coins' => $state['state']['delivery']['coins'], 'delta' => 0, 'applied' => false];
        }
        return $this->applyCoinDelta($secretId, -$amount, 'charge:' . $kind, $key);
    }

    /** 運転コイン（サーバー時刻で1分に1回まで。申告だけでは速く稼げない） */
    public function drivingCoin(string $secretId, string $key): array
    {
        $this->ensurePlayerRows($secretId);
        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare('SELECT coins, lastDrivingCoinAt FROM player_state WHERE secretId = ? FOR UPDATE');
            $stmt->execute([$secretId]);
            $row = $stmt->fetch() ?: ['coins' => 1000, 'lastDrivingCoinAt' => 0];
            $now = time();
            if ($now - (int) $row['lastDrivingCoinAt'] < 55) {
                $this->pdo->commit();
                return ['coins' => (int) $row['coins'], 'delta' => 0, 'applied' => false];
            }
            $this->pdo->prepare('UPDATE player_state SET lastDrivingCoinAt = ? WHERE secretId = ?')
                ->execute([$now, $secretId]);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
        return $this->applyCoinDelta($secretId, 1, 'driving', $key, 1);
    }

    /** 車両購入（残高と所有はサーバー側で判定する） */
    public function purchaseCar(string $secretId, string $model): array
    {
        if (!in_array($model, self::CAR_MODELS, true)) {
            throw new ApiException(400, '不明な車種です');
        }
        $this->ensurePlayerRows($secretId);
        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare('SELECT coins FROM player_state WHERE secretId = ? FOR UPDATE');
            $stmt->execute([$secretId]);
            $coins = (int) $stmt->fetchColumn();
            if (in_array($model, $this->ownedModels($secretId), true)) {
                $this->pdo->commit();
                return ['coins' => $coins, 'ownedCars' => $this->ownedModels($secretId), 'applied' => false];
            }
            if ($coins < self::CAR_PRICE) {
                throw new ApiException(409, 'コインが足りません');
            }
            $balance = $coins - self::CAR_PRICE;
            $this->pdo->prepare('UPDATE player_state SET coins = ?, updatedAt = ? WHERE secretId = ?')
                ->execute([$balance, time(), $secretId]);
            $this->pdo->prepare('INSERT INTO owned_cars (secretId, model, acquiredAt) VALUES (?, ?, ?)')
                ->execute([$secretId, $model, time()]);
            $this->pdo->prepare(
                'INSERT INTO coin_ledger (secretId, idempotencyKey, delta, reason, balanceAfter, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([$secretId, 'purchase:' . $model, -self::CAR_PRICE, 'purchase:' . $model, $balance, time()]);
            $this->pdo->commit();
            return ['coins' => $balance, 'ownedCars' => $this->ownedModels($secretId), 'applied' => true];
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }

    /** 違反・事故の記録（追加だけ。削除・書き換えはできない） */
    public function recordViolation(string $secretId, string $kind, string $place, bool $accident): array
    {
        $this->ensurePlayerRows($secretId);
        $allowed = ['速度超過', '信号無視', '一時不停止', '指定方向外進行禁止',
            '通行禁止違反（一方通行の逆走）', '駐車違反'];
        if ($accident) {
            if (!str_starts_with($kind, '交通事故')) {
                throw new ApiException(400, '事故の種類が不正です');
            }
        } elseif (!in_array($kind, $allowed, true)) {
            throw new ApiException(400, '違反の種類が不正です');
        }
        $stmt = $this->pdo->prepare(
            'SELECT COUNT(*) FROM violations WHERE secretId = ? AND occurredAt > ?'
        );
        $stmt->execute([$secretId, (time() - 60) * 1000]);
        if ((int) $stmt->fetchColumn() >= 30) {
            throw new ApiException(429, '違反の記録が多すぎます');
        }
        $this->pdo->prepare(
            'INSERT INTO violations (secretId, kind, place, accident, occurredAt) VALUES (?, ?, ?, ?, ?)'
        )->execute([$secretId, mb_substr($kind, 0, 64), mb_substr($place, 0, 255), $accident ? 1 : 0, time() * 1000]);
        return ['ok' => true];
    }

    /**
     * オドメーター・燃料・現在位置の更新。オドメーターは単調増加で、
     * 前回更新からの経過時間で走れる距離を超える増加は弾く（巻き戻し・水増し防止）。
     *
     * @param array<string,mixed> $input
     */
    public function putProgress(string $secretId, array $input): array
    {
        $this->ensurePlayerRows($secretId);
        $stmt = $this->pdo->prepare(
            'SELECT odometerKm, lastProgressAt FROM player_state WHERE secretId = ?'
        );
        $stmt->execute([$secretId]);
        $row = $stmt->fetch() ?: ['odometerKm' => 0, 'lastProgressAt' => 0];
        $now = time();
        $odo = isset($input['odometerKm']) && is_numeric($input['odometerKm'])
            ? (float) $input['odometerKm'] : (float) $row['odometerKm'];
        $elapsed = max(0, $now - (int) $row['lastProgressAt']);
        $maxDelta = (int) $row['lastProgressAt'] === 0 ? 5.0 : $elapsed * 0.08 + 0.5;
        $odo = max((float) $row['odometerKm'], min($odo, (float) $row['odometerKm'] + $maxDelta));
        $fuel = isset($input['fuel']) && is_numeric($input['fuel'])
            ? max(0.05, min(1.0, (float) $input['fuel'])) : null;
        $pos = is_array($input['position'] ?? null) ? $input['position'] : null;
        $validPos = $pos !== null
            && isset($pos['x'], $pos['y'], $pos['z'], $pos['h'])
            && is_numeric($pos['x']) && is_numeric($pos['y']) && is_numeric($pos['z']) && is_numeric($pos['h'])
            && abs((float) $pos['x']) < self::COORD_LIMIT && abs((float) $pos['z']) < self::COORD_LIMIT
            && (float) $pos['y'] > -10 && (float) $pos['y'] < 200;
        $this->pdo->prepare(
            'UPDATE player_state SET odometerKm = ?,
                    fuelLevel = COALESCE(?, fuelLevel),
                    posX = CASE WHEN ? THEN ? ELSE posX END,
                    posY = CASE WHEN ? THEN ? ELSE posY END,
                    posZ = CASE WHEN ? THEN ? ELSE posZ END,
                    posHeading = CASE WHEN ? THEN ? ELSE posHeading END,
                    lastProgressAt = ?, updatedAt = ?
             WHERE secretId = ?'
        )->execute([
            $odo, $fuel,
            $validPos ? 1 : 0, $validPos ? (float) $pos['x'] : null,
            $validPos ? 1 : 0, $validPos ? (float) $pos['y'] : null,
            $validPos ? 1 : 0, $validPos ? (float) $pos['z'] : null,
            $validPos ? 1 : 0, $validPos ? (float) $pos['h'] : null,
            $now, $now, $secretId,
        ]);
        // 今回増えた分を日別走行距離へ積む（日本時間の日付。行は消さない）
        $deltaKm = $odo - (float) $row['odometerKm'];
        if ($deltaKm > 0) {
            $this->pdo->prepare(
                'INSERT INTO player_distance_daily (secretId, day, distanceKm, updatedAt)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE distanceKm = distanceKm + VALUES(distanceKm), updatedAt = VALUES(updatedAt)'
            )->execute([$secretId, gmdate('Y-m-d', $now + 9 * 3600), $deltaKm, $now]);
        }
        // 招待された側が累計100kmに達したら招待した側へ特典を付ける（1回だけ）
        $this->payInviterBonusIfReached($secretId, $odo);
        return ['odometerKm' => $odo];
    }

    // ---------- 仕事（配達・タクシー） ----------

    /**
     * 提示中（期限内）・受注中・集荷済みの仕事を1件返す（なければ null）。
     * 地域再読み込みや再ログインでクライアントの表示状態が消えても、
     * 仕事自体はここから復元できる。違反・事故件数は受注時刻以降の
     * violations 記録から数える（完了時の報酬計算と同じ数え方）。
     *
     * @return array<string,mixed>|null
     */
    public function currentJob(string $secretId): ?array
    {
        $stmt = $this->pdo->prepare(
            "SELECT * FROM jobs WHERE secretId = ?
             AND (status IN ('accepted', 'picked')
                  OR (status = 'offered' AND expiresAt > ?))
             ORDER BY CASE status WHEN 'picked' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END,
                      id DESC
             LIMIT 1"
        );
        $stmt->execute([$secretId, time()]);
        $job = $stmt->fetch();
        if (!$job) {
            return null;
        }
        $violations = 0;
        $accidents = 0;
        if (!empty($job['acceptedAt'])) {
            $stmt = $this->pdo->prepare(
                'SELECT accident, COUNT(*) AS n FROM violations
                 WHERE secretId = ? AND occurredAt >= ? GROUP BY accident'
            );
            $stmt->execute([$secretId, (int) $job['acceptedAt'] * 1000]);
            foreach ($stmt->fetchAll() as $v) {
                if (!empty($v['accident'])) {
                    $accidents = (int) $v['n'];
                } else {
                    $violations = (int) $v['n'];
                }
            }
        }
        return [
            'id' => (int) $job['id'],
            'kind' => $job['kind'],
            'status' => $job['status'],
            'mode' => $job['mode'],
            'pickupName' => $job['pickupName'],
            'dropoffName' => $job['dropoffName'],
            'pickupX' => (float) $job['pickupX'],
            'pickupZ' => (float) $job['pickupZ'],
            'dropoffX' => (float) $job['dropoffX'],
            'dropoffZ' => (float) $job['dropoffZ'],
            'routeM' => (int) $job['routeM'],
            'baseCoins' => (int) $job['baseCoins'],
            'estSec' => (int) $job['estSec'],
            'targetSec' => (int) $job['targetSec'],
            'offeredAt' => (int) $job['offeredAt'],
            'expiresAt' => (int) $job['expiresAt'],
            'acceptedAt' => isset($job['acceptedAt']) ? (int) $job['acceptedAt'] : null,
            'pickedUpAt' => isset($job['pickedUpAt']) ? (int) $job['pickedUpAt'] : null,
            'autoUsed' => !empty($job['autoUsed']),
            'violations' => $violations,
            'accidents' => $accidents,
        ];
    }

    /**
     * 受注中に自動運転を使ったことの申告。true へだけ進む単調な記録で、
     * 地域再読み込み・再ログイン後も完了時の 70% 減額が効く。
     * 申告しなければ減額されない点は従来の完了時申告と同じだが、
     * 一度申告したら取り消せない分だけ厳しくなる。
     */
    public function reportJobAuto(string $secretId, int $jobId): array
    {
        $this->pdo->prepare(
            "UPDATE jobs SET autoUsed = 1
             WHERE id = ? AND secretId = ? AND status IN ('accepted', 'picked')"
        )->execute([$jobId, $secretId]);
        return ['ok' => true];
    }

    /**
     * 依頼の登録。集荷・配達地点と経路距離はクライアントが道路データから
     * 作るが、基本報酬はサーバーが経路距離から計算し、直線距離との
     * 整合・上限・発行間隔を検証してから記録する。
     *
     * @param array<string,mixed> $input
     */
    public function createJobOffer(string $secretId, array $input): array
    {
        $this->ensurePlayerRows($secretId);
        $kind = ($input['kind'] ?? '') === 'taxi' ? 'taxi' : 'delivery';
        $routeM = (int) round((float) ($input['routeM'] ?? 0));
        $estSec = (int) round((float) ($input['estSec'] ?? 0));
        $px = (float) ($input['pickupX'] ?? 0);
        $pz = (float) ($input['pickupZ'] ?? 0);
        $dx = (float) ($input['dropoffX'] ?? 0);
        $dz = (float) ($input['dropoffZ'] ?? 0);
        $straight = hypot($dx - $px, $dz - $pz);
        if ($routeM < 1000 || $routeM > self::JOB_ROUTE_MAX_M || $estSec < 60 || $estSec > 21600
            || abs($px) > self::COORD_LIMIT || abs($pz) > self::COORD_LIMIT
            || abs($dx) > self::COORD_LIMIT || abs($dz) > self::COORD_LIMIT
            || $routeM < $straight * 0.9 || $routeM > $straight * 4 + 2000) {
            throw new ApiException(400, '依頼の内容が不正です');
        }
        $now = time();
        $stmt = $this->pdo->prepare('SELECT MAX(offeredAt) FROM jobs WHERE secretId = ?');
        $stmt->execute([$secretId]);
        if ($now - (int) $stmt->fetchColumn() < 15) {
            throw new ApiException(429, '依頼の発行間隔が短すぎます');
        }
        $this->pdo->prepare(
            "UPDATE jobs SET status = 'expired', finishedAt = expiresAt
             WHERE secretId = ? AND status = 'offered'"
        )->execute([$secretId]);
        $base = max(100, (int) round($routeM / 10) * 10) * ($kind === 'taxi' ? 3 : 1);
        [$pickupLat, $pickupLon] = self::localToLatLon($px, $pz);
        [$dropoffLat, $dropoffLon] = self::localToLatLon($dx, $dz);
        $this->pdo->prepare(
            'INSERT INTO jobs (secretId, kind, status, pickupName, dropoffName, pickupX, pickupZ,
                    dropoffX, dropoffZ, pickupLat, pickupLon, dropoffLat, dropoffLon,
                    routeM, baseCoins, estSec, offeredAt, expiresAt)
             VALUES (?, ?, \'offered\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([
            $secretId, $kind,
            mb_substr((string) ($input['pickupName'] ?? ''), 0, 255),
            mb_substr((string) ($input['dropoffName'] ?? ''), 0, 255),
            $px, $pz, $dx, $dz, $pickupLat, $pickupLon, $dropoffLat, $dropoffLon,
            $routeM, $base, $estSec, $now, $now + 70,
        ]);
        return ['jobId' => (int) $this->pdo->lastInsertId(), 'baseCoins' => $base, 'expiresAt' => $now + 70];
    }

    /** @return array<string,mixed> */
    private function jobRow(string $secretId, int $jobId, bool $lock = false): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT * FROM jobs WHERE id = ? AND secretId = ?' . ($lock ? ' FOR UPDATE' : '')
        );
        $stmt->execute([$jobId, $secretId]);
        $row = $stmt->fetch();
        if (!$row) {
            throw new ApiException(404, '仕事が見つかりません');
        }
        return $row;
    }

    public function acceptJob(string $secretId, int $jobId, string $mode, int $targetSec, float $playerX, float $playerZ): array
    {
        $this->ensurePlayerRows($secretId);
        $job = $this->jobRow($secretId, $jobId);
        if ($job['status'] !== 'offered' || time() > (int) $job['expiresAt']) {
            if ($job['status'] === 'offered') {
                $this->pdo->prepare(
                    "UPDATE jobs SET status = 'expired', finishedAt = expiresAt WHERE id = ?"
                )->execute([$jobId]);
            }
            throw new ApiException(409, 'この依頼は期限切れです');
        }
        if ($job['kind'] === 'taxi') {
            $stmt = $this->pdo->prepare('SELECT carModel FROM player_state WHERE secretId = ?');
            $stmt->execute([$secretId]);
            if ($mode !== 'legal' || $stmt->fetchColumn() !== 'taxi'
                || !in_array('taxi', $this->ownedModels($secretId), true)) {
                throw new ApiException(400, 'タクシー仕事はタクシー車種で安全運転（法定遵守）でしか受注できません');
            }
        }
        if (!in_array($mode, ['legal', 'time'], true)) {
            throw new ApiException(400, '受注モードが不正です');
        }
        $target = max((int) ((int) $job['estSec'] * 0.5), min((int) $job['estSec'] + 3600, $targetSec));
        $pickupDist = (int) round(hypot((float) $job['pickupX'] - $playerX, (float) $job['pickupZ'] - $playerZ));
        if ($pickupDist > self::COORD_LIMIT * 2) {
            throw new ApiException(400, '現在位置が不正です');
        }
        [$acceptedLat, $acceptedLon] = self::localToLatLon($playerX, $playerZ);
        $this->pdo->prepare(
            "UPDATE jobs SET status = 'accepted', mode = ?, targetSec = ?, pickupDistM = ?, acceptedAt = ?,
                    acceptedX = ?, acceptedZ = ?, acceptedLat = ?, acceptedLon = ?
             WHERE id = ? AND secretId = ? AND status = 'offered'"
        )->execute([$mode, $target, $pickupDist, time(), $playerX, $playerZ,
            $acceptedLat, $acceptedLon, $jobId, $secretId]);
        return ['ok' => true, 'targetSec' => $target];
    }

    public function pickupJob(string $secretId, int $jobId): array
    {
        $job = $this->jobRow($secretId, $jobId);
        if ($job['status'] !== 'accepted') {
            throw new ApiException(409, '受注中の仕事ではありません');
        }
        // 集荷地点まで物理的に走れる時間より速い集荷は受け付けない
        $minSec = (int) $job['pickupDistM'] / 55;
        if (time() - (int) $job['acceptedAt'] < $minSec) {
            throw new ApiException(409, '集荷が早すぎます');
        }
        $this->pdo->prepare("UPDATE jobs SET status = 'picked', pickedUpAt = ? WHERE id = ?")
            ->execute([time(), $jobId]);
        return ['ok' => true];
    }

    public function cancelJob(string $secretId, int $jobId): array
    {
        $now = time();
        $this->pdo->prepare(
            "UPDATE jobs SET status = 'cancelled', cancelledAt = ?, finishedAt = ?
             WHERE id = ? AND secretId = ?
             AND status IN ('offered', 'accepted', 'picked')"
        )->execute([$now, $now, $jobId, $secretId]);
        return ['ok' => true];
    }

    /**
     * 仕事の完了と報酬付与。経過時間・違反件数はサーバー側の記録から数え、
     * 報酬・クエスト・完了数はサーバーが計算して台帳と履歴に残す。
     */
    public function completeJob(string $secretId, int $jobId, bool $autoUsed): array
    {
        $this->ensurePlayerRows($secretId);
        $this->pdo->beginTransaction();
        try {
            $job = $this->jobRow($secretId, $jobId, true);
            if ($job['status'] === 'completed') {
                $this->pdo->commit();
                return $this->jobResult($job, true);
            }
            if ($job['status'] !== 'picked') {
                throw new ApiException(409, '集荷が完了していません');
            }
            $now = time();
            $elapsed = $now - (int) $job['acceptedAt'];
            $minSec = ((int) $job['pickupDistM'] + (int) $job['routeM']) / 55;
            if ($elapsed < $minSec) {
                throw new ApiException(409, '配達が早すぎます');
            }
            $stmt = $this->pdo->prepare(
                'SELECT accident, COUNT(*) AS n FROM violations
                 WHERE secretId = ? AND occurredAt >= ? GROUP BY accident'
            );
            $stmt->execute([$secretId, (int) $job['acceptedAt'] * 1000]);
            $violations = 0;
            $accidents = 0;
            foreach ($stmt->fetchAll() as $v) {
                if (!empty($v['accident'])) {
                    $accidents = (int) $v['n'];
                } else {
                    $violations = (int) $v['n'];
                }
            }
            $base = (int) $job['baseCoins'];
            if ($job['mode'] === 'legal') {
                $bonusRate = max(0, 300 - 5 * ($violations + $accidents * 2)) / 100;
            } else {
                $ratio = (int) $job['targetSec'] > 0 ? $elapsed / (int) $job['targetSec'] : 99;
                $bonusRate = $ratio <= 0.55 ? 2.0 : ($ratio <= 0.7 ? 1.5 : ($ratio <= 0.85 ? 1.0 : ($ratio <= 1 ? 0.5 : 0.0)));
            }
            $bonusCoins = (int) round($base * $bonusRate);
            // 自動運転使用は受注中に申告された記録（reportJobAuto）も含める。
            // 地域再読み込みや再ログインでクライアント側の記憶が消えても、
            // 70% 減額を回避できないようにするため（申告は単調に true へだけ進む）
            $autoUsed = $autoUsed || !empty($job['autoUsed']);
            $total = (int) round(($base + $bonusCoins) * ($autoUsed ? 0.7 : 1));
            $stmt = $this->pdo->prepare(
                'SELECT coins, questProgress, jobsCompleted FROM player_state WHERE secretId = ? FOR UPDATE'
            );
            $stmt->execute([$secretId]);
            $ps = $stmt->fetch() ?: ['coins' => 1000, 'questProgress' => 0, 'jobsCompleted' => 0];
            $quest = (int) $ps['questProgress'] + 1;
            $questBonus = $quest >= self::QUEST_GOAL ? self::QUEST_BONUS : 0;
            if ($questBonus > 0) {
                $quest = 0;
            }
            $balance = (int) $ps['coins'] + $total + $questBonus;
            $this->pdo->prepare(
                'UPDATE player_state SET coins = ?, questProgress = ?, jobsCompleted = jobsCompleted + 1,
                        totalEarned = totalEarned + ?, updatedAt = ? WHERE secretId = ?'
            )->execute([$balance, $quest, $total + $questBonus, $now, $secretId]);
            $this->pdo->prepare(
                "UPDATE jobs SET status = 'completed', isCompleted = 1, completedAt = ?, finishedAt = ?,
                        bonusRate = ?, bonusCoins = ?,
                        totalCoins = ?, questBonusCoins = ?, violations = ?, accidents = ?, autoUsed = ?
                 WHERE id = ?"
            )->execute([$now, $now, $bonusRate, $bonusCoins, $total, $questBonus, $violations, $accidents,
                $autoUsed ? 1 : 0, $jobId]);
            $this->pdo->prepare(
                'INSERT INTO coin_ledger (secretId, idempotencyKey, delta, reason, balanceAfter, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([$secretId, 'job:' . $jobId, $total + $questBonus, 'job:' . $job['kind'], $balance, $now]);
            $this->pdo->prepare(
                'INSERT INTO job_history (secretId, jobId, kind, mode, pickupName, dropoffName,
                        pickupLat, pickupLon, dropoffLat, dropoffLon, acceptedAt, routeKm, coins,
                        questBonusCoins, baseCoins, bonusCoins, bonusRate, autoUsed, elapsedSec, violations, accidents, completedAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([$secretId, $jobId, $job['kind'], $job['mode'], $job['pickupName'], $job['dropoffName'],
                $job['pickupLat'] ?? null, $job['pickupLon'] ?? null,
                $job['dropoffLat'] ?? null, $job['dropoffLon'] ?? null,
                isset($job['acceptedAt']) ? (int) $job['acceptedAt'] : null,
                (int) $job['routeM'] / 1000, $total, $questBonus, $base, $bonusCoins, $bonusRate,
                $autoUsed ? 1 : 0, $elapsed, $violations, $accidents, $now * 1000]);
            $this->pdo->commit();
            $job = array_merge($job, [
                'bonusRate' => $bonusRate, 'bonusCoins' => $bonusCoins, 'totalCoins' => $total,
                'questBonusCoins' => $questBonus, 'violations' => $violations, 'accidents' => $accidents,
                'autoUsed' => $autoUsed ? 1 : 0, 'completedAt' => $now,
            ]);
            $result = $this->jobResult($job, false);
            $result['coins'] = $balance;
            $result['questProgress'] = $quest;
            $result['completed'] = (int) $ps['jobsCompleted'] + 1;
            return $result;
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }

    /** @param array<string,mixed> $job */
    private function jobResult(array $job, bool $already): array
    {
        return [
            'kind' => $job['kind'], 'mode' => $job['mode'],
            'routeKm' => (int) $job['routeM'] / 1000, 'baseCoins' => (int) $job['baseCoins'],
            'bonusRate' => (float) $job['bonusRate'], 'bonusCoins' => (int) $job['bonusCoins'],
            'autoUsed' => !empty($job['autoUsed']), 'totalCoins' => (int) $job['totalCoins'],
            'questBonusCoins' => (int) $job['questBonusCoins'],
            'elapsedSec' => isset($job['completedAt'], $job['acceptedAt'])
                ? (int) $job['completedAt'] - (int) $job['acceptedAt'] : 0,
            'violations' => (int) $job['violations'], 'accidents' => (int) $job['accidents'],
            'alreadyCompleted' => $already,
        ];
    }

    /** ゲームサーバー（イベント報酬・管理画面調整）からの内部付与 */
    public function internalAdjust(string $userId, int $delta, string $reason, string $key): array
    {
        $stmt = $this->pdo->prepare('SELECT secretId FROM user_list WHERE userId = ?');
        $stmt->execute([trim($userId)]);
        $secretId = $stmt->fetchColumn();
        if (!is_string($secretId)) {
            throw new ApiException(404, 'ユーザーが見つかりません');
        }
        if ($delta === 0 || abs($delta) > 10_000_000) {
            throw new ApiException(400, '増減額が不正です');
        }
        return $this->applyCoinDelta($secretId, $delta, $reason, $key, max(0, $delta));
    }
}
