/**
 * 店の場所に、店っぽい見た目（看板・日よけ・ガラスの店先）を置く。
 * 場所と種類は tools/osm/extract_shops.py が OpenStreetMap から作った shops.json。
 * 店先は、建物の道路側の壁に沿わせて置く。壁の位置と向き・店先の幅はデータ作成時に PLATEAU の建物の足元から決めてある
 * （tools/plateau/shop-fronts.ts → shops/fronts.json）。合う壁がない店は、店の点に一番近い道路の方を向けて置く。
 * 線路下の店など、店先の壁面が車道に大きく食い込む配置（壁面が車道の
 * 内側に 1m 以上入る、または中心が 0.5m 以上入り日よけの先端が 2.2m 以上
 * 入るもの）は、道路をふさいで見えるため描画しない。高架・橋の道路は
 * 平面で重なっても地面の店をふさがないので判定から外す。
 * 看板・ガラスは壁にほぼ密着、日よけと入口の段差は壁から外へ、袖看板は壁から直角に突き出す。
 * 種類ごとに InstancedMesh にまとめるので、描画命令は少しで済む。
 * 店舗数の多いトップ60チェーンは店名で判定し、看板帯と日よけをチェーン別の外観に
 * 差し替える（判定テーブルは CHAIN_PATTERNS、デザインは textures.ts の CHAIN_DESIGNS）。
 * タイル単位の距離カリングに加え、部品ごとに表示距離を分け（段差は近く、
 * 看板は遠くまで）、各メッシュは boundingSphere で視錐台カリングする。
 *   0 コンビニ / 1 スーパー / 2 飲食 / 3 小売 / 4 薬局 / 5 銀行・郵便
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { awningTexture, chainAwningTexture, chainSignTexture, shopSignTexture, type ShopChain } from './textures.ts'
import type { Terrain } from './Terrain.ts'

interface Shop {
  x: number
  z: number
  k: number
  name: string
}

/** 種類ごとの店先の幅（m）と日よけの色 */
const SHOP_STYLE: { w: number; awning: number }[] = [
  { w: 8, awning: 0x1a7a4a },
  { w: 14, awning: 0x1d4e9e },
  { w: 5.5, awning: 0xa03c26 },
  { w: 5.5, awning: 0x44506a },
  { w: 6.5, awning: 0x0e7a8a },
  { w: 7, awning: 0x123a6e },
]

/**
 * 店名からチェーンを判定する（表記ゆれ・「○○店」付きも拾う）。
 * 判定順序が大事なもの: ローソンストア100・ナチュラルローソンは通常ローソンより先。
 * セブン銀行はコンビニではないのでセブン-イレブン表記だけ。松屋は西松屋・松屋銀座・松屋酒店等を
 * 除くため名前そのものだけ、ポニー・大黒屋は名前そのものだけ、ライフはライフ薬局等を除く前方一致。
 */
