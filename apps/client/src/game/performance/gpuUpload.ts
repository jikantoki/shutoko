/**
 * 形状の GPU 転送を、描く前にバイト予算で済ませる。
 *
 * three.js は、視界に入って初めて描くときに頂点・インデックスをまとめて送る。
 * そのため Scene へ足すまで（登録）が軽くても、タイルが何枚も同じフレームに
 * 現れたり、振り向いて一斉に視界へ入ったりすると、そのフレームの描画だけが重くなる。
 *
 * ここでは送る単位を「属性1本」まで分け、1フレームの上限ぶんずつ先に送る。
 * three.js に転送だけを頼む公開の口は無いので、頂点を1つも描かない小さな描画
 * （描く数0・1×1の描画先）を通す。属性の実体は共有なので、本番の描画では送り直さない。
 *
 * 限界: bufferData まで先に済むが、ドライバーが GPU 側の実体づくりを実際の描画まで
 * 遅らせる場合、その分は残る。実 GPU での効きは docs/r4-opus5.md の手順で確かめる。
 */
import * as THREE from 'three'
import type { ResourceLedger } from '../memory/ledger.ts'
import type { BudgetTask, UploadBudgetQueue } from './uploadBudget.ts'

type AnyAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute

export interface UploadUnit {
  attribute: AnyAttribute
  index: boolean
  bytes: number
}

/** 1回の作業で送る量の目安。これより大きい属性は1本で1回になる（分けられない） */
export const UPLOAD_STEP_BYTES = 1024 * 1024

const storageOf = (a: AnyAttribute): object =>
  (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data : a

function arrayBytes(a: AnyAttribute): number {
  const src = storageOf(a) as { array?: ArrayBufferView | null }
  return src.array?.byteLength ?? 0
}

export class GpuUploader {
  private scene = new THREE.Scene()
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false })
  private material = new THREE.MeshBasicMaterial({ colorWrite: false, depthTest: false, depthWrite: false })
  private origin = new THREE.BufferAttribute(new Float32Array(3), 3)
  private sent = new WeakSet<object>()
  /** 累計（性能表示・テスト用） */
  uploadedBytes = 0

  private renderer: Pick<THREE.WebGLRenderer, 'render' | 'getRenderTarget' | 'setRenderTarget'>

  constructor(renderer: Pick<THREE.WebGLRenderer, 'render' | 'getRenderTarget' | 'setRenderTarget'>) {
    this.renderer = renderer
    this.scene.matrixWorldAutoUpdate = false
  }

  /** まだ送っていない属性を集める。共有の形状は最初の1回だけ数える */
  collect(root: THREE.Object3D): UploadUnit[] {
    const units: UploadUnit[] = []
    const seen = new Set<object>()
    const put = (attribute: AnyAttribute | null | undefined, index = false) => {
      if (!attribute) return
      const key = storageOf(attribute)
      if (seen.has(key) || this.sent.has(key)) return
      seen.add(key)
      const bytes = arrayBytes(attribute)
      if (bytes > 0) units.push({ attribute, index, bytes })
    }
    root.traverse((o) => {
      const mesh = o as THREE.InstancedMesh
      if (!mesh.geometry) return
      for (const a of Object.values(mesh.geometry.attributes)) put(a as AnyAttribute)
      put(mesh.geometry.index, true)
      if (mesh.isInstancedMesh) {
        put(mesh.instanceMatrix)
        put(mesh.instanceColor)
      }
    })
    return units
  }

  /** units の先頭から maxBytes 分を送って取り除く。最低1本は送る。戻り値は送ったバイト数 */
  upload(units: UploadUnit[], maxBytes = UPLOAD_STEP_BYTES): number {
    let bytes = 0
    let n = 0
    while (n < units.length && (n === 0 || bytes + units[n].bytes <= maxBytes)) bytes += units[n++].bytes
    if (!n) return 0
    const batch = units.splice(0, n)
    const carriers: THREE.BufferGeometry[] = []
    const carrier = () => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', this.origin)
      g.setDrawRange(0, 0)
      carriers.push(g)
      const m = new THREE.Mesh(g, this.material)
      m.frustumCulled = false
      m.matrixAutoUpdate = false
      this.scene.add(m)
      return g
    }
    // 頂点属性はまとめて1つの入れ物へ。インデックスは1つの入れ物に1本しか持てない
    let shared: THREE.BufferGeometry | null = null
    batch.forEach((u, i) => {
      if (u.index) carrier().setIndex(u.attribute as THREE.BufferAttribute)
      else (shared ??= carrier()).setAttribute(`u${i}`, u.attribute)
    })
    const previous = this.renderer.getRenderTarget()
    try {
      this.renderer.setRenderTarget(this.target)
      this.renderer.render(this.scene, this.camera)
      for (const u of batch) this.sent.add(storageOf(u.attribute))
    } finally {
      this.renderer.setRenderTarget(previous)
      this.scene.clear()
      for (const g of carriers) {
        // 先に外してから破棄する。付けたまま破棄すると、送ったバッファごと消える
        g.attributes = {}
        g.index = null
        g.dispose()
      }
    }
    this.uploadedBytes += bytes
    return bytes
  }

  dispose(): void {
    this.target.dispose()
    this.material.dispose()
  }
}

