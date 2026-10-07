import { z } from 'zod';

/** Domain models shared by server and web. Every REST payload is validated with these schemas. */

export const ROLE = ['owner', 'operator'] as const;
export type Role = (typeof ROLE)[number];

export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected #rrggbb');

export const RoomSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  color: hexColor,
  position: z.number().int(),
  passwordEnabled: z.boolean(),
  passwordVersion: z.number().int(),
  trimDb: z.number(),
  muted: z.boolean(),
  solo: z.boolean(),
  delayMs: z.number(),
  /** Room-side output volume 0..1 */
  roomVolume: z.number(),
  volumeLocked: z.boolean(),
  sinkLocked: z.boolean(),
  /** Receiver jitter-buffer target (ms). Lower = less latency, higher = more stable. */
  latencyMs: z.number(),
  groupIds: z.array(z.number().int()),
  createdAt: z.number(),
});
export type Room = z.infer<typeof RoomSchema>;

export const PublicRoomSchema = RoomSchema.pick({
  id: true,
  name: true,
  slug: true,
  color: true,
  passwordEnabled: true,
});
export type PublicRoom = z.infer<typeof PublicRoomSchema>;

export const RoomCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: hexColor.optional(),
  groupIds: z.array(z.number().int()).optional(),
});
export type RoomCreate = z.infer<typeof RoomCreateSchema>;

export const RoomPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    color: hexColor,
    trimDb: z.number().min(-60).max(12),
    muted: z.boolean(),
    solo: z.boolean(),
    delayMs: z.number().min(0).max(2000),
    roomVolume: z.number().min(0).max(1),
    volumeLocked: z.boolean(),
    sinkLocked: z.boolean(),
    latencyMs: z.number().min(0).max(1000),
    groupIds: z.array(z.number().int()),
  })
  .partial();
export type RoomPatch = z.infer<typeof RoomPatchSchema>;

export const RoomPasswordActionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('generate') }),
  z.object({ mode: z.literal('custom'), password: z.string().min(4).max(128) }),
  z.object({ mode: z.literal('disable') }),
]);
export type RoomPasswordAction = z.infer<typeof RoomPasswordActionSchema>;

export const GroupSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  color: hexColor,
  position: z.number().int(),
  roomIds: z.array(z.number().int()),
});
export type Group = z.infer<typeof GroupSchema>;
export const GroupUpsertSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: hexColor.optional(),
  roomIds: z.array(z.number().int()).optional(),
});

export const SceneSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  roomIds: z.array(z.number().int()),
  position: z.number().int(),
});
export type Scene = z.infer<typeof SceneSchema>;
export const SceneUpsertSchema = z.object({
  name: z.string().trim().min(1).max(60),
  roomIds: z.array(z.number().int()),
});

export const UserSchema = z.object({
  id: z.number().int(),
  username: z.string(),
  role: z.enum(ROLE),
  /** null = all rooms */
  allowedRoomIds: z.array(z.number().int()).nullable(),
  createdAt: z.number(),
});
export type User = z.infer<typeof UserSchema>;

export const credentials = z.object({
  username: z.string().trim().min(1).max(40),
  password: z.string().min(1).max(256),
});
export const SetupSchema = z.object({
  username: z.string().trim().min(2).max(40),
  password: z.string().min(8, 'Use at least 8 characters').max(256),
});
export const UserCreateSchema = z.object({
  username: z.string().trim().min(2).max(40),
  password: z.string().min(8).max(256),
  role: z.enum(ROLE),
  allowedRoomIds: z.array(z.number().int()).nullable(),
});
export const UserPatchSchema = z
  .object({
    password: z.string().min(8).max(256),
    role: z.enum(ROLE),
    allowedRoomIds: z.array(z.number().int()).nullable(),
  })
  .partial();

export const AuthResponseSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  user: UserSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const RoomLoginSchema = z.object({
  roomId: z.number().int().optional(),
  slug: z.string().optional(),
  password: z.string().max(256).optional(),
});
export const RoomAuthResponseSchema = z.object({ token: z.string(), room: PublicRoomSchema });
export type RoomAuthResponse = z.infer<typeof RoomAuthResponseSchema>;

export const MagicTokenSchema = z.object({
  id: z.number().int(),
  roomId: z.number().int(),
  label: z.string(),
  createdAt: z.number(),
  expiresAt: z.number().nullable(),
  usedAt: z.number().nullable(),
  revoked: z.boolean(),
});
export type MagicToken = z.infer<typeof MagicTokenSchema>;

export const SOUND_BUILTINS = [
  'chime',
  'airhorn',
  'countdown',
  'start-jingle',
  'alert',
  'ding',
  'click',
  'end-jingle',
] as const;
export type BuiltinSound = (typeof SOUND_BUILTINS)[number];

