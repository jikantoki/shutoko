/**
 * プロフィールカード（/profile の運転免許証風カード）の純粋な部品。
 * 番号の生成・都道府県と公安委員会の表記・免許の種類の判定だけを持ち、
 * 保存は state.ts の settings が受け持つ。
 */
import type { CarModel } from '@shutoko/shared'

/** 47都道府県（公安委員会の選択用） */
export const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
  '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
] as const

export type Prefecture = (typeof PREFECTURES)[number]

export function sanitizePrefecture(v: unknown): Prefecture {
  return (PREFECTURES as readonly string[]).includes(v as string) ? (v as Prefecture) : '東京都'
}

/** カード右下の発行者表記。東京都だけ警視庁、それ以外は○○県公安委員会（北海道・京都府・大阪府も実物どおり） */
export function commissionName(pref: Prefecture): string {
  return pref === '東京都' ? '警視庁' : `${pref}公安委員会`
}

/** 日付を YYYY-MM-DD にする（ローカル日付） */
export function toDateString(d: Date): string {
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** YYYY-MM-DD として妥当か */
export function isDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00`)
  return !Number.isNaN(d.getTime()) && toDateString(d) === v
}

/** YYYY-MM-DD を「2026年12月12日」にする */
export function formatDateJa(v: string): string {
  const [y, m, d] = v.split('-').map(Number)
  return `${y}年${m}月${d}日`
}

/**
 * 免許証番号（16桁）を生成する。
 * 形式: ランダム2桁＋初回プレイ年の下2桁＋ランダム11桁＋末尾0。
 * 一度生成したら settings に保存して変えない。
 */
export function generateLicenseNumber(firstPlayDate: string, rand: () => number = Math.random): string {
  const year2 = firstPlayDate.slice(2, 4)
  const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 10)).join('')
  return `${digits(2)}${year2}${digits(11)}0`
}

/** 保存済み番号が形式どおりか（16桁・3〜4桁目が初回プレイ年の下2桁・末尾0） */
export function isLicenseNumber(v: unknown, firstPlayDate: string): v is string {
  return typeof v === 'string' && /^\d{16}$/.test(v) && v.slice(2, 4) === firstPlayDate.slice(2, 4) && v.endsWith('0')
}

/** 車種から免許の種類欄で光らせる区分。タクシーは二種、バイクは大型自動二輪、それ以外は普通 */
export function licenseKind(model: CarModel): '普自二' | '大自二' | '普二' | '原付' {
  if (model === 'moped') return '原付'
  if (model === 'bike' || model === 'super-bike') return '大自二'
  if (model === 'taxi') return '普二'
  return '普自二'
}

/** 免許の条件等欄の表記（車種区分に応じた限定） */
export function licenseCondition(model: CarModel): string {
  if (model === 'moped') return '原付限定'
  if (model === 'bike' || model === 'super-bike') return '二輪車限定'
  if (model.startsWith('kei')) return '軽自動車限定'
  if (model === 'taxi') return '事業用限定'
  return '普通車限定'
}

/** 優良／一般の判定と帯の色。違反・事故が無ければ優良（金帯）、あれば一般（青帯） */
export function licenseRank(totalViolationsAndAccidents: number): { label: '優良' | '一般'; band: 'gold' | 'blue' } {
  return totalViolationsAndAccidents === 0 ? { label: '優良', band: 'gold' } : { label: '一般', band: 'blue' }
}
