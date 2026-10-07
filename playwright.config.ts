import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

const PORT = 18321;
const DATA_DIR = path.join(os.tmpdir(), `voxgrid-e2e-${Date.now()}`);

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    launchOptions: {
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    },
    permissions: ['microphone'],
  },
  webServer: {
    command: 'node server/dist/index.js',
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { ADMIN_PASSWORD: '', PORT: String(PORT), HTTPS_PORT: String(PORT + 1), DATA_DIR, NODE_ENV: 'production', LOG_LEVEL: 'warn' },
  },
});
