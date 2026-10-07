import { generateReadablePassword, hashPassword, verifyPassword } from './auth/passwords.js';
import type { Store } from './db.js';

export interface SeededRoom {
  name: string;
  slug: string;
  password: string;
}

/** Creates Room 1..4 with fresh readable passwords. Returns the plaintext passwords (shown once). */
export async function seedDefaultRooms(store: Store, count = 4): Promise<SeededRoom[]> {
  const out: SeededRoom[] = [];
  for (let i = 1; i <= count; i++) {
    const password = generateReadablePassword();
    const room = store.createRoom({ name: `Room ${i}`, passwordHash: await hashPassword(password) });
    out.push({ name: room.name, slug: room.slug, password });
  }
  store.setKv('seeded', true);
  return out;
}

/**
 * Optional fixed admin login from the environment (ADMIN_USERNAME / ADMIN_PASSWORD).
 * Creates the owner account if missing, or resets its password when the env value changed.
 * Returns the username when applied.
 */
export async function ensureEnvAdmin(store: Store, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const password = env.ADMIN_PASSWORD;
  if (!password) return null;
  if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters');
  const username = (env.ADMIN_USERNAME || 'admin').trim();
  const existing = store.getUserByName(username);
  if (!existing) {
    store.createUser(username, await hashPassword(password), 'owner', null);
    store.audit('env', 'user.create', username, { source: 'ADMIN_PASSWORD' });
  } else if (!(await verifyPassword(existing.passwordHash, password))) {
    store.updateUser(existing.id, { passwordHash: await hashPassword(password), role: 'owner', allowedRoomIds: null });
    store.revokeUserRefreshTokens(existing.id);
    store.audit('env', 'user.password_changed', username, { source: 'ADMIN_PASSWORD' });
  }
  return username;
}
