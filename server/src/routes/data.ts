import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ConsoleStateSchema,
  CountdownUpdateSchema,
  ScheduleUpsertSchema,
  SettingsSchema,
  SoundUpsertSchema,
  UserCreateSchema,
  UserPatchSchema,
} from '@voxgrid/shared';
import { HttpError, makeGuards, type AppContext } from '../context.js';
import { hashPassword } from '../auth/passwords.js';
import type { Scheduler } from '../scheduler.js';

const idParam = z.object({ id: z.coerce.number().int() });

const AUDIO_EXT: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'video/webm': '.webm',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
};

export async function dataRoutes(app: FastifyInstance, ctx: AppContext, scheduler: Scheduler): Promise<void> {
  const { store, hub } = ctx;
  const { requireAdmin, requireOwner } = makeGuards(ctx);
  const uploadsDir = path.join(ctx.config.dataDir, 'uploads');
  const recordingsDir = path.join(ctx.config.dataDir, 'recordings');
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(recordingsDir, { recursive: true });

  // raw audio bodies (uploads + recordings)
  app.addContentTypeParser(
    Object.keys(AUDIO_EXT),
    { parseAs: 'buffer', bodyLimit: 200 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  // ───────────── settings / console state ─────────────

  app.get('/api/settings', { preHandler: requireAdmin }, async () => store.getSettings());
  app.put('/api/settings', { preHandler: requireOwner }, async (req) => {
    const s = store.setSettings(SettingsSchema.partial().parse(req.body));
    hub.notifyChanged('settings');
    return s;
  });

  app.get('/api/console-state', { preHandler: requireAdmin }, async (req) =>
    store.getConsoleState(req.user!.id),
  );
  app.put('/api/console-state', { preHandler: requireAdmin }, async (req) =>
    store.setConsoleState(req.user!.id, ConsoleStateSchema.partial().parse(req.body)),
  );

  // ───────────── users / operators ─────────────

  app.get('/api/me', { preHandler: requireAdmin }, async (req) => {
    const { claims: _c, ...u } = req.user!;
    return u;
  });
  app.get('/api/users', { preHandler: requireOwner }, async () => store.listUsers());
  app.post('/api/users', { preHandler: requireOwner }, async (req) => {
    const body = UserCreateSchema.parse(req.body);
    if (store.getUserByName(body.username)) throw new HttpError(409, 'Username already exists');
    const id = store.createUser(
      body.username,
      await hashPassword(body.password),
      body.role,
      body.role === 'owner' ? null : body.allowedRoomIds,
    );
    store.audit(req.user!.username, 'user.create', body.username, { role: body.role });
    hub.notifyChanged('users');
    return store.listUsers().find((u) => u.id === id);
  });
  app.patch('/api/users/:id', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = UserPatchSchema.parse(req.body);
    const u = store.getUser(id);
    if (!u) throw new HttpError(404, 'User not found');
    if (
      body.role === 'operator' &&
      u.role === 'owner' &&
      store.listUsers().filter((x) => x.role === 'owner').length <= 1
    )
      throw new HttpError(400, 'At least one owner is required');
    store.updateUser(id, {
      passwordHash: body.password ? await hashPassword(body.password) : undefined,
      role: body.role,
      allowedRoomIds: body.allowedRoomIds,
    });
    if (body.password) store.revokeUserRefreshTokens(id);
    store.audit(req.user!.username, body.password ? 'user.password_changed' : 'user.update', u.username);
    hub.refreshUsers();
    hub.notifyChanged('users');
    return store.listUsers().find((x) => x.id === id);
  });
  app.delete('/api/users/:id', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const u = store.getUser(id);
    if (!u) throw new HttpError(404, 'User not found');
    if (u.id === req.user!.id) throw new HttpError(400, "You can't delete yourself");
    if (u.role === 'owner' && store.listUsers().filter((x) => x.role === 'owner').length <= 1)
      throw new HttpError(400, 'At least one owner is required');
    store.deleteUser(id);
    store.audit(req.user!.username, 'user.delete', u.username);
    hub.refreshUsers();
    hub.notifyChanged('users');
    return { ok: true };
  });

  // ───────────── audit ─────────────

  app.get('/api/audit', { preHandler: requireAdmin }, async (req) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(1000).default(200),
        before: z.coerce.number().int().optional(),
      })
      .parse(req.query);
    return store.listAudit(q.limit, q.before);
  });

  // ───────────── soundboard + uploads ─────────────

  app.get('/api/sounds', { preHandler: requireAdmin }, async () => store.listSounds());
  app.post('/api/sounds', { preHandler: requireAdmin }, async (req) => {
    const b = SoundUpsertSchema.parse(req.body);
    const s = store.createSound({
      label: b.label,
      color: b.color ?? '#22e5ff',
      source: b.source,
      gainDb: b.gainDb ?? 0,
      hotkey: b.hotkey ?? null,
    });
    hub.notifyChanged('sounds');
    return s;
  });
  app.patch('/api/sounds/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const s = store.updateSound(id, SoundUpsertSchema.partial().parse(req.body));
    if (!s) throw new HttpError(404, 'Sound not found');
    hub.notifyChanged('sounds');
    return s;
  });
  app.delete('/api/sounds/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!store.deleteSound(id)) throw new HttpError(404, 'Sound not found');
    hub.notifyChanged('sounds');
    return { ok: true };
  });

  app.post('/api/uploads', { preHandler: requireAdmin, bodyLimit: 200 * 1024 * 1024 }, async (req) => {
    const ext = AUDIO_EXT[(req.headers['content-type'] ?? '').split(';')[0]!.trim()];
    if (!ext || !Buffer.isBuffer(req.body))
      throw new HttpError(415, 'Send an audio file (mp3, wav, ogg, webm, m4a, flac)');
    const name = `${crypto.randomBytes(8).toString('hex')}${ext}`;
    await fs.promises.writeFile(path.join(uploadsDir, name), req.body);
    store.audit(req.user!.username, 'upload', name, { bytes: req.body.length });
    return { url: `/uploads/${name}` };
  });

  // public: room laptops fetch these for scheduled sound playback
  app.get('/uploads/:file', async (req, reply) => {
    const { file } = z.object({ file: z.string().regex(/^[a-f0-9]{16}\.[a-z0-9]{2,5}$/) }).parse(req.params);
    const p = path.join(uploadsDir, file);
    if (!fs.existsSync(p)) throw new HttpError(404, 'Not found');
    const type =
      Object.entries(AUDIO_EXT).find(([, e]) => file.endsWith(e))?.[0] ?? 'application/octet-stream';
    return reply
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .type(type)
      .send(fs.createReadStream(p));
  });

  // ───────────── schedule + countdown ─────────────

  app.get('/api/schedule', { preHandler: requireAdmin }, async () => store.listSchedule());
  app.post('/api/schedule', { preHandler: requireAdmin }, async (req) => {
    const s = store.createScheduleItem(ScheduleUpsertSchema.parse(req.body));
    store.audit(req.user!.username, 'schedule.create', s.label, { at: new Date(s.at).toISOString() });
    hub.notifyChanged('schedule');
    return s;
  });
  app.patch('/api/schedule/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = ScheduleUpsertSchema.partial().parse(req.body);
    const s = store.updateScheduleItem(id, {
      ...body,
      ...(body.at !== undefined ? { lastFiredAt: null } : {}),
    });
    if (!s) throw new HttpError(404, 'Not found');
    hub.notifyChanged('schedule');
    return s;
  });
  app.delete('/api/schedule/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!store.deleteScheduleItem(id)) throw new HttpError(404, 'Not found');
    hub.notifyChanged('schedule');
    return { ok: true };
  });
  app.post('/api/schedule/:id/fire', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const s = store.getScheduleItem(id);
    if (!s) throw new HttpError(404, 'Not found');
    scheduler.fire(s, req.user!.username);
    return { ok: true };
  });

  app.get('/api/countdown', { preHandler: requireAdmin }, async () => store.getCountdown());
  app.put('/api/countdown', { preHandler: requireAdmin }, async (req) => {
    const patch = CountdownUpdateSchema.parse(req.body);
    const cur = store.getCountdown();
    const next = store.setCountdown({
      ...cur,
      ...patch,
      firedMarks: patch.endsAt !== undefined && patch.endsAt !== cur.endsAt ? [] : cur.firedMarks,
    });
    store.audit(req.user!.username, 'countdown.update', next.label, {
      endsAt: next.endsAt ? new Date(next.endsAt).toISOString() : null,
    });
    hub.notifyChanged('countdown');
    return next;
  });

  // ───────────── recordings ─────────────

  app.get('/api/recordings', { preHandler: requireAdmin }, async () => store.listRecordings());
  app.post('/api/recordings', { preHandler: requireAdmin, bodyLimit: 500 * 1024 * 1024 }, async (req) => {
    const q = z
      .object({ startedAt: z.coerce.number(), durationMs: z.coerce.number(), rooms: z.string().default('') })
      .parse(req.query);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'Expected audio/webm body');
    const name = `rec-${new Date(q.startedAt).toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.webm`;
    await fs.promises.writeFile(path.join(recordingsDir, name), req.body);
    const rec = store.addRecording({
      filename: name,
      startedAt: q.startedAt,
      durationMs: q.durationMs,
      bytes: req.body.length,
      roomIds: q.rooms ? q.rooms.split(',').map(Number).filter(Number.isFinite) : [],
      createdBy: req.user!.username,
    });
    hub.notifyChanged('recordings');
    return rec;
  });
  app.get('/api/recordings/:id/file', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = store.getRecording(id);
    const p = r ? path.join(recordingsDir, path.basename(r.filename)) : '';
    if (!r || !fs.existsSync(p)) throw new HttpError(404, 'Recording not found');
    return reply
      .type('audio/webm')
      .header('Content-Disposition', `attachment; filename="${r.filename}"`)
      .send(fs.createReadStream(p));
  });
  app.delete('/api/recordings/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const r = store.getRecording(id);
    if (!r) throw new HttpError(404, 'Recording not found');
    await fs.promises.rm(path.join(recordingsDir, path.basename(r.filename)), { force: true });
    store.deleteRecording(id);
    hub.notifyChanged('recordings');
    return { ok: true };
  });

  // ───────────── live room commands over REST (handy for scripts) ─────────────

  app.get('/api/health', { preHandler: requireAdmin }, async () => ({
    presence: hub.presence(),
    stats: hub.roomStatsSnapshot(),
    consoles: hub.consoleList(),
  }));
}
