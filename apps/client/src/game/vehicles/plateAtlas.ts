/**
 * MOB 用のランダムなナンバープレートを、1枚の画像（8×16 = 128枚）にまとめて作る。
 * 1枚の画像にすると、何百台分のプレートでも描画命令1回で描ける。
 *
 * マスは「車の区分 × 自家用／事業用」の組ごとにまとめてある（GROUPS）。分類番号は区分ごとに決まった範囲から選ぶ。
 *   トラック 100〜103・130〜140 / バス 200〜203・230〜240 / 大きい乗用車 300〜309・330〜399 /
 *   小さい乗用車 500〜509・530〜560 / 軽自動車 580〜599
 * セダン・ミニバンは、車ごとに大きい乗用車（3ナンバー）か小さい乗用車（5ナンバー）のどちらかになる。
 *
 * 事業用になる割合は車種で変える（commercialRate）。タクシーは確実に事業用（緑ナンバー）で 100%、
 * トラック・バスは 90%、軽バンは 85%（黒ナンバー）、ワンボックスは 60%（4ナンバー貨物の緑ナンバー）、軽トラは 50%、それ以外は 10%。
 * 字光式は普通車（大きい・小さい乗用車）の自家用だけに出る。MOB 全体での出現率が
 * 約3%になるよう、対象車の中では約4.9%にしている。
 * ひらがな: 事業用は「あ〜こ」（2輪の事業用は「り」「れ」）。「お」「し」「へ」「ん」は使わない。
 * 2輪（バイク・原付）は自家用・事業用とも専用のマスで、実物どおり
 * 上段「分類番号 地名 ひらがな」・下段「一連指定番号」の並びで描く。
 */
import * as THREE from 'three'
import { mobCommercialRate, mobPlateIsCommercial, type Plate, type PlateKind } from '@shutoko/shared'
import { addIlluminatedGlow, drawPlate } from './plateTexture.ts'

export const ATLAS_COLS = 8
export const ATLAS_ROWS = 16
const CELL_W = 256
const CELL_H = 128

/** 事業用ナンバーになる割合（車種ごと。判定そのものは shared の mobPlateIsCommercial と共通） */
export const commercialRate = mobCommercialRate

/** 字光式になる割合（普通車の自家用の中での割合。MOB 全体では約3%） */
export const ILLUMINATED_RATE = 0.049

const REGIONS = [
  '品川', '練馬', '足立', '多摩', '世田谷', '杉並', '江東', '葛飾', '八王子', '横浜', '川崎', '湘南', '相模',
  '大宮', '川口', '所沢', '春日部', '越谷', '千葉', '習志野', '袖ケ浦', '野田', '柏', '市川', '船橋', '成田',
  'つくば', '水戸', '宇都宮', '高崎',
]
/** 自家用: さ〜を（「し」「へ」「ん」は使わない。「り」「れ」は2輪の事業用なので使わない） */
const KANA = 'さすせそたちつてとなにぬねのはひふほまみむめもやゆよらるろわ'.split('')
/** 事業用（緑・黒ナンバー）: あ〜こ（「お」は使わない） */
const KANA_COMMERCIAL = 'あいうえかきくけこ'.split('')
/** 2輪の事業用 */
const KANA_BIKE_COMMERCIAL = ['り', 'れ']

/** a〜b の分類番号（文字列） */
function range(a: number, b: number): string[] {
  const out: string[] = []
  for (let n = a; n <= b; n++) out.push(String(n))
  return out
}
const CLASS = {
  truck: [...range(100, 103), ...range(130, 140)],
  bus: [...range(200, 203), ...range(230, 240)],
  large: [...range(300, 309), ...range(330, 399)],
  small: [...range(500, 509), ...range(530, 560)],
  kei: range(580, 599),
  van: [...range(400, 409), ...range(430, 499)], // 4ナンバー（貨物）
}

type Category = 'truck' | 'bus' | 'large' | 'small' | 'kei' | 'bike' | 'van'

interface Group {
  cat: Category
  biz: boolean
  kind: PlateKind
  classes: string[]
  kana: string[]
  /** マスの数と、最初のマスの番号 */
  count: number
  start: number
  /** 字光式のマスかどうか */
  illuminated?: boolean
}

