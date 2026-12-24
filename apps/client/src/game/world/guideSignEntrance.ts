/**
 * 首都高・高速道路の入口案内（一般道から入口ランプへ向かう緑看板）の判定。
 *
 * 入口ランプは「一般道の進入エッジが終わるノード」から始まる motorway_link で、
 * その先が本線へ合流するものだけを対象にする。出口ランプ（本線から一般道へ）や
 * JCT の渡り線（本線から本線へ）は、一般道の進入エッジを持たないため対象外。
 * PA・SA の入口は休憩施設案内であり、ここでは扱わない。
 */

export interface EntranceEdgeLike {
  kind: string
  link: boolean
}

/** 入口ランプの候補か（本線へ合流するかは呼び出し側でたどって確かめる） */
export function isEntranceRamp(e: EntranceEdgeLike): boolean {
  return e.kind === 'motorway' && e.link
}

/**
 * 入口へ向かう一般道の進入エッジか。施設内の道（service）は入口案内の
 * 対象にしない。一般道の連絡路（primary_link 等）は、入口へつながる
 * 進入路として扱う。
 */
export function isEntranceApproach(e: EntranceEdgeLike): boolean {
  return e.kind !== 'motorway' && e.kind !== 'service'
}

export type EntranceArrow = 'up' | 'left' | 'right'

/**
 * 進入方向から入口ランプへの曲がり方。Uターンに近いものは、その進入方向から
 * 入口へ進めるとは限らないため案内しない（null）。
 */
export function entranceArrow(angle: number): EntranceArrow | null {
  if (!Number.isFinite(angle) || Math.abs(angle) > 2.6) return null
  if (angle < -0.5) return 'left'
  if (angle > 0.5) return 'right'
  return 'up'
}

export interface EntranceTextInput {
  /** 分岐点名（○○入口・○○出入口など） */
  junctionName?: string
  /** exits.json の名前 */
  infoName?: string
  /** 入口ランプの destination */
  rampDest?: string
  /** 合流先本線の名前 */
  mainName?: string
  /** 合流先本線の ref */
  mainRef?: string
  /** 合流先本線の destination */
  mainDest?: string
}

export interface EntranceText {
  /** 入口名の地名部分（芝公園など。分からなければ空） */
  name: string
  /** 路線名（1号羽田線・都心環状線など） */
  route: string
  /** 路線記号（1・C1・CAなど） */
  ref: string
  /** 方面（羽田・横浜方面など。根拠がなければ空） */
  dest: string
  /** 板の見出し */
  header: string
}

/** 出入口名から地名部分だけを取り出す */
export function entranceBaseName(name?: string | null): string {
  if (!name) return ''
  return name
    .replace(/[（(](上り|下り|内回り|外回り)[）)]$/, '')
    .replace(/(出入口|入口|出口|ジャンクション|JCT|IC)$/i, '')
    .trim()
}

function shortEntranceRoute(name?: string): string {
  if (!name) return ''
  return name.replace(/^首都高速道路/, '').replace(/^首都高速/, '').trim() || name.trim()
}

function firstDest(dest?: string): string {
  if (!dest) return ''
  const parts = dest
    .split(/[;|]/)
    .map((t) => t.trim())
    .filter(Boolean)
  return parts[0] ?? ''
}

/**
 * 入口看板に出す文字を決める。名前・路線・方面は、データにあるものだけを使う。
 * 入口名が分からない場合は路線名で案内し、地名を捏造しない。
 */
export function entranceText(input: EntranceTextInput): EntranceText {
  const name = entranceBaseName(input.junctionName) || entranceBaseName(input.infoName)
  const route = shortEntranceRoute(input.mainName)
  let ref = (input.mainRef ?? '').split(/[;,/\s]/).map((t) => t.trim()).filter(Boolean)[0] ?? ''
  if (!ref) ref = route.match(/^(\d+)号/)?.[1] ?? ''
  let dest = firstDest(input.rampDest) || firstDest(input.mainDest)
  // 路線名・入口名そのものが destination に入っている場合は、方面として重ねない
  if (dest === name || dest === route || (route && dest.includes(route))) dest = ''
  if (dest && !/方面$/.test(dest) && !/方面/.test(dest)) dest = `${dest}方面`
  const header = /首都高速|首都高/.test(input.mainName ?? '') ? '首都高速入口' : '高速入口'
  return { name, route, ref, dest, header }
}

/** 入口看板の主見出し（○○入口。名前が無ければ路線名で案内する） */
export function entranceTitle(text: EntranceText): string {
  if (text.name) return `${text.name}入口`
  if (text.route) return `${text.route}入口`
  return text.header
}
