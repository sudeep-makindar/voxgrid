import { generateReadablePassword, hashPassword } from './auth/passwords.js';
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
