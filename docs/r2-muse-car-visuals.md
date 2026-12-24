# Muse 19: プレイヤー車両グラフィック・質感・塗装・ライティング・映り込み

担当: Muse 19（Shutoko Drive 第二弾）
ブランチ: `feature/r2-muse-car-visuals`（起点 `4655007652bd69f6c709b0a5c34f9c18814a2634`）
最終統合は Astra。main へはマージしていない。

> AGENTS.md の約束では `docs/vehicles.md` への記載が本来だが、今回の編集範囲では
> 対象外のため本ファイルに集約した。統合時に vehicles.md の「車体への映り込み」節へ
> 要点を移すこと。

## 1. 夜間の黒潰れの原因（実コードで切り分け）

添付スクリーンショット（02:19 東京湾岸道路・内部解像度×0.53・メモリ劣化段階4）で
自車が真っ黒だった主因は、単一のバグではなく次の複合だった。

1. **低画質（lite）で映り込みが完全に消えていた（主因）**
   - `quality.ts` low: `reflectionSize: 0` → `CarReflection` 自体が作られない。
   - `Environment.setLite(true)`: `scene.environment = null`（IBL なし）。
   - `CarFactory.setReflectiveLite(true)`: `clearcoat = 0`、`iridescence = 0`、
     **`envMapIntensity = 0`**。
   - 結果、黒塗装（アルベドほぼ0）は夜間の半球光（hemi 0.9・空色
     (0.29,0.35,0.53)）と月光 0.55 の拡散反射だけになり、形状が消えた。
     前走車が茶色く見えたのは塗装色が明るいため拡散反射が残っていたから。
2. **塗装の金属度 0.12** が拡散反射をさらに沈めていた（塗装は誘電体）。
3. **クリアコート粗さ 0.02** は 64〜256px の反射画像では鏡面ノイズになりやすく、
   中画質以上でも映り込みが「面」として読めにくかった。
4. **反射のフォールバックが無かった**: `CarReflection.texture` は6方向そろうまで
   null で、その間（起動直後・画質切替直後・ジャンプ直後）は映り込みゼロ。
5. 樹脂部品は頂点色 ×0.55、汚れは最大0.8混合で暗化しており、下部が潰れやすかった。
6. ガラス（roughness 0.02・envMapIntensity 2.3・単色）は lite で反射ゼロになり、
   ボディと同じ黒い塊になった。
7. トーンマッピング二重適用・色空間・法線異常は確認されなかった
   （ACES 1回、反射ターゲットは HalfFloat リニア、パネル法線の曲げは正常）。

## 2. 対策の設計

### 2.1 解析環境反射（P0・P2 の核）

新規 `apps/client/src/game/vehicles/carVisuals/carVisuals.ts`。

- シェーダー内で空のグラデーション（天頂/地平線/地面）＋地平線の街明かり帯を
  反射方向から解析計算し、フレネル（F0: 塗装0.045・ガラス0.05・樹脂0.03・
  クロームはアルベド）で重ねる。環境マップ・IBL の有無に依存しないため
  **低画質・lite・メモリ劣化時・反射初期化前でも効く**。
- 夜の地平線・地面は「街灯で照らされた路面・遮音壁・ビルの明かり」を代表する
  明るさにしてある。真っ黒な空だけを映すと黒塗装は潰れるため。
- 黒は黒のまま（正面反射は約0.018リニア）、斜め・縁では6倍以上の映り込みで
  ルーフ・ドア・フェンダーの曲面が読める。自己発光はしていない。
- 動的キューブマップが有効な画質では解析反射を 0.38 倍の補助に下げ、
  二重反射を防ぐ（`setBodyEnvMap` から自動で切り替わる）。
- 拡散側も半球近似の環境光を足し、樹脂・色付き塗装の暗部階調を守る。
- 車体下部は簡易AO（ローカル高さ）で締め、接地感を出す（全画面AOなし）。

### 2.2 街灯の光がボディを流れる（P3・自車専用）

- RoadBuilder の実配置（首都高: 間隔45m・左側・灯具高さ約8.4m・暖色、
  トンネル: 間隔6m・両側・ナトリウム橙）を車体ローカル座標に仮想配置し、
  走行距離の位相で後方へ流す。PointLight は追加していない。
- 鋭い芯（pow240）＋伸びたにじみ（pow28）の線光源近似で、ルーフ・
  ボンネット・ガラス・ドアにハイライトが移動する。接近時に最大、
  通過後は自然に消える（テストで数値確認）。
- 街灯の実位置は RoadBuilder 内部にあり外部公開されていないため、
  位相は走行距離ベースの近似。実位置が公開されれば位相を差し替えられる。

### 2.3 周囲車両ライト（P4）

- `setCarVisualNearbyLights(lights)` で最大4灯（ワールド座標・色・強さ）を
  受け取る。自車ボディ/ガラスに鏡面＋拡散で反映される。
- 全交通の走査はしない。呼び出し側が近傍だけを選別する（統合手順参照）。
- 未接続時は強さ0で、ループは即座に抜ける。