/** 組ごとのマスの数は、その組の車の多さに合わせて配分（合計は 128 以下） */
const GROUPS: Group[] = []
{
  const def: [Category, boolean, PlateKind, string[], string[], number][] = [
    ['large', false, 'private', CLASS.large, KANA, 20],
    ['large', true, 'commercial', CLASS.large, KANA_COMMERCIAL, 6],
    ['small', false, 'private', CLASS.small, KANA, 20],
    ['small', true, 'commercial', CLASS.small, KANA_COMMERCIAL, 6],
    ['kei', false, 'kei', CLASS.kei, KANA, 16],
    ['kei', true, 'keiCommercial', CLASS.kei, KANA_COMMERCIAL, 6],
    ['truck', false, 'private', CLASS.truck, KANA, 4],
    ['truck', true, 'commercial', CLASS.truck, KANA_COMMERCIAL, 12],
    ['bus', false, 'private', CLASS.bus, KANA, 4],
    ['bus', true, 'commercial', CLASS.bus, KANA_COMMERCIAL, 12],
    // 2輪は並びが4輪と違うので自家用も専用のマス（大きい・小さい乗用車の自家用から2マスずつ回した）
    ['bike', false, 'private', CLASS.small, KANA, 4],
    ['bike', true, 'commercial', CLASS.small, KANA_BIKE_COMMERCIAL, 4],
    ['van', false, 'private', CLASS.van, KANA, 3],
    ['van', true, 'commercial', CLASS.van, KANA_COMMERCIAL, 5],
    // 字光式（普通車の自家用）
    ['large', false, 'private', CLASS.large, KANA, 3],
    ['small', false, 'private', CLASS.small, KANA, 3],
  ]
  let start = 0
  def.forEach(([cat, biz, kind, classes, kana, count], i) => {
    GROUPS.push({ cat, biz, kind, classes, kana, count, start, illuminated: i >= def.length - 2 })
    start += count
  })
  if (start > ATLAS_COLS * ATLAS_ROWS) throw new Error('plate atlas overflow')
}
const CELLS_USED = GROUPS.reduce((a, g) => a + g.count, 0)

/** 組の引き表（plateIndexFor は近くの車の分だけ毎フレーム呼ばれるので、線形探索も文字列キーも使わない） */
const GROUP_TABLE = {} as Record<Category, (Group | undefined)[]>
for (const g of GROUPS) {
  const row = (GROUP_TABLE[g.cat] ??= [])
  row[(g.biz ? 2 : 0) + (g.illuminated ? 1 : 0)] = g
}

function groupOf(cat: Category, biz: boolean, illuminated = false): Group {
  return GROUP_TABLE[cat][(biz ? 2 : 0) + (illuminated ? 1 : 0)]!
}

function rand<T>(list: T[], r: () => number): T {
  return list[Math.floor(r() * list.length)]
}

function randomPlate(g: Group, r: () => number): Plate {
  const digits = 1 + Math.floor(Math.pow(r(), 0.4) * 4) // 4桁が多め
  let number = String(1 + Math.floor(r() * 9))
  while (number.length < digits) number += String(Math.floor(r() * 10))
  return {
    kind: g.kind,
    illuminated: g.illuminated,
    region: rand(REGIONS, r),
    classNo: rand(g.classes, r),
    kana: rand(g.kana, r),
    number,
  }
}

let atlas: THREE.CanvasTexture | null = null

export function plateAtlas(): THREE.CanvasTexture {
  if (atlas) return atlas
  const canvas = document.createElement('canvas')
  canvas.width = CELL_W * ATLAS_COLS
  canvas.height = CELL_H * ATLAS_ROWS
  const ctx = canvas.getContext('2d')!
  const tmp = document.createElement('canvas')
  let seed = 20261208
  const r = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < CELLS_USED; i++) {
    const g = GROUPS.find((g) => i >= g.start && i < g.start + g.count)!
    drawPlate(randomPlate(g, r), tmp, g.cat === 'bike')
    const cx = (i % ATLAS_COLS) * CELL_W
    const cy = Math.floor(i / ATLAS_COLS) * CELL_H
    ctx.drawImage(tmp, cx + 4, cy + 2, CELL_W - 8, CELL_H - 4)
  }
  atlas = new THREE.CanvasTexture(canvas)
  atlas.colorSpace = THREE.SRGBColorSpace
  atlas.anisotropy = 4
  return atlas
}

/**
 * 車種と車の番号から、使うプレートの番号を決める（同じ車はいつも同じナンバー）。
 * セダン・ミニバンは車ごとに3ナンバーか5ナンバーのどちらか。事業用になる割合は commercialRate
 */
/**
 * 車種と車の番号からナンバーの区分を決める（large=3ナンバー、small=5ナンバー、kei=軽）。
 * セダン・ミニバン等は車ごとに3ナンバーか5ナンバーのどちらかになる。
 * クラクションの種類（セダン系以外で5ナンバーなら平型）の判定にも使う。
 */
