/**
 * NTP-style clock offset estimation.
 * Each sample: t0 (local send), t1/t2 (remote receive/send), t3 (local receive).
 *   offset = ((t1 - t0) + (t2 - t3)) / 2     rtt = (t3 - t0) - (t2 - t1)
 * We keep the last N samples and trust the ones with the lowest RTT (least queuing noise).
 */
export interface ClockSample {
  offset: number;
  rtt: number;
  at: number;
}

export class ClockSync {
  private samples: ClockSample[] = [];
  constructor(private readonly keep = 12) {}

  add(t0: number, t1: number, t2: number, t3: number): ClockSample {
    const s = { offset: (t1 - t0 + (t2 - t3)) / 2, rtt: Math.max(0, t3 - t0 - (t2 - t1)), at: t3 };
    this.samples.push(s);
    if (this.samples.length > this.keep) this.samples.shift();
    return s;
  }

  /** remote - local (ms); add to local time to get remote time */
  get offset(): number | null {
    const best = this.best();
    if (!best.length) return null;
    return best.reduce((a, s) => a + s.offset, 0) / best.length;
  }

  get rtt(): number | null {
    if (!this.samples.length) return null;
    return Math.min(...this.samples.map((s) => s.rtt));
  }

  /** latest RTT (for "live" display) */
  get lastRtt(): number | null {
    return this.samples.at(-1)?.rtt ?? null;
  }

  get jitter(): number | null {
    if (this.samples.length < 2) return null;
    const r = this.samples.map((s) => s.rtt);
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    return Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length);
  }

  private best(): ClockSample[] {
    return [...this.samples]
      .sort((a, b) => a.rtt - b.rtt)
      .slice(0, Math.max(1, Math.ceil(this.samples.length / 3)));
  }

  reset(): void {
    this.samples = [];
  }
}
