/**
 * 交通データ・プレイヤー情報の入手先。
 *
 * - RemoteConnection: 自宅サーバー（Docker）に WebSocket でつなぐ（マルチプレイ）
 * - LocalConnection : ブラウザ内の Web Worker でシミュレーション（オフライン・1人用）
 *
 * どちらも同じ形で使えるようにしてある。
 */
import { decodeTraffic, CongestionDecoder, decodePlayersNear, decodePlayersFar, MSG_CONGESTION, MSG_PLAYERS_NEAR, MSG_PLAYERS_FAR, PROTOCOL_VERSION, WindModel, WeatherModel, sanitizeWeatherKind, type CongestionSegment, type WindState, type WeatherKind, type CarModel, type CarOptions, type Plate, type PlayerState, type RemotePlayer, type FarPlayer, type PlayerMeta, type ServerMessage, type ServerEvent, type SignalUpdate, sanitizeUserId, type TrafficSnapshot, type RoadNetwork } from '@shutoko/shared'
import { classifyClose, maintenanceText, serverRequiresUpdate, updateRequiredText, type ConnectionState } from '../connectionStatus.ts'
import { platformKind } from '../../platform.ts'
import { NetStatsMeter, type NetStatsSample } from '../netStats.ts'

export type { ConnectionState }

export interface Connection {
  readonly mode: 'online' | 'offline'
  onTraffic: (snap: TrafficSnapshot) => void
  /** 渋滞区間（2秒ごと。古いサーバーでは呼ばれない） */
  onCongestion: (segs: CongestionSegment[]) => void
  onPlayers: (list: RemotePlayer[], total?: number) => void
  /** 全プレイヤーの軽い位置（2秒ごと。2段配信のサーバーだけ） */
  onPlayersFar: (list: FarPlayer[], total?: number) => void
  /** プレイヤーの静的情報の差分（2段配信のサーバーだけ） */
  onPlayersMeta: (list: PlayerMeta[]) => void
  /** 信号優先制御で変化した交差点の実効信号 */
  onSignals: (list: SignalUpdate[]) => void
  /** 全プレイヤー向けテキストチャットが届いたとき */
  onChat: (name: string, userId: string | undefined, text: string, admin?: boolean) => void
  /** 管理画面・イベント報酬でコイン増減が届いたとき */
  onCoinAdjust: (delta: number, balance: number | undefined, reason?: 'admin' | 'event') => void
  /** サーバー抜き打ちイベントの開催・途中参加の通知 */
  onEvent: (event: ServerEvent, achieved: boolean, jumped: boolean) => void
  /** サーバー抜き打ちイベントの終了 */
  onEventEnd: (id: number, reward: number, achievedCount: number) => void
  /** 接続状態。detail はメンテナンス中・更新案内などの表示文（通常時は空） */
  onStatus: (status: ConnectionState, myId?: number, detail?: string) => void
  /** サーバーから時刻が届いたとき（オフラインでは呼ばれない） */
  onTime: (hour: number, rate: number) => void
  /** 風（1秒ごと。オンラインはサーバーの風、オフラインはブラウザ内で動かす風） */
  onWind: (w: WindState) => void
  /** 天気（1秒ごと。オンラインはサーバーの天気、オフラインはブラウザ内で決める天気） */
  onWeather: (w: WeatherKind) => void
  sendState(s: PlayerState): void
  sendPlate(name: string, model: CarModel, plate: Plate, color: string, opts: CarOptions): void
  /** 画質の MOB 表示距離をサーバーへ知らせる（見えない範囲の MOB を送らせない） */
  setMobRadius(m: number): void
  /** 追従・視点の対象をサーバーへ知らせる（距離によらず近傍扱いで受け取る） */
  sendWatch(id: number | null): void
  setTrafficCount(n: number): void
  /** MOB の車を押した（車の番号、進む向きの速度の変化 m/s・位置の変化 m） */
  sendPush(id: number, dv: number, ds: number): void
  /** 自動運転の信号優先要求（進入エッジ・停止線までの距離m・到着予測秒） */
  sendSignalRequest(edge: number, dist: number, eta: number): void
  /** 信号優先の解放（通過・解除） */
  sendSignalRelease(): void
  /** 全プレイヤー向けテキストチャットを送る。送れたら true（オフライン・未接続は false） */
  sendChat(text: string): boolean
  /** 地図ジャンプをしたことを知らせる（イベント対象外の判定用） */
  sendJumped(): void
  /** WebSocket 通信量（バイト/秒）。1秒未満の間隔・オフラインでは null */
  sampleNetStats(nowMs: number): NetStatsSample | null
  close(): void
}

