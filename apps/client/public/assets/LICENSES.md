# 外部アセットのライセンス台帳

外部から取り入れたアセット（GLBモデル・PBRテクスチャ・デカール・
スカイボックス）は、追加するたびにここへ1行記録してください。
登録簿（`apps/client/src/game/assets/registry.ts`）の `license` / `source`
とも内容を揃えます。CC0でも記録は省略しないでください。
生成AIで作られた素材は「加工内容・メモ」にその旨を書きます（ストア公開時の申告に使うため）。

| ファイル | 入手元 | 取得日 | ライセンス | 加工内容・メモ |
|---|---|---|---|---|
| models/tree/street-trees.glb | Free Game 3D Assets（https://3d.freegameui.net/）の nature-tree-broadleaf-kit・nature-tree-seasonal-kit・nature-tree-cherry-kit・nature-tree-mediterranean-broadleaf-kit・nature-tree-japan-conifer-kit・town-street-tree-kit | 2026-12-14 | CC0 1.0 | 7樹種を抜き出して1ファイルに統合（tools/assets/build-tree-glb.mjs）。葉アトラス化・樹皮共有・LOD生成・WebP化・イチョウの葉の色相変更・サクラの葉をブナの葉に差し替え。**生成AIで作られた素材を含む**（公開・販売時は各ストアの規約に従って申告） |
