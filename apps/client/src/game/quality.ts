/**
 * 画質プリセット。
 * 低 = スマホでも遊べる / 中 = デスクトップPCのオンボードでも動く /
 * 高 = GTX 1080 で快適 / 最高 = 考えられる限りの最高画質
 */
export type QualityLevel = 'low' | 'mid' | 'high' | 'ultra'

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
  /** 車のボディ・ガラスに映る景色の画像の大きさ（0 = 空だけ映す）と、1フレームに撮る方向の数 */
  reflectionSize: number
  reflectionFaces: number
  /** 映り込みにほかの車（MOB）も写す */
  reflectTraffic: boolean
  /** 小物（自販機・看板・コーン等）の配置密度 0〜1 */
  propDensity: number
  /** 街路樹・植え込みの配置密度 0〜1 */
  treeDensity: number
  /** 雨粒パーティクルの数（0 = 雨粒なし。路面の濡れだけ） */
  rainParticles: number
  /** ポストプロセスの段階。0 = なし / 1 = ブルーム+グレード / 2 = +色収差・フレア等 / 3 = +被写界深度・モーションブラー */
  postFx: number
  /** 環境マップ（空の映り込み）の解像度 */
  envSize: number
  /** 太陽の影を落とす範囲の半径（m） */
  shadowRadius: number
  /** 生成テクスチャの解像度倍率 */
  textureScale: number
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
    reflectTraffic: false,
    propDensity: 0.15,
    treeDensity: 0.2,
    rainParticles: 0,
    postFx: 0,
    envSize: 64,
    shadowRadius: 120,
    textureScale: 0.5,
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
    reflectionSize: 96,
    reflectionFaces: 1,
    reflectTraffic: false,
    propDensity: 0.5,
    treeDensity: 0.55,
    rainParticles: 1500,
    postFx: 1,
    envSize: 128,
    shadowRadius: 200,
    textureScale: 1,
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
    reflectionSize: 256,
    reflectionFaces: 2,
    reflectTraffic: false,
    propDensity: 0.85,
    treeDensity: 0.85,
    rainParticles: 4000,
    postFx: 2,
    envSize: 256,
    shadowRadius: 320,
    textureScale: 1,
  },
  ultra: {
    label: '最高',
    pixelRatio: Math.min(globalThis.devicePixelRatio ?? 1, 2),
    bloom: true,
    ao: true,
    msaa: 8,
    buildingRadius: 3500,
    lod2Radius: 1600,
    roadRadius: 3800,
    viewDistance: 4200,
    lightPools: true,
    antialias: true,
    shadows: true,
    shadowMapSize: 4096,
    carDetail: true,
    wheels: true,
    reflectionSize: 512,
    reflectionFaces: 3,
    reflectTraffic: true,
    propDensity: 1,
    treeDensity: 1,
    rainParticles: 9000,
    postFx: 3,
    envSize: 512,
    shadowRadius: 480,
    textureScale: 2,
  },
}
