/**
 * G13/K13: 固定点撮影（スクリーンショット⇔実写比較）の条件定義。
 * K13（2026-12-26）で昼・晴天の条件セット（夏・正午・快晴・乾いた路面）と
 * 横浜港北JCTの固定点、並置コンタクトシート（captureContactSheet.ts）を追加した。
 * 夕方・雨上がりだけでは昼の白飛び・影の濃さ・空の青さ・乾いた路面の色が
 * 検証できないため、同じ固定点を条件セットだけ替えて撮り比べる。
 *
 * 見た目の調整は実写との比較が基準（AGENTS.md）だが、比較のたびに
 * 場所・向き・時刻・天候・画質がずれると「直ったのか、条件が変わった
 * だけなのか」が分からない。ここでは撮影条件を1つの値として定義し、
 * URL クエリで丸ごと再現できるようにする。
 *
 * このモジュールは Three.js / Vue / Game に依存しない純粋な定義と
 * 変換だけを持つ（tools/test-capture-points.ts と
 * tools/qa/capture-points.ts から直接読めるようにするため）。
 * 実際にカメラ・時刻・天候へ適用するのは Game.ts 側の接続
 * （統合担当。接続手順は下記の「Game.ts への接続」参照）。
 *
 * 条件の意味:
 * - lat/lon: カメラ位置（WGS84）。車の置き場所ではない。歩道・河川敷
 *   テラスのような車道でない場所から撮るため、カメラは車から切り離す
 * - carLat/carLon: ストリーミング常駐と道路判定のために車を置く
 *   アンカー（省略時はカメラ位置）。最寄りエッジへの寄せは Game 側
 * - headingDeg: カメラの向き。真北=0、東=90 の方位角（時計回り）
 * - pitchDeg: カメラの俯仰。正=上向き、負=下向き
 * - fovDeg: 垂直画角。実写側の焦点距離に合わせるための値
 *   （スマホ主カメラの縦画角は概ね55〜60度、50mm換算は約27度）
 * - cameraHeightM: アンカー路面（車を置いたエッジの高さ）からの
 *   カメラ高さ。歩行者の目線は約1.6〜1.7m
 * - hour: 表示時刻（0〜24の小数、17.4 = 17:24）。撮影中は止める
 * - weather: 'clear' | 'cloudy' | 'rain' | 'after-rain'。
 *   ゲームの天候（packages/shared/src/weather.ts）は晴れ・曇り・雨の
 *   3つしかなく「雨上がり」は無いため、after-rain は
 *   「曇り空＋雨粒なし＋路面だけ濡れている（wetBlend=1）」へ写す
 *   （weatherBlends 参照）
 * - wet: 路面の濡れ具合 0〜1（Game の wetBlend へ直接入れる想定）
 * - dayOfYear: 季節の通日 1〜365（season.ts の manual 指定）。
 *   夕方の色は日没時刻で決まるため、時刻とセットで固定する
 * - quality: 画質プリセット（quality.ts の QualityLevel）
 * - seed: 乱数の種。既存の QA は Math.random の差し替え
 *   （tools/qa/r3/probe.mjs）と simWorker への種注入
 *   （tools/qa/r3/server.mjs）で固定している。URL に種を残すことで
 *   同じ条件を後から再現できる
 * - roadKind: 車アンカーを寄せるエッジの種類。首都高の点では
 *   'motorway' を指定し、下道へ寄らないようにする
 *
 * 決定性について（正直な限界）:
 * - 固定できる: 場所・向き・画角・表示時刻・季節・天候ブレンド・
 *   濡れ・画質・レンダリング解像度（1固定）・MOB台数（0）・
 *   Math.random（QA プローブ経由）
 * - 固定できない/別途注意: オンラインの他プレイヤーとサーバーMOB
 *   （撮影はオフライン前提）、信号の位相（時刻依存。同じ hour でも
 *   起動からの経過で変わりうる）、水面・花びら・雲のシェーダー時間、
 *   タイルの読み込み完了待ち（撮る前に settle を待つ）、
 *   メモリ劣化段階（段階が上がると表示半径が縮む。記録に残す）
 * - したがって「ピクセル完全一致」は保証しない。保証するのは
 *   構図と光の条件の一致で、動くもの（水・点滅・信号）は
 *   2枚撮って差分で切り分ける（tools/qa/r3/scenario.mjs の shot と
 *   同じ考え方）
 *
 * Game.ts への接続（統合担当向け。ここでは実装しない）:
 * 1. 起動直後（タイル常駐中心を決める前）に decodeCaptureQuery(
 *    location.search) を読む。issues が空でなければ撮影モードに
 *    入らずコンソールへ出す（黙って別の条件で撮らない）
 * 2. tileCenter は captureAnchorXz(params) を最優先にする
 *    （保存位置・新規スポーンより前。spawnPoints.ts と同じ理由で、
 *    読み込み前に決めないと遠い地点の道路が常駐しない）
 * 3. settings へ captureSettingsPatch(params) を当てる
 *    （オフライン・時刻停止・MOB 0・季節 manual・画質・解像度1）。
 *    利用者の保存設定を上書き保存しないこと（撮影は一時条件）
 * 4. ネットワーク構築後、carLat/carLon（無ければ lat/lon）へ
 *    prepareJumpTarget 相当で車を置く。roadKind='motorway' の点は
 *    motorway エッジだけを候補にする。料金は取らない（free）
 * 5. 天候は conn.onWeather を止めてから serverWeather を当て、
 *    cloudBlend/rainBlend/wetBlend は毎フレーム weatherBlends の値へ
 *    固定する（通常更新は目標へ寄せるため、1回入れるだけでは
 *    after-rain の wetBlend が乾く方向へ戻り、cloudBlend も
 *    曇りの目標0.72へ寄ってしまう。オフライン天候は1秒ごとに
 *    書き戻されるため受け口も止める。setConditions と同じ考え方）
 * 6. 時刻は clock.setHour(hour, 0, true) で止め、alwaysDay の
 *    上書き（12時固定）が効かないようにする
 * 7. カメラは updateCamera の後に上書きする: 位置は
 *    lonLatToLocal(lon, lat) と「車アンカー路面の高さ +
 *    cameraHeightM」、向きは captureLookDirection(params)、
 *    fov は fovDeg 固定（速度連動FOVを止める）。撮影中は
 *    ドラッグ・自動復帰・衝突揺れを無効にする
 * 8. HUD・メーター・通知は隠す。動的解像度は止めて scale=1
 *    （prepareForShots と同じ）。traffic/remotes は非表示
 * 9. 周囲の生成が落ち着くまで待ってから撮る。撮った条件
 *    （URL・メモリ段階・表示半径・WebGLレンダラ名）を画像と
 *    セットで記録する。プレビュー描画を出す場合は
 *    「プレビュー（ゲーム画面ではない）」と明記する
 */
