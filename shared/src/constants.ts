export const APP_NAME = 'VOXGRID';
export const APP_VERSION = '1.0.0';

/** Neon palette used to color-tag rooms and groups. */
export const ROOM_COLORS = [
  '#22e5ff',
  '#ff2bd6',
  '#8b5cf6',
  '#ffb020',
  '#2bff88',
  '#ff4d6d',
  '#4d7cff',
  '#f5f749',
  '#00ffc6',
  '#ff7a1a',
  '#c084fc',
  '#38bdf8',
] as const;

export const WS_PATH = '/ws';
/** WebRTC must be `connected` within this window, otherwise the link falls back to WS audio. */
export const WEBRTC_CONNECT_TIMEOUT_MS = 6000;
export const ACCESS_TOKEN_TTL_S = 15 * 60;
export const REFRESH_TOKEN_TTL_S = 30 * 24 * 3600;
export const ROOM_TOKEN_TTL_S = 180 * 24 * 3600;
export const STATS_INTERVAL_MS = 1000;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'room'
  );
}

export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (g: number): number => (g <= 0 ? -Infinity : 20 * Math.log10(g));
