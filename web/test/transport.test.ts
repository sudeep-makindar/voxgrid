import { describe, expect, it } from 'vitest';
import { tuneOpus } from '../src/transport/sdp';
import { ClockSync } from '../src/lib/clock';

const SDP = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2',
  '',
].join('\r\n');

describe('tuneOpus', () => {
  it('enables stereo, high bitrate, FEC and disables DTX on the opus payload', () => {
    const out = tuneOpus(SDP);
    const fmtp = out.split('\r\n').find((l) => l.startsWith('a=fmtp:111'))!;
    expect(fmtp).toContain('minptime=10');
    expect(fmtp).toContain('stereo=1');
    expect(fmtp).toContain('sprop-stereo=1');
    expect(fmtp).toContain('maxaveragebitrate=128000');
    expect(fmtp).toContain('useinbandfec=1');
    expect(fmtp).toContain('usedtx=0');
  });
  it('adds an fmtp line when missing and ignores SDP without opus', () => {
    const noFmtp = SDP.replace('a=fmtp:111 minptime=10;useinbandfec=1\r\n', '');
    expect(tuneOpus(noFmtp)).toMatch(/a=rtpmap:111 opus\/48000\/2\r\na=fmtp:111 stereo=1/);
    expect(tuneOpus('v=0\r\n')).toBe('v=0\r\n');
  });
});

describe('ClockSync', () => {
  it('estimates offset from the lowest-RTT samples', () => {
    const c = new ClockSync();
    // remote clock is +500 ms; symmetric 10 ms one-way delay
    c.add(1000, 1510, 1510, 1020);
    // a queued sample with asymmetric delay should be ignored by best-of selection
    c.add(2000, 2700, 2700, 2300);
    c.add(3000, 3505, 3505, 3010);
    expect(c.offset).toBeCloseTo(500, 0);
    expect(c.rtt).toBe(10);
  });
});
