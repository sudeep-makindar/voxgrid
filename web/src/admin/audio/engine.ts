import { dbToGain, DEFAULT_SETTINGS, type Settings } from '@voxgrid/shared';
import { loadSound } from '../../lib/sounds';

/**
 * Admin audio graph
 *
 *   mic ─► micInput(gain) ─┬─► micGate(PTT) ───────────────────────────┐
 *                          └─► override (emergency) ─────────────────┐ │
 *   system ─► systemGain ─┐                                          │ │
 *   player ─► playerFade ─► playerGain ─┴─► musicDuck ─────────────┐ │ │
 *   soundboard ─► fxGain ─────────────────────────────────────────┤ │ │
 *                                                                 ▼ │ ▼
 *                                                     master ─► limiter ─► masterOut ─► (monitor, recorder)
 *                                                                                   │
 *     per room:  masterOut ─► select ─► trim ─► mute ─► delay ─► sum ─► MediaStreamDestination ─► transport
 *                                        inject (tone/ping/click) ─┘     ▲
 *                                                       override ────────┘ (bypasses select / mute)
 */

export type SourceKey = 'mic' | 'system' | 'player' | 'fx';
export type MicState = 'off' | 'acquiring' | 'ready' | 'denied' | 'unavailable' | 'error';
export type TalkState = 'off' | 'chime' | 'live';

export interface MicOptions {
  deviceId: string | null;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

export class RoomChannel {
  readonly select: GainNode;
  readonly trim: GainNode;
  readonly mute: GainNode;
  readonly delay: DelayNode;
  readonly inject: GainNode;
  readonly sum: GainNode;
  readonly dest: MediaStreamAudioDestinationNode;
  readonly analyser: AnalyserNode;
  selected = false;
  soloed = false;
  muted = false;
  trimDb = 0;
  delayMs = 0;

  constructor(
    readonly roomId: number,
    private readonly ctx: AudioContext,
    input: AudioNode,
    override: AudioNode,
  ) {
    this.select = ctx.createGain();
    this.select.gain.value = 0;
    this.trim = ctx.createGain();
    this.mute = ctx.createGain();
    this.delay = ctx.createDelay(2.5);
    this.inject = ctx.createGain();
    this.sum = ctx.createGain();
    this.dest = ctx.createMediaStreamDestination();
    this.dest.channelCount = 2;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    input.connect(this.select).connect(this.trim).connect(this.mute).connect(this.delay).connect(this.sum);
    this.inject.connect(this.delay);
    override.connect(this.sum);
    this.sum.connect(this.dest);
    this.sum.connect(this.analyser);
  }

  /** click-free parameter changes */
  ramp(param: AudioParam, value: number, tc = 0.015): void {
    const t = this.ctx.currentTime;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(value, t, tc);
  }

  apply(anySolo: boolean): void {
    const on = this.selected && (!anySolo || this.soloed);
    this.ramp(this.select.gain, on ? 1 : 0);
    this.ramp(this.mute.gain, this.muted ? 0 : 1);
    this.ramp(this.trim.gain, dbToGain(this.trimDb));
    this.ramp(this.delay.delayTime, this.delayMs / 1000, 0.05);
  }

  get audible(): boolean {
    return this.selected && !this.muted;
  }

  dispose(input: AudioNode, override: AudioNode): void {
    try {
      input.disconnect(this.select);
      override.disconnect(this.sum);
    } catch {
      /* already disconnected */
    }
    this.sum.disconnect();
    this.dest.stream.getTracks().forEach((t) => t.stop());
  }
}

type Listener = () => void;

export class AudioEngine {
  readonly ctx: AudioContext;
  // sources
  readonly micInput: GainNode;
  readonly micGate: GainNode;
  readonly override: GainNode;
  readonly systemGain: GainNode;
  readonly playerFade: GainNode;
  readonly playerGain: GainNode;
  readonly fxGain: GainNode;
  readonly musicDuck: GainNode;
  // buses
  readonly master: GainNode;
  readonly limiter: DynamicsCompressorNode;
  readonly masterOut: GainNode;
  readonly monitor: GainNode;
  readonly recordDest: MediaStreamAudioDestinationNode;
  readonly analysers: Record<SourceKey | 'master', AnalyserNode>;

  readonly rooms = new Map<number, RoomChannel>();
  readonly player: HTMLAudioElement;

  micState: MicState = 'off';
  micError: string | null = null;
  micLabel: string | null = null;
  talk: TalkState = 'off';
  systemActive = false;
  systemLabel: string | null = null;
  overrideActive = false;
  externalDuck = false; // e.g. rooms speaking TTS
  settings: Settings = DEFAULT_SETTINGS;

  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private systemStream: MediaStream | null = null;
  private systemSource: MediaStreamAudioSourceNode | null = null;
  private chimeTimer: number | undefined;
  private testTones = new Map<number, OscillatorNode>();
  private fxSources = new Set<AudioScheduledSourceNode>();
  private listeners = new Set<Listener>();
  private micOpts: MicOptions | null = null;