import { lonLatToLocal } from '../../../../packages/shared/src/geo.ts'
import type { WeatherKind } from '../../../../packages/shared/src/weather.ts'
import type { QualityLevel } from './quality.ts'

export type CaptureWeather = WeatherKind | 'after-rain'
/** 条件セット id（光の条件の束。場所・向き・画角は固定点側が持つ） */
export type CaptureConditionSetId = 'evening-after-rain' | 'summer-noon-clear'
export type CaptureRoadKind = 'any' | 'surface' | 'motorway'

export const CAPTURE_WEATHERS: readonly CaptureWeather[] = [
  'clear',
  'cloudy',
  'rain',
  'after-rain',
]
export const CAPTURE_QUALITIES: readonly QualityLevel[] = ['low', 'mid', 'high', 'ultra']
export const CAPTURE_ROAD_KINDS: readonly CaptureRoadKind[] = ['any', 'surface', 'motorway']

/** 解決済みの撮影条件（URL・設定パッチの元になる値） */
export interface CaptureParams {
  /** 固定点の id（自由指定の撮影では null） */
  pointId: string | null
  /** 条件セット id（個別指定で条件セットから外れた場合は null） */
  conditionSet: CaptureConditionSetId | null
  lat: number
  lon: number
  /** 車アンカー（null ならカメラ位置を使う） */
  carLat: number | null
  carLon: number | null
  headingDeg: number
  pitchDeg: number
  fovDeg: number
  cameraHeightM: number
  hour: number
  weather: CaptureWeather
  wet: number
  dayOfYear: number
  quality: QualityLevel
  seed: number
  roadKind: CaptureRoadKind
}

/** 固定点の定義（条件＋実写比較のための注記） */
export interface CapturePoint extends Omit<CaptureParams, 'pointId'> {
  id: string
  label: string
  /** 座標の出どころ。'repo' はリポジトリ内の既存座標、'approx' は概ねの位置 */
  coordSource: 'repo' | 'approx'
  /** 座標の根拠と、ずれている場合の直し方 */
  coordNote: string
  /** 実写側で何を・どこから撮るか（構図合わせの手がかり） */
  photoNote: string
  /** この地点で特に見る「嘘っぽさ」チェック */
  looksFakeChecks: readonly string[]
}

/**
 * 固定点の既定条件。夕方17時台・雨上がり・秋（通日290 = 10月17日ごろ、
 * 東京の日没は17時ごろ）で統一し、地点間の条件差を消す。
 * 画質は高（GTX 1080目安）を基準にし、最高は URL の q=ultra で切り替える。
 */