export class RemoteConnection implements Connection {
  readonly mode = 'online' as const
  onTraffic: (snap: TrafficSnapshot) => void = () => {}
  onCongestion: (segs: CongestionSegment[]) => void = () => {}
  onPlayers: (list: RemotePlayer[], total?: number) => void = () => {}
  onPlayersFar: (list: FarPlayer[], total?: number) => void = () => {}
  onPlayersMeta: (list: PlayerMeta[]) => void = () => {}
  /** 静的情報の保管（近傍バイナリの復元用） */
  private meta = new Map<number, PlayerMeta>()
  /** 渋滞情報の差分復元（圧縮形式） */
  private congestionDecoder = new CongestionDecoder()
  private mobRadius = 1500
  private watchId: number | null = null
  onSignals: (list: SignalUpdate[]) => void = () => {}
  onChat: (name: string, userId: string | undefined, text: string, admin?: boolean) => void = () => {}
  onCoinAdjust: (delta: number, balance: number | undefined, reason?: 'admin' | 'event') => void = () => {}
  onEvent: (event: ServerEvent, achieved: boolean, jumped: boolean) => void = () => {}
  onEventEnd: (id: number, reward: number, achievedCount: number) => void = () => {}
  onStatus: (status: ConnectionState, myId?: number, detail?: string) => void = () => {}
  onTime: (hour: number, rate: number) => void = () => {}
  onWind: (w: WindState) => void = () => {}
  onWeather: (w: WeatherKind) => void = () => {}
  private ws: WebSocket | null = null
  private closed = false
  private retry = 0
  /** welcome を受けてオンラインになったことがあるか（切断時の文面の出し分け） */
  private wasOnline = false
  /** 規格不一致・ログイン必須・管理者切断で止めたか（再接続しても直らない） */
  private stopped = false
  /** 形式の合わない受信が続いた回数（規格不一致の判定用） */
  private badMessages = 0
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  /** 性能表示用の WebSocket 送受信ペイロード計測（再接続しても継続） */
  private netStats = new NetStatsMeter(performance.now())

  constructor(
    private url: string,
    private name: string,
    private model: CarModel,
    private plate: Plate,
    private color: string,
    private opts: CarOptions,
    private token = '',
    mobRadius = 1500,
    /** 圧縮形式の交通データ（次のエッジ）の復元に使う道路網 */
    private net?: RoadNetwork,
  ) {
    this.mobRadius = mobRadius
    this.open()
  }

  /** 規格が合わないため更新を促して止める（再接続しても直らない） */
  private stopForUpdate(serverProtocol?: number, minProtocol?: number): void {
    this.stopped = true
    if (this.connectTimer) clearTimeout(this.connectTimer)
    this.onStatus('update-required', undefined, updateRequiredText(platformKind(), serverProtocol, minProtocol))
    this.ws?.close()
  }

