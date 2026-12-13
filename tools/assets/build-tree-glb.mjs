// 街路樹の GLB（apps/client/public/assets/models/tree/street-trees.glb）を作る。
//
// 入力: Free Game 3D Assets（CC0）の樹木キット。`npm run assets:trees` が
//       work/assets/freegame3d/ にダウンロードしてからこのスクリプトを呼ぶ。
// 出力: 7樹種 × LOD0〜2 × 樹皮/葉 のメッシュを1ファイルにまとめた GLB。
//   - ノード名は `<樹種>_Bark` / `<樹種>_Leaf`（LOD1・LOD2 は末尾に _LOD1 / _LOD2）
//   - マテリアルは全樹種共通の2つだけ（bark・leaf）。ゲーム側（Props.ts の TreeBatch）が
//     BatchedMesh 2つで全部の木を描けるようにするため（描画命令は木全体で2回＋影2回）
//   - 葉: 各樹種の葉の部分だけを切り出して 2048×1024 の1枚のアトラスに並べ、UV を付け替える
//   - 樹皮: 1種類の樹皮テクスチャ（タイル）を共有し、樹種ごとの色の違いは頂点色で付ける
//   - LOD: 元モデルに LOD が無い樹種は、葉カードを間引いて大きくした LOD1（約4割）・
//     LOD2（約1割、枝なし）を作る。元モデルに LOD がある樹種（ハナミズキ）はそれを使う
//   - 葉の法線は樹冠の中心から外向きに寄せる（カードの裏表で明暗が割れて黒く見えるのを防ぐ。
//     ゲーム側は葉の裏面でも法線を反転しない。assets/loader.ts の tuneFoliageMaterial）
//   - テクスチャは WebP（EXT_texture_webp）
//
// 使い方: node tools/assets/build-tree-glb.mjs <キットのフォルダ> <出力GLB>
// 依存: tools/assets/package.json（npm --prefix tools/assets install で入る）
import { NodeIO, Document } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions'
import sharp from 'sharp'
import fs from 'node:fs'
import path from 'node:path'

const [, , kitDir, outPath] = process.argv
if (!kitDir || !outPath) {
  console.error('使い方: node tools/assets/build-tree-glb.mjs <キットのフォルダ> <出力GLB>')
  process.exit(2)
}
const kit = (name) => path.join(kitDir, name, `${name}.glb`)

/**
 * 樹種の対応（ゲームの TREE_SPECIES の順。Trees.ts）。
 * prefix = キット内のノード名の頭。leafFrom/uvShift = 葉を別キットの葉に差し替える
 * （サクラは花の葉しか無いため、ブナの葉で葉桜にする）。hue = 葉の色相回転（度）。
 */
const SPECIES = [
  { name: 'keyaki', src: 'nature-tree-broadleaf-kit', prefix: 'TLI' },
  { name: 'icho', src: 'nature-tree-seasonal-kit', prefix: 'TGI', hue: 52, sat: 0.58, bri: 0.74 },
  { name: 'sakura', src: 'nature-tree-cherry-kit', prefix: 'CSY', branchKeep0: 0.6, branchKeep1: 0.12, leafFrom: 'nature-tree-broadleaf-kit', uvShift: 0.25 },
  { name: 'kusunoki', src: 'nature-tree-mediterranean-broadleaf-kit', prefix: 'THO' },
  { name: 'platanus', src: 'nature-tree-broadleaf-kit', prefix: 'TBE' },
  { name: 'matsu', src: 'nature-tree-japan-conifer-kit', prefix: 'JKR' },
  { name: 'hanamizuki', src: 'town-street-tree-kit', prefix: 'TDW', leafScale: 0.6 },
]
/** 共有する樹皮（この樹種の樹皮テクスチャをタイルで使う） */
const SHARED_BARK = 'keyaki'
const LEAF_ATLAS = [2048, 1024]
/** 葉の切り出しの解像度: 元のアトラス幅をこのピクセル数に縮めた密度で切る */
const LEAF_DENSITY = 1024
const BARK_SIZE = 512
const BARK_AUX = 256

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
const docs = new Map()
async function readKit(name) {
  if (!docs.has(name)) docs.set(name, await io.read(kit(name)))
  return docs.get(name)
}

