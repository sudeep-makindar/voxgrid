/**
 * Brute-force protection: per (scope, ip, target) failure counter with escalating lockouts.
 * 5 failures → 1 min, then doubling up to 15 min. Success clears the counter.
 */
export interface LockoutOptions {
  maxFailures: number;
  baseLockMs: number;
  maxLockMs: number;
  windowMs: number;
}

interface Entry {
  failures: number;
  lockouts: number;
  lockedUntil: number;
  lastFailure: number;
}

export class Lockout {
  private readonly map = new Map<string, Entry>();
  private readonly opts: LockoutOptions;

  constructor(
    opts: Partial<LockoutOptions> = {},
    private readonly now: () => number = Date.now,
  ) {
    this.opts = {
      maxFailures: 5,
      baseLockMs: 60_000,
      maxLockMs: 15 * 60_000,
      windowMs: 15 * 60_000,
      ...opts,
    };
  }

  /** ms remaining if locked, else 0 */
  check(key: string): number {
    const e = this.map.get(key);
    if (!e) return 0;
    const left = e.lockedUntil - this.now();
    return left > 0 ? left : 0;
  }

  fail(key: string): number {
    const t = this.now();
    let e = this.map.get(key);
    if (!e || t - e.lastFailure > this.opts.windowMs)
      e = { failures: 0, lockouts: e?.lockouts ?? 0, lockedUntil: 0, lastFailure: t };
    e.failures++;
    e.lastFailure = t;
    if (e.failures >= this.opts.maxFailures) {
      const dur = Math.min(this.opts.baseLockMs * 2 ** e.lockouts, this.opts.maxLockMs);
      e.lockedUntil = t + dur;
      e.lockouts++;
      e.failures = 0;
    }
    this.map.set(key, e);
    // opportunistic cleanup
    if (this.map.size > 5000)
      for (const [k, v] of this.map) if (t - v.lastFailure > this.opts.windowMs * 2) this.map.delete(k);
    return this.check(key);
  }

  succeed(key: string): void {
    this.map.delete(key);
  }
}
