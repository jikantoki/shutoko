/**
 * Android（Capacitor）で WebView のレンダラプロセスが落ちたときの省メモリ復帰。
 *
 * 仕組み（全体像は docs/development.md「Android 版」のレンダラ異常終了の項）:
 * 1. MainActivity（patch-android.mjs が注入）が onRenderProcessGone を受け取り、
 *    SharedPreferences にフラグを記録して Activity を再生成する。
 *    レンダラが死んでいるため、その時点では localStorage へ書けない
 * 2. 再生成後の起動で、ここがネイティブ側の JavascriptInterface
 *    （window.ShutokoNative.consumeRendererGoneFlag）からフラグを受け取り、
 *    既存の省メモリ起動チェックポイント（Game.ts / PlayPage.vue と同じキー
 *    `shutoko.loadingCheckpoint`）へ書き換える
 * 3. プレイ開始時に Game がチェックポイントを見て、設定の画質に関わらず
 *    「低」画質で起動し、理由を表示する。正常に数秒走ればチェックポイントは
 *    消える（既存の仕組み）ため、次々回は通常画質に戻る
 *
 * プレイ中に落ちた場合もチェックポイントは既に消えている（読み込み完了後に
 * 消える）ため、この経路が「次回低画質固定」を担う。onTrimMemory の
 * TRIM_MEMORY_COMPLETE（バックグラウンドで殺されそうな状態）でも同じフラグが立つ。
 */

/** 省メモリ起動チェックポイントのキー（Game.ts / PlayPage.vue と共通の正本はここ） */
export const LOADING_CHECKPOINT_KEY = 'shutoko.loadingCheckpoint'

/** MainActivity が注入する JavascriptInterface の形 */
export interface ShutokoNativeBridge {
  /**
   * レンダラ異常終了（またはメモリ逼迫）フラグを取り出して消す。
   * 無ければ空文字。有れば JSON 文字列
   * （{"didCrash":bool,"at":epochMillis,"count":連続回数,"reason":"rendererGone"|"trimMemory"}）
   */
  consumeRendererGoneFlag(): string
}

export interface RendererGoneFlag {
  didCrash: boolean
  at: number
  count: number
  reason: 'rendererGone' | 'trimMemory'
}

/** フラグ JSON を読む。壊れていれば null（通常起動に落とす） */
export function parseRendererGoneFlag(raw: string | null | undefined): RendererGoneFlag | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Partial<RendererGoneFlag>
    if (typeof o.at !== 'number' || !Number.isFinite(o.at)) return null
    return {
      didCrash: o.didCrash === true,
      at: o.at,
      count: typeof o.count === 'number' && Number.isFinite(o.count) ? o.count : 1,
      reason: o.reason === 'trimMemory' ? 'trimMemory' : 'rendererGone',
    }
  } catch {
    return null
  }
}

/**
 * フラグを既存チェックポイント形式へ変換する。
 * Game.start は percent / label を「前回は読み込み○%「…」で終了したため」と
 * 表示するため、label だけで理由が伝わる文にする
 */
export function checkpointForRendererGone(flag: RendererGoneFlag): { stage: string; percent: number; label: string } {
  return {
    stage: flag.reason === 'trimMemory' ? 'trimMemory' : 'rendererGone',
    percent: 100,
    label:
      flag.reason === 'trimMemory'
        ? 'メモリ不足で終了したため省メモリ再起動'
        : flag.didCrash
          ? 'Androidの描画プロセスが異常終了したため省メモリ再起動'
          : 'Androidの描画プロセスがメモリ不足で終了したため省メモリ再起動',
  }
}

/**
 * ネイティブのフラグが有ればチェックポイントへ書き換える。
 * 書けたら true。ネイティブでない（ブラウザ・Electron）・フラグ無し・
 * localStorage が使えない場合は何もせず false
 */
export function applyAndroidRendererRecovery(
  bridge: ShutokoNativeBridge | undefined,
  storage: Pick<Storage, 'setItem'>,
): boolean {
  if (!bridge || typeof bridge.consumeRendererGoneFlag !== 'function') return false
  let flag: RendererGoneFlag | null = null
  try {
    flag = parseRendererGoneFlag(bridge.consumeRendererGoneFlag())
  } catch {
    return false
  }
  if (!flag) return false
  try {
    storage.setItem(LOADING_CHECKPOINT_KEY, JSON.stringify(checkpointForRendererGone(flag)))
  } catch {
    return false
  }
  console.warn('[Android復帰] 前回の描画プロセス終了を検知したため、次回プレイは省メモリ（低画質）で起動します', flag)
  return true
}

/** 起動時に1回呼ぶ（main.ts）。Android アプリ以外では何もしない */
export function setupAndroidRendererRecovery(): void {
  try {
    const bridge = (window as unknown as { ShutokoNative?: ShutokoNativeBridge }).ShutokoNative
    applyAndroidRendererRecovery(bridge, localStorage)
  } catch {
    // localStorage が使えない環境では通常起動
  }
}
