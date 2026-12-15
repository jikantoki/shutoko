/**
 * プレイヤー位置の配信（同時接続1000人前提）。
 *
 * 旧方式は全プレイヤーのフル情報（ナンバー・装備つき、1人約470バイト）を JSON で
 * 毎tick（10Hz）全員へ送っていたため、人数 N に対して送信量が N² で増える。
 * 1000人では1回約469KB、1人あたり約4.7MB/s、サーバー全体で約38Gbps になり破綻する
 * （tools/bench-1000players.ts の実測）。
 *
 * 新方式（hello で playersTier を申し出たクライアントだけ。古いクライアントは従来どおり）:
 * - 近傍（半径 PLAYER_NEAR_M 以内）: 動的な値だけをバイナリ（1人32バイト）で毎tick。
 *   250m格子ごとに符号化結果を使い回す（MOB スナップショットと同じ考え方）。
 *   格子の中心で判定し、格子の対角の半分だけ半径を広げて欠けを防ぐ。
 *   近傍が多すぎる場合（イベント集中等）は近い PLAYER_NEAR_MAX 人までに絞り、
 *   送信間隔も落とす（サーバー側で判定。クライアントの補間で滑らかに見せる）
 * - 遠方: 全員の位置だけをバイナリ（1人16バイト）で2秒ごとに。地図・一覧・
 *   追従先選びにはこれで足りる。送信は接続ごとに位相をずらして平準化する
 * - 静的な情報（名前・表示ID・車種・色・ナンバー・装備）は playersMeta で差分だけ送る。
 *   近傍に入った相手と、遠方一覧の名前表示に必要な分を、変わったときだけ送る
 * - 追従・視点の対象（watch の申し出）は距離によらず近傍扱いで毎tick送る
 *
 * バイナリ形式（先頭1バイトで交通=1・渋滞=2と見分ける）:
 * - 近傍 MSG_PLAYERS_NEAR=3: ヘッダ12バイト（種別 u8・人数 u16・全人数 u16・予備）
 *   ＋1人32バイト（id u32・x/y/z/h/v f32・フラグ u8・ウィンカー i8・
 *   クラクション種類 u8・音の高さ u8×3（50Hz単位）・予備2）
 *   フラグ: bit0 ライト、bit1 ブレーキ、bit2 クラクション、bit3 パッシング、bit4 ハザード
 * - 遠方 MSG_PLAYERS_FAR=4: ヘッダ12バイト＋1人16バイト
 *   （id u32・x/z f32・向き u16（0〜65535で1周）・速度 i8（0.5m/s単位・後退は負）・予備 u8）
 *
 * ここは純粋関数だけを置き、tools/bench-1000players.ts で計測できるようにする。
 */
import { MSG_PLAYERS_FAR, MSG_PLAYERS_NEAR, type PlayerMeta, type RemotePlayer } from '@shutoko/shared'
/** 近傍（動的情報を毎tick送る）半径（m）。描画範囲（最高1500m）＋余裕 */
export const PLAYER_NEAR_M = 1700
/** 近傍の符号化を使い回す格子（m） */
export const PLAYER_CELL_M = 250
/** 近傍で送る最大人数（イベント集中時の上限。近い順に残す） */
export const PLAYER_NEAR_MAX = 160
/** 遠方一覧の配信間隔（tick。20 = 2秒） */
export const PLAYER_FAR_EVERY = 20
/** 基準点（focus）の重複除去の格子（m）。同じ格子のプレイヤーは代表1人だけを
 *  交通シミュレーションの LOD 判定基準にする（格子内の最大距離は約177mで、
 *  近距離判定1800mと配信半径1500mの余裕300mの中に収まる） */
export const FOCUS_CELL_M = 125

const HEADER = 12
const NEAR_RECORD = 32
const FAR_RECORD = 16
/** 圧縮形式（版2）の1人分。hello で compact を申し出たクライアントだけ */
const NEAR_RECORD_V2 = 16
const FAR_RECORD_V2 = 11

/** 静的情報（playersMeta で差分送信する分） */
export function playerMeta(p: RemotePlayer, full = true): PlayerMeta {
  const m: PlayerMeta = { id: p.id, name: p.name, model: p.model, color: p.color }
  if (p.userId !== undefined) m.userId = p.userId
  if (full) {
    m.plate = p.plate
    if (p.opts !== undefined) m.opts = p.opts
  }
  return m
}