/**
 * Scene に足された部品を、転送が済むまで描かせない門番。
 *
 * 見える・見えないは各系統が visible で切り替えているので触らない。代わりに
 * レイヤーを空にして、反射・影・本描画のどれからも外す。済んだら元へ戻す。
 */
export class UploadGate {
  private held = new Map<THREE.Object3D, BudgetTask>()
  private watched: { root: THREE.Object3D; added: (e: { child: THREE.Object3D }) => void; removed: (e: { child: THREE.Object3D }) => void }[] = []
  private center = new THREE.Vector3()

  private uploader: GpuUploader
  private queue: UploadBudgetQueue
  private ledger: ResourceLedger | null

  constructor(uploader: GpuUploader, queue: UploadBudgetQueue, ledger: ResourceLedger | null = null) {
    this.uploader = uploader
    this.queue = queue
    this.ledger = ledger
  }

  get heldCount(): number {
    return this.held.size
  }

  /** root の直下に足される部品を、これから先すべて通す。focus は今いる場所 */
  watch(root: THREE.Object3D, kind: string, focus: () => { x: number; z: number }): void {
    const added = ({ child }: { child: THREE.Object3D }) => this.hold(child, kind, focus())
    const removed = ({ child }: { child: THREE.Object3D }) => {
      const h = this.held.get(child)
      if (h) this.queue.cancel(h)
    }
    root.addEventListener('childadded', added)
    root.addEventListener('childremoved', removed)
    this.watched.push({ root, added, removed })
  }

  private hold(object: THREE.Object3D, kind: string, focus: { x: number; z: number }): void {
    if (this.held.has(object)) return
    const units = this.uploader.collect(object)
    if (!units.length) return
    const total = units.reduce((n, u) => n + u.bytes, 0)
    const masks: [THREE.Object3D, number][] = []
    object.traverse((o) => { masks.push([o, o.layers.mask]); o.layers.mask = 0 })
    const show = () => {
      this.held.delete(object)
      for (const [o, mask] of masks) o.layers.mask = mask
    }
    const task: BudgetTask = {
      kind,
      priority: this.distance(object, focus),
      bytes: () => nextUploadBytes(units),
      run: () => {
        try {
          this.uploader.upload(units)
        } catch (e) {
          // 先送りに失敗しても見えないままにしない（three.js が描くときに送る）
          console.warn('[転送] 先行転送に失敗したので、描くときに送ります', e)
          units.length = 0
        }
        if (units.length) return false
        show()
        trackBytes(this.ledger, object, total, kind)
        return true
      },
      cancel: show,
    }
    this.held.set(object, task)
    this.queue.enqueue(task)
  }

  private distance(object: THREE.Object3D, focus: { x: number; z: number }): number {
    const g = (object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined
    const s = (object as THREE.InstancedMesh).boundingSphere ?? g?.boundingSphere
    if (object.matrixAutoUpdate) object.updateMatrix()
    const c = s ? this.center.copy(s.center).applyMatrix4(object.matrix) : this.center.copy(object.position)
    return Math.max(0, Math.hypot(c.x - focus.x, c.z - focus.z) - (s ? s.radius * object.scale.x : 0))
  }

  dispose(): void {
    for (const w of this.watched) {
      w.root.removeEventListener('childadded', w.added)
      w.root.removeEventListener('childremoved', w.removed)
    }
    this.watched = []
    for (const h of [...this.held.values()]) this.queue.cancel(h)
  }
}

/** 次の upload が送る量（予算の判定用） */
export function nextUploadBytes(units: readonly UploadUnit[], maxBytes = UPLOAD_STEP_BYTES): number {
  let bytes = 0
  for (let n = 0; n < units.length && (n === 0 || bytes + units[n].bytes <= maxBytes); n++) bytes += units[n].bytes
  return bytes
}

/** 送ったバイト数を台帳へ載せ、Scene から外れたら消す */
export function trackBytes(ledger: ResourceLedger | null, object: THREE.Object3D, bytes: number, label: string): void {
  if (!ledger || bytes <= 0) return
  const release = ledger.register({ kind: 'gpuBuffer', bytes, label })
  const gone = () => { object.removeEventListener('removed', gone); release() }
  object.addEventListener('removed', gone)
}
