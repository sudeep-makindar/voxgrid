import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import type { NetworkInfo } from '@voxgrid/shared';
import { loadConfig, loadSecret } from './config.js';
import { Store } from './db.js';
import { TokenService } from './auth/tokens.js';
import { Lockout } from './auth/lockout.js';
import { Hub } from './hub.js';
import { Scheduler } from './scheduler.js';
import { buildApp } from './app.js';
import { lanIPv4s } from './net.js';
import { printBanner } from './banner.js';
import { ensureEnvAdmin, seedDefaultRooms } from './seed.js';
import type { AppContext } from './context.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = pino({
    level: config.logLevel,
    ...(config.isDev
      ? {
          transport: {
            target: 'pino-pretty',
            options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
          },
        }
      : {}),
  });

  const store = new Store(path.join(config.dataDir, 'voxgrid.db'));
  const tokens = new TokenService(loadSecret(config.dataDir));
  const hub = new Hub({ store, tokens, log, iceServers: config.iceServers });

  const certFile = path.join(config.certDir, 'cert.pem');
  const keyFile = path.join(config.certDir, 'key.pem');
  const httpsEnabled = !config.isDev && fs.existsSync(certFile) && fs.existsSync(keyFile);

  const network = (): NetworkInfo => {
    const lanIps = lanIPv4s();
    const primaryIp = config.publicHost ?? lanIps[0] ?? 'localhost';
    const httpPort = config.devWebPort ?? config.port;
    return {
      lanIps,
      primaryIp,
      httpPort,
      httpsPort: httpsEnabled ? config.httpsPort : null,
      adminUrl: httpsEnabled
        ? `https://${primaryIp}:${config.httpsPort}/admin`
        : `http://localhost:${httpPort}/admin`,
      roomUrl: `http://${primaryIp}:${httpPort}/room`,
      iceServers: config.iceServers,
    };
  };

  const ctx: AppContext = { config, store, tokens, lockout: new Lockout(), hub, log, network };
  const scheduler = new Scheduler(store, hub, log);

  const envAdmin = await ensureEnvAdmin(store);
  if (envAdmin) log.info({ username: envAdmin }, 'admin login set from ADMIN_PASSWORD');

  let seeded = null;
  if (!store.getKv('seeded') && store.listRooms().length === 0) seeded = await seedDefaultRooms(store);

  const httpApp = await buildApp(ctx, scheduler);
  await httpApp.listen({ host: config.host, port: config.port });
  hub.attach(httpApp.server);

  let httpsApp: Awaited<ReturnType<typeof buildApp>> | null = null;
  if (httpsEnabled) {
    httpsApp = await buildApp(ctx, scheduler, {
      https: { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) },
    } as never);
    await httpsApp.listen({ host: config.host, port: config.httpsPort });
    hub.attach(httpsApp.server);
  }

  scheduler.start();
  printBanner(network(), {
    https: httpsEnabled,
    dev: config.isDev,
    seeded,
    setupRequired: store.countUsers() === 0,
  });
  log.info({ http: config.port, https: httpsEnabled ? config.httpsPort : null }, 'VOXGRID server ready');

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'shutting down');
    scheduler.stop();
    hub.close();
    await Promise.allSettled([httpApp.close(), httpsApp?.close()]);
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start VOXGRID:', err);
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE')
    console.error('The port is already in use. Is another VOXGRID running? Change PORT in .env.');
  process.exit(1);
});
