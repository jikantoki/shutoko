import * as T from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { CarGeometry } from './CarFactory.ts'

type Point = [number, number, number]
type Parts = T.BufferGeometry[]
const paint = 0xffffff,
  rubber = 0x191d23,
  // K14 パネルラインの印（CarFactory.PANEL_SEAM_MARK の sRGB 相当）
  seam = 0x3e3f41,
  alloy = 0xa3afbb,
  glass = 0x343942
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// All surfaces share smooth normals within a panel. Split at actual folds only.
function panel(
  dst: Parts,
  color: number,
  nx: number,
  ny: number,
  sample: (u: number, v: number) => Point,
  flip = false,
  smoke = 0
) {
  const pos: number[] = [],
    indices: number[] = []
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      pos.push(...sample(i / nx, j / ny))
      if (!i || !j) continue
      const d = j * (nx + 1) + i,
        a = d - nx - 2,
        b = a + 1,
        c = d - 1
      if (flip) indices.push(a, c, b, b, c, d)
      else indices.push(a, b, c, b, d, c)
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  add(dst, geo.toNonIndexed(), color, smoke)
}

function add(dst: Parts, geo: T.BufferGeometry, hex: number, smoke = 0) {
  geo.clearGroups()
  geo.deleteAttribute('uv')
  const n = geo.attributes.position.count,
    color = new T.Color(hex)
  const colors = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) color.toArray(colors, i * 3)
  geo.setAttribute('color', new T.BufferAttribute(colors, 3))
  geo.setAttribute('smoke', new T.BufferAttribute(new Float32Array(n).fill(smoke), 1))
  dst.push(geo)
}

