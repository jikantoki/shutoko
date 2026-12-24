/**
 * 道路網イメージ（@shutoko/shared/simnet）のファイルキャッシュ。
 *
 * - 置き場は SIM_CACHE_DIR。地図データ（DATA_DIR）は読み取り専用なので、そこへは書かない
 * - ファイル名と中のヘッダーに生成条件の識別子を持つ。入力データ・生成処理・形式・Node のどれかが
 *   変われば別のファイルになるので、古いキャッシュを誤って読むことはなく、
 *   新旧のサーバーが同時に動いていても互いのキャッシュを壊さない
 * - 書き込みは一時ファイル → fsync → rename。途中で止まったファイルは正式な名前にならない
 * - 読めない・壊れている・書けないときは理由を返すだけで、起動は続けられる
 */
import {
  closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, statSync, statfsSync, unlinkSync, utimesSync, writeFileSync, writeSync,
} from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  SIM_IMAGE_VERSION, SimImageError, openSimImage, packSimImage, readSimImageHeader, readSimImagePrefix,
  type SimImage, type SimImageHeader,
} from '@shutoko/shared/simnet'

const PREFIX = 'simnet-'
/** いまのキャッシュのほかに残す数（blue-green の旧版・切り戻し用） */
const KEEP_OTHERS = 2
/** 書きかけの一時ファイルを、もう書き手がいないとみなすまでの時間 */
const STALE_TMP_MS = 60 * 60 * 1000

const crc = (data: Uint8Array): number => crc32(data)

/** キャッシュの置き場。空文字・0・off なら使わない（null） */
export function simCacheDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.SIM_CACHE_DIR
  if (raw === undefined) return join(tmpdir(), 'shutoko-sim-cache')
  const v = raw.trim()
  return v === '' || v === '0' || v.toLowerCase() === 'off' ? null : resolve(v)
}

/**
 * 生成処理の識別子。イメージを作るコード（buildSimImage.ts と、そこから読み込まれる全ファイル）の
 * 中身から作る。手で版を上げ忘れて、古い規則で作ったキャッシュを使い続けることを防ぐ。
 * 計算関数の丸めは V8 の版で変わりうるので、その版も含める
 */
export function generatorId(): string {
  const simnet = fileURLToPath(import.meta.resolve('@shutoko/shared/simnet'))
  // イベント候補の地域判定は simnet の外（呼び出し側から渡す）なので、別に加える
  const entries = [simnet, join(dirname(simnet), '..', 'buildingCoverage.ts')]
  const hash = createHash('sha256')
  const seen = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/from\s+'(\.[^']+)'/g)) visit(join(dirname(file), m[1]))
  }
  for (const file of entries) visit(file)
  for (const file of [...seen].sort()) {
    hash.update(basename(file)).update('\0').update(readFileSync(file)).update('\0')
  }
  return `${hash.digest('hex').slice(0, 24)}-v8.${process.versions.v8}`
}

export interface SimCacheKey {
  id: string
  parts: Record<string, string>
}

/** 生成条件（入力データと生成処理）から識別子を作る */
export function simCacheKey(inputs: Record<string, Uint8Array | null>, generator = generatorId()): SimCacheKey {
  const parts: Record<string, string> = { format: String(SIM_IMAGE_VERSION), generator }
  for (const [name, data] of Object.entries(inputs)) {
    parts[name] = data ? `${data.length}:${createHash('sha256').update(data).digest('hex')}` : 'none'
  }
  const id = createHash('sha256').update(JSON.stringify(Object.entries(parts).sort())).digest('hex').slice(0, 20)
  return { id, parts }
}

export const simCacheFile = (dir: string, key: SimCacheKey): string => join(dir, `${PREFIX}${key.id}.bin`)

function readFully(fd: number, into: Uint8Array, position: number): void {
  let done = 0
  while (done < into.length) {
    const n = readSync(fd, into, done, Math.min(into.length - done, 64 << 20), position + done)
    if (n <= 0) throw new SimImageError('ファイルが途中で切れています')
    done += n
  }
}

function readHeader(fd: number, size: number): SimImageHeader {
  const prefix = new Uint8Array(32)
  if (size < prefix.length) throw new SimImageError('ファイルが短すぎます')
  readFully(fd, prefix, 0)
  const { headerEnd, total } = readSimImagePrefix(prefix)
  if (total !== size) throw new SimImageError(`長さが合いません（${size} / ${total}）`)
  const head = new Uint8Array(headerEnd)
  readFully(fd, head, 0)
  return readSimImageHeader(head, crc)
}

const sameKey = (header: SimImageHeader, key: SimCacheKey): boolean => {
  const a = header.key ?? {}
  const names = new Set([...Object.keys(a), ...Object.keys(key.parts)])
  for (const n of names) if (a[n] !== key.parts[n]) return false
  return true
}

export type SimCacheLoad = { image: SimImage; bytes: number } | { image: null; reason: string }

/**
 * キャッシュを読む。生成条件・長さ・全区画の検査値を確かめ、1つでも合わなければ使わない。
 * shared にすると SharedArrayBuffer へ読む（別スレッドが写しを作らずに使える）
 */
export function loadSimCache(dir: string, key: SimCacheKey, shared = false): SimCacheLoad {
  const file = simCacheFile(dir, key)
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch (e) {
    return { image: null, reason: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'まだありません' : `開けません: ${(e as Error).message}` }
  }
  try {
    const size = fstatSync(fd).size
    if (!sameKey(readHeader(fd, size), key)) return { image: null, reason: '生成条件が一致しません' }
    // 共有プールや 0 埋めを避け、ファイルと同じ大きさの専用領域へ直接読む（以後はビューを張るだけ）
    const buffer = shared ? new SharedArrayBuffer(size) : (Buffer.allocUnsafeSlow(size).buffer as ArrayBuffer)
    readFully(fd, new Uint8Array(buffer), 0)
    const { image } = openSimImage(buffer, crc)
    try {
      const now = new Date()
      utimesSync(file, now, now) // 掃除で「最近使ったもの」を残すための印
    } catch { /* 読み取り専用でも読めれば十分 */ }
    return { image, bytes: size }
  } catch (e) {
    return { image: null, reason: `使えません: ${(e as Error).message}` }
  } finally {
    closeSync(fd)
  }
}

