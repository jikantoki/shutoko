# R2 Muse 13: メモリ管理機構の全面刷新

ブランチ `feature/r2-muse-memory`（起点 `4655007`）。編集範囲は
`apps/client/src/game/memoryGuard.ts`、`apps/client/src/game/memory/`、
`tools/test-r2-memory-*.ts`、本書のみ。Game.ts への最終接続は Astra 担当
（接続コードは末尾）。

## 調査結果: 「高性能PCでも約2GBしか使えない」理由

実コード（起点時点）で確認した主因は3つ。

1. **「ヒープ上限の78%」一律制約**（旧 `memoryPressure`）。
   予算は画質別固定値（低750/中1600/高3400/最高3800MB）と上限78%の
   小さい方。上限2GB級の環境では高画質でも約1.6GBで劣化段階1に入り、
   固定予算が意味を持たなかった。逆に上限8GB級でも固定予算3400MBで
   頭打ちになり、余裕があるのに解像度・表示半径が落ちた。
2. **単発サンプル＋単調増加の段階**（Game.ts `checkMemoryBudget`、7.5秒ごと）。
   GC前のゴミを含む `usedJSHeapSize` の一時ピーク1回で劣化が固定化し、
   セッション中は戻らなかった。
3. **ジオメトリ／テクスチャの個数判定**。バイト量を見ていないため、
   小さいテクスチャ多数と大きいテクスチャ少数を区別できなかった。

なお、ブラウザの JS ヒープ上限自体はページから上げられない。
`performance.memory.jsHeapSizeLimit` は端末RAMではなくブラウザが決める
上限で、Safari / Firefox では取得できない。VRAM も取得できない。
本機構は取得不能な値を正確な値として扱わず、実測／推定／取得不能を
区別する（`memory/types.ts`）。

## 実装内容

### 計測（`memory/probe.ts`, `memory/ledger.ts`, `memory/gc.ts`）

- `readHeap()` — `performance.memory` の使用量／総量／上限。非対応は
  `unavailable`（0と混同しない）。
- `measureUserAgentMemory()` — `measureUserAgentSpecificMemory` の
  ラッパ。総量はヒープ等を含むため **performance.memory と加算禁止**
  （二重計上防止）。重いAPIなので低頻度診断用。非対応は unavailable。
- `ResourceLedger` — ArrayBuffer／GPUバッファ／テクスチャ／
  RenderTarget／Canvas／Worker別 の推定バイト量台帳。オブジェクトは
  保持しない（リーク源にしない）。dispose は冪等。ピーク記録付き。
  テクスチャはミップ込み約4/3倍、RTはカラー×MSAA＋深度で推定。
  台帳は内訳推定であり、ヒープ実測へ加算しない。GPU側は別予算と比較。
- `GcStutterAnalyzer` — フレーム跳ね＋ヒープ急落の同時発生から
  GC疑い停止を推定（実測ではない）。手動GCには依存しない。
- プラットフォーム判定（iOS Safari／Android Chrome／WebView／
  Electron／PCブラウザ）。予算安全率の調整だけに使う。

### 適応型予算（`memory/budget.ts`）

- **ソフト予算** = 画質別基準（従来値）。超えたら解放要求のみで画質維持。
- **ハード上限** = ヒープ上限 − 確保量。確保量は
  `clamp(上限×12%, 128MB, 384MB)`。上限700MB→実効572MB（旧546MBと
  同等に守る）、2GB→約1.80GB（旧1.60GB）、4GB→約3.71GB（旧3.20GB）、
  8GB→約7.81GB（旧6.40GB）。小さい上限では守り、大きい上限では使える。
- **実効予算**（劣化判定用）= ソフト予算を、実測上限に余裕がある場合に
  限り `min(ソフト×画質別上限[低1.0/中1.15/高1.45/最高1.5], 上限×60%,
  ハード上限)` まで引き上げ。deviceMemory≤4GB の端末では引き上げない
  （WebView全体で落ちるため）。上限不明環境はプラットフォーム安全率
  （iOS 0.7／WebView 0.8／Android Chrome 0.9／PC・Electron 1.0）で保守側。
- **GPU推定予算**はCPUと別。画質別基準×安全率×端末メモリ係数。
  VRAM実測ではない。
