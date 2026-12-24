# Muse 07担当「地形・水面・鉄道・環境」調査・実装記録（2026-12-24）

ブランチ `feature/r2-muse-terrain`、共通起点 `4655007`。
担当範囲は `apps/client/src/game/world/` の Environment / Terrain / Water /
Railway / terrainData / waterData / LandUse の7ファイルと本書、
`tools/test-r2-muse-terrain-pending.ts` のみ。画質・密度・描画距離・
更新頻度・見た目（時刻・雨天・水際・地形境界・トンネル開口・鉄道橋）は
変えていない。既存の公開APIは維持し、追加は `Water.pendingWork` /
各 `dispose()` / `terrainData.sampleTileCm` のみ。

## 残作業カウンタ（pendingLoads / loading / pendingWork）の全経路

| 系統 | 増える経路 | 減る経路 | 見つけた問題 |
| --- | --- | --- | --- |
| Environment.pendingLoads | コンストラクタの Water.load、loadLandUse（1回だけ） | 成功・失敗・null すべて finally で減算 | 水面は manifest 読了後に近傍タイル取得・構築が続くのに、その分が未計上だった（最終処理が水面完成前に「完了」扱いになり得る） |
| Water.pending | 近傍タイル取得開始、旧形式の全域分 | 構築開始時、取得失敗時、範囲外破棄時 | **構築キューが予算（8ms）を超えて残った状態で移動すると、範囲外として捨てたキューの pending が残り、そのタイルは二度と取得されなかった**（再現済み: 7タイル中5タイルが永久 pending、戻っても水面が欠けたまま）。取得失敗タイルも中心が1km動くまで再試行されず、waterData 側も失敗結果をキャッシュしていたため再試行自体が効かなかった |
| Terrain.pendingWorkCount | update ごとの生成待ちメッシュタイル数 | 生成予算で消化 | 取得中の詳細タイルが未計上（メッシュ生成待ちが無い瞬間に完了扱い→直後に生成待ちが増える） |
| Terrain.loadingTiles | ensureDataTiles の取得開始 | 成功・失敗とも finally で削除 | リークなし。失敗は10秒後に再試行 |
| Railway.loading | 初期値 true（defer 時も開始前から1） | 成功・失敗とも finally で false | リークなし。ただし構築途中で例外が出ると組み立て途中の部品が残った。dispose 自体が無かった |

対策:

- Water: 範囲外で捨てる構築待ちは pending からも必ず外す。取得完了時点で
  常駐範囲外なら構築しない。取得・構築の失敗は10秒バックオフで再試行
  （中心が動いていなくても再試行時刻で洗い直す）。構築例外は update の
  外へ漏らさない。`pendingWork` を追加し、Environment.pendingWork が
  水面タイル分も数える。
- waterData: 失敗（null）結果をキャッシュに残さない（dataCache.ts の
  loadJsonCached と同じ扱い）。同時呼び出しの共有は維持。タイル
  キャッシュは最近使ったものを破棄から守る（LRU）。
- Terrain: pendingWork = 生成待ちメッシュ + 取得中詳細タイル。
- Environment / Water / Terrain / Railway / LandUse: dispose を追加し、
  破棄後に届いた非同期完了でシーンへ追加しない・復活しないようにした。
  共有テクスチャ（textures.ts のキャッシュ）は捨てない。

注意: pendingWork の単位は系統ごとに違う（地形=メッシュタイル＋詳細
タイル、水面=2kmタイル、鉄道=0/1、環境=読み込み件数＋水面タイル）。
合計だけでタイムアウト原因は断定できない。今回の変更で水面・地形の
残件は正しく数えられるようになるため、最終処理の残件表示は従来より
増えて見える場合がある（早すぎる完了の是正であり、残件の除外ではない）。

## 重複処理の削減（計測は Node 合成データ、実機ではない）

計測条件: Node 24、合成データ（metro 寸法 manifest 6511×4217 等）、
各3〜5回の中央値。実画面・実機の fps / フレーム時間 p95・p99 /
初回表示・正規完了時間は**未測定**（この環境では実データと実画面が
無いため。代替として下記の再現テストと合成計測を実施）。

