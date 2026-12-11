/**
 * 外部3Dアセット（GLBモデル・PBRテクスチャ・デカール・スカイボックス）の登録簿。
 *
 * 「どの要素に、どのアセットファイルを使うか」はここ1か所で宣言する。
 * 登録が無い要素・読み込みに失敗した要素は、今までどおり手続き生成で描く
 * （アセットを消して登録を外せば、見た目は元に戻る）。
 *
 * アセットファイルの置き場は apps/client/public/assets/ 以下
 * （models/・textures/・decals/・skybox/）。手順の詳細は
 * apps/client/public/assets/README.md を読むこと。
 *
 * 登録の書き方（例。実ファイルが無いうちはコメントのままにしておく）:
 *
 *   'tree/0': {
 *     kind: 'model',
 *     url: 'assets/models/tree/keyaki.glb',
 *     license: 'CC0',
 *     source: 'https://3d.freegameui.net/ （取得日 2026-12-13）',
 *     transform: { targetHeight: 7 }, // 高さ7mに合わせて拡大縮小。原点は足元に寄せる
 *   },
 *   'texture/road-asphalt': {
 *     kind: 'pbr',
 *     maps: {
 *       map: 'assets/textures/road/asphalt_color.jpg',
 *       normalMap: 'assets/textures/road/asphalt_normal.jpg',
 *       roughnessMap: 'assets/textures/road/asphalt_roughness.jpg',
 *     },
 *     license: 'CC0',
 *     source: 'https://3d.freegameui.net/ （取得日 2026-12-13）',
 *     repeat: [2, 4],
 *   },
 */

/** モデルの向き・大きさ・原点の正規化（loader.ts が読み込み時に適用する） */
export interface ModelTransform {
  /** 一様スケール（省略時 1） */
  scale?: number
  /** 目標の高さ（m）。指定すると scale より優先し、モデルの高さがこれになるよう拡大縮小する */
  targetHeight?: number
  /** Y軸まわりの回転（度）。モデルの正面を要素の正面（下の ASSET_SLOTS 参照）に合わせる */
  rotateYDeg?: number
  /** X軸まわりの回転（度）。Z-up のモデルを起こすときなど */
  rotateXDeg?: number
  /** 正規化後の平行移動（m）。原点の微調整用 */
  offset?: [number, number, number]
  /**
   * 原点を底面中心（足元）に寄せるか。既定 true。
   * 車両のように原点が車体中心にあるべきモデルでは false にして offset で合わせる。
   */
  groundOrigin?: boolean
}

interface AssetEntryBase {
  /** ライセンス（例: 'CC0'）。public/assets/LICENSES.md にも同じ内容を残す */
  license: string
  /** 入手元（URLと取得日） */
  source: string
  /** 任意のメモ（三角形数、元の単位、加工内容など） */
  note?: string
}

/** GLBモデル（FBXは事前にGLBへ変換して置く。読み込みは GLTFLoader のみ） */
export interface ModelAssetEntry extends AssetEntryBase {
  kind: 'model'
  /** public/ からの相対パス（先頭の / は付けない。BASE_URL は loader が足す） */
  url: string
  transform?: ModelTransform
}

/** PBRテクスチャ一式。無いマップは省略でき、その分は手続き生成・既定値のまま */
export interface PbrAssetEntry extends AssetEntryBase {
  kind: 'pbr'
  maps: {
    /** ベースカラー（sRGBとして読む） */
    map?: string
    /** 法線（リニアとして読む） */
    normalMap?: string
    /** 粗さ（リニア） */
    roughnessMap?: string
    /** 金属度（リニア） */
    metalnessMap?: string
    /** AO（リニア。UV2ではなく通常UVで使う前提） */
    aoMap?: string
  }
  /** タイル繰り返し [u, v]（省略時 [1, 1]） */
  repeat?: [number, number]
  /** 法線の強さ（省略時 1） */
  normalScale?: number
}

/** デカール（路面の汚れ・ひび等を貼るための画像。貼る側の実装は要素ごと） */
export interface DecalAssetEntry extends AssetEntryBase {
  kind: 'decal'
  url: string
}

/** スカイボックス（正距円筒の1枚絵。昼夜で切り替える場合は skybox/day・skybox/night の2件） */
export interface SkyboxAssetEntry extends AssetEntryBase {
  kind: 'skybox'
  url: string
}

export type AssetEntry = ModelAssetEntry | PbrAssetEntry | DecalAssetEntry | SkyboxAssetEntry

/**
 * 登録簿本体。キーは「要素カテゴリ/名前」（ASSET_SLOTS 参照）。
 * 現在は外部アセット未導入のため空で、全要素が手続き生成のまま。
 */
export const ASSET_REGISTRY: Record<string, AssetEntry> = {
  // ここに登録する（書き方はファイル冒頭の例と public/assets/README.md）
}

/** 要素の接続点の棚卸し。新しい要素を差し替え可能にしたら、ここにも1行足す */
export interface AssetSlot {
  /** 登録キー（<n> は番号に置き換える） */
  key: string
  /** 要素 */
  element: string
  /** 差し替えの入口（ファイルと関数） */
  hook: string
  /** 未登録・読み込み失敗時の見た目 */
  fallback: string
  /** モデルの正面・原点の約束 */
  convention: string
}

