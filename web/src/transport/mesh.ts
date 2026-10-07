import { WEBRTC_CONNECT_TIMEOUT_MS, type SignalPayload, type TransportKind } from '@voxgrid/shared';
import type { VoxSocket } from '../lib/socket';
import { ClockSync } from '../lib/clock';
import { tuneOpus } from './sdp';
import { WsAudioSender, type WsCodec } from './wsAudio';
import type { AudioLink, AudioTransport, LinkState, LinkStats } from './types';

const rid = () => Math.random().toString(36).slice(2, 10);

interface PingMsg {
  t: 'p' | 'q';
  id: number;
  t0: number;
  t1?: number;
}

/**
 * Console → one room. Tries WebRTC first; if it is not `connected` within ~6 s (or fails later),
 * audio is streamed over the WebSocket instead until WebRTC recovers.
 */
export class ConsoleLink implements AudioLink {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private linkId = '';
  private connectTimer: number | undefined;
  private retryTimer: number | undefined;
  private pingTimer: number | undefined;
  private disconnectTimer: number | undefined;
  private fallback: WsAudioSender | null = null;
  private attempts = 0;
  private pingId = 0;
  private pendingIce: RTCIceCandidateInit[] = [];
  private lastBytes = 0;
  private lastBytesAt = 0;
  private closed = false;
  readonly clock = new ClockSync(10);
  state: LinkState = 'connecting';
  onStateChange?: (s: LinkState) => void;

  constructor(
    readonly roomId: number,
    private readonly stream: MediaStream,
    private readonly tap: AudioNode,
    private readonly ctx: AudioContext,
    private readonly socket: VoxSocket,
    private readonly iceServers: RTCIceServer[],
  ) {
    this.connect();
    this.pingTimer = window.setInterval(() => this.ping(), 2000);
  }

  private setState(s: LinkState): void {
    if (this.state === s) return;
    this.state = s;
    this.onStateChange?.(s);
  }

  private signal(payload: SignalPayload): void {
    this.socket.send({ t: 'signal.toRoom', roomId: this.roomId, payload });
  }

  private connect(): void {
    if (this.closed) return;
    this.teardownPc();
    this.linkId = rid();
    const linkId = this.linkId;
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
    this.pc = pc;
    const track = this.stream.getAudioTracks()[0];
    if (track) {
      const sender = pc.addTrack(track, this.stream);
      void this.tuneSender(sender);
    }
    this.dc = pc.createDataChannel('vox', { ordered: false, maxRetransmits: 0 });
    this.dc.onmessage = (e) => this.onDcMessage(e.data);

    pc.onicecandidate = (e) => {
      if (this.linkId !== linkId) return;
      const c = e.candidate;
      this.signal({
        kind: 'ice',
        linkId,
        candidate: c
          ? {
              candidate: c.candidate,
              sdpMid: c.sdpMid,
              sdpMLineIndex: c.sdpMLineIndex,
              usernameFragment: c.usernameFragment,
            }
          : null,
      });
    };
    pc.onconnectionstatechange = () => {
      if (this.linkId !== linkId) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(this.connectTimer);
        clearTimeout(this.disconnectTimer);
        this.attempts = 0;
        this.stopFallback();
        this.setState('connected');
      } else if (s === 'failed') {
        this.onRtcProblem();
      } else if (s === 'disconnected') {
        // transient on Wi-Fi; give ICE a moment to recover before falling back
        clearTimeout(this.disconnectTimer);
        this.disconnectTimer = window.setTimeout(() => {
          if (this.pc === pc && pc.connectionState !== 'connected') this.onRtcProblem();
        }, 3000);
      }
    };

    this.connectTimer = window.setTimeout(() => {
      if (this.pc === pc && pc.connectionState !== 'connected') {
        void this.startFallback();
        // keep trying WebRTC in the background with backoff
        this.scheduleRetry();
      }
    }, WEBRTC_CONNECT_TIMEOUT_MS);

