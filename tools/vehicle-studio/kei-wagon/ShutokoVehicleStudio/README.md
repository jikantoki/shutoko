# ShutokoVehicleStudio — スズキ パレットSW (MK21S) 車体原型

shutoko 用軽ワゴン車体を Blender Python（bpy / bmesh / mathutils）で
ゼロベース生成するスクリプト一式。再生成可能・非破壊（モディファイア維持）・
クワッド主体の制御メッシュ。Cube 変形ではなく、複数ステーションの半断面
プロファイルをクワッドでつなぐロフト＋サポートループ＋クリースが基本。

## 使い方（Windows）

```powershell
cd ShutokoVehicleStudio
.\setup.ps1    # Blender 検出とスクリプト構文チェック（インストールはしない）
.\build.ps1    # 車体生成 → output\ 一式
.\render.ps1   # クレイ/白黒銀/ゼブラ/ワイヤー + 写真一致4点 + 接写9点
.\render.ps1 -Quick -Engine EEVEE   # 構図確認用の高速版
```

Blender が PATH に無い場合は `$env:BLENDER_EXE = "C:\...\blender.exe"`。
Linux でも同じコマンドが使える:

```bash
blender --background --factory-startup --python-exit-code 1 --python src/build.py
blender --background output/PaletteSW_Body_Master.blend --python src/render.py -- --quick
python3 tests/test_pure_logic.py   # Blender 不要の純ロジック検証
```

## 出力（output/）

| ファイル | 内容 |
|---|---|
| `PaletteSW_Body_Master.blend` | Mirror/Subdivision/Bevel/Solidify/WeightedNormal を維持した編集用マスター |
| `PaletteSW_Body_Evaluated.blend` | モディファイア適用済み（書き出し・確認用） |
| `PaletteSW_Preview.glb` | 評価済みシーンのプレビュー（Blender glTF Y-up） |
| `PaletteSW_Mounts.json` | ヘッド/テール/フォグ/グリル/プレート/ミラーの輪郭・中心・寸法・奥行き（Blender軸とゲーム軸の両方） |
| `PaletteSW_Validation.json` | 寸法/WB/対称性/法線疑い/穴/重複頂点/縮退面/面数（制御・評価後）/部品BBox |
| `renders/*.png` | 1920×1080、車体が画面幅75–90%の各パス画像 |
| `checkpoints/<日時>/` | 再生成前に退避した旧出力（手動編集を上書きで失わないため） |

`build.ps1 -KeepExisting` で既存マスターがある場合に中止もできる。

## 座標系（重要）

- Blender: **+X=右、−Y=前方、+Z=上方**（Blender慣習）。前バンパー面 Y=−1.70、
  後バンパー面 Y=+1.70、左側 X<0。原点は車体中心直下の地面（Z=0 路面）、単位メートル。
- ゲーム (Three.js): +X=前方、+Y=上方、+Z=右。
- 変換: `three = (−blender_y, blender_z, blender_x)`（`src/config.py` に行列明記）。
- **注意**: ゲーム軸は左手系のため変換行列の行列式は −1（鏡映）。
  メッシュを手変換する場合は三角形の巻き方向反転が必要。
  マウントJSONの座標は変換済み。プレビューGLBは Blender 標準の glTF Y-up で
  ゲーム軸ではない。

## 寸法

カタログ MK21S: 全長3.395 / 全幅1.475 / 全高1.735 / WB2.400 m。
ゲーム暫定として全長3.40・全幅1.478（フェンダー頂点）・全高1.735・WB2.40、
前オーバーハング0.52・後0.48、タイヤは実車165/55R14（外径0.537・幅0.165・14インチ、
トレッド前1.290/後1.280、最低地上高0.150）。
パネルギャップは 4mm（3–5mm範囲、実溝として造形。太い黒線は使わない）。

## 造形工程と担当モジュール