// +X forward, +Y up. Wheel hardpoints and collision envelope come from the factory.
export function coachwork(
  name: CarGeometry['name'],
  L: number,
  W: number,
  wheels: number[],
  cy: number,
  radius: number
) {
  const coupe = name === 'coupe',
    van = name === 'minivan',
    kei = name === 'kei'
  const tall = kei || van,
    l = L / 2,
    w = W / 2
  const h = kei ? 1.79 : van ? 1.89 : coupe ? 1.35 : 1.49
  const belt = tall ? 1.045 : coupe ? 0.875 : 0.95
  const rear = tall ? -l + 0.085 : -l * 0.79,
    front = l * (van ? 0.79 : kei ? 0.68 : coupe ? 0.48 : 0.56)
  const backRoof = tall ? rear + 0.17 : coupe ? -0.79 : -1.02
  const frontRoof = front - (kei ? 0.51 : van ? 0.94 : 0.81)
  const body: Parts = [],
    windows: Parts = [],
    tint: Parts = [],
    tails: Parts = []
  const heads: Parts = [],
    fog: Parts = [],
    reverse: Parts = [],
    left: Parts = [],
    right: Parts = []
  function box(color: number, size: Point, center: Point, r = 0, dst = body, smoke = 0) {
    const geo =
      r && size[2] < 0.46
        ? new RoundedBoxGeometry(...size, 1, r)
        : new T.BoxGeometry(...size, 1, 1, size[2] > 0.45 ? 14 : 1).toNonIndexed()
    add(dst, geo.translate(...center), color, smoke)
  }
  const shoulder = (x: number) => belt - (0.035 * x) / l - (x > 0 ? 0.108 : 0.04) * (x / l) ** 6
  const span = (x: number) => w - 0.043 - 0.125 * (x / l) ** 14
  const crown = (x: number, t: number) => shoulder(x) + 0.039 * (1 - t * t)
  const arch = radius + 0.061
  const dx = (x: number) => Math.min(Math.abs(x - wheels[0]), Math.abs(x - wheels[1]))
  const bottom = (x: number) => (dx(x) > arch ? 0.18 : cy + Math.sqrt(Math.max(0, arch ** 2 - dx(x) ** 2)))
  const sideZ = (x: number, y: number) => {
    const t = (y - 0.18) / (shoulder(x) - 0.18)
    return (
      span(x) +
      0.049 * Math.sin(Math.PI * t) -
      (coupe ? 0.038 : 0.016) * Math.sin(Math.PI * t) ** 3 * Math.exp(-((x / 0.94) ** 4)) -
      0.022 * (1 - t) ** 5 +
      0.048 * Math.exp(-((dx(x) / 0.48) ** 4)) * (1 - t ** 4)
    )
  }
  const stations = Array.from({ length: 49 }, (_, i) => l * (i / 24 - 1))
  for (const a of wheels) {
    for (let i = 0; i <= 20; i++) stations.push(a + arch * 0.99999 * Math.cos((i * Math.PI) / 20))
    stations.push(a - arch - 0.0001, a + arch + 0.0001)
  }
  stations.sort((a, b) => a - b)
  const station = (u: number) => stations[Math.round(u * (stations.length - 1))]
  panel(body, paint, 12, stations.length - 1, (u, v) => {
    const x = station(v),
      t = 2 * u - 1
    return [x, crown(x, t), span(x) * t]
  })
  box(rubber, [L - 0.22, 0.14, W - 0.62], [0, 0.245, 0])
  for (const s of [-1, 1]) {
    panel(
      body,
      paint,
      stations.length - 1,
      8,
      (u, v) => {
        const x = station(u),
          y = mix(bottom(x), shoulder(x), v)
        return [x, y, s * sideZ(x, y)]
      },
      s < 0
    )
    panel(
      body,
      rubber,
      stations.length - 1,
      1,
      (u, v) => {
        const x = station(u),
          y = bottom(x)
        return [x, y, s * mix(w - 0.31, sideZ(x, y), v)]
      },
      s < 0
    )
    for (const wx of wheels) {
      panel(
        body,
        kei ? rubber : paint,
        24,
        3,
        (u, v) => {
          const angle = Math.PI * u,
            r = arch + 0.022 * v
          const x = wx - r * Math.cos(angle),
            y = cy + r * Math.sin(angle)
          return [x, y, s * (sideZ(x, y) + 0.004 + 0.009 * Math.sin(v * Math.PI))]
        },
        s < 0
      )
    }
    const a = wheels[0] + arch,
      b = wheels[1] - arch
    box(coupe ? rubber : paint, [b - a, 0.103, 0.125], [(a + b) / 2, 0.21, s * (w - 0.047)], 0.028)
    box(van ? alloy : rubber, [b - a, 0.022, 0.028], [(a + b) / 2, 0.194, s * (w + 0.01)])
    for (const x of coupe ? [-0.45] : [a + 0.13, 0.17]) {
      const y = shoulder(x) - 0.105
      box(rubber, [0.175, 0.04, 0.028], [x, y, s * sideZ(x, y)], 0.013)
      box(tall ? alloy : paint, [0.145, 0.021, 0.028], [x, y + 0.007, s * (sideZ(x, y) + 0.014)], 0.01)
    }
    for (const start of [a + 0.02, ...(coupe ? [] : [0.075]), b - 0.04]) {
      panel(
        body,
        seam,
        1,
        12,
        (u, v) => {
          const x = start + 0.009 * u + 0.04 * Math.sin(v * Math.PI),
            y = mix(0.267, shoulder(x), v)
          return [x, y, s * (sideZ(x, y) + 0.004)]
        },
        s < 0
      )
    }
    box(rubber, [0.102, 0.066, 0.21], [front - 0.19, belt + 0.031, s * (w + 0.013)], 0.024)
    box(paint, [0.196, 0.117, 0.22], [front - 0.21, belt + 0.09, s * (w + 0.113)], 0.052)
    box(glass, [0.018, 0.083, 0.161], [front - 0.304, belt + 0.09, s * (w + 0.113)], 0.009)
  }

  // K14: ボンネット左右・前端の合わせ目（crown 面に沿う細い帯）
  for (const s of [-1, 1]) {
    panel(body, seam, 12, 1, (u, v) => {
      const x = mix(front + 0.02, l - 0.28, u),
        t = s * (0.68 + 0.025 * v)
      return [x, crown(x, t) + 0.004, span(x) * t]
    }, s < 0)
  }
  panel(body, seam, 1, 12, (u, v) => {
    const x = l - 0.28 + 0.014 * u,
      t = mix(-0.68, 0.68, v)
    return [x, crown(x, t) + 0.004, span(x) * t]
  })
  const roofW = w - (tall ? 0.137 : 0.22)
  const roofY = (x: number, t: number) =>
    h - 0.037 * t * t - 0.04 * ((2 * x - frontRoof - backRoof) / (frontRoof - backRoof)) ** 2
  panel(body, paint, 12, 12, (u, v) => {
    const x = mix(backRoof, frontRoof, v),
      t = 2 * u - 1
    return [x, roofY(x, t), t * roofW]
  })
  for (const s of [-1, 1]) {
    const end = s > 0 ? front : rear,
      top = s > 0 ? frontRoof : backRoof
    const screen = (u: number, v: number): Point => {
      const t = 2 * u - 1
      return [
        mix(end, top, v) + s * 0.055 * (1 - t * t) * Math.sin(Math.PI * v),
        mix(crown(end, t), roofY(top, t), v),
        t * mix(span(end), roofW, v),
      ]
    }
    // Windshield bottom → roof: Z × Y faces rear.
    for (const [lo, hi, frame] of [
      [0, 0.05, 1],
      [0.05, 0.94, 0],
      [0.94, 1, 1],
    ]) {
      panel(
        frame ? body : s > 0 ? windows : tint,
        frame ? paint : glass,
        12,
        frame ? 1 : 6,
        (u, v) => screen(u, mix(lo, hi, v)),
        s > 0
      )
    }
    const side = (u: number, v: number): Point => {
      const x = mix(rear, front, u),
        rx = mix(backRoof, frontRoof, u)
      return [
        mix(x, rx, v),
        mix(shoulder(x), roofY(rx, 1), v),
        s * (mix(span(x), roofW, v) + 0.025 * Math.sin(Math.PI * v) * Math.sin(Math.PI * u)),
      ]
    }
    const pillar = coupe ? 0.36 : 0.51
    const cuts = [0, kei ? 0.08 : coupe ? 0.19 : 0.12, pillar - 0.016, pillar + 0.016, 0.96, 1]
    for (let i = 0; i < 5; i++) {
      const frame = i % 2 === 0
      for (const [lo, hi] of [
        [0, 0.048],
        [0.048, 0.89],
        [0.89, 1],
      ]) {
        const pane = !frame && lo === 0.048
        panel(
          pane ? (i === 1 ? tint : windows) : body,
          pane ? glass : (frame && i !== 2) || lo === 0.89 ? paint : rubber,
          frame ? 2 : 8,
          pane ? 6 : 2,
          (u, v) => side(mix(cuts[i], cuts[i + 1], u), mix(lo, hi, v)),
          s < 0
        )
      }
    }
    // Bumper skin and curved light guides follow the same end profile.
    const edge = s * l,
      y0 = shoulder(edge)
    panel(
      body,
      paint,
      8,
      12,
      (u, v) => {
        const t = 2 * v - 1,
          y = mix(0.18, y0, u)
        return [edge, y + 0.039 * u * (1 - t * t), sideZ(edge, y) * t]
      },
      s < 0
    )
    const ly = y0 - (s > 0 ? 0.11 : 0.124)
    box(rubber, [0.094, 0.098, 1.59 * w], [s * (l - 0.017), 0.218, 0], 0.042)
    if (s > 0) {
      if (!coupe) {
        const gw = w * 0.79
        const height = van ? 0.19 : kei ? 0.059 : 0.11
        box(rubber, [0.043, height, gw], [l, ly, 0], 0.021)
        for (const j of van ? [-1, 0, 1] : [0])
          box(alloy, [0.018, 0.015, gw * 0.97], [l + 0.021, ly + j * 0.052, 0])
      }
      const gh = van ? 0.438 : kei ? 0.255 : coupe ? 0.205 : 0.305
      if (coupe) {
        panel(body, rubber, 6, 18, (u,v) => {
          const t = 2*v-1
          return [l+.032, .295+.254*u, w*t*(.592-.124*u-.036*t**8)]
        })
      } else box(rubber, [0.064, gh, w * 1.03], [l, 0.473, 0], 0.032)
      for (let i = -2; i <= 2; i++)
        box(van ? alloy : 0x414851, [0.015, 0.014, 0.94 * w], [l + 0.034, (coupe ? .42 : .473) + i * gh * 0.17, 0])
    } else {
      box(rubber, [0.042, 0.199, 0.45], [-l, 0.514, 0], 0.02)
      if (coupe || tall)
        box(
          paint,
          [0.18, 0.044, roofW * 1.96],
          tall ? [backRoof - 0.063, h - 0.05, 0] : [-l + 0.04, y0 + 0.062, 0],
          0.021
        )
      box(
        0xff1628,
        [0.026, 0.026, 0.34],
        [mix(top, rear, 0.15) - 0.036, h - 0.04 - (h - 0.04 - crown(rear, 0)) * 0.15, 0],
        0,
        tails,
        2
      )
    }
    const badgeY = ly + (s < 0 ? -0.027 : 0)
    box(alloy, [0.038, 0.066, 0.097], [edge + s * 0.025, badgeY, 0], 0.018)
    box(rubber, [0.011, 0.042, 0.071], [edge + s * 0.045, badgeY, 0], 0.005)
    if (s < 0) {
      box(rubber, [0.032, 0.046, 0.87 * w], [-l, ly + 0.013, 0])
      box(0xfa1024, [0.011, 0.017, 0.86 * w], [-l - 0.019, ly + 0.021, 0], 0, tails)
    }
    for (const z of [-1, 1]) {
      if (s > 0 || !tall) {
        panel(
          body,
          rubber,
          1,
          20,
          (u, v) => {
            const x = mix(s > 0 ? front : rear, edge, v)
            const t = z * (0.68 + 0.15 * v + 0.009 * u)
            return [x, crown(x, t) + 0.001, span(x) * t]
          },
          s < 0 !== z < 0
        )
      }
      const light = (
        dst: Parts,
        col: number,
        offset: number,
        height: number,
        depth: number,
        start: number,
        end: number
      ) => {
        panel(
          dst,
          col,
          1,
          10,
          (u, v) => {
            const t = mix(start, end, v)
            return [
              s * (l + depth),
              ly + offset + height * u + (coupe ? 0.08 : kei ? 0.008 : 0.04) * t * t,
              z * w * (0.398 + 0.398 * t),
            ]
          },
          s !== z
        )
      }
      const lh = kei ? 0.176 : van ? 0.129 : coupe ? 0.082 : 0.114
      light(body, 0x111720, -lh / 2, lh, 0.012, 0, 1)
      light(s > 0 ? heads : tails, s > 0 ? paint : 0xff1423, lh * 0.16, lh * 0.21, 0.015, 0.04, 0.97)
      for (let i = 0; i < 3; i++)
        light(
          s > 0 ? heads : tails,
          s > 0 ? 0xc2ddff : 0xe50019,
          -lh * 0.26,
          lh * 0.26,
          0.016,
          0.1 + 0.23 * i,
          0.26 + 0.23 * i
        )
      light(z < 0 ? left : right, 0xff9100, -lh * 0.39, lh * 0.52, 0.018, 0.82, 0.975)
      if (s > 0) {
        if (coupe) {
          panel(body, rubber, 6, 3, (u,v)=>[l+.014, .28+.244*u, z*w*(.708-.154*u+.088*v+.144*u*v)],z<0)
          box(paint, [.018,.024,.112], [l+.024,.487,z*w*.691], .008, fog)
          continue
        }
        box(rubber, [0.053, 0.16, 0.195], [l - 0.007, 0.401, z * w * 0.686], 0.026)
        box(paint, [0.024, 0.032, 0.127], [l + 0.017, 0.408, z * w * 0.686], 0.011, fog)
      } else {
        light(reverse, paint, -lh * 0.44, lh * 0.13, 0.017, 0.06, 0.39)
        box(0x8d111b, [0.038, 0.034, 0.155], [-l, 0.335, z * w * 0.67], 0.014)
        if (!tall) {
          box(alloy, [0.137, 0.084, 0.156], [-l + 0.01, 0.208, z * w * 0.63], 0.036)
          box(rubber, [0.02, 0.057, 0.119], [-l - 0.056, 0.208, z * w * 0.63], 0.01)
        }
      }
    }
  }
  box(rubber, [front - rear - 0.21, 0.077, 1.62 * roofW], [(front + rear) / 2, belt + 0.052, 0], 0.037)
  // Soften the nose and tail in plan view. Apply the same displacement to
  // each lamp and transform normals with the inverse transpose of the warp.
  const merge = (parts: Parts) => {
    const g = mergeGeometries(parts)!
    const { position, normal } = g.attributes
    const n = new T.Vector3()
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i),
        z = position.getZ(i)
      const t = T.MathUtils.clamp((Math.abs(x) - l + 0.32) / 0.26, 0, 1)
      if (!t) continue
      const falloff = t * t * (3 - 2 * t)
      const d = x > 0 && coupe ? 0.178 : 0.123
      const offset = d * (z / w) ** 2
      position.setX(i, x - Math.sign(x) * offset * falloff)
      n.fromBufferAttribute(normal, i)
      n.x /= 1 - (offset * 6 * t * (1 - t)) / 0.26
      n.z += ((n.x * Math.sign(x) * 2 * d * z) / (w * w)) * falloff
      n.normalize()
      normal.setXYZ(i, n.x, n.y, n.z)
    }
    return g
  }
  return {
    body: merge(body).deleteAttribute('smoke'),
    glass: merge(windows).deleteAttribute('smoke'),
    rearGlass: merge(tint).deleteAttribute('smoke'),
    lights: merge(tails),
    heads: merge(heads),
    reverse: merge(reverse),
    fog: merge(fog),
    indicatorsL: merge(left),
    indicatorsR: merge(right),
    plateRear: { x: -l - 0.025, y: 0.514 },
    plateFront: { x: l + 0.048, y: 0.46 },
    plateScale: 1,
  }
}
