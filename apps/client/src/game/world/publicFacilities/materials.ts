/**
 * 公共施設の外壁素材と寸法の表（R4 Muse52）。
 * シェーダー（buildingMaterial.ts のスタイル17〜28）と同じ値を
 * プレビュー・テスト・ドキュメントから参照できるようにしたもの。
 * 素材は日本の公共建築に多い吹付タイル/リシン/モルタル/打ち放し/
 * 淡ベージュ・灰白タイル/白パネル/アイボリー塗装を低彩度で使い分ける。
 */
export interface PublicFacadeSpec {
  style: number
  label: string
  material: string
  floorH: number
  bayW: number
  /** 窓範囲 [横始, 横終, 縦始, 縦終]（格子内の割合） */
  win: [number, number, number, number]
  /** 壁色の基準（線形に近い値。シェーダー側と同じ） */
  wall: [number, number, number]
  roughness: number
}

export const PUBLIC_FACADE_SPECS: PublicFacadeSpec[] = [
  { style: 17, label: '校舎A 昭和〜平成初期', material: '吹付タイル/リシン吹付（黄ばみ・雨だれ）', floorH: 3.6, bayW: 3.6, win: [0.06, 0.94, 0.34, 0.86], wall: [0.56, 0.53, 0.46], roughness: 0.92 },
  { style: 18, label: '校舎B 外壁改修済み', material: '淡ベージュ塗装/アイボリー', floorH: 3.6, bayW: 3.6, win: [0.06, 0.94, 0.34, 0.86], wall: [0.6, 0.57, 0.5], roughness: 0.85 },
  { style: 19, label: '校舎C 新しいRC', material: '灰白パネル/磁器質タイル', floorH: 3.7, bayW: 3.6, win: [0.07, 0.93, 0.32, 0.87], wall: [0.58, 0.59, 0.58], roughness: 0.7 },
  { style: 20, label: '体育館・スポーツ施設', material: 'クリーム色モルタル/金属サイディング・折板', floorH: 0, bayW: 3.6, win: [0.08, 0.92, 0.64, 0.88], wall: [0.58, 0.55, 0.47], roughness: 0.8 },
  { style: 21, label: '消防署・出張所', material: 'ライトグレー/白タイル＋赤アクセント', floorH: 3.8, bayW: 3.7, win: [0.18, 0.82, 0.32, 0.82], wall: [0.59, 0.6, 0.6], roughness: 0.75 },
  { style: 22, label: '警察署', material: 'ベージュ/灰・茶系タイル、RC', floorH: 3.8, bayW: 3.0, win: [0.2, 0.8, 0.3, 0.8], wall: [0.54, 0.49, 0.42], roughness: 0.78 },
  { style: 23, label: '交番', material: '白/グレー塗装・正面ガラス', floorH: 3.1, bayW: 2.6, win: [0.12, 0.88, 0.3, 0.84], wall: [0.6, 0.61, 0.6], roughness: 0.8 },
  { style: 24, label: '庁舎（市役所・区役所・官公庁）', material: '打ち放し/ベージュタイル・石材風低層部', floorH: 3.9, bayW: 3.2, win: [0.08, 0.92, 0.3, 0.82], wall: [0.56, 0.53, 0.47], roughness: 0.82 },
  { style: 25, label: '病院・診療所', material: '白/クリームタイル・設備階ルーバー', floorH: 3.7, bayW: 3.0, win: [0.16, 0.84, 0.32, 0.84], wall: [0.62, 0.61, 0.57], roughness: 0.68 },
  { style: 26, label: '図書館・公民館・汎用公共', material: '低彩度タイル・大きな採光窓', floorH: 3.8, bayW: 3.4, win: [0.1, 0.9, 0.28, 0.84], wall: [0.55, 0.51, 0.45], roughness: 0.8 },
  { style: 27, label: '公営住宅', material: '淡色塗装/タイル・外廊下帯', floorH: 2.9, bayW: 3.4, win: [0.14, 0.66, 0.34, 0.88], wall: [0.56, 0.54, 0.49], roughness: 0.85 },
  { style: 28, label: '学校付属棟', material: 'モルタル/波板・金属扉', floorH: 3.2, bayW: 3.0, win: [0.24, 0.76, 0.48, 0.86], wall: [0.52, 0.5, 0.45], roughness: 0.88 },
]