  private open(): void {
    if (this.stopped) return
    // 初回だけ「接続中…」。一度失敗したらメンテナンス中表示のまま再接続を続ける
    if (this.retry === 0 && !this.wasOnline) this.onStatus('connecting')
    const ws = new WebSocket(this.url)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    // 開いても welcome が来ない（サーバーが応答していない・形式が違う）場合は
    // 固まって見えないよう打ち切って、メンテナンス中として再接続する
    if (this.connectTimer) clearTimeout(this.connectTimer)
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && !this.wasOnline) ws.close()
    }, 10000)
    ws.onopen = () => {
      this.sendJson(ws, { t: 'hello', name: this.name, model: this.model, plate: this.plate, color: this.color, opts: this.opts, congestion: true, signals: true, chat: true, event: true, playersTier: true, compact: true, mobRadius: this.mobRadius, token: this.token, protocol: PROTOCOL_VERSION })
      if (this.watchId !== null) this.sendJson(ws, { t: 'watch', id: this.watchId })
    }
    ws.onmessage = (ev) => {
      this.netStats.recordReceived(ev.data)
      try {
        if (ev.data instanceof ArrayBuffer) {
          // 先頭バイトで交通（1）・渋滞（2）・近傍プレイヤー（3）・遠方プレイヤー（4）を見分ける
          const kind = new Uint8Array(ev.data)[0]
          if (kind === MSG_CONGESTION) this.onCongestion(this.congestionDecoder.apply(ev.data))
          else if (kind === MSG_PLAYERS_NEAR) {
            const { list, total } = decodePlayersNear(ev.data, this.meta)
            this.onPlayers(list, total)
          } else if (kind === MSG_PLAYERS_FAR) {
            const { list, total } = decodePlayersFar(ev.data)
            this.onPlayersFar(list, total)
          } else this.onTraffic(decodeTraffic(ev.data, this.net))
          this.badMessages = 0
          return
        }
        const msg = JSON.parse(ev.data as string) as ServerMessage
        if (msg.t === 'updateRequired') {
          // 通信はできているが規格が合わない。メンテナンス中ではなく更新を促す
          this.stopForUpdate(msg.protocol, msg.minProtocol)
          return
        }
        if (msg.t === 'welcome') {
          // 版数を返さない古いサーバーは版数1相当で互換。最低対応版数が
          // 自分より新しい場合だけ更新が必要（通常はサーバー側で先に拒否される）
          if (serverRequiresUpdate(msg.protocol, msg.minProtocol)) {
            this.stopForUpdate(msg.protocol, msg.minProtocol)
            return
          }
          this.retry = 0
          this.wasOnline = true
          if (this.connectTimer) clearTimeout(this.connectTimer)
          this.onStatus('online', msg.id, '')
        }
        else if (msg.t === 'players') this.onPlayers(msg.list, msg.total)
        else if (msg.t === 'playersMeta') {
          for (const m of msg.list) {
            const prev = this.meta.get(m.id)
            // 軽い差分（ナンバーなし）で、既に持っているナンバー・装備を消さない
            this.meta.set(m.id, prev && !m.plate ? { ...prev, ...m, plate: prev.plate, opts: prev.opts } : m)
          }
          this.onPlayersMeta(msg.list)
        }
        else if (msg.t === 'signals') this.onSignals(msg.list)
        else if (msg.t === 'chat') this.onChat(msg.name, sanitizeUserId(msg.userId), msg.text, msg.admin === true)
        else if (msg.t === 'coinAdjust') this.onCoinAdjust(msg.delta, msg.balance, msg.reason)
        else if (msg.t === 'event') this.onEvent(msg.event, msg.achieved === true, msg.jumped === true)
        else if (msg.t === 'eventEnd') this.onEventEnd(msg.id, msg.reward, msg.achievedCount)
        else if (msg.t === 'time') this.onTime(msg.hour, msg.rate)
        else if (msg.t === 'wind') this.onWind({ dir: msg.dir, speed: msg.speed, gust: msg.gust })
        else if (msg.t === 'weather') {
          const w = sanitizeWeatherKind(msg.weather)
          if (w) this.onWeather(w)
        }
        this.badMessages = 0
      } catch (e) {
        // 形式の合わない受信が続く場合は規格不一致として更新を促す
        // （1回だけの壊れたデータでは止めない）
        console.warn('[接続] 形式の合わないデータを受け取りました', e)
        if (++this.badMessages >= 3) this.stopForUpdate()
      }
    }
    ws.onclose = (ev) => {
      if (this.connectTimer) clearTimeout(this.connectTimer)
      if (this.closed || this.stopped) return
      const c = classifyClose(ev.code, this.wasOnline)
      if (!c.retry) {
        // ログイン必須・管理者切断・規格不一致は再接続しても直らないので止める
        this.stopped = true
        this.onStatus(c.state, undefined, c.state === 'update-required' ? updateRequiredText(platformKind()) : c.reason)
        return
      }
      // サーバーと通信できない間は「メンテナンス中」と出し、間隔をあけて再接続する
      this.wasOnline = false
      this.onStatus('maintenance', undefined, maintenanceText(c.reason))
      const wait = Math.min(10000, 1000 * 2 ** this.retry++)
      setTimeout(() => !this.closed && this.open(), wait)
    }
  }

  /** JSON を送り、性能表示用にペイロード量を数える */
  private sendJson(ws: WebSocket, value: unknown): void {
    const text = JSON.stringify(value)
    ws.send(text)
    this.netStats.recordSent(text)
  }

  sampleNetStats(nowMs: number): NetStatsSample | null {
    return this.netStats.sample(nowMs)
  }

  sendState(s: PlayerState): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'state', s })
  }

  sendPlate(name: string, model: CarModel, plate: Plate, color: string, opts: CarOptions): void {
    this.name = name
    this.model = model
    this.plate = plate
    this.color = color
    this.opts = opts
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'plate', name, model, plate, color, opts, mobRadius: this.mobRadius })
  }

  setTrafficCount(): void {
    // 台数はサーバー側（TRAFFIC_COUNT）で決める
  }

  setMobRadius(m: number): void {
    if (m === this.mobRadius) return
    this.mobRadius = m
    // plate メッセージに相乗りして知らせる（名前等は現在値を送り直すだけ）
    if (this.ws?.readyState === WebSocket.OPEN)
      this.sendJson(this.ws, { t: 'plate', name: this.name, model: this.model, plate: this.plate, color: this.color, opts: this.opts, mobRadius: m })
  }

  sendWatch(id: number | null): void {
    this.watchId = id
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'watch', id })
  }

  sendPush(id: number, dv: number, ds: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'push', id, dv, ds })
  }

  sendSignalRequest(edge: number, dist: number, eta: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'sigReq', edge, dist, eta })
  }

  sendSignalRelease(): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'sigRel' })
  }

  sendChat(text: string): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.sendJson(this.ws, { t: 'chat', text })
    return true
  }

  sendJumped(): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendJson(this.ws, { t: 'jumped' })
  }

  close(): void {
    this.closed = true
    if (this.connectTimer) clearTimeout(this.connectTimer)
    this.ws?.close()
  }
}

