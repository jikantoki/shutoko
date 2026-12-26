/**
 * ランドマークの型別生成器。登録簿（landmarkRegistry.ts）に1行足すだけで
 * 新しいランドマークを追加できる。形は手続き生成で、PLATEAU の実形状と
 * 二重にならないよう、隠す範囲（登録簿の insideLandmarkHide）の建物は buildingGeometry.ts が
 * 描かない。置く場所・向き・足元の形は landmarkFit.ts（道路にはみ出さないよう合わせた結果）に従う。夜間照明は setNight で emissive を上げる。
 *
 * 汎用型（駅舎・ビル・美術館・大学・区役所・官公庁等）と都庁・国会議事堂の本体は、
 * 通常の建物と同じファサードシェーダー（buildingMaterial.ts）で描く（2026-12-16）。
 * 以前は単色の箱に9m間隔の暗い横帯だけだったため、周囲の通常建物より明らかに
 * 品質が低く見えた。用途クラスは名前から推定し（官公庁→石張り・連続窓、美術館等→
 * 文化厚生、大学→教育、ホテル→宿泊、百貨店等→店舗、それ以外→業務）、登録色は
 * 明るさを変えず色味だけを tint として残す。屋上には笠木と設備ボックス、足元には
 * 基壇と入口（ガラス戸＋庇）を足す。低画質では通常建物と同じ LITE 定義に切り替わり、
 * インテリア・汚れ・素材感の計算を外す（窓格子と点灯は残る）。
 */
import * as THREE from 'three'
import { LANDMARKS_LOCAL, type LandmarkLocal } from './landmarkRegistry.ts'
import type { Terrain } from './Terrain.ts'
import { inFront, type FrontDir } from './frontFilter.ts'
import { applySkyToBuildings, createBuildingMaterial, dummyTerrainUniforms, setBuildingShadowRadius } from './buildingMaterial.ts'
import type { SkyState } from './DayNight.ts'
import { landmarkViewRadius } from './structureVariant.ts'

export class Landmarks {
  readonly group = new THREE.Group()
  private nightMats: { mat: THREE.MeshStandardMaterial; base: number; night: number }[] = []
  private items: { g: THREE.Group; x: number; z: number; height: number; iconic: boolean }[] = []
  /** ファサードシェーダーのマテリアル（ランドマークごとに色味 tint が違うため個別） */
  private facadeMats: THREE.ShaderMaterial[] = []
  /** 全ファサードで共有するダミー地形（標高0。1×1テクスチャを量産しない） */
  private dummyTerrain = dummyTerrainUniforms()
  private lite = false
  // 基壇・笠木・屋上設備・入口まわりの共有マテリアル
  private stoneMat = new THREE.MeshStandardMaterial({ color: '#9a948a', roughness: 0.95, metalness: 0.02 })
  private darkStoneMat = new THREE.MeshStandardMaterial({ color: '#5d5a55', roughness: 0.98, metalness: 0.02 })
  private equipMat = new THREE.MeshStandardMaterial({ color: '#8b9299', roughness: 0.6, metalness: 0.45 })
  private equipDarkMat = new THREE.MeshStandardMaterial({ color: '#6b7178', roughness: 0.7, metalness: 0.35 })
  private entranceGlassMat = new THREE.MeshStandardMaterial({
    color: '#232a31', roughness: 0.25, metalness: 0.4,
    emissive: new THREE.Color('#ffb46b'), emissiveIntensity: 0.05,
  })

  constructor(terrain: Terrain | null) {
    this.nightMats.push({ mat: this.entranceGlassMat, base: 0.05, night: 0.75 })
    for (const lm of LANDMARKS_LOCAL) {
      const g = new THREE.Group()
      const y = terrain?.sample(lm.x, lm.z) ?? 0
      g.position.set(lm.x, y, lm.z)
      if (lm.rotation) g.rotation.y = (-lm.rotation * Math.PI) / 180
      // 道路の間に収めるための倍率（神社は高さも、ほかは広さだけ）
      const scale = lm.fit?.scale ?? 1
      if (scale !== 1) g.scale.set(scale, lm.type === 'shrine' ? scale : 1, scale)
      this.build(lm, g)
      this.group.add(g)
      const iconic = lm.type === 'tower' || lm.type === 'skytree' || lm.type === 'bridge' || lm.type === 'twin-tower'
      this.items.push({ g, x: lm.x, z: lm.z, height: lm.height ?? 30, iconic })
    }
  }

