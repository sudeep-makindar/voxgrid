import pino from 'pino';
import { Store } from '../src/db.js';
import { TokenService } from '../src/auth/tokens.js';
import { Lockout } from '../src/auth/lockout.js';
import { Hub } from '../src/hub.js';
import { Scheduler } from '../src/scheduler.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { AppContext } from '../src/context.js';

export async function makeTestApp() {
  const log = pino({ level: 'silent' });
  const store = new Store(':memory:');
  const tokens = new TokenService(new TextEncoder().encode('test-secret-test-secret-test-secret'));
  const hub = new Hub({ store, tokens, log, iceServers: [] });
  const config = loadConfig({
    dataDir: `${process.env.TMPDIR ?? '/tmp'}/voxgrid-test-${process.pid}`,
    webDist: '/nonexistent',
  });
  const ctx: AppContext = {
    config,
    store,
    tokens,
    lockout: new Lockout(),
    hub,
    log,
    network: () => ({
      lanIps: ['10.0.0.2'],
      primaryIp: '10.0.0.2',
      httpPort: 8080,
      httpsPort: null,
      adminUrl: 'http://localhost:8080/admin',
      roomUrl: 'http://10.0.0.2:8080/room',
      iceServers: [],
    }),
  };
  const scheduler = new Scheduler(store, hub, log);
  const app = await buildApp(ctx, scheduler, { loggerInstance: log } as never);
  return {
    app,
    ctx,
    store,
    hub,
    tokens,
    scheduler,
    close: async () => {
      await app.close();
      hub.close();
      store.close();
    },
  };
}

export async function setupOwner(app: Awaited<ReturnType<typeof makeTestApp>>['app']) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { username: 'owner', password: 'correct-horse' },
  });
  const body = res.json() as { accessToken: string; refreshToken: string };
  return { ...body, auth: { authorization: `Bearer ${body.accessToken}` } };
}
