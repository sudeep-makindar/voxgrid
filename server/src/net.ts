import os from 'node:os';

const VIRTUAL =
  /(vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|br-|veth|utun|awdl|llw|tailscale|zerotier|loopback|bluetooth)/i;

/** Private LAN IPv4 addresses, best candidate first (physical Wi-Fi/Ethernet over virtual adapters). */
export function lanIPv4s(): string[] {
  const out: Array<{ ip: string; score: number }> = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      let score = 0;
      if (/^192\.168\./.test(a.address)) score += 3;
      else if (/^10\./.test(a.address)) score += 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 1;
      else if (/^169\.254\./.test(a.address)) score -= 5; // link-local: no DHCP
      if (VIRTUAL.test(name)) score -= 4;
      if (/^(en|eth|wlan|wi-?fi|ethernet|wl)/i.test(name)) score += 1;
      out.push({ ip: a.address, score });
    }
  }
  return out.sort((x, y) => y.score - x.score).map((x) => x.ip);
}

/** Normalizes `::ffff:192.168.1.5` → `192.168.1.5`. */
export function normalizeIp(ip: string | undefined | null): string | null {
  if (!ip) return null;
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