function hash(i, s) { let x = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(s, 0xc2b2ae35); x ^= x >>> 13; x = Math.imul(x, 0x27d4eb2f); x ^= x >>> 16; return (x >>> 0) / 4294967296 }
const xf = (m, x, y, z) => [m[0]*x+m[4]*y+m[8]*z+m[12], m[1]*x+m[5]*y+m[9]*z+m[13], m[2]*x+m[6]*y+m[10]*z+m[14]]
const xn = (m, x, y, z) => { const v = [m[0]*x+m[4]*y+m[8]*z, m[1]*x+m[5]*y+m[9]*z, m[2]*x+m[6]*y+m[10]*z]; const l = Math.hypot(...v) || 1; return v.map((a) => a / l) }

/** 連結成分（葉カード1枚・枝1本）ごとに分ける */
function components(g) {
  const nV = g.pos.length / 3, par = new Int32Array(nV).map((_, i) => i)
  const f = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a] } return a }
  for (let i = 0; i < g.idx.length; i += 3) { const a = f(g.idx[i]); par[f(g.idx[i+1])] = a; par[f(g.idx[i+2])] = f(a) }
  const map = new Map()
  for (let t = 0; t < g.idx.length; t += 3) { const r = f(g.idx[t]); let c = map.get(r); if (!c) map.set(r, c = { tris: [], verts: new Set() }); c.tris.push(t); for (let k = 0; k < 3; k++) c.verts.add(g.idx[t+k]) }
  return [...map.values()]
}
/** 間引き: keep の割合だけ残し（枝は大きい順、葉は決定的乱数）、残したカードを中心まわりに grow 倍 */
function thin(g, keep, grow, seed, bySize = false) {
  const comps = components(g)
  let kept
  if (bySize) {
    const sz = comps.map((c) => { const mn = [1e9,1e9,1e9], mx = [-1e9,-1e9,-1e9]; for (const v of c.verts) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], g.pos[v*3+k]); mx[k] = Math.max(mx[k], g.pos[v*3+k]) } return Math.hypot(mx[0]-mn[0], mx[1]-mn[1], mx[2]-mn[2]) })
    kept = comps.map((_, i) => i).sort((a, b) => sz[b] - sz[a]).slice(0, Math.max(1, Math.round(comps.length * keep))).map((i) => comps[i])
  } else kept = comps.filter((_, i) => hash(i, seed) < keep)
  const out = { pos: [], nrm: [], uv: [], idx: [] }
  for (const c of kept) {
    const vs = [...c.verts], remap = new Map()
    let cx = 0, cy = 0, cz = 0
    for (const v of vs) { cx += g.pos[v*3]; cy += g.pos[v*3+1]; cz += g.pos[v*3+2] }
    cx /= vs.length; cy /= vs.length; cz /= vs.length
    for (const v of vs) {
      remap.set(v, out.pos.length / 3)
      out.pos.push(cx + (g.pos[v*3]-cx)*grow, cy + (g.pos[v*3+1]-cy)*grow, cz + (g.pos[v*3+2]-cz)*grow)
      out.nrm.push(g.nrm[v*3], g.nrm[v*3+1], g.nrm[v*3+2]); out.uv.push(g.uv[v*2], g.uv[v*2+1])
    }
    for (const t of c.tris) for (let k = 0; k < 3; k++) out.idx.push(remap.get(g.idx[t+k]))
  }
  return out
}
const concat = (gs) => { const o = { pos: [], nrm: [], uv: [], idx: [] }; for (const g of gs) { const b = o.pos.length / 3; o.pos.push(...g.pos); o.nrm.push(...g.nrm); o.uv.push(...g.uv); for (const i of g.idx) o.idx.push(i + b) } return o }

