import {
  CODEC_OPUS,
  CODEC_PCM16,
  FRAME_HEADER_BYTES,
  PCM_FALLBACK_RATE,
  readFrameHeader,
  writeFrameHeader,
  type FrameHeader,
} from '@voxgrid/shared';

/**
 * WebSocket fallback audio transport (used when WebRTC can't connect, e.g. UDP blocked).
 * Console: AudioWorklet capture → WebCodecs Opus (or PCM16 24 kHz mono) → binary WS frames.
 * Room:    binary frames → AudioDecoder (or PCM) → jitter-buffered playout worklet.
 */

export type WsCodec = 'opus' | 'pcm';
const SAMPLE_RATE = 48000;
const OPUS_CONFIG = { codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 2, bitrate: 128000 } as const;

const loadedWorklets = new WeakMap<BaseAudioContext, Promise<void>>();
export function ensureWorklets(ctx: BaseAudioContext): Promise<void> {
  let p = loadedWorklets.get(ctx);
  if (!p) {
    p = Promise.all([
      ctx.audioWorklet.addModule('/worklets/capture.js'),
      ctx.audioWorklet.addModule('/worklets/playout.js'),
    ]).then(() => undefined);
    loadedWorklets.set(ctx, p);
  }
  return p;
}

export async function opusEncodeSupported(): Promise<boolean> {
  try {
    if (typeof AudioEncoder === 'undefined') return false;
    return !!(await AudioEncoder.isConfigSupported(OPUS_CONFIG)).supported;
  } catch {
    return false;
  }
}

export async function opusDecodeSupported(): Promise<boolean> {
  try {
    if (typeof AudioDecoder === 'undefined') return false;
    return !!(
      await AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 2 })
    ).supported;
  } catch {
    return false;
  }
}

// ───────────────────────────── console side ─────────────────────────────

export class WsAudioSender {
  private node: AudioWorkletNode | null = null;
  private encoder: AudioEncoder | null = null;
  private seq = 0;
  private ts = 0;
  private bytes = 0;
  private lastRateAt = performance.now();
  private lastBytes = 0;
  bitrateKbps = 0;
  codec: WsCodec = 'pcm';
  private closed = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly tap: AudioNode,
    private readonly roomId: number,
    private readonly send: (buf: ArrayBuffer) => boolean,
  ) {}

  async start(preferred: WsCodec): Promise<WsCodec> {
    await ensureWorklets(this.ctx);
    if (this.closed) return preferred;
    this.codec = preferred === 'opus' && (await opusEncodeSupported()) ? 'opus' : 'pcm';
    if (this.codec === 'opus') this.setupEncoder();
    const frameSize = Math.round(this.ctx.sampleRate * 0.02);
    this.node = new AudioWorkletNode(this.ctx, 'vox-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { frameSize },
    });
    this.node.port.onmessage = (e: MessageEvent<{ l: Float32Array; r: Float32Array }>) =>
      this.onFrame(e.data.l, e.data.r);
    this.tap.connect(this.node);
    return this.codec;
  }

  /** room asked for another codec (e.g. no WebCodecs decoder there) */
  setCodec(codec: WsCodec): void {
    if (codec === this.codec) return;
    this.encoder?.close();
    this.encoder = null;
    this.codec = codec;
    if (codec === 'opus') this.setupEncoder();
  }

  private setupEncoder(): void {
    this.encoder = new AudioEncoder({
      output: (chunk) => {
        const buf = new ArrayBuffer(FRAME_HEADER_BYTES + chunk.byteLength);
        writeFrameHeader(new DataView(buf), this.header(CODEC_OPUS, 2));
        chunk.copyTo(new Uint8Array(buf, FRAME_HEADER_BYTES));
        this.emit(buf);
      },
      error: (e) => {
        console.warn('[voxgrid] opus encoder failed, switching to PCM', e);
        this.encoder = null;
        this.codec = 'pcm';
      },
    });
    this.encoder.configure({
      ...OPUS_CONFIG,
      opus: { frameDuration: 20000, complexity: 5 },
    } as AudioEncoderConfig);
  }

  private header(codec: number, channels: number): FrameHeader {
    return {
      codec,
      channels,
      slot: 0,
      roomId: this.roomId,
      seq: this.seq++ >>> 0,
      timestamp: performance.now(),
    };
  }

  private onFrame(l: Float32Array, r: Float32Array): void {
    if (this.closed) return;
    if (this.codec === 'opus' && this.encoder && this.encoder.state === 'configured') {
      if (this.encoder.encodeQueueSize > 10) return; // encoder can't keep up: drop
      const data = new Float32Array(l.length * 2);
      data.set(l, 0);
      data.set(r, l.length);
      const ad = new AudioData({
        format: 'f32-planar',
        sampleRate: this.ctx.sampleRate,
        numberOfFrames: l.length,
        numberOfChannels: 2,
        timestamp: this.ts,
        data,
      });
      this.ts += Math.round((l.length / this.ctx.sampleRate) * 1e6);
      this.encoder.encode(ad);
      ad.close();
      return;
    }
    // PCM16 mono at 24 kHz (≈ 384 kbps) — decimate by ratio with box averaging
    const ratio = this.ctx.sampleRate / PCM_FALLBACK_RATE;
    const n = Math.floor(l.length / ratio);
    const buf = new ArrayBuffer(FRAME_HEADER_BYTES + n * 2);
    writeFrameHeader(new DataView(buf), this.header(CODEC_PCM16, 1));
    const out = new Int16Array(buf, FRAME_HEADER_BYTES, n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio);
      const bEnd = Math.min(l.length, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let j = a; j < bEnd; j++) s += (l[j]! + r[j]!) * 0.5;
      const v = s / Math.max(1, bEnd - a);
      out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    }
    this.emit(buf);
  }

  private emit(buf: ArrayBuffer): void {
    if (this.send(buf)) this.bytes += buf.byteLength;
    const now = performance.now();
    if (now - this.lastRateAt > 1000) {
      this.bitrateKbps = ((this.bytes - this.lastBytes) * 8) / (now - this.lastRateAt);
      this.lastBytes = this.bytes;
      this.lastRateAt = now;
    }
  }

  close(): void {
    this.closed = true;
    try {
      this.tap.disconnect(this.node!);
    } catch {
      /* not connected */
    }
    this.node?.port.postMessage('stop');
    this.node = null;
    try {
      this.encoder?.close();
    } catch {
      /* closed */
    }
    this.encoder = null;
  }
}