function encodeNear(list: RemotePlayer[], total: number): ArrayBuffer {
  const buf = new ArrayBuffer(HEADER + list.length * NEAR_RECORD)
  const u8 = new Uint8Array(buf)
  const i8 = new Int8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  u8[0] = MSG_PLAYERS_NEAR
  u16[1] = Math.min(65535, list.length)
  u16[2] = Math.min(65535, total)
  let o = HEADER
  for (const p of list) {
    const w = o >> 2
    u32[w] = p.id
    f32[w + 1] = p.x
    f32[w + 2] = p.y
    f32[w + 3] = p.z
    f32[w + 4] = p.h
    f32[w + 5] = p.v
    u8[o + 24] =
      (p.lights ? 1 : 0) | (p.brake ? 2 : 0) | (p.horn ? 4 : 0) | (p.flash ? 8 : 0) | (p.hazard ? 16 : 0)
    i8[o + 25] = p.indicator ?? 0
    u8[o + 26] = p.hornType === 'flat' ? 1 : 0
    const freqs = p.hornFreqs ?? []
    u8[o + 27] = freqs[0] ? Math.round(freqs[0] / 50) : 0
    u8[o + 28] = freqs[1] ? Math.round(freqs[1] / 50) : 0
    u8[o + 29] = freqs[2] ? Math.round(freqs[2] / 50) : 0
    o += NEAR_RECORD
  }
  return buf
}

/** 近傍の圧縮形式（版2・1人16バイト）。形式は protocol.ts の decodePlayersNear 参照 */
function encodeNearCompact(list: RemotePlayer[], total: number): ArrayBuffer {
  const buf = new ArrayBuffer(HEADER + list.length * NEAR_RECORD_V2)
  const u8 = new Uint8Array(buf)
  const dv = new DataView(buf)
  const u32 = new Uint32Array(buf)
  u8[0] = MSG_PLAYERS_NEAR
  u8[1] = 2
  dv.setUint16(2, Math.min(65535, list.length), true)
  dv.setUint16(4, Math.min(65535, total), true)
  const clamp24 = (v: number) => Math.max(-0x800000, Math.min(0x7fffff, Math.round(v))) & 0xffffff
  let w = HEADER >> 2
  for (const p of list) {
    const flags =
      (p.lights ? 1 : 0) | (p.brake ? 2 : 0) | (p.horn ? 4 : 0) | (p.flash ? 8 : 0) | (p.hazard ? 16 : 0) |
      (((p.indicator ?? 0) + 1) << 5) | (p.hornType === 'flat' ? 0x80 : 0)
    const x = clamp24(p.x * 100)
    const z = clamp24(p.z * 100)
    const y = Math.max(-32768, Math.min(32767, Math.round(p.y * 10))) & 0xffff
    const turns = ((p.h / (Math.PI * 2)) % 1 + 1) % 1
    const h = Math.round(turns * 65535)
    const v = Math.max(-32768, Math.min(32767, Math.round(p.v * 100))) & 0xffff
    u32[w] = (p.id & 0xffffff) | (flags << 24)
    u32[w + 1] = x | ((z & 0xff) << 24)
    u32[w + 2] = (z >> 8) | (y << 16)
    u32[w + 3] = h | (v << 16)
    w += 4
  }
  return buf
}

/** 遠方の圧縮形式（版2・1人11バイト）。形式は protocol.ts の decodePlayersFar 参照 */
function encodeFarCompact(players: RemotePlayer[]): ArrayBuffer {
  const buf = new ArrayBuffer(HEADER + players.length * FAR_RECORD_V2)
  const u8 = new Uint8Array(buf)
  const i8 = new Int8Array(buf)
  const dv = new DataView(buf)
  u8[0] = MSG_PLAYERS_FAR
  u8[1] = 2
  dv.setUint16(2, Math.min(65535, players.length), true)
  dv.setUint16(4, Math.min(65535, players.length), true)
  const put24 = (o: number, v: number) => {
    const n = Math.max(-0x800000, Math.min(0x7fffff, Math.round(v))) & 0xffffff
    u8[o] = n
    u8[o + 1] = n >> 8
    u8[o + 2] = n >> 16
  }
  let o = HEADER
  for (const p of players) {
    put24(o, p.id)
    put24(o + 3, p.x * 100)
    put24(o + 6, p.z * 100)
    const turns = ((p.h / (Math.PI * 2)) % 1 + 1) % 1
    u8[o + 9] = Math.round(turns * 255)
    i8[o + 10] = Math.max(-127, Math.min(127, Math.round(p.v * 2)))
    o += FAR_RECORD_V2
  }
  return buf
}

