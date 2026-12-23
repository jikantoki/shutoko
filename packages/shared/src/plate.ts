/**
 * ナンバープレート。プレイヤーが自由に書き換えられる。
 */

export type PlateKind =
  | 'private' // 自家用（白地に緑文字）
  | 'commercial' // 事業用（緑地に白文字）
  | 'kei' // 軽自動車 自家用（黄地に黒文字）
  | 'keiCommercial' // 軽自動車 事業用（黒地に黄文字）

/** プレイヤーが選ぶのは用途（自家用／事業用）だけ。実際の色は車種から自動で決まる */
export type PlateUse = 'private' | 'commercial'

/** 軽自動車の車種か（プレイヤー車種・MOB車種とも 'kei' / 'kei-*'） */
export function isKeiModel(model: string): boolean {
  return model === 'kei' || model.startsWith('kei-')
}

/** 2輪（バイク・原付）の車種か。ナンバーの並びが4輪と違う（上段=分類番号・地名・ひらがな） */
export function isTwoWheelModel(model: string): boolean {
  return model === 'bike' || model === 'super-bike' || model === 'moped'
}

/** 保存済みの kind から用途を取り出す（旧データの4種類も自家用／事業用に読み替える） */
export function plateUse(kind: PlateKind): PlateUse {
  return kind === 'commercial' || kind === 'keiCommercial' ? 'commercial' : 'private'
}

/**
 * 用途と車種から実際のナンバーの種類（色）を決める。
 * 軽自動車は自家用=黄・事業用=黒、それ以外（普通車・バイク等）は自家用=白・事業用=緑
 */
export function plateKindForModel(use: PlateUse, model: string): PlateKind {
  if (isKeiModel(model)) return use === 'commercial' ? 'keiCommercial' : 'kei'
  return use
}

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

/**
 * 全国のナンバープレート表示地名（ご当地ナンバー含む、138件）。
 * 地名入力欄の「ランダム」ボタンと初回割り振りで使う。
 */
export const PLATE_REGIONS = [
  // 北海道
  '札幌', '函館', '旭川', '室蘭', '釧路', '帯広', '北見', '知床', '苫小牧', '十勝',
  // 東北
  '青森', '弘前', '八戸', '岩手', '盛岡', '平泉', '宮城', '仙台', '秋田', '山形',
  '庄内', '福島', '会津', '郡山', 'いわき', '白河',
  // 関東
  '水戸', '土浦', 'つくば', '宇都宮', '那須', 'とちぎ', '前橋', '高崎', '群馬', '埼玉',
  '大宮', '川越', '所沢', '熊谷', '春日部', '越谷', '川口', '千葉', '習志野', '野田',
  '柏', '松戸', '市川', '船橋', '成田', '袖ヶ浦', '市原', '品川', '足立', '練馬',
  '板橋', '杉並', '世田谷', '江東', '葛飾', '多摩', '八王子', '横浜', '川崎', '相模',
  '湘南', '横須賀',
  // 中部
  '新潟', '長岡', '上越', '富山', '石川', '金沢', '福井', '山梨', '富士山', '長野',
  '松本', '諏訪', '岐阜', '飛騨', '静岡', '浜松', '沼津', '伊豆', '富士', '名古屋',
  '尾張小牧', '三河', '岡崎', '豊橋', '豊田', '一宮', '春日井',
  // 近畿
  '三重', '鈴鹿', '伊勢志摩', '四日市', '滋賀', '京都', '大阪', 'なにわ', '和泉', '堺',
  '神戸', '姫路', '奈良', '飛鳥', '和歌山',
  // 中国
  '鳥取', '島根', '出雲', '岡山', '倉敷', '広島', '福山', '山口', '下関',
  // 四国
  '徳島', '香川', '高松', '愛媛', '松山', '高知',
  // 九州・沖縄
  '福岡', '北九州', '久留米', '筑豊', '佐賀', '長崎', '佐世保', '熊本', '大分', '宮崎',
  '鹿児島', '奄美', '沖縄',
] as const