  constructor() {
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    this.ctx = ctx;
    const g = () => ctx.createGain();
    const an = () => {
      const a = ctx.createAnalyser();
      a.fftSize = 2048;
      a.smoothingTimeConstant = 0.7;
      return a;
    };

    this.micInput = g();
    this.micGate = g();
    this.micGate.gain.value = 0;
    this.override = g();
    this.override.gain.value = 0;
    this.systemGain = g();
    this.playerFade = g();
    this.playerGain = g();
    this.fxGain = g();
    this.musicDuck = g();
    this.master = g();
    this.limiter = ctx.createDynamicsCompressor();
    this.masterOut = g();
    this.monitor = g();
    this.monitor.gain.value = 0;
    this.recordDest = ctx.createMediaStreamDestination();
    this.analysers = { mic: an(), system: an(), player: an(), fx: an(), master: an() };

    // limiter tuned as a brickwall-ish safety net
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.2;
    this.limiter.threshold.value = -3;

    this.micInput.connect(this.micGate).connect(this.master);
    this.micInput.connect(this.analysers.mic);
    this.micInput.connect(this.override);
    this.systemGain.connect(this.musicDuck);
    this.systemGain.connect(this.analysers.system);
    this.playerFade.connect(this.playerGain).connect(this.musicDuck);
    this.playerGain.connect(this.analysers.player);
    this.musicDuck.connect(this.master);
    this.fxGain.connect(this.master);
    this.fxGain.connect(this.analysers.fx);
    this.master.connect(this.limiter).connect(this.masterOut);
    this.masterOut.connect(this.analysers.master);
    this.masterOut.connect(this.monitor).connect(ctx.destination);
    this.masterOut.connect(this.recordDest);

    this.player = new Audio();
    this.player.preload = 'auto';
    ctx.createMediaElementSource(this.player).connect(this.playerFade);

    navigator.mediaDevices?.addEventListener?.('devicechange', () => this.emit());
  }