function encodeFar(players: RemotePlayer[]): ArrayBuffer {
  const buf = new ArrayBuffer(HEADER + players.length * FAR_RECORD)
  const u8 = new Uint8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  u8[0] = MSG_PLAYERS_FAR
  u16[1] = Math.min(65535, players.length)
  u16[2] = Math.min(65535, players.length)
  let o = HEADER
  for (const p of players) {
    const w = o >> 2
    u32[w] = p.id
    f32[w + 1] = p.x
    f32[w + 2] = p.z
    const turns = ((p.h / (Math.PI * 2)) % 1 + 1) % 1
    u16[(o >> 1) + 6] = Math.round(turns * 65535)
    new Int8Array(buf)[o + 14] = Math.max(-127, Math.min(127, Math.round(p.v * 2)))
    o += FAR_RECORD
  }
  return buf
}

const cellKey = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)

export interface NearResult {
  buf: ArrayBuffer
  /** 近傍に入った相手の id（静的情報の差分確認用） */
  ids: number[]
  count: number
}

/**
 * 近傍一覧の符号化器。プレイヤーを1000m格子に振り分け、受信側の250m格子ごとに
 * 近傍バイナリを1回だけ作って使い回す。
 * 使い方: tick ごとに begin(players) → 送信する受信者について near(x, z, watchId)
 */
export class PlayerDistributor {
  private buckets = new Map<number, RemotePlayer[]>()
  private cache = new Map<number, NearResult>()
  private cacheCompact = new Map<number, NearResult>()
  private byId = new Map<number, RemotePlayer>()
  private total = 0
  private farCache: ArrayBuffer | null = null
  private farCacheCompact: ArrayBuffer | null = null
  private players: RemotePlayer[] = []

  begin(players: RemotePlayer[]): void {
    this.players = players
    this.total = players.length
    this.buckets.clear()
    this.cache.clear()
    this.cacheCompact.clear()
    this.byId.clear()
    this.farCache = null
    this.farCacheCompact = null
    for (const p of players) {
      this.byId.set(p.id, p)
      const key = cellKey(Math.floor(p.x / 1000), Math.floor(p.z / 1000))
      const b = this.buckets.get(key)
      if (b) b.push(p)
      else this.buckets.set(key, [p])
    }
  }

  private nearList(cx: number, cz: number): RemotePlayer[] {
    const r = PLAYER_NEAR_M + Math.ceil((PLAYER_CELL_M / 2) * Math.SQRT2)
    const r2 = r * r
    const list: RemotePlayer[] = []
    const bx0 = Math.floor((cx - r) / 1000)
    const bx1 = Math.floor((cx + r) / 1000)
    const bz0 = Math.floor((cz - r) / 1000)
    const bz1 = Math.floor((cz + r) / 1000)
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let bz = bz0; bz <= bz1; bz++) {
        const b = this.buckets.get(cellKey(bx, bz))
        if (!b) continue
        for (const p of b) {
          const dx = p.x - cx
          const dz = p.z - cz
          if (dx * dx + dz * dz <= r2) list.push(p)
        }
      }
    }
    if (list.length > PLAYER_NEAR_MAX) {
      // イベント集中等: 近い順に上限まで残す（遠い相手は遠方一覧で地図には出る）
      list.sort((a, b) => (a.x - cx) ** 2 + (a.z - cz) ** 2 - ((b.x - cx) ** 2 + (b.z - cz) ** 2))
      list.length = PLAYER_NEAR_MAX
    }
    return list
  }

  /** 受信者（x, z）向けの近傍バイナリ。watchId の相手は距離によらず含める。compact は圧縮形式（版2） */
  near(x: number, z: number, watchId: number | null, compact = false): NearResult {
    const cellX = Math.floor(x / PLAYER_CELL_M)
    const cellZ = Math.floor(z / PLAYER_CELL_M)
    const key = cellKey(cellX, cellZ)
    const cache = compact ? this.cacheCompact : this.cache
    const encode = compact ? encodeNearCompact : encodeNear
    let result = cache.get(key)
    if (!result) {
      const list = this.nearList((cellX + 0.5) * PLAYER_CELL_M, (cellZ + 0.5) * PLAYER_CELL_M)
      result = { buf: encode(list, this.total), ids: list.map((p) => p.id), count: list.length }
      cache.set(key, result)
    }
    if (watchId === null || result.ids.includes(watchId)) return result
    const target = this.byId.get(watchId)
    if (!target) return result
    // 遠くの対象だけを足した版をその場で作る（追従・視点は少数なので毎tick作ってよい）
    const cx = (cellX + 0.5) * PLAYER_CELL_M
    const cz = (cellZ + 0.5) * PLAYER_CELL_M
    const list = this.nearList(cx, cz)
    list.push(target)
    return { buf: encode(list, this.total), ids: [...result.ids, watchId], count: list.length }
  }

  /** id からプレイヤーを引く（静的情報の差分送信用） */
  get(id: number): RemotePlayer | undefined {
    return this.byId.get(id)
  }

  /** 遠方一覧バイナリ（全員分）。同じ tick 内では使い回す。compact は圧縮形式（版2） */
  far(compact = false): ArrayBuffer {
    if (compact) {
      if (this.farCacheCompact === null) this.farCacheCompact = encodeFarCompact(this.players)
      return this.farCacheCompact
    }
    if (this.farCache === null) this.farCache = encodeFar(this.players)
    return this.farCache
  }

  /** 旧方式（全員フル・毎tick）のメッセージ。古いクライアント向けと計測用 */
  legacyMessage(): string {
    return JSON.stringify({ t: 'players', list: this.players })
  }
}

