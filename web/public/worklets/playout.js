/*
 * VOXGRID — jitter-buffered playout for the WebSocket fallback transport.
 * Receives PCM blocks at any rate, resamples (linear) to the context rate, keeps the buffer near a target
 * latency: waits to prime, drops ahead when it grows too large, re-primes after an underrun.
 */
class VoxPlayout extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = sampleRate * 4;
    this.L = new Float32Array(this.size);
    this.R = new Float32Array(this.size);
    this.write = 0; // absolute input-sample count written
    this.read = 0; // absolute (fractional) input-sample read position
    this.rate = sampleRate;
    this.targetMs = 80;
    this.primed = false;
    this.underruns = 0;
    this.lastStat = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'pcm') this.push(m.l, m.r || m.l, m.rate);
      else if (m.type === 'target') this.targetMs = Math.max(20, Math.min(1000, m.ms));
      else if (m.type === 'reset') {
        this.write = 0;
        this.read = 0;
        this.primed = false;
      }
    };
  }
  push(l, r, rate) {
    if (rate !== this.rate) {
      this.rate = rate;
      this.write = 0;
      this.read = 0;
      this.primed = false;
    }
    for (let i = 0; i < l.length; i++) {
      const idx = (this.write + i) % this.size;
      this.L[idx] = l[i];
      this.R[idx] = r[i];
    }
    this.write += l.length;
    const target = (this.targetMs / 1000) * this.rate;
    // too much buffered (burst after a stall): jump forward to the target to keep latency low
    if (this.write - this.read > target + 0.15 * this.rate) this.read = this.write - target;
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    const oL = out[0];
    const oR = out[1] || oL;
    const step = this.rate / sampleRate;
    const target = (this.targetMs / 1000) * this.rate;
    if (!this.primed && this.write - this.read >= target) this.primed = true;
    for (let i = 0; i < oL.length; i++) {
      if (!this.primed || this.write - this.read < 2) {
        if (this.primed) {
          this.primed = false;
          this.underruns++;
        }
        oL[i] = 0;
        oR[i] = 0;
        continue;
      }
      const p = Math.floor(this.read);
      const f = this.read - p;
      const a = p % this.size;
      const b = (p + 1) % this.size;
      oL[i] = this.L[a] + (this.L[b] - this.L[a]) * f;
      oR[i] = this.R[a] + (this.R[b] - this.R[a]) * f;
      this.read += step;
    }
    if (currentTime - this.lastStat > 0.5) {
      this.lastStat = currentTime;
      this.port.postMessage({ type: 'stat', bufferedMs: ((this.write - this.read) / this.rate) * 1000, underruns: this.underruns });
    }
    return true;
  }
}
registerProcessor('vox-playout', VoxPlayout);