export const ASSET_SLOTS: AssetSlot[] = [
  {
    key: 'tree/<0-6>（tree/default で全樹種共通）',
    element: '街路樹（樹種は Trees.ts の TREE_SPECIES の順）',
    hook: 'Props.ts buildTile（cachedModelParts）',
    fallback: 'Trees.ts の手続き生成ジオメトリ',
    convention: '原点=足元、+Y=上。個体ごとに回転・スケールのばらつきが付く',
  },
  {
    key: 'hedge/<0-2>（hedge/default で共通）',
    element: '植え込み・低木（Trees.ts の HEDGE_KINDS の順）',
    hook: 'Props.ts buildTile（cachedModelParts）',
    fallback: 'Trees.ts の手続き生成ジオメトリ',
    convention: '原点=足元、+Y=上',
  },
  {
    key: 'prop/vending, prop/sign, prop/pole-sign, prop/cone, prop/drum, prop/bus-stop, prop/hydrant, prop/trash, prop/utility-pole',
    element: '道路沿いの小物（自販機・立て看板・袖看板・コーン・クッションドラム・バス停・消火栓・ゴミ箱・電柱）',
    hook: 'Props.ts buildTile（cachedModelParts）',
    fallback: 'Props.ts の手続き生成ジオメトリ',
    convention: '原点=足元、+Z=正面（道路を向く側）、+X=右',
  },
  {
    key: 'signal/pole, signal/head, signal/ped-head',
    element: '信号機の柱・車両用灯器・歩行者用灯器（灯火の点灯は従来どおり別メッシュ）',
    hook: 'Signals.ts コンストラクタ（cachedModelParts の先頭パーツ）',
    fallback: 'Signals.ts の手続き生成ジオメトリ',
    convention: '原点=足元（灯器は中心）、灯器の表=-X（来る車の方）、+Y=上',
  },
  {
    key: 'streetlight',
    element: '街灯（柱・アーム・灯具）',
    hook: '未配線。RoadBuilder.ts のタイルジオメトリ生成に街灯が焼き込まれているため、差し替え時は街灯だけ別 InstancedMesh に切り出す作業が先に要る',
    fallback: 'RoadBuilder.ts の手続き生成（光だまりは textures.ts の lightPoolTexture）',
    convention: '原点=足元、アームは +X 方向へ張り出す想定',
  },
  {
    key: 'texture/road-asphalt',
    element: '道路アスファルトの法線・粗さ（ベースカラーは車線標示を描く手続きテクスチャのまま）',
    hook: 'world/textures.ts asphaltNormalTexture / roadRoughnessTexture（cachedPbrSet）',
    fallback: 'Canvas 生成の法線・粗さテクスチャ',
    convention: '継ぎ目なくタイルできること。繰り返しは repeat で指定',
  },
  {
    key: 'texture/building-facade',
    element: '建物ファサード',
    hook: '未配線。buildingMaterial.ts のシェーダーが窓・壁を手続き生成しているため、差し替え時はシェーダーへの接続が要る（applyPbrToMaterial は用意済み）',
    fallback: 'buildingMaterial.ts の手続き生成シェーダー',
    convention: '継ぎ目なくタイルできること',
  },
  {
    key: 'texture/ground, texture/sidewalk, texture/concrete',
    element: '地面・歩道・コンクリート',
    hook: '未配線（world/textures.ts の groundTexture / sidewalkTexture / concreteTexture が入口。road-asphalt と同じ方式で cachedPbrSet を見るよう足す）',
    fallback: 'Canvas 生成テクスチャ',
    convention: '継ぎ目なくタイルできること',
  },
  {
    key: 'vehicle/<車種名>',
    element: '車両（プレイヤー・MOB・駐車車両）',
    hook: '未配線。vehicles/CarFactory.ts の buildCarModel が車体・ホイール・ランプ等を部品ごとに作り、回転・点灯・色替えが部品名に依存するため、差し替え時は部品の対応付け設計が先に要る',
    fallback: 'CarFactory.ts の手続き生成（ハイポリゴン+丸みの恒久ルールあり）',
    convention: '+X=前、原点=車体中心の地面。ホイールは別パーツに分かれていること',
  },
  {
    key: 'skybox/day（skybox/night は将来の昼夜切替用）',
    element: '空（スカイボックス）',
    hook: 'Game.ts 起動時（cachedSkyboxTexture があれば scene.background にし、手続き生成の空を隠す）',
    fallback: 'Environment.ts の空シェーダー（昼夜・天気で色が変わる）',
    convention: '正距円筒（2:1）の1枚絵。登録すると昼夜・天気による空の変化は止まる点に注意',
  },
  {
    key: 'decal/<名前>',
    element: 'デカール（路面の汚れ・ひび・落書き等）',
    hook: '未配線。loadDecalTexture で読めることだけ用意済み。貼る場所ごとの実装が要る',
    fallback: 'なし（デカール自体が出ない）',
    convention: '透過PNG想定。ポリゴンオフセットで路面に重ねる',
  },
]

/** キーで登録を引く（無ければ undefined = 手続き生成のまま） */
export function assetEntry(key: string): AssetEntry | undefined {
  return ASSET_REGISTRY[key]
}

/** 種類を指定して引く。種類が違う登録は無かったものとして扱う */
export function modelEntry(key: string): ModelAssetEntry | undefined {
  const e = ASSET_REGISTRY[key]
  return e?.kind === 'model' ? e : undefined
}

export function pbrEntry(key: string): PbrAssetEntry | undefined {
  const e = ASSET_REGISTRY[key]
  return e?.kind === 'pbr' ? e : undefined
}

/** 登録されているキーの一覧（種類で絞れる） */
export function registeredKeys(kind?: AssetEntry['kind']): string[] {
  return Object.keys(ASSET_REGISTRY).filter((k) => !kind || ASSET_REGISTRY[k].kind === kind)
}
