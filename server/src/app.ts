import fs from 'node:fs';
import path from 'node:path';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { APP_VERSION } from '@voxgrid/shared';
import { HttpError, type AppContext } from './context.js';
import { authRoutes } from './routes/auth.js';
import { roomRoutes } from './routes/rooms.js';
import { dataRoutes } from './routes/data.js';
import type { Scheduler } from './scheduler.js';

export async function buildApp(
  ctx: AppContext,
  scheduler: Scheduler,
  opts: FastifyServerOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.log,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: false,
    bodyLimit: 1024 * 1024,
    ...opts,
  });

  await app.register(helmet, {
    // Room pages must work over plain HTTP on the LAN: no HSTS, no upgrade-insecure-requests.
    hsts: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'blob:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:', 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:', 'blob:', 'data:'],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
      },
    },
  });

  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    allowList: ['127.0.0.1', '::1'],
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      const msg = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      return reply.status(400).send({ error: msg });
    }
    if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: (err as Error).message });
    req.log.error({ err }, 'request failed');
    return reply.status(500).send({ error: 'Internal error' });
  });

  app.get('/healthz', async () => ({
    ok: true,
    version: APP_VERSION,
    uptimeS: Math.round(process.uptime()),
    roomsOnline: ctx.hub.onlineRoomIds().length,
    consoles: ctx.hub.consoleList().length,
    time: Date.now(),
  }));

  app.get('/api/network', async () => ctx.network());

  await authRoutes(app, ctx);
  await roomRoutes(app, ctx);
  await dataRoutes(app, ctx, scheduler);

  // ───────────── static frontend (production) ─────────────
  const indexHtml = path.join(ctx.config.webDist, 'index.html');
  if (fs.existsSync(indexHtml)) {
    await app.register(fastifyStatic, {
      root: ctx.config.webDist,
      wildcard: false,
      setHeaders(res, file) {
        if (file.includes(`${path.sep}assets${path.sep}`))
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || req.url.startsWith('/api/'))
        return reply.status(404).send({ error: 'Not found' });
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/html')
        .send(
          ctx.config.isDev
            ? `<p style="font-family:sans-serif">VOXGRID API is running. In development open the Vite dev server on port ${ctx.config.devWebPort}.</p>`
            : '<p style="font-family:sans-serif">Frontend not built. Run <code>npm run build</code>.</p>',
        ),
    );
  }

  return app;
}