export const CAPTURE_DEFAULTS = {
  hour: 17.4,
  weather: 'after-rain' as CaptureWeather,
  wet: 1,
  dayOfYear: 290,
  quality: 'high' as QualityLevel,
  fovDeg: 55,
  pitchDeg: -3,
  cameraHeightM: 1.7,
  seed: 20261226,
  roadKind: 'any' as CaptureRoadKind,
} as const

export interface CaptureConditionSet {
  id: CaptureConditionSetId
  label: string
  hour: number
  weather: CaptureWeather
  wet: number
  dayOfYear: number
  /** この条件で特に見るもの */
  note: string
}

/**
 * 条件セット一覧。固定点の既定は evening-after-rain（G13）。
 * summer-noon-clear（K13）は夏（通日196 = 7月15日ごろ）・正午12:00・
 * 快晴・乾いた路面（wet=0）で、昼の白飛び・影・空・乾いた舗装の色を見る。
 * 画角・カメラ高さ・画質・種は固定点側の値をそのまま使う（条件差を光だけにする）。
 */
export const CAPTURE_CONDITION_SETS: readonly CaptureConditionSet[] = [
  {
    id: 'evening-after-rain',
    label: '夕方・雨上がり',
    hour: CAPTURE_DEFAULTS.hour,
    weather: CAPTURE_DEFAULTS.weather,
    wet: CAPTURE_DEFAULTS.wet,
    dayOfYear: CAPTURE_DEFAULTS.dayOfYear,
    note: '17:24・曇り空＋濡れた路面。店明かりと反射、暖色と青の分離を見る',
  },
  {
    id: 'summer-noon-clear',
    label: '夏・正午・快晴',
    hour: 12,
    weather: 'clear',
    wet: 0,
    dayOfYear: 196,
    note: '12:00・快晴・乾いた路面。白壁・看板の白飛び、影の濃さと向き、空の青さ、乾いた舗装・植栽の色を見る',
  },
]

export function captureConditionSetById(id: string): CaptureConditionSet | null {
  return CAPTURE_CONDITION_SETS.find((c) => c.id === id) ?? null
}

/** 条件セットを当てる（光の4値だけを替え、場所・向き・画角・画質は保つ） */
export function applyCaptureConditionSet(
  p: CaptureParams,
  setId: CaptureConditionSetId,
): CaptureParams {
  const set = captureConditionSetById(setId)
  if (!set) throw new Error(`未知の条件セット: ${setId}`)
  return {
    ...p,
    conditionSet: set.id,
    hour: set.hour,
    weather: set.weather,
    wet: set.wet,
    dayOfYear: set.dayOfYear,
  }
}

const base = {
  conditionSet: 'evening-after-rain' as CaptureConditionSetId,
  carLat: null,
  carLon: null,
  hour: CAPTURE_DEFAULTS.hour,
  weather: CAPTURE_DEFAULTS.weather,
  wet: CAPTURE_DEFAULTS.wet,
  dayOfYear: CAPTURE_DEFAULTS.dayOfYear,
  quality: CAPTURE_DEFAULTS.quality,
  fovDeg: CAPTURE_DEFAULTS.fovDeg,
  pitchDeg: CAPTURE_DEFAULTS.pitchDeg,
  cameraHeightM: CAPTURE_DEFAULTS.cameraHeightM,
  seed: CAPTURE_DEFAULTS.seed,
  roadKind: CAPTURE_DEFAULTS.roadKind,
} as const

/**
 * 固定点一覧。座標はこの作業環境に地図データ（apps/client/public/data）
 * が無いため OSM 実データでは未照合で、全件 approx として扱う。
 * リポジトリ内の既存座標（landmarkRegistry.ts・spawnPoints.ts）に
 * 近いものは coordNote にその旨を書いた。ただし landmarkRegistry の
 * 一部座標は実位置と大きくずれているものがある（丸ビル・和光等を
 * 確認済み）ため、登録簿の値をそのまま正とはしない。
 * 精密化の手順: 実写の撮影位置を地図アプリで特定し、その緯度経度で
 * lat/lon と headingDeg を書き換え、coordSource を 'repo' にして
 * 根拠を coordNote に残す。ゲーム内で車を置いて
 * localToLonLat(player.position) を読む方法でもよい。
 */
