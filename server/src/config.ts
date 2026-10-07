import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
/** repo root: works from server/src (tsx) and server/dist (built) */
export const ROOT_DIR = path.resolve(here, '..', '..');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

function num(v: string | undefined, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== '' ? n : d;
}

function parseIce(): unknown[] {
  const raw = process.env.ICE_SERVERS;
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    console.warn('ICE_SERVERS is not valid JSON, ignoring');
    return [];
  }
}

export interface Config {
  host: string;
  port: number;
  httpsPort: number;
  publicHost: string | undefined;
  dataDir: string;
  certDir: string;
  webDist: string;
  iceServers: unknown[];
  logLevel: string;
  isDev: boolean;
  /** dev: the Vite dev server port (rooms/admin URLs point there) */
  devWebPort: number | null;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = path.resolve(ROOT_DIR, process.env.DATA_DIR ?? 'data');
  const isDev =
    process.env.NODE_ENV !== 'production' && !process.argv[1]?.includes(`${path.sep}dist${path.sep}`);
  return {
    host: process.env.HOST ?? '0.0.0.0',
    port: num(process.env.PORT, 8080),
    httpsPort: num(process.env.HTTPS_PORT, 8443),
    publicHost: process.env.PUBLIC_HOST || undefined,
    dataDir,
    certDir: path.join(ROOT_DIR, 'certs'),
    webDist: path.join(ROOT_DIR, 'web', 'dist'),
    iceServers: parseIce(),
    logLevel: process.env.LOG_LEVEL ?? 'info',
    isDev,
    devWebPort: isDev ? num(process.env.WEB_DEV_PORT, 5173) : null,
    ...overrides,
  };
}

/** JWT secret: env, else a random key persisted in the data dir. */
export function loadSecret(dataDir: string): Uint8Array {
  if (process.env.JWT_SECRET) return new TextEncoder().encode(process.env.JWT_SECRET);
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return new TextEncoder().encode(fs.readFileSync(file, 'utf8').trim());
}
