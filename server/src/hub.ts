import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { Logger } from 'pino';
import {
  FRAME_HEADER_BYTES,
  WS_PATH,
  parseClientMessage,
  type ClientInfo,
  type ClientMessage,
  type ConsoleInfo,
  type Presence,
  type PublicRoom,
  type RoomCommand,
  type RoomStats,
  type ServerMessage,
  type SignalPayload,
} from '@voxgrid/shared';
import type { Store } from './db.js';
import type { TokenService } from './auth/tokens.js';
import { lanIPv4s, normalizeIp } from './net.js';

interface BaseConn {
  id: string;
  ws: WebSocket;
  ip: string | null;
  alive: boolean;
}
interface PendingConn extends BaseConn {
  kind: 'pending';
}
export interface ConsoleConn extends BaseConn {
  kind: 'admin';
  consoleId: string;
  slot: number;
  userId: number;
  username: string;
  role: 'owner' | 'operator';
  allowed: Set<number> | null;
  onAir: boolean;
}
export interface RoomConn extends BaseConn {
  kind: 'room';
  roomId: number;
  pv: number;
  since: number;
  clientInfo: ClientInfo;
}
type Conn = PendingConn | ConsoleConn | RoomConn;

export interface HubDeps {
  store: Store;
  tokens: TokenService;
  log: Logger;
  iceServers: unknown[];
}

const toPublicRoom = (r: {
  id: number;
  name: string;
  slug: string;
  color: string;
  passwordEnabled: boolean;
}): PublicRoom => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  color: r.color,
  passwordEnabled: r.passwordEnabled,
});

/** Max WS text message size (SDP offers are the biggest). */
const MAX_TEXT = 64 * 1024;
const MAX_BINARY = 16 * 1024;