export const CAPTURE_POINTS: readonly CapturePoint[] = [
  {
    ...base,
    id: 'marunouchi-nakadori',
    label: '丸の内仲通り',
    lat: 35.6808,
    lon: 139.7635,
    headingDeg: 0,
    coordSource: 'approx',
    coordNote:
      '概ねの位置（±100m級）。原点（35.6795, 139.7625）と行幸通りスポーン（35.68269, 139.761028）の東側、仲通りの南北軸上を想定。実写の撮影位置で要精密化',
    photoNote: '仲通りを北向きに、両側の街路樹と低層の店先・高層の壁面が入る構図。夕方の店明かりと濡れた石畳・舗装の反射を見る',
    looksFakeChecks: [
      '街路樹の間隔・樹冠の大きさが均一すぎないか',
      '店先ガラスの明かりが白飛びせず、店内の奥行きが見えるか',
      '濡れた舗装の反射が鏡面すぎず、街灯・店明かりが縦に伸びるか',
      '高層壁面の窓明かりの点灯率が夕方らしくまばらか',
    ],
  },
  {
    ...base,
    id: 'ginza-chuo',
    label: '銀座中央通り',
    lat: 35.6709,
    lon: 139.7649,
    headingDeg: 345,
    pitchDeg: -2,
    quality: 'ultra',
    coordSource: 'approx',
    coordNote:
      '銀座三越の登録座標（landmarkRegistry.ts: 35.671, 139.765）の南側、中央通り上を想定した概ねの位置（±50m級）。四丁目交差点を北北西に見る',
    photoNote: '中央通りを北北西向きに、四丁目交差点と両側の百貨店・ブランド店の壁面が入る構図。看板・袖看板の密度と発光を見る',
    looksFakeChecks: [
      '看板・袖看板が過密でなく、実物の間隔・大きさに節度があるか',
      'ブランド店のガラス面が単色の板にならず、店内の明かりと反射が両立するか',
      '濡れたアスファルトに看板色がにじんで映るか（鏡像になっていないか）',
      '歩道の舗装・街路樹・街灯の繰り返しが目立たないか',
    ],
  },
  {
    ...base,
    id: 'jimbocho-suzuran',
    label: '神保町すずらん通り',
    lat: 35.6946,
    lon: 139.7587,
    headingDeg: 90,
    pitchDeg: -2,
    cameraHeightM: 1.6,
    coordSource: 'approx',
    coordNote: '概ねの位置（±80m級）。神保町交差点の南、すずらん通りの東西軸上を想定。実写の撮影位置で要精密化',
    photoNote: 'すずらん通りを東向きに、低層の書店・飲食店が連なる構図。細い通りでの店先・看板・電線まわりの密度を見る',
    looksFakeChecks: [
      '低層建物の階高・看板帯の位置が実物らしいか（1階だけ背が高くないか）',
      '店先のシャッター・日よけ・袖看板が営業時間と合っているか',
      '細い通りで空の見え方・建物の圧迫感が実写と合うか',
      '路面の濡れと店明かりの反射が細い通りでも破綻しないか',
    ],
  },
  {
    ...base,
    id: 'yanaka-yomise',
    label: '谷中よみせ通り',
    lat: 35.7273,
    lon: 139.7689,
    headingDeg: 262,
    cameraHeightM: 1.6,
    coordSource: 'approx',
    coordNote:
      '日暮里駅の登録座標（landmarkRegistry.ts: 35.7284, 139.7714）の西側、よみせ通り上を想定した概ねの位置（±80m級）。西向き（夕日方向）',
    photoNote: 'よみせ通りを西向きに、低層の商店と住宅が混ざる下町らしい構図。夕日の逆光と店明かりの両立を見る',
    looksFakeChecks: [
      '低層密集の屋根形状・色が均一な箱の繰り返しになっていないか',
      '逆光で建物が真っ黒に潰れず、空との明暗差が実写らしいか',
      '電柱・電線・小物の密度が実物の節度に収まるか',
      '店明かりの暖色と夕空の色が喧嘩していないか',
    ],
  },
  {
    ...base,
    id: 'monzen-nakacho',
    label: '門前仲町',
    lat: 35.6721,
    lon: 139.7958,
    headingDeg: 82,
    pitchDeg: -2,
    coordSource: 'approx',
    coordNote:
      '門前仲町駅の登録座標（landmarkRegistry.ts: 35.672, 139.796）付近、永代通り上を想定した概ねの位置（±60m級）。東向き',
    photoNote: '永代通りを東向きに、交差点と両側の中層ビル・店先が入る構図。幹線道路の標識・信号・街灯の並びを見る',
    looksFakeChecks: [
      '青看板・信号・街灯の大きさと間隔が実物らしいか',
      '中層ビルの窓明かり・看板帯が夕方らしく点いているか',
      '濡れた幹線道路の車線標示が反射で消えたり光りすぎたりしないか',
      '交差点の床・横断歩道の明るさが周囲と浮いていないか',
    ],
  },
  {
    ...base,
    id: 'jiyugaoka',
    label: '自由が丘',
    lat: 35.6069,
    lon: 139.6686,
    headingDeg: 8,
    pitchDeg: -2,
    cameraHeightM: 1.6,
    coordSource: 'approx',
    coordNote:
      '自由が丘駅の登録座標（landmarkRegistry.ts: 35.6075, 139.6688）の南側、駅前商業地を想定した概ねの位置（±60m級）。北向き',
    photoNote: '駅南側の商業地を北向きに、低層の店と街路樹が入る構図。郊外の商業地らしい明るさと密度を見る',
    looksFakeChecks: [
      '低層店舗のファサードが均一な箱にならず、店ごとの差が見えるか',
      '街路樹・植栽の緑が夕方の色で沈みすぎないか',
      '看板の発光が都心ほど強くなく、住宅地との境目らしいか',
      '歩道と車道の境界・小物の置き方が自然か',
    ],
  },
  {
    ...base,
    id: 'sumida-terrace',
    label: '隅田川テラス',
    lat: 35.7106,
    lon: 139.7969,
    carLat: 35.7106,
    carLon: 139.7958,
    headingDeg: 18,
    pitchDeg: -2,
    cameraHeightM: 2,
    coordSource: 'approx',
    coordNote:
      '概ねの位置（±80m級）。吾妻橋付近の西岸テラス上を想定。カメラは車道でないため車アンカー（carLat/carLon）を西側の道路側に分けた。実写の撮影位置で要精密化',
    photoNote: 'テラスから北北東向きに、川面・対岸・橋が入る構図。水面の映り込みと護岸の境界を見る',
    looksFakeChecks: [
      '水面が均一な青い板にならず、空・街明かりの映り込みが縦に伸びるか',
      '護岸と水面の境界が不自然に鋭くないか（泡帯・汚れの有無）',
      '対岸の建物・橋の明かりが水面ににじむか',
      'テラスの舗装・手すり・街灯が実物の節度に収まるか',
    ],
  },
  {
    ...base,
    id: 'tatsumi-expressway',
    label: '首都高辰巳付近',
    lat: 35.6458,
    lon: 139.8048,
    headingDeg: 96,
    pitchDeg: -2,
    cameraHeightM: 3,
    quality: 'ultra',
    roadKind: 'motorway',
    coordSource: 'approx',
    coordNote:
      '概ねの位置（±150m級）。辰巳JCT付近の湾岸線本線上を想定。車アンカーは motorway エッジだけに寄せる前提で、下道へ寄った場合は座標の精密化が必要',
    photoNote: '湾岸線を東向きに、高架の床版・防音壁・案内標識と遠景の湾岸の明かりが入る構図。高速らしい視界の開け方を見る',
    looksFakeChecks: [
      '防音壁・ガードレール・標識の大きさと繰り返しが実物らしいか',
      '高架下・側道との高さ関係が破綻していないか',
      '濡れた高速路面の反射と車線標示の見え方が自然か',
      '遠景の建物・明かりが霧で消えすぎず、湾岸らしい開け方か',
    ],
  },
  {
    ...base,
    id: 'yokohama-kohoku-jct',
    label: '横浜港北JCT',
    lat: 35.5174,
    lon: 139.5924,
    headingDeg: 140,
    pitchDeg: -4,
    cameraHeightM: 8,
    quality: 'ultra',
    roadKind: 'motorway',
    coordSource: 'approx',
    coordNote:
      '概ねの位置（±300m級）。横浜市都筑区川向町、第三京浜・港北ICと同位置の横浜港北JCT（首都高神奈川7号横浜北線・横浜北西線との接続部）付近を想定した概算座標で、OSM実データ・現地では未照合。収録範囲は metro-expanded（神奈川4市＝川崎・横浜・相模原・大和を含む。docs/development.md）なので範囲内のはずだが、この座標付近の道路・建物タイルが実際に生成・配信されているかは未確認。車アンカーは motorway エッジだけに寄せる前提で、下道へ寄った場合は座標の精密化が必要。なお jctSigns.ts の「江北（Kohoku）」は足立区の江北JCTで別物',
    photoNote:
      'JCTのランプが重なる構図を南東向きに。高速道路上では実写を撮れない（立入・停車禁止）ため、参照画像は本人が公道から撮った写真か、国土地理院の空中写真（出典明示）だけを使う。ストリートビューのスクレイピングはしない',
    looksFakeChecks: [
      'ランプの高さ関係・重なり順が実物らしいか（上下が逆転していないか）',
      '昼の快晴でコンクリート床版・防音壁が白飛びせず、影が濃すぎないか',
      '案内標識・分岐の矢印・車線標示が昼でも読めるか',
      '周辺の住宅・植栽・丘陵の緑が夏の昼らしく、郊外らしい密度か',
    ],
  },
]