export const SoundSchema = z.object({
  id: z.number().int(),
  label: z.string(),
  color: hexColor,
  /** builtin:<name> or an uploaded file url (/uploads/xyz.mp3) */
  source: z.string(),
  gainDb: z.number(),
  hotkey: z.string().nullable(),
  position: z.number().int(),
});
export type Sound = z.infer<typeof SoundSchema>;
export const SoundUpsertSchema = z.object({
  label: z.string().trim().min(1).max(40),
  color: hexColor.optional(),
  source: z.string().min(1).max(300),
  gainDb: z.number().min(-40).max(12).optional(),
  hotkey: z.string().max(20).nullable().optional(),
});

export const ScheduleActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('tts'),
    text: z.string().min(1).max(2000),
    voice: z.string().optional(),
    lang: z.string().optional(),
    rate: z.number().min(0.5).max(2).optional(),
  }),
  z.object({ kind: z.literal('sound'), source: z.string().min(1) }),
]);
export type ScheduleAction = z.infer<typeof ScheduleActionSchema>;

export const ScheduleItemSchema = z.object({
  id: z.number().int(),
  label: z.string(),
  at: z.number(), // epoch ms
  roomIds: z.array(z.number().int()), // empty = all rooms
  action: ScheduleActionSchema,
  chime: z.boolean(),
  repeatDaily: z.boolean(),
  enabled: z.boolean(),
  lastFiredAt: z.number().nullable(),
});
export type ScheduleItem = z.infer<typeof ScheduleItemSchema>;
export const ScheduleUpsertSchema = z.object({
  label: z.string().trim().min(1).max(80),
  at: z.number(),
  roomIds: z.array(z.number().int()),
  action: ScheduleActionSchema,
  chime: z.boolean().default(true),
  repeatDaily: z.boolean().default(false),
  enabled: z.boolean().default(true),
});

export const CountdownSchema = z.object({
  label: z.string().max(80),
  endsAt: z.number().nullable(),
  /** minutes-left marks to announce, e.g. [60, 30, 10, 5, 1] */
  announceAt: z.array(z.number().int().positive()),
  announce: z.boolean(),
  template: z.string().max(200),
  voice: z.string().optional(),
  lang: z.string().optional(),
  roomIds: z.array(z.number().int()),
  /** marks already announced for the current endsAt */
  firedMarks: z.array(z.number().int()),
});
export type Countdown = z.infer<typeof CountdownSchema>;
export const CountdownUpdateSchema = CountdownSchema.omit({ firedMarks: true }).partial();

export const SettingsSchema = z.object({
  duckDb: z.number().min(0).max(40),
  duckAttackMs: z.number().min(5).max(2000),
  duckReleaseMs: z.number().min(20).max(5000),
  preChime: z.boolean(),
  preChimeSound: z.string(),
  limiterThresholdDb: z.number().min(-30).max(0),
  masterDb: z.number().min(-60).max(6),
  uiSounds: z.boolean(),
  theme: z.enum(['dark', 'contrast']),
  accent: hexColor,
  view: z.enum(['orbital', 'grid']),
  recordBroadcasts: z.boolean(),
  offlineAlert: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;
export const DEFAULT_SETTINGS: Settings = {
  duckDb: 14,
  duckAttackMs: 60,
  duckReleaseMs: 600,
  preChime: true,
  preChimeSound: 'builtin:chime',
  limiterThresholdDb: -3,
  masterDb: 0,
  uiSounds: false,
  theme: 'dark',
  accent: '#22e5ff',
  view: 'orbital',
  recordBroadcasts: false,
  offlineAlert: true,
};

/** Per-user console state restored after a refresh. */
export const ConsoleStateSchema = z.object({
  selection: z.array(z.number().int()),
  micEnabled: z.boolean(),
  micDeviceId: z.string().nullable(),
  micGainDb: z.number(),
  micProcessing: z.object({
    echoCancellation: z.boolean(),
    noiseSuppression: z.boolean(),
    autoGainControl: z.boolean(),
  }),
  sourceGains: z.record(z.string(), z.number()),
});
export type ConsoleState = z.infer<typeof ConsoleStateSchema>;
export const DEFAULT_CONSOLE_STATE: ConsoleState = {
  selection: [],
  micEnabled: true,
  micDeviceId: null,
  micGainDb: 0,
  micProcessing: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
  sourceGains: {},
};

export const AuditEntrySchema = z.object({
  id: z.number().int(),
  ts: z.number(),
  actor: z.string(),
  action: z.string(),
  target: z.string().nullable(),
  details: z.record(z.string(), z.unknown()).nullable(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const RecordingSchema = z.object({
  id: z.number().int(),
  filename: z.string(),
  startedAt: z.number(),
  durationMs: z.number(),
  bytes: z.number(),
  roomIds: z.array(z.number().int()),
  createdBy: z.string(),
});
export type Recording = z.infer<typeof RecordingSchema>;

export const NetworkInfoSchema = z.object({
  lanIps: z.array(z.string()),
  primaryIp: z.string(),
  httpPort: z.number(),
  httpsPort: z.number().nullable(),
  adminUrl: z.string(),
  roomUrl: z.string(),
  iceServers: z.array(z.unknown()),
});
export type NetworkInfo = z.infer<typeof NetworkInfoSchema>;
