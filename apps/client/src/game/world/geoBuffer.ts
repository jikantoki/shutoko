import * as THREE from 'three'

/**
 * 頂点を少しずつ追加して、最後に1つの BufferGeometry にまとめる入れ物。
 * 道路や壁をパーツごとにメッシュにすると描画命令が増えて重いので、タイルごとに1つにまとめる。
 */
export class GeoBuffer {
  pos: number[] = []
  nor: number[] = []
  uv: number[] = []
  idx: number[] = []

  get vertexCount(): number {
    return this.pos.length / 3
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    this.pos.push(x, y, z)
    this.nor.push(nx, ny, nz)
    this.uv.push(u, v)
    return this.pos.length / 3 - 1
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  /** a0-b0-a1-b1 の四角形（帯の1区間） */
  quad(a0: number, b0: number, a1: number, b1: number): void {
    this.idx.push(a0, b0, a1, b0, b1, a1)
  }

  toGeometry(): THREE.BufferGeometry | null {
    if (this.idx.length === 0) return null
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setIndex(this.vertexCount > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1))
    g.computeBoundingSphere()
    g.computeBoundingBox()
    return g
  }
}
