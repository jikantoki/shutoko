# Blender 軽ワゴン車体原型（パレットSW MK21S）引き継ぎ資料

shutoko Muse26（2026-12-24）で制作した軽ワゴン車体の Blender 原型の保存・引き継ぎ記録。
スクリプト・寸法・マウント・検証のみをこのブランチ（`feature/blender-kei-wagon-body`）に保存し、
大容量の `.blend` / `.glb` / レンダー画像 / 実車参照写真はリポジトリに入れていない。

## 保存場所

| 内容 | パス |
|---|---|
| 生成スクリプト一式 | `tools/vehicle-studio/kei-wagon/ShutokoVehicleStudio/`（README / setup・build・render.ps1 / src/ / tests/ / reports/） |
| 調査資料 | `tools/vehicle-studio/kei-wagon/research/`（`dimensions.json` / `landmarks.json` / `analysis.md`） |
| マウント・検証JSON（最終生成分） | `tools/vehicle-studio/kei-wagon/mounts/`（`PaletteSW_Mounts.json` / `PaletteSW_Validation.json`） |
| 反復レビュー記録 | `tools/vehicle-studio/kei-wagon/ShutokoVehicleStudio/reports/progress.md` |

生成物（`output/`、`.blend`、`.glb`、レンダー画像、参照写真）は
`tools/vehicle-studio/kei-wagon/.gitignore` で除外している。

## ローカル成果物（リポジトリ外）