export class Hub {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_TEXT,
    perMessageDeflate: false,
  });
  private readonly conns = new Set<Conn>();
  private readonly rooms = new Map<number, RoomConn>();
  private readonly consoles = new Map<string, ConsoleConn>();
  private readonly lastStats = new Map<number, { stats: RoomStats; at: number }>();
  private readonly offlineSince = new Map<number, number>();
  private slotCounter = 0;
  private heartbeat: NodeJS.Timeout;

  constructor(private readonly d: HubDeps) {
    this.heartbeat = setInterval(() => this.sweep(), 15_000);
    this.heartbeat.unref();
  }

  attach(server: HttpServer | HttpsServer): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname !== WS_PATH) return; // let other upgrade handlers (Vite HMR in dev) through
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, req));
    });
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const c of this.conns) c.ws.terminate();
    this.wss.close();
  }

  // ───────────────────────────── public API used by routes / scheduler ─────────────────────────────

  presence(): Presence[] {
    return this.d.store.listRooms().map((r) => this.presenceOf(r.id));
  }

  roomStatsSnapshot(): Record<number, { stats: RoomStats; at: number }> {
    return Object.fromEntries(this.lastStats);
  }

  consoleList(): ConsoleInfo[] {
    return [...this.consoles.values()].map((c) => ({
      consoleId: c.consoleId,
      username: c.username,
      role: c.role,
      onAir: c.onAir,
    }));
  }

  onlineRoomIds(): number[] {
    return [...this.rooms.keys()];
  }

  notifyChanged(what: Extract<ServerMessage, { t: 'changed' }>['what']): void {
    this.toConsoles({ t: 'changed', what });
  }

  kickRoom(roomId: number, reason: string): void {
    const c = this.rooms.get(roomId);
    if (!c) return;
    this.send(c.ws, { t: 'kicked', reason });
    this.rooms.delete(roomId);
    setTimeout(() => c.ws.close(4001, reason.slice(0, 100)), 50);
    this.broadcastPresence(roomId);
  }

  /** Pushes rename/color changes to the connected room page. */
  roomUpdated(roomId: number): void {
    const c = this.rooms.get(roomId);
    const r = this.d.store.getRoom(roomId);
    if (c && r) this.send(c.ws, { t: 'room.updated', room: toPublicRoom(r) });
  }

  sendRoomCommand(roomIds: number[], cmd: RoomCommand, from: string): number {
    let n = 0;
    for (const id of new Set(roomIds)) {
      const c = this.rooms.get(id);
      if (c) {
        this.send(c.ws, { t: 'room.cmd', cmd, from });
        n++;
      }
    }
    return n;
  }

  /** Re-reads users from the DB (role / allowed rooms changed, user deleted). */
  refreshUsers(): void {
    for (const c of this.consoles.values()) {
      const u = this.d.store.getUser(c.userId);
      if (!u) {
        this.send(c.ws, { t: 'kicked', reason: 'Account removed' });
        c.ws.close(4001, 'account removed');
        continue;
      }
      c.role = u.role;
      c.allowed = u.role === 'owner' || !u.allowedRoomIds ? null : new Set(u.allowedRoomIds);
    }
    this.broadcastConsoles();
  }

  broadcastSchedule(msg: Extract<ServerMessage, { t: 'schedule.fired' }>): void {
    this.toConsoles(msg);
  }

  // ───────────────────────────── connection lifecycle ─────────────────────────────

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const xf = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim();
    const conn: PendingConn = {
      id: crypto.randomUUID(),
      ws,
      ip: normalizeIp(xf ?? req.socket.remoteAddress),
      alive: true,
      kind: 'pending',
    };
    this.conns.add(conn);
    let current: Conn = conn;
    const authTimer = setTimeout(() => {
      if (current.kind === 'pending') ws.close(4000, 'auth timeout');
    }, 10_000);

    ws.on('pong', () => (current.alive = true));
    ws.on('message', (data: RawData, isBinary: boolean) => {
      current.alive = true;
      if (isBinary) {
        if (current.kind === 'admin') this.onBinary(current, data);
        return;
      }
      const text = data.toString();
      if (text.length > MAX_TEXT) return;
      const msg = parseClientMessage(text);
      if (!msg) {
        this.send(ws, { t: 'error', message: 'invalid message' });
        return;
      }
      void this.onMessage(current, msg)
        .then((next) => {
          if (next) current = next;
        })
        .catch((err) => this.d.log.error({ err }, 'ws message handler failed'));
    });
    ws.on('close', () => {
      clearTimeout(authTimer);
      this.conns.delete(current);
      if (current.kind === 'room' && this.rooms.get(current.roomId) === current) {
        this.rooms.delete(current.roomId);
        this.offlineSince.set(current.roomId, Date.now());
        this.d.store.audit(`room:${current.roomId}`, 'room.leave', this.roomName(current.roomId), {
          ip: current.ip,
        });
        this.broadcastPresence(current.roomId);
      }
      if (current.kind === 'admin') {
        this.consoles.delete(current.consoleId);
        // tell rooms to drop this console's peer
        for (const r of this.rooms.values())
          this.send(r.ws, {
            t: 'signal.fromConsole',
            consoleId: current.consoleId,
            payload: { kind: 'bye', linkId: '*' },
          });
        if (current.onAir)
          this.d.store.audit(current.username, 'broadcast.stop', null, { reason: 'console disconnected' });
        this.broadcastConsoles();
      }
    });
    ws.on('error', (err) => this.d.log.debug({ err }, 'ws error'));
  }

  private sweep(): void {
    for (const c of this.conns) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        /* closed */
      }
    }
  }

  private async onMessage(c: Conn, msg: ClientMessage): Promise<Conn | void> {
    if (msg.t === 'time.ping') {
      const t1 = Date.now();
      this.send(c.ws, { t: 'time.pong', id: msg.id, t0: msg.t0, t1, t2: Date.now() });
      return;
    }
    if (c.kind === 'pending') {
      if (msg.t === 'auth.admin') return this.authAdmin(c, msg.token);
      if (msg.t === 'auth.room') return this.authRoom(c, msg.token, msg.clientInfo);
      this.send(c.ws, { t: 'auth.error', reason: 'not authenticated' });
      return;
    }
    if (c.kind === 'admin') return this.onConsoleMessage(c, msg);
    return this.onRoomMessage(c, msg);
  }

  private async authAdmin(c: PendingConn, token: string): Promise<Conn | void> {
    const claims = await this.d.tokens.verifyAdmin(token);
    const user = claims ? this.d.store.getUser(claims.uid) : null;
    if (!claims || !user) {
      this.send(c.ws, { t: 'auth.error', reason: 'invalid or expired token' });
      c.ws.close(4003, 'auth');
      return;
    }
    this.conns.delete(c);
    const conn: ConsoleConn = {
      ...c,
      kind: 'admin',
      consoleId: crypto.randomBytes(8).toString('hex'),
      slot: (this.slotCounter = (this.slotCounter + 1) % 65535),
      userId: user.id,
      username: user.username,
      role: user.role,
      allowed: user.role === 'owner' || !user.allowedRoomIds ? null : new Set(user.allowedRoomIds),
      onAir: false,
    };
    this.conns.add(conn);
    this.consoles.set(conn.consoleId, conn);
    this.send(conn.ws, {
      t: 'hello.admin',
      consoleId: conn.consoleId,
      presence: this.presence().filter((p) => this.mayAccess(conn, p.roomId)),
      consoles: this.consoleList(),
      iceServers: this.d.iceServers,
      serverTime: Date.now(),
    });
    this.broadcastConsoles();
    // replay latest stats so the UI is populated immediately
    for (const [roomId, s] of this.lastStats)
      if (this.mayAccess(conn, roomId) && this.rooms.has(roomId))
        this.send(conn.ws, { t: 'room.stats', roomId, stats: s.stats, at: s.at });
    return conn;
  }

  private async authRoom(c: PendingConn, token: string, clientInfo: ClientInfo): Promise<Conn | void> {
    const claims = await this.d.tokens.verifyRoom(token);
    const room = claims ? this.d.store.getRoom(claims.roomId) : null;
    if (!claims || !room || room.passwordVersion !== claims.pv) {
      this.send(c.ws, {
        t: 'kicked',
        reason: room ? 'Room password changed — please sign in again' : 'Invalid room session',
      });
      c.ws.close(4003, 'auth');
      return;
    }
    const prev = this.rooms.get(room.id);
    if (prev) {
      this.send(prev.ws, { t: 'kicked', reason: 'This room was opened on another device' });
      prev.ws.close(4002, 'replaced');
    }
    this.conns.delete(c);
    const conn: RoomConn = {
      ...c,
      kind: 'room',
      roomId: room.id,
      pv: room.passwordVersion,
      since: Date.now(),
      clientInfo,
    };
    this.conns.add(conn);
    this.rooms.set(room.id, conn);
    this.offlineSince.delete(room.id);
    this.send(conn.ws, {
      t: 'hello.room',
      room: toPublicRoom(room),
      settings: {
        volume: room.roomVolume,
        volumeLocked: room.volumeLocked,
        sinkLocked: room.sinkLocked,
        latencyMs: room.latencyMs,
      },
      consoles: this.consoleList(),
      iceServers: this.d.iceServers,
      serverTime: Date.now(),
    });
    this.d.store.audit(`room:${room.id}`, 'room.join', room.name, {
      ip: conn.ip,
      browser: clientInfo.browser,
    });
    this.broadcastPresence(room.id);
    return conn;
  }

  private onConsoleMessage(c: ConsoleConn, msg: ClientMessage): void {
    switch (msg.t) {
      case 'signal.toRoom': {
        if (!this.mayAccess(c, msg.roomId))
          return this.send(c.ws, { t: 'error', message: 'room not allowed' });
        const room = this.rooms.get(msg.roomId);
        if (!room) return;
        for (const payload of this.rewriteMdns(msg.payload, c.ip))
          this.send(room.ws, { t: 'signal.fromConsole', consoleId: c.consoleId, payload });
        return;
      }
      case 'room.cmd': {
        const ids = msg.roomIds.filter((id) => this.mayAccess(c, id));
        this.sendRoomCommand(ids, msg.cmd, c.username);
        if (msg.cmd.k === 'tts' || msg.cmd.k === 'sound')
          this.d.store.audit(c.username, msg.cmd.k === 'tts' ? 'broadcast.tts' : 'broadcast.sound', null, {
            rooms: ids.map((id) => this.roomName(id)),
            ...(msg.cmd.k === 'tts' ? { text: msg.cmd.text.slice(0, 200) } : { source: msg.cmd.source }),
          });
        if (msg.cmd.k === 'reload')
          this.d.store.audit(c.username, 'room.reload', null, { rooms: ids.map((id) => this.roomName(id)) });
        return;
      }
      case 'console.onAir': {
        const ids = msg.roomIds.filter((id) => this.mayAccess(c, id));
        const changed = c.onAir !== msg.onAir;
        c.onAir = msg.onAir;
        if (changed || msg.onAir)
          this.d.store.audit(
            c.username,
            msg.onAir ? (msg.emergency ? 'broadcast.emergency' : 'broadcast.start') : 'broadcast.stop',
            null,
            {
              rooms: ids.map((id) => this.roomName(id)),
              sources: msg.sources,
            },
          );
        this.notifyChanged('audit');
        this.broadcastConsoles();
        return;
      }
      case 'relay.ping': {
        if (!this.mayAccess(c, msg.roomId)) return;
        const room = this.rooms.get(msg.roomId);
        if (room) this.send(room.ws, { t: 'relay.ping', consoleId: c.consoleId, id: msg.id, t0: msg.t0 });
        return;
      }
      default:
        return;
    }
  }

  private onRoomMessage(c: RoomConn, msg: ClientMessage): void {
    if (this.rooms.get(c.roomId) !== c) return; // replaced socket
    switch (msg.t) {
      case 'signal.toConsole': {
        const target = this.consoles.get(msg.consoleId);
        if (!target || !this.mayAccess(target, c.roomId)) return;
        for (const payload of this.rewriteMdns(msg.payload, c.ip))
          this.send(target.ws, { t: 'signal.fromRoom', roomId: c.roomId, payload });
        return;
      }
      case 'room.stats': {
        const at = Date.now();
        this.lastStats.set(c.roomId, { stats: msg.stats, at });
        for (const k of this.consoles.values())
          if (this.mayAccess(k, c.roomId))
            this.send(k.ws, { t: 'room.stats', roomId: c.roomId, stats: msg.stats, at });
        return;
      }
      case 'room.event': {
        for (const k of this.consoles.values())
          if (this.mayAccess(k, c.roomId))
            this.send(k.ws, { t: 'room.event', roomId: c.roomId, event: msg.event, refId: msg.refId });
        return;
      }
      case 'relay.pong': {
        const target = this.consoles.get(msg.consoleId);
        if (target)
          this.send(target.ws, { t: 'relay.pong', roomId: c.roomId, id: msg.id, t0: msg.t0, t1: msg.t1 });
        return;
      }
      default:
        return;
    }
  }

  /** Fallback audio: console → room binary frames. Header roomId is checked, slot stamped by the server. */
  private onBinary(c: ConsoleConn, data: RawData): void {
    const buf = Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.isBuffer(data)
        ? data
        : Buffer.from(data as ArrayBuffer);
    if (buf.length < FRAME_HEADER_BYTES || buf.length > MAX_BINARY) return;
    const roomId = buf.readUInt32LE(4);
    if (!this.mayAccess(c, roomId)) return;
    const room = this.rooms.get(roomId);
    if (!room || room.ws.readyState !== WebSocket.OPEN) return;
    if (room.ws.bufferedAmount > 256 * 1024) return; // receiver can't keep up: drop rather than build latency
    buf.writeUInt16LE(c.slot, 2);
    room.ws.send(buf, { binary: true });
  }

  // ───────────────────────────── helpers ─────────────────────────────

  private mayAccess(c: ConsoleConn, roomId: number): boolean {
    return c.allowed === null || c.allowed.has(roomId);
  }

  private roomName(id: number): string {
    return this.d.store.getRoom(id)?.name ?? `#${id}`;
  }

  private presenceOf(roomId: number): Presence {
    const c = this.rooms.get(roomId);
    return c
      ? { roomId, online: true, since: c.since, ip: c.ip, clientInfo: c.clientInfo }
      : { roomId, online: false, since: this.offlineSince.get(roomId) ?? 0, ip: null, clientInfo: null };
  }

  private broadcastPresence(roomId: number): void {
    const presence = this.presenceOf(roomId);
    for (const k of this.consoles.values())
      if (this.mayAccess(k, roomId)) this.send(k.ws, { t: 'presence', presence });
  }

  private broadcastConsoles(): void {
    const consoles = this.consoleList();
    for (const k of this.consoles.values()) this.send(k.ws, { t: 'consoles', consoles });
    for (const r of this.rooms.values()) this.send(r.ws, { t: 'consoles', consoles });
  }

  private toConsoles(msg: ServerMessage): void {
    for (const k of this.consoles.values()) this.send(k.ws, msg);
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  /**
   * Chrome hides host IPs behind random `*.local` mDNS names unless the page has mic permission.
   * mDNS resolution fails when the network blocks multicast (common on venue Wi-Fi), so we add a
   * copy of each mDNS candidate with the address the server observed for that socket.
   */
  private rewriteMdns(p: SignalPayload, observed: string | null): SignalPayload[] {
    const ips = substituteIps(observed);
    if (!ips.length) return [p];
    if (p.kind === 'ice' && p.candidate) {
      const extra = ips
        .map((ip) => rewriteCandidateLine(p.candidate!.candidate, ip))
        .filter((s): s is string => !!s)
        .map((cand) => ({ ...p, candidate: { ...p.candidate!, candidate: cand } }));
      return [p, ...extra];
    }
    if (p.kind === 'offer' || p.kind === 'answer') {
      const lines = p.sdp.split(/\r\n/);
      const out: string[] = [];
      for (const line of lines) {
        out.push(line);
        if (line.startsWith('a=candidate:')) {
          for (const ip of ips) {
            const r = rewriteCandidateLine(line.slice(2), ip);
            if (r) out.push(`a=${r}`);
          }
        }
      }
      return [{ ...p, sdp: out.join('\r\n') }];
    }
    return [p];
  }
}

function substituteIps(observed: string | null): string[] {
  if (!observed) return [];
  if (observed === '127.0.0.1' || observed === '::1') return ['127.0.0.1', ...lanIPv4s().slice(0, 2)];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(observed)) return [observed];
  return [];
}

/** `candidate:1 1 udp 2122260223 abcd.local 54321 typ host ...` → same with the IP. Null if not mDNS. */
export function rewriteCandidateLine(cand: string, ip: string): string | null {
  const parts = cand.split(' ');
  if (parts.length < 8 || !parts[4]?.endsWith('.local')) return null;
  parts[4] = ip;
  // distinct foundation so the browser doesn't dedupe it against the mDNS one
  parts[0] = `${parts[0]}9`;
  return parts.join(' ');
}
