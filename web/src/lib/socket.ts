import { WS_PATH, parseServerMessage, type ClientMessage, type ServerMessage } from '@voxgrid/shared';
import { ClockSync } from './clock';

export type SocketStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'stopped';
type MsgOf<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;
type Handler<T extends ServerMessage['t']> = (m: MsgOf<T>) => void;

export interface VoxSocketOptions {
  /** Builds the auth message for each (re)connect. Return null to stop (no credentials). */
  auth: () => Promise<ClientMessage | null>;
  /** Called on `kicked` / `auth.error`; the socket stops reconnecting. */
  onFatal?: (reason: string) => void;
  onBinary?: (data: ArrayBuffer) => void;
}

/**
 * Control-channel WebSocket with authentication, exponential-backoff reconnect,
 * NTP-style clock sync against the server and typed message dispatch.
 */
export class VoxSocket {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<(m: ServerMessage) => void>>();
  private statusListeners = new Set<(s: SocketStatus) => void>();
  private attempt = 0;
  private retryTimer: number | undefined;
  private pingTimer: number | undefined;
  private pingId = 0;
  private stopped = false;
  private authed = false;
  /** true while an open() is awaiting credentials, so kicks don't start a second socket */
  private opening = false;
  readonly clock = new ClockSync();
  status: SocketStatus = 'idle';
  lastMessageAt = 0;

  constructor(private readonly opts: VoxSocketOptions) {
    window.addEventListener('online', this.kick);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.ws?.close(1000);
    this.ws = null;
    this.setStatus('stopped');
  }

  destroy(): void {
    this.stop();
    window.removeEventListener('online', this.kick);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.handlers.clear();
    this.statusListeners.clear();
  }

  get isOpen(): boolean {
    return this.authed && this.ws?.readyState === WebSocket.OPEN;
  }

  /** Server time estimate (ms). */
  serverNow(): number {
    return Date.now() + (this.clock.offset ?? 0);
  }

  send(msg: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  sendBinary(data: ArrayBuffer | ArrayBufferView): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.authed) return false;
    if (this.ws.bufferedAmount > 512 * 1024) return false; // congestion: drop audio rather than queue latency
    this.ws.send(data as ArrayBuffer);
    return true;
  }

  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  on<T extends ServerMessage['t']>(t: T, h: Handler<T>): () => void {
    const set = this.handlers.get(t) ?? new Set();
    set.add(h as (m: ServerMessage) => void);
    this.handlers.set(t, set);
    return () => set.delete(h as (m: ServerMessage) => void);
  }

  onStatus(l: (s: SocketStatus) => void): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  // ───────────────────────────── internals ─────────────────────────────

  private setStatus(s: SocketStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.statusListeners.forEach((l) => l(s));
  }

  private kick = (): void => {
    if (this.stopped || this.opening) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
      clearTimeout(this.retryTimer);
      this.attempt = 0;
      this.open();
    }
  };

  private onVisible = (): void => {
    if (document.visibilityState === 'visible') this.kick();
  };

  private async open(): Promise<void> {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');
    this.opening = true;
    let authMsg: ClientMessage | null;
    try {
      authMsg = await this.opts.auth();
    } finally {
      this.opening = false;
    }
    if (this.stopped) return;
    if (!authMsg) {
      this.setStatus('stopped');
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${WS_PATH}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.authed = false;

    ws.onopen = () => ws.send(JSON.stringify(authMsg));
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      if (typeof ev.data !== 'string') {
        this.opts.onBinary?.(ev.data as ArrayBuffer);
        return;
      }
      const msg = parseServerMessage(ev.data);
      if (!msg) return;
      if (msg.t === 'time.pong') {
        this.clock.add(msg.t0, msg.t1, msg.t2, Date.now());
      } else if (msg.t === 'hello.admin' || msg.t === 'hello.room') {
        this.authed = true;
        this.attempt = 0;
        this.setStatus('open');
        this.startPings();
      } else if (msg.t === 'kicked' || msg.t === 'auth.error') {
        this.stopped = true;
        this.opts.onFatal?.(msg.reason);
      }
      this.handlers.get(msg.t)?.forEach((h) => {
        try {
          h(msg);
        } catch (err) {
          console.error('[voxgrid] handler failed', msg.t, err);
        }
      });
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.authed = false;
      clearInterval(this.pingTimer);
      if (this.stopped) {
        this.setStatus('stopped');
        return;
      }
      this.scheduleRetry();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  /** Drop a half-open socket without waiting for a close handshake that may never come. */
  private forceReconnect(): void {
    const ws = this.ws;
    this.ws = null;
    this.authed = false;
    clearInterval(this.pingTimer);
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    if (!this.stopped) this.scheduleRetry();
  }

  private scheduleRetry(): void {
    this.setStatus('reconnecting');
    const base = Math.min(10_000, 500 * 2 ** this.attempt);
    const delay = base / 2 + Math.random() * (base / 2);
    this.attempt++;
    this.retryTimer = window.setTimeout(() => void this.open(), delay);
  }

  private startPings(): void {
    clearInterval(this.pingTimer);
    this.clock.reset();
    // burst for a quick initial estimate, then every 2 s (also detects half-open sockets)
    let burst = 5;
    const ping = () => this.send({ t: 'time.ping', id: ++this.pingId, t0: Date.now() });
    ping();
    this.pingTimer = window.setInterval(() => {
      ping();
      if (burst > 0 && --burst === 0) {
        clearInterval(this.pingTimer);
        this.pingTimer = window.setInterval(() => {
          ping();
          // no traffic for 8 s: the socket is dead even if the browser hasn't noticed
          if (Date.now() - this.lastMessageAt > 8000) this.forceReconnect();
        }, 2000);
      }
    }, 250);
  }
}
