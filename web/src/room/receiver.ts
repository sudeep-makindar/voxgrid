import {
  readFrameHeader,
  type ConsoleInfo,
  type PublicRoom,
  type RoomCommand,
  type RoomStats,
  type SignalPayload,
  type TransportKind,
} from '@voxgrid/shared';
import { VoxSocket, type SocketStatus } from '../lib/socket';
import { detectBrowser } from '../lib/browser';
import { loadSound } from '../lib/sounds';
import { storage } from '../lib/storage';
import { tuneOpus } from '../transport/sdp';
import { WsAudioReceiver, opusDecodeSupported } from '../transport/wsAudio';

export interface ReceiverSnapshot {
  status: SocketStatus;
  room: PublicRoom | null;
  consoles: ConsoleInfo[];
  volume: number;
  volumeLocked: boolean;
  sinkLocked: boolean;
  latencyMs: number;
  transport: TransportKind;
  level: number;
  playoutMs: number | null;
  packetsLost: number | null;
  jitterMs: number | null;
  bitrateKbps: number | null;
  serverRttMs: number | null;
  clockOffsetMs: number | null;
  battery: { level: number; charging: boolean } | null;
  speaking: boolean;
  identifyAt: number;
  sinkId: string;
  sinkLabel: string | null;
  audioUnlocked: boolean;
  receiving: boolean;
}

interface Peer {
  consoleId: string;
  linkId: string;
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  src: MediaStreamAudioSourceNode | null;
  el: HTMLAudioElement | null;
  pendingIce: RTCIceCandidateInit[];
  lastBytes: number;
  lastBytesAt: number;
}

const SINK_KEY = 'voxgrid.room.sink';
const VOL_KEY = 'voxgrid.room.volume';

/**
 * Receiver side of VOXGRID: answers WebRTC offers from consoles, decodes fallback WS audio,
 * plays room-local announcements (TTS / sounds), and reports stats to the console.
 */
export class RoomReceiver {
  readonly socket: VoxSocket;
  ctx: AudioContext | null = null;
  private mix: GainNode | null = null;
  private duck: GainNode | null = null;
  private localBus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private out: GainNode | null = null;
  private outEl: HTMLAudioElement | null = null;
  private peers = new Map<string, Peer>();
  private fallbacks = new Map<number, WsAudioReceiver>();
  private iceServers: RTCIceServer[] = [];
  private statsTimer: number | undefined;
  private localSources = new Set<AudioScheduledSourceNode>();
  private speakQueue = 0;
  private battery: { level: number; charging: boolean; addEventListener?: unknown } | null = null;
  private levelBuf = new Float32Array(2048);
  private listeners = new Set<(s: ReceiverSnapshot) => void>();
  wakeLockActive = false;

  snap: ReceiverSnapshot = {
    status: 'idle',
    room: null,
    consoles: [],
    volume: storage.get<number>(VOL_KEY, 1),
    volumeLocked: false,
    sinkLocked: false,
    latencyMs: 20,
    transport: 'none',
    level: 0,
    playoutMs: null,
    packetsLost: null,
    jitterMs: null,
    bitrateKbps: null,
    serverRttMs: null,
    clockOffsetMs: null,
    battery: null,
    speaking: false,
    identifyAt: 0,
    sinkId: storage.get<string>(SINK_KEY, ''),
    sinkLabel: null,
    audioUnlocked: false,
    receiving: false,
  };

  constructor(
    token: string,
    private readonly onFatal: (reason: string) => void,
  ) {
    this.socket = new VoxSocket({
      auth: async () => ({ t: 'auth.room', token, clientInfo: detectBrowser() }),
      onFatal: (r) => this.onFatal(r),
      onBinary: (b) => this.onBinary(b),
    });
    this.socket.onStatus((status) => this.update({ status }));
    this.socket.on('hello.room', (m) => {
      this.iceServers = m.iceServers as RTCIceServer[];
      this.update({
        room: m.room,
        consoles: m.consoles,
        volume: m.settings.volumeLocked ? m.settings.volume : this.snap.volume,
        volumeLocked: m.settings.volumeLocked,
        sinkLocked: m.settings.sinkLocked,
        latencyMs: m.settings.latencyMs,
      });
      this.applyVolume();
      this.applyLatency();
    });
    this.socket.on('room.updated', (m) => this.update({ room: m.room }));
    this.socket.on('consoles', (m) => {
      this.update({ consoles: m.consoles });
      // safety: never stay at forced full volume once no console is on air
      if (!m.consoles.some((c) => c.onAir)) this.setEmergency(false);
      // drop peers of consoles that went away
      const live = new Set(m.consoles.map((c) => c.consoleId));
      for (const id of this.peers.keys()) if (!live.has(id)) this.closePeer(id);
    });
    this.socket.on('signal.fromConsole', (m) => void this.onSignal(m.consoleId, m.payload));
    this.socket.on('room.cmd', (m) => this.onCommand(m.cmd));
    this.socket.on('relay.ping', (m) =>
      this.socket.send({
        t: 'relay.pong',
        consoleId: m.consoleId,
        id: m.id,
        t0: m.t0,
        t1: performance.timeOrigin + performance.now(),
      }),
    );
    void this.initBattery();
  }

