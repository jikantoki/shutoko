/**
 * ローディング画面のTips・豆知識・寄付案内の原稿データ（Muse50）。
 *
 * データ駆動: ここに1件足すだけで表示対象になる。選択ロジックは
 * loadingTipSelector.ts、表示は components/LoadingTips.vue。
 * 原稿は現行コード・docs と照合済みの機能だけを載せる（未実装機能は書かない）。
 * 数値が陳腐化しやすいものは「約」を付けるか、書かない。
 *
 * text 中の {key} は現在の割り当て表示に置き換わる（action 指定時）。
 * 割り当てが取得できない・未割り当てのときは keyFallback を
 * 「初期設定では○○」の形で出す（loadingTipSelector.resolveTipText）。
 */
import type { ActionId } from '../input/actions.ts'
import type { PlatformKind } from '../../platform.ts'

export type LoadingTipCategory =
  | 'basic' // 基本操作
  | 'map' // 地図・ナビ
  | 'vehicle' // 車両・運転
  | 'road' // 道路・交通
  | 'jobs' // 配達・コイン・イベント
  | 'online' // オンライン・交流
  | 'world' // グラフィック・世界
  | 'behind' // ゲーム開発の裏話
  | 'tokyo' // 東京の道路の豆知識
  | 'settings' // 設定・デバイス
  | 'donation' // 寄付案内（通常Tipsとは独立に抽選）

export const LOADING_TIP_CATEGORY_LABELS: Record<LoadingTipCategory, string> = {
  basic: '基本操作',
  map: '地図・ナビ',
  vehicle: '車両・運転',
  road: '道路・交通',
  jobs: '配達・コイン',
  online: 'オンライン',
  world: '世界・景色',
  behind: '開発の裏話',
  tokyo: '東京の道路',
  settings: '設定・デバイス',
  donation: '寄付のお願い',
}

/** 対象デバイス。keyboard=キーボード/マウス前提、touch=タッチ前提、gamepad=接続時のみ */
export type LoadingTipDevice = 'all' | 'keyboard' | 'touch' | 'gamepad' | 'browser' | 'native'

export interface LoadingTip {
  id: string
  category: LoadingTipCategory
  text: string
  device?: LoadingTipDevice
  /** 出す配布形態（未指定は全形態） */
  platforms?: PlatformKind[]
  /** オンライン接続中（または接続試行中）のときだけ出す */
  onlineOnly?: boolean
  /** 初回起動・初心者向けに優先する */
  beginner?: boolean
  /** シャッフルバッグ内の重み（既定1） */
  weight?: number
  /** text の {key} に現在の割り当てを入れるアクション */
  action?: ActionId
  /** 割り当てが取れないときの初期設定表示（例: 'Rキー'） */
  keyFallback?: string
  /** 寄付カードで送付先・方法を併記するか（感謝のみの短文は false） */
  donationContact?: boolean
}

/**
 * 寄付先情報の共通定数。ローディング画面と /info 運営情報ページで共用する。
 * ゲーム内ではコードや送金用URLを入力させず、サーバーへも送らない。
 * 送付はメールか X のDMで受け取る形だけを案内する。
 */
export const DONATION_INFO = {
  email: 'info@enoki.xyz',
  xAccount: '@jikantoki',
  methods: 'AmazonギフトカードのコードまたはPayPayの送金用URL',
  operator: 'エノキ電気 / ENOKI ELECTRONICS',
} as const

/**
 * 寄付案内の表示可否（配布形態ごとのストア規約対策）。
 * 外部寄付への誘導が制限される形態ではここで止める。
 * スマホアプリ版（Google Play配布想定）は、ストア審査で外部決済誘導と
 * 誤解されないよう既定で出さない。出す判断になったら disabledPlatforms から外す。
 * 端末側の上書きは localStorage 'shutoko.donationTips' = 'on' / 'off'（LoadingTips.vue）。
 */
export const DONATION_DISPLAY = {
  enabled: true,
  disabledPlatforms: ['mobile-app'] as PlatformKind[],
  /** 1回の抽選（通常Tipsの切り替えごと）で寄付案内になる確率 */
  probability: 0.065,
  /** 前回の寄付案内から次に出すまでの最短間隔（短時間の再起動で連続表示しない） */
  cooldownMs: 45 * 60 * 1000,
} as const

const t = (tip: LoadingTip): LoadingTip => tip

