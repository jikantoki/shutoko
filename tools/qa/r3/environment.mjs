/** 実行環境の記録と、ソフトウェア描画の検出 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { REPO_ROOT } from './paths.mjs'

const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|warp\b|microsoft basic/i

/** WebGL レンダラ名がソフトウェア描画か。名前が取れなければ null（不明を実GPU扱いしない） */
export function isSoftwareRenderer(name) {
  return name ? SOFTWARE.test(name) : null
}

const git = (...a) => {
  try { return execFileSync('git', ['-C', REPO_ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null }
}

export function gitInfo() {
  const dirty = git('status', '--porcelain', '--untracked-files=no', '--', 'apps', 'packages')
  return {
    sha: git('rev-parse', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    subject: git('log', '-1', '--format=%s'), committedAt: git('log', '-1', '--format=%cI'),
    // ゲーム本体に未コミットの変更があると、SHA だけでは中身を特定できない
    dirty: dirty === null ? null : dirty.length > 0,
  }
}

export function hostInfo() {
  const cpus = os.cpus()
  return {
    platform: process.platform, os: `${os.version?.() ?? os.type()} ${os.release()}`, arch: process.arch,
    cpu: cpus[0]?.model?.trim() ?? null, cores: cpus.length, ramGb: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
    freeRamGb: Math.round((os.freemem() / 2 ** 30) * 10) / 10, load1: process.platform === 'win32' ? null : Math.round(os.loadavg()[0] * 100) / 100,
    node: process.version,
  }
}

/** 今すぐ使える空きメモリ（MB）。Linux はキャッシュを除いた実際の空き */
export function availableMemoryMb() {
  if (process.platform === 'linux') {
    try { return Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024 } catch { /* 下の値で代用 */ }
  }
  return os.freemem() / 1048576
}

/** ブラウザから見えるGPU・画面の情報と、何も描いていないページでの更新間隔 */
export async function browserInfo(context, baseUrl) {
  const page = await context.newPage()
  try {
    await page.goto(`${baseUrl}/__qa/blank`)
    const info = await page.evaluate(async () => {
      const gl = document.querySelector('canvas').getContext('webgl2', { powerPreference: 'high-performance' })
      const ext = gl?.getExtension('WEBGL_debug_renderer_info')
      const times = []
      await new Promise((resolve) => {
        const end = performance.now() + 2000
        const f = (t) => { times.push(t); if (t < end && times.length < 1000) requestAnimationFrame(f); else resolve() }
        requestAnimationFrame(f)
      })
      const d = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b)
      const mid = d[Math.floor(d.length / 2)] ?? null
      return {
        userAgent: navigator.userAgent, webgl2: !!gl,
        renderer: gl ? String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : null,
        vendor: gl ? String(gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR)) : null,
        maxTextureSize: gl?.getParameter(gl.MAX_TEXTURE_SIZE) ?? null, gpuTimer: !!gl?.getExtension('EXT_disjoint_timer_query_webgl2'),
        screen: { width: screen.width, height: screen.height }, devicePixelRatio, deviceMemoryGb: navigator.deviceMemory ?? null,
        hardwareConcurrency: navigator.hardwareConcurrency, heapLimit: performance.memory?.jsHeapSizeLimit ?? null,
        idleFrameMs: mid, refreshHz: mid ? Math.round(1000 / mid) : null,
      }
    })
    // GPU の一覧と機能の有効状態（chrome://gpu と同じ情報）
    let gpu = null
    try {
      const cdp = await context.browser()?.newBrowserCDPSession() ?? await context.newCDPSession(page)
      const sys = await cdp.send('SystemInfo.getInfo')
      gpu = {
        devices: sys.gpu.devices.map((d) => ({ vendor: d.vendorString || d.vendorId, device: d.deviceString || d.deviceId, driver: d.driverVersion || null })),
        features: sys.gpu.featureStatus ?? null, modelName: sys.modelName || null,
      }
      await cdp.detach().catch(() => {})
    } catch { /* 取れない環境では null のまま */ }
    const software = isSoftwareRenderer(info.renderer)
    return {
      ...info, version: context.browser()?.version() ?? /Chrom\w*\/([\d.]+)/.exec(info.userAgent)?.[1] ?? null, gpu, softwareRendering: software,
      hardwareAcceleration: software === null ? null : !software,
    }
  } finally {
    await page.close().catch(() => {})
  }
}

/** ブラウザ全プロセスの常駐メモリ（MB）。取れない環境では null */
export async function browserRss(context) {
  try {
    const cdp = await context.browser().newBrowserCDPSession()
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    await cdp.detach().catch(() => {})
    const pids = processInfo.map((p) => p.id)
    const byPid = new Map()
    if (process.platform === 'linux') {
      for (const pid of pids) {
        const m = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))
        if (m) byPid.set(pid, Number(m[1]) / 1024)
      }
    } else if (process.platform === 'win32') {
      const text = execFileSync('powershell', ['-NoProfile', '-Command', `Get-Process -Id ${pids.map(Number).join(',')} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.WorkingSet64)" }`], { encoding: 'utf8', timeout: 15000, windowsHide: true })
      for (const l of text.trim().split(/\r?\n/)) { const [a, b] = l.split(' ').map(Number); if (b) byPid.set(a, b / 1048576) }
    } else {
      const text = execFileSync('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { encoding: 'utf8' })
      for (const l of text.trim().split('\n')) { const [a, b] = l.trim().split(/\s+/).map(Number); byPid.set(a, b / 1024) }
    }
    if (!byPid.size) return null
    const sum = (t) => Math.round(processInfo.filter((p) => !t || p.type === t).reduce((a, p) => a + (byPid.get(p.id) ?? 0), 0))
    return { totalMb: sum(), rendererMb: sum('renderer'), gpuProcessMb: sum('GPU') }
  } catch { return null }
}