| 工程 | 内容 | モジュール |
|---|---|---|
| A シルエット | 下部/キャビン/ルーフ/ボンネット/前後ガラス/タイヤ基準/アーチ/バンパー輪郭、ルーフ絞り込み、ドア膨らみ、丸コーナー、フェンダー膨らみ、下部回り込み、リアゲート微傾斜 | `dimensions.py` `body_shell.py` `roof.py` `hood.py` `fenders.py` |
| B 曲面 | サポートループ＋クリース＋Subdivision、ドア/バンパーは別オブジェクト | `mesh_utils.py` `surface_utils.py` |
| C フロントバンパー | 下部グリル実開口（上広下狭・丸角・奥行き90mm・フィン実体）、フォグくぼみ（貼り付け禁止） | `front_bumper.py` |
| D ヘッドライト | 取付輪郭＋ハウジングくぼみ＋仮レンズ＋クロームバー | `front_bumper.py` |
| E タイヤハウス | 前後差アーチ（半円禁止: 楕円＋天井フラット）、折り返し、インナータブ | `wheel_arch.py` |
| F ドア | 前ヒンジ/後スライド独立メッシュ、スライドレール実溝（深さ22mm＋金属レール） | `doors.py` `sliding_rails.py` `panel_gaps.py` |
| G リア | リアバンパー、リフレクター凹部、縦長テール取付、テールゲート | `rear_bumper.py` `tailgate.py` |
| H ガラス/ピラー | 曲面ガラス（前・横・クォーター・後）、A/B/C/Dピラー | `windows.py` `pillars.py` |

比率の狙い: 背高・幅狭、短いボンネット、立ったフロントガラス、広いキャビン、
ほぼ垂直リア、スライドドア、縦長テール、横長ヘッドライト＋クロームバー、
大きな下部ハニカム開口。

## 命名

```
PALETTE_SW_ROOT
├─ BODY          Body_Main / Roof / Hood / Fender_FL・FR・RL・RR /
│                Bumper_Front・Rear / Door_FL・FR・RL・RR (+Frame/Handle) /
│                Tailgate / SideSkirt_L・R / WheelArch_* / Pillar_* / Gap_*
├─ GLASS         Windshield / Glass_FL・FR・RL・RR / QuarterGlass_L・R / RearGlass
├─ MOUNTS        Headlight_L・R / Taillight_L・R / Fog_L・R /
│                Grille_Upper・Lower (+ChromeBar) / Mirror_L・R / Plate_Front・Rear
├─ WHEEL_ANCHORS Wheel_FL・FR・RL・RR（Empty、タイヤ外径サイズ表示）
├─ REFERENCE     WheelRef_*_Tyre/Rim（アーチクリアランス確認用）
└─ STUDIO        カメラ（PhotoMatch×4 / Closeup×9 / Studio×2）・照明・床
```

## レンダーパス

`clay` / `studio_white` / `studio_black` / `studio_silver` / `zebra`
（表面反射チェック）/ `wireframe`。既定では全パスを Hero 画角、
銀を写真一致4点＋接写9点＋上面で出力。`--shots` 指定時は指定画角を全パスで出す。
Cycles CPU 既定（64サンプル＋デノイズ）、`--device GPU` で OPTIX/CUDA、EEVEE 切替可
（Blender 5.3 の EEVEE enum 名変更に対応済み）。`--format JPEG` は確認用高速回収向け。AgX＋Medium Contrast で
白飛び/黒潰れを抑制。

## 設計上の判断・既知の割り切り

- ブーリアン不使用。グリル開口はリング同士のクワッド橋渡しで実開口化。
  フォグ/リフレクターはバンパー面に沈むボウル形状で、継ぎ目はリムで隠す
  （評価メッシュでは面同士が交差する。最終モデル化時にブーリアン/再トポロジー要否を判断）。
- Body_Main は右半分モデル＋Mirror。ドア・ガラス・バンパー等は左右別オブジェクト
  （開閉アニメーションと左右非対称部品のため）。
- アーチ開口はロフト下端がアーチ曲線に沿ってせり上がることで開く。
  ホイールハウス内側は暗色タブ＋閉じパネルで塞ぐ。
- キャビン内は暗色タブのみ（内装なし）。ガラス越しの空洞・裏面防止用。
- 仮レンズは凸面プレースホルダ。内部リフレクター/LED造形は次工程。

## 検証

- Blender 不要: `python3 tests/test_pure_logic.py`
  （座標変換、寸法、断面、輪郭、ロフト/グリッド位相、マウントJSON形状）
- Blender 実機: `build.ps1` 後の `PaletteSW_Validation.json` と
  `reports/report-template.md` で記録する。

## ファイル構成

```
setup.ps1 / build.ps1 / render.ps1
src/ config.py dimensions.py coordinates.py mesh_utils.py surface_utils.py
     body_shell.py roof.py hood.py fenders.py front_bumper.py rear_bumper.py
     doors.py sliding_rails.py tailgate.py windows.py pillars.py
     panel_gaps.py wheel_arch.py materials_preview.py cameras.py
     lighting.py validation.py build.py render.py
tests/test_pure_logic.py
reports/ report-template.md
output/  （生成物、checkpoints/ 含む）
```
