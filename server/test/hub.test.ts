import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { rewriteCandidateLine } from '../src/hub.js';
import { makeTestApp, setupOwner } from './helpers.js';
import type { ServerMessage } from '@voxgrid/shared';

describe('mDNS candidate rewriting', () => {
  it('replaces .local hosts and leaves real IPs alone', () => {
    const c =
      'candidate:842163049 1 udp 2122260223 1f0a6b2c-1234-4b5c-9d0e-abcdef012345.local 54321 typ host generation 0';
    expect(rewriteCandidateLine(c, '192.168.1.20')).toBe(
      'candidate:8421630499 1 udp 2122260223 192.168.1.20 54321 typ host generation 0',
    );
    expect(
      rewriteCandidateLine('candidate:1 1 udp 2122260223 192.168.1.5 5000 typ host', '10.0.0.1'),
    ).toBeNull();
  });
});

/** Minimal WS client that queues messages so tests can await specific types. */
async function client(url: string) {
  const ws = new WebSocket(url);
  const queue: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  ws.on('message', (d) => {
    queue.push(JSON.parse(String(d)));
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise((r) => ws.once('open', r));
  return {
    ws,
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    async next<T extends ServerMessage['t']>(t: T, ms = 3000): Promise<Extract<ServerMessage, { t: T }>> {
      const end = Date.now() + ms;
      for (;;) {
        const i = queue.findIndex((m) => m.t === t);
        if (i >= 0) return queue.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>;
        if (Date.now() > end)
          throw new Error(`timeout waiting for ${t}; got ${queue.map((m) => m.t).join(',')}`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 50);
        });
      }
    },
    none(t: ServerMessage['t']) {
      return !queue.some((m) => m.t === t);
    },
  };
}

describe('WebSocket hub', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => close?.());

  it('authenticates, relays signaling with authorization, and kicks rotated rooms', async () => {
    const t = await makeTestApp();
    close = t.close;
    const { app, hub, store, tokens } = t;
    await app.listen({ port: 0, host: '127.0.0.1' });
    hub.attach(app.server);
    const url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;

    const owner = await setupOwner(app);
    const a = store.createRoom({ name: 'A', passwordHash: 'x' });
    const b = store.createRoom({ name: 'B', passwordHash: 'x' });

    // unauthenticated messages are refused
    const anon = await client(url);
    anon.send({ t: 'room.cmd', roomIds: [a.id], cmd: { k: 'reload' } });
    expect((await anon.next('auth.error')).reason).toMatch(/not authenticated/);
    anon.send({ t: 'garbage' });
    await anon.next('error');
    anon.ws.close();

    // admin + room A
    const admin = await client(url);
    admin.send({ t: 'auth.admin', token: owner.accessToken });
    const hello = await admin.next('hello.admin');
    const roomA = await client(url);
    roomA.send({
      t: 'auth.room',
      token: await tokens.signRoom({ roomId: a.id, pv: a.passwordVersion }),
      clientInfo: { userAgent: 'x', browser: 'Chrome', platform: 'Windows' },
    });
    await roomA.next('hello.room');
    expect((await admin.next('presence')).presence).toMatchObject({ roomId: a.id, online: true });

    // signaling relay console → room → console
    admin.send({ t: 'signal.toRoom', roomId: a.id, payload: { kind: 'offer', sdp: 'v=0', linkId: 'L1' } });
    const off = await roomA.next('signal.fromConsole');
    expect(off.consoleId).toBe(hello.consoleId);
    roomA.send({
      t: 'signal.toConsole',
      consoleId: hello.consoleId,
      payload: { kind: 'answer', sdp: 'v=0', linkId: 'L1' },
    });
    expect((await admin.next('signal.fromRoom')).roomId).toBe(a.id);

    // operator limited to room B cannot signal room A
    await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: owner.auth,
      payload: { username: 'op', password: 'operator-1', role: 'operator', allowedRoomIds: [b.id] },
    });
    const opTok = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'op', password: 'operator-1' },
      })
    ).json().accessToken;
    const op = await client(url);
    op.send({ t: 'auth.admin', token: opTok });
    const opHello = await op.next('hello.admin');
    expect(opHello.presence.map((p) => p.roomId)).toEqual([b.id]);
    op.send({ t: 'signal.toRoom', roomId: a.id, payload: { kind: 'offer', sdp: 'v=0', linkId: 'X' } });
    expect((await op.next('error')).message).toMatch(/not allowed/);
    await new Promise((r) => setTimeout(r, 100));
    expect(roomA.none('signal.fromConsole')).toBe(true);

    // a room token with an old password version is rejected, and rotation kicks the live room
    store.setRoomPassword(a.id, 'y');
    hub.kickRoom(a.id, 'Room password changed');
    expect((await roomA.next('kicked')).reason).toMatch(/password/);
    const stale = await client(url);
    stale.send({
      t: 'auth.room',
      token: await tokens.signRoom({ roomId: a.id, pv: a.passwordVersion }),
      clientInfo: { userAgent: 'x', browser: 'x', platform: 'x' },
    });
    await stale.next('kicked');

    // clock ping works for everyone
    admin.send({ t: 'time.ping', id: 7, t0: 1 });
    expect((await admin.next('time.pong')).id).toBe(7);
    for (const c of [admin, op, roomA, stale]) c.ws.close();
  });
});