/** 1樹種を読む: lod -> { bark, leaf } のジオメトリと、元のマテリアル */
async function loadSpecies(sp) {
  const doc = await readKit(sp.src)
  const raw = {} // lod -> comp -> geo
  let barkMat = null, leafMat = null
  for (const n of doc.getRoot().listNodes()) {
    const name = n.getName()
    if (!name.startsWith(sp.prefix + '_') || !n.getMesh()) continue
    const lm = name.match(/_LOD(\d)$/), lod = lm ? Number(lm[1]) : 0
    const comp = name.slice(sp.prefix.length + 1).replace(/_LOD\d$/, '')
    const m = n.getWorldMatrix()
    for (const p of n.getMesh().listPrimitives()) {
      const mat = p.getMaterial()
      if (mat.getAlphaMode() === 'MASK') leafMat ||= mat; else barkMat ||= mat
      const P = p.getAttribute('POSITION').getArray(), N = p.getAttribute('NORMAL').getArray()
      const g = { pos: [], nrm: [], uv: Array.from(p.getAttribute('TEXCOORD_0').getArray()), idx: Array.from(p.getIndices().getArray()) }
      for (let i = 0; i < P.length; i += 3) { g.pos.push(...xf(m, P[i], P[i+1], P[i+2])); g.nrm.push(...xn(m, N[i], N[i+1], N[i+2])) }
      ;((raw[lod] ||= {})[comp] ||= []).push(g)
    }
  }
  const lods = {}
  for (const l in raw) lods[l] = Object.fromEntries(Object.entries(raw[l]).map(([k, v]) => [k, concat(v)]))
  // 足元（幹の底面中心）を原点へ
  const tr = lods[0].Trunk
  let ty = Infinity; for (let i = 1; i < tr.pos.length; i += 3) ty = Math.min(ty, tr.pos[i])
  let mnx = 1e9, mxx = -1e9, mnz = 1e9, mxz = -1e9
  for (let i = 0; i < tr.pos.length; i += 3) if (tr.pos[i+1] < ty + 0.5) { mnx = Math.min(mnx, tr.pos[i]); mxx = Math.max(mxx, tr.pos[i]); mnz = Math.min(mnz, tr.pos[i+2]); mxz = Math.max(mxz, tr.pos[i+2]) }
  const tx = (mnx + mxx) / 2, tz = (mnz + mxz) / 2
  for (const l in lods) for (const g of Object.values(lods[l])) for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] -= tx; g.pos[i+1] -= ty; g.pos[i+2] -= tz }
  // 葉の法線を樹冠の外向きへ・UV のずらし
  {
    const fol = lods[0].Foliage
    let cx = 0, cy = 0, cz = 0, mny = 1e9, mxy = -1e9
    const n = fol.pos.length / 3
    for (let i = 0; i < fol.pos.length; i += 3) { cx += fol.pos[i]; cy += fol.pos[i+1]; cz += fol.pos[i+2]; mny = Math.min(mny, fol.pos[i+1]); mxy = Math.max(mxy, fol.pos[i+1]) }
    cx /= n; cy /= n; cz /= n
    const k = 0.75
    for (const l in lods) {
      const g = lods[l].Foliage; if (!g) continue
      for (let i = 0; i < g.pos.length; i += 3) {
        const rx = g.pos[i]-cx, ry = (g.pos[i+1]-cy)*0.8 + (mxy-mny)*0.12, rz = g.pos[i+2]-cz, rl = Math.hypot(rx, ry, rz) || 1
        const s = g.nrm[i]*rx + g.nrm[i+1]*ry + g.nrm[i+2]*rz < 0 ? -1 : 1
        const nx = s*g.nrm[i]*(1-k) + rx/rl*k, ny = s*g.nrm[i+1]*(1-k) + ry/rl*k, nz = s*g.nrm[i+2]*(1-k) + rz/rl*k
        const nl = Math.hypot(nx, ny, nz) || 1
        g.nrm[i] = nx/nl; g.nrm[i+1] = ny/nl; g.nrm[i+2] = nz/nl
      }
      if (sp.uvShift) for (let i = 0; i < g.uv.length; i += 2) g.uv[i] += sp.uvShift
    }
  }
  // LOD が無ければ作る
  const base = lods[0]
  if (sp.branchKeep0 && base.Branches) base.Branches0 = thin(base.Branches, sp.branchKeep0, 1, 1, true)
  if (!lods[1]) {
    lods[1] = { Trunk: base.Trunk, Branches: base.Branches ? thin(base.Branches, sp.branchKeep1 ?? 0.3, 1, 1, true) : undefined, Foliage: thin(base.Foliage, 0.38, 1.45, 7) }
    lods[2] = { Trunk: base.Trunk, Foliage: thin(base.Foliage, 0.1, 2.5, 11) }
  }
  if (base.Branches0) { base.Branches = base.Branches0; delete base.Branches0 }
  if (sp.leafFrom) leafMat = (await readKit(sp.leafFrom)).getRoot().listMaterials().find((m) => m.getAlphaMode() === 'MASK')
  const out = {}
  for (const l of [0, 1, 2]) {
    const L = lods[l] || lods[l-1]
    out[l] = { bark: concat([L.Trunk || lods[l-1].Trunk, L.Branches].filter(Boolean)), leaf: L.Foliage }
  }
  return { lods: out, barkMat, leafMat }
}

