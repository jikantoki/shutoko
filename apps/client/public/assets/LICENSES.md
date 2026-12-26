# 外部アセットのライセンス台帳

外部から取り入れたアセット（GLBモデル・PBRテクスチャ・デカール・
スカイボックス）は、追加するたびにここへ1行記録してください。
登録簿（`apps/client/src/game/assets/registry.ts`）の `license` / `source`
とも内容を揃えます。CC0でも記録は省略しないでください。
生成AIで作られた素材は「加工内容・メモ」にその旨を書きます（ストア公開時の申告に使うため）。

| ファイル | 入手元 | 取得日 | ライセンス | 加工内容・メモ |
|---|---|---|---|---|
| models/tree/street-trees.glb | Free Game 3D Assets（https://3d.freegameui.net/）の nature-tree-broadleaf-kit・nature-tree-seasonal-kit・nature-tree-cherry-kit・nature-tree-mediterranean-broadleaf-kit・nature-tree-japan-conifer-kit・town-street-tree-kit | 2026-12-14 | CC0 1.0 | 7樹種を抜き出して1ファイルに統合（tools/assets/build-tree-glb.mjs）。葉アトラス化・樹皮共有・LOD生成・WebP化・イチョウの葉の色相変更・サクラの葉をブナの葉に差し替え。**生成AIで作られた素材を含む**（公開・販売時は各ストアの規約に従って申告） |
| advertising/enoki-icon-original.png.b64 | エノキ電気公式アイコン原本（権利者提供、512×512 PNG を base64 テキストで保存。復号後の SHA-256 は 7b0c4539…def28e） | 2026-12-25 | エノキ電気のブランド素材（自社広告での使用を権利者が指示） | **改変禁止**。描き直し・再生成・模写・配色変更・背景透過・トリミング・縦横比変更・装飾追加はしない。表示サイズ変更と配置のみ。push経路がテキストのみのため base64 保存（中身は原本と同一） |
| advertising/tokienoki-icon-original.jpg.b64 | ボカロP「ときえのき」アイコン原本（権利者提供、240×240 JPEG を base64 テキストで保存。復号後の SHA-256 は 0a5cc7f1…dcf69） | 2026-12-25 | ときえのき本人のブランド素材（自社広告での使用を権利者が指示） | **改変禁止**。描き直し・再生成・模写・配色変更・背景透過・トリミング・縦横比変更・装飾追加はしない。表示サイズ変更と配置のみ。push経路がテキストのみのため base64 保存（中身は原本と同一） |
| textures/ground/hero-sidewalk-detail.webp | Poly Haven https://polyhaven.com/a/brushed_concrete_03 （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Diffuse 1k JPG の輝度を平均0.5へ正規化・低周波を弱めて1024px WebP化（detail変調用）。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-sidewalk-normal.webp | Poly Haven https://polyhaven.com/a/brushed_concrete_03 （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。nor_gl 1k JPG を1024px WebP化。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-sidewalk-rough.webp | Poly Haven https://polyhaven.com/a/brushed_concrete_03 （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Rough 1k JPG を512px化し平均を保って偏差を4倍に拡大して WebP化。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-curb-detail.webp | Poly Haven https://polyhaven.com/a/granular_concrete （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Diffuse 1k JPG の輝度を平均0.5へ正規化・低周波を弱めて512px WebP化（detail変調用）。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-curb-rough.webp | Poly Haven https://polyhaven.com/a/granular_concrete （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Rough 1k JPG を512px化し平均を保って偏差を4倍に拡大して WebP化。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-wall-detail.webp | Poly Haven https://polyhaven.com/a/concrete_wall_006 （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Diffuse 1k JPG の輝度を平均0.5へ正規化・低周波を弱めて1024px WebP化（detail変調用）。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-wall-normal.webp | Poly Haven https://polyhaven.com/a/concrete_wall_006 （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。nor_gl 1k JPG を1024px WebP化。加工は tools/assets/build-hero-pbr.py |
| textures/ground/hero-wall-rough.webp | Poly Haven https://polyhaven.com/a/concrete_wall_006 （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Rough 1k JPG を512px化し平均を保って偏差を4倍に拡大して WebP化。加工は tools/assets/build-hero-pbr.py |
| textures/prop/hero-guardrail-detail.webp | Poly Haven https://polyhaven.com/a/blue_metal_plate （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Diffuse 1k JPG の輝度を平均0.5へ正規化・低周波を弱めて512px WebP化（detail変調用。色は使わない）。加工は tools/assets/build-hero-pbr.py |
| textures/prop/hero-guardrail-normal.webp | Poly Haven https://polyhaven.com/a/blue_metal_plate （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。nor_gl 1k JPG を512px WebP化。加工は tools/assets/build-hero-pbr.py |
| textures/prop/hero-guardrail-rough.webp | Poly Haven https://polyhaven.com/a/blue_metal_plate （公式API経由で取得。ライセンス https://polyhaven.com/license ） | 2026-12-26 | CC0 | G14 hero-surface。Rough 1k JPG を512px化し平均を保って偏差を2倍に拡大して WebP化。加工は tools/assets/build-hero-pbr.py |