export class LocalConnection implements Connection {
  readonly mode = 'offline' as const
  onTraffic: (snap: TrafficSnapshot) => void = () => {}
  onCongestion: (segs: CongestionSegment[]) => void = () => {}
  onPlayers: (list: RemotePlayer[], total?: number) => void = () => {}
  onPlayersFar: (list: FarPlayer[], total?: number) => void = () => {}
  onPlayersMeta: (list: PlayerMeta[]) => void = () => {}
  onSignals: (list: SignalUpdate[]) => void = () => {}
  onChat: (name: string, userId: string | undefined, text: string, admin?: boolean) => void = () => {}
  onCoinAdjust: (delta: number, balance: number | undefined, reason?: 'admin' | 'event') => void = () => {}
  onEvent: (event: ServerEvent, achieved: boolean, jumped: boolean) => void = () => {}
  onEventEnd: (id: number, reward: number, achievedCount: number) => void = () => {}
  onStatus: (status: ConnectionState, myId?: number, detail?: string) => void = () => {}
  onTime: (hour: number, rate: number) => void = () => {}
  onWind: (w: WindState) => void = () => {}
  onWeather: (w: WeatherKind) => void = () => {}
  private worker: Worker
  private congestionDecoder = new CongestionDecoder()
  private wind = new WindModel()
  private weather = new WeatherModel()
  private windTimer: ReturnType<typeof setInterval>

  constructor(networkUrl: string, count: number) {
    this.worker = new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (ev: MessageEvent<ArrayBuffer | { type: 'signals'; list: SignalUpdate[] }>) => {
      if (!(ev.data instanceof ArrayBuffer)) {
        if (ev.data.type === 'signals') this.onSignals(ev.data.list)
        return
      }
      if (new Uint8Array(ev.data)[0] === MSG_CONGESTION) this.onCongestion(this.congestionDecoder.apply(ev.data))
      else this.onTraffic(decodeTraffic(ev.data))
    }
    this.worker.postMessage({ type: 'init', networkUrl: new URL(networkUrl, location.href).href, count })
    queueMicrotask(() => {
      this.onStatus('offline')
      this.onWind(this.wind.state)
      this.onWeather(this.weather.state.weather)
    })
    // 1人用でもサーバーと同じ気まぐれな風と天気にする
    this.windTimer = setInterval(() => {
      this.wind.step(1)
      this.onWind(this.wind.state)
      this.weather.step(1)
      this.onWeather(this.weather.state.weather)
    }, 1000)
  }

  sendState(s: PlayerState): void {
    const ghost = s.e !== undefined && s.s !== undefined && s.l !== undefined ? { edge: s.e, s: s.s, lanePos: s.l, v: s.v } : null
    this.worker.postMessage({ type: 'player', x: s.x, z: s.z, ghost })
  }

  sendPlate(): void {
    // 1人用なので送る相手はいない
  }

  setMobRadius(): void {
    // 1人用なので送る相手はいない
  }

  sendWatch(): void {
    // 1人用なので送る相手はいない
  }

  setTrafficCount(n: number): void {
    this.worker.postMessage({ type: 'count', count: n })
  }

  sendPush(id: number, dv: number, ds: number): void {
    this.worker.postMessage({ type: 'push', id, dv, ds })
  }

  sendSignalRequest(edge: number, dist: number, eta: number): void {
    this.worker.postMessage({ type: 'sigReq', edge, dist, eta })
  }

  sendSignalRelease(): void {
    this.worker.postMessage({ type: 'sigRel' })
  }

  sendChat(): boolean {
    // 1人用なので送る相手はいない
    return false
  }

  sendJumped(): void {
    // 1人用ではイベントは開催されない
  }

  sampleNetStats(): NetStatsSample | null {
    // 1人用ではサーバーとの WebSocket 通信はない
    return null
  }

  close(): void {
    clearInterval(this.windTimer)
    this.worker.terminate()
  }
}
