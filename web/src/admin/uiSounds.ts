import { useConsole } from './store';

/** Optional subtle UI feedback sounds (off by default). Local speakers only — never broadcast. */
let ctx: AudioContext | null = null;

export function uiSound(kind: 'tick' | 'on' | 'off' | 'error'): void {
  if (!useConsole.getState().settings.uiSounds) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state !== 'running') void ctx.resume();
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const table: Record<typeof kind, [number, number, number]> = {
      tick: [2400, 2400, 0.03],
      on: [880, 1320, 0.09],
      off: [1320, 660, 0.09],
      error: [220, 180, 0.2],
    };
    const [f1, f2, dur] = table[kind];
    o.type = kind === 'error' ? 'square' : 'sine';
    o.frequency.setValueAtTime(f1, t);
    o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(kind === 'tick' ? 0.03 : 0.06, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  } catch {
    /* audio unavailable */
  }
}
