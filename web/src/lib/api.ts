import type { AuthResponse, User } from '@voxgrid/shared';
import { storage } from './storage';

const SESSION_KEY = 'voxgrid.admin.session';

export interface AdminSession {
  accessToken: string;
  refreshToken: string;
  user: User;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Listener = (s: AdminSession | null) => void;
const listeners = new Set<Listener>();
let session: AdminSession | null = storage.get<AdminSession | null>(SESSION_KEY, null);

export const adminSession = {
  get: () => session,
  set(s: AdminSession | null) {
    session = s;
    if (s) storage.set(SESSION_KEY, s);
    else storage.remove(SESSION_KEY);
    listeners.forEach((l) => l(s));
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

let refreshing: Promise<boolean> | null = null;

/** Single-flight refresh: concurrent 401s share one refresh request. */
export function refreshSession(): Promise<boolean> {
  if (!session) return Promise.resolve(false);
  refreshing ??= (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: session!.refreshToken }),
      });
      if (res.status === 401) {
        adminSession.set(null);
        return false;
      }
      if (!res.ok) return false; // server hiccup: keep session, try later
      adminSession.set((await res.json()) as AuthResponse);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function parseError(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: string; message?: string };
    return j.error ?? j.message ?? res.statusText;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}

export interface RequestOpts {
  method?: string;
  body?: unknown;
  /** raw body (file upload) */
  raw?: Blob | ArrayBuffer;
  contentType?: string;
  auth?: 'admin' | 'none' | { bearer: string };
  signal?: AbortSignal;
}

export async function api<T>(path: string, opts: RequestOpts = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  const auth = opts.auth ?? 'admin';
  if (auth === 'admin' && session) headers.authorization = `Bearer ${session.accessToken}`;
  else if (typeof auth === 'object') headers.authorization = `Bearer ${auth.bearer}`;
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) {
    body = opts.raw;
    headers['content-type'] = opts.contentType ?? 'application/octet-stream';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (body ? 'POST' : 'GET'),
      headers,
      body,
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'Server unreachable — check the network connection');
  }
  if (res.status === 401 && auth === 'admin' && !retried && session) {
    if (await refreshSession()) return api<T>(path, opts, true);
  }
  if (!res.ok) throw new ApiError(res.status, await parseError(res));
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('application/json') ? await res.json() : await res.blob()) as T;
}

/** Access token for the WebSocket, refreshed if it's about to expire. */
export async function freshAccessToken(): Promise<string | null> {
  if (!session) return null;
  try {
    const payload = JSON.parse(
      atob(session.accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')),
    ) as { exp: number };
    if (payload.exp * 1000 - Date.now() < 60_000) await refreshSession();
  } catch {
    await refreshSession();
  }
  return session?.accessToken ?? null;
}
