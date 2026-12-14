# AGENTS.md

このリポジトリで作業する AI・開発者向けの約束です。

- まず `README.md`（目次と開発の約束）を読んでください。詳細は分野別に `docs/` へ分割してあるので、**作業に関係する文書だけ**読めば十分です（世界・建物・店は `docs/world.md`、ページ・操作は `docs/pages-controls.md`、車は `docs/vehicles.md`、道路・交通は `docs/roads-traffic.md`、昼夜・画質・性能は `docs/graphics.md`、開発・データ生成・動かし方は `docs/development.md`）
- **ソースを修正したら、その機能と意図を関係する `docs/` の文書に都度記載してください。** 仕様が変わったものは古い記述を書き換え、矛盾を残さないこと。`README.md` 自体は目次と要点だけに保ち、詳細は `docs/` に書くこと
- データ生成スクリプトを足したら、`docs/development.md` のフォルダ構成と「データを作る」のコマンド一覧にも書いてください
- 高さ（道路・鉄道・水面・地形）は実測ではなくタグ等からの推定です。推定の根拠を関係する文書（主に `docs/roads-traffic.md`）に残してください
- 見た目の調整は実写との比較が基準です。見つけた差分と直し方を関係する文書に残してください
- 外部3Dアセット（GLB・PBRテクスチャ等）を追加するときは `apps/client/public/assets/README.md` の手順に従い、登録簿（`apps/client/src/game/assets/registry.ts`）とライセンス台帳（`apps/client/public/assets/LICENSES.md`）を必ず更新してください