const CHAIN_PATTERNS: [RegExp, ShopChain][] = [
  [/セブン[-ー]?イレブン/, 'seven'],
  [/ファミリーマート|familymart/i, 'family'],
  [/ナチュラルローソン|naturallawson/i, 'natural-lawson'],
  [/ローソンストア100|lawsonstore100|100円lawson/i, 'lawson100'],
  [/ローソン|lawson/i, 'lawson'],
  [/まいばすけっと/, 'maibasket'],
  [/ミニストップ/, 'ministop'],
  [/スターバックス|starbucks/i, 'starbucks'],
  [/ドトール|doutor/i, 'doutor'],
  [/^松屋$/, 'matsuya'],
  [/マクドナルド|mcdonald/i, 'mcdonalds'],
  [/タリーズ|tully/i, 'tullys'],
  [/ソフトバンク|softbank/i, 'softbank'],
  [/みずほ銀行/, 'mizuho'],
  [/ドコモショップ|docomo/i, 'docomo'],
  [/^ポニー$/, 'pony'],
  [/すき家|sukiya/i, 'sukiya'],
  [/^auショップ/i, 'au'],
  [/吉野家/, 'yoshinoya'],
  [/ベローチェ|veloce/i, 'veloce'],
  [/マツモトキヨシ|matsumotokiyoshi/i, 'matsukiyo'],
  [/サイゼリヤ|saizeriya/i, 'saizeriya'],
  [/coco壱番屋/i, 'cocoichi'],
  [/サンマルク|saintmarc/i, 'saintmarc'],
  [/三菱UFJ銀行/i, 'mufg'],
  [/モスバーガー|モスカフェ|mosburger/i, 'mos'],
  [/日高屋/, 'hidakaya'],
  [/ダイソー|daiso/i, 'daiso'],
  [/富士そば/, 'fujisoba'],
  [/エクセルシオール|excelsior/i, 'excelsior'],
  [/newdays/i, 'newdays'],
  [/トモズ|tomod/i, 'tomods'],
  [/三井住友銀行/, 'smbc'],
  [/ルノアール/, 'renoir'],
  [/^ガスト(?!ロ)|レストランガスト/, 'gusto'],
  [/マルエツプチ/, 'maruetsu'],
  [/スギ薬局/, 'sugi'],
  [/カフェ・?ド・?クリエ|cafedecrie/i, 'crie'],
  [/ココカラ/, 'cocokara'],
  [/pronto/i, 'pronto'],
  [/ほっともっと/, 'hottomotto'],
  [/ケンタッキー|kfc/i, 'kfc'],
  [/りそな銀行|resona/i, 'resona'],
  [/福太郎/, 'fukutaro'],
  [/ユニクロ|uniqlo/i, 'uniqlo'],
  [/ジョナサン/, 'jonathan'],
  [/小諸そば/, 'komoro'],
  [/デイリーヤマザキ/, 'daily-yamazaki'],
  [/カクヤス/, 'kakuyasu'],
  [/なか卯/, 'nakau'],
  [/^牛角/, 'gyukaku'],
  [/鳥貴族/, 'torikizoku'],
  [/^ライフ(?!薬局)/, 'life'],
  [/オリジン弁当|キッチンオリジン/, 'origin'],
  [/成城石井/, 'seijo'],
  [/デニーズ|denny/i, 'dennys'],
  [/ドミノ|domino/i, 'dominos'],
  [/フレッシュネス|freshness/i, 'freshness'],
  [/大戸屋/, 'ootoya'],
  [/^大黒屋;?$/, 'daikokuya'],
]

export function chainOf(name: string): ShopChain | null {
  const n = name.replace(/[\s　]/g, '')
  for (const [re, chain] of CHAIN_PATTERNS) {
    if (re.test(n)) return chain
  }
  return null
}

const TILE = 400

/** 壁に沿わせた店先の位置（x, z）・外向き（ox, oz）・幅（tools/plateau/shop-fronts.ts） */
type Front = [number, number, number, number, number]

/**
 * 部品ごとの表示距離の上限（m）。update の radius より小さい方までしか出さない。
 * 入口の段差やガラスは遠くでは見分けがつかず、発光する看板だけ遠くまで残す。
 * radius の具体値には依存しない。
 */
const VIEW_DIST = { sign: 1100, blade: 700, awning: 500, glass: 500, step: 220 }

export class Shops {
  readonly group = new THREE.Group()
  /** 道路と被るため描画しなかった店の数 */
  suppressedOnRoad = 0
  private tiles: { cx: number; cz: number; group: THREE.Group }[] = []

