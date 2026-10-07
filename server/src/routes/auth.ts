import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  APP_VERSION,
  REFRESH_TOKEN_TTL_S,
  RoomLoginSchema,
  SetupSchema,
  credentials,
  type AuthResponse,
  type PublicRoom,
  type RoomAuthResponse,
} from '@voxgrid/shared';
import { HttpError, clientIp, type AppContext } from '../context.js';
import { burnVerify, hashPassword, randomToken, sha256, verifyPassword } from '../auth/passwords.js';
import type { RoomRow } from '../db.js';

const authLimit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

export const toPublicRoom = (r: RoomRow): PublicRoom => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  color: r.color,
  passwordEnabled: r.passwordEnabled,
});

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { store, tokens, lockout } = ctx;

  async function issue(userId: number): Promise<AuthResponse> {
    const u = store.getUser(userId);
    if (!u) throw new HttpError(401, 'User not found');
    const { passwordHash: _ph, ...user } = u;
    const accessToken = await tokens.signAdmin({ uid: u.id, username: u.username, role: u.role });
    const { token: refreshToken, hash } = randomToken(32);
    store.addRefreshToken(u.id, hash, Date.now() + REFRESH_TOKEN_TTL_S * 1000);
    return { accessToken, refreshToken, user };
  }

  function lockedError(ms: number): HttpError {
    return new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(ms / 1000)} s.`);
  }

  app.get('/api/status', async () => ({
    setupRequired: store.countUsers() === 0,
    version: APP_VERSION,
    serverTime: Date.now(),
  }));

  app.post('/api/setup', authLimit, async (req) => {
    if (store.countUsers() > 0) throw new HttpError(409, 'Setup already completed');
    const body = SetupSchema.parse(req.body);
    const id = store.createUser(body.username, await hashPassword(body.password), 'owner', null);
    store.audit(body.username, 'setup.owner_created', null, { ip: clientIp(req) });
    return issue(id);
  });

  app.post('/api/auth/login', authLimit, async (req) => {
    const body = credentials.parse(req.body);
    const key = `admin:${clientIp(req)}:${body.username.toLowerCase()}`;
    const locked = lockout.check(key);
    if (locked) throw lockedError(locked);
    const user = store.getUserByName(body.username);
    const ok = user
      ? await verifyPassword(user.passwordHash, body.password)
      : (await burnVerify(body.password), false);
    if (!ok || !user) {
      const left = lockout.fail(key);
      store.audit(body.username, 'auth.login_failed', null, { ip: clientIp(req) });
      if (left) throw lockedError(left);
      throw new HttpError(401, 'Wrong username or password');
    }
    lockout.succeed(key);
    store.audit(user.username, 'auth.login', null, { ip: clientIp(req) });
    return issue(user.id);
  });

  app.post('/api/auth/refresh', authLimit, async (req) => {
    const { refreshToken } = z.object({ refreshToken: z.string().min(10).max(200) }).parse(req.body);
    const uid = store.consumeRefreshToken(sha256(refreshToken));
    if (!uid) throw new HttpError(401, 'Session expired');
    return issue(uid);
  });

  app.post('/api/auth/logout', async (req) => {
    const { refreshToken } = z.object({ refreshToken: z.string().max(200) }).parse(req.body ?? {});
    store.deleteRefreshToken(sha256(refreshToken));
    return { ok: true };
  });

  // ───────────── room (receiver) auth ─────────────

  app.get('/api/public/rooms', async () => store.listRooms().map(toPublicRoom));

  app.post('/api/room-auth/login', authLimit, async (req): Promise<RoomAuthResponse> => {
    const body = RoomLoginSchema.parse(req.body);
    const room =
      body.roomId !== undefined
        ? store.getRoom(body.roomId)
        : body.slug
          ? store.getRoomBySlug(body.slug)
          : null;
    if (!room) throw new HttpError(404, 'Room not found');
    const key = `room:${clientIp(req)}:${room.id}`;
    const locked = lockout.check(key);
    if (locked) throw lockedError(locked);
    if (room.passwordEnabled) {
      const ok = await verifyPassword(room.passwordHash, body.password ?? '');
      if (!ok) {
        const left = lockout.fail(key);
        store.audit(`room:${room.id}`, 'room.login_failed', room.name, { ip: clientIp(req) });
        if (left) throw lockedError(left);
        throw new HttpError(401, 'Wrong room password');
      }
    }
    lockout.succeed(key);
    const token = await tokens.signRoom({ roomId: room.id, pv: room.passwordVersion });
    return { token, room: toPublicRoom(room) };
  });

  app.post('/api/room-auth/magic', authLimit, async (req): Promise<RoomAuthResponse> => {
    const { token: magic } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    const key = `magic:${clientIp(req)}`;
    const locked = lockout.check(key);
    if (locked) throw lockedError(locked);
    const roomId = store.useMagicToken(sha256(magic));
    const room = roomId ? store.getRoom(roomId) : null;
    if (!room) {
      lockout.fail(key);
      throw new HttpError(401, 'This link is invalid, expired, revoked or was already used');
    }
    lockout.succeed(key);
    store.audit(`room:${room.id}`, 'room.magic_login', room.name, { ip: clientIp(req) });
    ctx.hub.notifyChanged('rooms');
    const token = await tokens.signRoom({ roomId: room.id, pv: room.passwordVersion });
    return { token, room: toPublicRoom(room) };
  });

  app.get('/api/room-auth/me', async (req) => {
    const h = req.headers.authorization;
    const claims = h?.startsWith('Bearer ') ? await tokens.verifyRoom(h.slice(7)) : null;
    const room = claims ? store.getRoom(claims.roomId) : null;
    if (!claims || !room || room.passwordVersion !== claims.pv)
      throw new HttpError(401, 'Room session invalid');
    return { room: toPublicRoom(room) };
  });
}
