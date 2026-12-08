/**
 * MOB 用のランダムなナンバープレートを、1枚の画像（8×8 = 64枚）にまとめて作る。
 * 1枚の画像にすると、何百台分のプレートでも描画命令1回で描ける。
 *
 *   0〜47 番: 普通車（自家用が多め、ときどき事業用）
 *   48〜63 番: 軽自動車（黄色）
 */
import * as THREE from 'three'
import type { Plate } from '@shutoko/shared'
import { drawPlate } from './plateTexture.ts'

export const ATLAS_COLS = 8
export const ATLAS_ROWS = 8
const CELL_W = 256
const CELL_H = 128
export const KEI_START = 48

const REGIONS = [
  '品川', '練馬', '足立', '多摩', '世田谷', '杉並', '江東', '葛飾', '八王子', '横浜', '川崎', '湘南', '相模',
  '大宮', '川口', '所沢', '春日部', '越谷', '千葉', '習志野', '袖ケ浦', '野田', '柏', '市川', '船橋', '成田',
  'つくば', '水戸', '宇都宮', '高崎',
]
const KANA = 'さすせそたちつてとなにぬねのはひふほまみむめもやゆよらりるろれわ'.split('')
const KANA_COMMERCIAL = 'あいうえかきくけこを'.split('')

function rand<T>(list: T[], r: () => number): T {
  return list[Math.floor(r() * list.length)]
}

function randomPlate(i: number, r: () => number): Plate {
  const kei = i >= KEI_START
  const commercial = !kei && r() < 0.15
  const digits = 1 + Math.floor(Math.pow(r(), 0.4) * 4) // 4桁が多め
  let number = String(1 + Math.floor(r() * 9))
  while (number.length < digits) number += String(Math.floor(r() * 10))
  return {
    kind: kei ? (r() < 0.1 ? 'keiCommercial' : 'kei') : commercial ? 'commercial' : 'private',
    region: rand(REGIONS, r),
    classNo: kei ? rand(['580', '581', '583', '50'], r) : rand(['300', '330', '332', '500', '501', '530', '533', '34', '33'], r),
    kana: commercial ? rand(KANA_COMMERCIAL, r) : rand(KANA, r),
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
  for (let i = 0; i < ATLAS_COLS * ATLAS_ROWS; i++) {
    drawPlate(randomPlate(i, r), tmp)
    const cx = (i % ATLAS_COLS) * CELL_W
    const cy = Math.floor(i / ATLAS_COLS) * CELL_H
    ctx.drawImage(tmp, cx + 4, cy + 2, CELL_W - 8, CELL_H - 4)
  }
  atlas = new THREE.CanvasTexture(canvas)
  atlas.colorSpace = THREE.SRGBColorSpace
  atlas.anisotropy = 4
  return atlas
}

/** 車種と車の番号から、使うプレートの番号を決める */
export function plateIndexFor(id: number, kei: boolean): number {
  const h = Math.imul(id ^ 0x5bd1e995, 2654435761) >>> 0
  return kei ? KEI_START + (h % (ATLAS_COLS * ATLAS_ROWS - KEI_START)) : h % KEI_START
}

/**
 * アトラスのどのマスを使うかをインスタンスごとに変えるマテリアル。
 * ジオメトリに aPlate（0〜63）という属性を付けて使う。
 */
export function createAtlasPlateMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ map: plateAtlas(), color: new THREE.Color(0.85, 0.85, 0.85) })
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float aPlate;\n' + shader.vertexShader.replace(
      '#include <uv_vertex>',
      `#include <uv_vertex>
      float pc = mod(aPlate, ${ATLAS_COLS}.0);
      float pr = floor(aPlate / ${ATLAS_COLS}.0);
      vMapUv = vec2((pc + uv.x) / ${ATLAS_COLS}.0, 1.0 - (pr + 1.0 - uv.y) / ${ATLAS_ROWS}.0);`,
    )
  }
  return m
}
