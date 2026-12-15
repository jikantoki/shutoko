/**
 * サーバー接続状態の切り分けと表示文。
 *
 * 2026-12-16 に、接続できないときの表示を2つに分けた。
 *   - サーバーと通信できない（接続失敗・タイムアウト・HTTPエラー・応答なし）
 *     →「メンテナンス中」と表示し、自動で再接続を続ける
 *   - 通信はできるが規格（プロトコル版数・形式）が合わない
 *     → 更新を促す表示にし、再接続は止める（何度つないでも直らないため）
 *
 * ログイン必須・管理者切断はどちらでもないため、理由をそのまま出して再接続を止める。
 * 判定はここに集め、画面（プレイ・トップ・観覧・設定）で文面をそろえる。
 * このファイルは表示文と判定だけを持ち、通信そのものはしない（モックで検証できる形）。
 */
import {
  MIN_SUPPORTED_PROTOCOL,
  PROTOCOL_VERSION,
  WS_CLOSE_KICKED,
  WS_CLOSE_LOGIN_REQUIRED,
  WS_CLOSE_UPDATE_REQUIRED,
  sanitizeProtocolVersion,
} from '@shutoko/shared'
import type { PlatformKind } from '../platform.ts'

/** 接続状態。online/offline/connecting は従来どおりで、残りが今回の切り分け分 */
export type ConnectionState =
  | 'online'
  | 'offline'
  | 'connecting'
  | 'maintenance'
  | 'update-required'
  | 'login-required'
  | 'kicked'

/** 形態ごとの更新方法の案内（短い箇条書き用に1文） */
export function updateGuidance(kind: PlatformKind): string {
  switch (kind) {
    case 'mobile-app':
      return 'アプリを最新版に更新してから、もう一度起動してください'
    case 'windows-app':
      return '最新版のインストーラーで更新してから、もう一度起動してください'
    default:
      return 'ページを再読み込みすると最新版になります'
  }
}

/** メンテナンス中の表示文（理由は1行で添える） */
export function maintenanceText(reason: string): string {
  return `メンテナンス中です（${reason}）。自動で再接続します`
}

/** 規格が合わないときの表示文（形態ごとの更新方法つき） */
export function updateRequiredText(kind: PlatformKind, serverProtocol?: number, minProtocol?: number): string {
  const detail =
    serverProtocol !== undefined && minProtocol !== undefined
      ? `サーバーの規格は版数${serverProtocol}（対応は版数${minProtocol}以降）、このクライアントは版数${PROTOCOL_VERSION}です。`
      : 'サーバーとクライアントの規格（版数）が合っていません。'
  return `更新が必要です。${detail}${updateGuidance(kind)}`
}

/**
 * サーバーが返した規格版数から、更新が必要か判定する。
 * 版数を返さない古いサーバーは版数1相当で、今のクライアントとは互換のため更新不要。
 * サーバーが受け付ける最低版数が自分の版数より新しい場合だけ更新が必要。
 */
export function serverRequiresUpdate(serverProtocol: unknown, minProtocol: unknown): boolean {
  void serverProtocol
  return sanitizeProtocolVersion(minProtocol) > PROTOCOL_VERSION && typeof minProtocol === 'number'
}

/** /health の応答の切り分け結果 */
export type HealthCheck =
  | { state: 'online'; players: number; vehicles: number; time?: string }
  | { state: 'maintenance'; reason: string }
  | { state: 'update-required'; serverProtocol?: number; minProtocol?: number }
  /** 判定できない（開発サーバーが index.html を返す等）。表示は出さない */
  | { state: 'unknown' }

/**
 * /health の HTTP ステータスと本文から状態を切り分ける。
 * - 届かない・タイムアウトは呼び出し側で maintenance にする（ここには来ない）
 * - HTTPエラー（5xx 等）と ok でない本文は maintenance
 * - 426（Upgrade Required）と、最低対応版数が自分より新しい場合は update-required
 * - JSON でない本文は unknown（開発サーバー等で誤ってメンテナンス表示にしない）
 */
export function classifyHealth(status: number, data: unknown): HealthCheck {
  if (status === 426) {
    const d = (data ?? {}) as Record<string, unknown>
    return {
      state: 'update-required',
      serverProtocol: typeof d.protocol === 'number' ? d.protocol : undefined,
      minProtocol: typeof d.minProtocol === 'number' ? d.minProtocol : undefined,
    }
  }
  if (!data || typeof data !== 'object') return { state: 'unknown' }
  const d = data as Record<string, unknown>
  if (status < 200 || status >= 300 || d.ok !== true) {
    return { state: 'maintenance', reason: `サーバーがエラー（HTTP ${status}）を返しました` }
  }
  if (serverRequiresUpdate(d.protocol, d.minProtocol)) {
    return {
      state: 'update-required',
      serverProtocol: typeof d.protocol === 'number' ? d.protocol : undefined,
      minProtocol: typeof d.minProtocol === 'number' ? d.minProtocol : undefined,
    }
  }
  return {
    state: 'online',
    players: typeof d.players === 'number' ? d.players : 0,
    vehicles: typeof d.vehicles === 'number' ? d.vehicles : 0,
    time: typeof d.time === 'string' ? d.time : undefined,
  }
}

/** WebSocket が閉じたときの切り分け結果 */
export interface CloseClassification {
  state: Exclude<ConnectionState, 'online' | 'offline' | 'connecting'>
  /** 自動で再接続を続けるか（メンテナンス中だけ続ける） */
  retry: boolean
  reason: string
}

/**
 * WebSocket の切断コードから状態を切り分ける。
 * updateRequired メッセージを受けていた場合は呼び出し側で update-required に確定させる。
 */
export function classifyClose(code: number, wasOnline: boolean): CloseClassification {
  if (code === WS_CLOSE_UPDATE_REQUIRED) {
    return { state: 'update-required', retry: false, reason: 'サーバーとクライアントの規格（版数）が合っていません' }
  }
  if (code === WS_CLOSE_LOGIN_REQUIRED) {
    return { state: 'login-required', retry: false, reason: 'プレイにはログインが必要です' }
  }
  if (code === WS_CLOSE_KICKED) {
    return { state: 'kicked', retry: false, reason: '管理者に切断されました' }
  }
  return {
    state: 'maintenance',
    retry: true,
    reason: wasOnline ? 'サーバーとの接続が切れました' : 'サーバーに接続できません',
  }
}

export { MIN_SUPPORTED_PROTOCOL, PROTOCOL_VERSION }