| 項目 | 変更前 | 変更後 | 根拠 |
| --- | --- | --- | --- |
| Terrain.update 定常（半径3200m、1000回） | 約532ms | 約10ms | 全メッシュタイル約1.1万枚の毎回走査（約0.4ms/回）が主因。破棄半径にかかる格子範囲だけ走査し、範囲外の生成済みは捨てる。詳細タイル先読みの洗い直しも中心200m未満の移動では省略（先読み余裕290m以上を維持） |
| Terrain.sample（10万回、近傍ランダム） | 約14.7ms | 約4.9ms | 直近詳細タイルのキャッシュでキー文字列生成と Map 引きを省略。境界含め2万点で従来計算と完全一致をテスト |
| parseHeightmapBin（詳細タイル200枚、偶数ヘッダ） | 約11.2ms | 約0.43ms | 開始位置が偶数バイトならコピーせず元のバッファを見る。奇数ヘッダは従来どおりコピーして吸収 |
| parseHeightmapBin（従来形式級110MB×3回） | 約265ms | 約0.03ms | 同上。メモリも二重保持が消える |
| Railway 50km級1区間（橋・架線、合成） | 約127ms | 約83ms | 橋脚・電柱位置の線形走査を二分探索化、地面標高は区間の点ごとに1回だけ、タイル部品の直近キャッシュ。残りはジオメトリ生成そのもの |
| Railway 地面標高の引き回数（20km掘割・2000点） | 2813回 | 2714回 | 点2000回＋橋脚候補714回。掘割の擁壁・法面での再引きを除去（ガイドウェイは標高を引かない） |
| LandUse ヤード構築 | 結果同一 | 結果同一 | 安いハッシュ判定を辺の全走査より先にし、辺距離は閾値未満で打ち切り。合成60面では計測ノイズ範囲のため時間の主張はしない（配置数3901で一致を確認） |
| 地形メッシュ構築 | 閉包呼び出し×頂点 | 直接添字 | 勾配計算の式と丸めは従来どおり（頂点色・高さ不変） |

差が出なかった・入れなかったもの:

- Water.buildGeometry の輪郭処理は三角分割が支配的で、面積計算の
  省略では差が出ないため入れていない。
- Railway.update の全タイル走査は、実タイル数での計測ができていない
  ため入れていない（1kmタイル×鉄道のある範囲のみ）。
- fetch のタイムアウト追加は、遅い回線で正規の取得を失敗扱いに
  する恐れがあるため入れていない。取得が永久に返らない場合は
  pending が残り続ける（下記・他担当への依頼参照）。

## シェーダー検証

- 静的検査（専用テスト）: GLSL ES 3.0 予約語を識別子に使っていない、
  空・水面・地形の uniform 宣言と JS 側キーが一致、水面の
  onBeforeCompile 差し替え先チャンクが three の標準シェーダーに存在。
- 実コンパイル: headless Chromium（SwiftShader、WebGL2）で空
  （通常/LITE）・岸際泡帯・水面 WATER_PARS・地形 TERRAIN_GLSL を
  コンパイル＋リンクし、全て成功。three の変換（varying/attribute/
  texture2D、#include 展開）は検証側で同等に置換した。
  MeshStandardMaterial 全体への注入後の実画面コンパイルは未測定
  （統合後の実画面確認で見る範囲）。

## テスト

- `node --experimental-transform-types tools/test-r2-muse-terrain-pending.ts`
  全合格（pending リーク再現シナリオ、失敗再試行、境界一致、dispose、
  シェーダー静的検査）。
- 既存: `tools/test-terrain-tiles.ts`、`tools/test-water.ts`、
  `tools/test-muse-nature.ts` 合格。`tools/test-heights.ts` は
  実データ（heightmap.json）が sparse checkout に無く実行不可
  （データ不在であり本変更とは無関係）。
- `npm run typecheck`（client + server）合格、`npm run build` 合格
  （sparse checkout のため public の icons/images/assets だけ追加展開。
  データ本体は含まないビルド）。

## 残課題・他担当への依頼

1. Game.ts 担当へ: 最終処理の残件内訳表示に水面・地形詳細タイルを
   分けて出すと、60秒打ち切り時の原因切り分けができる。現状は合計のみ。
2. Game.ts / 統合担当へ: Environment.dispose / Terrain.dispose /
   Railway.dispose を追加した。シーン破棄時に呼ぶ配線は Game.ts 側
   （現状は呼ばれていないため、従来どおりリークは残る）。
3. 取得タイムアウト方針は全体で決めるべき事項として依頼する
   （水面・地形・鉄道とも fetch が返らなければ pending が残る。
   個別に短いタイムアウトを入れると遅い回線で欠落が増える）。
4. 実画面確認が必要な範囲: 水際の泡帯、雨天時の水面・濡れた地面、
   時刻遷移（夕焼け・ブルーアワー・夜の街明かり）、地形境界の色の
   継ぎ目、鉄道橋・掘割・トンネル開口、ジャンプ直後の水面・地形の
   揃い方。同一視点の前後比較は実データのある環境で実施すること。
5. 低画質スマホ30fps / 高画質 GTX1080・1080p60fps の実機確認は未測定。