export function capturePointById(id: string): CapturePoint | null {
  return CAPTURE_POINTS.find((p) => p.id === id) ?? null
}

/** 固定点 → 解決済み条件（注記を落とす） */
export function captureParamsOf(point: CapturePoint): CaptureParams {
  const { id, label: _label, coordSource: _s, coordNote: _n, photoNote: _p, looksFakeChecks: _c, ...rest } =
    point
  return { pointId: id, ...rest }
}

/** 自由指定撮影の既定条件（丸の内仲通りの位置・既定の光） */
export function defaultCaptureParams(): CaptureParams {
  return captureParamsOf(CAPTURE_POINTS[0])
}

// ---------------------------------------------------------------------------
// 検証
// ---------------------------------------------------------------------------

const RANGES = {
  lat: [30, 46],
  lon: [129, 146],
  headingDeg: [0, 360],
  pitchDeg: [-60, 60],
  fovDeg: [20, 100],
  cameraHeightM: [0.3, 60],
  hour: [0, 24],
  wet: [0, 1],
  dayOfYear: [1, 365],
} as const

/** 条件の妥当性チェック。問題があれば理由の一覧を返す（空 = 妥当） */
export function validateCaptureParams(p: CaptureParams): string[] {
  const issues: string[] = []
  const num = (name: keyof typeof RANGES, v: number, exclusiveMax = false) => {
    const [lo, hi] = RANGES[name]
    if (!Number.isFinite(v)) issues.push(`${name} が数値でない: ${v}`)
    else if (v < lo || (exclusiveMax ? v >= hi : v > hi))
      issues.push(`${name}=${v} が範囲 ${lo}〜${hi}${exclusiveMax ? '（未満）' : ''} の外`)
  }
  num('lat', p.lat)
  num('lon', p.lon)
  if ((p.carLat === null) !== (p.carLon === null))
    issues.push('carLat と carLon は両方指定するか両方省略する')
  if (p.carLat !== null) num('lat', p.carLat)
  if (p.carLon !== null) num('lon', p.carLon)
  num('headingDeg', p.headingDeg, true)
  num('pitchDeg', p.pitchDeg)
  num('fovDeg', p.fovDeg)
  num('cameraHeightM', p.cameraHeightM)
  num('hour', p.hour, true)
  num('wet', p.wet)
  num('dayOfYear', p.dayOfYear)
  if (!Number.isInteger(p.dayOfYear)) issues.push(`dayOfYear=${p.dayOfYear} が整数でない`)
  if (!CAPTURE_WEATHERS.includes(p.weather)) issues.push(`weather=${p.weather} が不正`)
  if (p.conditionSet !== null) {
    const set = captureConditionSetById(p.conditionSet)
    if (!set) issues.push(`conditionSet=${p.conditionSet} が不正`)
    else if (
      p.hour !== set.hour ||
      p.weather !== set.weather ||
      p.wet !== set.wet ||
      p.dayOfYear !== set.dayOfYear
    )
      issues.push(
        `cond=${set.id} と hour/weather/wet/doy が一致しない（条件セットから外すなら cond を外す）`,
      )
  }
  if (!CAPTURE_QUALITIES.includes(p.quality)) issues.push(`quality=${p.quality} が不正`)
  if (!CAPTURE_ROAD_KINDS.includes(p.roadKind)) issues.push(`roadKind=${p.roadKind} が不正`)
  if (!Number.isInteger(p.seed) || p.seed < 0 || p.seed > 0xffffffff)
    issues.push(`seed=${p.seed} が uint32 でない`)
  return issues
}

