import crypto from 'node:crypto';
import type { Logger } from 'pino';
import type { ScheduleAction, ScheduleItem } from '@voxgrid/shared';
import type { Store } from './db.js';
import type { Hub } from './hub.js';

const DAY = 24 * 3600_000;
/** Items more than this late (server was down) are skipped instead of firing unexpectedly. */
const MAX_LATE_MS = 5 * 60_000;

export function formatLeft(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} ${h === 1 ? 'hour' : 'hours'}`;
  }
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h} ${h === 1 ? 'hour' : 'hours'} and ${m} ${m === 1 ? 'minute' : 'minutes'}`;
  }
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/**
 * Server-side scheduler: scheduled TTS / sound announcements and countdown call-outs are executed by
 * telling the room laptops to play them locally, so they fire even when no admin console is open.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly hub: Hub,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  tick(): void {
    try {
      this.tickSchedule();
      this.tickCountdown();
    } catch (err) {
      this.log.error({ err }, 'scheduler tick failed');
    }
  }

  private tickSchedule(): void {
    const t = this.now();
    for (const item of this.store.listSchedule()) {
      if (!item.enabled || item.at > t) continue;
      if (item.lastFiredAt !== null && item.lastFiredAt >= item.at) continue;
      const late = t - item.at > MAX_LATE_MS;
      if (!late) this.fire(item, 'scheduler');
      else
        this.store.audit('scheduler', 'schedule.missed', item.label, { at: new Date(item.at).toISOString() });
      if (item.repeatDaily) {
        let next = item.at;
        while (next <= t) next += DAY;
        this.store.updateScheduleItem(item.id, { at: next, lastFiredAt: t });
      } else {
        this.store.updateScheduleItem(item.id, { lastFiredAt: t, enabled: false });
      }
      this.hub.notifyChanged('schedule');
    }
  }

  private tickCountdown(): void {
    const c = this.store.getCountdown();
    if (!c.endsAt || !c.announce) return;
    const leftMs = c.endsAt - this.now();
    const fired = new Set(c.firedMarks);
    let changed = false;
    for (const mark of [...c.announceAt].sort((a, b) => b - a)) {
      if (fired.has(mark)) continue;
      const markMs = mark * 60_000;
      // fire when we cross the mark (within a 60 s window so a restart doesn't replay old marks)
      if (leftMs <= markMs && leftMs > markMs - 60_000) {
        const text = c.template.replaceAll('{left}', formatLeft(mark)).replaceAll('{label}', c.label);
        this.dispatch(
          null,
          `Countdown: ${formatLeft(mark)} left`,
          c.roomIds,
          { kind: 'tts', text, voice: c.voice, lang: c.lang },
          true,
          'countdown',
        );
        fired.add(mark);
        changed = true;
      } else if (leftMs <= markMs - 60_000) {
        fired.add(mark); // passed while offline — skip silently
        changed = true;
      }
    }
    if (!fired.has(0) && leftMs <= 0 && leftMs > -60_000) {
      this.dispatch(
        null,
        `${c.label}: time is up`,
        c.roomIds,
        { kind: 'tts', text: `${c.label}. Time is up!`, voice: c.voice, lang: c.lang },
        true,
        'countdown',
      );
      fired.add(0);
      changed = true;
    }
    if (changed) {
      this.store.setCountdown({ ...c, firedMarks: [...fired] });
      this.hub.notifyChanged('countdown');
    }
  }

  fire(item: ScheduleItem, actor: string): void {
    this.dispatch(item.id, item.label, item.roomIds, item.action, item.chime, actor);
  }

  private dispatch(
    itemId: number | null,
    label: string,
    roomIds: number[],
    action: ScheduleAction,
    chime: boolean,
    actor: string,
  ): void {
    const targets = roomIds.length ? roomIds : this.store.listRooms().map((r) => r.id);
    const id = crypto.randomBytes(6).toString('hex');
    const n =
      action.kind === 'tts'
        ? this.hub.sendRoomCommand(
            targets,
            {
              k: 'tts',
              id,
              text: action.text,
              voice: action.voice,
              lang: action.lang,
              rate: action.rate,
              chime,
            },
            actor,
          )
        : this.hub.sendRoomCommand(targets, { k: 'sound', id, source: action.source }, actor);
    this.hub.broadcastSchedule({ t: 'schedule.fired', itemId, label, roomIds: targets, action });
    this.store.audit(actor, 'schedule.fired', label, {
      rooms: targets.length,
      delivered: n,
      kind: action.kind,
    });
    this.hub.notifyChanged('audit');
    this.log.info({ label, delivered: n, of: targets.length }, 'scheduled announcement fired');
  }
}