/** 通常Tips（寄付案内を除く）。カテゴリごとに並べる */
export const LOADING_TIPS: LoadingTip[] = [
  // ---- 基本操作 ----
  t({ id: 'basic-reverse', category: 'basic', beginner: true, weight: 2, text: 'ブレーキを踏んで停止したら、一度離して踏み直すとバックできます。押し続けても後退はしません。' }),
  t({ id: 'basic-forward', category: 'basic', beginner: true, text: 'バックから前進するときも、停止後にアクセルを離して踏み直してみましょう。' }),
  t({ id: 'basic-reset', category: 'basic', beginner: true, weight: 2, action: 'reset', keyFallback: 'Rキー', text: '道路から外れてしまったら、{key}の「道路に戻る」で近くの道路へ復帰できます。' }),
  t({ id: 'basic-camera', category: 'basic', beginner: true, action: 'cameraChange', keyFallback: 'Cキー', text: '視点切り替え（{key}）で追従・遠景・ボンネット視点を切り替えられます。同じ道路でも景色が変わります。' }),
  t({ id: 'basic-mouse-look', category: 'basic', device: 'keyboard', text: 'マウスをドラッグすると車の周囲を見渡せます。交差点での左右確認にも使えます。' }),
  t({ id: 'basic-look-back', category: 'basic', action: 'lookBack', keyFallback: 'Bキー', text: '後方確認（{key}）を活用して、安全に車線変更しましょう。左右確認も割り当てできます。' }),
  t({ id: 'basic-indicator', category: 'basic', beginner: true, text: 'ウィンカーはもう一度同じ操作をすると消せます。曲がり終わったら消し忘れに注意。' }),
  t({ id: 'basic-hazard', category: 'basic', action: 'hazard', keyFallback: 'Xキー', text: 'ハザードランプ（{key}）も使用できます。路肩に止まるときの合図にどうぞ。' }),
  t({ id: 'basic-lights', category: 'basic', beginner: true, action: 'lights', keyFallback: 'Lキー', text: '夜間はヘッドライト（{key}）の点灯を忘れずに。周囲の車からも見えやすくなります。' }),
  t({ id: 'basic-remap', category: 'basic', beginner: true, text: '操作方法は設定画面の「操作設定」から変更できます。キーもゲームパッドも自由に割り当てられます。' }),
  t({ id: 'basic-shortcuts', category: 'basic', device: 'keyboard', action: 'shortcuts', keyFallback: 'Kキー', text: 'ショートカットキー一覧は{key}で表示と非表示を切り替えられます。非表示でも戻し方の1行は残ります。' }),
  t({ id: 'basic-gauge-hide', category: 'basic', action: 'gauge', keyFallback: 'Gキー', text: 'メーターは{key}で非表示にできます。景色を広く楽しみたいときにどうぞ。' }),
  t({ id: 'basic-gauge-size', category: 'basic', text: 'メーターのサイズや透明度は画面上の設定から調整できます。視界の邪魔にならない大きさにしてみましょう。' }),
  t({ id: 'basic-horn', category: 'basic', action: 'horn', keyFallback: 'Hキー', text: 'クラクション（{key}）も使用できます。周囲への配慮を忘れずに。' }),
  t({ id: 'basic-highbeam', category: 'basic', action: 'highBeam', keyFallback: 'Jキー', text: 'ハイビーム（{key}）と通常のライトを使い分けてみましょう。暗い郊外では遠くまで見えます。' }),
  t({ id: 'basic-flash', category: 'basic', action: 'flash', keyFallback: 'Fキー', text: 'パッシング（{key}）も再現されています。押している間だけハイビームが光ります。' }),
  t({ id: 'basic-rev', category: 'basic', action: 'rev', keyFallback: 'Vキー', text: '停車中にはエンジンの空ぶかし（{key}）も楽しめます。ギアは自動でニュートラルになります。' }),
  t({ id: 'basic-handbrake', category: 'basic', action: 'handbrake', keyFallback: 'Spaceキー', text: 'サイドブレーキ（{key}）と通常ブレーキは別々に操作できます。' }),
  t({ id: 'basic-touch-buttons', category: 'basic', device: 'touch', beginner: true, weight: 2, text: 'スマホでは画面上のボタンでアクセル・ブレーキ・ハンドルを操作します。横画面でのプレイがおすすめです。' }),
  t({ id: 'basic-menu', category: 'basic', beginner: true, text: 'プレイ画面右上のボタンから「車・ナンバー」「設定」「招待」を開けます。走行を止めずに変更できます。' }),

  // ---- 地図・ナビ ----
  t({ id: 'map-open', category: 'map', beginner: true, weight: 2, action: 'map', keyFallback: 'Mキー', text: 'ミニマップを選ぶか{key}で全体地図を開けます。目的地や他のプレイヤーの位置も確認できます。' }),
  t({ id: 'map-drag', category: 'map', text: '全体地図ではドラッグで表示位置を移動できます。ホイールやピンチで拡大・縮小もできます。' }),
  t({ id: 'map-zoom', category: 'map', text: '地図を拡大すると、より細かな道路や駅名が確認できます。生活道路は引いた表示では省かれます。' }),
  t({ id: 'map-heading', category: 'map', beginner: true, text: 'ミニマップは進行方向が上になるように表示されます。全体地図は北が上です。' }),
  t({ id: 'map-route', category: 'map', beginner: true, text: '全体地図で目的地を選ぶとルート案内を利用できます。青いルート表示をたどって目指しましょう。' }),
  t({ id: 'map-autopilot', category: 'map', beginner: true, weight: 2, text: '運転に疲れたら自動運転を試してみましょう。地図で場所を選ぶと一番目立つボタンから開始できます。' }),
  t({ id: 'map-autopilot-view', category: 'map', text: '自動運転中は東京の街並みをゆっくり楽しめます。ブレーキを踏むと解除できます。' }),
  t({ id: 'map-jump', category: 'map', text: '遠くの場所へ移動したいときはジャンプ機能が便利です。地図で道路の近くを選んでください。' }),
  t({ id: 'map-jump-cost', category: 'map', text: 'ジャンプには200コインが必要です。配達の受注中は使えません。' }),
  t({ id: 'map-congestion-yellow', category: 'map', text: '地図上の黄色い道路は混雑している区間です。交通車両の実測から判定しています。' }),
  t({ id: 'map-congestion-red', category: 'map', text: '地図上の赤い道路は渋滞している区間です。空いている道を探して迂回してみましょう。' }),
  t({ id: 'map-subway', category: 'map', text: '地図を拡大すると地下鉄の路線や駅も確認できます。引いた表示では出てきません。' }),
  t({ id: 'map-rail', category: 'map', text: '鉄道路線や駅を目印にすると現在地を把握しやすくなります。駅名はミニマップにも出ます。' }),
  t({ id: 'map-google', category: 'map', text: '全体地図で選んだ場所は、Googleマップで開いて実物と見比べることもできます。' }),
  t({ id: 'map-coverage', category: 'map', text: '地図で灰色に沈む地域は、立体建物が未収録の場所です。道路は走れます。' }),
  t({ id: 'map-ramp', category: 'map', beginner: true, text: '首都高への出入りには入口や出口のランプを利用しましょう。料金所のバーは近づくと開きます。' }),
  t({ id: 'map-route-compare', category: 'map', text: '同じ目的地でも一般道と高速道路では異なる景色が楽しめます。行きと帰りで変えてみましょう。' }),
  t({ id: 'map-known-place', category: 'map', text: '知っている場所を地図から探してドライブしてみましょう。自宅や学校の近くも再現されています。' }),
  t({ id: 'map-landuse', category: 'map', text: '地図の色分けは土地利用です。緑は公園や森、青は海や川を表しています。' }),
  t({ id: 'map-nav-clear', category: 'map', text: 'ナビ案内は地図画面の「目的地をクリア」で消せます。寄り道したくなったらどうぞ。' }),

  // ---- 車両・運転 ----
  t({ id: 'vehicle-variety', category: 'vehicle', beginner: true, text: '車種によって車体の大きさや運転感覚が異なります。最高速・加速・グリップ・小回りも違います。' }),
  t({ id: 'vehicle-compact', category: 'vehicle', text: '狭い住宅街ではコンパクトな車や軽自動車が運転しやすいでしょう。' }),
  t({ id: 'vehicle-color', category: 'vehicle', beginner: true, text: '車の色を変更して、自分だけの一台を作りましょう。「車・ナンバー」から変更できます。' }),
  t({ id: 'vehicle-plate', category: 'vehicle', text: 'ナンバープレートの地名・分類番号・ひらがな・番号まで設定できます。色は車種と用途で自動で決まります。' }),
  t({ id: 'vehicle-slow-in', category: 'vehicle', text: 'カーブに入る前に十分に減速しておくと安定します。曲がりながら強くブレーキを踏むと膨らみます。' }),
  t({ id: 'vehicle-smooth-steer', category: 'vehicle', text: '急ハンドルを避けると滑らかに曲がれます。ハンドルは少しずつ切り足しましょう。' }),
  t({ id: 'vehicle-distance', category: 'vehicle', text: '高速道路では前の車との距離に余裕を持ちましょう。急な割り込みにも対応できます。' }),
  t({ id: 'vehicle-merge', category: 'vehicle', text: '合流前に周囲の車の流れを確認しましょう。首都高の合流区間は短い場所もあります。' }),
  t({ id: 'vehicle-indicator-early', category: 'vehicle', text: '車線変更は早めのウィンカーから。周囲の車に意図が伝わります。' }),
  t({ id: 'vehicle-inner-wheel', category: 'vehicle', text: '大きな車両を運転するときは内輪差を意識しましょう。交差点では少し膨らんで曲がると安全です。' }),
  t({ id: 'vehicle-oncoming', category: 'vehicle', text: '交差点では対向車の動きにも注意しましょう。右折は対向の流れが途切れてから。' }),
  t({ id: 'vehicle-look-exit', category: 'vehicle', text: 'コーナーの出口を見ながら運転すると進路を予測しやすくなります。' }),
  t({ id: 'vehicle-throttle-gentle', category: 'vehicle', text: 'アクセルを少しずつ調整すると滑らかに発進できます。急発進はタイヤが滑ることがあります。' }),
  t({ id: 'vehicle-at-mt', category: 'vehicle', action: 'transmissionToggle', keyFallback: 'Pキー', text: 'ATとMTは{key}で切り替えられます。MTではギア表示やクラッチも効きます。' }),
  t({ id: 'vehicle-shift', category: 'vehicle', text: 'MTではシフトアップとシフトダウンを操作できます。シフト操作をすると自動でMTになります。' }),
  t({ id: 'vehicle-clutch', category: 'vehicle', device: 'keyboard', text: 'クラッチ操作の割り当ても変更できます。踏んでいる間は駆動が切れます。' }),
  t({ id: 'vehicle-tail-lamp', category: 'vehicle', text: '夜は周囲の車のテールランプにも注目してみましょう。ブレーキで明るく光ります。' }),
  t({ id: 'vehicle-buy', category: 'vehicle', text: '車は30,000コインで購入して解放できます。軽系の車種と原付は最初から選べます。' }),
  t({ id: 'vehicle-preview', category: 'vehicle', text: '未購入の車種も「車・ナンバー」で3Dプレビューしながら選べます。買う前に姿を確認できます。' }),
  t({ id: 'vehicle-bike', category: 'vehicle', text: 'バイクはカーブで車体が傾きます。ナンバープレートの並びも2輪用に変わります。' }),
  t({ id: 'vehicle-super-bike', category: 'vehicle', weight: 0.7, text: 'スーパーバイクは最高速500km/h級の特別な車種です。首都高でも扱いには注意を。' }),
  t({ id: 'vehicle-mirror', category: 'vehicle', text: 'ドアミラーは全車種に付いています。車線変更の前にチラッと確認する癖を付けましょう。' }),

  // ---- 道路・交通 ----
  t({ id: 'road-oneway', category: 'road', beginner: true, text: '一方通行の道路では進入方向に注意しましょう。路面の矢印と標識が目印です。' }),
  t({ id: 'road-arrow', category: 'road', text: '交差点の手前では路面の進行方向矢印を確認しましょう。右折専用レーンもあります。' }),
  t({ id: 'road-sign-early', category: 'road', beginner: true, text: '高速道路の分岐では早めに案内標識を確認しましょう。緑の看板が行き先を教えてくれます。' }),
  t({ id: 'road-missed-exit', category: 'road', text: '出口を通り過ぎても、次の出口から戻る方法があります。慌てて急な車線変更をしないように。' }),
  t({ id: 'road-tight-curve', category: 'road', text: '首都高には急なカーブや短い合流区間があります。制限速度の標識も確認しましょう。' }),
  t({ id: 'road-tunnel-light', category: 'road', text: 'トンネルの出口では周囲の明るさの変化に注目してみましょう。' }),
  t({ id: 'road-reflector', category: 'road', text: '道路の反射鋲は夜間の進路を示す目印になります。ヘッドライトで光って見えます。' }),
  t({ id: 'road-zebra', category: 'road', text: '分岐部のゼブラゾーンにも注目してみましょう。車が入らない場所の印です。' }),
  t({ id: 'road-layers', category: 'road', text: '地上の道路と高架道路が何層にも重なる場所があります。立体交差の下にも道が通っています。' }),
  t({ id: 'road-sign-direction', category: 'road', text: '同じ交差点でも進入する方向によって見える標識が異なります。' }),
  t({ id: 'road-sign-hunt', category: 'road', text: '道路標識や信号機の違いを探すのも楽しみ方の一つです。都内と郊外で信号の形も変わります。' }),
  t({ id: 'road-surface', category: 'road', beginner: true, text: '一般道には高速道路とは異なる街並みが広がっています。下道だけのドライブもおすすめです。' }),
  t({ id: 'road-traffic-flow', category: 'road', text: '渋滞の発生にはゲーム内の交通車両の流れが関係しています。信号や合流で自然に詰まります。' }),
  t({ id: 'road-violations', category: 'road', text: '交通違反と事故の履歴は専用ページで確認できます。よくやる違反のランキングも見られます。' }),
  t({ id: 'road-no-accident', category: 'road', text: '事故を減らすことを目標にドライブしてみましょう。安全運転の配達では報酬にも関わります。' }),
  t({ id: 'road-toll', category: 'road', text: '首都高の入口には料金所があります。ETCバーの下は止まらずに通れます。' }),
  t({ id: 'road-pedestrian-signal', category: 'road', text: '歩行者用信号には点滅や残り時間の表示もあります。交差点で観察してみましょう。' }),
  t({ id: 'road-bicycle', category: 'road', text: '一般道には自転車も走っています。交差点では巻き込みに注意しましょう。' }),
  t({ id: 'road-parked', category: 'road', text: '路肩には駐車車両もいます。ドアが開くことはありませんが、幅寄せには注意を。' }),
  t({ id: 'road-bus-stop', category: 'road', text: 'バス停には停留所名入りのポールが立っています。運営会社ごとに帯の色が違います。' }),

  // ---- 配達・コイン・イベント ----
  t({ id: 'jobs-delivery', category: 'jobs', beginner: true, weight: 2, text: '配達の仕事を受けてコインを集めましょう。依頼は画面のカードから受注できます。' }),
  t({ id: 'jobs-taxi', category: 'jobs', text: 'タクシーの仕事にも挑戦できます。タクシー車種で受ける仕事で、報酬は配達の3倍です。' }),
  t({ id: 'jobs-check-map', category: 'jobs', text: '仕事を受ける前に地図で周辺の道路を確認してみましょう。目的地までの道筋が見えてきます。' }),
  t({ id: 'jobs-route', category: 'jobs', text: '配達では目的地までのルート選びも重要です。一般道と首都高、どちらが速いか考えてみましょう。' }),
  t({ id: 'jobs-event', category: 'jobs', onlineOnly: true, text: '走行中に抜き打ちイベントが開催されることがあります。対象範囲は地図から確認できます。' }),
  t({ id: 'jobs-event-time', category: 'jobs', onlineOnly: true, text: '抜き打ちイベントには制限時間があります。開催中にジャンプすると報酬が無効になるので注意。' }),
  t({ id: 'jobs-quest', category: 'jobs', text: 'クエストは配達とタクシーの成功を合わせて5回ごとに5,000コインが追加で付きます。' }),
  t({ id: 'jobs-login-bonus', category: 'jobs', onlineOnly: true, text: 'ログインボーナスは日本時間で1日1回、500コイン受け取れます。' }),
  t({ id: 'jobs-drive-coin', category: 'jobs', text: '運転しているだけでも1分で1コイン貯まります。車の購入資金にどうぞ。' }),
  t({ id: 'jobs-invite', category: 'jobs', onlineOnly: true, text: '招待コードを使って友達を誘うことができます。プレイ画面右上の「招待」から共有できます。' }),
  t({ id: 'jobs-invite-page', category: 'jobs', onlineOnly: true, text: '招待状況は招待ページで確認できます。使ってくれた人の走行距離の進み具合も見られます。' }),
  t({ id: 'jobs-delivery-mode', category: 'jobs', text: '配達の受注には法定遵守モードとタイムアタックモードがあります。運転の仕方で選んでみましょう。' }),
  t({ id: 'jobs-delivery-off', category: 'jobs', text: '配達の依頼が煩わしいときは、設定で依頼の受け付けを止められます。' }),
  t({ id: 'jobs-cancel', category: 'jobs', text: '受注中の配達はペナルティなしでキャンセルできます。無理な依頼は見送りましょう。' }),

  // ---- オンライン・交流 ----
  t({ id: 'online-players-map', category: 'online', onlineOnly: true, beginner: true, text: '全体地図から他のプレイヤーの位置を確認できます。名前の下には表示IDも出ます。' }),
  t({ id: 'online-spectate', category: 'online', onlineOnly: true, text: '地図で他のプレイヤーを選ぶと、その人の視点でドライブを眺めることもできます。' }),
  t({ id: 'online-follow', category: 'online', onlineOnly: true, text: '自動追従機能を使って他のプレイヤーと一緒にドライブしてみましょう。' }),
  t({ id: 'online-touring', category: 'online', onlineOnly: true, text: '友達と集合場所を決めてツーリングしてみましょう。ランドマーク集合が分かりやすいです。' }),
  t({ id: 'online-chat', category: 'online', onlineOnly: true, device: 'keyboard', action: 'chat', keyFallback: '/キー', text: 'チャット（{key}）を使って他のプレイヤーと交流できます。1回5コインで、送信後は60秒送れません。' }),
  t({ id: 'online-chat-history', category: 'online', onlineOnly: true, text: '過去のチャットは履歴から確認できます。見逃した発言も後から読めます。' }),
  t({ id: 'online-view', category: 'online', text: '観覧画面ではプレイせずに全体地図で交通状況を眺められます。交通車両とプレイヤーは区別して表示されます。' }),
  t({ id: 'online-profile', category: 'online', text: 'プロフィールには運転免許証風のカードがあります。車とナンバーも載ります。' }),
  t({ id: 'online-offline', category: 'online', text: 'サーバーなしでもブラウザ内でシミュレーションを動かして1人で遊べます。' }),
  t({ id: 'online-position-save', category: 'online', onlineOnly: true, text: '現在地と車の向きは保存されるので、次回は最後にいた場所から再開できます。' }),

  // ---- グラフィック・世界 ----
  t({ id: 'world-day-night', category: 'world', beginner: true, text: '同じ道路でも昼と夜ではまったく違った雰囲気になります。時間帯を変えて走り比べてみましょう。' }),
  t({ id: 'world-sunset-bay', category: 'world', text: '夕暮れ時の湾岸エリアをドライブしてみましょう。空の色と海の反射がきれいです。' }),
  t({ id: 'world-night-city', category: 'world', text: '夜の高架道路から見える街の明かりにも注目です。窓の明かりは建物ごとに違います。' }),
  t({ id: 'world-rain', category: 'world', text: '雨の日には路面が濡れて反射が変化します。雨が止んでもしばらく路面は濡れたままです。' }),
  t({ id: 'world-water', category: 'world', text: '水辺を走るときは水面の色や反射にも注目してみましょう。隅田川や皇居のお堀も再現されています。' }),
  t({ id: 'world-sky', category: 'world', text: '時間帯によって空の色や影の方向が変化します。夕方は影が長く伸びます。' }),
  t({ id: 'world-car-reflection', category: 'world', text: '車体に映り込む周囲の景色にも注目してみましょう。塗装の曲面に合わせて映り込みが曲がります。' }),
  t({ id: 'world-compare-areas', category: 'world', text: '東京の住宅街とオフィス街を走り比べてみましょう。建物の高さと店の並びがまるで違います。' }),
  t({ id: 'world-streetlight', category: 'world', text: '街灯の下を通る瞬間の車体の見え方にも注目です。' }),
  t({ id: 'world-tunnel-sound', category: 'world', text: 'トンネルではエンジン音の響きが変化します。窓を開けている気分で聞いてみましょう。' }),
  t({ id: 'world-under-elevated', category: 'world', text: '高架道路の下には別の道路が通っていることがあります。下道から見上げる首都高も格別です。' }),
  t({ id: 'world-rainbow', category: 'world', text: 'レインボーブリッジ周辺で夜景を楽しんでみましょう。主塔とケーブルも再現されています。' }),
  t({ id: 'world-skytree', category: 'world', text: '東京スカイツリーを目印にドライブしてみましょう。高さ634mの塔は遠くからでも見えます。' }),
  t({ id: 'world-tokyo-tower', category: 'world', text: '東京タワーは夜になると橙色にライトアップされます。333mの鉄骨格子が目印です。' }),
  t({ id: 'world-shop-shutter', category: 'world', text: '店は営業時間で明かりが変わります。閉店中はシャッターが下りた姿になります。' }),
  t({ id: 'world-shop-chain', category: 'world', text: 'コンビニやファストフードなど、チェーン店は系列ごとの看板で再現されています。実店舗名のプレートも付きます。' }),
  t({ id: 'world-parking', category: 'world', text: 'コインパーキングには会社ごとの看板が立っています。白線の駐車枠まで描かれています。' }),
  t({ id: 'world-facility-sign', category: 'world', text: '学校・郵便局・交番・病院などには施設名の看板が立っています。街の目印にどうぞ。' }),
  t({ id: 'world-large-store', category: 'world', text: '大型商業施設は建物全体が系列の外装で覆われています。遠くからでも何の店か分かります。' }),
  t({ id: 'world-rail-elevated', category: 'world', text: '鉄道は高架区間も再現されています。踏切や駅舎を探しながら走るのも楽しいです。' }),
  t({ id: 'world-landmarks', category: 'world', text: '東京駅丸の内駅舎や国会議事堂、東京都庁など、ランドマークは形まで作り分けられています。' }),
  t({ id: 'world-weather', category: 'world', text: '天気は晴れ・曇り・雨が気まぐれに変わります。設定で自分の画面だけ晴れに固定もできます。' }),

  // ---- ゲーム開発の裏話 ----
  t({ id: 'behind-osm', category: 'behind', text: 'このゲームの道路にはOpenStreetMapのデータが使われています。世界中のボランティアが描いた地図です。' }),
  t({ id: 'behind-plateau', category: 'behind', text: '建物の再現には国土交通省のPLATEAUが活用されています。近くでは屋根の形まで出ます。' }),
  t({ id: 'behind-dem', category: 'behind', text: '地形には国土地理院の標高データが使われています。皇居や上野の台地、坂道がそのまま出ます。' }),
  t({ id: 'behind-streaming', category: 'behind', text: '広大なエリアを走れるよう、周辺の地図データを順次読み込んでいます。だから起動が軽いのです。' }),
  t({ id: 'behind-lod', category: 'behind', text: '遠くの建物や車は描画負荷を抑えるために簡略化されています。近づくと細かくなります。' }),
  t({ id: 'behind-mob', category: 'behind', text: '交通車両はプレイヤーの周辺を中心に詳細な処理が行われます。遠方は密度モデルで持っています。' }),
  t({ id: 'behind-height', category: 'behind', text: '道路の高さには地図情報から推定している部分があります。立体交差の高さが実際と違う場所もあります。' }),
  t({ id: 'behind-diff', category: 'behind', text: '実際の地図とゲーム内の道路には違いがある場合があります。現実の運転には使わないでください。' }),
  t({ id: 'behind-credits', category: 'behind', text: 'ゲームに使われているデータの出典はクレジットページから確認できます。' }),
  t({ id: 'behind-cache', category: 'behind', text: '一度読み込んだ地図データは端末に保存されるので、2回目からは早く起動します。' }),
  t({ id: 'behind-scale', category: 'behind', weight: 0.8, text: '現在の収録範囲は一都三県で、道路は約180万本、建物は約594万棟あります。' }),
  t({ id: 'behind-tech', category: 'behind', text: 'クライアントはVue 3とThree.jsで作られていて、ブラウザ・スマホアプリ・Windows版で同じコードが動いています。' }),
  t({ id: 'behind-sign-canvas', category: 'behind', text: '店の看板や案内標識の絵は、実写ではなくプログラムで手続き生成しています。' }),
  t({ id: 'behind-congestion', category: 'behind', text: '渋滞表示は交通車両の平均速度と密度を測って判定しています。信号待ちで一瞬止まっただけでは色が付きません。' }),
  t({ id: 'behind-spawn', category: 'behind', text: '新規開始地点は行幸通りや新宿駅西口など11か所からランダムに選ばれます。' }),

  // ---- 東京の道路の豆知識 ----
  t({ id: 'tokyo-c1', category: 'tokyo', text: '都心環状線（C1）は約15kmの環状線です。一周ドライブはこのゲームの定番コースです。' }),
  t({ id: 'tokyo-ohashi', category: 'tokyo', text: '大橋JCTはループ状に回って高さを稼ぐ構造です。中央環状線と3号渋谷線をつないでいます。' }),
  t({ id: 'tokyo-yamate-tunnel', category: 'tokyo', text: '中央環状線の山手トンネルは約18kmあり、日本最長級の道路トンネルです。' }),
  t({ id: 'tokyo-nihonbashi', category: 'tokyo', text: '日本橋の上には首都高が通っています。橋の上から空が見えない景色も再現されています。' }),
  t({ id: 'tokyo-rainbow-1993', category: 'tokyo', text: 'レインボーブリッジは1993年に開通しました。正式名称は東京港連絡橋です。' }),
  t({ id: 'tokyo-five-roads', category: 'tokyo', text: '甲州街道・青梅街道・川越街道・日光街道・東海道は江戸の五街道の流れをくむ道です。' }),
  t({ id: 'tokyo-kan7-kan8', category: 'tokyo', text: '環七通りと環八通りは都心を囲む環状道路です。首都高のC2はその内側を通ります。' }),
  t({ id: 'tokyo-sumida', category: 'tokyo', text: '隅田川には個性的な橋が並びます。6号向島線は川沿いを走る区間があります。' }),
  t({ id: 'tokyo-aqualine', category: 'tokyo', text: '東京湾アクアラインは川崎と木更津を結びます。このゲームの収録範囲にも含まれています。' }),
  t({ id: 'tokyo-hakozaki', category: 'tokyo', text: '箱崎JCTは都心環状線・6号向島線・7号小松川線が集まる要衝です。分岐の標識をよく見ましょう。' }),
  t({ id: 'tokyo-tatsumi', category: 'tokyo', text: '辰巳JCTでは9号深川線と湾岸線が交わります。夜景ドライブの人気スポットです。' }),
  t({ id: 'tokyo-route-names', category: 'tokyo', text: '首都高の路線には番号と名前があります。例えば1号は羽田線、3号は渋谷線、湾岸線はBです。' }),
  t({ id: 'tokyo-inner-moat', category: 'tokyo', text: '皇居の周りの内堀通りは信号が少なく走りやすい道です。お堀の水面も再現されています。' }),
  t({ id: 'tokyo-night-route', category: 'tokyo', text: 'おすすめの夜景ルートは湾岸線からレインボーブリッジ、台場を抜けて都心へ戻るコースです。' }),

  // ---- 設定・デバイス ----
  t({ id: 'settings-quality', category: 'settings', beginner: true, text: '動作が重いときは画質設定を見直してみましょう。低画質でも景色の骨格は変わりません。' }),
  t({ id: 'settings-quality-effect', category: 'settings', text: '画質を変更すると描画負荷と景色の細かさが変わります。影や反射は高画質で効いてきます。' }),
  t({ id: 'settings-benchmark', category: 'settings', device: 'keyboard', text: '設定の「ベンチマークで自動設定」で、端末に合った画質を自動で選べます。' }),
  t({ id: 'settings-custom', category: 'settings', text: 'カスタム設定では解像度倍率や影、反射などを個別に変えられます。重い項目だけ下げるのがコツです。' }),
  t({ id: 'settings-landscape', category: 'settings', device: 'touch', beginner: true, text: 'スマートフォンでは横画面でのプレイがおすすめです。プレイ画面では自動で横向き固定を試みます。' }),
  t({ id: 'settings-pwa', category: 'settings', device: 'browser', text: 'ブラウザ版はホーム画面に追加してアプリのように楽しむこともできます。' }),
  t({ id: 'settings-gamepad-analog', category: 'settings', device: 'gamepad', weight: 2, text: 'ゲームパッドではアナログ入力による細かなアクセル・ブレーキ操作が可能です。' }),
  t({ id: 'settings-gamepad-vibration', category: 'settings', device: 'gamepad', text: '対応ゲームパッドでは振動機能も利用できます。強さは操作設定で調整できます。' }),
  t({ id: 'settings-gamepad-remap', category: 'settings', device: 'gamepad', text: 'ゲームパッドのボタン割り当ては変更できます。シフトや視点も好きなボタンに置けます。' }),
  t({ id: 'settings-wheel', category: 'settings', device: 'keyboard', text: 'ハンドルコントローラーは操作設定から調整できます。軸を動かして登録する方式です。' }),
  t({ id: 'settings-pedal-calibration', category: 'settings', device: 'keyboard', text: 'ペダルの入力方向が逆の場合はキャリブレーションを確認しましょう。' }),
  t({ id: 'settings-device-profile', category: 'settings', device: 'keyboard', text: '操作設定は機種ごとにプロファイルを保存できます。接続した機器に合わせて自動で読み込まれます。' }),
  t({ id: 'settings-multi-device', category: 'settings', device: 'keyboard', text: 'ハンコン・独立ペダル・シフターなど、複数の入力機器を組み合わせて使用できます。' }),
  t({ id: 'settings-profile-json', category: 'settings', device: 'keyboard', text: '設定した操作プロファイルはJSONで保存・読み込みできます。別の端末へ移すときに便利です。' }),
  t({ id: 'settings-wake-lock', category: 'settings', device: 'touch', text: 'プレイ中は画面が自動で消えないようにしています。長時間の自動運転でも安心です。' }),
  t({ id: 'settings-server', category: 'settings', device: 'native', text: 'アプリ版は設定画面でサーバーを指定するとオンライン、空欄ならオフラインで遊べます。' }),
]