const species = []
for (const sp of SPECIES) species.push({ sp, ...(await loadSpecies(sp)) })

// ---- 葉のアトラス: 樹種ごとに UV の範囲だけ切り出して並べる
async function decode(tex) { const img = sharp(Buffer.from(tex.getImage())); const meta = await img.metadata(); return { img, w: meta.width, h: meta.height } }
const crops = []
for (const s of species) {
  let u0 = 1e9, v0 = 1e9, u1 = -1e9, v1 = -1e9
  for (const l of [0, 1, 2]) { const uv = s.lods[l].leaf.uv; for (let i = 0; i < uv.length; i += 2) { u0 = Math.min(u0, uv[i]); u1 = Math.max(u1, uv[i]); v0 = Math.min(v0, uv[i+1]); v1 = Math.max(v1, uv[i+1]) } }
  const src = await decode(s.leafMat.getBaseColorTexture())
  const px0 = Math.max(0, Math.floor(u0 * src.w) - 4), py0 = Math.max(0, Math.floor(v0 * src.h) - 4)
  const px1 = Math.min(src.w, Math.ceil(u1 * src.w) + 4), py1 = Math.min(src.h, Math.ceil(v1 * src.h) + 4)
  const k = (LEAF_DENSITY / src.w) * (s.sp.leafScale ?? 1)
  const w = Math.round((px1 - px0) * k), h = Math.round((py1 - py0) * k)
  let img = sharp(Buffer.from(s.leafMat.getBaseColorTexture().getImage())).extract({ left: px0, top: py0, width: px1 - px0, height: py1 - py0 }).resize(w, h, { fit: 'fill' })
  if (s.sp.hue) img = img.modulate({ hue: s.sp.hue, saturation: s.sp.sat ?? 1, brightness: s.sp.bri ?? 1 })
  crops.push({ s, buf: await img.ensureAlpha().png().toBuffer(), w, h, src: { w: src.w, h: src.h, px0, py0, px1, py1 } })
}
// 詰め込み: 面積の大きい順に、既存の列の下（幅が足りて高さが収まる所）か、新しい列の右へ置く
const order = crops.map((_, i) => i).sort((a, b) => crops[b].w * crops[b].h - crops[a].w * crops[a].h)
const columns = []
let xEnd = 0
for (const i of order) {
  const c = crops[i]
  let col = columns.find((k) => k.w >= c.w && k.used + c.h <= LEAF_ATLAS[1])
  if (!col) {
    if (xEnd + c.w > LEAF_ATLAS[0]) throw new Error(`葉のアトラスに収まりません: ${c.s.sp.name}`)
    columns.push((col = { x: xEnd, w: c.w, used: 0 }))
    xEnd += c.w
  }
  c.x = col.x; c.y = col.used; col.used += c.h
}
const leafAtlas = await sharp({ create: { width: LEAF_ATLAS[0], height: LEAF_ATLAS[1], channels: 4, background: { r: 60, g: 80, b: 40, alpha: 0 } } })
  .composite(crops.map((c) => ({ input: c.buf, left: c.x, top: c.y }))).webp({ quality: 84, alphaQuality: 90 }).toBuffer()
// UV の付け替え（元アトラスの px 範囲 → 新アトラスの px 範囲）
for (const c of crops) for (const l of [0, 1, 2]) {
  const uv = c.s.lods[l].leaf.uv
  for (let i = 0; i < uv.length; i += 2) {
    const sx = uv[i] * c.src.w, sy = uv[i+1] * c.src.h
    uv[i] = (c.x + (sx - c.src.px0) / (c.src.px1 - c.src.px0) * c.w) / LEAF_ATLAS[0]
    uv[i+1] = (c.y + (sy - c.src.py0) / (c.src.py1 - c.src.py0) * c.h) / LEAF_ATLAS[1]
  }
}

