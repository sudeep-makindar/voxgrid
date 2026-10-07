import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GroupUpsertSchema,
  ROOM_COLORS,
  RoomCreateSchema,
  RoomPasswordActionSchema,
  RoomPatchSchema,
  SceneUpsertSchema,
  type Room,
} from '@voxgrid/shared';
import { HttpError, canAccessRoom, makeGuards, type AppContext } from '../context.js';
import { generateReadablePassword, hashPassword, randomToken } from '../auth/passwords.js';
import type { RoomRow } from '../db.js';

const idParam = z.object({ id: z.coerce.number().int() });
const OPERATOR_FIELDS = new Set(['trimDb', 'muted', 'solo', 'delayMs', 'roomVolume', 'latencyMs']);

export const stripRoom = ({ passwordHash: _ph, ...r }: RoomRow): Room => r;

export async function roomRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { store, hub } = ctx;
  const { requireAdmin, requireOwner } = makeGuards(ctx);

  const getRoomOr404 = (id: number) => {
    const r = store.getRoom(id);
    if (!r) throw new HttpError(404, 'Room not found');
    return r;
  };

  // ───────────── rooms ─────────────

  app.get('/api/rooms', { preHandler: requireAdmin }, async (req) =>
    store
      .listRooms()
      .filter((r) => canAccessRoom(req.user!, r.id))
      .map(stripRoom),
  );

  app.post('/api/rooms', { preHandler: requireOwner }, async (req) => {
    const body = RoomCreateSchema.parse(req.body);
    const password = generateReadablePassword();
    const room = store.createRoom({
      name: body.name,
      color: body.color,
      groupIds: body.groupIds,
      passwordHash: await hashPassword(password),
    });
    store.audit(req.user!.username, 'room.create', room.name);
    hub.notifyChanged('rooms');
    hub.notifyChanged('groups');
    return { room: stripRoom(room), password };
  });

  app.patch('/api/rooms/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const patch = RoomPatchSchema.parse(req.body);
    const before = getRoomOr404(id);
    if (!canAccessRoom(req.user!, id)) throw new HttpError(403, 'Room not allowed');
    if (req.user!.role !== 'owner' && Object.keys(patch).some((k) => !OPERATOR_FIELDS.has(k)))
      throw new HttpError(403, 'Operators may only change live room controls');
    const room = store.updateRoom(id, patch)!;
    if (patch.name !== undefined || patch.color !== undefined) hub.roomUpdated(id);
    if (patch.roomVolume !== undefined && patch.roomVolume !== before.roomVolume)
      hub.sendRoomCommand([id], { k: 'volume', value: room.roomVolume }, req.user!.username);
    if (patch.volumeLocked !== undefined || patch.sinkLocked !== undefined)
      hub.sendRoomCommand(
        [id],
        { k: 'locks', volumeLocked: room.volumeLocked, sinkLocked: room.sinkLocked },
        req.user!.username,
      );
    if (patch.latencyMs !== undefined)
      hub.sendRoomCommand([id], { k: 'latency', targetMs: room.latencyMs }, req.user!.username);
    if (patch.name !== undefined && patch.name !== before.name)
      store.audit(req.user!.username, 'room.rename', before.name, { to: room.name });
    if (patch.muted !== undefined && patch.muted !== before.muted)
      store.audit(req.user!.username, room.muted ? 'room.mute' : 'room.unmute', room.name);
    hub.notifyChanged('rooms');
    if (patch.groupIds) hub.notifyChanged('groups');
    return stripRoom(room);
  });

  app.delete('/api/rooms/:id', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const room = getRoomOr404(id);
    hub.kickRoom(id, 'This room was deleted');
    store.deleteRoom(id);
    store.audit(req.user!.username, 'room.delete', room.name);
    hub.notifyChanged('rooms');
    hub.notifyChanged('groups');
    hub.notifyChanged('scenes');
    return { ok: true };
  });

  app.post('/api/rooms/reorder', { preHandler: requireOwner }, async (req) => {
    const { ids } = z.object({ ids: z.array(z.number().int()).max(1000) }).parse(req.body);
    store.reorderRooms(ids);
    hub.notifyChanged('rooms');
    return { ok: true };
  });

  /** Set / generate / disable a room password. Always rotates the password version → kicks the room. */
  app.post('/api/rooms/:id/password', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const action = RoomPasswordActionSchema.parse(req.body);
    const room = getRoomOr404(id);
    let password: string | null = null;
    if (action.mode === 'generate') password = generateReadablePassword();
    if (action.mode === 'custom') password = action.password;
    const updated = store.setRoomPassword(id, password ? await hashPassword(password) : null)!;
    hub.kickRoom(id, 'Room password changed — please sign in again');
    store.audit(
      req.user!.username,
      action.mode === 'disable' ? 'room.password_disabled' : 'room.password_changed',
      room.name,
      {
        mode: action.mode,
      },
    );
    hub.notifyChanged('rooms');
    return { room: stripRoom(updated), password };
  });

  // ───────────── magic links ─────────────

  app.get('/api/rooms/:id/tokens', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    return store.listMagicTokens(id);
  });

  app.post('/api/rooms/:id/tokens', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        label: z.string().max(60).default(''),
        expiresInHours: z
          .number()
          .min(0)
          .max(24 * 365)
          .default(72),
      })
      .parse(req.body ?? {});
    const room = getRoomOr404(id);
    const { token, hash } = randomToken(18);
    const expiresAt = body.expiresInHours > 0 ? Date.now() + body.expiresInHours * 3600_000 : null;
    const mt = store.createMagicToken(id, hash, body.label, expiresAt);
    store.audit(req.user!.username, 'room.magic_link_created', room.name, { tokenId: mt.id });
    const url = `${ctx.network().roomUrl}/join#magic=${token}`;
    return { token: mt, url };
  });

  app.delete('/api/tokens/:id', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const t = store.revokeMagicToken(id);
    if (!t) throw new HttpError(404, 'Token not found');
    store.audit(req.user!.username, 'room.magic_link_revoked', store.getRoom(t.roomId)?.name ?? null, {
      tokenId: id,
    });
    return t;
  });

  // ───────────── groups ─────────────

  app.get('/api/groups', { preHandler: requireAdmin }, async () => store.listGroups());

  app.post('/api/groups', { preHandler: requireOwner }, async (req) => {
    const body = GroupUpsertSchema.parse(req.body);
    const g = store.createGroup(
      body.name,
      body.color ?? ROOM_COLORS[store.listGroups().length % ROOM_COLORS.length]!,
      body.roomIds ?? [],
    );
    store.audit(req.user!.username, 'group.create', g.name);
    hub.notifyChanged('groups');
    hub.notifyChanged('rooms');
    return g;
  });

  app.patch('/api/groups/:id', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = GroupUpsertSchema.partial().parse(req.body);
    const g = store.updateGroup(id, body);
    if (!g) throw new HttpError(404, 'Group not found');
    hub.notifyChanged('groups');
    hub.notifyChanged('rooms');
    return g;
  });

  app.delete('/api/groups/:id', { preHandler: requireOwner }, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!store.deleteGroup(id)) throw new HttpError(404, 'Group not found');
    store.audit(req.user!.username, 'group.delete', String(id));
    hub.notifyChanged('groups');
    hub.notifyChanged('rooms');
    return { ok: true };
  });

  // ───────────── scenes ─────────────

  app.get('/api/scenes', { preHandler: requireAdmin }, async () => store.listScenes());

  app.post('/api/scenes', { preHandler: requireAdmin }, async (req) => {
    const body = SceneUpsertSchema.parse(req.body);
    const s = store.createScene(body.name, body.roomIds);
    store.audit(req.user!.username, 'scene.create', s.name);
    hub.notifyChanged('scenes');
    return s;
  });

  app.patch('/api/scenes/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const s = store.updateScene(id, SceneUpsertSchema.partial().parse(req.body));
    if (!s) throw new HttpError(404, 'Scene not found');
    hub.notifyChanged('scenes');
    return s;
  });

  app.delete('/api/scenes/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!store.deleteScene(id)) throw new HttpError(404, 'Scene not found');
    hub.notifyChanged('scenes');
    return { ok: true };
  });
}
