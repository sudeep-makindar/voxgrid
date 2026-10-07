import qrcode from 'qrcode-terminal';
import type { NetworkInfo } from '@voxgrid/shared';
import type { SeededRoom } from './seed.js';

const c = {
  cyan: (s: string) => `\x1b[96m${s}\x1b[0m`,
  magenta: (s: string) => `\x1b[95m${s}\x1b[0m`,
  amber: (s: string) => `\x1b[93m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  green: (s: string) => `\x1b[92m${s}\x1b[0m`,
};

const LOGO = [
  '██╗   ██╗ ██████╗ ██╗  ██╗ ██████╗ ██████╗ ██╗██████╗ ',
  '██║   ██║██╔═══██╗╚██╗██╔╝██╔════╝ ██╔══██╗██║██╔══██╗',
  '██║   ██║██║   ██║ ╚███╔╝ ██║  ███╗██████╔╝██║██║  ██║',
  '╚██╗ ██╔╝██║   ██║ ██╔██╗ ██║   ██║██╔══██╗██║██║  ██║',
  ' ╚████╔╝ ╚██████╔╝██╔╝ ██╗╚██████╔╝██║  ██║██║██████╔╝',
  '  ╚═══╝   ╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝╚═════╝ ',
];

export function printBanner(
  net: NetworkInfo,
  opts: { https: boolean; dev: boolean; seeded: SeededRoom[] | null; setupRequired: boolean },
): void {
  const line = c.dim('─'.repeat(64));
  const out: string[] = [''];
  LOGO.forEach((l, i) => out.push('  ' + (i % 2 ? c.magenta(l) : c.cyan(l))));
  out.push('  ' + c.dim('live multi-room PA · music broadcast · LAN'), '', line);
  out.push(`  ${c.bold('ADMIN CONSOLE')}   ${c.cyan(net.adminUrl)}`);
  if (net.adminUrl.includes('localhost'))
    out.push(`  ${c.dim('(open it on THIS laptop — localhost counts as a secure context for the mic)')}`);
  if (!opts.https)
    out.push(
      `  ${c.dim('For admin from another device run')} ${c.amber('npm run cert')} ${c.dim('and restart (HTTPS).')}`,
    );
  out.push(`  ${c.bold('ROOM RECEIVERS')}  ${c.magenta(net.roomUrl)}`);
  out.push(`  ${c.bold('SELF-TEST')}       ${net.roomUrl.replace(/\/room$/, '/diagnostics')}`);
  if (net.lanIps.length > 1) out.push(`  ${c.dim('other interfaces: ' + net.lanIps.slice(1).join(', '))}`);
  out.push(line);
  if (opts.setupRequired)
    out.push(`  ${c.amber('▲ FIRST LAUNCH:')} open the admin console to set the admin password.`, line);
  if (opts.seeded?.length) {
    out.push(`  ${c.amber('▲ SEEDED ROOM PASSWORDS — shown only once, write them down:')}`);
    for (const r of opts.seeded)
      out.push(
        `    ${c.bold(r.name.padEnd(12))} ${c.green(r.password)}   ${c.dim(net.roomUrl + '/' + r.slug)}`,
      );
    out.push(`  ${c.dim('You can rotate passwords or create QR magic links from the admin console.')}`, line);
  }
  console.log(out.join('\n'));
  console.log(`  ${c.bold('Scan to open the room join page:')}`);
  qrcode.generate(net.roomUrl, { small: true }, (q) =>
    console.log(
      q
        .split('\n')
        .map((l) => '    ' + l)
        .join('\n'),
    ),
  );
  console.log(line + '\n');
}
