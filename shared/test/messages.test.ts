import { describe, expect, it } from 'vitest';
import {
  ClientMessageSchema,
  FRAME_HEADER_BYTES,
  parseClientMessage,
  parseServerMessage,
  readFrameHeader,
  writeFrameHeader,
  slugify,
} from '../src/index.js';

describe('signaling schema validation', () => {
  it('accepts well-formed messages', () => {
    expect(parseClientMessage(JSON.stringify({ t: 'time.ping', id: 1, t0: 123.4 }))).toEqual({
      t: 'time.ping',
      id: 1,
      t0: 123.4,
    });
    expect(
      parseClientMessage(
        JSON.stringify({
          t: 'signal.toRoom',
          roomId: 2,
          payload: { kind: 'offer', sdp: 'v=0', linkId: 'abc' },
        }),
      ),
    ).not.toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          t: 'signal.toConsole',
          consoleId: 'c1',
          payload: { kind: 'ice', linkId: 'x', candidate: null },
        }),
      ),
    ).not.toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({ t: 'room.cmd', roomIds: [1, 2], cmd: { k: 'volume', value: 0.5 } }),
      ),
    ).not.toBeNull();
  });

  it('rejects malformed, unknown and out-of-range messages', () => {
    expect(parseClientMessage('not json')).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'nope' }))).toBeNull();
    expect(
      parseClientMessage(JSON.stringify({ t: 'room.cmd', roomIds: [1], cmd: { k: 'volume', value: 7 } })),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({ t: 'signal.toRoom', roomId: 'x', payload: { kind: 'offer', sdp: '', linkId: '' } }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          t: 'signal.toRoom',
          roomId: 1,
          payload: { kind: 'offer', sdp: 'x'.repeat(30000), linkId: 'a' },
        }),
      ),
    ).toBeNull();
    expect(ClientMessageSchema.safeParse({ t: 'auth.admin' }).success).toBe(false);
    expect(parseServerMessage(JSON.stringify({ t: 'kicked' }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ t: 'kicked', reason: 'x' }))).toEqual({
      t: 'kicked',
      reason: 'x',
    });
  });

  it('binary frame header round-trips', () => {
    const buf = new ArrayBuffer(FRAME_HEADER_BYTES + 4);
    writeFrameHeader(new DataView(buf), {
      codec: 1,
      channels: 2,
      slot: 7,
      roomId: 123456,
      seq: 42,
      timestamp: 9876.5,
    });
    expect(readFrameHeader(new DataView(buf))).toEqual({
      codec: 1,
      channels: 2,
      slot: 7,
      roomId: 123456,
      seq: 42,
      timestamp: 9876.5,
    });
    expect(readFrameHeader(new DataView(new ArrayBuffer(4)))).toBeNull();
  });

  it('slugify', () => {
    expect(slugify('  Floor 2 — Judges Room! ')).toBe('floor-2-judges-room');
    expect(slugify('???')).toBe('room');
  });
});