    void (async () => {
      try {
        const offer = await pc.createOffer();
        offer.sdp = tuneOpus(offer.sdp ?? '');
        await pc.setLocalDescription(offer);
        if (this.linkId === linkId) this.signal({ kind: 'offer', sdp: pc.localDescription!.sdp, linkId });
      } catch (err) {
        console.warn('[voxgrid] offer failed', err);
        this.onRtcProblem();
      }
    })();
  }

  private async tuneSender(sender: RTCRtpSender): Promise<void> {
    try {
      const p = sender.getParameters();
      if (!p.encodings?.length) p.encodings = [{}];
      p.encodings[0]!.maxBitrate = 128000;
      p.encodings[0]!.priority = 'high';
      p.encodings[0]!.networkPriority = 'high';
      await sender.setParameters(p);
    } catch {
      /* not supported before negotiation in some browsers — SDP tuning still applies */
    }
  }

  private onRtcProblem(): void {
    if (this.closed) return;
    void this.startFallback();
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    const delay = Math.min(30_000, 2000 * 2 ** this.attempts++);
    this.retryTimer = window.setTimeout(() => this.connect(), delay);
  }

  private async startFallback(): Promise<void> {
    if (this.fallback || this.closed) return;
    const sender = new WsAudioSender(this.ctx, this.tap, this.roomId, (buf) => this.socket.sendBinary(buf));
    this.fallback = sender;
    const codec = await sender.start('opus');
    if (this.fallback !== sender) return;
    this.signal({ kind: 'fallback', linkId: this.linkId, on: true, codec });
    this.setState('fallback');
  }

  private stopFallback(): void {
    if (!this.fallback) return;
    this.fallback.close();
    this.fallback = null;
    this.signal({ kind: 'fallback', linkId: this.linkId, on: false });
  }

  handleSignal(p: SignalPayload): void {
    if (p.kind === 'bye') {
      // room dropped its side (page reload / peer failure) → renegotiate quickly
      if (p.linkId === this.linkId || p.linkId === '*') {
        this.attempts = 0;
        clearTimeout(this.retryTimer);
        this.retryTimer = window.setTimeout(() => this.connect(), 300);
      }
      return;
    }
    if (p.kind === 'fallback') {
      // room requests a codec it can decode
      if (p.on && p.codec && this.fallback) this.fallback.setCodec(p.codec as WsCodec);
      return;
    }
    if (p.linkId !== this.linkId || !this.pc) return;
    const pc = this.pc;
    if (p.kind === 'answer') {
      void pc
        .setRemoteDescription({ type: 'answer', sdp: p.sdp })
        .then(async () => {
          for (const c of this.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        })
        .catch((err) => {
          console.warn('[voxgrid] setRemoteDescription failed', err);
          this.onRtcProblem();
        });
    } else if (p.kind === 'ice') {
      if (!p.candidate) return;
      if (!pc.remoteDescription) this.pendingIce.push(p.candidate);
      else void pc.addIceCandidate(p.candidate).catch(() => {});
    }
  }

  // ───────────── direct console↔room clock pings ─────────────

  private ping(): void {
    const msg: PingMsg = { t: 'p', id: ++this.pingId, t0: performance.timeOrigin + performance.now() };
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(msg));
    else this.socket.send({ t: 'relay.ping', roomId: this.roomId, id: msg.id, t0: msg.t0 });
  }

  private onDcMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    try {
      const m = JSON.parse(data) as PingMsg;
      if (m.t === 'q' && typeof m.t1 === 'number') this.onPong(m.t0, m.t1);
    } catch {
      /* ignore */
    }
  }

  /** room replied (via data channel or relayed WS); t1 = room wall clock at reply */
  onPong(t0: number, t1: number): void {
    const t3 = performance.timeOrigin + performance.now();
    this.clock.add(t0, t1, t1, t3);
  }

  async stats(): Promise<LinkStats> {
    const base: LinkStats = {
      transport: this.transportKind(),
      state: this.state,
      iceState: this.pc?.iceConnectionState ?? 'closed',
      candidatePair: null,
      rttMs: this.clock.lastRtt,
      offsetMs: this.clock.offset,
      jitterMs: this.clock.jitter,
      packetsLost: null,
      fractionLost: null,
      bitrateKbps: this.fallback ? this.fallback.bitrateKbps : null,
    };
    if (!this.pc || this.state !== 'connected') return base;
    try {
      const report = await this.pc.getStats();
      let pairId: string | undefined;
      report.forEach((s: RTCStats & Record<string, unknown>) => {
        if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId as string;
      });
      report.forEach((s: RTCStats & Record<string, unknown>) => {
        if (s.type === 'outbound-rtp' && s.kind === 'audio') {
          const bytes = s.bytesSent as number;
          if (this.lastBytesAt)
            base.bitrateKbps = ((bytes - this.lastBytes) * 8) / (s.timestamp - this.lastBytesAt);
          this.lastBytes = bytes;
          this.lastBytesAt = s.timestamp;
        }
        if (s.type === 'remote-inbound-rtp' && s.kind === 'audio') {
          if (typeof s.roundTripTime === 'number') base.rttMs = s.roundTripTime * 1000;
          if (typeof s.jitter === 'number') base.jitterMs = s.jitter * 1000;
          if (typeof s.packetsLost === 'number') base.packetsLost = s.packetsLost;
          if (typeof s.fractionLost === 'number') base.fractionLost = s.fractionLost;
        }
        if (
          s.type === 'candidate-pair' &&
          (s.id === pairId || (!pairId && s.nominated && s.state === 'succeeded'))
        ) {
          const l = report.get(s.localCandidateId as string) as Record<string, unknown> | undefined;
          const r = report.get(s.remoteCandidateId as string) as Record<string, unknown> | undefined;
          if (l && r)
            base.candidatePair = `${l.candidateType}/${l.protocol} → ${r.candidateType} ${r.address ?? r.ip ?? ''}`;
        }
      });
    } catch {
      /* closed mid-call */
    }
    return base;
  }

  private transportKind(): TransportKind {
    if (this.state === 'connected') return 'webrtc';
    if (this.fallback) return this.fallback.codec === 'opus' ? 'ws-opus' : 'ws-pcm';
    return 'none';
  }

  restart(): void {
    this.attempts = 0;
    clearTimeout(this.retryTimer);
    this.connect();
  }

  private teardownPc(): void {
    clearTimeout(this.connectTimer);
    clearTimeout(this.disconnectTimer);
    this.pendingIce = [];
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.onicecandidate = null;
      this.pc.close();
    }
    this.dc = null;
    this.pc = null;
  }

  close(): void {
    if (this.closed) return;
    this.signal({ kind: 'bye', linkId: this.linkId });
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.stopFallback();
    this.teardownPc();
    this.setState('closed');
  }
}

