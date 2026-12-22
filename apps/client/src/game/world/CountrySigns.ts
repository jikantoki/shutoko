/**
 * カントリーサイン（境界標識）の描画。
 *
 * 設置場所は countrySign.ts が行政界データ（boundaries.ts）から探す。
 * 板と柱の形は実物の写真（新宿区、埼玉県／川口市）に合わせる:
 *   - 板は白地の横長板に青い縁取り。左に自治体の紋章、その右に
 *     地名（青文字）と小さい英字（Shinjuku City など）
 *   - 区界・市界は市区町村名の板1枚、一般道の県境は上段に都県名・下段に
 *     市区町村名の板を2枚、すき間を空けて重ねる。高速道路の県境は
 *     都県名だけの板1枚（市・区名は出さない）
 *   - 柱は進む向きの左側・歩道の縁に立て、横に張り出したアームから
 *     板を吊るして車道の上方（下端は路面から約4.35m、信号機と同程度の
 *     高さ）に出す。張り出しは固定値にせず、板の中心が左端車線の
 *     上方に来るよう道路幅・車線位置から決める。一般道は橋・トンネルの中と
 *     交差点の中（柱だけでなく板とアーム全体）には立てず、境界の
 *     少し先で立てられる所を探す（橋で県境をまたぐ場合は橋を渡り
 *     切った先になることがある）。高速道路は高架（橋）が大半なので
 *     路肩に立て、トンネルの中だけ避ける
 *
 * 板の絵は地名ごとに1枚のアトラスへまとめ、1km 四方ごとに
 * InstancedMesh（板・柱とアーム）で描く（RegSigns と同じ方式）。
 */
import * as THREE from 'three'
import { RoadNetwork, junctionsOf, roadsideBlock, sidewalkWidth, type Edge } from '@shutoko/shared'
import { showTile } from './frontFilter.ts'
import type { BoundaryIndex } from './boundaries.ts'
import {
  COUNTRY_SIGN_KINDS, COUNTRY_SIGN_OFFSET_M, countrySignNames, findCountrySigns,
  isExpresswayKind, type CountrySignSite,
} from './countrySign.ts'
import {
  COUNTRY_PLATE_BOTTOM, COUNTRY_PLATE_GAP, COUNTRY_PLATE_H,
  COUNTRY_PLATE_W, countrySignEmblemColor, countrySignEmblemKind, countrySignEnglish,
  countrySignPlateOverhang,
} from './countrySignLabel.ts'

const COLS = 8
/** アトラスの1セル = 板1枚（幅2.3m × 高さ0.68m の比率） */
const CELL_W = 512
const CELL_H = 152
const TILE = 1000
/** アームの高さ（路面から m。板の上端より少し上） */
const ARM_Y = COUNTRY_PLATE_BOTTOM + COUNTRY_PLATE_H * 2 + COUNTRY_PLATE_GAP + 0.22
/** 境界から前後この範囲で立てられる所を探す（m） */
const SEARCH_M = 70

interface SignInst {
  key: string
  x: number
  y: number
  z: number
  yaw: number
}

interface BarInst {
  x: number
  y: number
  z: number
  yaw: number
  sx: number
  sy: number
  sz: number
}

interface Tile {
  cx: number
  cz: number
  group: THREE.Group
}

