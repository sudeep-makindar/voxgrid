import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * Smoke test: one admin console + two simulated room laptops (fake audio devices).
 * Verifies per-room routing (test tone reaches only its room), mic broadcast, mute,
 * and the WebSocket fallback when WebRTC is unavailable on a receiver.
 */

const OWNER = { username: 'owner', password: 'e2e-owner-pass' };

async function api(page: Page, path: string, body?: unknown, token?: string) {
  const res = await page.request.fetch(path, {
    method: body ? 'POST' : 'GET',
    data: body,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  expect(res.ok(), `${path} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return res.json();
}

/** max RMS seen by the room's analyser over a window */
async function roomLevel(page: Page, ms = 2500): Promise<number> {
  return page.evaluate(async (ms) => {
    const r = (window as unknown as { __vxReceiver: { getAnalyser(): AnalyserNode | null } }).__vxReceiver;
    const a = r.getAnalyser();
    if (!a) return -1;
    const buf = new Float32Array(a.fftSize);
    let max = 0;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (const v of buf) s += v * v;
      max = Math.max(max, Math.sqrt(s / buf.length));
      await new Promise((res) => setTimeout(res, 30));
    }
    return max;
  }, ms);
}

async function openRoom(browser: Browser, slug: string, password: string, opts: { noWebRTC?: boolean } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  if (opts.noWebRTC)
    await page.addInitScript(() => {
      // simulate a receiver whose WebRTC cannot work (e.g. UDP blocked)
      (window as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = function () {
        throw new Error('WebRTC disabled for test');
      };
    });
  await page.goto(`/room/${slug}`);
  await page.getByPlaceholder('e.g. ember-falcon-4821').fill(password);
  await page.getByRole('button', { name: 'Join room' }).click();
  // autoplay is allowed in the test browser, so the kiosk opens without the tap screen
  await expect(page.getByText(/standby|live|waiting/i).first()).toBeVisible({ timeout: 15_000 });
  return page;
}

type VxWindow = {
  __vx: {
    ctl: {
      selectNone(): void;
      setSelection(ids: number[]): void;
      testTone(id: number): boolean;
      talk(on: boolean): void;
      patchRoom(id: number, p: object): Promise<void>;
      updateSettings(p: object): Promise<void>;
    };
    store: {
      getState(): {
        linkStates: Record<number, string>;
        presence: Record<number, { online: boolean }>;
        micState: string;
      };
    };
  };
};

test('admin broadcasts to two rooms with per-room routing, mute and WS fallback', async ({
  browser,
  page,
}) => {
  // ── setup via API ──
  const auth = await api(page, '/api/setup', OWNER);
  const token = auth.accessToken as string;
  const rooms = (await api(page, '/api/rooms', undefined, token)) as Array<{ id: number; slug: string }>;
  const [r1, r2, r3] = rooms;
  for (const r of [r1!, r2!, r3!])
    await api(page, `/api/rooms/${r.id}/password`, { mode: 'custom', password: `pass-${r.slug}` }, token);

  // ── admin console ──
  await page.goto('/admin');
  await page.getByLabel('Username').fill(OWNER.username);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /ENGAGE/ }).click();
  await expect(page.getByText('mission control').first()).toBeVisible();
  await page.waitForFunction(
    () => (window as unknown as VxWindow).__vx.store.getState().micState === 'ready',
    null,
    { timeout: 15_000 },
  );
  await page.evaluate(() => (window as unknown as VxWindow).__vx.ctl.updateSettings({ preChime: false }));

  // ── two receivers ──
  const room1 = await openRoom(browser, r1!.slug, `pass-${r1!.slug}`);
  const room2 = await openRoom(browser, r2!.slug, `pass-${r2!.slug}`);

  await page.waitForFunction(
    ([a, b]) => {
      const s = (window as unknown as VxWindow).__vx.store.getState();
      return s.linkStates[a!] === 'connected' && s.linkStates[b!] === 'connected';
    },
    [r1!.id, r2!.id],
    { timeout: 20_000 },
  );

  // baseline: nothing selected → silence
  expect(await roomLevel(room1, 1000)).toBeLessThan(0.01);

  // ── per-room routing: test tone into room 1 only ──
  await page.evaluate((id) => (window as unknown as VxWindow).__vx.ctl.testTone(id), r1!.id);
  const t1 = await roomLevel(room1);
  const t2 = await roomLevel(room2, 1500);
  await page.evaluate((id) => (window as unknown as VxWindow).__vx.ctl.testTone(id), r1!.id);
  console.log('levels', { t1, t2 });
  expect(t1, 'room 1 hears its test tone').toBeGreaterThan(0.05);
  expect(t2, 'room 2 stays silent').toBeLessThan(0.01);

  // ── mic broadcast to both rooms (fake mic = periodic beeps) ──
  await page.evaluate(
    ([a, b]) => (window as unknown as VxWindow).__vx.ctl.setSelection([a!, b!]),
    [r1!.id, r2!.id],
  );
  await page.keyboard.down('Space');
  await expect(page.getByText('ON AIR').first()).toBeVisible();
  const [m1, m2] = await Promise.all([roomLevel(room1, 3000), roomLevel(room2, 3000)]);
  console.log('mic', { m1, m2 });
  expect(m1, 'room 1 hears the mic').toBeGreaterThan(0.02);
  expect(m2, 'room 2 hears the mic').toBeGreaterThan(0.02);

  // ── mute room 2 while talking ──
  await page.evaluate(
    (id) => (window as unknown as VxWindow).__vx.ctl.patchRoom(id, { muted: true }),
    r2!.id,
  );
  await page.waitForTimeout(300);
  const [u1, u2] = await Promise.all([roomLevel(room1, 3000), roomLevel(room2, 3000)]);
  console.log('mute', { u1, u2 });
  expect(u1).toBeGreaterThan(0.02);
  expect(u2, 'muted room is silent').toBeLessThan(0.01);
  await page.keyboard.up('Space');
  await page.evaluate(
    (id) => (window as unknown as VxWindow).__vx.ctl.patchRoom(id, { muted: false }),
    r2!.id,
  );

  // ── WebSocket fallback: a receiver without WebRTC still gets audio ──
  const room3 = await openRoom(browser, r3!.slug, `pass-${r3!.slug}`, { noWebRTC: true });
  await page.waitForFunction(
    (id) => (window as unknown as VxWindow).__vx.store.getState().linkStates[id] === 'fallback',
    r3!.id,
    { timeout: 20_000 },
  );
  await page.evaluate((id) => (window as unknown as VxWindow).__vx.ctl.testTone(id), r3!.id);
  const f3 = await roomLevel(room3, 3000);
  await page.evaluate((id) => (window as unknown as VxWindow).__vx.ctl.testTone(id), r3!.id);
  console.log('fallback', { f3 });
  expect(f3, 'fallback room hears the tone over WebSocket').toBeGreaterThan(0.03);
  await expect(room3.getByText(/WS-(OPUS|PCM)/).first()).toBeVisible({ timeout: 5000 });

  // ── password rotation kicks the room back to login ──
  await api(page, `/api/rooms/${r2!.id}/password`, { mode: 'generate' }, token);
  await expect(room2.getByRole('button', { name: 'Join room' })).toBeVisible({ timeout: 10_000 });
});
