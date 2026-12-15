/**
 * ランドマークの型別生成器。登録簿（landmarkRegistry.ts）に1行足すだけで
 * 新しいランドマークを追加できる。形は手続き生成で、PLATEAU の実形状と
 * 二重にならないよう、隠す範囲（登録簿の insideLandmarkHide）の建物は buildingGeometry.ts が
 * 描かない。置く場所・向き・足元の形は landmarkFit.ts（道路にはみ出さないよう合わせた結果）に従う。夜間照明は setNight で emissive を上げる。
 */
import * as THREE from 'three'
import { LANDMARKS_LOCAL, type LandmarkLocal } from './landmarkRegistry.ts'
import type { Terrain } from './Terrain.ts'
import { inFront, type FrontDir } from './frontFilter.ts'

export class Landmarks {
  readonly group = new THREE.Group()
  private nightMats: { mat: THREE.MeshStandardMaterial; base: number; night: number }[] = []
  private items: { g: THREE.Group; x: number; z: number }[] = []

  constructor(terrain: Terrain | null) {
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
      this.items.push({ g, x: lm.x, z: lm.z })
    }
  }

  /** 距離と前方判定で表示を切り替える（全件の視錐台判定を毎フレームやらないため） */
  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    for (const it of this.items) {
      const d = Math.hypot(it.x - x, it.z - z)
      it.g.visible = d < radius && inFront(it.x, it.z, x, z, front, 450)
    }
  }

  /** 夜の度合い（0〜1）でライトアップを強める */
  setNight(night: number): void {
    for (const { mat, base, night: gain } of this.nightMats) {
      mat.emissiveIntensity = base + gain * night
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
    const roof = this.mat('#6a7a72', { roughness: 0.8 }, 0.1)
    // 本館（東西に長い。正面は東向き）
    this.box(g, stone, 60, 24, 210, 0, 12, 0)
    this.box(g, roof, 54, 5, 200, 0, 26.5, 0)
    // 両翼の小塔
    for (const z of [-88, 88]) {
      this.box(g, stone, 34, 34, 34, 0, 17, z)
      const cap = new THREE.Mesh(new THREE.ConeGeometry(24, 14, 4), roof)
      cap.position.set(0, 41, z)
      cap.rotation.y = Math.PI / 4
      g.add(cap)
    }
    // 中央塔（ピラミッド屋根）
    this.box(g, stone, 36, 44, 36, 0, 22, 0)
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

  /** 東京都庁: 格子状ファサードの双子塔 */
  private buildTwinTower(lm: LandmarkLocal, g: THREE.Group): void {
    const H = lm.height ?? 243
    const facade = this.mat(lm.color ?? '#b9b4a8', { roughness: 0.85 }, 0.35)
    const dark = this.mat('#4a4f58', { roughness: 0.7 }, 0.2)
    // 低層部
    this.box(g, facade, 110, 30, 90, 0, 15, 0)
    for (const sx of [-26, 26]) {
      // 塔身（上にいくほど細くなる段付き）
      const tiers: [number, number, number][] = [
        [44, 120, 40],
        [38, 70, 34],
        [30, 53, 28],
      ]
      let y = 30
      for (const [w, h, d] of tiers) {
        this.box(g, facade, w, h, d, sx, y + h / 2, 0)
        // 格子の横ライン
        for (let ly = y + 10; ly < y + h; ly += 12) {
          this.box(g, dark, w + 0.4, 1.2, d + 0.4, sx, ly, 0)
        }
        y += h
      }
      // 頂部の斜めカット風の冠
      const cap = this.box(g, facade, 24, 10, 22, sx, Math.min(y + 5, H - 4), 0)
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
  /** 汎用ランドマーク: 本体＋屋上帯＋名前の看板（駅舎・ビル・美術館・大学等） */
  private buildGeneric(lm: LandmarkLocal, g: THREE.Group): void {
    if (lm.fit?.poly) {
      this.buildFootprint(lm, g, lm.fit.poly)
      return
    }
    const H = lm.height ?? 40
    const [w, d] = lm.fit?.size ?? [(lm.hide?.[0] ?? 45) * 1.15, (lm.hide?.[1] ?? 40) * 1.15]
    const body = this.mat(lm.color ?? '#b8bcc2', { roughness: 0.85 }, 0.3)
    const dark = this.mat('#454b54', { roughness: 0.7 }, 0.2)
    this.box(g, body, w, H, d, 0, H / 2, 0)
    // 窓の横ライン（高さに応じて）
    for (let y = 9; y < H - 4; y += 9) this.box(g, dark, w + 0.4, 1.4, d + 0.4, 0, y, 0)
    // 屋上帯
    this.box(g, dark, w * 0.7, Math.max(3, H * 0.06), d * 0.7, 0, H + Math.max(1.5, H * 0.03), 0)
    // 名前の看板（前後）
    const signMat = this.signMaterial(lm.name)
    const signW = Math.min(w * 0.92, Math.max(24, lm.name.length * 5))
    for (const side of [1, -1]) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(signW, signW * 80 / 512), signMat)
      sign.position.set(0, H - signW * 40 / 512 - 1, side * (d / 2 + 0.3))
      if (side < 0) sign.rotation.y = Math.PI
      g.add(sign)
    }
  }

  /** 実際の足元の形（x, z の並び）を立ち上げた本体＋窓の横ライン＋屋上帯＋名前の看板（長い辺2つ） */
  private buildFootprint(lm: LandmarkLocal, g: THREE.Group, poly: number[]): void {
    const H = lm.height ?? 40
    const body = this.mat(lm.color ?? '#b8bcc2', { roughness: 0.85 }, 0.3)
    const dark = this.mat('#454b54', { roughness: 0.7 }, 0.2)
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
    /** 足元の縁に沿った帯（out だけ外へ出す） */
    const band = (mat: THREE.Material, y0: number, y1: number, out: number, k = 1) => {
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
      g.add(new THREE.Mesh(geo, mat))
    }
    const contour = Array.from({ length: n }, (_, i) => new THREE.Vector2(poly[i * 2], poly[i * 2 + 1]))
    const faces = THREE.ShapeUtils.triangulateShape(contour, [])
    const roof = (mat: THREE.Material, y: number, k = 1) => {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(contour.flatMap((p) => [p.x * k, y, p.y * k]), 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(contour.flatMap(() => [0, 1, 0]), 3))
      // 上から見て表になる向きにそろえる
      geo.setIndex(faces.flatMap(([a, b, c]) => {
        const p = contour[a], q = contour[b], r = contour[c]
        return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0 ? [a, c, b] : [a, b, c]
      }))
      g.add(new THREE.Mesh(geo, mat))
    }
    /** 高さ y0〜y1 の1棟（k は足元に対する倍率） */
    const block = (y0: number, y1: number, k: number) => {
      band(body, y0, y1, 0, k)
      for (let y = y0 + 9; y < y1 - 4; y += 9) band(dark, y - 0.7, y + 0.7, 0.2, k)
      const top = Math.max(3, (y1 - y0) * 0.06)
      roof(body, y1, k)
      band(dark, y1, y1 + top, 0, k * 0.7)
      roof(dark, y1 + top, k * 0.7)
    }
    // 地形の傾きで足元が浮かないよう、少し地面に埋める
    block(-1.5, H, 1)
    const towerH = lm.fit?.towerHeight
    if (towerH && towerH > H) block(H, towerH, 0.6)
    // 名前の看板（長い辺2つの上部）
    const signMat = this.signMaterial(lm.name)
    for (const e of [...edges].sort((a, b) => b.len - a.len).slice(0, 2)) {
      const signW = Math.min(e.len * 0.92, Math.max(24, lm.name.length * 5), (H - 1) * 512 / 80)
      if (signW < 4) continue
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(signW, signW * 80 / 512), signMat)
      sign.position.set((e.ax + e.bx) / 2 + e.nx * 0.35, H - signW * 40 / 512 - 0.5, (e.az + e.bz) / 2 + e.nz * 0.35)
      sign.rotation.y = Math.atan2(e.nx, e.nz)
      g.add(sign)
    }
  }

  /** 名前の看板の絵 */
  private signMaterial(name: string): THREE.MeshBasicMaterial {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 80
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#20242c'
    ctx.fillRect(0, 0, 512, 80)
    ctx.fillStyle = '#f2f4f6'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    let size = 44
    ctx.font = `bold ${size}px sans-serif`
    while (size > 16 && ctx.measureText(name).width > 480) {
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
