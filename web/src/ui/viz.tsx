import { useEffect, useRef } from 'react';
import { meterPos, type MeterValue } from '../admin/audio/meters';

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#22e5ff';
}

/** rAF-driven canvas hook; draws only while visible. */
export function useCanvasLoop(
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void,
  deps: unknown[] = [],
) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let w = 0;
    let h = 0;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      w = r.width;
      h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const loop = (t: number) => {
      if (document.visibilityState === 'visible' && w > 0) drawRef.current(ctx, w, h, t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

/** Segmented peak/RMS meter. */
export function LevelMeter({
  get,
  vertical = false,
  className = '',
  segments = 24,
}: {
  get: () => MeterValue;
  vertical?: boolean;
  className?: string;
  segments?: number;
}) {
  const ref = useCanvasLoop((ctx, w, h) => {
    const v = get();
    const rms = meterPos(v.rms);
    const peak = meterPos(v.peak);
    const hold = meterPos(v.hold);
    ctx.clearRect(0, 0, w, h);
    const len = vertical ? h : w;
    const gap = 2;
    const seg = (len - gap * (segments - 1)) / segments;
    const cyan = css('--accent');
    const amber = css('--amber');
    const red = css('--red');
    const dim = css('--line');
    for (let i = 0; i < segments; i++) {
      const pos = (i + 0.5) / segments;
      const color = pos > 0.93 ? red : pos > 0.8 ? amber : cyan;
      const lit = pos <= rms;
      const peakLit = pos <= peak;
      ctx.fillStyle = lit ? color : peakLit ? color + '88' : dim;
      ctx.globalAlpha = lit ? 1 : peakLit ? 0.55 : 1;
      const o = i * (seg + gap);
      if (vertical) ctx.fillRect(0, h - o - seg, w, seg);
      else ctx.fillRect(o, 0, seg, h);
    }
    ctx.globalAlpha = 1;
    if (hold > 0.02) {
      ctx.fillStyle = hold > 0.93 ? red : css('--text');
      const o = hold * len;
      if (vertical) ctx.fillRect(0, h - o, w, 2);
      else ctx.fillRect(o - 2, 0, 2, h);
    }
  });
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

/** Spectrum analyser (log frequency bars). */
export function Spectrum({
  analyser,
  className = '',
  bars = 48,
}: {
  analyser: () => AnalyserNode | null | undefined;
  className?: string;
  bars?: number;
}) {
  const data = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const ref = useCanvasLoop((ctx, w, h) => {
    const a = analyser();
    ctx.clearRect(0, 0, w, h);
    if (!a) return;
    if (!data.current || data.current.length !== a.frequencyBinCount)
      data.current = new Uint8Array(a.frequencyBinCount);
    a.getByteFrequencyData(data.current);
    const d = data.current;
    const n = d.length;
    const nyq = a.context.sampleRate / 2;
    const bw = w / bars;
    const grad = ctx.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, css('--violet'));
    grad.addColorStop(0.6, css('--accent'));
    grad.addColorStop(1, css('--magenta'));
    ctx.fillStyle = grad;
    for (let i = 0; i < bars; i++) {
      const f0 = 40 * Math.pow(16000 / 40, i / bars);
      const f1 = 40 * Math.pow(16000 / 40, (i + 1) / bars);
      const b0 = Math.floor((f0 / nyq) * n);
      const b1 = Math.max(b0 + 1, Math.floor((f1 / nyq) * n));
      let m = 0;
      for (let b = b0; b < b1 && b < n; b++) m = Math.max(m, d[b]!);
      const bh = (m / 255) * h;
      ctx.fillRect(i * bw + 1, h - bh, bw - 2, bh);
    }
  });
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

/** Oscilloscope waveform. */
export function Waveform({
  analyser,
  className = '',
}: {
  analyser: () => AnalyserNode | null | undefined;
  className?: string;
}) {
  const data = useRef<Float32Array<ArrayBuffer> | null>(null);
  const ref = useCanvasLoop((ctx, w, h) => {
    const a = analyser();
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = css('--line');
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    if (!a) return;
    if (!data.current || data.current.length !== a.fftSize) data.current = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(data.current);
    const d = data.current;
    ctx.strokeStyle = css('--accent');
    ctx.lineWidth = 1.5;
    ctx.shadowColor = css('--accent');
    ctx.shadowBlur = 6;
    ctx.beginPath();
    const step = d.length / w;
    for (let x = 0; x < w; x++) {
      const v = d[Math.floor(x * step)]!;
      const y = h / 2 - v * (h / 2) * 0.95;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
  });
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

/** Animated backdrop: grid with slow mouse parallax + scanlines + grain. */
export function Backdrop() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let raf = 0;
    let tx = 0;
    let ty = 0;
    let x = 0;
    let y = 0;
    const onMove = (e: PointerEvent) => {
      tx = (e.clientX / innerWidth - 0.5) * -24;
      ty = (e.clientY / innerHeight - 0.5) * -24;
    };
    const loop = () => {
      x += (tx - x) * 0.04;
      y += (ty - y) * 0.04;
      ref.current?.style.setProperty('--px', `${x.toFixed(2)}px`);
      ref.current?.style.setProperty('--py', `${y.toFixed(2)}px`);
      raf = requestAnimationFrame(loop);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    raf = requestAnimationFrame(loop);
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <>
      <div className="vx-backdrop">
        <div ref={ref} className="vx-grid" />
      </div>
      <div className="vx-scanlines" />
      <div className="vx-grain" />
    </>
  );
}
