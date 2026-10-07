/* VOXGRID — captures the per-room mix in fixed frames (default 20 ms) for the WebSocket fallback transport. */
class VoxCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frame = (options.processorOptions && options.processorOptions.frameSize) || 960;
    this.alloc();
    this.active = true;
    this.port.onmessage = (e) => {
      if (e.data === 'stop') this.active = false;
    };
  }
  alloc() {
    this.l = new Float32Array(this.frame);
    this.r = new Float32Array(this.frame);
    this.pos = 0;
  }
  process(inputs) {
    if (!this.active) return false;
    const input = inputs[0];
    const L = input && input[0];
    if (!L) return true;
    const R = input[1] || L;
    let i = 0;
    while (i < L.length) {
      const n = Math.min(L.length - i, this.frame - this.pos);
      this.l.set(L.subarray(i, i + n), this.pos);
      this.r.set(R.subarray(i, i + n), this.pos);
      this.pos += n;
      i += n;
      if (this.pos === this.frame) {
        this.port.postMessage({ l: this.l, r: this.r, t: currentTime }, [this.l.buffer, this.r.buffer]);
        this.alloc();
      }
    }
    return true;
  }
}
registerProcessor('vox-capture', VoxCapture);
