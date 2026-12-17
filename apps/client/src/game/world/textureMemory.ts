/**
 * 生成テクスチャのメモリ量を決める純粋な判定（Android の OOM 対策、2026-12-17）。
 *
 * 画質プリセットの textureScale（低 0.5 / 中・高 1 / 最高 2）は今まで
 * 道路・コンクリート等の繰り返しテクスチャにしか効いておらず、店看板・
 * 施設看板のテクスチャ配列や名前アトラスは低画質でもフルサイズで確保
 * されていた（店看板だけで約192MiB、建物名アトラスは20〜35枚で
 * GPU 210〜370MiB 級）。ここで「低画質（textureScale 0.5 以下）だけ
 * 半解像度・小型化する」判定を一か所にまとめ、中画質以上の見た目と
 * 挙動は従来どおりに保つ。最高画質（2）でも従来どおり等倍のまま
 * （看板類はもともと textureScale で拡大していなかった）。
 *
 * Game.ts が起動時に textures.ts の setTextureScale を呼ぶので、その値の
 * 保管もここに置く（textures.ts が再輸出する）。テクスチャ解像度は
 * 走り直しで反映される設定のため、途中で変わることは想定しない。
 */

let scale = 1

export function setTextureScaleValue(v: number): void {
  scale = Math.min(2, Math.max(0.5, v || 1))
}

export function currentTextureScale(): number {
  return scale
}

/** 低画質（textureScale 0.5）か。カスタムで 0.5 にした場合も低として扱う */
export function isLowTextureScale(s: number = scale): boolean {
  return s <= 0.5
}

/** 低画質だけ 0.5、それ以外は 1（最高画質でも拡大しない） */
export function textureFactor(s: number = scale): number {
  return isLowTextureScale(s) ? 0.5 : 1
}

export interface LayerSpec {
  width: number
  height: number
  chunkSize: number
}

/**
 * テクスチャ配列（TextureLayers）の1層の大きさと1チャンクの層数。
 * 低画質では縦横半分（面積1/4）＋チャンクを lowChunk 層まで小さくする。
 * チャンクは「確保した層数ぶん丸ごと GPU に載る」ため、層数が多いと
 * 数種類しか使っていないチャンクでもフルサイズを払う。小型化すると
 * 空チャンク解放（textureLayers.ts）と合わせて、近傍で実際に使う分
 * だけに近づく。代わりに低画質ではタイルあたりの描画命令が
 * チャンク数の分だけ増えうる（看板は種類が近傍に限られるため数回級）。
 */
export function layerSpec(
  width: number,
  height: number,
  chunkSize: number,
  s: number = scale,
  lowChunk = 16,
): LayerSpec {
  if (!isLowTextureScale(s)) return { width, height, chunkSize }
  return {
    width: Math.max(1, Math.round(width / 2)),
    height: Math.max(1, Math.round(height / 2)),
    chunkSize: Math.min(chunkSize, lowChunk),
  }
}

/** テクスチャ配列1チャンクの GPU メモリ（RGBA、ミップマップ込みで約4/3倍） */
export function layerChunkBytes(spec: LayerSpec): number {
  return Math.round(spec.width * spec.height * 4 * spec.chunkSize * (4 / 3))
}

export interface AtlasLayout {
  cols: number
  /** 実際に使う行数（件数から決める。空きコマの行は確保しない） */
  rows: number
  /** キャンバスの実ピクセル寸法（低画質は半分） */
  width: number
  height: number
  /** 描画座標系での1コマ（従来寸法。ctx.scale(factor) して描く） */
  cellW: number
  cellH: number
  factor: number
}

/**
 * 名前アトラス（店・駐車場・建物名・バス停）の寸法。
 * 以前は中身が数件でも最大行数ぶんフルサイズ（店・駐車場1920×960、
 * 建物名2048×1024）を確保していた。行数は実件数から決め、低画質では
 * 縦横半分にする。描く側は従来の cellW×cellH 座標のまま ctx を
 * factor 倍に縮小して描き、UV は cols×rows で割る。
 */
export function atlasLayout(
  count: number,
  cols: number,
  maxRows: number,
  cellW: number,
  cellH: number,
  s: number = scale,
): AtlasLayout {
  const rows = Math.max(1, Math.min(maxRows, Math.ceil(Math.max(0, count) / cols)))
  const factor = textureFactor(s)
  return {
    cols,
    rows,
    width: Math.round(cols * cellW * factor),
    height: Math.round(rows * cellH * factor),
    cellW,
    cellH,
    factor,
  }
}

/**
 * 表示範囲を出たタイル／アトラスを捨てるまでの保持マージン（m）。
 * 中画質以上は従来値のまま（行き来での作り直しを避ける）。
 * 低画質はメモリ優先で 200m まで短くする（+600m だと表示範囲の
 * 外側の分まで大量に残っていた）。
 */
export function retainedMargin(normal: number, s: number = scale): number {
  return isLowTextureScale(s) ? Math.min(normal, 200) : normal
}

/**
 * 案内標識（青・緑看板）の描画密度（px/m）。中画質以上は従来どおり
 * （青・緑192、路線番号256）。低画質は半分にして、1枚あたりの
 * CPU/GPU メモリを1/4にする（表示距離も短いので読めなくなる距離は
 * ほぼ変わらない）。
 */
export function guidePxPerM(route: boolean, s: number = scale): number {
  const base = route ? 256 : 192
  return isLowTextureScale(s) ? base / 2 : base
}
