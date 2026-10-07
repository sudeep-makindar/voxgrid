import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/db.js';
import { seedDefaultRooms } from '../src/seed.js';
import { makeTestApp, setupOwner } from './helpers.js';

describe('Store rooms/groups/scenes', () => {
  it('creates unique slugs, groups with multi-membership, scenes scrubbed on delete', () => {
    const s = new Store(':memory:');
    const a = s.createRoom({ name: 'Lab 1', passwordHash: null });
    const b = s.createRoom({ name: 'Lab 1', passwordHash: 'h' });
    expect(a.slug).toBe('lab-1');
    expect(b.slug).toBe('lab-1-2');
    expect(a.passwordEnabled).toBe(false);
    const f2 = s.createGroup('Floor 2', '#22e5ff', [a.id, b.id]);
    const judges = s.createGroup('Judges', '#ff2bd6', [a.id]);
    expect(s.getRoom(a.id)!.groupIds.sort()).toEqual([f2.id, judges.id].sort());
    const scene = s.createScene('Both', [a.id, b.id]);
    s.deleteRoom(a.id);
    expect(s.listScenes().find((x) => x.id === scene.id)!.roomIds).toEqual([b.id]);
    expect(s.listGroups().find((g) => g.id === f2.id)!.roomIds).toEqual([b.id]);
    s.close();
  });

  it('password rotation bumps the version; magic tokens are one-time and revocable', () => {
    const s = new Store(':memory:');
    const r = s.createRoom({ name: 'R', passwordHash: 'h1' });
    expect(s.setRoomPassword(r.id, 'h2')!.passwordVersion).toBe(r.passwordVersion + 1);
    expect(s.setRoomPassword(r.id, null)!.passwordEnabled).toBe(false);
    s.createMagicToken(r.id, 'hash-a', '', null);
    expect(s.useMagicToken('hash-a')).toBe(r.id);
    expect(s.useMagicToken('hash-a')).toBeNull();
    const t = s.createMagicToken(r.id, 'hash-b', '', null);
    s.revokeMagicToken(t.id);
    expect(s.useMagicToken('hash-b')).toBeNull();
    s.createMagicToken(r.id, 'hash-c', '', Date.now() - 1);
    expect(s.useMagicToken('hash-c')).toBeNull();
    s.close();
  });

  it('seeds four rooms with distinct passwords', async () => {
    const s = new Store(':memory:');
    const seeded = await seedDefaultRooms(s);
    expect(seeded.map((r) => r.name)).toEqual(['Room 1', 'Room 2', 'Room 3', 'Room 4']);
    expect(new Set(seeded.map((r) => r.password)).size).toBe(4);
    expect(s.listRooms().every((r) => r.passwordEnabled)).toBe(true);
    s.close();
  });
});

describe('room API', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => close?.());

  it('room login, rotation invalidates room tokens, magic link login', async () => {
    const t = await makeTestApp();
    close = t.close;
    const { app } = t;
    const owner = await setupOwner(app);
    const created = (
      await app.inject({ method: 'POST', url: '/api/rooms', headers: owner.auth, payload: { name: 'Hall' } })
    ).json();
    const { room, password } = created;
    expect(password).toMatch(/^[a-z]+-[a-z]+-\d{4}$/);

    const bad = await app.inject({
      method: 'POST',
      url: '/api/room-auth/login',
      payload: { slug: 'hall', password: 'x' },
    });
    expect(bad.statusCode).toBe(401);
    const ok = await app.inject({
      method: 'POST',
      url: '/api/room-auth/login',
      payload: { slug: 'hall', password },
    });
    expect(ok.statusCode).toBe(200);
    const roomToken = ok.json().token;
    expect(
      (await app.inject({ url: '/api/room-auth/me', headers: { authorization: `Bearer ${roomToken}` } }))
        .statusCode,
    ).toBe(200);

    const rot = (
      await app.inject({
        method: 'POST',
        url: `/api/rooms/${room.id}/password`,
        headers: owner.auth,
        payload: { mode: 'generate' },
      })
    ).json();
    expect(rot.password).not.toBe(password);
    expect(
      (await app.inject({ url: '/api/room-auth/me', headers: { authorization: `Bearer ${roomToken}` } }))
        .statusCode,
    ).toBe(401);

    const ml = (
      await app.inject({
        method: 'POST',
        url: `/api/rooms/${room.id}/tokens`,
        headers: owner.auth,
        payload: {},
      })
    ).json();
    expect(ml.url).toContain('/room/join#magic=');
    const magic = ml.url.split('#magic=')[1];
    const m1 = await app.inject({ method: 'POST', url: '/api/room-auth/magic', payload: { token: magic } });
    expect(m1.statusCode).toBe(200);
    expect(m1.json().room.slug).toBe('hall');
    const m2 = await app.inject({ method: 'POST', url: '/api/room-auth/magic', payload: { token: magic } });
    expect(m2.statusCode).toBe(401);

    // disabled password → login without password
    await app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/password`,
      headers: owner.auth,
      payload: { mode: 'disable' },
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/room-auth/login', payload: { roomId: room.id } }))
        .statusCode,
    ).toBe(200);
  });

  it('validates payloads with zod (400 with a readable message)', async () => {
    const t = await makeTestApp();
    close = t.close;
    const owner = await setupOwner(t.app);
    const res = await t.app.inject({
      method: 'PATCH',
      url: '/api/rooms/1',
      headers: owner.auth,
      payload: { trimDb: 99 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('trimDb');
  });
});

describe('env admin password', () => {
  it('creates the owner from ADMIN_PASSWORD and resets it when the env value changes', async () => {
    const { ensureEnvAdmin } = await import('../src/seed.js');
    const { verifyPassword } = await import('../src/auth/passwords.js');
    const s = new Store(':memory:');
    expect(await ensureEnvAdmin(s, {})).toBeNull();
    expect(await ensureEnvAdmin(s, { ADMIN_PASSWORD: 'first-pass-1' })).toBe('admin');
    expect(s.getUserByName('admin')!.role).toBe('owner');
    await ensureEnvAdmin(s, { ADMIN_PASSWORD: 'second-pass-2' });
    expect(await verifyPassword(s.getUserByName('admin')!.passwordHash, 'second-pass-2')).toBe(true);
    expect(s.countUsers()).toBe(1);
    await expect(ensureEnvAdmin(s, { ADMIN_PASSWORD: 'short' })).rejects.toThrow();
    s.close();
  });
});
