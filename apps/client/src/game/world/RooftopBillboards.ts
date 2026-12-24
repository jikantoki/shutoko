/**
 * 繁華街のビルの屋上に載っている広告塔（鉄骨フレームの大型看板）。
 *
 * 配置は tools/plateau/rooftop-billboards.ts が決めた buildings/billboards.json
 * （にぎやかさが高い所の中低層ビルの、道路や首都高を向いた屋上の縁。秋葉原・新宿・渋谷の
 * 駅から半径500m にそれぞれ約90基）。にぎやかさの判定は生成側で済んでいて、
 * ここでは参照しない。1基は次の部品でできている:
 *   - 看板の面（共有広告アトラス。架空広告16種類と登録広告を1枚に描き、
 *     advertising/ の汎用システムが座標由来の決定的抽選で基ごとに選ぶ。
 *     登録広告は初期値で8%。公共施設の用途クラスでは塔自体を出さない）
 *   - 面の縁取り・裏板、面の後ろの柱（前列）と控え柱（後列）、斜材、横つなぎ、足元の梁
 *   - 面の下の点検用の歩廊、上端から前へ張り出した投光器（夜は光る）
 * 鉄骨は箱1種類の InstancedMesh、面は板1枚の InstancedMesh（基ごとの広告番号を
 * インスタンス属性で渡し、シェーダーで UV をずらす）、投光器の灯具も InstancedMesh なので、
 * 描画命令はタイル（400m）ごとに3つ。広告のアトラスは全タイルで1枚を共有する。
 *
 * 高さは LOD1 の建物の高さ（地面から）＋地形の標高。LOD2 の屋根と多少ずれても
 * 柱を屋上より少し下まで伸ばしてあるので、浮いて見えない。
 * 夜は広告の面が光り（emissive）、投光器の灯具も光る（setNight）。
 *
 * billboards.json は全域を一括では読まず、tools/osm/tile_points.py が切った
 * buildings/billboards-tiles/ の1kmタイルをプレイヤー近傍だけ遅延読み込みし、
 * 離れたら配置ごと捨てる（pointTiles.ts。manifest が無い古いデータでは
 * billboards.json 全体を疑似タイル1枚として読む従来フォールバック）。
 * 低画質ゲート時は load が null を返す。広告の割り当て・色の乱数は
 * データ側の seed（座標由来の安定ハッシュ）から決まるので、タイルの
 * 読み込み順には依存しない。
 */
import * as THREE from 'three'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import type { Terrain } from './Terrain.ts'
import { inFrontRect, type FrontDir, showTile, sortByDistance } from './frontFilter.ts'
import { AD_CELL_COUNT, adAtlasUniforms, getSharedAdAtlas } from '../advertising/adAtlasTexture.ts'
import { cellFor } from '../advertising/atlas.ts'
import { ADVERTISING_CONFIG } from '../advertising/config.ts'
import { AD_REGISTRY } from '../advertising/registry.ts'
import { dedupeNeighborCreatives, selectAd, slotRandom } from '../advertising/selector.ts'
import type { AdSlotContext } from '../advertising/types.ts'

/** [x, z, 外向きx, 外向きz, 幅, 面の高さ, 屋上の高さ, 屋上から面の下端まで, 奥行き, 乱数(0〜999), 用途クラス?] */
type BillboardData = [number, number, number, number, number, number, number, number, number, number, number?]

const TILE = 400
/** 広告塔を表示する距離の上限（m）。大きいので店看板より遠くまで出す */
const VIEW_DIST = 1100
/** 部品の固定色（生成のたびに Color を作らない） */
const BACK_COLOR = new THREE.Color(0.16, 0.16, 0.17)
const WALKWAY_COLOR = new THREE.Color(0.3, 0.31, 0.32)
const TRIM_LIGHT = new THREE.Color(0.7, 0.7, 0.68)
const TRIM_DARK = new THREE.Color(0.32, 0.34, 0.37)

/** 配置済みの広告塔1基。src は由来のデータタイルキー（破棄時に影響分だけ外す） */
interface PlannedBillboard {
  b: BillboardData
  src: string
}

/** 描画用の内部タイル（400m）。データタイルの追加・破棄で list が変わったら作り直す */
interface Tile {
  key: string
  cx: number
  cz: number
  list: PlannedBillboard[]
  group: THREE.Group
  built: boolean
  meshes: THREE.InstancedMesh[]
  panelGeo: THREE.BufferGeometry | null
}

interface BillboardsTileData {
  billboards: BillboardData[]
}

