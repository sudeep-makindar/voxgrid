import type { BuiltinSound } from '@voxgrid/shared';

/**
 * Built-in sounds synthesized with Web Audio (OfflineAudioContext) — no audio assets needed.
 * Rendered once per sample rate and cached as AudioBuffers.
 */

type Recipe = { duration: number; render: (ctx: OfflineAudioContext, out: AudioNode) => void };

function bell(
  ctx: OfflineAudioContext,
  out: AudioNode,
  freq: number,
  at: number,
  dur: number,
  gain = 0.35,
): void {
  // additive bell: inharmonic partials with independent exponential decays
  const partials: Array<[number, number, number]> = [
    [1, 1, 1],
    [2.0, 0.5, 0.7],
    [3.01, 0.25, 0.5],
    [4.2, 0.12, 0.35],
    [5.43, 0.06, 0.25],
  ];
  for (const [ratio, amp, decay] of partials) {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq * ratio;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain * amp, at + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur * decay);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + dur);
  }
}

function tone(
  ctx: OfflineAudioContext,
  out: AudioNode,
  type: OscillatorType,
  freq: number,
  at: number,
  dur: number,
  gain = 0.25,
  attack = 0.008,
  release = 0.05,
): void {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + attack);
  g.gain.setValueAtTime(gain, Math.max(at + attack, at + dur - release));
  g.gain.linearRampToValueAtTime(0, at + dur);
  o.connect(g).connect(out);
  o.start(at);
  o.stop(at + dur + 0.01);
}

const NOTE = (n: number) => 440 * Math.pow(2, (n - 69) / 12); // MIDI → Hz

const RECIPES: Record<BuiltinSound, Recipe> = {
  chime: {
    duration: 2.6,
    render(ctx, out) {
      // classic 3-tone PA attention chime (ascending)
      [NOTE(67), NOTE(71), NOTE(74)].forEach((f, i) => bell(ctx, out, f, 0.02 + i * 0.42, 2.0, 0.3));
    },
  },
  ding: {
    duration: 2.2,
    render(ctx, out) {
      bell(ctx, out, NOTE(76), 0.01, 2.1, 0.4);
    },
  },
  airhorn: {
    duration: 2.1,
    render(ctx, out) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'lowpass';
      bp.frequency.value = 3200;
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) {
        const x = (i / 1023) * 2 - 1;
        curve[i] = Math.tanh(x * 2.5);
      }
      shaper.curve = curve;
      shaper.connect(bp).connect(out);
      const bursts: Array<[number, number]> = [
        [0, 0.22],
        [0.3, 0.22],
        [0.6, 1.4],
      ];
      for (const [at, dur] of bursts)
        for (const f of [415, 418, 524, 622]) {
          const o = ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.setValueAtTime(f * 0.94, at);
          o.frequency.linearRampToValueAtTime(f, at + 0.06);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0, at);
          g.gain.linearRampToValueAtTime(0.12, at + 0.02);
          g.gain.setValueAtTime(0.12, at + dur - 0.05);
          g.gain.linearRampToValueAtTime(0, at + dur);
          o.connect(g).connect(shaper);
          o.start(at);
          o.stop(at + dur + 0.01);
        }
    },
  },
  countdown: {
    duration: 4.2,
    render(ctx, out) {
      for (let i = 0; i < 3; i++) tone(ctx, out, 'sine', 880, i, 0.18, 0.3);
      tone(ctx, out, 'sine', 1760, 3, 0.9, 0.3, 0.01, 0.3);
    },
  },
  'start-jingle': {
    duration: 3.2,
    render(ctx, out) {
      const seq = [60, 64, 67, 72, 76, 79];
      seq.forEach((n, i) => tone(ctx, out, 'square', NOTE(n), i * 0.11, 0.16, 0.09));
      [72, 76, 79, 84].forEach((n) => tone(ctx, out, 'sawtooth', NOTE(n), 0.75, 1.6, 0.06, 0.02, 1.0));
      bell(ctx, out, NOTE(84), 0.75, 2.2, 0.15);
    },
  },
  'end-jingle': {
    duration: 3.0,
    render(ctx, out) {
      [79, 76, 72, 67, 64, 60].forEach((n, i) => tone(ctx, out, 'triangle', NOTE(n), i * 0.14, 0.2, 0.22));
      [48, 55, 60, 64].forEach((n) => tone(ctx, out, 'triangle', NOTE(n), 0.9, 1.8, 0.12, 0.02, 1.2));
    },
  },
  alert: {
    duration: 2.0,
    render(ctx, out) {
      for (let i = 0; i < 4; i++) {
        tone(ctx, out, 'square', 960, i * 0.5, 0.24, 0.1);
        tone(ctx, out, 'square', 770, i * 0.5 + 0.25, 0.24, 0.1);
      }
    },
  },
  click: {
    duration: 0.05,
    render(ctx, out) {
      const b = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.004), ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (i < 8 ? 1 : 0.5) * Math.exp(-i / 20) * (i % 2 ? -1 : 1);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(out);
      s.start(0);
    },
  },
};

const cache = new Map<string, Promise<AudioBuffer>>();

export function isBuiltin(source: string): source is `builtin:${BuiltinSound}` {
  return source.startsWith('builtin:') && source.slice(8) in RECIPES;
}

export function renderBuiltin(name: BuiltinSound, sampleRate = 48000): Promise<AudioBuffer> {
  const key = `${name}@${sampleRate}`;
  let p = cache.get(key);
  if (!p) {
    const r = RECIPES[name];
    const ctx = new OfflineAudioContext(2, Math.ceil(r.duration * sampleRate), sampleRate);
    const master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    r.render(ctx, master);
    p = ctx.startRendering();
    cache.set(key, p);
  }
  return p;
}

const urlCache = new Map<string, Promise<AudioBuffer>>();

/** Loads a builtin:<name> or an uploaded URL into an AudioBuffer for the given context. */
export function loadSound(ctx: BaseAudioContext, source: string): Promise<AudioBuffer> {
  if (isBuiltin(source)) return renderBuiltin(source.slice(8) as BuiltinSound, ctx.sampleRate);
  const key = `${source}@${ctx.sampleRate}`;
  let p = urlCache.get(key);
  if (!p) {
    p = fetch(source)
      .then((r) => {
        if (!r.ok) throw new Error(`Sound ${source}: HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((b) => ctx.decodeAudioData(b));
    p.catch(() => urlCache.delete(key));
    urlCache.set(key, p);
  }
  return p;
}

export const BUILTIN_LABELS: Record<BuiltinSound, string> = {
  chime: 'Attention chime',
  ding: 'Ding',
  airhorn: 'Airhorn',
  countdown: 'Countdown beeps',
  'start-jingle': 'Hackathon starts now',
  'end-jingle': 'Time up jingle',
  alert: 'Alert',
  click: 'Calibration click',
};