/** Mesh transport: one ConsoleLink (RTCPeerConnection) per room. */
export class MeshTransport implements AudioTransport {
  private links = new Map<number, ConsoleLink>();
  iceServers: RTCIceServer[] = [];
  onLinkState?: (roomId: number, s: LinkState) => void;

  constructor(
    private readonly ctx: AudioContext,
    private readonly socket: VoxSocket,
  ) {}

  open(roomId: number, stream: MediaStream, tap: AudioNode): ConsoleLink {
    this.links.get(roomId)?.close();
    const link = new ConsoleLink(roomId, stream, tap, this.ctx, this.socket, this.iceServers);
    link.onStateChange = (s) => this.onLinkState?.(roomId, s);
    this.links.set(roomId, link);
    this.onLinkState?.(roomId, link.state);
    return link;
  }

  get(roomId: number): ConsoleLink | undefined {
    return this.links.get(roomId);
  }

  ids(): number[] {
    return [...this.links.keys()];
  }

  handleSignal(roomId: number, payload: SignalPayload): void {
    this.links.get(roomId)?.handleSignal(payload);
  }

  close(roomId: number): void {
    this.links.get(roomId)?.close();
    this.links.delete(roomId);
    this.onLinkState?.(roomId, 'closed');
  }

  closeAll(): void {
    for (const id of [...this.links.keys()]) this.close(id);
  }
}
