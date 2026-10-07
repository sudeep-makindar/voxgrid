import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import type { Store } from './db.js';
import type { Hub } from './hub.js';
import type { Lockout } from './auth/lockout.js';
import type { TokenService, AdminClaims } from './auth/tokens.js';
import type { NetworkInfo, User } from '@voxgrid/shared';

export interface AppContext {
  config: Config;
  store: Store;
  tokens: TokenService;
  lockout: Lockout;
  hub: Hub;
  log: Logger;
  network: () => NetworkInfo;
}

export interface AuthedUser extends User {
  claims: AdminClaims;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthedUser;
  }
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export function makeGuards(ctx: AppContext) {
  async function requireAdmin(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const h = req.headers.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : undefined;
    const claims = token ? await ctx.tokens.verifyAdmin(token) : null;
    const user = claims ? ctx.store.getUser(claims.uid) : null;
    if (!claims || !user) throw new HttpError(401, 'Not signed in');
    const { passwordHash: _ph, ...u } = user;
    req.user = { ...u, claims };
  }
  async function requireOwner(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    await requireAdmin(req, reply);
    if (req.user?.role !== 'owner') throw new HttpError(403, 'Owner role required');
  }
  return { requireAdmin, requireOwner };
}

export function canAccessRoom(user: User, roomId: number): boolean {
  return user.role === 'owner' || user.allowedRoomIds === null || user.allowedRoomIds.includes(roomId);
}

export function clientIp(req: FastifyRequest): string {
  return req.ip.startsWith('::ffff:') ? req.ip.slice(7) : req.ip;
}