export class CountrySigns {
  readonly root = new THREE.Group()
  /** 立てた標識の総数と、うち県境・高速道路の数 */
  readonly total: number
  readonly prefectureTotal: number
  readonly expresswayTotal: number
  private tiles: Tile[] = []
  private keys = new Map<string, number>()
  private glow = { value: 0.15 }
  private smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }

  constructor(
    private net: RoadNetwork,
    private boundaries: BoundaryIndex,
  ) {
    const sites = findCountrySigns(net.allEdges, boundaries)
    const signs: SignInst[] = []
    const bars: BarInst[] = []
    let prefectureTotal = 0
    let expresswayTotal = 0
    let siteTotal = 0
    for (const site of sites) {
      const placed = this.place(site)
      if (!placed) continue
      const area = boundaries.areas[site.area]
      // 一般道の県境は都県名＋市区町村名の2枚、区界・市界と高速の県境は1枚
      const names = countrySignNames(site, area)
      const yaw = Math.atan2(-placed.dx, -placed.dz)
      // 柱から車道側（進む向きの右）へ張り出す向き
      const rx = -placed.dz, rz = placed.dx
      const cx = placed.x + rx * placed.overhang
      const cz = placed.z + rz * placed.overhang
      names.forEach((name, i) => {
        if (!this.keys.has(name)) this.keys.set(name, this.keys.size)
        // 2枚のときは names[0]（都県名）が上、1枚のときは下の位置
        const row = names.length === 2 ? 1 - i : 0
        signs.push({
          key: name,
          x: cx,
          y: placed.y + COUNTRY_PLATE_BOTTOM + COUNTRY_PLATE_H / 2 +
            row * (COUNTRY_PLATE_H + COUNTRY_PLATE_GAP),
          z: cz,
          yaw,
        })
      })
      // 柱（歩道の縁）・アーム（車道上方へ張り出す）・吊り金具2本
      const armLen = placed.overhang + COUNTRY_PLATE_W / 2 + 0.1
      bars.push({ x: placed.x, y: placed.y + ARM_Y / 2, z: placed.z, yaw, sx: 0.16, sy: ARM_Y, sz: 0.16 })
      bars.push({
        x: placed.x + rx * (armLen / 2 - 0.08), y: placed.y + ARM_Y, z: placed.z + rz * (armLen / 2 - 0.08),
        yaw, sx: armLen, sy: 0.11, sz: 0.11,
      })
      const topY = placed.y + COUNTRY_PLATE_BOTTOM +
        (names.length === 2 ? COUNTRY_PLATE_H * 2 + COUNTRY_PLATE_GAP : COUNTRY_PLATE_H)
      for (const off of [-COUNTRY_PLATE_W / 2 + 0.35, COUNTRY_PLATE_W / 2 - 0.35]) {
        bars.push({
          x: cx + rx * off, y: (placed.y + ARM_Y + topY) / 2, z: cz + rz * off,
          yaw, sx: 0.05, sy: placed.y + ARM_Y - topY, sz: 0.05,
        })
      }
      siteTotal++
      if (site.prefectureBorder) prefectureTotal++
      if (site.prefectureOnly) expresswayTotal++
    }
    this.total = siteTotal
    this.prefectureTotal = prefectureTotal
    this.expresswayTotal = expresswayTotal

    const rows = Math.max(1, Math.ceil(this.keys.size / COLS))
    const material = new THREE.MeshStandardMaterial({
      map: this.drawAtlas(rows),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.5,
    })
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uGlow = this.glow
      shader.vertexShader = 'attribute float aCell;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        float sc = mod(aCell, ${COLS}.0);
        float sr = floor(aCell / ${COLS}.0);
        vMapUv = vec2((sc + uv.x) / ${COLS}.0, 1.0 - (sr + 1.0 - uv.y) / ${rows}.0);`,
      )
      shader.fragmentShader = 'uniform float uGlow;\n' + shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // 裏は灰色の板。表は夜に少し光って見える（反射材）
        if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.42);
        else totalEmissiveRadiance += diffuseColor.rgb * uGlow;`,
      )
    }
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x8f959c, roughness: 0.45, metalness: 0.65 })

    // 1km 四方ごとにまとめる
    const byTile = new Map<string, { signs: SignInst[]; bars: BarInst[] }>()
    const tileOf = (x: number, z: number) => {
      const k = `${Math.floor(x / TILE)}_${Math.floor(z / TILE)}`
      let t = byTile.get(k)
      if (!t) byTile.set(k, (t = { signs: [], bars: [] }))
      return t
    }
    for (const s of signs) tileOf(s.x, s.z).signs.push(s)
    for (const b of bars) tileOf(b.x, b.z).bars.push(b)
    const plane = new THREE.PlaneGeometry(1, 1)
    const box = new THREE.BoxGeometry(1, 1, 1)
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    for (const [k, t] of byTile) {
      const [tx, tz] = k.split('_').map(Number)
      const group = new THREE.Group()
      if (t.signs.length) {
        const geo = plane.clone()
        const cells = new Float32Array(t.signs.length)
        const mesh = new THREE.InstancedMesh(geo, material, t.signs.length)
        t.signs.forEach((s, i) => {
          eul.set(0, s.yaw, 0)
          q.setFromEuler(eul)
          m.compose(p.set(s.x, s.y, s.z), q, sc.set(COUNTRY_PLATE_W, COUNTRY_PLATE_H, 1))
          mesh.setMatrixAt(i, m)
          cells[i] = this.keys.get(s.key)!
        })
        geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 1))
        mesh.computeBoundingSphere()
        group.add(mesh)
      }
      if (t.bars.length) {
        const mesh = new THREE.InstancedMesh(box, poleMat, t.bars.length)
        t.bars.forEach((b, i) => {
          eul.set(0, b.yaw, 0)
          q.setFromEuler(eul)
          m.compose(p.set(b.x, b.y, b.z), q, sc.set(b.sx, b.sy, b.sz))
          mesh.setMatrixAt(i, m)
        })
        mesh.computeBoundingSphere()
        mesh.castShadow = true
        group.add(mesh)
      }
      this.root.add(group)
      this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group })
    }
  }

  /**
   * 境界の少し先、進む向きの左側・歩道の縁で柱を立てられる所を探す。
   * 板はアームで車道上方へ張り出すので、柱は縁石から少し入った所に置く。
   * 張り出しは固定値にせず、板の中心が左端車線の上方に来るよう
   * 道路幅・車線位置から決める（固定だと板が歩道上にかかる）。
   * 橋・トンネルの区間と交差点の中・車道の上・中央分離帯の中は避け、
   * 交差点判定は柱だけでなく板とアーム全体（板の両端まで）で行う。
   * 前方を優先して前後 SEARCH_M まで探す。無ければ立てない。
   */
  private place(
    site: CountrySignSite,
  ): { x: number; y: number; z: number; dx: number; dz: number; overhang: number } | null {
    const start = site.edge as Edge
    if (start.tunnel) return null
    const J = junctionsOf(this.net)
    // 境界から先へ、同じ道路の続きをたどる（橋でまたぐ場合は渡った先に立てる）
    const chain: { e: Edge; from: number }[] = [{ e: start, from: site.s }]
    let rest = SEARCH_M + COUNTRY_SIGN_OFFSET_M - (start.length - site.s)
    let cur = start
    while (rest > 0) {
      let best: Edge | null = null
      let bestScore = -Infinity
      for (const id of cur.next) {
        const n = this.net.allEdgeById(id)
        if (!n || n.link || n.tunnel) continue
        if (!(COUNTRY_SIGN_KINDS as readonly string[]).includes(n.kind)) continue
        // 高速から一般道（出口の先）へ、一般道から高速へは延ばさない
        if (isExpresswayKind(n.kind) !== isExpresswayKind(cur.kind)) continue
        this.net.sample(cur, cur.length, 0, this.smp)
        const fx = this.smp.dx, fz = this.smp.dz
        this.net.sample(n, Math.min(10, n.length), 0, this.smp)
        const cos = fx * this.smp.dx + fz * this.smp.dz
        if (cos < 0.7) continue
        const score = cos + (n.kind === cur.kind ? 0.2 : 0) +
          (n.ref && n.ref === cur.ref ? 0.3 : 0) + (n.name && n.name === cur.name ? 0.2 : 0)
        if (score > bestScore) {
          bestScore = score
          best = n
        }
      }
      if (!best) break
      chain.push({ e: best, from: 0 })
      rest -= best.length
      cur = best
    }
    // 境界からの距離 d の位置（エッジとその中の距離）を返す
    const at = (d: number): { e: Edge; s: number } | null => {
      let remain = d
      for (const seg of chain) {
        const avail = seg.e.length - seg.from
        if (remain <= avail) return { e: seg.e, s: seg.from + remain }
        remain -= avail
      }
      return null
    }
    for (let d = 0; d <= SEARCH_M; d += 2.5) {
      // 境界の少し先を第一候補に、前方→後方の順で探す
      const cands = d === 0
        ? [COUNTRY_SIGN_OFFSET_M]
        : [COUNTRY_SIGN_OFFSET_M + d, COUNTRY_SIGN_OFFSET_M - d]
      for (const dist of cands) {
        if (dist < -20) continue
        const hit = dist >= 0 ? at(dist) : { e: start, s: site.s + dist }
        if (!hit || hit.s < 2 || hit.s > hit.e.length - 2) continue
        const expressway = isExpresswayKind(hit.e.kind)
        // 一般道は橋・トンネルの上には立てない。高速は高架が大半なので
        // 路肩に立ててよく、トンネルの中だけ避ける
        if (hit.e.tunnel || (!expressway && hit.e.bridge)) continue
        const walk = sidewalkWidth(hit.e)
        // 柱は縁石から歩道へ少し入った所（実物は歩道の縁）。
        // 歩道が広い所でも車道から離れすぎないよう上限を付ける
        const poleLat = -(hit.e.width / 2 + Math.min(1.1, Math.max(0.55, walk - 0.5)))
        // 板の中心は左端車線の上方（信号機の灯器と同じ考え方）。
        // 張り出しを固定値にすると、柱が歩道側へ入っている分だけ
        // 板が歩道上にかかってしまう
        const overhang = countrySignPlateOverhang(poleLat, RoadNetwork.laneOffset(hit.e, 0))
        const plateLat = poleLat + overhang
        this.net.sample(hit.e, hit.s, poleLat, this.smp)
        const px = this.smp.x, py = this.smp.y, pz = this.smp.z
        const dx = this.smp.dx, dz = this.smp.dz
        // 高速は高架の下の一般道・交差点と平面で重なっても問題ないので見ない
        if (!expressway && roadsideBlock(this.net, px, pz)) continue
        // 交差点の中には柱だけでなく板とアーム全体が入らないようにする
        // （板は車道上方に出るので、柱だけ見ると板が交差点内にかかる）
        let inJunction = false
        for (const lat of expressway ? [] : [poleLat, plateLat - COUNTRY_PLATE_W / 2, plateLat, plateLat + COUNTRY_PLATE_W / 2]) {
          this.net.sample(hit.e, hit.s, lat, this.smp)
          if (J.contains(this.smp.x, this.smp.z)) {
            inJunction = true
            break
          }
        }
        if (inJunction) continue
        return { x: px, y: py, z: pz, dx, dz, overhang }
      }
    }
    return null
  }

  /**
   * 板の絵（白地に青い縁取り、左に紋章、右に地名と英字）。
   * 実物の比率に合わせ、紋章は板の高さの6割ほど、地名は大きく、
   * 英字は地名の下に小さく入れる。
   */
  private drawAtlas(rows: number): THREE.CanvasTexture {
    const c = document.createElement('canvas')
    c.width = COLS * CELL_W
    c.height = rows * CELL_H
    const ctx = c.getContext('2d')!
    for (const [name, i] of this.keys) {
      ctx.save()
      ctx.translate((i % COLS) * CELL_W, Math.floor(i / COLS) * CELL_H)
      // 板の外は透明（alphaTest で抜く）。白地に青い縁取り（二重線）
      ctx.fillStyle = '#f4f6f8'
      ctx.beginPath()
      ctx.roundRect(3, 3, CELL_W - 6, CELL_H - 6, 10)
      ctx.fill()
      ctx.strokeStyle = '#1d4e9e'
      ctx.lineWidth = 7
      ctx.beginPath()
      ctx.roundRect(8, 8, CELL_W - 16, CELL_H - 16, 8)
      ctx.stroke()
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.roundRect(17, 17, CELL_W - 34, CELL_H - 34, 5)
      ctx.stroke()
      // 左の紋章
      this.drawEmblem(ctx, name, 78, CELL_H / 2, 44)
      // 地名（青文字、字間を空けて）と、その下の英字
      const textX = 140
      const maxW = CELL_W - textX - 28
      ctx.fillStyle = '#1d4e9e'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      let size = 74
      const setFont = (px: number) => {
        ctx.font = `700 ${px}px "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif`
      }
      setFont(size)
      const chars = [...name]
      const spacingFor = (px: number) => {
        setFont(px)
        const total = ctx.measureText(name).width
        return chars.length > 1
          ? Math.min(30, Math.max(0, (maxW - total) / (chars.length - 1)))
          : 0
      }
      while (size > 30 && ctx.measureText(name).width + spacingFor(size) * (chars.length - 1) > maxW) {
        size -= 4
        setFont(size)
      }
      const spacing = spacingFor(size)
      let x = textX
      for (const ch of chars) {
        const cw = ctx.measureText(ch).width
        ctx.fillText(ch, x, CELL_H / 2 - 24)
        x += cw + spacing
      }
      // 英字（地名の下、小さく）
      const en = countrySignEnglish(name)
      let enSize = 32
      const setEn = (px: number) => {
        ctx.font = `600 ${px}px "Helvetica Neue", Arial, sans-serif`
      }
      setEn(enSize)
      while (enSize > 16 && ctx.measureText(en).width > maxW) {
        enSize -= 2
        setEn(enSize)
      }
      ctx.fillText(en, textX + 2, CELL_H / 2 + 36)
      ctx.restore()
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    return tex
  }

  /**
   * 紋章風の図案を描く。実物の紋章画像は持っていないので、
   * 自治体ごとに決まる幾何学模様（花弁・輪・菱・弧）を
   * 実物に寄せた色で描く。
   */
  private drawEmblem(
    ctx: CanvasRenderingContext2D, name: string, cx: number, cy: number, r: number,
  ): void {
    ctx.save()
    ctx.strokeStyle = countrySignEmblemColor(name)
    ctx.fillStyle = countrySignEmblemColor(name)
    ctx.lineWidth = 7
    const kind = countrySignEmblemKind(name)
    if (kind === 0) {
      // 花弁の輪（新宿区の紋章のような放射状）
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2
        ctx.beginPath()
        ctx.ellipse(
          cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55,
          r * 0.34, r * 0.2, a, 0, Math.PI * 2,
        )
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.22, 0, Math.PI * 2)
      ctx.fill()
    } else if (kind === 1) {
      // 二重の輪と中心の点
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2)
      ctx.stroke()
      ctx.lineWidth = 5
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.55, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.2, 0, Math.PI * 2)
      ctx.fill()
    } else if (kind === 2) {
      // 菱の重なり
      for (const s of [0.9, 0.58]) {
        ctx.beginPath()
        ctx.moveTo(cx, cy - r * s)
        ctx.lineTo(cx + r * s, cy)
        ctx.lineTo(cx, cy + r * s)
        ctx.lineTo(cx - r * s, cy)
        ctx.closePath()
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.16, 0, Math.PI * 2)
      ctx.fill()
    } else {
      // 弧の組み合わせ（勾玉風に回る3つの弧）
      for (let i = 0; i < 3; i++) {
        const a0 = (i / 3) * Math.PI * 2
        ctx.beginPath()
        ctx.arc(cx, cy, r * 0.72, a0, a0 + Math.PI * 1.15)
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(
          cx + Math.cos(a0 + Math.PI * 1.15) * r * 0.72,
          cy + Math.sin(a0 + Math.PI * 1.15) * r * 0.72,
          r * 0.17, 0, Math.PI * 2,
        )
        ctx.fill()
      }
    }
    ctx.restore()
  }

  /** 近くのタイルだけ表示する */
  update(x: number, z: number, radius: number): void {
    const r = radius + TILE * 0.71
    for (const t of this.tiles) showTile(this.root, t.group, Math.hypot(t.cx - x, t.cz - z) < r)
  }

  setNight(night: number): void {
    this.glow.value = 0.12 + 0.5 * night
  }
}
