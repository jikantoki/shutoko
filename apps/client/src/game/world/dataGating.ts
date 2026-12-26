/**
 * 低画質（lite）でのデータゲーティング判定（Android OOM 対策・Issue #1 項目11）。
 *
 * 背景: 店・施設・看板などの JSON は遅延読み込み＋解放が効いているが、
 * 遅延タスクが走行中に順次走り、それぞれ数MBの JSON 解析と
 * 数百万個の点オブジェクトのグリッド再構築（NearestRoadIndex 等）を
 * 行うため、走行中に100〜200MB級の一時ピークが繰り返し来る。
 * 低画質では表示半径500m・前方優先で、そもそも遠くの分は描かれない。
 *
 * そこで低画質では、見た目の飾りでしかないデータと、既定値で代替できる
 * データは最初から読まない（fetch も JSON 解析もしない）。
 * 中画質以上（lite でないカスタム含む）は従来どおり全部読む。
 *
 * ゲート対象と、消えるもの（いずれも中画質以上、またはカスタムで
 * 軽量シェーダーを切って走り直すと戻る。プレイ中の画質変更では
 * 読み直さないため、戻すには走り直しが要る）:
 *   - extras/bus.json         バス停ポール＋名前入り看板（bus-tiles/ の近傍分）。
 *                             小物POI側のバス停も下記で読まないため、
 *                             低画質ではバス停自体が出ない
 *   - buildings/signs.json    建物名看板（約1.4MB）
 *   - buildings/billboards.json 屋上広告塔（約0.2MB）
 *   - facilities/poi.json     小物POI（ポスト・ベンチ・自販機等、約1.1MB）
 *   - facilities/street-lamps.json 実在の街灯の実位置（P6。低画質は等間隔配置のまま）
 *   - extras/opening-hours.json 営業時間（約1.2MB）。店・施設の明かりは
 *                             既定の営業時間（住宅以外10:00-20:00等）で
 *                             点け消しする。看板自体は消えない
 *   - extras/address.json     住所引き（約1.0MB）。配達・タクシー依頼と
 *                             抜き打ちイベントの場所表示は道路名だけになる
 *
 * ゲートしないもの: 店看板（shops/fronts）、施設看板（facilities/auto）、
 * 駐車場、大型施設外装、にぎやかさ（shops.json 共用）。街の見た目の核と
 * 機能に近いものは低画質でも従来どおり読む。
 *
 * 配線: Game.ts は各ローダーへ画質を渡していないため、画質反映のたびに
 * 必ず呼ばれる RoadBuilder.setLite から setLiteDataGating で状態を入れる
 * （applyQualityEffects は遅延タスクの実行より前に呼ばれる。
 * 省メモリ起動で低画質に強制された場合も lite=true になるため効く）。
 * 実際の遮断は dataCache.loadJsonCached が URL で判定して null を返す。
 * 各ローダーは「データがなければ何も出ない」前提で null を安全に扱う。
 */

/** 低画質で読まないデータの URL パターン（末尾一致。クエリ付きも可） */
const LITE_GATED_PATTERNS: RegExp[] = [
  /(?:^|\/)extras\/bus(?:-\d+)?\.json(?:\?.*)?$/,
  /(?:^|\/)buildings\/signs\.json(?:\?.*)?$/,
  /(?:^|\/)buildings\/billboards\.json(?:\?.*)?$/,
  /(?:^|\/)facilities\/poi\.json(?:\?.*)?$/,
  /(?:^|\/)facilities\/street-lamps\.json(?:\?.*)?$/,
  /(?:^|\/)extras\/opening-hours\.json(?:\?.*)?$/,
  /(?:^|\/)extras\/address\.json(?:\?.*)?$/,
]

/** その URL が低画質ゲーティング対象か（画質によらない純粋判定） */
export function isLiteGatedUrl(url: string): boolean {
  return LITE_GATED_PATTERNS.some((re) => re.test(url))
}

/**
 * lite かつゲート対象なら読まない。lite でなければ常に従来どおり読む。
 * 判定を純粋関数に切り出して tools/test-data-gating.ts で検証する。
 */
export function shouldSkipLiteData(url: string, lite: boolean): boolean {
  return lite && isLiteGatedUrl(url)
}

let liteGating = false

/** 現在の画質が lite かを入れる（RoadBuilder.setLite から呼ばれる） */
export function setLiteDataGating(lite: boolean): void {
  liteGating = lite
}

/** いま低画質ゲーティングが有効か */
export function liteDataGatingEnabled(): boolean {
  return liteGating
}
