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
 *     url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'keyaki_',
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
  /**
   * 樹木など、透過の葉カードを持つモデル。葉のマテリアルを両面・裏面でも法線を反転しない
   * 設定にする（loader.ts の tuneFoliageMaterial）。
   */
  foliage?: boolean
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
  /**
   * 1つの GLB に複数の要素が入っているとき、この名前で始まるメッシュだけを使う
   * （例: 街路樹の street-trees.glb は 'keyaki_' 'icho_' …）。同じ GLB は1回だけ読み、
   * マテリアルも共有する
   */
  nodePrefix?: string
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
    /**
     * detail 変調（輝度を平均 0.5 に正規化したグレースケール。リニア）。
     * ベースカラーを置き換えず、手続き生成の色へ掛けるためのもの（heroPbr.ts）
     */
    detailMap?: string
  }
  /**
   * 起動時の先読み（preloadRegisteredAssets）から外し、必要になったときに
   * loadPbrSet で読む。高画質以上でだけ使う重いテクスチャ用（G14 hero）
   */
  lazy?: boolean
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
 * 登録済みなのは街路樹7樹種と G14 hero-surface 4件（遅延読み込み）。
 */
export const ASSET_REGISTRY: Record<string, AssetEntry> = {
  // 街路樹（Free Game 3D Assets・CC0）。7樹種を tools/assets/build-tree-glb.mjs で1つの GLB に
  // まとめてある（葉はアトラス1枚・樹皮は共有テクスチャ＋頂点色。npm run assets:trees で再生成）
  'tree/0': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'keyaki_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ nature-tree-broadleaf-kit の TLI（シナノキ）（取得日 2026-12-14）',
    note: 'ケヤキの代わり。LOD0〜2つき',
    transform: { targetHeight: 8.5, foliage: true },
  },
  'tree/1': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'icho_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ nature-tree-seasonal-kit の TGI（黄葉のイチョウ。葉の色相を緑へ +55°）（取得日 2026-12-14）',
    note: 'イチョウの代わり。LOD0〜2つき',
    transform: { targetHeight: 9, foliage: true },
  },
  'tree/2': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'sakura_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ nature-tree-cherry-kit の CSY（ソメイヨシノの樹形。葉は broadleaf-kit のブナの葉に差し替えて葉桜）（取得日 2026-12-14）',
    note: 'サクラの代わり。LOD0〜2つき',
    transform: { targetHeight: 6.5, foliage: true },
  },
  'tree/3': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'kusunoki_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ nature-tree-mediterranean-broadleaf-kit の THO（トキワガシ）（取得日 2026-12-14）',
    note: 'クスノキの代わり。LOD0〜2つき',
    transform: { targetHeight: 7.5, foliage: true },
  },
  'tree/4': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'platanus_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ nature-tree-broadleaf-kit の TBE（ブナ）（取得日 2026-12-14）',
    note: 'プラタナスの代わり。LOD0〜2つき',
    transform: { targetHeight: 9, foliage: true },
  },
  'tree/5': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'matsu_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ nature-tree-japan-conifer-kit の JKR（クロマツ）（取得日 2026-12-14）',
    note: 'マツの代わり。LOD0〜2つき',
    transform: { targetHeight: 6.5, foliage: true },
  },
  'tree/6': {
    kind: 'model',
    url: 'assets/models/tree/street-trees.glb',
    nodePrefix: 'hanamizuki_',
    license: 'CC0',
    source: 'https://3d.freegameui.net/ town-street-tree-kit の TDW（ハナミズキ。LOD は元モデル付属）（取得日 2026-12-14）',
    note: 'ハナミズキの代わり。LOD0〜2つき',
    transform: { targetHeight: 5.2, foliage: true },
  },
  // G14 hero-surface（歩道・縁石・コンクリート壁・ガードレール）。
  // Poly Haven CC0 写真を detail / 法線 / 粗さの変調として重ねる
  // （ベースカラーは手続き生成のまま。assets/heroPbr.ts）。
  // 高画質以上でのみ遅延読み込み（lazy）。合計 1.52MiB・1枚 1024px 以内。
  // 加工は tools/assets/build-hero-pbr.py、台帳は public/assets/LICENSES.md
  'texture/hero-sidewalk': {
    kind: 'pbr',
    lazy: true,
    maps: {
      detailMap: 'assets/textures/ground/hero-sidewalk-detail.webp',
      normalMap: 'assets/textures/ground/hero-sidewalk-normal.webp',
      roughnessMap: 'assets/textures/ground/hero-sidewalk-rough.webp',
    },
    license: 'CC0',
    source: 'https://polyhaven.com/a/brushed_concrete_03 （取得日 2026-12-26）',
    note: '歩道上面。実寸2.0m。detailは輝度を平均0.5へ正規化',
    repeat: [1, 1.07],
    normalScale: 0.35,
  },
  'texture/hero-curb': {
    kind: 'pbr',
    lazy: true,
    maps: {
      detailMap: 'assets/textures/ground/hero-curb-detail.webp',
      roughnessMap: 'assets/textures/ground/hero-curb-rough.webp',
    },
    license: 'CC0',
    source: 'https://polyhaven.com/a/granular_concrete （取得日 2026-12-26）',
    note: '縁石の面。実寸2.4m。法線は歩道と同一マテリアルのため歩道側を共有',
    repeat: [0.83, 0.78],
    normalScale: 0.35,
  },
  'texture/hero-wall': {
    kind: 'pbr',
    lazy: true,
    maps: {
      detailMap: 'assets/textures/ground/hero-wall-detail.webp',
      normalMap: 'assets/textures/ground/hero-wall-normal.webp',
      roughnessMap: 'assets/textures/ground/hero-wall-rough.webp',
    },
    license: 'CC0',
    source: 'https://polyhaven.com/a/concrete_wall_006 （取得日 2026-12-26）',
    note: 'コンクリート壁。実寸2.0m',
    repeat: [2, 2],
    normalScale: 0.3,
  },
  'texture/hero-guardrail': {
    kind: 'pbr',
    lazy: true,
    maps: {
      detailMap: 'assets/textures/prop/hero-guardrail-detail.webp',
      normalMap: 'assets/textures/prop/hero-guardrail-normal.webp',
      roughnessMap: 'assets/textures/prop/hero-guardrail-rough.webp',
    },
    license: 'CC0',
    source: 'https://polyhaven.com/a/blue_metal_plate （取得日 2026-12-26）',
    note: 'ガードレールの白ビーム。塗装金属・実寸2.5m。色は使わず傷と粗さだけ',
    repeat: [1.6, 0.15],
    normalScale: 0.25,
  },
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
    hook: 'Props.ts のコンストラクタ（全樹種が LOD つきでそろえば world/TreeBatch.ts の BatchedMesh でまとめて描き、距離で LOD を切り替える。そうでなければ buildTile の cachedModelParts）',
    fallback: 'Trees.ts の手続き生成ジオメトリ',
    convention: '原点=足元、+Y=上。個体ごとに回転・スケールのばらつきと、葉の色味の差が付く。現在は7樹種とも登録済み',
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
    hook: 'Signals.ts コンストラクタ（全部品を部品ごとに InstancedMesh 化。灯火は別メッシュなので灯器モデルに点灯面を含めない）',
    fallback: 'Signals.ts の手続き生成ジオメトリ',
    convention: '柱は原点=足元。灯器は原点=中心・表=-X（来る車の方）で、transform に groundOrigin: false を書く（既定の足元寄せだと中心がずれる）。歩行者用は表=+Z で同じく groundOrigin: false。+Y=上',
  },
  {
    key: 'streetlight',
    element: '街灯（柱・アーム・灯具）',
    hook: 'RoadBuilder.ts（タイルごとに部品別 InstancedMesh。柱・アーム・灯具をまとめて差し替え、光だまりは従来どおり別に描く）',
    fallback: 'RoadBuilder.ts の手続き生成（光だまりは textures.ts の lightPoolTexture）',
    convention: '原点=柱の足元、アームは +X 方向へ張り出す（道路の内側を向くよう回される）。transform に groundOrigin: false を書く（既定の底面中心寄せだと柱が原点からずれる）。高さは場所ごと（生活道路5.5m・一般道8.5m・首都高7.5m）に一様スケールで合わせる。灯具の発光はモデル側のマテリアル任せで、昼夜の点灯切替はしない',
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
    hook: 'world/textures.ts groundTexture / sidewalkTexture / concreteTexture（ベースカラー）＋ Terrain.ts / Environment.ts / RoadBuilder.ts / Railway.ts のマテリアルへ applyPbrToMaterial（法線・粗さ等）',
    fallback: 'Canvas 生成テクスチャ',
    convention: '継ぎ目なくタイルできること。地面はUVが6m周期なので repeat はその倍率で考える。歩道は差し替えると手続き生成の点字ブロック・縁石の帯も消える',
  },
  {
    key: 'texture/hero-sidewalk, texture/hero-curb, texture/hero-wall, texture/hero-guardrail',
    element: '歩道・縁石・コンクリート壁・ガードレール（G14 hero-surface）',
    hook: 'RoadBuilder.ts setHeroPbrEnabled（高画質以上で loadPbrSet を遅延読み込みし assets/heroPbr.ts applyHeroPbr で curbMat / wallMat / guardBeamMat へ変調として適用。濡れは setHeroWet）',
    fallback: '手続き生成テクスチャのみ（ベースカラーは常時手続き生成のまま）',
    convention: 'detailMap は輝度を平均0.5へ正規化したグレースケール。repeat は実寸基準（heroPbr.ts HERO_SPECS と一致させる）',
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
