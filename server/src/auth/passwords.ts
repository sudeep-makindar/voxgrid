import crypto from 'node:crypto';
import argon2 from 'argon2';

const ARGON_OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (pw: string): Promise<string> => argon2.hash(pw, ARGON_OPTS);

export async function verifyPassword(hash: string | null, pw: string): Promise<boolean> {
  if (!hash) return false;
  try {
    return await argon2.verify(hash, pw);
  } catch {
    return false;
  }
}

/** A dummy hash so failed lookups take as long as real verifications (no user enumeration by timing). */
let dummy: string | null = null;
export async function burnVerify(pw: string): Promise<void> {
  dummy ??= await hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(dummy, pw);
}

// Readable, easy-to-dictate words (no homophones-heavy or offensive words).
const ADJ = [
  'amber',
  'arctic',
  'astral',
  'atomic',
  'azure',
  'blazing',
  'bold',
  'brave',
  'bright',
  'cobalt',
  'cosmic',
  'crimson',
  'crystal',
  'cyber',
  'dawn',
  'delta',
  'electric',
  'ember',
  'emerald',
  'epic',
  'fast',
  'fierce',
  'frozen',
  'galactic',
  'giant',
  'golden',
  'granite',
  'hidden',
  'hyper',
  'indigo',
  'iron',
  'jade',
  'jolly',
  'kinetic',
  'lucky',
  'lunar',
  'magnetic',
  'mighty',
  'neon',
  'nimble',
  'noble',
  'nova',
  'ocean',
  'orbit',
  'pixel',
  'plasma',
  'polar',
  'prism',
  'quantum',
  'quick',
  'radiant',
  'rapid',
  'royal',
  'ruby',
  'rustic',
  'sapphire',
  'shadow',
  'silent',
  'silver',
  'solar',
  'sonic',
  'stellar',
  'storm',
  'swift',
  'tidal',
  'titan',
  'turbo',
  'ultra',
  'velvet',
  'vivid',
  'wild',
  'zen',
];
const NOUN = [
  'anchor',
  'arrow',
  'badger',
  'beacon',
  'bison',
  'canyon',
  'comet',
  'condor',
  'coral',
  'cougar',
  'crane',
  'dragon',
  'eagle',
  'falcon',
  'ferret',
  'forest',
  'fox',
  'galaxy',
  'gecko',
  'glacier',
  'harbor',
  'hawk',
  'heron',
  'jaguar',
  'kestrel',
  'koala',
  'lantern',
  'lemur',
  'lion',
  'lynx',
  'meadow',
  'meteor',
  'mustang',
  'nebula',
  'otter',
  'owl',
  'panda',
  'panther',
  'parrot',
  'pebble',
  'pine',
  'planet',
  'puma',
  'quasar',
  'raven',
  'reef',
  'river',
  'rocket',
  'saturn',
  'shark',
  'signal',
  'sparrow',
  'summit',
  'tiger',
  'tundra',
  'turtle',
  'valley',
  'vector',
  'voyager',
  'walrus',
  'willow',
  'wolf',
  'yak',
  'zebra',
];

/** e.g. ember-falcon-4821 (~ 72*64*9000 ≈ 41M combinations; fine with lockout + rate limiting). */
export function generateReadablePassword(): string {
  const a = ADJ[crypto.randomInt(ADJ.length)]!;
  const n = NOUN[crypto.randomInt(NOUN.length)]!;
  const d = crypto.randomInt(1000, 10000);
  return `${a}-${n}-${d}`;
}

/** URL-safe opaque token + its sha256 (we only ever store the hash). */
export function randomToken(bytes = 24): { token: string; hash: string } {
  const token = crypto.randomBytes(bytes).toString('base64url');
  return { token, hash: sha256(token) };
}

export const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
