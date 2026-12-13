/**
 * エンジン音の AudioWorklet（音の処理用のスレッドで、engineSynth.ts の物理モデルを128サンプルずつ回す）。
 * 回転数（rpm）と踏み込み（load）は AudioParam で受け取り、ブロックの間は直線でつなぐ。
 * 車の形（気筒数・排気管・マフラー）は作るときの processorOptions で受け取る（車種が変わったら作り直す）
 */
import { EngineSynth, type ExhaustSpec } from './engineSynth.ts'

// AudioWorklet の中だけにあるもの（TypeScript の標準の型にはないので最小限を宣言する）
declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  constructor(options?: unknown)
}

class EngineProcessor extends AudioWorkletProcessor {
  private synth: EngineSynth
  private last = { rpm: 800, load: 0 }
  private buf = new Float32Array(128)

  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 800, minValue: 0, maxValue: 20000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ]
  }

  constructor(options: { processorOptions: { spec: ExhaustSpec; seed: number } }) {
    super()
    const o = options.processorOptions
    this.synth = new EngineSynth(sampleRate, o.spec, o.seed)
    this.last = { rpm: o.spec.idle, load: 0 }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean {
    const out = outputs[0]?.[0]
    if (!out) return true
    if (this.buf.length !== out.length) this.buf = new Float32Array(out.length)
    const next = { rpm: params.rpm[0], load: params.load[0] }
    this.synth.render(this.buf, this.last, next)
    this.last = next
    out.set(this.buf)
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(this.buf)
    return true
  }
}

registerProcessor('engine-synth', EngineProcessor)
