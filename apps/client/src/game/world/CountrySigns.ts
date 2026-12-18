/**
 * カントリーサイン（境界標識）の描画。
 *
 * 設置場所は countrySign.ts が行政界データ（boundaries.ts）から探す。
 * 板は実物の地名標識に合わせて青地に白文字・白い細枠で、
 *   - 区界・市界: 市区町村名だけの1段
 *   - 県境: 上段に都県名、下段に市区町村名の2段（県標識の下に市・区標識）
 * を進む向きの左側、歩道の上に立てる。橋・トンネルの中と交差点の中には
 * 立てず、境界の少し先で立てられる所を探す（橋で県境をまたぐ場合は
 * 橋を渡り切った先になることがある）。
 *
 * 板の絵は地名の組み合わせごとに1枚のアトラスへまとめ、
 * 1km 四方ごとに InstancedMesh 2つ（板・柱）で描く（RegSigns と同じ方式）。
 */
import * as THREE from 'three'
import { junctionsOf, roadsideBlock, sidewalkWidth, type Edge, type RoadNetwork } from '@shutoko/shared'
import { showTile } from './frontFilter.ts'
import type { BoundaryIndex } from './boundaries.ts'
import { COUNTRY_SIGN_OFFSET_M, findCountrySigns, type CountrySignSite } from './countrySign.ts'

const COLS = 8
const CELL_W = 320
const CELL_H = 224
const TILE = 1000
/** 板の大きさ（m）。2段のときは高くなる */
const PLATE_W = 1.9
const PLATE_H1 = 0.72
const PLATE_H2 = 1.3
/** 板の下端の高さ（路面から m） */
const PLATE_BOTTOM = 1.9
/** 境界から前後この範囲で立てられる所を探す（m） */
const SEARCH_M = 70

interface SignInst {
  key: string
  x: number
  y: number
  z: number
  yaw: number
  h: number
}

interface Tile {
  cx: number
  cz: number
  group: THREE.Group
}