export class RooftopBillboards {
  readonly group = new THREE.Group()
  private tiles = new Map<string, Tile>()
  /** データタイルキー → そのデータが入っている内部タイルキー */
  private byDataTile = new Map<string, Set<string>>()
  /** 直近 update の中心・表示半径（pendingWork をその場で数えるため） */
  private lastX = 0
  private lastZ = 0
  private lastView = -1
  private resident: PointTileResident<BillboardsTileData>
  private boxGeo = new THREE.BoxGeometry(1, 1, 1)
  private steelMat = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.45 })
  private lampMat = new THREE.MeshStandardMaterial({
    color: 0x9aa0a6,
    roughness: 0.4,
    metalness: 0.3,
    emissive: new THREE.Color(1, 0.93, 0.8),
    emissiveIntensity: 0,
  })
  private panelMat: THREE.MeshStandardMaterial
  private adNightMix = { value: 0 }

  private constructor(source: PointTileSource, private terrain: Terrain | null) {
    this.resident = new PointTileResident<BillboardsTileData>(
      source,
      (key, data) => this.planDataTile(key, data),
      (key) => this.removeDataTile(key),
    )
    const adAtlas = getSharedAdAtlas()
    this.panelMat = new THREE.MeshStandardMaterial({
      map: adAtlas.texture,
      roughness: 0.55,
      emissive: 0xffffff,
      emissiveMap: adAtlas.texture,
      emissiveIntensity: 0.05,
    })
    // 基ごとの広告番号（aAd = ALL_CREATIVES のインデックス）でアトラスの
    // コマに UV をずらし、クリエイティブごとの昼夜の明るさ倍率も渡す
    const adUniforms = adAtlasUniforms()
    const nightMix = this.adNightMix
    this.panelMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, adUniforms, { adNightMix: nightMix })
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aAd;
          uniform vec4 adCells[${AD_CELL_COUNT}];
          uniform vec2 adGlow[${AD_CELL_COUNT}];
          uniform float adNightMix;
          varying float vAdBright;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          {
            int adIndex = int(aAd + 0.5);
            vec4 adRect = adCells[adIndex];
            vec2 adUv = vec2(adRect.x + uv.x * adRect.z, 1.0 - (adRect.y + (1.0 - uv.y) * adRect.w));
            #ifdef USE_MAP
              vMapUv = adUv;
            #endif
            #ifdef USE_EMISSIVEMAP
              vEmissiveMapUv = adUv;
            #endif
            vec2 adGlowValue = adGlow[adIndex];
            vAdBright = mix(adGlowValue.x, adGlowValue.y, adNightMix);
          }`,
        )
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vAdBright;')
        .replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb *= mix(1.0, vAdBright, 0.85);')
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vAdBright;',
        )
    }
    this.panelMat.customProgramCacheKey = () => 'rooftop-billboard-panel'
  }

  /** データタイル1枚分の広告塔を内部タイルへ配置する */
  private planDataTile(key: string, data: BillboardsTileData): void {
    if (this.byDataTile.has(key)) return // 二重計画で広告塔が重ならないように
    const list = Array.isArray(data?.billboards) ? data.billboards : []
    const touched = new Set<string>()
    for (const b of list) {
      const tx = Math.floor(b[0] / TILE)
      const tz = Math.floor(b[1] / TILE)
      const tkey = `${tx}_${tz}`
      let t = this.tiles.get(tkey)
      if (!t) {
        const group = new THREE.Group()
        group.visible = false
        t = {
          key: tkey,
          cx: (tx + 0.5) * TILE,
          cz: (tz + 0.5) * TILE,
          list: [],
          group,
          built: false,
          meshes: [],
          panelGeo: null,
        }
        this.tiles.set(tkey, t)
      }
      t.list.push({ b, src: key })
      touched.add(tkey)
    }
    this.byDataTile.set(key, touched)
    // 形を作ってある内部タイルは捨てて再構築対象に戻す
    for (const tkey of touched) this.disposeTile(this.tiles.get(tkey)!)
  }

  /** データタイル1枚分の配置を外す。空になった内部タイルは捨てる */
  private removeDataTile(key: string): void {
    const touched = this.byDataTile.get(key)
    this.byDataTile.delete(key)
    if (!touched) return
    for (const tkey of touched) {
      const t = this.tiles.get(tkey)
      if (!t) continue
      t.list = t.list.filter((it) => it.src !== key)
      this.disposeTile(t)
      if (t.list.length === 0) {
        this.group.remove(t.group)
        this.tiles.delete(tkey)
      }
    }
  }

  /** 常駐している基数（性能表示・確認用） */
  get count(): number {
    let n = 0
    for (const t of this.tiles.values()) n += t.list.length
    return n
  }

  /**
   * 近くのタイルだけ形を作って表示し、遠ざかったタイルは捨てる。
   * 形づくりは1回の呼び出しで最大2タイルまで（Game.ts から0.5秒ごとに呼ばれる）。
   */
/** 最終処理ダイアログ用: まだ生成できていないタイル数＋取得中 */
  get pendingWork(): number {
    // update の間に計画が終わった分も数に入れるため、その場で数える
    let work = this.resident.pendingWork
    if (this.lastView < 0) return work
    for (const t of this.tiles.values()) {
      if (t.built) continue
      const d = Math.hypot(t.cx - this.lastX, t.cz - this.lastZ) - TILE * 0.71
      if (d < this.lastView) work++
    }
    return work
  }

  /** メモリ計測用: 形を作って保持しているタイル数 */
  get retainedTileCount(): number {
    let n = 0
    for (const t of this.tiles.values()) if (t.built) n++
    return n
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(Math.max(radius, 600), VIEW_DIST)
    this.lastX = x
    this.lastZ = z
    this.lastView = view
    // データタイルは表示半径＋余裕で取得し、取得半径＋600m まで配置を保持する
    const fetchRadius = view + 400
    this.resident.update(x, z, fetchRadius, fetchRadius + 600)
    let budget = 2
    const sorted = sortByDistance([...this.tiles.values()], x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        if (!t.built && budget > 0) {
          try {
            this.buildTile(t)
          } catch (e) {
            this.disposeTile(t) // 部分生成を捨てて未生成に戻す
            throw e
          }
          budget--
        }
        // 作るのは全方向、描画だけ前方に絞る（振り向きで作り直さない）
        showTile(this.group, t.group, t.built && inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 300))
      } else {
        showTile(this.group, t.group, false)
        if (d > view + 600) this.disposeTile(t)
      }
    }
  }

  /** 夜の明るさ（0 昼〜1 夜）。広告の面と投光器の灯具を光らせる */
  setNight(night: number): void {
    this.panelMat.emissiveIntensity = 0.05 + 0.75 * night
    this.adNightMix.value = night
    this.lampMat.emissiveIntensity = 2.6 * night
  }

  private buildTile(t: Tile): void {
    // 広告の抽選（決定的。公共施設の用途クラスでは塔自体を出さない）。
    // 近隣で同じ登録クリエイティブが並ばないようタイル内でずらす
    const slots: AdSlotContext[] = t.list.map(({ b }) => ({
      placement: 'rooftop',
      slotId: `rooftop:${Math.round(b[0] * 10)}:${Math.round(b[1] * 10)}:${b[9]}`,
      x: b[0],
      z: b[1],
      widthM: b[4],
      heightM: b[5],
      usageClass: b[10],
    }))
    const placed = dedupeNeighborCreatives(
      slots.map((slot) => ({ slot, selection: selectAd(slot, AD_REGISTRY) })),
      AD_REGISTRY,
    )
    const layout = getSharedAdAtlas().layout
    const cellIndexOf = (i: number): number => {
      const selection = placed[i].selection
      if (selection.kind === 'registered') {
        const cell = cellFor(layout, selection.creative.id)
        if (cell) return cell.index
        // アトラス上限で落とされたクリエイティブは架空広告へ戻す
        return Math.floor(slotRandom(slots[i], 'fictional') * ADVERTISING_CONFIG.fictionalCount) % ADVERTISING_CONFIG.fictionalCount
      }
      return selection.kind === 'fictional' ? selection.index : 0
    }
    const visible = t.list
      .map((item, i) => ({ item, i }))
      .filter(({ i }) => placed[i].selection.kind !== 'none')
    // 部品数を先に数えて InstancedMesh を確保し、行列を直接書く。
    // 部品ごとの Matrix4 / Color を配列に溜めてから写すと、タイルごとに
    // 数百個の一時オブジェクトが残るため
    let steelCount = 0
    let lampCount = 0
    for (const { item: { b } } of visible) {
      const nPost = Math.max(2, Math.round(b[4] / 4) + 1)
      const nLamp = Math.max(2, Math.round(b[4] / 3.5))
      steelCount += 11 + nPost * 5 + nLamp + (b[7] > 1.4 ? 2 : 0)
      lampCount += nLamp
    }
    const sm = new THREE.InstancedMesh(this.boxGeo, this.steelMat, steelCount)
    const lm = new THREE.InstancedMesh(this.boxGeo, this.lampMat, lampCount)
    const panelGeo = new THREE.PlaneGeometry(1, 1)
    const ads = new Float32Array(visible.length)
    const pm = new THREE.InstancedMesh(panelGeo, this.panelMat, visible.length)
    let steelAt = 0
    let lampAt = 0
    let panelAt = 0
    const scratchM = new THREE.Matrix4()
    const scratchC = new THREE.Color()

    const up = new THREE.Vector3(0, 1, 0)
    const q = new THREE.Quaternion()
    const p1 = new THREE.Vector3()
    const p2 = new THREE.Vector3()
    const dir = new THREE.Vector3()
    const beamQ = new THREE.Quaternion()
    const mid = new THREE.Vector3()
    const scl = new THREE.Vector3()

    for (const { item: { b }, i: slotIndex } of visible) {
      const [x, z, ox, oz, w, ph, h, lift, depth, seed] = b
      const ground = this.terrain?.sample(x, z) ?? 0
      const roofY = ground + h
      const bottom = roofY + lift
      const top = bottom + ph
      // 壁に沿う向き（外向きを右に90°回した向き。文字が鏡にならない側）
      const rx = oz
      const rz = -ox
      const yaw = Math.atan2(ox, oz)
      q.setFromAxisAngle(up, yaw)
      /** ローカル座標（沿う向き a、上 y、外向き o）→ ワールド */
      const at = (a: number, y: number, o: number, v: THREE.Vector3) => v.set(x + rx * a + ox * o, y, z + rz * a + oz * o)
      const rnd = (i: number) => {
        const v = Math.sin((seed + 1) * 12.9898 + i * 78.233) * 43758.5453
        return v - Math.floor(v)
      }
      const tone = 0.2 + rnd(1) * 0.12
      // setColorAt は値を写すので、使い回しの色でよい
      const steelCol = scratchC.setRGB(tone, tone * 1.02, tone * 1.06)
      const trimCol = rnd(2) > 0.5 ? TRIM_LIGHT : TRIM_DARK

      /** 向きを持った箱（面と平行。沿う向きに sa、高さ sy、外向きに so） */
      const box = (a: number, y: number, o: number, sa: number, sy: number, so: number, c: THREE.Color) => {
        at(a, y, o, mid)
        scl.set(sa, sy, so)
        sm.setMatrixAt(steelAt, scratchM.compose(mid, q, scl))
        sm.setColorAt(steelAt, c)
        steelAt++
      }
      /** 2点を結ぶ角材（斜材など） */
      const beam = (a1: number, y1: number, o1: number, a2: number, y2: number, o2: number, th: number, c: THREE.Color) => {
        at(a1, y1, o1, p1)
        at(a2, y2, o2, p2)
        dir.subVectors(p2, p1)
        const len = dir.length()
        if (len < 0.01) return
        dir.divideScalar(len)
        const bq = beamQ.setFromUnitVectors(up, dir)
        mid.addVectors(p1, p2).multiplyScalar(0.5)
        scl.set(th, len, th)
        sm.setMatrixAt(steelAt, scratchM.compose(mid, bq, scl))
        sm.setColorAt(steelAt, c)
        steelAt++
      }

      // 看板の面（裏板より少し前）
      at(0, bottom + ph / 2, 0.02, mid)
      pm.setMatrixAt(panelAt, scratchM.compose(mid, q, scl.set(w, ph, 1)))
      ads[panelAt] = cellIndexOf(slotIndex)
      panelAt++
      // 裏板と縁取り
      box(0, bottom + ph / 2, -0.14, w, ph, 0.24, BACK_COLOR)
      box(0, top + 0.09, -0.08, w + 0.3, 0.18, 0.4, trimCol)
      box(0, bottom - 0.09, -0.08, w + 0.3, 0.18, 0.4, trimCol)
      box(-w / 2 - 0.08, bottom + ph / 2, -0.08, 0.16, ph + 0.36, 0.4, trimCol)
      box(w / 2 + 0.08, bottom + ph / 2, -0.08, 0.16, ph + 0.36, 0.4, trimCol)

      // 柱（前列は面の裏、後列は奥行きの奥。屋上より少し下から立てて、屋根との隙間を隠す）
      const nPost = Math.max(2, Math.round(w / 4) + 1)
      const base = roofY - 0.6
      const rear = -0.3 - depth
      const rearTop = bottom + ph * 0.5
      for (let i = 0; i < nPost; i++) {
        const a = -w / 2 + 0.35 + ((w - 0.7) * i) / (nPost - 1)
        box(a, (base + top) / 2, -0.4, 0.22, top - base, 0.22, steelCol)
        box(a, (base + rearTop) / 2, rear, 0.18, rearTop - base, 0.18, steelCol)
        // 斜材（後列の足元から前列の上の方へ）と、足元の梁
        beam(a, roofY + 0.1, rear, a, bottom + ph * 0.85, -0.4, 0.13, steelCol)
        box(a, roofY + 0.12, (-0.4 + rear) / 2, 0.16, 0.2, depth + 0.2, steelCol)
        // 後列の上端と前列をつなぐ水平材
        box(a, rearTop, (-0.4 + rear) / 2, 0.12, 0.12, depth, steelCol)
      }
      // 横つなぎ（前列は面の裏の上下と中ほど、後列は上端）
      for (const y of [bottom + 0.2, bottom + ph * 0.5, top - 0.2]) box(0, y, -0.4, w - 0.4, 0.12, 0.12, steelCol)
      box(0, rearTop, rear, w - 0.4, 0.12, 0.12, steelCol)
      // 前列の X 形の筋交い（両端の柱の間）
      if (lift > 1.4) {
        beam(-w / 2 + 0.35, roofY + 0.1, -0.45, -w / 2 + 0.35 + Math.min(w * 0.4, 3), bottom, -0.45, 0.09, steelCol)
        beam(w / 2 - 0.35, roofY + 0.1, -0.45, w / 2 - 0.35 - Math.min(w * 0.4, 3), bottom, -0.45, 0.09, steelCol)
      }
      // 点検用の歩廊（面の下、前へ少し張り出す）と手すり
      box(0, bottom - 0.32, 0.25, w, 0.06, 0.8, WALKWAY_COLOR)
      box(0, bottom - 0.32 + 0.55, 0.62, w, 0.05, 0.05, steelCol)

      // 投光器（上端から前へ張り出した腕と、下向きの灯具）
      const nLamp = Math.max(2, Math.round(w / 3.5))
      for (let i = 0; i < nLamp; i++) {
        const a = -w / 2 + (w * (i + 0.5)) / nLamp
        beam(a, top + 0.05, -0.05, a, top + 0.35, 1.25, 0.08, steelCol)
        at(a, top + 0.25, 1.3, mid)
        lm.setMatrixAt(lampAt++, scratchM.compose(mid, q, scl.set(0.42, 0.18, 0.36)))
      }
    }

    // 数え上げと実際の生成数がずれたら、余った分は描かない
    sm.count = steelAt
    lm.count = lampAt
    if (sm.instanceColor) sm.instanceColor.needsUpdate = true
    sm.instanceMatrix.needsUpdate = true
    lm.instanceMatrix.needsUpdate = true
    pm.instanceMatrix.needsUpdate = true
    sm.castShadow = true
    // 看板の面（広告番号のインスタンス属性を付ける）
    panelGeo.setAttribute('aAd', new THREE.InstancedBufferAttribute(ads, 1))
    pm.castShadow = true
    const meshes: THREE.InstancedMesh[] = [sm, pm, lm]

    for (const m of meshes) {
      m.computeBoundingSphere()
      t.group.add(m)
    }
    t.meshes = meshes
    t.panelGeo = panelGeo
    t.built = true
  }

  private disposeTile(t: Tile): void {
    if (!t.built) return
    for (const m of t.meshes) {
      t.group.remove(m)
      m.dispose()
    }
    t.panelGeo?.dispose()
    t.meshes = []
    t.panelGeo = null
    t.built = false
  }

  /**
   * タイル形式では近傍タイルが空でもインスタンスを返す（配置は update で進む）。
   * 低画質ゲート時は null。manifest が無い旧形式では全域JSONを疑似タイルとして
   * 先に読んでおき、読めない・空なら従来どおり null。
   */
  static async load(url: string, terrain: Terrain | null): Promise<RooftopBillboards | null> {
    const source = PointTileSource.for(url)
    if (source.gated) return null
    try {
      const manifest = await source.init()
      if (!manifest) {
        const tiles = await source.ensure<BillboardsTileData>(0, 0, 0)
        const data = tiles[0]?.data
        if (!data || !Array.isArray(data.billboards) || data.billboards.length === 0) return null
      }
      return new RooftopBillboards(source, terrain)
    } catch (e) {
      console.warn('[広告塔] buildings/billboards.json が読めませんでした（npm run data:billboards で作成）', e)
      return null
    }
  }
}
