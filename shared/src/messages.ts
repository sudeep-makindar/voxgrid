import { z } from 'zod';
import { PublicRoomSchema, ScheduleActionSchema } from './models.js';

/**
 * WebSocket protocol. Every text frame is JSON validated with these schemas on both ends.
 * The server never trusts the client: authorization is resolved from the socket's authenticated identity.
 */

// ───────────────────────────── signaling payloads ─────────────────────────────

export const SignalPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('offer'), sdp: z.string().max(20000), linkId: z.string().max(64) }),
  z.object({ kind: z.literal('answer'), sdp: z.string().max(20000), linkId: z.string().max(64) }),
  z.object({
    kind: z.literal('ice'),
    linkId: z.string().max(64),
    candidate: z
      .object({
        candidate: z.string().max(2000),
        sdpMid: z.string().nullable().optional(),
        sdpMLineIndex: z.number().int().nullable().optional(),
        usernameFragment: z.string().nullable().optional(),
      })
      .nullable(),
  }),
  /** Console asks the room to start/stop decoding WS audio frames (WebRTC fallback). */
  z.object({
    kind: z.literal('fallback'),
    linkId: z.string().max(64),
    on: z.boolean(),
    codec: z.enum(['opus', 'pcm']).optional(),
  }),
  /** Console closed the link (room should drop its peer). */
  z.object({ kind: z.literal('bye'), linkId: z.string().max(64) }),
]);
export type SignalPayload = z.infer<typeof SignalPayloadSchema>;

// ───────────────────────────── room commands ─────────────────────────────

export const RoomCommandSchema = z.discriminatedUnion('k', [
  z.object({ k: z.literal('volume'), value: z.number().min(0).max(1) }),
  z.object({ k: z.literal('locks'), volumeLocked: z.boolean(), sinkLocked: z.boolean() }),
  z.object({ k: z.literal('latency'), targetMs: z.number().min(0).max(1000) }),
  z.object({ k: z.literal('reload') }),
  z.object({ k: z.literal('identify') }),
  z.object({
    k: z.literal('tts'),
    id: z.string().max(64),
    text: z.string().min(1).max(2000),
    voice: z.string().max(200).optional(),
    lang: z.string().max(20).optional(),
    rate: z.number().min(0.5).max(2).optional(),
    pitch: z.number().min(0).max(2).optional(),
    volume: z.number().min(0).max(1).optional(),
    chime: z.boolean().optional(),
  }),
  z.object({
    k: z.literal('sound'),
    id: z.string().max(64),
    source: z.string().max(300),
    volume: z.number().min(0).max(1).optional(),
  }),
  z.object({ k: z.literal('stopLocal') }),
  /** emergency override: room output forced to 100 % while on */
  z.object({ k: z.literal('emergency'), on: z.boolean() }),
]);
export type RoomCommand = z.infer<typeof RoomCommandSchema>;

// ───────────────────────────── stats ─────────────────────────────

export const TransportKind = z.enum(['none', 'webrtc', 'ws-opus', 'ws-pcm']);
export type TransportKind = z.infer<typeof TransportKind>;

export const RoomStatsSchema = z.object({
  /** RMS level of the audio the room is actually playing, 0..1 */
  level: z.number().min(0).max(1),
  transport: TransportKind,
  /** jitter buffer / playout delay in ms as measured by the receiver */
  playoutMs: z.number().nullable(),
  packetsLost: z.number().nullable(),
  packetsReceived: z.number().nullable(),
  jitterMs: z.number().nullable(),
  bitrateKbps: z.number().nullable(),
  /** clock offset vs server (server - local) ms */
  clockOffsetMs: z.number().nullable(),
  serverRttMs: z.number().nullable(),
  battery: z.object({ level: z.number(), charging: z.boolean() }).nullable(),
  audioUnlocked: z.boolean(),
  volume: z.number(),
  sinkLabel: z.string().max(200).nullable(),
  visible: z.boolean(),
  wakeLock: z.boolean(),
  speaking: z.boolean(),
});
export type RoomStats = z.infer<typeof RoomStatsSchema>;

export const ClientInfoSchema = z.object({
  userAgent: z.string().max(400),
  browser: z.string().max(60),
  platform: z.string().max(60),
});
export type ClientInfo = z.infer<typeof ClientInfoSchema>;

export const PresenceSchema = z.object({
  roomId: z.number().int(),
  online: z.boolean(),
  since: z.number(),
  ip: z.string().nullable(),
  clientInfo: ClientInfoSchema.nullable(),
});
export type Presence = z.infer<typeof PresenceSchema>;

export const ConsoleInfoSchema = z.object({
  consoleId: z.string(),
  username: z.string(),
  role: z.enum(['owner', 'operator']),
  onAir: z.boolean(),
});
export type ConsoleInfo = z.infer<typeof ConsoleInfoSchema>;

// ───────────────────────────── client → server ─────────────────────────────

