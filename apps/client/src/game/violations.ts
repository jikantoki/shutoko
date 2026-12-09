/**
 * 違反履歴（端末に保存。再読み込みしても消えない）。
 * 種類ごとの累計（ランキング用）と、直近の履歴（日時・場所）を持つ。
 */
import { reactive } from 'vue'

export interface ViolationEntry {
  kind: string
  /** 現実の日時（epoch ms） */
  at: number
  /** 場所（道路名など） */
  road: string
}

interface ViolationStore {
  counts: Record<string, number>
  history: ViolationEntry[]
}

const KEY = 'shutoko.violations.v1'
const HISTORY_MAX = 500

function load(): ViolationStore {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (saved && typeof saved === 'object') {
      return {
        counts: saved.counts && typeof saved.counts === 'object' ? saved.counts : {},
        history: Array.isArray(saved.history) ? saved.history.slice(0, HISTORY_MAX) : [],
      }
    }
  } catch {
    // 壊れた保存は無視
  }
  return { counts: {}, history: [] }
}

export const violationStore = reactive<ViolationStore>(load())

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(violationStore))
  } catch {
    // 保存できなくても遊べるようにする
  }
}

/** 違反を1件記録する */
export function recordViolation(kind: string, road = ''): void {
  violationStore.counts[kind] = (violationStore.counts[kind] ?? 0) + 1
  violationStore.history.unshift({ kind, at: Date.now(), road })
  if (violationStore.history.length > HISTORY_MAX) {
    violationStore.history.length = HISTORY_MAX
  }
  save()
}

/** 履歴をすべて消す */
export function clearViolations(): void {
  violationStore.counts = {}
  violationStore.history = []
  save()
}

/** 累計の合計 */
export function totalViolations(): number {
  return Object.values(violationStore.counts).reduce((a, b) => a + b, 0)
}