  start(): void {
    this.socket.start();
    this.statsTimer = window.setInterval(() => void this.reportStats(), 1000);
  }

  destroy(): void {
    clearInterval(this.statsTimer);
    this.socket.destroy();
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    for (const f of this.fallbacks.values()) f.close();
    this.fallbacks.clear();
    speechSynthesis?.cancel();
    void this.ctx?.close();
    this.outEl?.remove();
  }

  subscribe(l: (s: ReceiverSnapshot) => void): () => void {
    this.listeners.add(l);
    l(this.snap);
    return () => this.listeners.delete(l);
  }

  private update(p: Partial<ReceiverSnapshot>): void {
    this.snap = { ...this.snap, ...p };
    this.listeners.forEach((l) => l(this.snap));
  }

  // ───────────────────────────── audio output ─────────────────────────────

  /** Tries to start audio without a gesture (works when autoplay is allowed). */
  async tryAutoUnlock(): Promise<boolean> {
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
      if (ctx.state !== 'running') {
        await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
      }
      if (ctx.state === 'running') {
        await this.setupAudio(ctx);
        return true;
      }
      void ctx.close();
    } catch {
      /* needs a gesture */
    }
    return false;
  }

  /** Call from a user gesture (tap to activate). */
  async unlock(): Promise<void> {
    if (this.ctx) {
      await this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    await ctx.resume();
    await this.setupAudio(ctx);
  }

  private async setupAudio(ctx: AudioContext): Promise<void> {
    this.ctx = ctx;
    this.mix = ctx.createGain();
    this.duck = ctx.createGain();
    this.localBus = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.6;
    this.out = ctx.createGain();
    this.mix.connect(this.duck).connect(this.analyser);
    this.localBus.connect(this.analyser);
    this.analyser.connect(this.out);

    const ctxSink = 'setSinkId' in AudioContext.prototype;
    if (ctxSink) {
      this.out.connect(ctx.destination);
    } else {
      // Firefox/Safari: route through an <audio> element (supports setSinkId on Firefox)
      const dest = ctx.createMediaStreamDestination();
      this.out.connect(dest);
      const el = new Audio();
      el.srcObject = dest.stream;
      el.autoplay = true;
      this.outEl = el;
      void el.play().catch(() => {});
    }

    // keep-alive: an inaudible tone keeps the output device and the tab's audio thread awake
    const keep = ctx.createOscillator();
    const kg = ctx.createGain();
    keep.frequency.value = 20;
    kg.gain.value = 0.00005;
    keep.connect(kg).connect(ctx.destination);
    keep.start();

    ctx.onstatechange = () => {
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted')
        void ctx.resume().catch(() => {});
    };

    this.applyVolume();
    if (this.snap.sinkId) await this.setSink(this.snap.sinkId).catch(() => this.update({ sinkId: '' }));
    for (const p of this.peers.values()) this.attachPeerAudio(p);
    this.update({ audioUnlocked: true });
  }

  setVolume(v: number, fromAdmin = false): void {
    if (this.snap.volumeLocked && !fromAdmin) return;
    const volume = Math.max(0, Math.min(1, v));
    storage.set(VOL_KEY, volume);
    this.update({ volume });
    this.applyVolume();
  }

  private emergency = false;

  private applyVolume(): void {
    if (this.out && this.ctx)
      this.out.gain.setTargetAtTime(this.emergency ? 1 : this.snap.volume, this.ctx.currentTime, 0.03);
  }

  private setEmergency(on: boolean): void {
    if (this.emergency === on) return;
    this.emergency = on;
    this.applyVolume();
  }

  async listSinks(): Promise<MediaDeviceInfo[]> {
    const all = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
    return all.filter((d) => d.kind === 'audiooutput');
  }

  /** Output device labels are hidden until the page has had media permission once. */
  async revealDeviceNames(): Promise<void> {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
  }

  async setSink(deviceId: string, fromUser = false): Promise<void> {
    if (fromUser && this.snap.sinkLocked) return;
    const target = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (target?.setSinkId) await target.setSinkId(deviceId);
    else if (this.outEl && 'setSinkId' in this.outEl)
      await (this.outEl as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> }).setSinkId(
        deviceId,
      );
    storage.set(SINK_KEY, deviceId);
    const label = (await this.listSinks()).find((d) => d.deviceId === deviceId)?.label ?? null;
    this.update({ sinkId: deviceId, sinkLabel: label });
  }

  // ───────────────────────────── WebRTC ─────────────────────────────

  private async onSignal(consoleId: string, p: SignalPayload): Promise<void> {
    if (p.kind === 'bye') {
      if (p.linkId === '*' || this.peers.get(consoleId)?.linkId === p.linkId) this.closePeer(consoleId);
      return;
    }
    if (p.kind === 'fallback') {
      if (p.on && p.codec === 'opus' && !(await opusDecodeSupported()))
        this.socket.send({
          t: 'signal.toConsole',
          consoleId,
          payload: { kind: 'fallback', linkId: p.linkId, on: true, codec: 'pcm' },
        });
      return;
    }
    if (p.kind === 'offer') {
      this.closePeer(consoleId);
      const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
      const peer: Peer = {
        consoleId,
        linkId: p.linkId,
        pc,
        stream: null,
        src: null,
        el: null,
        pendingIce: [],
        lastBytes: 0,
        lastBytesAt: 0,
      };
      this.peers.set(consoleId, peer);
      pc.ontrack = (e) => {
        peer.stream = e.streams[0] ?? new MediaStream([e.track]);
        this.applyLatency();
        this.attachPeerAudio(peer);
      };
      pc.ondatachannel = (e) => {
        const dc = e.channel;
        dc.onmessage = (ev) => {
          try {
            const m = JSON.parse(ev.data as string) as { t: string; id: number; t0: number };
            if (m.t === 'p')
              dc.send(
                JSON.stringify({
                  t: 'q',
                  id: m.id,
                  t0: m.t0,
                  t1: performance.timeOrigin + performance.now(),
                }),
              );
          } catch {
            /* ignore */
          }
        };
      };
      pc.onicecandidate = (e) => {
        const c = e.candidate;
        this.socket.send({
          t: 'signal.toConsole',
          consoleId,
          payload: {
            kind: 'ice',
            linkId: p.linkId,
            candidate: c
              ? {
                  candidate: c.candidate,
                  sdpMid: c.sdpMid,
                  sdpMLineIndex: c.sdpMLineIndex,
                  usernameFragment: c.usernameFragment,
                }
              : null,
          },
        });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && this.peers.get(consoleId) === peer) {
          this.socket.send({ t: 'signal.toConsole', consoleId, payload: { kind: 'bye', linkId: p.linkId } });
          this.closePeer(consoleId);
        }
      };
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: p.sdp });
        for (const c of peer.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        const answer = await pc.createAnswer();
        answer.sdp = tuneOpus(answer.sdp ?? '');
        await pc.setLocalDescription(answer);
        this.socket.send({
          t: 'signal.toConsole',
          consoleId,
          payload: { kind: 'answer', sdp: pc.localDescription!.sdp, linkId: p.linkId },
        });
      } catch (err) {
        console.warn('[voxgrid] answer failed', err);
        this.socket.send({ t: 'signal.toConsole', consoleId, payload: { kind: 'bye', linkId: p.linkId } });
        this.closePeer(consoleId);
      }
      return;
    }
    if (p.kind === 'ice') {
      const peer = this.peers.get(consoleId);
      if (!peer || peer.linkId !== p.linkId || !p.candidate) return;
      if (!peer.pc.remoteDescription) peer.pendingIce.push(p.candidate);
      else void peer.pc.addIceCandidate(p.candidate).catch(() => {});
    }
  }

  private attachPeerAudio(peer: Peer): void {
    if (!peer.stream || !this.ctx || !this.mix || peer.src) return;
    // Chrome only feeds remote WebRTC audio into Web Audio when the stream is also attached to a media element
    const el = new Audio();
    el.muted = true;
    el.srcObject = peer.stream;
    void el.play().catch(() => {});
    peer.el = el;
    peer.src = this.ctx.createMediaStreamSource(peer.stream);
    peer.src.connect(this.mix);
  }

  private closePeer(consoleId: string): void {
    const p = this.peers.get(consoleId);
    if (!p) return;
    this.peers.delete(consoleId);
    p.src?.disconnect();
    if (p.el) {
      p.el.pause();
      p.el.srcObject = null;
    }
    p.pc.ontrack = null;
    p.pc.onconnectionstatechange = null;
    p.pc.close();
  }

  setLatency(ms: number): void {
    this.update({ latencyMs: ms });
    this.applyLatency();
  }

  private applyLatency(): void {
    const ms = this.snap.latencyMs;
    for (const p of this.peers.values())
      for (const r of p.pc.getReceivers()) {
        const rr = r as unknown as { jitterBufferTarget?: number | null; playoutDelayHint?: number };
        try {
          if ('jitterBufferTarget' in r) rr.jitterBufferTarget = ms;
          else if ('playoutDelayHint' in r) rr.playoutDelayHint = ms / 1000;
        } catch {
          /* unsupported value */
        }
      }
    for (const f of this.fallbacks.values()) f.setTarget(ms + 40);
  }

  // ───────────────────────────── fallback (WS) audio ─────────────────────────────

  private onBinary(buf: ArrayBuffer): void {
    if (!this.ctx || !this.mix) return;
    const h = readFrameHeader(new DataView(buf));
    if (!h) return;
    let r = this.fallbacks.get(h.slot);
    if (!r) {
      r = new WsAudioReceiver(this.ctx, this.mix, this.snap.latencyMs + 40);
      this.fallbacks.set(h.slot, r);
    }
    r.handleFrame(buf);
  }

  // ───────────────────────────── commands + local playback ─────────────────────────────

  private onCommand(cmd: RoomCommand): void {
    switch (cmd.k) {
      case 'volume':
        this.setVolume(cmd.value, true);
        break;
      case 'locks':
        this.update({ volumeLocked: cmd.volumeLocked, sinkLocked: cmd.sinkLocked });
        break;
      case 'latency':
        this.setLatency(cmd.targetMs);
        break;
      case 'reload':
        location.reload();
        break;
      case 'identify':
        this.update({ identifyAt: Date.now() });
        void this.playSound('builtin:ding', 0.6);
        break;
      case 'tts':
        void this.speak(cmd);
        break;
      case 'sound':
        void this.playSound(cmd.source, cmd.volume ?? 1);
        break;
      case 'emergency':
        this.setEmergency(cmd.on);
        break;
      case 'stopLocal':
        speechSynthesis?.cancel();
        for (const s of this.localSources) s.stop();
        this.localSources.clear();
        break;
    }
  }

  async playSound(source: string, volume = 1): Promise<number> {
    if (!this.ctx || !this.localBus) return 0;
    try {
      const buf = await loadSound(this.ctx, source);
      const s = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      g.gain.value = volume;
      s.buffer = buf;
      s.connect(g).connect(this.localBus);
      this.localSources.add(s);
      s.onended = () => this.localSources.delete(s);
      s.start();
      return buf.duration;
    } catch (err) {
      console.warn('[voxgrid] sound failed', err);
      return 0;
    }
  }

  /** Text-to-speech is spoken locally on the room laptop (browsers can't stream speechSynthesis). */
  private async speak(cmd: Extract<RoomCommand, { k: 'tts' }>): Promise<void> {
    if (typeof speechSynthesis === 'undefined') return;
    this.setSpeaking(true, cmd.id);
    this.speakQueue++;
    try {
      if (cmd.chime) {
        const d = await this.playSound('builtin:chime', 0.8);
        await new Promise((r) => setTimeout(r, Math.max(0, d * 1000 - 900)));
      }
      const voices = await getVoices();
      const voice =
        voices.find((v) => v.name === cmd.voice) ??
        voices.find((v) => cmd.lang && v.lang === cmd.lang) ??
        voices.find((v) => cmd.lang && v.lang.startsWith(cmd.lang.split('-')[0]!)) ??
        voices.find((v) => v.default) ??
        null;
      // Chrome stops long utterances after ~15 s: speak sentence by sentence
      const parts = cmd.text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [cmd.text];
      for (const part of parts) {
        if (!part.trim()) continue;
        await new Promise<void>((resolve) => {
          const u = new SpeechSynthesisUtterance(part.trim());
          if (voice) u.voice = voice;
          if (cmd.lang) u.lang = cmd.lang;
          u.rate = cmd.rate ?? 1;
          u.pitch = cmd.pitch ?? 1;
          u.volume = Math.min(1, (cmd.volume ?? 1) * this.snap.volume);
          u.onend = () => resolve();
          u.onerror = () => resolve();
          speechSynthesis.speak(u);
        });
      }
    } finally {
      if (--this.speakQueue === 0) this.setSpeaking(false, cmd.id);
    }
  }

  private setSpeaking(on: boolean, refId: string): void {
    this.update({ speaking: on });
    if (this.duck && this.ctx)
      this.duck.gain.setTargetAtTime(on ? 0.3 : 1, this.ctx.currentTime, on ? 0.05 : 0.3);
    this.socket.send({ t: 'room.event', event: on ? 'speaking' : 'idle', refId });
  }

  // ───────────────────────────── stats ─────────────────────────────

  private async initBattery(): Promise<void> {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener: (e: string, f: () => void) => void;
      }>;
    };
    if (!nav.getBattery) return;
    try {
      const b = await nav.getBattery();
      this.battery = b;
      const upd = () => this.update({ battery: { level: b.level, charging: b.charging } });
      upd();
      b.addEventListener('levelchange', upd);
      b.addEventListener('chargingchange', upd);
    } catch {
      /* unsupported */
    }
  }

  private level(): number {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.levelBuf);
    let sum = 0;
    for (let i = 0; i < this.levelBuf.length; i++) sum += this.levelBuf[i]! ** 2;
    return Math.min(1, Math.sqrt(sum / this.levelBuf.length));
  }

  private async reportStats(): Promise<void> {
    // expire fallback receivers that stopped receiving
    const now = performance.now();
    for (const [slot, f] of this.fallbacks)
      if (now - f.lastFrameAt > 4000 && f.received > 0) {
        f.close();
        this.fallbacks.delete(slot);
      }

    let transport: TransportKind = 'none';
    let playoutMs: number | null = null;
    let packetsLost: number | null = null;
    let packetsReceived: number | null = null;
    let jitterMs: number | null = null;
    let bitrateKbps: number | null = null;

    for (const p of this.peers.values()) {
      if (p.pc.connectionState !== 'connected') continue;
      transport = 'webrtc';
      try {
        const report = await p.pc.getStats();
        report.forEach((s: RTCStats & Record<string, unknown>) => {
          if (s.type !== 'inbound-rtp' || s.kind !== 'audio') return;
          const emitted = s.jitterBufferEmittedCount as number | undefined;
          if (emitted) playoutMs = ((s.jitterBufferDelay as number) / emitted) * 1000;
          packetsLost = (packetsLost ?? 0) + ((s.packetsLost as number) ?? 0);
          packetsReceived = (packetsReceived ?? 0) + ((s.packetsReceived as number) ?? 0);
          if (typeof s.jitter === 'number') jitterMs = s.jitter * 1000;
          const bytes = s.bytesReceived as number;
          if (p.lastBytesAt)
            bitrateKbps = (bitrateKbps ?? 0) + ((bytes - p.lastBytes) * 8) / (s.timestamp - p.lastBytesAt);
          p.lastBytes = bytes;
          p.lastBytesAt = s.timestamp;
        });
      } catch {
        /* closed */
      }
    }
    for (const f of this.fallbacks.values()) {
      if (now - f.lastFrameAt > 2000) continue;
      if (transport === 'none') transport = f.codec === 'opus' ? 'ws-opus' : 'ws-pcm';
      playoutMs ??= f.bufferedMs;
      packetsLost = (packetsLost ?? 0) + f.lost;
      packetsReceived = (packetsReceived ?? 0) + f.received;
      bitrateKbps = (bitrateKbps ?? 0) + f.bitrateKbps;
    }

    const level = this.level();
    const stats: RoomStats = {
      level,
      transport,
      playoutMs,
      packetsLost,
      packetsReceived,
      jitterMs,
      bitrateKbps,
      clockOffsetMs: this.socket.clock.offset,
      serverRttMs: this.socket.clock.lastRtt,
      battery: this.snap.battery,
      audioUnlocked: !!this.ctx && this.ctx.state === 'running',
      volume: this.snap.volume,
      sinkLabel: this.snap.sinkLabel,
      visible: document.visibilityState === 'visible',
      wakeLock: this.wakeLockActive,
      speaking: this.snap.speaking,
    };
    this.socket.send({ t: 'room.stats', stats });
    this.update({
      transport,
      playoutMs,
      packetsLost,
      jitterMs,
      bitrateKbps,
      serverRttMs: stats.serverRttMs,
      clockOffsetMs: stats.clockOffsetMs,
      receiving: level > 0.003,
      audioUnlocked: stats.audioUnlocked,
    });
  }

  /** live analyser for the visualizer */
  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }
}

let voicesPromise: Promise<SpeechSynthesisVoice[]> | null = null;
export function getVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof speechSynthesis === 'undefined') return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  voicesPromise ??= new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
  return voicesPromise;
}