// ---------------------------------------------------------------------------
// URL クエリ（全条件を明示して書く。プリセットを後で変えても再現できる）
// ---------------------------------------------------------------------------

const fmt = (v: number, digits: number) => {
  const s = v.toFixed(digits)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}

/** 条件 → URL クエリ文字列（先頭の ? は含まない） */
export function encodeCaptureQuery(p: CaptureParams): string {
  const q = new URLSearchParams()
  q.set('cap', '1')
  if (p.pointId) q.set('point', p.pointId)
  if (p.conditionSet) q.set('cond', p.conditionSet)
  q.set('lat', fmt(p.lat, 6))
  q.set('lon', fmt(p.lon, 6))
  if (p.carLat !== null && p.carLon !== null) {
    q.set('carLat', fmt(p.carLat, 6))
    q.set('carLon', fmt(p.carLon, 6))
  }
  q.set('hdg', fmt(p.headingDeg, 2))
  q.set('pitch', fmt(p.pitchDeg, 2))
  q.set('fov', fmt(p.fovDeg, 2))
  q.set('camH', fmt(p.cameraHeightM, 2))
  q.set('hour', fmt(p.hour, 3))
  q.set('wx', p.weather)
  q.set('wet', fmt(p.wet, 3))
  q.set('doy', String(p.dayOfYear))
  q.set('q', p.quality)
  q.set('seed', String(p.seed >>> 0))
  q.set('road', p.roadKind)
  return q.toString()
}