export function plateCategoryFor(id: number, type: string): Category {
  const h2 = Math.imul(id ^ 0x27d4eb2f, 0x85ebca6b) >>> 0
  return type === 'moped'
    ? 'bike' // 原付も2輪の小さい白地プレート（事業用は緑）
    : type === 'truck' || type === 'bus' || type === 'bike'
    ? type
    : type === 'kei' || type === 'kei-wagon' || type === 'kei-truck' || type === 'kei-van' || type === 'kei-offroad' || type === 'kei-special' || type === 'kei-basic'
      ? 'kei'
      : type === 'taxi'
        ? 'small' // タクシーは5ナンバー（事業用の緑ナンバー）
        : type === 'one-box'
          ? 'van' // ワンボックスは4ナンバー（貨物）中心
          : type === 'luxury-minivan'
          ? (h2 % 100) < 85 ? 'large' : 'small' // 高級ミニバンは3ナンバー中心
          : type === 'compact-sport'
            ? (h2 % 100) < 85 ? 'small' : 'large' // コンパクトスポーツは5ナンバー中心
          : type === 'eco-car'
            ? (h2 % 100) < 85 ? 'large' : 'small' // 低燃費カーは3ナンバー中心
          : type === 'compact-car'
            ? (h2 % 100) < 85 ? 'small' : 'large' // コンパクトカーは5ナンバー中心
        : ((h2 >>> 12) & 1) === 0 ? 'large' : 'small'
}

/**
 * 車の番号 → [車種, プレート番号] の覚え書き。plateIndexFor はナンバーが付く範囲
 * （70m以内）の車の分だけ毎フレーム呼ばれるが、結果は車の番号と車種だけで決まるので
 * 覚えておく（同じ車はいつも同じナンバー、という仕様そのもの）。
 * 車種が変わったら（番号の再利用・再接続後の車種変更）引き直す。
 * 際限なく増えないよう、一定数を超えたら丸ごと捨てる（TrafficRenderer の装備キャッシュと同じ流儀）
 */
const plateIndexCache = new Map<number, [string, number]>()

export function plateIndexFor(id: number, type: string): number {
  const hit = plateIndexCache.get(id)
  if (hit && hit[0] === type) return hit[1]
  const h = Math.imul(id ^ 0x5bd1e995, 2654435761) >>> 0
  const h2 = Math.imul(id ^ 0x27d4eb2f, 0x85ebca6b) >>> 0
  const biz = mobPlateIsCommercial(id, type)
  const cat = plateCategoryFor(id, type)
  const illuminated =
    !biz && (cat === 'large' || cat === 'small') && ((h2 >>> 20) % 1000) / 1000 < ILLUMINATED_RATE
  const g = groupOf(cat, biz, illuminated)
  const idx = g.start + (h % g.count)
  if (plateIndexCache.size > 20000) plateIndexCache.clear()
  plateIndexCache.set(id, [type, idx])
  return idx
}

/**
 * アトラスのどのマスを使うかをインスタンスごとに変えるマテリアル。
 * ジオメトリに aPlate（マスの番号）という属性を付けて使う。
 */
export function createAtlasPlateMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ map: plateAtlas(), color: new THREE.Color(0.92, 0.92, 0.92) })
  // 字光式のマス（番号の範囲）だけ、文字が光り地が暗くなる（普通のナンバーには何もしない）
  const litRanges = GROUPS.filter((g) => g.illuminated).map((g) => `(aPlate >= ${g.start}.0 && aPlate < ${g.start + g.count}.0)`)
  addIlluminatedGlow(m, 'vPlateLit')
  const glowCompile = m.onBeforeCompile
  m.onBeforeCompile = (shader, renderer) => {
    glowCompile(shader, renderer)
    shader.fragmentShader = 'varying float vPlateLit;\n' + shader.fragmentShader
    shader.vertexShader = 'attribute float aPlate;\nvarying float vPlateLit;\n' + shader.vertexShader.replace(
      '#include <uv_vertex>',
      `#include <uv_vertex>
      vPlateLit = (${litRanges.join(' || ') || 'false'}) ? 1.0 : 0.0;
      float pc = mod(aPlate, ${ATLAS_COLS}.0);
      float pr = floor(aPlate / ${ATLAS_COLS}.0);
      vMapUv = vec2((pc + uv.x) / ${ATLAS_COLS}.0, 1.0 - (pr + 1.0 - uv.y) / ${ATLAS_ROWS}.0);`,
    )
  }
  // onBeforeCompile を包み直した後の最終形に対するキー（字光式の自車プレート等と
  // プログラムを取り違えないよう、アトラス専用であることを明示する）
  m.customProgramCacheKey = () => 'plate-atlas'
  return m
}