// ───────────────────────────── room side ─────────────────────────────

export class WsAudioReceiver {
  private node: AudioWorkletNode | null = null;
  private decoder: AudioDecoder | null = null;
  private ready: Promise<void>;
  private lastSeq = -1;
  lost = 0;
  received = 0;
  bufferedMs = 0;
  underruns = 0;
  codec: WsCodec | null = null;
  private bytes = 0;
  private lastRateAt = performance.now();
  bitrateKbps = 0;
  lastFrameAt = 0;

  constructor(
    private readonly ctx: AudioContext,
    private readonly output: AudioNode,
    private targetMs = 80,
  ) {
    this.ready = ensureWorklets(ctx).then(() => {
      this.node = new AudioWorkletNode(ctx, 'vox-playout', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.node.port.onmessage = (
        e: MessageEvent<{ type: string; bufferedMs: number; underruns: number }>,
      ) => {
        if (e.data.type === 'stat') {
          this.bufferedMs = e.data.bufferedMs;
          this.underruns = e.data.underruns;
        }
      };
      this.node.port.postMessage({ type: 'target', ms: this.targetMs });
      this.node.connect(this.output);
    });
  }

  setTarget(ms: number): void {
    this.targetMs = Math.max(40, ms);
    this.node?.port.postMessage({ type: 'target', ms: this.targetMs });
  }

  handleFrame(buf: ArrayBuffer): void {
    const h = readFrameHeader(new DataView(buf));
    if (!h || !this.node) return;
    this.received++;
    this.lastFrameAt = performance.now();
    this.bytes += buf.byteLength;
    if (this.lastSeq >= 0 && h.seq > this.lastSeq + 1) this.lost += h.seq - this.lastSeq - 1;
    this.lastSeq = h.seq;
    const now = performance.now();
    if (now - this.lastRateAt > 1000) {
      this.bitrateKbps = (this.bytes * 8) / (now - this.lastRateAt);
      this.bytes = 0;
      this.lastRateAt = now;
    }
    const payload = new Uint8Array(buf, FRAME_HEADER_BYTES);
    if (h.codec === CODEC_PCM16) {
      this.codec = 'pcm';
      const pcm = new Int16Array(
        payload.buffer.slice(payload.byteOffset, payload.byteOffset + (payload.byteLength & ~1)),
      );
      const f = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) f[i] = pcm[i]! / 32768;
      this.node.port.postMessage({ type: 'pcm', l: f, rate: PCM_FALLBACK_RATE }, [f.buffer]);
    } else if (h.codec === CODEC_OPUS) {
      this.codec = 'opus';
      if (!this.decoder) this.setupDecoder(h.channels);
      if (this.decoder?.state === 'configured')
        this.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: h.seq * 20000, data: payload }));
    }
  }

  private setupDecoder(channels: number): void {
    if (typeof AudioDecoder === 'undefined') return;
    this.decoder = new AudioDecoder({
      output: (ad) => {
        const n = ad.numberOfFrames;
        const l = new Float32Array(n);
        const r = new Float32Array(n);
        ad.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
        if (ad.numberOfChannels > 1) ad.copyTo(r, { planeIndex: 1, format: 'f32-planar' });
        else r.set(l);
        const rate = ad.sampleRate;
        ad.close();
        this.node?.port.postMessage({ type: 'pcm', l, r, rate }, [l.buffer, r.buffer]);
      },
      error: (e) => {
        console.warn('[voxgrid] opus decoder error', e);
        this.decoder = null;
      },
    });
    this.decoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: channels });
  }

  async whenReady(): Promise<void> {
    await this.ready;
  }

  close(): void {
    try {
      this.decoder?.close();
    } catch {
      /* closed */
    }
    this.decoder = null;
    this.node?.disconnect();
    this.node = null;
  }
}
