import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  DEFAULT_SETTINGS,
  DEFAULT_CONSOLE_STATE,
  ROOM_COLORS,
  slugify,
  type AuditEntry,
  type ConsoleState,
  type Countdown,
  type Group,
  type MagicToken,
  type Recording,
  type Role,
  type Room,
  type RoomPatch,
  type Scene,
  type ScheduleAction,
  type ScheduleItem,
  type Settings,
  type Sound,
  type User,
  SettingsSchema,
  ConsoleStateSchema,
  CountdownSchema,
} from '@voxgrid/shared';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','operator')),
  allowed_room_ids TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
  password_enabled INTEGER NOT NULL DEFAULT 1,
  password_version INTEGER NOT NULL DEFAULT 1,
  trim_db REAL NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  solo INTEGER NOT NULL DEFAULT 0,
  delay_ms REAL NOT NULL DEFAULT 0,
  room_volume REAL NOT NULL DEFAULT 1,
  volume_locked INTEGER NOT NULL DEFAULT 0,
  sink_locked INTEGER NOT NULL DEFAULT 0,
  latency_ms REAL NOT NULL DEFAULT 40,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES room_groups(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, room_id)
);
CREATE TABLE IF NOT EXISTS scenes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  room_ids TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS magic_tokens (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  used_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sounds (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  color TEXT NOT NULL,
  source TEXT NOT NULL,
  gain_db REAL NOT NULL DEFAULT 0,
  hotkey TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS schedule (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  at INTEGER NOT NULL,
  room_ids TEXT NOT NULL,
  action TEXT NOT NULL,
  chime INTEGER NOT NULL DEFAULT 1,
  repeat_daily INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fired_at INTEGER
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);
CREATE TABLE IF NOT EXISTS recordings (
  id INTEGER PRIMARY KEY,
  filename TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  room_ids TEXT NOT NULL,
  created_by TEXT NOT NULL
);
`;

type Row = Record<string, unknown>;
const b = (v: unknown) => v === 1 || v === true;
const json = <T>(v: unknown, d: T): T => {
  if (typeof v !== 'string') return d;
  try {
    return JSON.parse(v) as T;
  } catch {
    return d;
  }
};

export interface RoomRow extends Room {
  passwordHash: string | null;
}

export const DEFAULT_SOUNDS: Array<Omit<Sound, 'id' | 'position'>> = [
  { label: 'Chime', color: '#22e5ff', source: 'builtin:chime', gainDb: 0, hotkey: null },
  { label: 'Ding', color: '#8b5cf6', source: 'builtin:ding', gainDb: 0, hotkey: null },
  { label: 'Airhorn', color: '#ff2bd6', source: 'builtin:airhorn', gainDb: -3, hotkey: null },
  { label: 'Countdown', color: '#ffb020', source: 'builtin:countdown', gainDb: 0, hotkey: null },
  { label: 'Hack Starts Now', color: '#2bff88', source: 'builtin:start-jingle', gainDb: 0, hotkey: null },
  { label: 'Time Up', color: '#ff4d6d', source: 'builtin:end-jingle', gainDb: 0, hotkey: null },
  { label: 'Alert', color: '#f5f749', source: 'builtin:alert', gainDb: -2, hotkey: null },
];

export class Store {
  readonly db: Database.Database;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
    if (this.countSounds() === 0) for (const s of DEFAULT_SOUNDS) this.createSound(s);
  }

  close(): void {
    this.db.close();
  }

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // ───────────── users ─────────────

  private toUser(r: Row): User & { passwordHash: string } {
    return {
      id: r.id as number,
      username: r.username as string,
      role: r.role as Role,
      allowedRoomIds: json<number[] | null>(r.allowed_room_ids, null),
      createdAt: r.created_at as number,
      passwordHash: r.password_hash as string,
    };
  }

  countUsers(): number {
    return (this.db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }).c;
  }
  listUsers(): User[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY id').all() as Row[]).map((r) => {
      const { passwordHash: _ph, ...u } = this.toUser(r);
      return u;
    });
  }
  getUserByName(username: string) {
    const r = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as Row | undefined;
    return r ? this.toUser(r) : null;
  }
  getUser(id: number) {
    const r = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toUser(r) : null;
  }
  createUser(username: string, passwordHash: string, role: Role, allowedRoomIds: number[] | null): number {
    const info = this.db
      .prepare(
        'INSERT INTO users (username, password_hash, role, allowed_room_ids, created_at) VALUES (?,?,?,?,?)',
      )
      .run(username, passwordHash, role, allowedRoomIds ? JSON.stringify(allowedRoomIds) : null, Date.now());
    return Number(info.lastInsertRowid);
  }
  updateUser(id: number, p: { passwordHash?: string; role?: Role; allowedRoomIds?: number[] | null }): void {
    if (p.passwordHash !== undefined)
      this.db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(p.passwordHash, id);
    if (p.role !== undefined) this.db.prepare('UPDATE users SET role=? WHERE id=?').run(p.role, id);
    if (p.allowedRoomIds !== undefined)
      this.db
        .prepare('UPDATE users SET allowed_room_ids=? WHERE id=?')
        .run(p.allowedRoomIds ? JSON.stringify(p.allowedRoomIds) : null, id);
  }
  deleteUser(id: number): void {
    this.db.prepare('DELETE FROM users WHERE id=?').run(id);
  }

  // ───────────── refresh tokens ─────────────

  addRefreshToken(userId: number, tokenHash: string, expiresAt: number): void {
    this.db
      .prepare('INSERT INTO refresh_tokens (user_id, token_hash, expires_at, created_at) VALUES (?,?,?,?)')
      .run(userId, tokenHash, expiresAt, Date.now());
  }
  /** Atomically consumes a refresh token (rotation). Returns the user id if valid. */
  consumeRefreshToken(tokenHash: string): number | null {
    return this.tx(() => {
      const r = this.db.prepare('SELECT * FROM refresh_tokens WHERE token_hash=?').get(tokenHash) as
        Row | undefined;
      if (!r) return null;
      this.db.prepare('DELETE FROM refresh_tokens WHERE id=?').run(r.id);
      if ((r.expires_at as number) < Date.now()) return null;
      return r.user_id as number;
    });
  }
  deleteRefreshToken(tokenHash: string): void {
    this.db.prepare('DELETE FROM refresh_tokens WHERE token_hash=?').run(tokenHash);
  }
  revokeUserRefreshTokens(userId: number): void {
    this.db.prepare('DELETE FROM refresh_tokens WHERE user_id=?').run(userId);
  }

  // ───────────── rooms ─────────────

  private toRoom(r: Row, groupIds: number[]): RoomRow {
    return {
      id: r.id as number,
      name: r.name as string,
      slug: r.slug as string,
      color: r.color as string,
      position: r.position as number,
      passwordEnabled: b(r.password_enabled),
      passwordVersion: r.password_version as number,
      trimDb: r.trim_db as number,
      muted: b(r.muted),
      solo: b(r.solo),
      delayMs: r.delay_ms as number,
      roomVolume: r.room_volume as number,
      volumeLocked: b(r.volume_locked),
      sinkLocked: b(r.sink_locked),
      latencyMs: r.latency_ms as number,
      groupIds,
      createdAt: r.created_at as number,
      passwordHash: (r.password_hash as string | null) ?? null,
    };
  }

  private memberships(): Map<number, number[]> {
    const m = new Map<number, number[]>();
    for (const r of this.db.prepare('SELECT group_id, room_id FROM group_members').all() as Row[]) {
      const list = m.get(r.room_id as number) ?? [];
      list.push(r.group_id as number);
      m.set(r.room_id as number, list);
    }
    return m;
  }

  listRooms(): RoomRow[] {
    const m = this.memberships();
    return (this.db.prepare('SELECT * FROM rooms ORDER BY position, id').all() as Row[]).map((r) =>
      this.toRoom(r, m.get(r.id as number) ?? []),
    );
  }
  getRoom(id: number): RoomRow | null {
    const r = this.db.prepare('SELECT * FROM rooms WHERE id=?').get(id) as Row | undefined;
    if (!r) return null;
    const groups = (
      this.db.prepare('SELECT group_id FROM group_members WHERE room_id=?').all(id) as Row[]
    ).map((g) => g.group_id as number);
    return this.toRoom(r, groups);
  }
  getRoomBySlug(slug: string): RoomRow | null {
    const r = this.db.prepare('SELECT id FROM rooms WHERE slug=?').get(slug) as Row | undefined;
    return r ? this.getRoom(r.id as number) : null;
  }

  private uniqueSlug(name: string, exceptId?: number): string {
    const base = slugify(name);
    let slug = base;
    for (let i = 2; ; i++) {
      const r = this.db.prepare('SELECT id FROM rooms WHERE slug=?').get(slug) as Row | undefined;
      if (!r || r.id === exceptId) return slug;
      slug = `${base}-${i}`;
    }
  }

  createRoom(input: {
    name: string;
    color?: string;
    passwordHash: string | null;
    groupIds?: number[];
  }): RoomRow {
    return this.tx(() => {
      const count = this.db.prepare('SELECT COUNT(*) c, COALESCE(MAX(position),-1) p FROM rooms').get() as {
        c: number;
        p: number;
      };
      const color = input.color ?? ROOM_COLORS[count.c % ROOM_COLORS.length]!;
      const info = this.db
        .prepare(
          'INSERT INTO rooms (name, slug, color, position, password_hash, password_enabled, created_at) VALUES (?,?,?,?,?,?,?)',
        )
        .run(
          input.name,
          this.uniqueSlug(input.name),
          color,
          count.p + 1,
          input.passwordHash,
          input.passwordHash ? 1 : 0,
          Date.now(),
        );
      const id = Number(info.lastInsertRowid);
      if (input.groupIds) this.setRoomGroups(id, input.groupIds);
      return this.getRoom(id)!;
    });
  }

  updateRoom(id: number, p: RoomPatch): RoomRow | null {
    return this.tx(() => {
      const cur = this.getRoom(id);
      if (!cur) return null;
      const cols: string[] = [];
      const vals: unknown[] = [];
      const set = (col: string, v: unknown) => {
        cols.push(`${col}=?`);
        vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
      };
      if (p.name !== undefined && p.name !== cur.name) {
        set('name', p.name);
        set('slug', this.uniqueSlug(p.name, id));
      }
      if (p.color !== undefined) set('color', p.color);
      if (p.trimDb !== undefined) set('trim_db', p.trimDb);
      if (p.muted !== undefined) set('muted', p.muted);
      if (p.solo !== undefined) set('solo', p.solo);
      if (p.delayMs !== undefined) set('delay_ms', p.delayMs);
      if (p.roomVolume !== undefined) set('room_volume', p.roomVolume);
      if (p.volumeLocked !== undefined) set('volume_locked', p.volumeLocked);
      if (p.sinkLocked !== undefined) set('sink_locked', p.sinkLocked);
      if (p.latencyMs !== undefined) set('latency_ms', p.latencyMs);
      if (cols.length) this.db.prepare(`UPDATE rooms SET ${cols.join(',')} WHERE id=?`).run(...vals, id);
      if (p.groupIds) this.setRoomGroups(id, p.groupIds);
      return this.getRoom(id);
    });
  }

  setRoomPassword(id: number, passwordHash: string | null): RoomRow | null {
    this.db
      .prepare(
        'UPDATE rooms SET password_hash=?, password_enabled=?, password_version=password_version+1 WHERE id=?',
      )
      .run(passwordHash, passwordHash ? 1 : 0, id);
    return this.getRoom(id);
  }

  deleteRoom(id: number): boolean {
    return this.tx(() => {
      const ok = this.db.prepare('DELETE FROM rooms WHERE id=?').run(id).changes > 0;
      // scrub from scenes
      for (const s of this.listScenes()) {
        if (s.roomIds.includes(id)) this.updateScene(s.id, { roomIds: s.roomIds.filter((r) => r !== id) });
      }
      return ok;
    });
  }

  reorderRooms(ids: number[]): void {
    this.tx(() => {
      const st = this.db.prepare('UPDATE rooms SET position=? WHERE id=?');
      ids.forEach((id, i) => st.run(i, id));
    });
  }

  private setRoomGroups(roomId: number, groupIds: number[]): void {
    this.db.prepare('DELETE FROM group_members WHERE room_id=?').run(roomId);
    const st = this.db.prepare(
      'INSERT OR IGNORE INTO group_members (group_id, room_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM room_groups WHERE id=?)',
    );
    for (const g of new Set(groupIds)) st.run(g, roomId, g);
  }

  /** Wipes rooms/groups/scenes/tokens (used by `npm run seed`). */
  resetRooms(): void {
    this.tx(() => {
      this.db.exec(
        'DELETE FROM group_members; DELETE FROM room_groups; DELETE FROM magic_tokens; DELETE FROM rooms; DELETE FROM scenes;',
      );
    });
  }

  // ───────────── groups ─────────────

  listGroups(): Group[] {
    const members = this.db.prepare('SELECT group_id, room_id FROM group_members').all() as Row[];
    return (this.db.prepare('SELECT * FROM room_groups ORDER BY position, id').all() as Row[]).map((r) => ({
      id: r.id as number,
      name: r.name as string,
      color: r.color as string,
      position: r.position as number,
      roomIds: members.filter((m) => m.group_id === r.id).map((m) => m.room_id as number),
    }));
  }
  createGroup(name: string, color: string, roomIds: number[] = []): Group {
    return this.tx(() => {
      const p = (
        this.db.prepare('SELECT COALESCE(MAX(position),-1) p FROM room_groups').get() as { p: number }
      ).p;
      const id = Number(
        this.db
          .prepare('INSERT INTO room_groups (name, color, position) VALUES (?,?,?)')
          .run(name, color, p + 1).lastInsertRowid,
      );
      this.setGroupMembers(id, roomIds);
      return this.listGroups().find((g) => g.id === id)!;
    });
  }
  updateGroup(id: number, p: { name?: string; color?: string; roomIds?: number[] }): Group | null {
    return this.tx(() => {
      if (p.name !== undefined) this.db.prepare('UPDATE room_groups SET name=? WHERE id=?').run(p.name, id);
      if (p.color !== undefined)
        this.db.prepare('UPDATE room_groups SET color=? WHERE id=?').run(p.color, id);
      if (p.roomIds) this.setGroupMembers(id, p.roomIds);
      return this.listGroups().find((g) => g.id === id) ?? null;
    });
  }
  private setGroupMembers(groupId: number, roomIds: number[]): void {
    this.db.prepare('DELETE FROM group_members WHERE group_id=?').run(groupId);
    const st = this.db.prepare(
      'INSERT OR IGNORE INTO group_members (group_id, room_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM rooms WHERE id=?)',
    );
    for (const r of new Set(roomIds)) st.run(groupId, r, r);
  }
  deleteGroup(id: number): boolean {
    return this.db.prepare('DELETE FROM room_groups WHERE id=?').run(id).changes > 0;
  }

  // ───────────── scenes ─────────────

  listScenes(): Scene[] {
    return (this.db.prepare('SELECT * FROM scenes ORDER BY position, id').all() as Row[]).map((r) => ({
      id: r.id as number,
      name: r.name as string,
      roomIds: json<number[]>(r.room_ids, []),
      position: r.position as number,
    }));
  }
  createScene(name: string, roomIds: number[]): Scene {
    const p = (this.db.prepare('SELECT COALESCE(MAX(position),-1) p FROM scenes').get() as { p: number }).p;
    const id = Number(
      this.db
        .prepare('INSERT INTO scenes (name, room_ids, position) VALUES (?,?,?)')
        .run(name, JSON.stringify(roomIds), p + 1).lastInsertRowid,
    );
    return this.listScenes().find((s) => s.id === id)!;
  }
  updateScene(id: number, p: { name?: string; roomIds?: number[] }): Scene | null {
    if (p.name !== undefined) this.db.prepare('UPDATE scenes SET name=? WHERE id=?').run(p.name, id);
    if (p.roomIds !== undefined)
      this.db.prepare('UPDATE scenes SET room_ids=? WHERE id=?').run(JSON.stringify(p.roomIds), id);
    return this.listScenes().find((s) => s.id === id) ?? null;
  }
  deleteScene(id: number): boolean {
    return this.db.prepare('DELETE FROM scenes WHERE id=?').run(id).changes > 0;
  }

  // ───────────── magic tokens ─────────────

  private toMagic(r: Row): MagicToken {
    return {
      id: r.id as number,
      roomId: r.room_id as number,
      label: r.label as string,
      createdAt: r.created_at as number,
      expiresAt: (r.expires_at as number | null) ?? null,
      usedAt: (r.used_at as number | null) ?? null,
      revoked: b(r.revoked),
    };
  }
  createMagicToken(roomId: number, tokenHash: string, label: string, expiresAt: number | null): MagicToken {
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO magic_tokens (room_id, token_hash, label, created_at, expires_at) VALUES (?,?,?,?,?)',
        )
        .run(roomId, tokenHash, label, Date.now(), expiresAt).lastInsertRowid,
    );
    return this.toMagic(this.db.prepare('SELECT * FROM magic_tokens WHERE id=?').get(id) as Row);
  }
  listMagicTokens(roomId?: number): MagicToken[] {
    const rows = roomId
      ? this.db.prepare('SELECT * FROM magic_tokens WHERE room_id=? ORDER BY id DESC').all(roomId)
      : this.db.prepare('SELECT * FROM magic_tokens ORDER BY id DESC').all();
    return (rows as Row[]).map((r) => this.toMagic(r));
  }
  /** One-time use: marks used and returns the room id when the token is valid. */
  useMagicToken(tokenHash: string): number | null {
    return this.tx(() => {
      const r = this.db.prepare('SELECT * FROM magic_tokens WHERE token_hash=?').get(tokenHash) as
        Row | undefined;
      if (!r || b(r.revoked) || r.used_at) return null;
      if (r.expires_at && (r.expires_at as number) < Date.now()) return null;
      this.db.prepare('UPDATE magic_tokens SET used_at=? WHERE id=?').run(Date.now(), r.id);
      return r.room_id as number;
    });
  }
  revokeMagicToken(id: number): MagicToken | null {
    this.db.prepare('UPDATE magic_tokens SET revoked=1 WHERE id=?').run(id);
    const r = this.db.prepare('SELECT * FROM magic_tokens WHERE id=?').get(id) as Row | undefined;
    return r ? this.toMagic(r) : null;
  }

  // ───────────── sounds ─────────────

  private toSound(r: Row): Sound {
    return {
      id: r.id as number,
      label: r.label as string,
      color: r.color as string,
      source: r.source as string,
      gainDb: r.gain_db as number,
      hotkey: (r.hotkey as string | null) ?? null,
      position: r.position as number,
    };
  }
  countSounds(): number {
    return (this.db.prepare('SELECT COUNT(*) c FROM sounds').get() as { c: number }).c;
  }
  listSounds(): Sound[] {
    return (this.db.prepare('SELECT * FROM sounds ORDER BY position, id').all() as Row[]).map((r) =>
      this.toSound(r),
    );
  }
  createSound(s: Omit<Sound, 'id' | 'position'>): Sound {
    const p = (this.db.prepare('SELECT COALESCE(MAX(position),-1) p FROM sounds').get() as { p: number }).p;
    const id = Number(
      this.db
        .prepare('INSERT INTO sounds (label, color, source, gain_db, hotkey, position) VALUES (?,?,?,?,?,?)')
        .run(s.label, s.color, s.source, s.gainDb, s.hotkey, p + 1).lastInsertRowid,
    );
    return this.toSound(this.db.prepare('SELECT * FROM sounds WHERE id=?').get(id) as Row);
  }
  updateSound(id: number, s: Partial<Omit<Sound, 'id' | 'position'>>): Sound | null {
    const cur = this.listSounds().find((x) => x.id === id);
    if (!cur) return null;
    const n = { ...cur, ...s };
    this.db
      .prepare('UPDATE sounds SET label=?, color=?, source=?, gain_db=?, hotkey=? WHERE id=?')
      .run(n.label, n.color, n.source, n.gainDb, n.hotkey, id);
    return this.toSound(this.db.prepare('SELECT * FROM sounds WHERE id=?').get(id) as Row);
  }
  deleteSound(id: number): boolean {
    return this.db.prepare('DELETE FROM sounds WHERE id=?').run(id).changes > 0;
  }

  // ───────────── schedule ─────────────

  private toSchedule(r: Row): ScheduleItem {
    return {
      id: r.id as number,
      label: r.label as string,
      at: r.at as number,
      roomIds: json<number[]>(r.room_ids, []),
      action: json<ScheduleAction>(r.action, { kind: 'tts', text: '' }),
      chime: b(r.chime),
      repeatDaily: b(r.repeat_daily),
      enabled: b(r.enabled),
      lastFiredAt: (r.last_fired_at as number | null) ?? null,
    };
  }
  listSchedule(): ScheduleItem[] {
    return (this.db.prepare('SELECT * FROM schedule ORDER BY at').all() as Row[]).map((r) =>
      this.toSchedule(r),
    );
  }
  getScheduleItem(id: number): ScheduleItem | null {
    const r = this.db.prepare('SELECT * FROM schedule WHERE id=?').get(id) as Row | undefined;
    return r ? this.toSchedule(r) : null;
  }
  createScheduleItem(s: Omit<ScheduleItem, 'id' | 'lastFiredAt'>): ScheduleItem {
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO schedule (label, at, room_ids, action, chime, repeat_daily, enabled) VALUES (?,?,?,?,?,?,?)',
        )
        .run(
          s.label,
          s.at,
          JSON.stringify(s.roomIds),
          JSON.stringify(s.action),
          +s.chime,
          +s.repeatDaily,
          +s.enabled,
        ).lastInsertRowid,
    );
    return this.getScheduleItem(id)!;
  }
  updateScheduleItem(id: number, s: Partial<Omit<ScheduleItem, 'id'>>): ScheduleItem | null {
    const cur = this.getScheduleItem(id);
    if (!cur) return null;
    const n = { ...cur, ...s };
    this.db
      .prepare(
        'UPDATE schedule SET label=?, at=?, room_ids=?, action=?, chime=?, repeat_daily=?, enabled=?, last_fired_at=? WHERE id=?',
      )
      .run(
        n.label,
        n.at,
        JSON.stringify(n.roomIds),
        JSON.stringify(n.action),
        +n.chime,
        +n.repeatDaily,
        +n.enabled,
        n.lastFiredAt,
        id,
      );
    return this.getScheduleItem(id);
  }
  deleteScheduleItem(id: number): boolean {
    return this.db.prepare('DELETE FROM schedule WHERE id=?').run(id).changes > 0;
  }

  // ───────────── kv: settings / countdown / console state ─────────────

  getKv<T>(key: string): T | null {
    const r = this.db.prepare('SELECT value FROM kv WHERE key=?').get(key) as Row | undefined;
    return r ? json<T | null>(r.value, null) : null;
  }
  setKv(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO kv (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, JSON.stringify(value));
  }

  getSettings(): Settings {
    const merged = { ...DEFAULT_SETTINGS, ...(this.getKv<Partial<Settings>>('settings') ?? {}) };
    const r = SettingsSchema.safeParse(merged);
    return r.success ? r.data : DEFAULT_SETTINGS;
  }
  setSettings(p: Partial<Settings>): Settings {
    const next = SettingsSchema.parse({ ...this.getSettings(), ...p });
    this.setKv('settings', next);
    return next;
  }

  getConsoleState(userId: number): ConsoleState {
    const merged = {
      ...DEFAULT_CONSOLE_STATE,
      ...(this.getKv<Partial<ConsoleState>>(`console:${userId}`) ?? {}),
    };
    const r = ConsoleStateSchema.safeParse(merged);
    return r.success ? r.data : DEFAULT_CONSOLE_STATE;
  }
  setConsoleState(userId: number, p: Partial<ConsoleState>): ConsoleState {
    const next = ConsoleStateSchema.parse({ ...this.getConsoleState(userId), ...p });
    this.setKv(`console:${userId}`, next);
    return next;
  }

  getCountdown(): Countdown {
    const d: Countdown = {
      label: 'Hackathon ends',
      endsAt: null,
      announceAt: [60, 30, 10, 5, 1],
      announce: true,
      template: 'Attention please. {left} remaining in the hackathon.',
      roomIds: [],
      firedMarks: [],
    };
    const r = CountdownSchema.safeParse({ ...d, ...(this.getKv<Partial<Countdown>>('countdown') ?? {}) });
    return r.success ? r.data : d;
  }
  setCountdown(c: Countdown): Countdown {
    const next = CountdownSchema.parse(c);
    this.setKv('countdown', next);
    return next;
  }

  // ───────────── audit ─────────────

  audit(
    actor: string,
    action: string,
    target: string | null = null,
    details: Record<string, unknown> | null = null,
  ): AuditEntry {
    const ts = Date.now();
    const id = Number(
      this.db
        .prepare('INSERT INTO audit (ts, actor, action, target, details) VALUES (?,?,?,?,?)')
        .run(ts, actor, action, target, details ? JSON.stringify(details) : null).lastInsertRowid,
    );
    return { id, ts, actor, action, target, details };
  }
  listAudit(limit = 200, before?: number): AuditEntry[] {
    const rows = before
      ? this.db.prepare('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT ?').all(before, limit)
      : this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit);
    return (rows as Row[]).map((r) => ({
      id: r.id as number,
      ts: r.ts as number,
      actor: r.actor as string,
      action: r.action as string,
      target: (r.target as string | null) ?? null,
      details: json<Record<string, unknown> | null>(r.details, null),
    }));
  }

  // ───────────── recordings ─────────────

  listRecordings(): Recording[] {
    return (this.db.prepare('SELECT * FROM recordings ORDER BY id DESC').all() as Row[]).map((r) => ({
      id: r.id as number,
      filename: r.filename as string,
      startedAt: r.started_at as number,
      durationMs: r.duration_ms as number,
      bytes: r.bytes as number,
      roomIds: json<number[]>(r.room_ids, []),
      createdBy: r.created_by as string,
    }));
  }
  addRecording(r: Omit<Recording, 'id'>): Recording {
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO recordings (filename, started_at, duration_ms, bytes, room_ids, created_by) VALUES (?,?,?,?,?,?)',
        )
        .run(r.filename, r.startedAt, r.durationMs, r.bytes, JSON.stringify(r.roomIds), r.createdBy)
        .lastInsertRowid,
    );
    return { ...r, id };
  }
  getRecording(id: number): Recording | null {
    return this.listRecordings().find((r) => r.id === id) ?? null;
  }
  deleteRecording(id: number): boolean {
    return this.db.prepare('DELETE FROM recordings WHERE id=?').run(id).changes > 0;
  }
}
