/**
 * npm run cert — creates certs/cert.pem + certs/key.pem for the detected LAN IP(s).
 * Uses mkcert when installed (trusted by the browser), otherwise a self-signed certificate
 * (the browser shows a warning once; click "Advanced → Proceed").
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import selfsigned from 'selfsigned';
import { ROOT_DIR, loadConfig } from '../src/config.js';
import { lanIPv4s } from '../src/net.js';

const config = loadConfig();
const dir = config.certDir;
fs.mkdirSync(dir, { recursive: true });
const certFile = path.join(dir, 'cert.pem');
const keyFile = path.join(dir, 'key.pem');

const ips = [...new Set([...(config.publicHost ? [config.publicHost] : []), ...lanIPv4s(), '127.0.0.1'])];
const names = ['localhost', os.hostname(), ...ips];

function hasMkcert(): boolean {
  try {
    execFileSync('mkcert', ['-help'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

if (hasMkcert()) {
  console.log('mkcert found — creating a locally-trusted certificate for:', names.join(', '));
  try {
    execFileSync('mkcert', ['-install'], { stdio: 'inherit' });
  } catch {
    console.warn('mkcert -install failed (needs admin rights?) — continuing.');
  }
  execFileSync('mkcert', ['-cert-file', certFile, '-key-file', keyFile, ...names], { stdio: 'inherit' });
} else {
  console.log('mkcert not found — generating a self-signed certificate for:', names.join(', '));
  const pems = selfsigned.generate([{ name: 'commonName', value: ips[0] ?? 'localhost' }], {
    days: 825,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          ...names.filter((n) => !/^\d+\.\d+\.\d+\.\d+$/.test(n)).map((value) => ({ type: 2, value })),
          ...ips.map((ip) => ({ type: 7, ip })),
        ],
      },
    ],
  });
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
  console.log(
    'Tip: install mkcert (https://github.com/FiloSottile/mkcert) for a certificate without browser warnings.',
  );
}
console.log(`\nWrote ${path.relative(ROOT_DIR, certFile)} and ${path.relative(ROOT_DIR, keyFile)}.`);
console.log(
  `Restart with "npm start" — the admin console will be at https://${ips[0] ?? 'localhost'}:${config.httpsPort}/admin`,
);
