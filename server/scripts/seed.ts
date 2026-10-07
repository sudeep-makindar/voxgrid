/** npm run seed — resets rooms/groups/scenes to the default four rooms and prints their passwords once. */
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/db.js';
import { seedDefaultRooms } from '../src/seed.js';

const config = loadConfig();
const store = new Store(path.join(config.dataDir, 'voxgrid.db'));
store.resetRooms();
const rooms = await seedDefaultRooms(store);
store.audit('cli', 'rooms.seeded', null, { count: rooms.length });
store.close();

console.log('\n\x1b[96mVOXGRID\x1b[0m rooms reset. Passwords (shown only once):\n');
for (const r of rooms)
  console.log(`  ${r.name.padEnd(10)}  \x1b[92m${r.password}\x1b[0m   (/room/${r.slug})`);
console.log('\nIf the server is running, restart it so connected rooms reload.\n');
