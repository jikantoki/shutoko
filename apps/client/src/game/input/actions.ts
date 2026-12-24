/**
 * ゲーム内アクションの定義（物理デバイスとゲーム本体の分離）。
 *
 * デバイス側（キーボード・マウス・ゲームパッド・ハンコン・独立ペダル/シフター）は
 * ここで定義するアクションへ割り当てられ、車両物理や Game はアクションの結果だけを見る。
 * デバイスを追加しても物理側の変更は不要で、割り当ては profile.ts のプロファイルが持つ。
 * 設計の全体像は docs/r3-muse-input-devices.md。
 */

export type ActionCategory =
  | 'basic'
  | 'driving'
  | 'transmission'
  | 'lights'
  | 'camera'
  | 'map'
  | 'delivery'
  | 'chat'
  | 'ui'
  | 'other'

export const ACTION_CATEGORIES: { id: ActionCategory | 'gamepad' | 'wheel' | 'calibration'; label: string }[] = [
  { id: 'basic', label: '基本操作' },
  { id: 'driving', label: '運転操作' },
  { id: 'transmission', label: 'トランスミッション' },
  { id: 'lights', label: '灯火類' },
  { id: 'camera', label: '視点操作' },
  { id: 'map', label: 'マップ・ナビ' },
  { id: 'delivery', label: '配達・イベント' },
  { id: 'chat', label: 'チャット・オンライン' },
  { id: 'ui', label: 'UI操作' },
  { id: 'other', label: 'その他' },
  { id: 'gamepad', label: 'ゲームパッド' },
  { id: 'wheel', label: 'ハンコン' },
  { id: 'calibration', label: 'キャリブレーション' },
]

/**
 * analog = 0〜1（または -1〜1）の量、digital = 押している間、trigger = 押した瞬間に1回。
 * handbrake / clutch はアナログ量とデジタル押下の両方を受ける（量が取れれば量を使う）。
 */
export type ActionKind = 'analog' | 'digital' | 'trigger'

export interface ActionDef {
  id: ActionId
  label: string
  category: ActionCategory
  kind: ActionKind
  /** analog のとき -1〜1 か 0〜1 か */
  bipolar?: boolean
  /** 既定の作動方式（profile で変更可能） */
  activation?: 'press' | 'toggle' | 'longPress'
  note?: string
}

export type ActionId =
  // 運転
  | 'throttle' | 'brake' | 'steer' | 'steerLeft' | 'steerRight' | 'clutch' | 'handbrake' | 'rev' | 'horn'
  // トランスミッション
  | 'shiftUp' | 'shiftDown' | 'gearNeutral' | 'gearReverse'
  | 'gear1' | 'gear2' | 'gear3' | 'gear4' | 'gear5' | 'gear6' | 'gear7' | 'gear8'
  | 'transmissionToggle'
  // 灯火類
  | 'lights' | 'highBeam' | 'flash' | 'indicatorLeft' | 'indicatorRight' | 'hazard'
  // 視点
  | 'cameraChange' | 'cameraX' | 'cameraY' | 'lookLeft' | 'lookRight' | 'lookBack' | 'lookFront'
  // 基本・マップ・配達・チャット・UI・その他
  | 'reset' | 'map' | 'navClear' | 'autopilotCancel'
  | 'deliveryLegal' | 'deliveryTime' | 'deliveryDecline' | 'eventAction'
  | 'chat' | 'chatHistory'
  | 'menu' | 'settings' | 'shortcuts' | 'gauge' | 'confirm' | 'cancel'
  | 'pause'