/** 条件 → 撮影URL（base は /play まで含む形を想定） */
export function captureUrl(base: string, p: CaptureParams): string {
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}${encodeCaptureQuery(p)}`
}

export interface DecodedCapture {
  /** cap=1 が無い場合は null（通常プレイ） */
  params: CaptureParams | null
  /** 不正・範囲外の理由。空でなければ撮影モードに入らない想定 */
  issues: string[]
}

/**
 * URL クエリ → 条件。point 指定があればその固定点を土台にし、
 * 明示されたパラメータで上書きする。point も座標も無ければ
 * 既定条件（丸の内仲通り）を土台にする。
 */
export function decodeCaptureQuery(search: string | URLSearchParams): DecodedCapture {
  const q = typeof search === 'string' ? new URLSearchParams(search.replace(/^\?/, '')) : search
  if (q.get('cap') !== '1') return { params: null, issues: [] }
  const issues: string[] = []
  const pointId = q.get('point')
  let params: CaptureParams
  if (pointId) {
    const point = capturePointById(pointId)
    if (!point) {
      issues.push(`point=${pointId} は固定点に無い`)
      params = defaultCaptureParams()
      params.pointId = null
    } else {
      params = captureParamsOf(point)
    }
  } else {
    params = defaultCaptureParams()
    params.pointId = null
  }

  const cond = q.get('cond')
  if (cond !== null) {
    const set = captureConditionSetById(cond)
    if (!set) issues.push(`cond=${cond} が不正（${CAPTURE_CONDITION_SETS.map((c) => c.id).join('/')}）`)
    else params = applyCaptureConditionSet(params, set.id)
  }

  const num = (key: string, apply: (v: number) => void) => {
    const raw = q.get(key)
    if (raw === null) return
    const v = Number(raw)
    if (raw.trim() === '' || !Number.isFinite(v)) issues.push(`${key}=${raw} が数値でない`)
    else apply(v)
  }
  num('lat', (v) => (params.lat = v))
  num('lon', (v) => (params.lon = v))
  const hasCarLat = q.has('carLat')
  const hasCarLon = q.has('carLon')
  if (hasCarLat !== hasCarLon) issues.push('carLat と carLon は両方指定するか両方省略する')
  if (hasCarLat && hasCarLon) {
    num('carLat', (v) => (params.carLat = v))
    num('carLon', (v) => (params.carLon = v))
  }
  num('hdg', (v) => (params.headingDeg = ((v % 360) + 360) % 360))
  num('pitch', (v) => (params.pitchDeg = v))
  num('fov', (v) => (params.fovDeg = v))
  num('camH', (v) => (params.cameraHeightM = v))
  num('hour', (v) => (params.hour = v))
  num('wet', (v) => (params.wet = v))
  num('doy', (v) => (params.dayOfYear = v))
  num('seed', (v) => (params.seed = v))

  const wx = q.get('wx')
  if (wx !== null) {
    if ((CAPTURE_WEATHERS as readonly string[]).includes(wx)) params.weather = wx as CaptureWeather
    else issues.push(`wx=${wx} が不正（${CAPTURE_WEATHERS.join('/')}）`)
  }
  const quality = q.get('q')
  if (quality !== null) {
    if ((CAPTURE_QUALITIES as readonly string[]).includes(quality))
      params.quality = quality as QualityLevel
    else issues.push(`q=${quality} が不正（${CAPTURE_QUALITIES.join('/')}）`)
  }
  const road = q.get('road')
  if (road !== null) {
    if ((CAPTURE_ROAD_KINDS as readonly string[]).includes(road))
      params.roadKind = road as CaptureRoadKind
    else issues.push(`road=${road} が不正（${CAPTURE_ROAD_KINDS.join('/')}）`)
  }

  // cond を明示したURLで明示値が条件セットと食い違うのは記録の嘘になるため
  // 不正にする。cond 無しで固定点の既定から継いだラベルは、個別上書きで
  // 外れたら黙って外す（従来の point+上書きの使い方を壊さない）
  if (cond === null && params.conditionSet !== null) {
    const set = captureConditionSetById(params.conditionSet)
    if (
      set &&
      (params.hour !== set.hour ||
        params.weather !== set.weather ||
        params.wet !== set.wet ||
        params.dayOfYear !== set.dayOfYear)
    )
      params.conditionSet = null
  }

  issues.push(...validateCaptureParams(params))
  return { params, issues }
}

// ---------------------------------------------------------------------------
// Game 側の値への写し
// ---------------------------------------------------------------------------

/** 天候 → Game の serverWeather とブレンド初期値（即時設定用） */
export function weatherBlends(p: Pick<CaptureParams, 'weather' | 'wet'>): {
  gameWeather: WeatherKind
  cloudBlend: number
  rainBlend: number
  wetBlend: number
} {
  switch (p.weather) {
    case 'clear':
      return { gameWeather: 'clear', cloudBlend: 0, rainBlend: 0, wetBlend: p.wet }
    case 'cloudy':
      return { gameWeather: 'cloudy', cloudBlend: 0.72, rainBlend: 0, wetBlend: p.wet }
    case 'rain':
      return { gameWeather: 'rain', cloudBlend: 1, rainBlend: 1, wetBlend: Math.max(p.wet, 1) }
    case 'after-rain':
      // 雨は止んでいるが空はまだ曇り寄りで、路面だけ濡れている
      return { gameWeather: 'cloudy', cloudBlend: 0.45, rainBlend: 0, wetBlend: p.wet }
  }
}

/**
 * settings（state.ts）へ当てる撮影用パッチ。
 * オフライン・時刻停止・MOB 0・季節 manual に固定する。
 * 利用者の保存設定へ書き戻さないこと（撮影は一時条件）。
 */
export function captureSettingsPatch(p: CaptureParams) {
  return {
    quality: p.quality,
    renderScale: 1 as const,
    serverUrl: '',
    offlineTraffic: 0,
    offlineHour: p.hour,
    offlineDayMinutes: 0,
    alwaysDay: false,
    // 晴れ固定は表示天候を clear に寄せるため撮影では切る
    // （天候は weatherBlends を Game 側で直接当てる）
    alwaysClear: false,
    seasonMode: 'manual' as const,
    seasonDay: p.dayOfYear,
    fullscreenOnPlay: false,
    showStats: false,
    showShortcuts: false,
    gaugeVisible: false,
    deliveryEnabled: false,
    engineVolume: 0,
    otherEngineVolume: 0,
    windVolume: 0,
    rainVolume: 0,
    reverseVolume: 0,
    tutorialDone: true,
  }
}

/** カメラ位置のゲーム内座標（タイル常駐中心にも使う） */
export function captureCameraXz(p: Pick<CaptureParams, 'lat' | 'lon'>): { x: number; z: number } {
  const [x, z] = lonLatToLocal(p.lon, p.lat)
  return { x, z }
}

/** 車アンカーのゲーム内座標（carLat/carLon が無ければカメラ位置） */
export function captureAnchorXz(
  p: Pick<CaptureParams, 'lat' | 'lon' | 'carLat' | 'carLon'>,
): { x: number; z: number } {
  const [x, z] = lonLatToLocal(p.carLon ?? p.lon, p.carLat ?? p.lat)
  return { x, z }
}

/**
 * 方位角（真北=0、東=90）→ ゲームの heading（rad）。
 * ゲームは forward = (cos h, -sin h)（x=東、z=南）なので
 * 北 (0,-1) は h=π/2、東 (1,0) は h=0。
 */
export function headingDegToGameHeadingRad(headingDeg: number): number {
  return ((90 - headingDeg) * Math.PI) / 180
}

export function gameHeadingRadToHeadingDeg(h: number): number {
  return (((90 - (h * 180) / Math.PI) % 360) + 360) % 360
}

/** カメラの視線方向（単位ベクトル、x=東・y=上・z=南） */
export function captureLookDirection(
  p: Pick<CaptureParams, 'headingDeg' | 'pitchDeg'>,
): { x: number; y: number; z: number } {
  const hdg = (p.headingDeg * Math.PI) / 180
  const pitch = (p.pitchDeg * Math.PI) / 180
  const horizontal = Math.cos(pitch)
  return {
    x: Math.sin(hdg) * horizontal,
    y: Math.sin(pitch),
    z: -Math.cos(hdg) * horizontal,
  }
}

/** 時刻の表示（17.4 → "17:24"） */
export function captureHourLabel(hour: number): string {
  const totalMinutes = Math.round((((hour % 24) + 24) % 24) * 60) % (24 * 60)
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return `${h}:${String(m).padStart(2, '0')}`
}