/** 置き場を用意する。親フォルダがあるときは1段だけ作る（/proc など特殊な場所で再帰作成が終わらないのを避ける） */
function ensureDir(dir: string): void {
  if (existsSync(dir)) return
  if (existsSync(dirname(dir))) mkdirSync(dir)
  else mkdirSync(dir, { recursive: true })
}

const freeBytes = (dir: string): number => {
  try {
    const fs = statfsSync(dir)
    return fs.bavail * fs.bsize
  } catch {
    return Infinity // 調べられない環境では、書いてみて判断する
  }
}

/**
 * キャッシュを書けそうか、時間のかかる構築の前に確かめる。書けなければ理由を返す。
 * inputBytes（network.bin の大きさ）からイメージの大きさを見積もる（一都三県で 77MB → 660MB）
 */
export function probeSimCacheDir(dir: string, inputBytes: number): string | null {
  const probe = join(dir, `.${PREFIX}probe.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    ensureDir(dir)
    const need = inputBytes * 9 + (64 << 20)
    const free = freeBytes(dir)
    if (free < need) return `空き容量が足りません（必要 約${Math.ceil(need / 1048576)}MB・空き 約${Math.floor(free / 1048576)}MB）`
    writeFileSync(probe, 'ok', { flag: 'wx' })
    unlinkSync(probe)
    return null
  } catch (e) {
    return (e as Error).message
  }
}

export type SimCacheSave = { ok: true; file: string; bytes: number } | { ok: false; reason: string }

/** キャッシュを書く。失敗しても例外は投げない（起動は続けられる） */
export function saveSimCache(dir: string, key: SimCacheKey, image: SimImage): SimCacheSave {
  const file = simCacheFile(dir, key)
  const tmp = join(dir, `.${PREFIX}${key.id}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  let fd = -1
  try {
    ensureDir(dir)
    const need = Object.values(image.sections).reduce((sum, a) => sum + a.byteLength, 0)
    const free = freeBytes(dir)
    if (free < need * 1.1 + (64 << 20)) return { ok: false, reason: `空き容量が足りません（必要 約${Math.ceil(need / 1048576)}MB・空き 約${Math.floor(free / 1048576)}MB）` }
    fd = openSync(tmp, 'wx', 0o644)
    let bytes = 0
    for (const part of packSimImage(image, key.parts, crc)) {
      for (let o = 0; o < part.length;) o += writeSync(fd, part, o, Math.min(part.length - o, 64 << 20))
      bytes += part.length
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = -1
    renameSync(tmp, file) // 同時に作った別プロセスがあっても、中身は同じなので後勝ちでよい
    try {
      const d = openSync(dir, 'r')
      try { fsyncSync(d) } finally { closeSync(d) }
    } catch { /* フォルダの fsync に対応しない環境 */ }
    return { ok: true, file, bytes }
  } catch (e) {
    return { ok: false, reason: (e as Error).message }
  } finally {
    if (fd >= 0) try { closeSync(fd) } catch { /* 既に閉じている */ }
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 次の起動の掃除に任せる */ }
  }
}

/** 使われなくなったキャッシュと、書きかけのまま残った一時ファイルを消す。消した名前を返す */
export function cleanSimCache(dir: string, keep: SimCacheKey | null, others = KEEP_OTHERS): string[] {
  const removed: string[] = []
  try {
    const current = keep ? basename(simCacheFile(dir, keep)) : null
    const files: { name: string; at: number }[] = []
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(PREFIX) && !name.startsWith(`.${PREFIX}`)) continue
      const at = statSync(join(dir, name)).mtimeMs
      if (name.endsWith('.tmp')) {
        if (Date.now() - at > STALE_TMP_MS) {
          rmSync(join(dir, name), { force: true })
          removed.push(name)
        }
      } else if (name.endsWith('.bin') && name !== current) files.push({ name, at })
    }
    files.sort((a, b) => b.at - a.at)
    for (const f of files.slice(others)) {
      rmSync(join(dir, f.name), { force: true })
      removed.push(f.name)
    }
  } catch { /* 掃除できなくても起動には影響しない */ }
  return removed
}

export interface SimCacheEntry {
  name: string
  bytes: number
  usedAt: Date
  /** いまの入力データ・生成処理に合うか */
  current: boolean
  header: SimImageHeader | null
  problem: string | null
}

/** 置き場にあるキャッシュの一覧（ヘッダーだけを見る） */
export function listSimCache(dir: string, key: SimCacheKey | null): SimCacheEntry[] {
  if (!existsSync(dir)) return []
  const out: SimCacheEntry[] = []
  for (const name of readdirSync(dir).filter((n) => n.startsWith(PREFIX) && n.endsWith('.bin'))) {
    const path = join(dir, name)
    const st = statSync(path)
    let header: SimImageHeader | null = null
    let problem: string | null = null
    try {
      const fd = openSync(path, 'r')
      try { header = readHeader(fd, st.size) } finally { closeSync(fd) }
    } catch (e) {
      problem = (e as Error).message
    }
    out.push({ name, bytes: st.size, usedAt: st.mtime, current: !!header && !!key && sameKey(header, key), header, problem })
  }
  return out.sort((a, b) => b.usedAt.getTime() - a.usedAt.getTime())
}
