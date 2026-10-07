/**
 * Opus tuning via SDP: stereo, high bitrate for music, in-band FEC for Wi-Fi loss, no DTX
 * (DTX makes quiet music passages sound gated).
 */
export function tuneOpus(sdp: string, opts: { stereo?: boolean; maxBitrate?: number } = {}): string {
  const stereo = opts.stereo ?? true;
  const maxBitrate = opts.maxBitrate ?? 128000;
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i)?.[1];
  if (!pt) return sdp;
  const want: Record<string, string> = {
    stereo: stereo ? '1' : '0',
    'sprop-stereo': stereo ? '1' : '0',
    maxaveragebitrate: String(maxBitrate),
    useinbandfec: '1',
    usedtx: '0',
    maxplaybackrate: '48000',
  };
  const fmtpRe = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  const m = sdp.match(fmtpRe);
  if (m) {
    const params = new Map(
      m[1]!
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const [k, ...v] = p.split('=');
          return [k!, v.join('=')] as const;
        }),
    );
    for (const [k, v] of Object.entries(want)) params.set(k, v);
    return sdp.replace(fmtpRe, `a=fmtp:${pt} ${[...params].map(([k, v]) => `${k}=${v}`).join(';')}`);
  }
  // no fmtp line: add one after the rtpmap
  return sdp.replace(
    new RegExp(`(a=rtpmap:${pt} opus\\/48000\\/2[^\\r\\n]*)`, 'i'),
    `$1\r\na=fmtp:${pt} ${Object.entries(want)
      .map(([k, v]) => `${k}=${v}`)
      .join(';')}`,
  );
}