export const ACTIONS: ActionDef[] = [
  { id: 'throttle', label: 'アクセル', category: 'driving', kind: 'analog' },
  { id: 'brake', label: 'ブレーキ・バック', category: 'driving', kind: 'analog', note: '止まっている状態から踏むと後退（MTでR選択時はアクセルが後退）' },
  { id: 'steer', label: 'ステアリング（アナログ軸）', category: 'driving', kind: 'analog', bipolar: true, note: 'スティック・ハンコンの軸。左/右キーとは別に同時登録できる' },
  { id: 'steerLeft', label: '左操舵（ボタン）', category: 'driving', kind: 'digital' },
  { id: 'steerRight', label: '右操舵（ボタン）', category: 'driving', kind: 'digital' },
  { id: 'clutch', label: 'クラッチ', category: 'driving', kind: 'analog', note: '踏んでいる間は駆動を切る（N相当）' },
  { id: 'handbrake', label: 'サイドブレーキ', category: 'driving', kind: 'analog', note: 'アナログサイドブレーキ軸も登録できる' },
  { id: 'rev', label: '空ぶかし（押している間・N）', category: 'driving', kind: 'digital' },
  { id: 'horn', label: 'クラクション（押している間）', category: 'basic', kind: 'digital' },

  { id: 'shiftUp', label: 'シフトアップ', category: 'transmission', kind: 'trigger', note: '押すとMTになり1段上がる' },
  { id: 'shiftDown', label: 'シフトダウン', category: 'transmission', kind: 'trigger', note: '押すとMTになり1段下がる（1速からでN、NからでR）' },
  { id: 'gearNeutral', label: 'ニュートラル（N）', category: 'transmission', kind: 'trigger' },
  { id: 'gearReverse', label: 'リバース（R）', category: 'transmission', kind: 'trigger' },
  { id: 'gear1', label: '1速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear2', label: '2速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear3', label: '3速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear4', label: '4速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear5', label: '5速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear6', label: '6速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear7', label: '7速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'gear8', label: '8速（Hパターン）', category: 'transmission', kind: 'trigger' },
  { id: 'transmissionToggle', label: 'AT/MT切り替え', category: 'transmission', kind: 'trigger', note: 'ATは従来の疑似AT。MTは選択ギア表示＋N/R/クラッチが効く' },

  { id: 'lights', label: 'ヘッドライト オン/オフ', category: 'lights', kind: 'trigger', activation: 'toggle' },
  { id: 'highBeam', label: 'ハイビーム オン/オフ', category: 'lights', kind: 'trigger', activation: 'toggle' },
  { id: 'flash', label: 'パッシング（押している間）', category: 'lights', kind: 'digital' },
  { id: 'indicatorLeft', label: '左ウインカー', category: 'lights', kind: 'trigger', activation: 'toggle', note: '作動方式を「押している間」にするとホールド式になる' },
  { id: 'indicatorRight', label: '右ウインカー', category: 'lights', kind: 'trigger', activation: 'toggle' },
  { id: 'hazard', label: 'ハザード オン/オフ', category: 'lights', kind: 'trigger', activation: 'toggle' },

  { id: 'cameraChange', label: '視点切り替え', category: 'camera', kind: 'trigger' },
  { id: 'cameraX', label: 'カメラ左右（アナログ軸）', category: 'camera', kind: 'analog', bipolar: true },
  { id: 'cameraY', label: 'カメラ上下（アナログ軸）', category: 'camera', kind: 'analog', bipolar: true },
  { id: 'lookLeft', label: '左確認（押している間）', category: 'camera', kind: 'digital' },
  { id: 'lookRight', label: '右確認（押している間）', category: 'camera', kind: 'digital' },
  { id: 'lookBack', label: '後方確認（押している間）', category: 'camera', kind: 'digital' },
  { id: 'lookFront', label: '前方へ視点を戻す', category: 'camera', kind: 'trigger' },

  { id: 'reset', label: '車両復帰（道路に戻る）', category: 'basic', kind: 'trigger' },
  { id: 'map', label: 'マップ開閉', category: 'map', kind: 'trigger', activation: 'toggle' },
  { id: 'navClear', label: 'ナビ案内を消す', category: 'map', kind: 'trigger', note: '地図画面の「目的地をクリア」と同じ（未接続の環境では何もしない）' },
  { id: 'autopilotCancel', label: '自動運転解除', category: 'map', kind: 'trigger', note: 'ブレーキでも解除できる（従来どおり）' },
  { id: 'deliveryLegal', label: '配達受注（法定遵守）', category: 'delivery', kind: 'trigger' },
  { id: 'deliveryTime', label: '配達受注（タイムアタック）', category: 'delivery', kind: 'trigger' },
  { id: 'deliveryDecline', label: '配達拒否', category: 'delivery', kind: 'trigger' },
  { id: 'eventAction', label: 'イベント操作', category: 'delivery', kind: 'trigger', note: 'イベント側が対応したときに使う予備アクション' },
  { id: 'chat', label: 'チャット入力を開く', category: 'chat', kind: 'trigger' },
  { id: 'chatHistory', label: 'チャット履歴', category: 'chat', kind: 'trigger', note: '履歴ダイアログ側の対応が要る予備アクション' },
  { id: 'menu', label: 'メニュー（設定パネル）', category: 'ui', kind: 'trigger', activation: 'toggle' },
  { id: 'settings', label: '設定パネル', category: 'ui', kind: 'trigger', activation: 'toggle' },
  { id: 'shortcuts', label: '操作説明表示 オン/オフ', category: 'ui', kind: 'trigger', activation: 'toggle' },
  { id: 'gauge', label: 'メーター表示 オン/オフ', category: 'ui', kind: 'trigger', activation: 'toggle' },
  { id: 'confirm', label: '決定（UI）', category: 'ui', kind: 'trigger' },
  { id: 'cancel', label: 'キャンセル／閉じる（UI）', category: 'ui', kind: 'trigger' },
  { id: 'pause', label: '一時停止（予備）', category: 'other', kind: 'trigger', activation: 'toggle', note: 'ゲーム本体に一時停止が入ったときに使う予備アクション' },
]

export const ACTION_BY_ID: Record<ActionId, ActionDef> = Object.fromEntries(
  ACTIONS.map((a) => [a.id, a]),
) as Record<ActionId, ActionDef>

export function isActionId(v: unknown): v is ActionId {
  return typeof v === 'string' && v in ACTION_BY_ID
}