### 2.4 塗装フィニッシュ（P1）

内部APIのみ（UI・セーブ変更なし）。`createBodyMaterial(standalone, { finish })`
または `setPaintFinish(material, finish)`。

| フィニッシュ | 粗さ | 金属度 | クリア層 | フレーク | 特記 |
|---|---|---|---|---|---|
| solid | 0.34 | 0 | 1 | 0 | |
| metallic（既定） | 0.30 | 0 | 1 | 1 | フレークきらめき・オレンジピール |
| pearl | 0.30 | 0 | 1 | 0.55 | 角度で色移り＋虹彩0.22 |
| matte | 0.78 | 0 | 0.04 | 0.15 | 解析反射もぼかす |
| satin | 0.46 | 0 | 0.4 | 0.35 | |
| chrome | 0.07 | 1 | 0 | 0 | アルベドで色付く金属反射 |

- フレークは車体ローカル座標のセルハッシュで、近距離（26m以内）のみ。
  遠距離・低内部解像度ではフェードしてノイズにならない。
- オレンジピールは法線の微細摂動（近距離・高detailのみ）。

### 2.5 ガラス（P5）

- `MeshPhysicalMaterial` 化: クリア層・IOR 1.52・粗さ0.06・わずかな青緑。
  塗装より反射が締まることで窓とボディが分かれる。
- スモーク設定・透明度20%（高画質）・depthWrite の既存仕様は維持。
- lite でも解析反射で街明かりが映る（envMapIntensity は 0.8 に留める）。

### 2.6 素材差別化（P6）

- 樹脂: 暗化係数 0.55→0.72、粗さ0.58、弱い解析反射。
- 汚れ: 最大混合 0.8→0.55（下部の潰れ緩和）。
- ホイール: 粗さ0.42・金属度0.45・自発光 0x2a2a2a→0x141414（灰色浮き防止）、
  解析反射でタイヤ/リムの差を付ける。低画質の簡易タイヤも色を
  0x141518→0x1a1c1f にし、リム光で輪郭を残す。
- 灯火類は既存の発光仕様を維持（レンズ内部構造は車種担当の範囲）。

### 2.7 雨天（P7）

- `setCarVisualEnvironment({ wet, rain })` で、濡れによる粗さ低下
  （×0.42 方向へ段階的）・解析反射の増強・上面の水滴（車体ローカル座標、
  走行風で後方へ流れ、速度で変化、近距離のみ）を反映する。
- 雨が止んだ後の乾燥は、呼び出し側が wet をゆっくり戻すことで表現される
  （Game の wetBlend がその履歴を持つ）。

### 2.8 動的環境反射（P2）

`CarReflection.ts` の改善（API互換）:

- 撮影位置を平滑化し面ごとに追従（継ぎ目の跳びと高速時の遅れを両立）。
  ワープ級の跳び（60m超）は即座に合わせる。
- 近平面 1m→2.2m（自車・近すぎる壁の残像回避）。
- HalfFloat・リニア色空間を明示。256px以上では MSAA 2サンプル。
- 描画状態（描画先・影・クリア色・autoClear）の保存/復元を完全化。
  hide の退避配列は再利用（毎回確保しない）。
- `isReady` / `setFacesPerFrame()` を追加（任意利用）。
- 6方向そろう前は解析環境反射が代替する（2.1）。

### 2.9 車両プレビュー（CarPreview.vue）

- RoomEnvironment をやめ、自動車撮影スタジオ風のソフトボックス環境
  （天井2本の長尺発光面＋左右縦長＋前後面光＋床照り返し）を PMREM 化。
  黒い車でも帯状ハイライトで曲面が読め、白い車は露出1.06で白飛びしない。
- リムライト追加、接地影を少し強く（0.35→0.42）。
- 静止時の再描画削減（dirty フラグ）は維持。ゲーム内も同じ材質基盤を使う。

### 2.10 軽量性（P10）

- 自車専用シェーダー（街灯・周囲灯・水滴・フレーク詳細）は
  `createBodyMaterial(false, { player: true })` のときだけ。
  一般車・リモートは解析反射のみ（detail 0.2）。
- 共有 uniform は全マテリアルで同一オブジェクトを参照（更新1回・確保なし）。
  CPU更新は実測 0.1〜0.2 us/回（bench 参照）。
- プログラムキャッシュキーは自車/一般車・ガラス自車/一般で分離。
- 追加テクスチャなし。追加メモリは uniform とシェーダー文字列のみ。

## 3. Astra 統合手順

必須（これがないと夜度が入らない）:

1. **PlayerCar の独立コミットをそのまま取り込む**（本ブランチの2つ目の
   コミット）。内容はマテリアル生成（player:true）と
   `setNight` → `setCarVisualEnvironment({ night })`、
   `syncObject` → `updateCarVisualsPlayer(x, z, speed, time)` のみ。
   走行物理・入力・衝突には触れていない。

