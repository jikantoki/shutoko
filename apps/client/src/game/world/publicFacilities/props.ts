/**
 * 公共施設の付帯設備（プレビュー用ジオメトリ、R4 Muse52）。
 * 本体の建物はシェーダーで玄関庇・車庫・銘板等を描くため、ここは
 * プレビューで立体感を確認するための簡易形状（庇・旗ポール・屋上フェンス・
 * 室外機・赤色灯・時計）。InstancedMesh 化は統合時に近距離LODとして検討する。
 */
import * as THREE from 'three'

const mat = (color: number, roughness = 0.85) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05 })

/** 玄関庇（薄いコンクリートスラブ＋支柱なし） */
export function entranceCanopy(width = 8, depth = 2.2): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(width, 0.28, depth), mat(0xbdbab2))
  m.position.y = 3.55
  m.position.z = depth / 2
  return m
}

/** 旗掲揚ポール（庁舎・学校） */
export function flagPole(height = 8.5): THREE.Group {
  const g = new THREE.Group()
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, height, 8), mat(0x9aa0a4, 0.5))
  pole.position.y = height / 2
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.95),
    new THREE.MeshStandardMaterial({ color: 0xe8e8e4, side: THREE.DoubleSide, roughness: 0.9 }))
  flag.position.set(0.78, height - 0.62, 0)
  g.add(pole, flag)
  return g
}

/** 屋上フェンス（校舎のパラペット上。線材の簡易表現） */
export function rooftopFence(width: number, depth: number, height = 1.1): THREE.Group {
  const g = new THREE.Group()
  const railMat = mat(0x8f979c, 0.55)
  const mk = (w: number, d: number, x: number, z: number) => {
    const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), railMat)
    top.position.set(x, height, z)
    const mid = top.clone()
    mid.position.y = height * 0.55
    g.add(top, mid)
    const n = Math.max(2, Math.floor(Math.max(w, d) / 2.4))
    for (let i = 0; i <= n; i++) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, height, 0.05), railMat)
      const t = i / n - 0.5
      post.position.set(x + (w > d ? t * w : 0), height / 2, z + (d >= w ? t * d : 0))
      g.add(post)
    }
  }
  mk(width, 0.05, 0, depth / 2)
  mk(width, 0.05, 0, -depth / 2)
  mk(0.05, depth, width / 2, 0)
  mk(0.05, depth, -width / 2, 0)
  return g
}

/** 室外機（壁際・屋上） */
export function outdoorUnit(): THREE.Group {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.65, 0.35), mat(0xc9cbc8, 0.7))
  body.position.y = 0.36
  const fan = new THREE.Mesh(new THREE.CircleGeometry(0.24, 20), mat(0x555a5c, 0.8))
  fan.position.set(-0.16, 0.38, 0.18)
  g.add(body, fan)
  return g
}

/** 交番の赤色灯（emissive のみ。動的ライトは作らない） */
export function kobanRedLamp(): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 14, 10),
    new THREE.MeshStandardMaterial({
      color: 0x8f1410, emissive: 0xff2214, emissiveIntensity: 0.55, roughness: 0.4,
    }),
  )
  return m
}

/** 校舎正面の時計 */
export function schoolClock(): THREE.Group {
  const g = new THREE.Group()
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.55, 28), mat(0xf2f2ee, 0.6))
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.045, 8, 28), mat(0x3c4043, 0.6))
  const hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.02), mat(0x222528))
  hourHand.position.set(0.08, 0.1, 0.02)
  hourHand.rotation.z = -0.9
  const minHand = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.44, 0.02), mat(0x222528))
  minHand.position.set(-0.05, 0.16, 0.02)
  minHand.rotation.z = 0.5
  g.add(face, rim, hourHand, minHand)
  return g
}