- 互換API `memoryPressure()` も実効予算を使うよう変更済み
  （既存テスト `tools/test-memory-guard.ts` は全合格のまま）。
  これだけでも「上限2GB・高画質・使用1.7GB: 旧段階1→新段階0」
  「上限8GB・高画質・使用4GB: 旧段階1→新段階0」になる（合成検証）。

### 圧迫コントローラ（`memory/pressure.ts`）

`MemoryPressureController.update(sample, budget)` が判定を返す。

- 一時ピークと持続的圧迫を区別: 劣化は実効予算超過が連続3サンプル
  （7.5秒間隔で約22秒）持続した場合のみ。ハード上限97%以上の危険域は
  即時劣化（クラッシュ防止優先、保護は解除していない）。
- 画質を落とす前に reclaimer へ解放要求（30秒に1回まで、時間予算付き）。
- 回復はヒステリシス（圧迫≤0.8）＋連続4サンプル＋クールダウン60秒で
  1段階ずつ復帰。単調増加の解消。
- 直近10分の線形回帰で増加率・ハード上限到達予測・リーク疑い
  （約1.2MB/分以上の持続増加）を検出。履歴は上限付きで際限なく増えない。
- CPU圧迫とGPU圧迫を個別に返し、どちらが逼迫しているか分かる。

### 解放要求（`memory/reclaimer.ts`）

`ReclaimRegistry.register({id, category, reclaim, estimate?})`。
カテゴリは期限切れ／一時バッファ／再生成可能／キャッシュ／画面外／
アップロード待ち／バックグラウンド同時実行数。安いものから優先順に、
目標量・時間予算（既定4ms）内で実行。例外隔離、冪等前提。

### ヒープ削減の具体機構（`memory/pool.ts`）

- `BufferPool` — サイズクラス別の TypedArray 再利用。保持上限付き、
  `trim(level)` で reclaimer 接続可能。合成測定では確保要求1800回に
  対し実確保3回（再利用率99.8%）。タイル統合等の毎フレーム確保を
  置き換えることで確保回数＝GC圧を下げる。
- `BoundedCache` — 件数・バイト・TTL上限付きLRU。Mapの際限ない増加防止。

### リーク検出（`memory/leak.ts`）

`LeakDetector.track(kind, label)` でリスナー／ジオメトリ／マテリアル／
テクスチャ／タイマー／Promise／Worker を数え、`reportSize` で
Map/Set/配列の件数を報告。シーン遷移・ジャンプ前後の
`snapshot`＋`diff` で残存を警告、`monotonicGrowth` で長時間の
単調増加を検出。`residualAfterRelease` で解放後残存を推定。

## 検証（合成条件。実機測定ではない）

`node tools/test-r2-memory-adaptive.ts`（55件、全合格）と
既存 `node tools/test-memory-guard.ts`（全合格）。

- RAM 2/4/8/16/32/64GB相当（ヒープ上限を仮定した合成）で
  実効予算がハード上限以下・下限以上であること。
- APIなし環境、小ヒープ、GPUのみ逼迫、一時ピーク（劣化しない）、
  持続圧迫（劣化する）、危険域即時劣化、回復判定、継続リーク警告、
  長時間走行シミュレーション（安定走行2時間相当で劣化なし）、
  連続ジャンプ5回の残存なし＋解放漏れ検出、プール再利用率99.8%。

数値目標への到達度（正直な評価）:

- 不要な強制画質低下の解消: 予算・判定ロジック上は解消（合成検証済み）。
  Game.ts接続後に実機で確認が必要。
- JSヒープ／ピーク50%削減、GCスタッター80%削減: **未達・未測定**。
  プール／BoundedCache は確保回数を大幅に減らす機構だが、実コードの
  確保箇所を置き換えて初めて効く。常駐データ自体の削減は world/ 側の
  担当範囲であり、本ブランチでは触っていない。
- 低画質スマホ30FPS／高画質GTX1080 1080p60FPS: **未測定**（実機なし）。

## Astra向け統合方法（Game.ts接続コード）

### 1. import 追加（既存 memoryGuard import に足す）