/**
 * 交通シミュレーションの LOD 基準点（focus）を格子で重複除去する。
 * 1000人が同じ場所に集まっても基準点は格子数ぶんまで減る。
 * 戻り値は件数（out は使い回す）。
 */
export function dedupeFocus(
  points: { x: number; z: number }[],
  out: { x: number; z: number }[],
  seen: Set<number>,
): number {
  seen.clear()
  let n = 0
  for (const p of points) {
    const key = cellKey(Math.floor(p.x / FOCUS_CELL_M), Math.floor(p.z / FOCUS_CELL_M))
    if (seen.has(key)) continue
    seen.add(key)
    if (n < out.length) {
      out[n].x = p.x
      out[n].z = p.z
    } else {
      out.push({ x: p.x, z: p.z })
    }
    n++
  }
  out.length = n
  return n
}

/**
 * 通信量の上限（自宅サーバーの共用1Gbps回線を守るため）。
 * 同時接続1000人でサーバー送信800Mbps程度（1人あたり100KB/秒）に収める設計で、
 * MOB スナップショットは1人あたり平均 MOB_BYTES_PER_SEC_MAX を上限に配信間隔を落とす。
 * 通常（半径内に数百台）では上限に触れず、イベント集中＋大渋滞で半径内に
 * 数千台いる相手だけ間隔が伸びる（補間・先読みで滑らかさは保つ）
 */
export const MOB_BYTES_PER_SEC_MAX = 40_000
/** MOB 配信間隔（tick。10tick=1秒）。人数が多いときは位相をずらして2.5Hzまで落とし、
 *  前回のスナップショットが大きい相手はさらに落として平均送信量を上限に収める */
export function mobIntervalTicks(players: number, lastBytes: number): number {
  const base = players > 200 ? 4 : 2
  if (lastBytes <= 0) return base
  // 上限に収まる間隔（tick）。0.625Hz（16tick）よりは落とさない
  const need = Math.ceil((lastBytes * 10) / MOB_BYTES_PER_SEC_MAX)
  return Math.min(16, Math.max(base, need))
}
/** 近傍プレイヤーの配信間隔（tick）。近傍が多い相手ほど落とす（補間で滑らかに見せる） */
export function nearIntervalTicks(nearCount: number): number {
  return nearCount > 120 ? 5 : nearCount > 40 ? 2 : 1
}

/** MOB 配信半径の段（画質プリセットの mobRadius に対応）。申告値を切り上げる */
export const MOB_RADIUS_TIERS = [500, 700, 1100, 1500] as const
export function mobRadiusTier(requested: unknown): number {
  const n = typeof requested === 'number' && Number.isFinite(requested) ? requested : 1500
  for (const t of MOB_RADIUS_TIERS) if (n <= t) return t
  return 1500
}