/**
 * 寄付案内（独立カテゴリ）。通常Tipsとは別に低確率で抽選し、
 * 1回のローディングで最大1回、起動直後の1枚目には出さない。
 * 募集カードには送付先と方法を必ず併記し、任意であることを明記する。
 * ゲーム内の特典や優遇は約束しない。
 */
export const DONATION_TIPS: LoadingTip[] = [
  t({
    id: 'donation-1', category: 'donation', donationContact: true,
    text: `このゲームは皆様からの寄付によって運営されております。${DONATION_INFO.methods}を${DONATION_INFO.email}またはX（${DONATION_INFO.xAccount}）のDMへお送りいただけると幸いです。寄付は任意です。`,
  }),
  t({
    id: 'donation-2', category: 'donation', donationContact: true,
    text: `いつも遊んでいただきありがとうございます！サーバーの維持や今後の開発のため、皆様からのご支援をお待ちしております。${DONATION_INFO.methods}を${DONATION_INFO.email}またはX（${DONATION_INFO.xAccount}）のDMへお送りください。寄付は任意です。`,
  }),
  t({
    id: 'donation-3', category: 'donation', donationContact: true,
    text: `皆様からのご支援が、東京の街をさらに広げる力になります。AmazonギフトカードまたはPayPayでの寄付を受け付けています。送付先は${DONATION_INFO.email}またはX（${DONATION_INFO.xAccount}）のDMです。寄付は任意です。`,
  }),
  t({
    id: 'donation-4', category: 'donation', donationContact: true,
    text: `このゲームを楽しんでいただけましたら、今後の開発やサーバー維持へのご支援をご検討ください。${DONATION_INFO.methods}を${DONATION_INFO.email}またはX（${DONATION_INFO.xAccount}）のDMへお送りいただけます。寄付は任意です。`,
  }),
  t({
    id: 'donation-5', category: 'donation', donationContact: false,
    text: 'ご支援いただいている皆様、ありがとうございます。これからも、よりリアルで快適なドライブ体験を目指します。',
  }),
]
