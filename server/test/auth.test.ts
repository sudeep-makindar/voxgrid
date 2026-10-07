import { afterEach, describe, expect, it } from 'vitest';
import {
  generateReadablePassword,
  hashPassword,
  verifyPassword,
  randomToken,
  sha256,
} from '../src/auth/passwords.js';
import { Lockout } from '../src/auth/lockout.js';
import { TokenService } from '../src/auth/tokens.js';
import { makeTestApp, setupOwner } from './helpers.js';

describe('passwords', () => {
  it('generates readable word-word-digits passwords', () => {
    for (let i = 0; i < 50; i++) expect(generateReadablePassword()).toMatch(/^[a-z]+-[a-z]+-\d{4}$/);
  });
  it('hashes with argon2id and verifies', async () => {
    const h = await hashPassword('ember-falcon-4821');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'ember-falcon-4821')).toBe(true);
    expect(await verifyPassword(h, 'ember-falcon-4822')).toBe(false);
    expect(await verifyPassword(null, 'x')).toBe(false);
  });
  it('random tokens are stored as sha256 only', () => {
    const { token, hash } = randomToken();
    expect(hash).toBe(sha256(token));
    expect(token).not.toBe(hash);
  });
});

describe('lockout', () => {
  it('locks after 5 failures with escalating duration and clears on success', () => {
    let now = 0;
    const l = new Lockout({}, () => now);
    for (let i = 0; i < 4; i++) expect(l.fail('k')).toBe(0);
    expect(l.fail('k')).toBe(60_000);
    expect(l.check('k')).toBe(60_000);
    now += 60_001;
    expect(l.check('k')).toBe(0);
    for (let i = 0; i < 4; i++) l.fail('k');
    expect(l.fail('k')).toBe(120_000); // doubled
    l.succeed('k');
    expect(l.check('k')).toBe(0);
  });
});

describe('jwt', () => {
  const t = new TokenService(new TextEncoder().encode('x'.repeat(40)));
  it('round-trips admin and room tokens and rejects cross-use', async () => {
    const a = await t.signAdmin({ uid: 1, username: 'o', role: 'owner' });
    const r = await t.signRoom({ roomId: 3, pv: 2 });
    expect(await t.verifyAdmin(a)).toMatchObject({ uid: 1, role: 'owner' });
    expect(await t.verifyRoom(r)).toMatchObject({ roomId: 3, pv: 2 });
    expect(await t.verifyAdmin(r)).toBeNull();
    expect(await t.verifyRoom(a)).toBeNull();
    expect(await t.verifyAdmin(a + 'x')).toBeNull();
  });
  it('rejects tokens signed with another secret', async () => {
    const other = new TokenService(new TextEncoder().encode('y'.repeat(40)));
    expect(await t.verifyAdmin(await other.signAdmin({ uid: 1, username: 'o', role: 'owner' }))).toBeNull();
  });
});

describe('admin auth API', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => close?.());

  it('setup once, login, refresh rotation, lockout', async () => {
    const t = await makeTestApp();
    close = t.close;
    const { app } = t;
    expect((await app.inject('/api/status')).json()).toMatchObject({ setupRequired: true });
    const owner = await setupOwner(app);
    expect(owner.accessToken).toBeTruthy();
    // second setup refused
    const again = await app.inject({
      method: 'POST',
      url: '/api/setup',
      payload: { username: 'x', password: 'whatever123' },
    });
    expect(again.statusCode).toBe(409);
    // protected route
    expect((await app.inject('/api/rooms')).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/rooms', headers: owner.auth })).statusCode).toBe(200);
    // refresh rotates: old refresh token can't be reused
    const r1 = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: owner.refreshToken },
    });
    expect(r1.statusCode).toBe(200);
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: owner.refreshToken },
    });
    expect(r2.statusCode).toBe(401);
    // wrong password → lockout after 5
    const codes: number[] = [];
    for (let i = 0; i < 6; i++)
      codes.push(
        (
          await app.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: { username: 'owner', password: 'nope' },
          })
        ).statusCode,
      );
    expect(codes.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(codes[4]).toBe(429);
    expect(codes[5]).toBe(429);
    // even the right password is refused while locked
    const locked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'owner', password: 'correct-horse' },
    });
    expect(locked.statusCode).toBe(429);
  });

  it('operators are restricted to their rooms and cannot manage rooms', async () => {
    const t = await makeTestApp();
    close = t.close;
    const { app } = t;
    const owner = await setupOwner(app);
    const r1 = (
      await app.inject({ method: 'POST', url: '/api/rooms', headers: owner.auth, payload: { name: 'A' } })
    ).json().room;
    await app.inject({ method: 'POST', url: '/api/rooms', headers: owner.auth, payload: { name: 'B' } });
    const op = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: owner.auth,
      payload: { username: 'op', password: 'operator-pass', role: 'operator', allowedRoomIds: [r1.id] },
    });
    expect(op.statusCode).toBe(200);
    const login = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'op', password: 'operator-pass' },
      })
    ).json();
    const auth = { authorization: `Bearer ${login.accessToken}` };
    const rooms = (await app.inject({ url: '/api/rooms', headers: auth })).json();
    expect(rooms.map((r: { name: string }) => r.name)).toEqual(['A']);
    expect(
      (await app.inject({ method: 'POST', url: '/api/rooms', headers: auth, payload: { name: 'C' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/rooms/${r1.id}`,
          headers: auth,
          payload: { muted: true },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/rooms/${r1.id}`,
          headers: auth,
          payload: { name: 'Z' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/rooms/${r1.id}/password`,
          headers: auth,
          payload: { mode: 'generate' },
        })
      ).statusCode,
    ).toBe(403);
  });
});