任意（接続すると夕方・トンネル・雨・周囲車両ライトが効く）:

2. `Game.ts` の毎フレーム更新（`this.player.setNight(...)` の直後あたり）で:
   ```ts
   import { setCarVisualEnvironment, setCarVisualNearbyLights } from './vehicles/CarFactory.ts'
   setCarVisualEnvironment({
     night: sky.night,
     sunset: sky.sunset,
     tunnel: this.tunnelBlend,
     wet: this.wetBlend,
     rain: this.rainBlend,
     cloud: this.cloudBlend,
   })
   ```
   ※ PlayerCar 経由の night はトンネル混合済み。Game から渡す場合は
   上記のように分けて渡す方が正確（トンネルで空反射が抑制される）。
3. 周囲車両ライト（P4）: `this.traffic.obstacles` 等から自車近傍
   （目安30m以内）の最大4台を選び、前走車は赤（テール/ブレーキで強さ変化）、
   後続車は暖白（ヘッドライト）、並走車は橙（ウインカー点滅時）として
   `setCarVisualNearbyLights([...])` を毎フレームまたは数フレームに1回呼ぶ。
   配列と要素オブジェクトは再利用すること（確保禁止のため）。
   全交通走査は避け、既存の近傍リスト（obstacles）を使うこと。
4. 塗装フィニッシュUIを付ける場合は `setPaintFinish(bodyMat, finish)` を
   呼ぶだけ（セーブ形式の追加は別途設計）。

競合注意:

- `CarFactory.ts` の材質関連（createBodyMaterial / createGlassMaterial /
  setReflectiveLite / setBodyEnvMap / ホイール材質）のみ変更。
  車両生成API（buildCarModel 等）のシグネチャは不変。
  追加引数はすべて省略可能。
- kei-wagon（パレットSW）のジオメトリ・ライト内部構造には触れていない
  （Muse 22 担当）。材質は全車種共通のため、kei-wagon にも同じ塗装・
  反射が適用される。Muse 22 側で専用材質が必要な場合は
  `createBodyMaterial(false, { finish })` 等の共通APIで受けること。
- `docs/vehicles.md` への転記は統合時に（編集範囲外のため未実施）。

## 4. 検証

### 実施済み

- 型チェック: `vue-tsc` — 既存の借用モジュール起因4件（@capacitor 不足）のみで、
  本変更起因のエラーなし（起点でも同じ4件）。
- クライアント全体の `vite build` は、作業用部分ツリーに `public/` アセットが
  無いため `/icons/icon-192.png` の解決で失敗する（本変更と無関係）。
  車両モジュール単体のバンドル＋実描画は下記テストシーンで確認済み。
  統合時にフルツリーでビルド確認すること。
- `node tools/test-r2-car-visuals-paint.ts` — 全項目OK
  （夜の地平線反射・黒塗装の正面/縁の反射比・夕方/トンネル・街灯ピーク位置・
  フィニッシュ差・濡れ粗さ）。
- `node tools/bench-r2-car-visuals-shader.ts` — シェーダー規模とCPU更新コスト。
- ヘッドレス Chromium（SwiftShader）テストシーンで実描画・シェーダー
  コンパイル確認。同一条件（後方視点・夜・黒・lite）の変更前後:
  中心部平均輝度 11.1 → 24.1、輝度18超の画素 9% → 83%。
  街灯接近時は mean 31.5。色6色（黒/白/銀/赤/青/ダークグレー）、
  車種（one-box/sedan/coupe/minivan/kei/kei-wagon/compact-car/sport-sedan/
  luxury-minivan）、昼/夕/夜/トンネル/雨を同一グリッドで確認。
  ※ テストシーンは検証用ハーネスで、リポジトリには含めていない。

### 未確認（実画面・実機が必要）

- 実ゲーム内での見た目（首都高・湾岸線・高架下・渋滞・高速走行・視点変更・
  車種変更・カスタマイズ画面）と内部解像度 0.5/0.75/1.0/1.5 の実表示。
- GTX 1080 等での追加GPU負荷の実測（推定は bench 出力参照。
  目標 低0.15/中0.3/高0.6/最高1.0ms に対して推定 0.03〜0.35ms）。
- スマホ実機（低画質）でのフレームレート影響。
- CarPreview の実表示（スタジオ環境の見え方）。
- 周囲車両ライトは API のみで、Game 未接続のため実走行では未発火。

## 5. 変更ファイル

- `apps/client/src/game/vehicles/carVisuals/carVisuals.ts`（新規）
- `apps/client/src/game/vehicles/CarFactory.ts`（材質関連のみ）
- `apps/client/src/game/vehicles/CarReflection.ts`
- `apps/client/src/components/CarPreview.vue`
- `apps/client/src/game/vehicles/PlayerCar.ts`（独立コミット・材質/Uniformのみ）
- `tools/test-r2-car-visuals-paint.ts`（新規）
- `tools/bench-r2-car-visuals-shader.ts`（新規）
- `docs/r2-muse-car-visuals.md`（本ファイル）