```ts
import {
  MemoryPressureController,
  ReclaimRegistry,
  ResourceLedger,
  adaptiveBudgetFor,
  currentPlatformKind,
  // 既存 import はそのまま
} from './memoryGuard.ts'
```

### 2. フィールド追加（Game.ts 722行付近、`memoryStage` の隣）

```ts
private reclaimRegistry = new ReclaimRegistry()
private memoryController = new MemoryPressureController({ reclaimRegistry: this.reclaimRegistry })
private resourceLedger = new ResourceLedger()
```

初期化時（コンストラクタ等）に解放手段を登録する:

```ts
this.reclaimRegistry.register({
  id: 'json-cache', category: 'regenerable',
  reclaim: () => { releaseJsonCache(); return 0 }, // 推定量が分かるなら返す
})
// タイルキャッシュ・画面外データ・アップロード待ち等も同様に登録。
// BufferPool を使う箇所は trim を tempBuffer として登録する。
```

### 3. `checkMemoryBudget()`（1623行付近）の判定差し替え

既存の段階適用処理（resize・半径縮小・通知・セッションフラグ）は
そのまま使い、判定だけをコントローラに替える:

```ts
private checkMemoryBudget(): void {
  const sample = this.memorySample()
  this.updateMemoryStats(sample)
  if (this.bench || !this.player) return
  const level = budgetLevelFor(settings.quality, this.quality, this.memorySaver)
  const budget = adaptiveBudgetFor({
    level,
    deviceMemoryGb: deviceMemoryGb(),
    heapLimitBytes: sample.heapLimitBytes,
    platform: currentPlatformKind(),
  })
  const decision = this.memoryController.update({
    atMs: performance.now(),
    heapUsedBytes: sample.heapUsedBytes,
    heapLimitBytes: sample.heapLimitBytes,
    gpuEstimatedBytes: this.resourceLedger.snapshot(performance.now()).gpuEstimatedBytes,
    geometries: sample.geometries,
    textures: sample.textures,
  }, budget)
  const stage = decision.stage
  const changed = stage !== this.memoryStage
  this.memoryStage = stage
  this.refreshStreamProfile()
  if (!changed) {
    if (decision.action === 'warn-leak') console.warn('[メモリ]', decision.reason)
    return
  }
  // 以下、既存の段階適用処理をそのまま使う。
  // ただし decision.action === 'recover' の場合は通知文を
  // 「メモリに余裕が戻ったため画質を戻しました」等に替えること。
  // stage>=3 の releaseJsonCache() は reclaimer 登録済みなら二重実行に
  // なるが冪等なので問題ない。気になる場合は削除してよい。
  ...
}
```

注意: 旧コードは `raised` のときだけ適用していた。復帰（recover）でも
resize・半径・MOB配信半径の再適用が必要なため `changed` で見ること。
`resetMemoryStage()` では `this.memoryController.reset()` も呼ぶこと。
ベンチマーク中は従来どおり発動させない（上記ガード維持）。

### 4. 台帳への登録（任意だがGPU判定に必要）

テクスチャ／RT／ジオメトリ生成箇所（world/ 側）で
`resourceLedger.register({kind:'texture', bytes: textureBytes(w,h), label})`
し、dispose 時に返り値を呼ぶ。未登録の間は GPU推定が0になり
GPU逼迫判定は効かない（CPU判定のみで従来以上に安全側）。

### 5. リーク検出（任意）

長距離ジャンプ・シーン遷移の前後で
`leakDetector.snapshot()` → `diff()` を console.warn へ。
開発ビルドのみでよい。

## 残課題

- Game.ts接続（Astra）と実機確認: 高性能PCでの劣化有無、Android WebView
  での OOM 再発有無、iOS Safari のリロード有無。
- 台帳登録を world/ 側の生成・破棄箇所へ広げること（GPUバイト判定の前提）。
- BufferPool をタイル統合等の確保箇所へ適用し、実測でヒープ／GCを比較。
- `measureUserAgentSpecificMemory` の低頻度診断表示（HUD等）への接続。
- Electron 側でヒープ上限を緩める設定（`--max-old-space-size` 相当）は
  electron 担当範囲。本機構は上限が大きいほど使える設計なので相性は良い。