  /** 距離と前方判定で表示を切り替える（全件の視錐台判定を毎フレームやらないため） */
  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    for (const it of this.items) {
      const d = Math.hypot(it.x - x, it.z - z)
      // 高い・象徴的なものは遠くでもシルエットが残るよう表示半径を伸ばす
      // （霧で消える距離との関係は実画面未検証）
      it.g.visible = d < landmarkViewRadius(radius, it.height, it.iconic)
        && inFront(it.x, it.z, x, z, front, 450)
    }
  }

  /** 夜の度合い（0〜1）でライトアップを強める */
  setNight(night: number): void {
    for (const { mat, base, night: gain } of this.nightMats) {
      mat.emissiveIntensity = base + gain * night
    }
  }

  /** 時刻に合わせてファサードの光と窓明かりを変える（通常建物と同じ SkyState） */
  setSky(sky: SkyState): void {
    for (const mat of this.facadeMats) applySkyToBuildings(mat, sky)
    this.setNight(sky.night)
  }

  /** 影カメラの半径をファサードシェーダーに渡す（影の縁を薄める距離） */
  setShadowRadius(radius: number): void {
    for (const mat of this.facadeMats) setBuildingShadowRadius(mat, radius)
  }

  /** 低画質の軽量シェーダーに切り替える（通常建物と同じ LITE 定義） */
  setLite(on: boolean): void {
    if (this.lite === on) return
    this.lite = on
    for (const mat of this.facadeMats) {
      if (on) mat.defines = { LITE: 1 }
      else delete mat.defines.LITE
      mat.side = on ? THREE.FrontSide : THREE.DoubleSide
      mat.needsUpdate = true
    }
  }

  private mat(color: string, opts: Partial<THREE.MeshStandardMaterialParameters> = {}, nightGain = 0): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, ...opts })
    if (nightGain > 0) {
      mat.emissive = new THREE.Color(color)
      mat.emissiveIntensity = 0.04
      this.nightMats.push({ mat, base: 0.04, night: nightGain })
    }
    return mat
  }

  private box(parent: THREE.Group, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }

  /** 名前から決まる 0〜1 の乱数（屋上設備の配置など。毎回同じ形になる） */
  private hashName(name: string, salt = 0): number {
    let h = 2166136261 ^ salt
    for (let i = 0; i < name.length; i++) {
      h ^= name.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return ((h >>> 0) % 10000) / 10000
  }

  /**
   * 名前から用途クラス（buildingMaterial.ts の seed 下位4bit）を推定する。
   * 3 店舗 / 4 業務 / 5 宿泊 / 6 文化厚生 / 7 教育 / 8 官公庁
   */
  private usageOf(lm: LandmarkLocal): number {
    const n = lm.name
    if (/ホテル|プリンス|オークラ/.test(n)) return 5
    if (/大学|学校|学院/.test(n)) return 7
    if (/美術館|博物館|劇場|ホール|図書館|水族館|動物園|記念館|迎賓館|国技館|武道館|公会堂|演舞場|サカス|放送センター/.test(n)) return 6
    if (/区役所|庁舎|都庁|議事堂|裁判所|警察|消防|最高裁判所|日本銀行|証券取引所|議員会館|合同庁舎|内閣府|外務省|法務省|警視庁/.test(n)) return 8
    if (/百貨店|三越|高島屋|伊勢丹|パルコ|ルミネ|プラザ|モール|ららぽーと|ダイバーシティ|有明ガーデン|ソラマチ|蔦屋|ビックカメラ|紀伊國屋|ジュンク堂|109|ヒルズ|ミッドタウン|スクエア|ヒカリエ|ストリーム|フクラス|マークシティ|NEWoMan|コレド|松屋|和光/.test(n)) return 3
    return 4
  }

  /**
   * ファサードシェーダーのマテリアルを作る。地形の持ち上げはグループ位置で
   * 済んでいるので、ダミーの地形ユニフォーム（標高0）を渡して二重に持ち上げない。
   * 登録色は明るさを変えず、色味だけを半分ほど残す（憲政記念館の桃色が
   * 単色の箱のまま目立たないよう、石張りの壁にほんのり色が付く程度にする）。
   */
  private facadeMat(lm: LandmarkLocal): THREE.ShaderMaterial {
    const mat = createBuildingMaterial(this.dummyTerrain, this.lite)
    if (lm.color) {
      const c = new THREE.Color(lm.color)
      const lum = Math.max(0.05, 0.35 * c.r + 0.5 * c.g + 0.15 * c.b)
      const tint = mat.uniforms.tint.value as THREE.Color
      tint.setRGB(
        1 + (c.r / lum - 1) * 0.45,
        1 + (c.g / lum - 1) * 0.45,
        1 + (c.b / lum - 1) * 0.45,
      )
    }
    this.facadeMats.push(mat)
    return mat
  }

  /** 形状に seed 属性（高さ×256＋乱数×16＋用途）と seed2（分類＋規模＋乱数）を付ける */
  private withSeed<T extends THREE.BufferGeometry>(geo: T, lm: LandmarkLocal, height: number): T {
    const count = geo.getAttribute('position').count
    const rand = Math.floor(this.hashName(lm.name, 7) * 16)
    const seed = Math.round(height) * 256 + rand * 16 + this.usageOf(lm)
    geo.setAttribute('seed', new THREE.BufferAttribute(new Float32Array(count).fill(seed), 1))
    // seed2 上位3bitは建物分類・次の2bitは規模・次の5bitは公共施設詳細分類・
    // 残り6bitは乱数（buildingClass.ts / R4 Muse52）。
    // ランドマークは分類・詳細分類とも不明（0）のまま（用途6/7/8はシェーダー側で
    // 汎用公共施設に寄る）、規模だけ高さで付ける
    const scaleTier = height >= 45 ? 3 : height >= 18 ? 2 : height >= 9 ? 1 : 0
    const seed2 = (scaleTier << 11) | Math.floor(this.hashName(lm.name, 101) * 64)
    geo.setAttribute('seed2', new THREE.BufferAttribute(new Float32Array(count).fill(seed2), 1))
    // 航空写真の平均色（P5）はランドマークには付けない（0 = 色なしで手続き色のまま。
    // 登録色の tint が優先される）
    geo.setAttribute('aerialTint', new THREE.BufferAttribute(new Uint16Array(count * 2), 2))
    return geo
  }

  /**
   * ファサードシェーダーで描く箱。足元 y0 から高さ h まで立ち上げ、
   * シェーダーが読む高さ（窓の階数・笠木・屋根の判定）は頂部の y0+h に合わせる。
   */
  private facadeBox(
    parent: THREE.Group, mat: THREE.Material, lm: LandmarkLocal,
    w: number, h: number, d: number, x: number, y0: number, z: number,
  ): THREE.Mesh {
    const geo = new THREE.BoxGeometry(w, h, d)
    geo.translate(0, y0 + h / 2, 0)
    const mesh = new THREE.Mesh(this.withSeed(geo, lm, y0 + h), mat)
    mesh.receiveShadow = true
    mesh.position.set(x, 0, z)
    parent.add(mesh)
    return mesh
  }

  /** 屋上設備（機械室・室外機・給水タンク風）。footprint の内側に収まる位置だけ置く */
  private rooftopEquip(
    g: THREE.Group, lm: LandmarkLocal, roofY: number,
    inside: (x: number, z: number) => boolean, spanX: number, spanZ: number,
  ): void {
    const n = 2 + Math.floor(this.hashName(lm.name, 21) * 3) // 2〜4個
    for (let i = 0; i < n; i++) {
      const rx = this.hashName(lm.name, 31 + i * 13) * 2 - 1
      const rz = this.hashName(lm.name, 47 + i * 17) * 2 - 1
      const x = rx * spanX * 0.28
      const z = rz * spanZ * 0.28
      const w = Math.min(14, Math.max(4, spanX * (0.1 + this.hashName(lm.name, 59 + i) * 0.12)))
      const d = Math.min(11, Math.max(3.5, spanZ * (0.1 + this.hashName(lm.name, 67 + i) * 0.12)))
      const h = 2.2 + this.hashName(lm.name, 71 + i) * 2.4
      if (!inside(x, z) || !inside(x + w / 2, z + d / 2) || !inside(x - w / 2, z - d / 2)) continue
      if (i === n - 1 && this.hashName(lm.name, 83) > 0.55) {
        // 給水タンク風の円柱
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.32, w * 0.32, h + 1.2, 14), this.equipMat)
        tank.position.set(x, roofY + (h + 1.2) / 2, z)
        g.add(tank)
      } else {
        this.box(g, i % 2 ? this.equipDarkMat : this.equipMat, w, h, d, x, roofY + h / 2, z)
        // 機械室の屋根の縁
        this.box(g, this.equipDarkMat, w + 0.5, 0.35, d + 0.5, x, roofY + h + 0.17, z)
      }
    }
  }

  /**
   * 入口（ガラス戸＋庇＋両脇の柱）。(x, z) は壁面の中心、nx/nz は外向き法線、
   * width は壁の長さ。庇は壁から 2.2m 張り出すので、道路に近い建物でも
   * 歩道の範囲に収まる程度に抑える。
   */
  private entrance(g: THREE.Group, x: number, z: number, nx: number, nz: number, width: number): void {
    const ew = Math.min(16, Math.max(6, width * 0.28))
    const eh = 4.4
    const rot = Math.atan2(nx, nz)
    const portal = new THREE.Group()
    portal.position.set(x, 0, z)
    portal.rotation.y = rot
    // ガラスの開口（壁面から少しだけ出す）
    this.box(portal, this.entranceGlassMat, ew, eh, 0.5, 0, eh / 2, 0.28)
    // 両脇の石の柱と、庇（キャノピー）
    for (const sx of [-1, 1]) {
      this.box(portal, this.stoneMat, 0.9, eh + 0.6, 1.1, sx * (ew / 2 + 0.45), (eh + 0.6) / 2, 0.55)
    }
    this.box(portal, this.darkStoneMat, ew + 2.4, 0.45, 2.6, 0, eh + 0.55, 1.15)
    // 入口前の段（基壇の続き）
    this.box(portal, this.darkStoneMat, ew + 2.4, 0.35, 2.8, 0, 0.17, 1.3)
    g.add(portal)
  }

  /** 2点を結ぶ円柱（鉄骨・ケーブル用） */
  private beam(parent: THREE.Group, mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, r: number): void {
    const dir = new THREE.Vector3().subVectors(b, a)
    const len = dir.length()
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat)
    mesh.position.copy(a).addScaledVector(dir, 0.5)
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize())
    parent.add(mesh)
  }

  private build(lm: LandmarkLocal, g: THREE.Group): void {
    switch (lm.type) {
      case 'tower':
        this.buildTower(lm, g)
        break
      case 'skytree':
        this.buildSkytree(lm, g)
        break
      case 'station':
        this.buildStation(lm, g)
        break
      case 'bridge':
        this.buildBridge(lm, g)
        break
      case 'diet':
        this.buildDiet(lm, g)
        break
      case 'dome':
        this.buildDome(lm, g)
        break
      case 'twin-tower':
        this.buildTwinTower(lm, g)
        break
      case 'castle':
        this.buildCastle(lm, g)
        break
      case 'generic':
        this.buildGeneric(lm, g)
        break
      case 'stadium':
        this.buildStadium(lm, g)
        break
      case 'shrine':
        this.buildShrine(lm, g)
        break
      case 'jct':
        // K3 ヒーローJCT: 専用形状は作らない。道路そのものがランドマークで、
        // 橋脚・桁・遮音壁・案内標識のパラメータ上書き（heroJct.ts）が
        // RoadBuilder / GuideSigns 側で効く
        break
    }
  }

  /** 東京タワー: 赤白の鉄骨格子（4本脚が上に集まる）＋展望台＋アンテナ */
  private buildTower(lm: LandmarkLocal, g: THREE.Group): void {
    const H = lm.height ?? 333
    const red = this.mat(lm.color ?? '#e03a1e', { roughness: 0.6, metalness: 0.3 }, 0.55)
    const white = this.mat('#f4f1ea', { roughness: 0.6, metalness: 0.3 }, 0.35)
    // 脚の半幅: 地面 42m → 展望台(150m) 13m → 特別展望台(250m) 6m → 頂部 1.5m
    const halfAt = (y: number) => {
      if (y < 150) return 42 + (13 - 42) * (y / 150)
      if (y < 250) return 13 + (6 - 13) * ((y - 150) / 100)
      return 6 + (1.5 - 6) * ((y - 250) / (H - 250))
    }
    const levels = [0, 25, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, H]
    const corner = (y: number, i: number) => {
      const h = halfAt(y)
      const sx = i === 0 || i === 3 ? -h : h
      const sz = i < 2 ? -h : h
      return new THREE.Vector3(sx, y, sz)
    }
    for (let li = 0; li < levels.length - 1; li++) {
      const y0 = levels[li]
      const y1 = levels[li + 1]
      // 赤白は約50mごとの帯
      const mat = Math.floor(y0 / 50) % 2 === 0 ? red : white
      const r = y0 < 150 ? 1.1 : 0.7
      for (let i = 0; i < 4; i++) {
        this.beam(g, mat, corner(y0, i), corner(y1, i), r)
        // 水平材と斜材（格子）
        this.beam(g, mat, corner(y1, i), corner(y1, (i + 1) % 4), r * 0.55)
        this.beam(g, mat, corner(y0, i), corner(y1, (i + 1) % 4), r * 0.5)
        this.beam(g, mat, corner(y0, (i + 1) % 4), corner(y1, i), r * 0.5)
      }
    }
    // 大展望台（150m）と特別展望台（250m）
    const deckMat = this.mat('#f4f1ea', { roughness: 0.5 }, 0.8)
    this.box(g, deckMat, 34, 16, 34, 0, 150, 0)
    this.box(g, deckMat, 18, 12, 18, 0, 250, 0)
    // 脚の間の基部（フットタウン）
    this.box(g, this.mat('#d8d2c4'), 52, 14, 52, 0, 7, 0)
  }

  /** 東京スカイツリー: 白い格子のテーパー塔＋2つの展望台＋ゲイン塔 */
  private buildSkytree(lm: LandmarkLocal, g: THREE.Group): void {
    const H = lm.height ?? 634
    const white = this.mat(lm.color ?? '#e8ecf2', { roughness: 0.55, metalness: 0.35 }, 0.5)
    const radiusAt = (y: number) => {
      if (y < 350) return 34 + (13 - 34) * Math.pow(y / 350, 0.8)
      if (y < 450) return 13 + (9 - 13) * ((y - 350) / 100)
      return 9 + (1.2 - 9) * ((y - 450) / (H - 450))
    }
    // 格子: リング＋斜材（線で描く。遠くでもシルエットが出るよう芯も入れる）
    const core = new THREE.Mesh(
      new THREE.CylinderGeometry(radiusAt(450) * 0.82, radiusAt(0) * 0.82, 450, 24, 1, true),
      this.mat('#cfd8e4', { roughness: 0.7, transparent: true, opacity: 0.55 }, 0.35),
    )
    core.position.y = 225
    g.add(core)
    const pts: number[] = []
    const N = 12
    const levels: number[] = []
    for (let y = 0; y <= 450; y += 30) levels.push(y)
    const ringPt = (y: number, i: number) => {
      const a = (i / N) * Math.PI * 2
      const r = radiusAt(y)
      return [Math.cos(a) * r, y, Math.sin(a) * r] as const
    }
    for (let li = 0; li < levels.length - 1; li++) {
      for (let i = 0; i < N; i++) {
        const a = ringPt(levels[li], i)
        const b = ringPt(levels[li + 1], i)
        const c = ringPt(levels[li + 1], (i + 1) % N)
        const d = ringPt(levels[li], (i + 1) % N)
        pts.push(...a, ...b, ...a, ...c, ...d, ...b, ...b, ...c)
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    const lattice = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ color: 0xf2f5fa, transparent: true, opacity: 0.95 }),
    )
    g.add(lattice)
    // 展望デッキ（350m）と展望回廊（450m）
    const deck350 = new THREE.Mesh(new THREE.CylinderGeometry(20, 17, 22, 24), white)
    deck350.position.y = 350
    g.add(deck350)
    const deck450 = new THREE.Mesh(new THREE.CylinderGeometry(13, 11, 18, 24), white)
    deck450.position.y = 450
    g.add(deck450)
    // ゲイン塔（450m〜頂部）
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 7, H - 450, 12), white)
    spire.position.y = 450 + (H - 450) / 2
    g.add(spire)
    // 基部（ソラマチ側の低層部）
    this.box(g, this.mat('#d8dde6'), 90, 24, 70, 0, 12, 0)
  }

  /** 東京駅: 赤レンガの長大な駅舎＋中央と両端のドーム */
  private buildStation(lm: LandmarkLocal, g: THREE.Group): void {
    const brick = this.mat(lm.color ?? '#9c4a38', { roughness: 0.9 }, 0.25)
    const stone = this.mat('#e6ddcb', { roughness: 0.9 }, 0.2)
    const roof = this.mat('#3d4a4a', { roughness: 0.7 }, 0.1)
    const L = 335 // 長辺（南北）
    const W = 34
    const H = 22
    this.box(g, brick, W, H, L, 0, H / 2, 0)
    // 白い石の帯（水平ライン）と屋根
    for (const y of [7, 14, 21]) this.box(g, stone, W + 0.6, 1.1, L + 0.6, 0, y, 0)
    const roofMesh = this.box(g, roof, W - 4, 6, L - 10, 0, H + 3, 0)
    roofMesh.scale.x = 0.92
    // 中央ドームと両端ドーム（八角形の塔＋半球）
    const domeAt = (z: number, r: number, towerH: number) => {
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.08, towerH, 8), brick)
      tower.position.set(0, H + towerH / 2, z)
      g.add(tower)
      const cap = new THREE.Mesh(new THREE.SphereGeometry(r * 1.02, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), roof)
      cap.position.set(0, H + towerH, z)
      cap.scale.y = 1.25
      g.add(cap)
      const finial = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.9, 6, 8), roof)
      finial.position.set(0, H + towerH + r * 1.25 + 2, z)
      g.add(finial)
    }
    domeAt(0, 13, 14)
    domeAt(-L / 2 + 24, 10.5, 12)
    domeAt(L / 2 - 24, 10.5, 12)
  }

  /** レインボーブリッジ: 主塔2基＋メインケーブル＋ハンガー（橋桁は道路データ） */
  private buildBridge(lm: LandmarkLocal, g: THREE.Group): void {
    if (lm.x2 === undefined || lm.z2 === undefined || !lm.bridge) return
    const white = this.mat(lm.color ?? '#eef1f4', { roughness: 0.5, metalness: 0.3 }, 0.7)
    const deckY = lm.bridge.deckY
    const towerH = lm.height ?? 126
    // グループ原点が橋の片端なので、相対座標で組む
    const end = new THREE.Vector3(lm.x2 - lm.x, 0, lm.z2 - lm.z)
    const dir = end.clone().setY(0).normalize()
    const side = new THREE.Vector3(-dir.z, 0, dir.x)
    const len = end.length()
    const towerAt = [0.22, 0.78]
    const cableY = (t: number) => {
      // 主塔頂部で高く、中央と両端で橋桁近くまで下がる放物線
      const [a, b] = towerAt
      if (t < a) return deckY + 6 + (towerH - deckY - 6) * Math.pow(t / a, 1.6)
      if (t > b) return deckY + 6 + (towerH - deckY - 6) * Math.pow((1 - t) / (1 - b), 1.6)
      const u = (t - a) / (b - a)
      return deckY + 8 + (towerH - deckY - 8) * Math.pow(Math.abs(u - 0.5) * 2, 1.8)
    }
    for (const t of towerAt) {
      const base = dir.clone().multiplyScalar(len * t)
      for (const s of [-1, 1]) {
        const foot = base.clone().addScaledVector(side, s * 16)
        this.box(g, white, 5, towerH, 5, foot.x, towerH / 2, foot.z)
      }
      // 水平梁（橋桁の下と上）
      for (const y of [deckY - 8, towerH - 18]) {
        const beamMesh = this.box(g, white, 4, 5, 36, base.x, y, base.z)
        beamMesh.rotation.y = Math.atan2(side.x, side.z)
      }
    }
    // メインケーブル2本とハンガー
    for (const s of [-1, 1]) {
      const offset = side.clone().multiplyScalar(s * 16)
      let prev: THREE.Vector3 | null = null
      for (let i = 0; i <= 60; i++) {
        const t = i / 60
        const p = dir.clone().multiplyScalar(len * t).add(offset)
        p.y = cableY(t)
        if (prev) this.beam(g, white, prev, p, 0.55)
        prev = p
        if (i % 3 === 0 && t > 0.03 && t < 0.97) {
          const deck = p.clone()
          deck.y = deckY
          this.beam(g, white, p, deck, 0.16)
        }
      }
    }
  }

  /** 国会議事堂: 石造りの本館＋中央塔＋両翼 */
  private buildDiet(lm: LandmarkLocal, g: THREE.Group): void {
    const stone = this.mat(lm.color ?? '#d9d2c0', { roughness: 0.95 }, 0.3)
    const facade = this.facadeMat(lm)
    const roof = this.mat('#6a7a72', { roughness: 0.8 }, 0.1)
    // 本館（東西に長い。正面は東向き）。壁面は石張りのファサード（窓格子・点灯つき）
    this.facadeBox(g, facade, lm, 60, 24, 210, 0, 0, 0)
    this.box(g, roof, 54, 5, 200, 0, 26.5, 0)
    // 両翼の小塔
    for (const z of [-88, 88]) {
      this.facadeBox(g, facade, lm, 34, 34, 34, 0, 0, z)
      const cap = new THREE.Mesh(new THREE.ConeGeometry(24, 14, 4), roof)
      cap.position.set(0, 41, z)
      cap.rotation.y = Math.PI / 4
      g.add(cap)
    }
    // 中央塔（ピラミッド屋根）
    this.facadeBox(g, facade, lm, 36, 44, 36, 0, 0, 0)
    const pyramid = new THREE.Mesh(new THREE.ConeGeometry(27, 21, 4), roof)
    pyramid.position.y = 44 + 10.5
    pyramid.rotation.y = Math.PI / 4
    g.add(pyramid)
    // 正面の列柱風の張り出し
    this.box(g, stone, 10, 20, 70, 34, 10, 0)
  }

  /** 東京ドーム: 白い膜屋根（扁平な球面）＋外壁 */
  private buildDome(lm: LandmarkLocal, g: THREE.Group): void {
    const membrane = this.mat(lm.color ?? '#eef0f2', { roughness: 0.65 }, 0.45)
    const wall = this.mat('#c9ccd2', { roughness: 0.9 }, 0.2)
    const R = 92
    const base = new THREE.Mesh(new THREE.CylinderGeometry(R, R * 1.02, 18, 40), wall)
    base.position.y = 9
    g.add(base)
    const roof = new THREE.Mesh(
      new THREE.SphereGeometry(R * 1.55, 40, 16, 0, Math.PI * 2, 0, Math.PI * 0.32),
      membrane,
    )
    // 球面の切り取りをドームの高さ（約56m）に合わせる
    roof.position.y = 18 - R * 1.55 * Math.cos(Math.PI * 0.32)
    roof.scale.y = 0.62
    g.add(roof)
    // 屋根のリブ（放射状の線）
    const pts: number[] = []
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2
      pts.push(Math.cos(a) * R * 0.98, 19, Math.sin(a) * R * 0.98, Math.cos(a) * 8, 54, Math.sin(a) * 8)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xb9bec8, transparent: true, opacity: 0.8 })))
  }

  /** 東京都庁: 格子状ファサードの双子塔（壁面は通常建物と同じシェーダー） */
  private buildTwinTower(lm: LandmarkLocal, g: THREE.Group): void {
    const H = lm.height ?? 243
    const facade = this.facadeMat(lm)
    const capMat = this.mat(lm.color ?? '#b9b4a8', { roughness: 0.85 }, 0.35)
    // 低層部
    this.facadeBox(g, facade, lm, 110, 30, 90, 0, 0, 0)
    this.box(g, this.darkStoneMat, 111.2, 1.15, 91.2, 0, 0.57, 0)
    for (const sx of [-26, 26]) {
      // 塔身（上にいくほど細くなる段付き）
      const tiers: [number, number, number][] = [
        [44, 120, 40],
        [38, 70, 34],
        [30, 53, 28],
      ]
      let y = 30
      for (const [w, h, d] of tiers) {
        this.facadeBox(g, facade, lm, w, h, d, sx, y, 0)
        y += h
      }
      // 頂部の斜めカット風の冠
      const cap = this.box(g, capMat, 24, 10, 22, sx, Math.min(y + 5, H - 4), 0)
      cap.rotation.z = sx < 0 ? 0.18 : -0.18
    }
  }

  /** 皇居: 石垣の上に白壁の櫓 */
  private buildCastle(lm: LandmarkLocal, g: THREE.Group): void {
    const stone = this.mat('#7a766c', { roughness: 1 })
    const wall = this.mat('#f2eee2', { roughness: 0.95 }, 0.25)
    const roof = this.mat('#3c4148', { roughness: 0.8 }, 0.1)
    // 石垣（台形に寄せた箱を重ねる）
    this.box(g, stone, 90, 7, 46, 0, 3.5, 0)
    this.box(g, stone, 80, 6, 38, 0, 10, 0)
    // 櫓（二層）
    this.box(g, wall, 26, 9, 20, 0, 17.5, 0)
    const roof1 = new THREE.Mesh(new THREE.ConeGeometry(21, 6, 4), roof)
    roof1.position.y = 25
    roof1.rotation.y = Math.PI / 4
    roof1.scale.z = 0.78
    g.add(roof1)
    this.box(g, wall, 18, 7, 14, 0, 28, 0)
    const roof2 = new THREE.Mesh(new THREE.ConeGeometry(15, 6, 4), roof)
    roof2.position.y = 34.5
    roof2.rotation.y = Math.PI / 4
    roof2.scale.z = 0.78
    g.add(roof2)
    // 石垣沿いの白壁
    this.box(g, wall, 84, 3.5, 1.2, 0, 14.5, 19)
    this.box(g, roof, 85, 0.8, 2.2, 0, 16.6, 19)
  }
  /** 汎用ランドマーク: ファサードシェーダーの本体＋笠木・屋上設備・基壇・入口＋名前の看板 */
  private buildGeneric(lm: LandmarkLocal, g: THREE.Group): void {
    if (lm.fit?.poly) {
      this.buildFootprint(lm, g, lm.fit.poly)
      return
    }
    const H = lm.height ?? 40
    const [w, d] = lm.fit?.size ?? [(lm.hide?.[0] ?? 45) * 1.15, (lm.hide?.[1] ?? 40) * 1.15]
    const body = this.facadeMat(lm)
    this.facadeBox(g, body, lm, w, H, d, 0, 0, 0)
    // 基壇（足元の石の帯）と笠木（屋上の縁）
    this.box(g, this.darkStoneMat, w + 1.2, 1.15, d + 1.2, 0, 0.57, 0)
    for (const sz of [-1, 1]) this.box(g, this.stoneMat, w + 0.5, 0.95, 0.55, 0, H + 0.47, sz * (d / 2 - 0.1))
    for (const sx of [-1, 1]) this.box(g, this.stoneMat, 0.55, 0.95, d + 0.5, sx * (w / 2 - 0.1), H + 0.47, 0)
    this.rooftopEquip(g, lm, H, (x, z) => Math.abs(x) < w / 2 - 2 && Math.abs(z) < d / 2 - 2, w, d)
    // 入口は長辺の両面に（どちらが正面か登録からは分からないため）
    if (w >= d) {
      this.entrance(g, 0, d / 2, 0, 1, w)
      this.entrance(g, 0, -d / 2, 0, -1, w)
    } else {
      this.entrance(g, w / 2, 0, 1, 0, d)
      this.entrance(g, -w / 2, 0, -1, 0, d)
    }
    // 名前の看板（前後）
    const signMat = this.signMaterial(lm)
    const signW = Math.min(w * 0.92, Math.max(24, lm.name.length * 5))
    for (const side of [1, -1]) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(signW, signW * 80 / 512), signMat)
      sign.position.set(0, H - signW * 40 / 512 - 1.6, side * (d / 2 + 0.3))
      if (side < 0) sign.rotation.y = Math.PI
      g.add(sign)
    }
  }

  /** 実際の足元の形（x, z の並び）を立ち上げた本体（ファサード）＋笠木・屋上設備・基壇・入口＋名前の看板（長い辺2つ） */
  private buildFootprint(lm: LandmarkLocal, g: THREE.Group, poly: number[]): void {
    const H = lm.height ?? 40
    const body = this.facadeMat(lm)
    const n = poly.length / 2
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area2 += poly[i * 2] * poly[j * 2 + 1] - poly[j * 2] * poly[i * 2 + 1]
    }
    const turn = area2 >= 0 ? 1 : -1
    const edges = Array.from({ length: n }, (_, i) => {
      const j = (i + 1) % n
      const ax = poly[i * 2], az = poly[i * 2 + 1], bx = poly[j * 2], bz = poly[j * 2 + 1]
      const len = Math.hypot(bx - ax, bz - az) || 1
      // 外向きの法線
      return { ax, az, bx, bz, len, nx: (turn * (bz - az)) / len, nz: (-turn * (bx - ax)) / len }
    })
    /** 足元の縁に沿った帯（out だけ外へ出す）。seedH を渡すとファサードシェーダー用に seed を付ける */
    const band = (mat: THREE.Material, y0: number, y1: number, out: number, k = 1, seedH?: number) => {
      const pos: number[] = []
      const nor: number[] = []
      const idx: number[] = []
      for (const e of edges) {
        const b = pos.length / 3
        const ox = e.nx * out, oz = e.nz * out
        pos.push(e.ax * k + ox, y0, e.az * k + oz, e.bx * k + ox, y0, e.bz * k + oz, e.bx * k + ox, y1, e.bz * k + oz, e.ax * k + ox, y1, e.az * k + oz)
        for (let v = 0; v < 4; v++) nor.push(e.nx, 0, e.nz)
        if (turn > 0) idx.push(b, b + 2, b + 1, b, b + 3, b + 2)
        else idx.push(b, b + 1, b + 2, b, b + 2, b + 3)
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
      geo.setIndex(idx)
      if (seedH !== undefined) this.withSeed(geo, lm, seedH)
      const mesh = new THREE.Mesh(geo, mat)
      if (seedH !== undefined) mesh.receiveShadow = true
      g.add(mesh)
    }
    const contour = Array.from({ length: n }, (_, i) => new THREE.Vector2(poly[i * 2], poly[i * 2 + 1]))
    const faces = THREE.ShapeUtils.triangulateShape(contour, [])
    const roof = (mat: THREE.Material, y: number, k = 1, seedH?: number) => {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(contour.flatMap((p) => [p.x * k, y, p.y * k]), 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(contour.flatMap(() => [0, 1, 0]), 3))
      // 上から見て表になる向きにそろえる
      geo.setIndex(faces.flatMap(([a, b, c]) => {
        const p = contour[a], q = contour[b], r = contour[c]
        return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0 ? [a, c, b] : [a, b, c]
      }))
      if (seedH !== undefined) this.withSeed(geo, lm, seedH)
      const mesh = new THREE.Mesh(geo, mat)
      if (seedH !== undefined) mesh.receiveShadow = true
      g.add(mesh)
    }
    /** 高さ y0〜y1 の1棟（k は足元に対する倍率）。屋根面もシェーダーの屋上表現で描く */
    const block = (y0: number, y1: number, k: number) => {
      band(body, y0, y1, 0, k, y1)
      roof(body, y1, k, y1)
      // 笠木（屋上の縁の石の帯）
      band(this.stoneMat, y1, y1 + 0.95, 0.18, k)
    }
    // 地形の傾きで足元が浮かないよう、少し地面に埋める
    block(-1.5, H, 1)
    // 基壇（足元の石の帯。壁面より少しだけ外へ出す）
    band(this.darkStoneMat, -0.2, 1.15, 0.35)
    const towerH = lm.fit?.towerHeight
    const topY = towerH && towerH > H ? towerH : H
    if (towerH && towerH > H) block(H, towerH, 0.6)
    // 屋上設備（足元の内側に収まる位置だけ。高層部がある場合はその屋上）
    const kTop = topY > H ? 0.6 : 1
    const xs = contour.map((p) => p.x * kTop)
    const zs = contour.map((p) => p.y * kTop)
    const spanX = Math.max(...xs) - Math.min(...xs)
    const spanZ = Math.max(...zs) - Math.min(...zs)
    const insidePoly = (x: number, z: number) => {
      let inside = false
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = poly[i * 2] * kTop, zi = poly[i * 2 + 1] * kTop
        const xj = poly[j * 2] * kTop, zj = poly[j * 2 + 1] * kTop
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
      }
      return inside
    }
    this.rooftopEquip(g, lm, topY, insidePoly, spanX, spanZ)
    // 入口は一番長い辺の中央に
    const longest = [...edges].sort((a, b) => b.len - a.len)[0]
    if (longest && longest.len > 14) {
      this.entrance(g, (longest.ax + longest.bx) / 2, (longest.az + longest.bz) / 2, longest.nx, longest.nz, longest.len)
    }
    // 名前の看板（長い辺2つの上部）
    const signMat = this.signMaterial(lm)
    for (const e of [...edges].sort((a, b) => b.len - a.len).slice(0, 2)) {
      const signW = Math.min(e.len * 0.92, Math.max(24, lm.name.length * 5), (H - 1) * 512 / 80)
      if (signW < 4) continue
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(signW, signW * 80 / 512), signMat)
      sign.position.set((e.ax + e.bx) / 2 + e.nx * 0.35, H - signW * 40 / 512 - 1.2, (e.az + e.bz) / 2 + e.nz * 0.35)
      sign.rotation.y = Math.atan2(e.nx, e.nz)
      g.add(sign)
    }
  }

  /**
   * 名前の看板の絵。官公庁・文化施設・大学は石の銘板（明るい地に暗い文字）、
   * それ以外は暗い帯に白文字。以前は全件が真っ黒な帯で、壁面より目立っていた。
   */
  private signMaterial(lm: LandmarkLocal): THREE.MeshBasicMaterial {
    const name = lm.name
    const plaque = this.usageOf(lm) >= 6
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 80
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = plaque ? '#ddd6c6' : '#23272f'
    ctx.fillRect(0, 0, 512, 80)
    // 銘板の縁取り
    ctx.strokeStyle = plaque ? '#8a8172' : '#4a5058'
    ctx.lineWidth = 4
    ctx.strokeRect(3, 3, 506, 74)
    ctx.fillStyle = plaque ? '#33302a' : '#f2f4f6'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    let size = 44
    ctx.font = `bold ${size}px sans-serif`
    while (size > 16 && ctx.measureText(name).width > 470) {
      size -= 2
      ctx.font = `bold ${size}px sans-serif`
    }
    ctx.fillText(name, 256, 42)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    return new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })
  }

  /** 競技場: 楕円のすり鉢＋屋根リング＋フィールド */
  private buildStadium(lm: LandmarkLocal, g: THREE.Group): void {
    const H = lm.height ?? 35
    const [rx, rz] = lm.fit?.size ?? lm.hide ?? [110, 90]
    const wall = this.mat(lm.color ?? '#e8ecf2', { roughness: 0.8 }, 0.4)
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(1, 0.92, H, 40, 1, true), wall)
    bowl.scale.set(rx, 1, rz)
    bowl.position.y = H / 2
    g.add(bowl)
    const roof = new THREE.Mesh(new THREE.TorusGeometry(0.97, 0.045, 8, 48), wall)
    roof.scale.set(rx, rz, 1)
    roof.rotation.x = Math.PI / 2
    roof.position.y = H
    g.add(roof)
    const field = new THREE.Mesh(
      new THREE.CircleGeometry(0.78, 40),
      this.mat('#3f7a3a', { roughness: 1 }, 0.15),
    )
    field.scale.set(rx, rz, 1)
    field.rotation.x = -Math.PI / 2
    field.position.y = H * 0.35
    g.add(field)
    // 照明塔（4隅）
    const pole = this.mat('#8a929e', { roughness: 0.5, metalness: 0.5 }, 0.6)
    for (const [sx, sz] of [[-0.8, -0.8], [0.8, -0.8], [-0.8, 0.8], [0.8, 0.8]] as const) {
      this.box(g, pole, 2, H * 1.5, 2, sx * rx, H * 0.75, sz * rz)
      this.box(g, pole, 12, 4, 2, sx * rx, H * 1.5, sz * rz)
    }
  }

  /** 神社仏閣: 鳥居＋本殿（入母屋風の屋根） */
  private buildShrine(lm: LandmarkLocal, g: THREE.Group): void {
    const H = lm.height ?? 18
    const vermilion = this.mat(lm.color ?? '#c8402a', { roughness: 0.8 }, 0.35)
    const wall = this.mat('#f2eee2', { roughness: 0.95 }, 0.25)
    const roof = this.mat('#3c4148', { roughness: 0.8 }, 0.1)
    // 鳥居
    for (const sx of [-7, 7]) {
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.0, H * 0.85, 12), vermilion)
      pillar.position.set(sx, H * 0.425, 22)
      g.add(pillar)
    }
    this.box(g, vermilion, 21, 1.6, 1.6, 0, H * 0.88, 22)
    this.box(g, vermilion, 17, 1.2, 1.2, 0, H * 0.68, 22)
    this.box(g, vermilion, 1.2, H * 0.2, 1.2, 0, H * 0.78, 22)
    // 本殿
    this.box(g, wall, 26, H * 0.55, 20, 0, H * 0.275, 0)
    this.box(g, vermilion, 27, 1.5, 21, 0, H * 0.55, 0)
    const cap = new THREE.Mesh(new THREE.ConeGeometry(21, H * 0.45, 4), roof)
    cap.position.y = H * 0.55 + H * 0.225
    cap.rotation.y = Math.PI / 4
    cap.scale.z = 0.78
    g.add(cap)
    // 参道
    this.box(g, this.mat('#cfc8b8', { roughness: 1 }), 7, 0.3, 26, 0, 0.15, 18)
  }
}
