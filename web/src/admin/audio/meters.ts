/**
 * One animation-frame loop computes peak / RMS for every registered analyser.
 * UI components read values directly (no React re-render per frame).
 */
export interface MeterValue {
  peak: number;
  rms: number;
  /** peak-hold (decays slowly) */
  hold: number;
}

class MeterBank {
  private analysers = new Map<string, AnalyserNode>();
  private bufs = new Map<string, Float32Array<ArrayBuffer>>();
  readonly values = new Map<string, MeterValue>();
  private raf = 0;
  private running = false;

  register(id: string, a: AnalyserNode): void {
    this.analysers.set(id, a);
    this.bufs.set(id, new Float32Array(a.fftSize));
    if (!this.values.has(id)) this.values.set(id, { peak: 0, rms: 0, hold: 0 });
    this.start();
  }

  unregister(id: string): void {
    this.analysers.delete(id);
    this.bufs.delete(id);
    this.values.delete(id);
  }

  get(id: string): MeterValue {
    return this.values.get(id) ?? { peak: 0, rms: 0, hold: 0 };
  }

  analyser(id: string): AnalyserNode | undefined {
    return this.analysers.get(id);
  }

  /** set externally measured values (e.g. room-reported level) */
  setExternal(id: string, rms: number): void {
    const v = this.values.get(id) ?? { peak: 0, rms: 0, hold: 0 };
    v.rms = rms;
    v.peak = Math.max(v.peak * 0.8, rms * 1.4);
    v.hold = Math.max(v.hold * 0.98, v.peak);
    this.values.set(id, v);
  }

  private start(): void {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      for (const [id, a] of this.analysers) {
        const buf = this.bufs.get(id)!;
        a.getFloatTimeDomainData(buf);
        let peak = 0;
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const s = buf[i]!;
          const abs = s < 0 ? -s : s;
          if (abs > peak) peak = abs;
          sum += s * s;
        }
        const rms = Math.sqrt(sum / buf.length);
        const v = this.values.get(id)!;
        // fast attack, smooth release
        v.peak = peak > v.peak ? peak : v.peak * 0.92 + peak * 0.08;
        v.rms = rms > v.rms ? rms : v.rms * 0.85 + rms * 0.15;
        v.hold = peak > v.hold ? peak : v.hold * 0.995;
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.running = false;
  }
}

export const meters = new MeterBank();

export const toDb = (v: number): number => (v <= 0.00001 ? -100 : 20 * Math.log10(v));
/** map dBFS (-60..0) → 0..1 for bar meters */
export const meterPos = (v: number): number => Math.max(0, Math.min(1, (toDb(v) + 60) / 60));