export const ClientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('auth.admin'), token: z.string().max(4000) }),
  z.object({ t: z.literal('auth.room'), token: z.string().max(4000), clientInfo: ClientInfoSchema }),
  z.object({ t: z.literal('time.ping'), id: z.number().int(), t0: z.number() }),
  /** console → room */
  z.object({ t: z.literal('signal.toRoom'), roomId: z.number().int(), payload: SignalPayloadSchema }),
  /** room → console */
  z.object({ t: z.literal('signal.toConsole'), consoleId: z.string().max(64), payload: SignalPayloadSchema }),
  z.object({ t: z.literal('room.cmd'), roomIds: z.array(z.number().int()).max(500), cmd: RoomCommandSchema }),
  z.object({ t: z.literal('room.stats'), stats: RoomStatsSchema }),
  /** room → consoles: room-local playback events (TTS started/ended) */
  z.object({
    t: z.literal('room.event'),
    event: z.enum(['speaking', 'idle']),
    refId: z.string().max(64).optional(),
  }),
  /** console broadcast state for audit + other consoles */
  z.object({
    t: z.literal('console.onAir'),
    onAir: z.boolean(),
    roomIds: z.array(z.number().int()).max(500),
    sources: z.array(z.string().max(30)).max(20),
    emergency: z.boolean().optional(),
  }),
  /** direct console↔room clock ping relayed by server when the data channel is not available */
  z.object({ t: z.literal('relay.ping'), roomId: z.number().int(), id: z.number().int(), t0: z.number() }),
  z.object({
    t: z.literal('relay.pong'),
    consoleId: z.string().max(64),
    id: z.number().int(),
    t0: z.number(),
    t1: z.number(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ───────────────────────────── server → client ─────────────────────────────

export const ServerMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello.admin'),
    consoleId: z.string(),
    presence: z.array(PresenceSchema),
    consoles: z.array(ConsoleInfoSchema),
    iceServers: z.array(z.unknown()),
    serverTime: z.number(),
  }),
  z.object({
    t: z.literal('hello.room'),
    room: PublicRoomSchema,
    settings: z.object({
      volume: z.number(),
      volumeLocked: z.boolean(),
      sinkLocked: z.boolean(),
      latencyMs: z.number(),
    }),
    consoles: z.array(ConsoleInfoSchema),
    iceServers: z.array(z.unknown()),
    serverTime: z.number(),
  }),
  z.object({ t: z.literal('auth.error'), reason: z.string() }),
  z.object({ t: z.literal('kicked'), reason: z.string() }),
  z.object({ t: z.literal('error'), message: z.string() }),
  z.object({
    t: z.literal('time.pong'),
    id: z.number().int(),
    t0: z.number(),
    t1: z.number(),
    t2: z.number(),
  }),
  z.object({ t: z.literal('signal.fromConsole'), consoleId: z.string(), payload: SignalPayloadSchema }),
  z.object({ t: z.literal('signal.fromRoom'), roomId: z.number().int(), payload: SignalPayloadSchema }),
  z.object({ t: z.literal('room.cmd'), cmd: RoomCommandSchema, from: z.string() }),
  z.object({ t: z.literal('presence'), presence: PresenceSchema }),
  z.object({ t: z.literal('room.stats'), roomId: z.number().int(), stats: RoomStatsSchema, at: z.number() }),
  z.object({
    t: z.literal('room.event'),
    roomId: z.number().int(),
    event: z.enum(['speaking', 'idle']),
    refId: z.string().optional(),
  }),
  z.object({ t: z.literal('consoles'), consoles: z.array(ConsoleInfoSchema) }),
  /** something persisted changed; clients refetch the named collection */
  z.object({
    t: z.literal('changed'),
    what: z.enum([
      'rooms',
      'groups',
      'scenes',
      'schedule',
      'sounds',
      'settings',
      'countdown',
      'recordings',
      'users',
      'audit',
    ]),
  }),
  z.object({ t: z.literal('room.updated'), room: PublicRoomSchema }),
  z.object({
    t: z.literal('schedule.fired'),
    itemId: z.number().int().nullable(),
    label: z.string(),
    roomIds: z.array(z.number().int()),
    action: ScheduleActionSchema,
  }),
  z.object({ t: z.literal('relay.ping'), consoleId: z.string(), id: z.number().int(), t0: z.number() }),
  z.object({
    t: z.literal('relay.pong'),
    roomId: z.number().int(),
    id: z.number().int(),
    t0: z.number(),
    t1: z.number(),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// ───────────────────────────── binary audio frames (fallback transport) ─────────────────────────────

/**
 * Header layout (little endian), 20 bytes:
 *   0  u8   codec   1 = opus, 2 = pcm16
 *   1  u8   channels
 *   2  u16  source slot (server stamps the console slot on relay)
 *   4  u32  roomId
 *   8  u32  sequence
 *  12  f64  capture timestamp (performance-time ms on the console)
 *  20  ...  payload
 */
export const FRAME_HEADER_BYTES = 20;
export const CODEC_OPUS = 1;
export const CODEC_PCM16 = 2;
export const PCM_FALLBACK_RATE = 24000;

export interface FrameHeader {
  codec: number;
  channels: number;
  slot: number;
  roomId: number;
  seq: number;
  timestamp: number;
}

export function writeFrameHeader(view: DataView, h: FrameHeader): void {
  view.setUint8(0, h.codec);
  view.setUint8(1, h.channels);
  view.setUint16(2, h.slot, true);
  view.setUint32(4, h.roomId, true);
  view.setUint32(8, h.seq, true);
  view.setFloat64(12, h.timestamp, true);
}

export function readFrameHeader(view: DataView): FrameHeader | null {
  if (view.byteLength < FRAME_HEADER_BYTES) return null;
  return {
    codec: view.getUint8(0),
    channels: view.getUint8(1),
    slot: view.getUint16(2, true),
    roomId: view.getUint32(4, true),
    seq: view.getUint32(8, true),
    timestamp: view.getFloat64(12, true),
  };
}

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const r = ClientMessageSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const r = ServerMessageSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