- Windows 実機の制作フォルダ: `C:\Users\tokis\ShutokoVehicleStudio`
  （Blender 5.3.1、`output\` に Master / Evaluated `.blend`、Preview `.glb`、
  Mounts / Validation JSON、レンダー一式、checkpoints）
- 最終レンダー回収先（Muse ワークスペース）:
  `~/workspace/your_files/blender-kei-wagon/renders/final2/`
  （クレイ/白/銀 × Hero+写真一致4+接写6 の JPEG、検証/マウントJSON。
  実車写真との比較シートは公開禁止のためローカルのみ）
- スクリプト原稿: `~/workspace/blender-kei-wagon/ShutokoVehicleStudio/`、
  調査原稿: `~/workspace/blender-kei-wagon/research/`

## 制作方法

Blender Python（bpy / bmesh / mathutils）でゼロベース生成する。再生成可能・非破壊
（Mirror / Subdivision / Bevel / Solidify / WeightedNormal を維持した編集用マスター）・
クワッド主体の制御メッシュ。Cube 変形ではなく、複数ステーションの半断面プロファイルを
クワッドでつなぐロフト＋サポートループ＋クリースが基本。ブーリアンは不使用
（グリル開口はリング同士のクワッド橋渡しで実開口化）。

```powershell
cd ShutokoVehicleStudio
.\setup.ps1    # Blender 検出とスクリプト構文チェック（インストールはしない）
.\build.ps1    # 車体生成 → output\ 一式（Master/Evaluated blend、GLB、Mounts/Validation JSON）
.\render.ps1   # クレイ/白黒銀/ゼブラ/ワイヤー + 写真一致4点 + 接写
```

Linux でも可: `blender --background --factory-startup --python-exit-code 1 --python src/build.py`。
Blender 不要の純ロジック検証: `python3 tests/test_pure_logic.py`。

工程と担当モジュール（詳細は ShutokoVehicleStudio/README.md）:

- A シルエット: `dimensions.py` `body_shell.py` `roof.py` `hood.py` `fenders.py`
- B 曲面（サポートループ＋クリース＋Subdiv）: `mesh_utils.py` `surface_utils.py`
- C/D フロントバンパー・下部グリル実開口・フォグくぼみ・ヘッドライト取付: `front_bumper.py`
- E タイヤハウス（前後差アーチ、半円禁止）: `wheel_arch.py`
- F ドア（前ヒンジ/後スライド独立）・スライドレール実溝・パネルギャップ: `doors.py` `sliding_rails.py` `panel_gaps.py`
- G リアバンパー・縦長テール取付・テールゲート: `rear_bumper.py` `tailgate.py`
- H 曲面ガラス・A/B/C/Dピラー: `windows.py` `pillars.py`
- 検証・マウント出力: `validation.py`、カメラ/照明: `cameras.py` `lighting.py`

比率の狙い: 背高・幅狭、短いボンネット、立ったフロントガラス、広いキャビン、
ほぼ垂直リア、スライドドア、縦長テール、横長ヘッドライト＋クロームバー、
大きな下部グリル開口。パネルギャップは 4mm の実溝（太い黒線は使わない）。

## 座標変換（重要）

- Blender: **+X=右、−Y=前方、+Z=上方**。前バンパー面 Y=−1.70、後バンパー面 Y=+1.70、
  左側 X<0。原点は車体中心直下の地面（Z=0 路面）、単位メートル。
- ゲーム (Three.js): +X=前方、+Y=上方、+Z=右。
- 変換: `three = (−blender_y, blender_z, blender_x)`
  （行列は `src/config.py` の `BLENDER_TO_THREE_MATRIX`、変換関数は `src/coordinates.py`）。
- **注意**: ゲーム軸は左手系のため変換行列の行列式は −1（鏡映）。
  メッシュを手変換する場合は三角形の巻き方向反転が必要。
  マウントJSONの座標は Blender 軸とゲーム軸の両方を収録済み。
  プレビューGLBは Blender 標準の glTF Y-up でゲーム軸ではない。

## 寸法

カタログ MK21S（FF）: 全長 3.395 / 全幅 1.475 / 全高 1.735 / WB 2.400 m
（4WD は全高 1.745）。出典・グレード差・推定値は `research/analysis.md` と
`research/dimensions.json`（確認値/算出値/写真推定を区別して記録。
写真特徴点 328 点は `research/landmarks.json`、目視推定であり測量ではない）。

ゲーム暫定として全長 3.40・全幅 1.478（フェンダー頂点）・全高 1.735・WB 2.40、
前オーバーハング 0.52・後 0.48。タイヤは実車 165/55R14
（外径 0.537・幅 0.165・14インチ、トレッド前 1.290 / 後 1.280、最低地上高 0.150）。

## 検証結果（最終生成、反復7）

`mounts/PaletteSW_Validation.json` より:

- 寸法チェック全て OK（0.5% 以内）: 長 3.3991（−0.03%）/ 幅 1.4749（ミラー除く、−0.21%）/
  高 1.7353（+0.02%）/ WB 2.400。実車 FF 比でも長 +0.12% / 幅 +0.47% / 高 +0.02%。
- 制御 6,534 面 / 評価後 127,529 面（タイヤ参照込み）、非多様体 0、縮退 25 面（フェンダー端部）。
- 対称誤差 0.0166 m（対応点のあるサンプルのみ）、minZ 0.1136。
- 純ロジックテスト（座標変換・寸法・断面・輪郭・ロフト/グリッド位相・マウントJSON形状）全 PASS。
- レンダー: Cycles GPU 1920×1080、クレイ/白/銀。クレイでもパレットSWと判別可能
  （背高・短ボンネット・大開口グリル・スライドドア・縦テール・垂直リア）。

反復1〜7の目視欠陥と修正の経緯は `reports/progress.md` に記録
（グリル盾型化の真因、ピラー浮遊、バンパースラブ、ヘッドライト目玉化、
スライドレール二重線、Dピラー三角隙間など）。

## 未達・既知の割り切り

- ハニカムグリルは細格子で代替（六角セル実体なし）。レンズ中心ファンの星型陰影が
  接写で僅かに残る。バンパー部品境界の陰影線が一部残存。
- ホイールは参照用ドーナツ（スポーク無し、本体原型の対象外）。
- フェンダー縮退 25 面、Body_Main 上面境界辺、チューブ部品の開口端は未解消。
- キャビン内は暗色タブのみ（内装なし）。仮レンズは凸面プレースホルダで、
  内部リフレクター/LED造形は未実施。銀塗装は白寄りに見える。
- ワイヤーパスは評価後メッシュ表示（制御メッシュではない）。
- フォグ/リフレクターはバンパー面に沈むボウル形状で、評価メッシュでは面同士が交差する
  （最終モデル化時にブーリアン/再トポロジー要否を判断）。

## 後続（Muse27）引き継ぎ

1. ゲーム組み込み: マウントJSON（`mounts/PaletteSW_Mounts.json`）のゲーム軸座標で
   ヘッド/テール/フォグ/グリル/プレート/ミラーを配置する。メッシュ変換時は
   行列式 −1 のため巻き方向反転を忘れないこと。GLB は glTF Y-up なので
   そのままゲーム軸として使わない。
2. ローポリ化: 評価後 127k 面はゲーム用には過大。制御メッシュ（6.5k 面）起点で
   画質ティア（low=スマホ / mid / high / max）向けに削減・LOD を作る。
   車両は高ポリ＋丸み（~20k tris 目安）が既存方針。
3. 未達の解消優先度: フェンダー縮退面と境界辺の閉塞 → ハニカム実体化 →
   ランプ内部造形 → ホイール実体（スポーク）→ 内装タブの置換。
4. 再生成時は `C:\Users\tokis\ShutokoVehicleStudio` の既存マスターを
   `output/checkpoints/` へ退避する仕組みがある（手動編集を上書きで失わないため）。
   スクリプトを直したら純ロジックテストと Validation JSON の寸法チェックを必ず通す。
5. 実車写真は公開・コミット禁止（参照はローカルのみ）。寸法の出典は
   `research/dimensions.json` の sources を参照。

## 第2ラウンド（v2）: 共通マスターサーフェス方式で全面再構築

前回原型は実車写真との比較で35〜40/100点評価（部品バラバラ・平面的・
ピラー/ガラス接続不良・バンパー乖離・リアゲート未再現・縮退25面・
白飛びで検証困難）。v2では制作方式を根本変更した。

- `src/master_surface.py`: 寸法・基準断面・上面プロファイル・側面幅・
  アーチ・窓/ピラー/ドア配置の単一の真実。全パネルが同じ関数から
  生成され、隣接境界が構造的に一致する（浮き/穴/突き抜けの排除）。
- `src/build_v2.py`: v2生成（Master/Evaluated/Preview glb/Mounts/
  Validation）。寸法誤差0.15%以内、縮退面0、評価面数約18,100。
- `src/render_v2.py` + `src/cameras_v2.py`: 検証環境。13モード
  （中間/ダーク/セミクレイ、白/黒/銀、ゼブラ、MatCap、ワイヤー、
  法線、AO、パネルID、シルエット）×36ビュー、AgX、輝度統計。
- `src/compare_landmarks.py` + `src/landmarks_model.py`: 328特徴点の
  定量比較（写真ごとカメラ推定、調整点/評価点分離、部位別誤差、IoU）。
- `src/validation_v2.py`: メッシュ自動検査（縮退/重複/細長/非多様体/
  境界/浮遊/非対称）。
- 自己評価: `reports/self_eval_v2.md`、進捗・引き継ぎ:
  `reports/progress_v2.md`、定量結果: `reports/compare_v2/`。
- 実行: `build_v2.ps1`（生成）/ `render_v2.ps1`（最終レンダー）。
  大容量blend/GLB/レンダー/実車写真はローカルのみ（コミット禁止）。

## v2仕上げ確認（2026-12-24 夜）

- ENOMAIN `C:\Users\tokis\ShutokoVehicleStudio\output\` に v2 一式
  （Master/Evaluated blend、Preview glb、Mounts/Validation/MeshQuality JSON、
  renders_v2 73枚、checkpoints、v1バックアップ）を確認。src 7ファイルは
  Linux原本とSHA256一致。
- 提出レンダー36点（全体10/写真比較4/品質8/接写14）は renders_v2 に
  全て存在（1920x1080、Cycles GPU）。回収先
  `~/workspace/your_files/blender-kei-wagon/renders/v2_final/`（38枚）。
- 特徴点定量比較（車体幅比、調整点除外）: 平均誤差
  フロント斜め3.65% / リア側面6.40% / 真正面8.96% / 銀リア斜め14.76%。
  目標（平均1.5%以内・最大3%）は未達。IoUはマスク未生成で未算出。
  詳細は `reports/compare_v2/compare_result.md`。
- メッシュ検査: 評価面18,138、縮退/零面積/非多様体/重複面0。
  ただし境界辺（未説明）5,606、重複頂点698、細長三角形1,432、
  対称未対応頂点5.18%（最悪距離4.94mm）。must_pass_ok=false。
  全高最大1.858mはアンテナ含む値（車体1.736m）。
- 自己採点 約58/100（前回35〜40、目標85は未達）。残欠陥:
  前後フェンダー肩のドーム状膨らみ、Aピラー下カウルのフラップ、
  ドア面の平坦さ、グリル枠の角張り、テール黒帯の突出感、
  ヘッドライト帯の黒さ。次工程は断面テンプレート肩部と
  アーチリフトの再設計、カメラ推定の再検証から。

## v3 緊急中間レビュー対応（2026-12-24 深夜）

- ユーザー/Astra評価: v2外観25〜30/100（事故車的変形）。自己採点58は撤回、
  重大破綻が残る限り総合40点上限。
- 真因: v2 `section_rows()` がアーチ形成で断面行を最大約0.42m持ち上げ、
  フェンダードームとクォーター陥没を生んでいた。
- v3 (`src/master_surface_v3.py` + `src/build_v3.py`): 外板を滑らかな
  パラメトリック面として先に構築し、アーチ/グリル/フォグは面から切り出す。
  評価面142,626、縮退0、寸法誤差 幅+0.175%/長+0.147%/高+0.022%。
- P0 6点（前フェンダー/リアクォーター/ボンネット/Aピラー/テール/
  前バンパー）は目視で破綻解消。真横正投影で陥没・膨らみなし。
  残課題: Aピラー上端角の小隙間、ドア面の平坦さ、仮レンズ/参照ホイール、
  特徴点定量比較とIoUのv3再実施。詳細は `reports/progress_v3.md`。
- 成果物はローカル `output/*_v3.*` と `output/renders_v3/`（ENOMAIN GPU）。
  v2は checkpoints に保全。
