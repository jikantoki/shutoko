/**
 * ナンバープレート。プレイヤーが自由に書き換えられる。
 */

export type PlateKind =
  | 'private' // 自家用（白地に緑文字）
  | 'commercial' // 事業用（緑地に白文字）
  | 'kei' // 軽自動車 自家用（黄地に黒文字）
  | 'keiCommercial' // 軽自動車 事業用（黒地に黄文字）

export interface Plate {
  kind: PlateKind
  /** 地名（例: 品川） */
  region: string
  /** 分類番号（例: 300） */
  classNo: string
  /** ひらがな（例: さ） */
  kana: string
  /** 一連指定番号（1〜4桁の数字） */
  number: string
  /** 字光式（普通車の自家用だけ。文字が光る） */
  illuminated?: boolean
}

const PLATE_REGIONS = [
  '品川', '足立', '練馬', '板橋', '杉並', '世田谷', '江東', '葛飾', '多摩', '八王子',
  '横浜', '川崎', '湘南', '相模', '千葉', '習志野', '野田', '柏', '大宮', '所沢',
  '川越', '春日部', '越谷', '熊谷', '水戸', 'つくば', '宇都宮', '前橋', '高崎',
]
// 自家用で使われるひらがな（お・し・へ・ん は除く）
const PLATE_KANA = 'あいうえかきくけこさすせそたちつてとなにぬねのはひふほまみむめもやゆよらりるれろわ'

/** ランダムなナンバープレート（初回アクセス時の割り振り用） */
export function randomPlate(): Plate {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]
  const kei = Math.random() < 0.3
  return {
    kind: kei ? 'kei' : 'private',
    region: pick(PLATE_REGIONS),
    classNo: kei ? pick(['580', '581', '582', '583', '584', '585']) : pick(['300', '301', '302', '303', '304', '305', '500', '501', '502', '503', '504', '505']),
    kana: PLATE_KANA[Math.floor(Math.random() * PLATE_KANA.length)],
    number: String(1 + Math.floor(Math.random() * 9999)),
  }
}

export const DEFAULT_PLATE: Plate = {
  kind: 'private',
  region: '品川',
  classNo: '300',
  kana: 'さ',
  number: '1234',
}

/** 入力をプレートとして使える形に整える（長すぎる文字などを切る） */
export function sanitizePlate(p: Partial<Plate>): Plate {
  const kinds: PlateKind[] = ['private', 'commercial', 'kei', 'keiCommercial']
  const digits = String(p.number ?? '').replace(/[^0-9]/g, '').slice(0, 4)
  const kind = kinds.includes(p.kind as PlateKind) ? (p.kind as PlateKind) : 'private'
  return {
    kind,
    illuminated: kind === 'private' && p.illuminated === true,
    region: String(p.region ?? DEFAULT_PLATE.region).slice(0, 4) || DEFAULT_PLATE.region,
    classNo: String(p.classNo ?? '').replace(/[^0-9A-Za-z]/g, '').slice(0, 3) || '300',
    kana: Array.from(String(p.kana ?? 'さ'))[0] ?? 'さ',
    number: digits || '1',
  }
}

/** 一連番号の表示（4桁は「12-34」、それ未満は「・」で埋める） */
export function formatPlateNumber(num: string): string {
  const d = num.replace(/[^0-9]/g, '').slice(0, 4)
  if (d.length === 4) return `${d.slice(0, 2)}-${d.slice(2)}`
  return '・'.repeat(4 - d.length) + d
}