export class CountrySigns {
  readonly root = new THREE.Group()
  /** 立てた標識の総数と、うち県境の数 */
  readonly total: number
  readonly prefectureTotal: number
  private tiles: Tile[] = []
  private keys = new Map<string, number>()
  private labels = new Map<string, { top: string; bottom: string }>()
  private glow = { value: 0.15 }
  private smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }

  constructor(
    private net: RoadNetwork,
    private boundaries: BoundaryIndex,
  ) {
    const sites = findCountrySigns(net.allEdges, boundaries)
    const signs: SignInst[] = []
    const poles: { x: number; y: number; z: number; h: number }[] = []
    let prefectureTotal = 0
    for (const site of sites) {
      const placed = this.place(site)
      if (!placed) continue
      const area = boundaries.areas[site.area]
      const top = site.prefectureBorder ? area.prefecture : area.municipality
      const bottom = site.prefectureBorder ? area.municipality : ''
      const key = `${top}|${bottom}`
      if (!this.keys.has(key)) {
        this.keys.set(key, this.keys.size)
        this.labels.set(key, { top, bottom })
      }
      const h = bottom ? PLATE_H2 : PLATE_H1
      signs.push({
        key,
        x: placed.x,
        // 板の面は2段分の高さで張り、1段は下寄りに描いて上を透明にする
        y: placed.y + PLATE_BOTTOM + PLATE_H2 / 2,
        z: placed.z,
        yaw: Math.atan2(-placed.dx, -placed.dz),
        h: PLATE_H2,
      })
      poles.push({
        x: placed.x + placed.dx * 0.07,
        y: placed.y,
        z: placed.z + placed.dz * 0.07,
        h: PLATE_BOTTOM + h,
      })
      if (site.prefectureBorder) prefectureTotal++
    }
    this.total = signs.length
    this.prefectureTotal = prefectureTotal

    const rows = Math.max(1, Math.ceil(this.keys.size / COLS))
    const material = new THREE.MeshStandardMaterial({
      map: this.drawAtlas(rows),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.55,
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
        if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.4);
        else totalEmissiveRadiance += diffuseColor.rgb * uGlow;`,
      )
    }
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.5, metalness: 0.6 })

    // 1km 四方ごとにまとめる
    const byTile = new Map<string, { signs: SignInst[]; poles: typeof poles }>()
    const tileOf = (x: number, z: number) => {
      const k = `${Math.floor(x / TILE)}_${Math.floor(z / TILE)}`
      let t = byTile.get(k)
      if (!t) byTile.set(k, (t = { signs: [], poles: [] }))
      return t
    }
    for (const s of signs) tileOf(s.x, s.z).signs.push(s)
    for (const p of poles) tileOf(p.x, p.z).poles.push(p)
    const plane = new THREE.PlaneGeometry(1, 1)
    const box = new THREE.BoxGeometry(1, 1, 1)
    box.translate(0, 0.5, 0)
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
          m.compose(p.set(s.x, s.y, s.z), q, sc.set(PLATE_W, s.h, 1))
          mesh.setMatrixAt(i, m)
          cells[i] = this.keys.get(s.key)!
        })
        geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 1))
        mesh.computeBoundingSphere()
        group.add(mesh)
      }
      if (t.poles.length) {
        const mesh = new THREE.InstancedMesh(box, poleMat, t.poles.length)
        t.poles.forEach((s, i) => {
          m.compose(p.set(s.x, s.y, s.z), q.identity(), sc.set(0.09, s.h, 0.09))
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
   * 境界の少し先、進む向きの左側（歩道の上）で立てられる所を探す。
   * 橋・トンネルの区間と交差点の中・車道の上・中央分離帯の中は避け、
   * 前方を優先して前後 SEARCH_M まで探す。無ければ立てない。
   */
  private place(site: CountrySignSite): { x: number; y: number; z: number; dx: number; dz: number } | null {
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
        const n = this.net.allEdges[id]
        if (!n || n.link || n.tunnel) continue
        if (n.kind !== 'trunk' && n.kind !== 'primary' && n.kind !== 'secondary') continue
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
        // 橋・トンネルの上には立てない
        if (hit.e.bridge || hit.e.tunnel) continue
        const walk = sidewalkWidth(hit.e)
        // 板の中心は車道の端から板半分ぶん外。歩道が狭い所でも車道にはみ出さない
        const lat = -(hit.e.width / 2 + Math.min(PLATE_W / 2, Math.max(0.55, walk - 0.35)))
        this.net.sample(hit.e, hit.s, lat, this.smp)
        if (J.contains(this.smp.x, this.smp.z)) continue
        if (roadsideBlock(this.net, this.smp.x, this.smp.z)) continue
        return { x: this.smp.x, y: this.smp.y, z: this.smp.z, dx: this.smp.dx, dz: this.smp.dz }
      }
    }
    return null
  }

  /** 板の絵（青地に白文字・白い細枠。2段は上段が都県名） */
  private drawAtlas(rows: number): THREE.CanvasTexture {
    const c = document.createElement('canvas')
    c.width = COLS * CELL_W
    c.height = rows * CELL_H
    const ctx = c.getContext('2d')!
    for (const [key, i] of this.keys) {
      const { top, bottom } = this.labels.get(key)!
      ctx.save()
      ctx.translate((i % COLS) * CELL_W, Math.floor(i / COLS) * CELL_H)
      // 板の外は透明（alphaTest で抜く）。1段はセルの下寄りに描く
      const plateH = bottom ? CELL_H : Math.round(CELL_H * (PLATE_H1 / PLATE_H2))
      const y0 = CELL_H - plateH
      ctx.fillStyle = '#1d4e9e'
      ctx.beginPath()
      ctx.roundRect(2, y0 + 2, CELL_W - 4, plateH - 4, 14)
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 5
      ctx.beginPath()
      ctx.roundRect(11, y0 + 11, CELL_W - 22, plateH - 22, 9)
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const drawLine = (text: string, cy: number, px: number) => {
        // 字間を空けて板いっぱいに（実物の地名標識らしく）
        let size = px
        ctx.font = `700 ${size}px "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif`
        const w = ctx.measureText(text).width
        const maxW = CELL_W - 56
        if (w > maxW) {
          size = Math.floor(size * (maxW / w))
          ctx.font = `700 ${size}px "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif`
        }
        const chars = [...text]
        if (chars.length <= 1) {
          ctx.fillText(text, CELL_W / 2, cy)
          return
        }
        const total = ctx.measureText(text).width
        const spacing = Math.min(26, Math.max(0, (maxW - total) / (chars.length - 1)))
        let x = CELL_W / 2 - (total + spacing * (chars.length - 1)) / 2
        for (const ch of chars) {
          const cw = ctx.measureText(ch).width
          ctx.fillText(ch, x + cw / 2, cy)
          x += cw + spacing
        }
      }
      if (bottom) {
        drawLine(top, y0 + plateH * 0.27, 84)
        ctx.fillRect(28, y0 + plateH * 0.5 - 2, CELL_W - 56, 4)
        drawLine(bottom, y0 + plateH * 0.75, 62)
      } else {
        drawLine(top, y0 + plateH / 2 + 2, 88)
      }
      ctx.restore()
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    return tex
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
