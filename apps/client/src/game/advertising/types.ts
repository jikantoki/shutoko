/**
 * 屋外広告システムの型定義（2026-12-25、Muse51）。
 *
 * 広告主（Advertiser）と広告クリエイティブ（AdCreative）を分けて管理し、
 * 新しい広告は「データ＋描画関数を registry に足す」だけで増やせる形にする。
 * 外部広告ネットワーク・配信サーバー・行動追跡は持たない。素材は同梱の
 * ローカル画像か Canvas 描画のみ。
 */

/** 広告枠の種類。屋上広告塔 / ビル壁面の大型広告 / 縦長の壁看板 */
export type AdPlacementKind = 'rooftop' | 'wall' | 'vertical'

/** クリエイティブの縦横比クラス（アトラスのコマ寸法と対応する） */
export type AdAspectClass = 'landscape' | 'square' | 'vertical'

/**
 * 公共施設の詳細分類（Muse52 の建物分類改修と統合時に受け取る想定）。
 * ここに挙げた施設には商業広告（登録広告・架空広告とも）を出さない。
 */
export type PublicFacilityKind =
  | 'elementary-school'
  | 'junior-high-school'
  | 'high-school'
  | 'university'
  | 'kindergarten'
  | 'nursery'
  | 'fire-station'
  | 'fire-substation'
  | 'police-station'
  | 'police-box'
  | 'government-office'
  | 'ward-office'
  | 'city-office'
  | 'public-facility'
  | 'hospital'
  | 'religious-facility'

/** 画像素材の出典・利用条件。ローカル画像型クリエイティブが参照する */
export interface AdAssetRef {
  id: string
  kind: 'image' | 'canvas'
  /** public/ からの相対パス（画像型のみ。先頭の / は付けない） */
  path?: string
  /** 原本の MIME タイプ（base64 保存素材を復号して Blob 化するときに使う） */
  mimeType?: string
  /** 素材の出典 */
  source: string
  /** 利用条件 */
  license: string
  /** 原本ファイルの SHA-256（改変検知用。画像型で原本を保持する場合） */
  sha256?: string
  width?: number
  height?: number
  bytes?: number
}

export interface Advertiser {
  id: string
  name: string
  enabled: boolean
  /**
   * 登録広告枠の中で抽選される広告主か。架空広告（fictional）は false で、
   * 登録広告に当たらなかった枠の既定表示としてだけ使う。
   */
  registered: boolean
  /** 登録広告枠内での抽選重み（広告主が増えたときに使う） */
  weight: number
  category: string
  /** 表示可能地域（未指定は全域）。地域IDは配置側の region と突き合わせる */
  regions?: string[]
  source: string
  license: string
}

/** Canvas 描画時に渡す読み込み済み画像（素材ID → 画像） */
export interface AdDrawAssets {
  images: ReadonlyMap<string, CanvasImageSource>
}

export type AdDrawFn = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  assets: AdDrawAssets,
) => void

export interface AdCreative {
  id: string
  advertiserId: string
  name: string
  enabled: boolean
  category: string
  /** 同じ広告主の中での抽選重み */
  weight: number
  placements: AdPlacementKind[]
  aspect: AdAspectClass
  /** アトラスのコマ寸法（px）。描画関数はこの縦横比で描く */
  cellWidth: number
  cellHeight: number
  /** この広告を出せる最小の枠サイズ（m）。小さすぎる枠では文字が読めないため除く */
  minWidthM: number
  minHeightM: number
  /** 昼間の明るさ倍率（1 が標準。白地など眩しいものは下げる） */
  dayBrightness: number
  /** 夜間の発光倍率（1 が標準。黒地は文字だけ光るよう控えめに、白地は白飛び防止で下げる） */
  nightGlow: number
  regions?: string[]
  /** 参照する画像素材（無いものは Canvas 描画のみ） */
  asset?: AdAssetRef
  /** Canvas 描画関数。画像型でも背景・文字の合成に使う */
  draw: AdDrawFn
}

/** 広告枠1つ分の文脈。抽選はこの内容だけで決まる（決定論的） */
export interface AdSlotContext {
  placement: AdPlacementKind
  /** 枠を一意に指すID（建物ID・座標などから作る。読み込み順に依存させない） */
  slotId: string
  buildingId?: string
  x: number
  z: number
  widthM: number
  heightM: number
  /** PLATEAU 由来の用途クラス（6 文化厚生 / 7 教育 / 8 官公庁は商業広告の対象外） */
  usageClass?: number
  /** Muse52 の詳細分類（統合後に渡される想定。未統合でも usageClass で動く） */
  publicFacilityKind?: PublicFacilityKind | string
  /**
   * 商業広告を出してよいかの明示指定。指定があれば用途クラス判定より優先する
   * （Muse52 側で施設単位に判定済みの結果を受け取るための口）。
   */
  allowCommercialAds?: boolean
  region?: string
}

export type AdSelection =
  | { kind: 'registered'; advertiser: Advertiser; creative: AdCreative }
  | { kind: 'fictional'; index: number; fallbackReason?: string }
  | { kind: 'none'; reason: 'public-facility' | 'ineligible-slot' }

export interface AdRegistry {
  advertisers: Advertiser[]
  creatives: AdCreative[]
}