// ---- 樹皮: 共有テクスチャ＋樹種ごとの頂点色
async function meanLinear(tex) {
  const { data, info } = await sharp(Buffer.from(tex.getImage())).resize(64, 64, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const m = [0, 0, 0]; const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  for (let i = 0; i < data.length; i += 3) for (let k = 0; k < 3; k++) m[k] += lin(data[i+k])
  return m.map((v) => v / (info.width * info.height))
}
const shared = species.find((s) => s.sp.name === SHARED_BARK)
const sharedMean = await meanLinear(shared.barkMat.getBaseColorTexture())
for (const s of species) {
  const m = await meanLinear(s.barkMat.getBaseColorTexture())
  s.barkTint = m.map((v, k) => Math.min(1.8, Math.max(0.4, v / Math.max(sharedMean[k], 1e-4))))
}

// ---- 出力
const doc = new Document()
const buf = doc.createBuffer()
doc.createExtension(EXTTextureWebP).setRequired(true)
const webpTex = async (tex, size, name) => doc.createTexture(name).setMimeType('image/webp')
  .setImage(new Uint8Array(await sharp(Buffer.from(tex.getImage())).resize(size, size, { fit: 'fill' }).webp({ quality: 82 }).toBuffer()))
const sb = shared.barkMat
const barkMat = doc.createMaterial('bark').setRoughnessFactor(sb.getRoughnessFactor()).setMetallicFactor(0)
  .setBaseColorTexture(await webpTex(sb.getBaseColorTexture(), BARK_SIZE, 'bark_color'))
if (sb.getNormalTexture()) barkMat.setNormalTexture(await webpTex(sb.getNormalTexture(), BARK_SIZE, 'bark_normal')).setNormalScale(sb.getNormalScale())
if (sb.getMetallicRoughnessTexture()) {
  const orm = await webpTex(sb.getMetallicRoughnessTexture(), BARK_AUX, 'bark_orm')
  barkMat.setMetallicRoughnessTexture(orm)
  if (sb.getOcclusionTexture() === sb.getMetallicRoughnessTexture()) barkMat.setOcclusionTexture(orm)
}
const leafMat = doc.createMaterial('leaf').setAlphaMode('MASK').setAlphaCutoff(0.5).setDoubleSided(true)
  .setRoughnessFactor(0.82).setMetallicFactor(0)
  .setBaseColorTexture(doc.createTexture('leaf_atlas').setMimeType('image/webp').setImage(new Uint8Array(leafAtlas)))
const scene = doc.createScene()
const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf)
const report = []
for (const s of species) {
  const tri = []
  for (const l of [0, 1, 2]) for (const role of ['bark', 'leaf']) {
    const g = s.lods[l][role]
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', acc('VEC3', new Float32Array(g.pos)))
      .setAttribute('NORMAL', acc('VEC3', new Float32Array(g.nrm)))
      .setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(g.uv)))
      .setIndices(acc('SCALAR', g.pos.length / 3 > 65535 ? new Uint32Array(g.idx) : new Uint16Array(g.idx)))
      .setMaterial(role === 'bark' ? barkMat : leafMat)
    if (role === 'bark') {
      const col = new Float32Array(g.pos.length)
      for (let i = 0; i < col.length; i += 3) col.set(s.barkTint, i)
      prim.setAttribute('COLOR_0', acc('VEC3', col))
    }
    const name = `${s.sp.name}_${role === 'bark' ? 'Bark' : 'Leaf'}${l ? `_LOD${l}` : ''}`
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)))
    tri.push(g.idx.length / 3)
  }
  let h = 0; for (let i = 1; i < s.lods[0].leaf.pos.length; i += 3) h = Math.max(h, s.lods[0].leaf.pos[i])
  report.push(`${s.sp.name}: 高さ${h.toFixed(1)}m 三角形 LOD0=${tri[0]+tri[1]} LOD1=${tri[2]+tri[3]} LOD2=${tri[4]+tri[5]}`)
}
fs.mkdirSync(path.dirname(outPath), { recursive: true })
await io.write(outPath, doc)
console.log(report.join('\n'))
console.log(`${outPath}: ${(fs.statSync(outPath).size / 1024).toFixed(0)}KB`)