  /** 近くのタイルだけ表示する（呼ばなければ全部表示。Game.ts から毎フレーム呼ぶ想定） */
  update(x: number, z: number, radius: number): void {
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      t.group.visible = d < radius + TILE * 0.71
      if (!t.group.visible) continue
      // 部品ごとはタイルの最近点で判定する（手前側の店が表示距離内なら消えない）
      const near = d - TILE * 0.71
      for (const child of t.group.children) {
        const dist = child.userData.viewDist as number | undefined
        child.visible = dist === undefined || near < Math.min(radius, dist)
      }
    }
  }

  private constructor(shops: Shop[], fronts: (Front | null)[], net: RoadNetwork, terrain: Terrain | null) {
    // 道路の点を格子に入れて、一番近い道路の向きを探せるようにする
    const cell = 60
    const grid = new Map<string, { x: number; z: number; dx: number; dz: number }[]>()
    for (const e of net.edges) {
      if (e.kind === 'motorway') continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const dx = e.xs[i + 1] - e.xs[i]
        const dz = e.zs[i + 1] - e.zs[i]
        const len = Math.hypot(dx, dz) || 1
        const steps = Math.max(1, Math.floor(len / 25))
        for (let s = 0; s <= steps; s++) {
          const x = e.xs[i] + (dx * s) / steps
          const z = e.zs[i] + (dz * s) / steps
          const key = `${Math.floor(x / cell)}_${Math.floor(z / cell)}`
          let list = grid.get(key)
          if (!list) grid.set(key, (list = []))
          list.push({ x, z, dx: dx / len, dz: dz / len })
        }
      }
    }
    const nearestRoad = (x: number, z: number) => {
      let best: { x: number; z: number; dx: number; dz: number } | null = null
      let bestD = Infinity
      const gx = Math.floor(x / cell)
      const gz = Math.floor(z / cell)
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const p of grid.get(`${gx + i}_${gz + j}`) ?? []) {
            const d = (p.x - x) ** 2 + (p.z - z) ** 2
            if (d < bestD) {
              bestD = d
              best = p
            }
          }
        }
      }
      return best
    }

    // 道路と被る店先を描画しないための、車道区間の格子（高架・橋・トンネルは除く）。
    // 区間を 8m ごとに刻んで格子に入れ、点の近くの区間だけ調べる
    type Seg = { ax: number; az: number; bx: number; bz: number; hw: number; y: number }
    const segCell = 20
    const segGrid = new Map<string, Seg[]>()
    for (const e of net.edges) {
      if (e.kind === 'motorway' || e.tunnel || e.bridge) continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const seg: Seg = {
          ax: e.xs[i],
          az: e.zs[i],
          bx: e.xs[i + 1],
          bz: e.zs[i + 1],
          hw: e.width / 2,
          y: (e.ys[i] + e.ys[i + 1]) / 2,
        }
        const len = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az)
        const steps = Math.max(1, Math.ceil(len / 8))
        let lastKey = ''
        for (let s = 0; s <= steps; s++) {
          const x = seg.ax + ((seg.bx - seg.ax) * s) / steps
          const z = seg.az + ((seg.bz - seg.az) * s) / steps
          const k = `${Math.floor(x / segCell)}_${Math.floor(z / segCell)}`
          if (k === lastKey) continue
          lastKey = k
          let list = segGrid.get(k)
          if (!list) segGrid.set(k, (list = []))
          list.push(seg)
        }
      }
    }
    /** 点が車道の縁からどれだけ外にあるか（負なら車道の内側にその分入っている） */
    const roadClearance = (x: number, y: number, z: number): number => {
      let best = Infinity
      const gx = Math.floor(x / segCell)
      const gz = Math.floor(z / segCell)
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const s of segGrid.get(`${gx + i}_${gz + j}`) ?? []) {
            if (Math.abs(s.y - y) > 2.5) continue
            const vx = s.bx - s.ax
            const vz = s.bz - s.az
            const l2 = vx * vx + vz * vz
            const t = l2 ? Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / l2)) : 0
            const d = Math.hypot(x - (s.ax + vx * t), z - (s.az + vz * t)) - s.hw
            if (d < best) best = d
          }
        }
      }
      return best
    }

    // ox, oz = 壁の外向き（道路の方）、w = 店先の幅
    type Place = { x: number; y: number; z: number; ox: number; oz: number; w: number }
    const byTileKind = new Map<string, { tx: number; tz: number; k: number; chain: ShopChain | null; list: Place[] }>()
    shops.forEach((shop, si) => {
      const f = fronts[si]
      const style = SHOP_STYLE[shop.k] ?? SHOP_STYLE[3]
      let x: number, z: number, ox: number, oz: number, w: number
      if (f) {
        // 建物の道路側の壁（壁からわずかに外）
        ;[x, z, ox, oz, w] = f
        x += ox * 0.04
        z += oz * 0.04
      } else {
        // 合う壁がない: 店の点で、一番近い道路の方を向ける
        const road = nearestRoad(shop.x, shop.z)
        if (!road) return
        const dist = Math.hypot(road.x - shop.x, road.z - shop.z)
        if (dist > 70 || dist < 0.5) return
        x = shop.x
        z = shop.z
        ox = (road.x - x) / dist
        oz = (road.z - z) / dist
        w = style.w
      }
      const y = terrain?.sample(x, z) ?? 0
      // 道路と被る店先は描画しない（線路下の店などが車道をふさぐ形になるため）。
      // 壁面（中心と左右）が車道に 1m 以上食い込むものと、中心が 0.5m 以上
      // 食い込み日よけの先端（壁から 1.6m）が 2.2m 以上入るものを除く。
      // 歩道の狭い正常な店（壁面が車道の縁付近）まで消えないよう余裕を持たせる
      const txv = -oz
      const tzv = ox
      let baseMin = Infinity
      for (const s of [-0.35, 0, 0.35]) {
        baseMin = Math.min(baseMin, roadClearance(x + txv * w * s, y, z + tzv * w * s))
      }
      const centerClear = roadClearance(x, y, z)
      const tipClear = roadClearance(x + ox * 1.6, y, z + oz * 1.6)
      if (baseMin < -1 || (centerClear < -0.5 && tipClear < -2.2)) {
        this.suppressedOnRoad++
        return
      }
      const tx = Math.floor(x / TILE)
      const tz = Math.floor(z / TILE)
      const chain = chainOf(shop.name)
      const key = `${tx}_${tz}_${chain ?? shop.k}`
      let entry = byTileKind.get(key)
      if (!entry) byTileKind.set(key, (entry = { tx, tz, k: shop.k, chain, list: [] }))
      entry.list.push({ x, y, z, ox, oz, w })
    })

    const signGeo = new THREE.PlaneGeometry(1, 1)
    const awningGeo = new THREE.BoxGeometry(1, 0.12, 1)
    const glassGeo = new THREE.PlaneGeometry(1, 1)
    const bladeGeo = new THREE.BoxGeometry(1, 1, 1)
    const stepGeo = new THREE.BoxGeometry(1, 1, 1)
    const stepMat = new THREE.MeshStandardMaterial({ color: 0x6a675f, roughness: 0.95 })
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x2a3d4a,
      roughness: 0.15,
      metalness: 0.4,
      envMapIntensity: 1.2,
      side: THREE.DoubleSide,
    })
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const tileGroups = new Map<string, THREE.Group>()
    // 看板・日よけのマテリアルは種類ごとに1つを共有する（タイルごとに作らない）
    const signMats = new Map<string, THREE.MeshStandardMaterial>()
    const awningMats = new Map<string, THREE.MeshStandardMaterial>()
    for (const { tx, tz, k, chain, list } of byTileKind.values()) {
      const tileKey = `${tx}_${tz}`
      let tileGroup = tileGroups.get(tileKey)
      if (!tileGroup) {
        tileGroup = new THREE.Group()
        tileGroups.set(tileKey, tileGroup)
        this.group.add(tileGroup)
        this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group: tileGroup })
      }
      const matKey = chain ?? String(k)
      let signMat = signMats.get(matKey)
      if (!signMat) {
        const tex = chain ? chainSignTexture(chain) : shopSignTexture(k, '')
        signMat = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.6,
          emissive: 0xffffff,
          emissiveMap: tex,
          emissiveIntensity: 0.35,
          side: THREE.DoubleSide,
        })
        signMats.set(matKey, signMat)
      }
      let awningMat = awningMats.get(matKey)
      if (!awningMat) {
        awningMat = new THREE.MeshStandardMaterial({
          map: chain ? chainAwningTexture(chain) : awningTexture(k),
          roughness: 0.85,
        })
        awningMats.set(matKey, awningMat)
      }
      const signs = new THREE.InstancedMesh(signGeo, signMat, list.length)
      const awnings = new THREE.InstancedMesh(awningGeo, awningMat, list.length)
      const glasses = new THREE.InstancedMesh(glassGeo, glassMat, list.length)
      // 袖看板（店先の端に立つ縦看板）と入口の段差
      const blades = new THREE.InstancedMesh(bladeGeo, signMat, list.length)
      const steps = new THREE.InstancedMesh(stepGeo, stepMat, list.length)
      const ax = new THREE.Vector3(), ay = new THREE.Vector3(0, 1, 0), az = new THREE.Vector3()
      const basis = new THREE.Matrix4()
      const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.42)
      const qTilt = new THREE.Quaternion()
      list.forEach((s, i) => {
        // 向き: ローカル z = 壁の外向き（道路の方）、x = 壁に沿う向き
        az.set(s.ox, 0, s.oz)
        ax.set(s.oz, 0, -s.ox)
        basis.makeBasis(ax, ay, az)
        q.setFromRotationMatrix(basis)
        const at = (out: number, up: number, along = 0) =>
          pos.set(s.x + s.ox * out + ax.x * along, s.y + up, s.z + s.oz * out + ax.z * along)
        // 看板（高さ3.1m、壁から 0.08m）
        at(0.08, 3.1)
        scl.set(s.w, 1.15, 1)
        m.compose(pos, q, scl)
        signs.setMatrixAt(i, m)
        // 日よけ（看板の下。壁から外へ 1.5m、先が下がるように傾ける）
        qTilt.copy(q).multiply(tilt)
        at(0.72, 2.3)
        scl.set(s.w * 0.96, 1, 1.5)
        m.compose(pos, qTilt, scl)
        awnings.setMatrixAt(i, m)
        // ガラスの店先（壁にほぼ密着）
        at(0.03, 1.15)
        scl.set(s.w * 0.94, 2.3, 1)
        m.compose(pos, q, scl)
        glasses.setMatrixAt(i, m)
        // 袖看板（店先の端で、壁から直角に突き出す。道路を走る車から見える）
        at(0.55, 3.3, s.w / 2 + 0.1)
        scl.set(0.16, 1.7, 0.85)
        m.compose(pos, q, scl)
        blades.setMatrixAt(i, m)
        // 入口の段差・マット（壁の前）
        at(0.55, 0.06)
        scl.set(s.w * 0.7, 0.12, 1.1)
        m.compose(pos, q, scl)
        steps.setMatrixAt(i, m)
      })
      const parts: [THREE.InstancedMesh, number][] = [
        [signs, VIEW_DIST.sign],
        [awnings, VIEW_DIST.awning],
        [glasses, VIEW_DIST.glass],
        [blades, VIEW_DIST.blade],
        [steps, VIEW_DIST.step],
      ]
      for (const [mesh, dist] of parts) {
        mesh.instanceMatrix.needsUpdate = true
        mesh.computeBoundingSphere()
        mesh.userData.viewDist = dist
        tileGroup.add(mesh)
      }
    }
  }

  static async load(url: string, net: RoadNetwork, terrain: Terrain | null): Promise<Shops | null> {
    try {
      const r = await fetch(url)
      if (!r.ok) return null
      const data = (await r.json()) as { shops: Shop[] }
      // 壁に沿わせる位置（同じフォルダの fronts.json。なければ店の点に置く）
      let fronts: (Front | null)[] = []
      try {
        const fr = await fetch(url.replace(/shops\.json$/, 'fronts.json'))
        if (fr.ok) {
          const fd = (await fr.json()) as { fronts: (Front | null)[] }
          if (fd.fronts.length === data.shops.length) fronts = fd.fronts
        }
      } catch {
        // なくても店は出す
      }
      return new Shops(data.shops, fronts, net, terrain)
    } catch {
      return null
    }
  }
}