  // ───────────────────────────── events ─────────────────────────────

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit(): void {
    this.listeners.forEach((l) => l());
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  private ramp(param: AudioParam, value: number, tc = 0.015): void {
    const t = this.ctx.currentTime;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(value, t, tc);
  }

  masterMuted = false;

  setMasterMute(on: boolean): void {
    this.masterMuted = on;
    this.ramp(this.master.gain, on ? 0 : dbToGain(this.settings.masterDb), 0.02);
    this.emit();
  }

  applySettings(s: Settings): void {
    this.settings = s;
    this.ramp(this.master.gain, this.masterMuted ? 0 : dbToGain(s.masterDb), 0.03);
    this.limiter.threshold.setTargetAtTime(s.limiterThresholdDb, this.ctx.currentTime, 0.05);
    this.updateDuck();
  }

  setSourceGain(key: SourceKey, db: number): void {
    const node = { mic: this.micInput, system: this.systemGain, player: this.playerGain, fx: this.fxGain }[
      key
    ];
    this.ramp(node.gain, db <= -60 ? 0 : dbToGain(db), 0.02);
  }

  setMonitor(on: boolean): void {
    this.ramp(this.monitor.gain, on ? 1 : 0, 0.03);
  }

  // ───────────────────────────── microphone ─────────────────────────────

  async startMic(opts: MicOptions): Promise<void> {
    this.micOpts = opts;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.micState = 'unavailable';
      this.micError = window.isSecureContext
        ? 'This browser has no microphone API.'
        : 'Microphone needs a secure context: open the console via https:// or http://localhost.';
      this.emit();
      return;
    }
    this.micState = 'acquiring';
    this.emit();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined,
          echoCancellation: opts.echoCancellation,
          noiseSuppression: opts.noiseSuppression,
          autoGainControl: opts.autoGainControl,
          channelCount: 1,
          sampleRate: 48000,
        },
      });
      this.stopMic(false);
      this.micStream = stream;
      this.micSource = this.ctx.createMediaStreamSource(stream);
      this.micSource.connect(this.micInput);
      const track = stream.getAudioTracks()[0]!;
      this.micLabel = track.label || 'Microphone';
      track.addEventListener('ended', () => this.onMicLost());
      this.micState = 'ready';
      this.micError = null;
    } catch (err) {
      const e = err as DOMException;
      if (e.name === 'OverconstrainedError' && opts.deviceId) {
        // saved device is gone — fall back to the default mic
        return this.startMic({ ...opts, deviceId: null });
      }
      this.micState =
        e.name === 'NotAllowedError' || e.name === 'SecurityError'
          ? 'denied'
          : e.name === 'NotFoundError'
            ? 'unavailable'
            : 'error';
      this.micError =
        this.micState === 'denied'
          ? 'Microphone permission was denied. Click the lock icon in the address bar → allow Microphone, then retry.'
          : this.micState === 'unavailable'
            ? 'No microphone found. Plug one in and retry.'
            : `Microphone error: ${e.message}`;
    }
    this.emit();
  }

  private onMicLost(): void {
    // device unplugged mid-broadcast: try the default device after a short pause
    this.micState = 'error';
    this.micError = 'Microphone disconnected — switching to the default device…';
    this.emit();
    window.setTimeout(() => {
      if (this.micOpts) void this.startMic({ ...this.micOpts, deviceId: null });
    }, 800);
  }

  stopMic(emit = true): void {
    this.micSource?.disconnect();
    this.micSource = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    if (emit) {
      this.micState = 'off';
      this.setTalk(false);
      this.emit();
    }
  }

  get hasMic(): boolean {
    return !!this.micStream;
  }

  /** Push-to-talk / latch: opens the mic gate (optionally after a pre-announcement chime). */
  setTalk(on: boolean): void {
    clearTimeout(this.chimeTimer);
    if (on) {
      if (this.talk !== 'off') return;
      if (this.settings.preChime) {
        this.talk = 'chime';
        void this.playFx(this.settings.preChimeSound, 0).then((dur) => {
          if (this.talk !== 'chime') return;
          this.chimeTimer = window.setTimeout(
            () => this.openGate(),
            Math.min(1600, Math.max(300, dur * 1000 - 1100)),
          );
        });
        this.updateDuck();
      } else this.openGate();
    } else {
      this.talk = 'off';
      // slightly slower release so the last syllable isn't clipped
      this.ramp(this.micGate.gain, 0, 0.06);
      this.updateDuck();
    }
    this.emit();
  }

  private openGate(): void {
    this.talk = 'live';
    this.ramp(this.micGate.gain, 1, 0.01);
    this.updateDuck();
    this.emit();
  }

  setExternalDuck(on: boolean): void {
    if (this.externalDuck === on) return;
    this.externalDuck = on;
    this.updateDuck();
  }

  get ducking(): boolean {
    return this.talk !== 'off' || this.overrideActive || this.externalDuck;
  }

  private updateDuck(): void {
    const s = this.settings;
    const target = this.overrideActive ? 0.02 : this.ducking ? dbToGain(-s.duckDb) : 1;
    const t = this.ctx.currentTime;
    this.musicDuck.gain.cancelScheduledValues(t);
    // time constant ≈ 1/3 of the time to reach ~95 %
    this.musicDuck.gain.setTargetAtTime(target, t, (this.ducking ? s.duckAttackMs : s.duckReleaseMs) / 3000);
  }

  /** Emergency: mic straight into every room at unity, bypassing selection and mutes; music muted. */
  setOverride(on: boolean): void {
    this.overrideActive = on;
    this.ramp(this.override.gain, on ? 1 : 0, 0.005);
    if (on)
      this.ramp(this.micGate.gain, 0, 0.005); // avoid doubling the mic through the normal path
    else if (this.talk === 'live') this.ramp(this.micGate.gain, 1, 0.01);
    this.updateDuck();
    this.emit();
  }

  // ───────────────────────────── system / tab audio ─────────────────────────────

  async startSystemAudio(): Promise<void> {
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw new Error('This browser cannot capture tab/system audio. Use Chrome or Edge on desktop.');
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true, // Chrome requires a video track to offer audio sharing
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      // Chrome hints: offer "share system audio" and prefer a tab
      ...({
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        preferCurrentTab: false,
      } as object),
    } as DisplayMediaStreamOptions);
    const audio = stream.getAudioTracks()[0];
    if (!audio) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(
        'No audio was shared. In the share dialog, tick "Share tab audio" / "Share system audio".',
      );
    }
    this.stopSystemAudio(false);
    this.systemStream = stream;
    // video frames aren't needed; keep the track alive but disabled (stopping it can end the capture)
    stream.getVideoTracks().forEach((t) => (t.enabled = false));
    this.systemSource = this.ctx.createMediaStreamSource(new MediaStream([audio]));
    this.systemSource.connect(this.systemGain);
    this.systemActive = true;
    this.systemLabel = audio.label || stream.getVideoTracks()[0]?.label || 'Shared audio';
    audio.addEventListener('ended', () => this.stopSystemAudio());
    stream.getVideoTracks()[0]?.addEventListener('ended', () => this.stopSystemAudio());
    this.emit();
  }

  stopSystemAudio(emit = true): void {
    this.systemSource?.disconnect();
    this.systemSource = null;
    this.systemStream?.getTracks().forEach((t) => t.stop());
    this.systemStream = null;
    this.systemActive = false;
    this.systemLabel = null;
    if (emit) this.emit();
  }

  // ───────────────────────────── player fades ─────────────────────────────

  fadePlayer(to: number, seconds: number): Promise<void> {
    const t = this.ctx.currentTime;
    const p = this.playerFade.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(to, t + Math.max(0.01, seconds));
    return new Promise((r) => setTimeout(r, seconds * 1000));
  }

  // ───────────────────────────── soundboard / room-only sounds ─────────────────────────────

  /** Plays into the master mix (all selected rooms). Returns duration in seconds. */
  async playFx(source: string, gainDb = 0): Promise<number> {
    const buf = await loadSound(this.ctx, source);
    const s = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    g.gain.value = dbToGain(gainDb);
    s.buffer = buf;
    s.connect(g).connect(this.fxGain);
    this.fxSources.add(s);
    s.onended = () => {
      this.fxSources.delete(s);
      g.disconnect();
    };
    s.start();
    return buf.duration;
  }

  stopFx(): void {
    for (const s of this.fxSources) s.stop();
    this.fxSources.clear();
  }

  /** Plays only into one room (ping / calibration), regardless of selection. */
  async playToRoom(roomId: number, source: string, gainDb = 0, when = 0): Promise<number> {
    const ch = this.rooms.get(roomId);
    if (!ch) return 0;
    const buf = await loadSound(this.ctx, source);
    const s = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    g.gain.value = dbToGain(gainDb);
    s.buffer = buf;
    s.connect(g).connect(ch.inject);
    s.onended = () => g.disconnect();
    s.start(when || this.ctx.currentTime);
    return buf.duration;
  }

  /** 1 kHz test tone at -12 dBFS into one room. Returns the new on/off state. */
  toggleTestTone(roomId: number): boolean {
    const existing = this.testTones.get(roomId);
    if (existing) {
      existing.stop();
      this.testTones.delete(roomId);
      this.emit();
      return false;
    }
    const ch = this.rooms.get(roomId);
    if (!ch) return false;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.value = 1000;
    g.gain.setValueAtTime(0, this.ctx.currentTime);
    g.gain.setTargetAtTime(dbToGain(-12), this.ctx.currentTime, 0.01);
    o.connect(g).connect(ch.inject);
    o.start();
    o.onended = () => g.disconnect();
    this.testTones.set(roomId, o);
    // auto-stop after 10 s so a forgotten tone doesn't run all day
    window.setTimeout(() => {
      if (this.testTones.get(roomId) === o) this.toggleTestTone(roomId);
    }, 10_000);
    this.emit();
    return true;
  }

  isTestToneOn(roomId: number): boolean {
    return this.testTones.has(roomId);
  }

  // ───────────────────────────── rooms ─────────────────────────────

  ensureRoom(roomId: number): RoomChannel {
    let ch = this.rooms.get(roomId);
    if (!ch) {
      ch = new RoomChannel(roomId, this.ctx, this.masterOut, this.override);
      this.rooms.set(roomId, ch);
    }
    return ch;
  }

  removeRoom(roomId: number): void {
    const ch = this.rooms.get(roomId);
    if (!ch) return;
    this.testTones.get(roomId)?.stop();
    this.testTones.delete(roomId);
    ch.dispose(this.masterOut, this.override);
    this.rooms.delete(roomId);
  }

  updateRooms(
    cfg: Array<{
      id: number;
      selected: boolean;
      solo: boolean;
      muted: boolean;
      trimDb: number;
      delayMs: number;
    }>,
  ): void {
    const anySolo = cfg.some((c) => c.solo && c.selected);
    for (const c of cfg) {
      const ch = this.ensureRoom(c.id);
      ch.selected = c.selected;
      ch.soloed = c.solo;
      ch.muted = c.muted;
      ch.trimDb = c.trimDb;
      ch.delayMs = c.delayMs;
      ch.apply(anySolo);
    }
    const live = new Set(cfg.map((c) => c.id));
    for (const id of [...this.rooms.keys()]) if (!live.has(id)) this.removeRoom(id);
  }

  /** Stops everything going out right now (Esc). */
  killAll(): void {
    this.setTalk(false);
    this.setOverride(false);
    this.stopFx();
    this.player.pause();
    for (const id of [...this.testTones.keys()]) this.toggleTestTone(id);
    this.emit();
  }

  /** Which sources are currently producing audio (for the audit log / on-air state). */
  activeSources(): string[] {
    const out: string[] = [];
    if (this.talk === 'live') out.push('mic');
    if (this.overrideActive) out.push('emergency-mic');
    if (this.systemActive) out.push('system');
    if (!this.player.paused) out.push('player');
    if (this.fxSources.size) out.push('soundboard');
    return out;
  }

  async close(): Promise<void> {
    this.stopMic(false);
    this.stopSystemAudio(false);
    this.player.pause();
    await this.ctx.close();
  }
}
