/**
 * 画質プリセット。Android は「低〜中」、Windows は「高」を想定。
 */
export type QualityLevel = 'low' | 'mid' | 'high'

export interface QualityPreset {
  label: string
  /** 画面の解像度の倍率（1 = そのまま） */
  pixelRatio: number
  /** 光のにじみ（ブルーム） */
  bloom: boolean
  /** 接地感を出す環境遮蔽（GTAO） */
  ao: boolean
  /** ポストプロセス時のアンチエイリアス（MSAA のサンプル数） */
  msaa: number
  /** 建物を読み込む半径（m） */
  buildingRadius: number
  /** この半径（m）以内は、LOD2（屋根の形・外壁の凹凸）で表示する。0 なら使わない */
  lod2Radius: number
  /** 道路パーツを表示する半径（m） */
  roadRadius: number
  /** 描画する最大距離（霧で隠す） */
  viewDistance: number
  /** 路面の光だまり */
  lightPools: boolean
  antialias: boolean
  /** 太陽の影（車の周り約200m） */
  shadows: boolean
  shadowMapSize: number
  /** 車の細部（ガラスの透過・MOB のナンバー） */
  carDetail: boolean
  /** ホイールの描画とタイヤの回転（低では省略して真っ黒なタイヤだけ） */
  wheels: boolean
  /** 車のボディに映る景色の画像の大きさ（0 = 空だけ映す）と、1フレームに撮る方向の数 */
  reflectionSize: number
  reflectionFaces: number
}

export const QUALITY: Record<QualityLevel, QualityPreset> = {
  low: {
    label: '低',
    pixelRatio: 0.75,
    bloom: false,
    ao: false,
    msaa: 0,
    buildingRadius: 900,
    lod2Radius: 0,
    roadRadius: 1200,
    viewDistance: 1300,
    lightPools: false,
    antialias: false,
    shadows: false,
    shadowMapSize: 1024,
    carDetail: false,
    wheels: false,
    reflectionSize: 0,
    reflectionFaces: 0,
  },
  mid: {
    label: '中',
    pixelRatio: 1,
    bloom: true,
    ao: false,
    msaa: 2,
    buildingRadius: 1500,
    lod2Radius: 600,
    roadRadius: 1800,
    viewDistance: 2000,
    lightPools: true,
    antialias: false,
    shadows: false,
    shadowMapSize: 1024,
    carDetail: false,
    wheels: true,
    reflectionSize: 64,
    reflectionFaces: 1,
  },
  high: {
    label: '高',
    pixelRatio: Math.min(globalThis.devicePixelRatio ?? 1, 2),
    bloom: true,
    ao: true,
    msaa: 4,
    buildingRadius: 2500,
    lod2Radius: 1100,
    roadRadius: 2800,
    viewDistance: 3000,
    lightPools: true,
    antialias: true,
    shadows: true,
    shadowMapSize: 2048,
    carDetail: true,
    wheels: true,
    reflectionSize: 128,
    reflectionFaces: 1,
  },
}
