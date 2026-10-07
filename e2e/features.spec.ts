import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Feature checks beyond the smoke test: magic links, server-driven scheduler, broadcast recording,
 * admin refresh restoring the live selection, and rooms rejoining after a server restart.
 */

type Vx = {
  __vx: {
    ctl: {
      setSelection(ids: number[]): void;
      talk(on: boolean): void;
      updateSettings(p: object): Promise<void>;
    };
    store: {
      getState(): {
        selection: number[];
        presence: Record<number, { online: boolean }>;
        recordings: unknown[];
        micState: string;
      };
    };
  };
};

async function login(page: Page, base: string, user: string, pass: string) {
  await page.goto(`${base}/admin`);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /ENGAGE/ }).click();
  await page.waitForFunction(
    () => (window as unknown as Vx).__vx.store.getState().micState === 'ready',
    null,
    { timeout: 15_000 },
  );
}

async function maxLevel(page: Page, ms: number): Promise<number> {
  return page.evaluate(async (ms) => {
    const a = (
      window as unknown as { __vxReceiver: { getAnalyser(): AnalyserNode | null } }
    ).__vxReceiver.getAnalyser();
    if (!a) return -1;
    const buf = new Float32Array(a.fftSize);
    let max = 0;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (const v of buf) s += v * v;
      max = Math.max(max, Math.sqrt(s / buf.length));
      await new Promise((r) => setTimeout(r, 25));
    }
    return max;
  }, ms);
}

function startServer(port: number, dataDir: string): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['server/dist/index.js'], {
      env: {
        ...process.env,
        ADMIN_PASSWORD: '',
        PORT: String(port),
        HTTPS_PORT: String(port + 1),
        DATA_DIR: dataDir,
        NODE_ENV: 'production',
        LOG_LEVEL: 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const t = setTimeout(() => reject(new Error('server did not start')), 20_000);
    const poll = async () => {
      try {
        const r = await fetch(`http://localhost:${port}/healthz`);
        if (r.ok) {
          clearTimeout(t);
          return resolve(p);
        }
      } catch {
        /* not yet */
      }
      setTimeout(poll, 200);
    };
    void poll();
  });
}

test('magic link, scheduler, recording, refresh restore, server restart rejoin', async ({ browser }) => {
  const port = 18400 + Math.floor(Math.random() * 50);
  const base = `http://localhost:${port}`;
  const dataDir = path.join(os.tmpdir(), `voxgrid-feat-${Date.now()}`);
  let server = await startServer(port, dataDir);
  try {
    const adminCtx = await browser.newContext();
    const admin = await adminCtx.newPage();
    const setup = await (
      await admin.request.post(`${base}/api/setup`, { data: { username: 'owner', password: 'feature-pass' } })
    ).json();
    const auth = { authorization: `Bearer ${setup.accessToken}` };

    // ── magic link join ──
    const ml = await (
      await admin.request.post(`${base}/api/rooms/1/tokens`, { data: {}, headers: auth })
    ).json();
    const magicHash = (ml.url as string).split('#')[1];
    const roomCtx = await browser.newContext();
    const room = await roomCtx.newPage();
    await room.goto(`${base}/room/join#${magicHash}`);
    await expect(room.getByText('Room 1').first()).toBeVisible({ timeout: 15_000 });
    await expect(room).toHaveURL(/\/room\/room-1$/);

    // ── admin console ──
    await login(admin, base, 'owner', 'feature-pass');
    await admin.waitForFunction(
      () => (window as unknown as Vx).__vx.store.getState().presence[1]?.online === true,
      null,
      { timeout: 15_000 },
    );

    // ── scheduler: a sound scheduled 2 s ahead plays locally on the room laptop ──
    await admin.request.post(`${base}/api/schedule`, {
      headers: auth,
      data: {
        label: 'e2e bell',
        at: Date.now() + 2000,
        roomIds: [1],
        action: { kind: 'sound', source: 'builtin:airhorn' },
        chime: false,
      },
    });
    const sched = await maxLevel(room, 5000);
    console.log('scheduled sound level', sched);
    expect(sched, 'scheduled sound plays in the room').toBeGreaterThan(0.02);
    await expect(admin.getByText(/e2e bell/).first()).toBeVisible({ timeout: 5000 }); // toast

    // ── recording: talk for 2 s with recording enabled → a recording appears ──
    await admin.evaluate(async () => {
      const v = (window as unknown as Vx).__vx;
      await v.ctl.updateSettings({ recordBroadcasts: true, preChime: false });
      v.ctl.setSelection([1]);
      v.ctl.talk(true);
    });
    await admin.waitForTimeout(2500);
    await admin.evaluate(() => (window as unknown as Vx).__vx.ctl.talk(false));
    await admin.waitForFunction(
      () => (window as unknown as Vx).__vx.store.getState().recordings.length > 0,
      null,
      { timeout: 15_000 },
    );
    const recs = await (await admin.request.get(`${base}/api/recordings`, { headers: auth })).json();
    expect(recs[0].bytes).toBeGreaterThan(5000);

    // ── admin refresh restores the live selection ──
    await admin.evaluate(() => (window as unknown as Vx).__vx.ctl.setSelection([1, 3]));
    await admin.waitForTimeout(800); // debounced save
    await admin.reload();
    await admin.getByRole('button', { name: /ENGAGE/ }).click(); // session persisted: straight to boot
    await admin.waitForFunction(
      () => (window as unknown as Vx).__vx.store.getState().selection.length === 2,
      null,
      { timeout: 10_000 },
    );
    expect(
      await admin.evaluate(() => (window as unknown as Vx).__vx.store.getState().selection.sort()),
    ).toEqual([1, 3]);

    // ── server restart: room and console reconnect by themselves ──
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
    await expect(room.getByText(/reconnecting|connecting/i).first()).toBeVisible({ timeout: 15_000 });
    server = await startServer(port, dataDir);
    await expect(room.getByText(/standby|live/i).first()).toBeVisible({ timeout: 30_000 });
    await admin.waitForFunction(
      () => (window as unknown as Vx).__vx.store.getState().presence[1]?.online === true,
      null,
      { timeout: 30_000 },
    );
    // and audio flows again
    await admin.evaluate(() => {
      const v = (window as unknown as Vx).__vx;
      v.ctl.setSelection([1]);
      v.ctl.talk(true);
    });
    const after = await maxLevel(room, 4000);
    console.log('level after restart', after);
    expect(after, 'audio flows after server restart').toBeGreaterThan(0.02);
  } finally {
    server.kill('SIGTERM');
  }
});
