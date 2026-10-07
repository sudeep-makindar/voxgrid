import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { Store } from '../src/db.js';
import { Scheduler, formatLeft } from '../src/scheduler.js';
import type { Hub } from '../src/hub.js';

function fakeHub() {
  return {
    sendRoomCommand: vi.fn(() => 1),
    broadcastSchedule: vi.fn(),
    notifyChanged: vi.fn(),
  } as unknown as Hub & { sendRoomCommand: ReturnType<typeof vi.fn> };
}

describe('scheduler', () => {
  it('formats time left', () => {
    expect(formatLeft(60)).toBe('1 hour');
    expect(formatLeft(120)).toBe('2 hours');
    expect(formatLeft(90)).toBe('1 hour and 30 minutes');
    expect(formatLeft(1)).toBe('1 minute');
    expect(formatLeft(30)).toBe('30 minutes');
  });

  it('fires due items once, skips stale ones, and re-arms daily items', () => {
    let now = 1_000_000;
    const store = new Store(':memory:');
    store.createRoom({ name: 'A', passwordHash: null });
    const hub = fakeHub();
    const s = new Scheduler(store, hub, pino({ level: 'silent' }), () => now);
    const once = store.createScheduleItem({
      label: 'once',
      at: now + 1000,
      roomIds: [],
      action: { kind: 'tts', text: 'hi' },
      chime: true,
      repeatDaily: false,
      enabled: true,
    });
    const daily = store.createScheduleItem({
      label: 'daily',
      at: now + 1000,
      roomIds: [],
      action: { kind: 'sound', source: 'builtin:ding' },
      chime: false,
      repeatDaily: true,
      enabled: true,
    });
    store.createScheduleItem({
      label: 'stale',
      at: now - 10 * 60_000,
      roomIds: [],
      action: { kind: 'tts', text: 'old' },
      chime: false,
      repeatDaily: false,
      enabled: true,
    });

    s.tick();
    expect(hub.sendRoomCommand).not.toHaveBeenCalled(); // stale skipped, others not due

    now += 1500;
    s.tick();
    expect(hub.sendRoomCommand).toHaveBeenCalledTimes(2);
    const cmds = hub.sendRoomCommand.mock.calls.map((c) => (c as unknown[])[1] as { k: string });
    expect(cmds.map((c) => c.k).sort()).toEqual(['sound', 'tts']);

    s.tick();
    expect(hub.sendRoomCommand).toHaveBeenCalledTimes(2); // not again
    expect(store.getScheduleItem(once.id)!.enabled).toBe(false);
    expect(store.getScheduleItem(daily.id)!.at).toBe(daily.at + 24 * 3600_000);
    expect(store.listAudit().some((a) => a.action === 'schedule.missed')).toBe(true);
    store.close();
  });

  it('announces countdown marks as they are crossed', () => {
    let now = 0;
    const store = new Store(':memory:');
    store.createRoom({ name: 'A', passwordHash: null });
    const hub = fakeHub();
    const s = new Scheduler(store, hub, pino({ level: 'silent' }), () => now);
    store.setCountdown({
      ...store.getCountdown(),
      endsAt: 61 * 60_000,
      announceAt: [60, 30],
      announce: true,
      firedMarks: [],
    });
    s.tick(); // 61 min left
    expect(hub.sendRoomCommand).not.toHaveBeenCalled();
    now = 60_000 + 500; // 60 min left → fires "1 hour"
    s.tick();
    expect(hub.sendRoomCommand).toHaveBeenCalledTimes(1);
    expect(((hub.sendRoomCommand.mock.calls[0] as unknown[])[1] as { text: string }).text).toContain(
      '1 hour',
    );
    s.tick();
    expect(hub.sendRoomCommand).toHaveBeenCalledTimes(1);
    now = 61 * 60_000 + 1000; // ended
    s.tick();
    expect(hub.sendRoomCommand).toHaveBeenCalledTimes(2); // 30-min mark skipped silently (passed), end announced
    expect(((hub.sendRoomCommand.mock.calls[1] as unknown[])[1] as { text: string }).text).toContain(
      'Time is up',
    );
    store.close();
  });
});