/** 全国の表示地名から完全ランダムに1つ選ぶ */
export function randomPlateRegion(): string {
  return PLATE_REGIONS[Math.floor(Math.random() * PLATE_REGIONS.length)]
}
// 自家用で使われるひらがな（お・し・へ・ん は除く）
const PLATE_KANA = 'あいうえかきくけこさすせそたちつてとなにぬねのはひふほまみむめもやゆよらりるれろわ'

/**
 * MOB が事業用ナンバー（普通車・2輪は緑、軽は黒）になる割合（車種ごと）。
 * ナンバーの見た目（クライアントの plateAtlas）と、ローダウンの対象外判定（protocol の mobCarOptions）で共通に使う
 */
export function mobCommercialRate(type: string): number {
  return type === 'taxi' ? 1 : type === 'truck' || type === 'bus' ? 0.9 : type === 'kei-van' ? 0.85 : type === 'one-box' ? 0.6 : type === 'kei-truck' ? 0.5 : 0.1
}

/** MOB のナンバーが事業用（緑・黒）か。車の番号から決めるので、同じ車はいつも同じ */
export function mobPlateIsCommercial(id: number, type: string): boolean {
  const h2 = Math.imul(id ^ 0x27d4eb2f, 0x85ebca6b) >>> 0
  return (h2 % 1000) / 1000 < mobCommercialRate(type)
}

/** ランダムなナンバープレート（初回アクセス時の割り振り用。初回車種は軽自動車なので黄色） */
export function randomPlate(): Plate {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]
  return {
    kind: 'kei',
    region: pick(PLATE_REGIONS),
    classNo: pick(['580', '581', '582', '583', '584', '585']),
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

/**
 * 入力をプレートとして使える形に整える（長すぎる文字などを切る）。
 * model を渡すと、保存済み kind の用途（自家用／事業用）を保ったまま
 * 色を車種に合わせて決め直す（旧データで軽自動車に白ナンバー等が付いていても直る）
 */
export function sanitizePlate(p: Partial<Plate>, model?: string): Plate {
  const kinds: PlateKind[] = ['private', 'commercial', 'kei', 'keiCommercial']
  const digits = String(p.number ?? '').replace(/[^0-9]/g, '').slice(0, 4)
  const saved = kinds.includes(p.kind as PlateKind) ? (p.kind as PlateKind) : 'private'
  const kind = model ? plateKindForModel(plateUse(saved), model) : saved
  return {
    kind,
    illuminated: kind === 'private' && p.illuminated === true,
    region: String(p.region ?? DEFAULT_PLATE.region).slice(0, 4) || DEFAULT_PLATE.region,
    classNo: String(p.classNo ?? '').replace(/[^0-9A-Za-z]/g, '').slice(0, 3) || '300',
    kana: Array.from(String(p.kana ?? 'さ'))[0] ?? 'さ',
    number: digits || '1',
  }
}

/**
 * ナンバーを1行の文字で表す（トップ画面の表示等）。
 * 4輪は「地名 分類番号 ひらがな 番号」、2輪は実物どおり「分類番号 地名 ひらがな 番号」
 */
export function formatPlateText(plate: Plate, model?: string): string {
  return model && isTwoWheelModel(model)
    ? `${plate.classNo} ${plate.region} ${plate.kana} ${plate.number}`
    : `${plate.region} ${plate.classNo} ${plate.kana} ${plate.number}`
}

/** 一連番号の表示（4桁は「12-34」、それ未満は「・」で埋める） */
export function formatPlateNumber(num: string): string {
  const d = num.replace(/[^0-9]/g, '').slice(0, 4)
  if (d.length === 4) return `${d.slice(0, 2)}-${d.slice(2)}`
  return '・'.repeat(4 - d.length) + d
}
