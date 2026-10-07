import { memo, useRef } from 'react';
import { motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import type { Room } from '@voxgrid/shared';
import { roomStatus, useConsole, type RoomStatus } from '../store';
import { consoleCtl } from '../controller';
import { meters } from '../audio/meters';
import { LevelMeter } from '../../ui/viz';
import { Icon } from '../../ui/Icon';
import { cx } from '../../ui/primitives';
import { CoreOrb } from './CoreOrb';

const STATUS_LABEL: Record<RoomStatus, string> = {
  offline: 'offline',
  connecting: 'connecting',
  ready: 'live-ready',
  receiving: 'receiving',
};

export function useRoomInfo(room: Room) {
  const status = useConsole((s) => roomStatus(s, room.id));
  const selected = useConsole((s) => s.selection.includes(room.id));
  const link = useConsole((s) => s.linkStats[room.id]);
  const rstats = useConsole((s) => s.roomStats[room.id]?.stats);
  const anySolo = useConsole((s) => s.rooms.some((r) => r.solo && s.selection.includes(r.id)));
  const audible = selected && !room.muted && (!anySolo || room.solo);
  // one-way estimate: network (RTT/2) + receiver jitter buffer + Opus framing/lookahead (~27 ms) + delay compensation
  const CODEC_MS = 27;
  const latency =
    link?.rttMs != null
      ? link.rttMs / 2 + (rstats?.playoutMs ?? 0) + CODEC_MS + room.delayMs
      : rstats?.playoutMs != null
        ? rstats.playoutMs + CODEC_MS + room.delayMs
        : null;
  const loss =
    link?.fractionLost != null
      ? link.fractionLost * 100
      : rstats?.packetsLost != null && rstats.packetsReceived
        ? (rstats.packetsLost / (rstats.packetsLost + rstats.packetsReceived)) * 100
        : null;
  return {
    status,
    selected,
    audible,
    latency,
    loss,
    transport: rstats?.transport ?? link?.transport ?? 'none',
    speaking: rstats?.speaking ?? false,
  };
}

function statusDot(s: RoomStatus): string {
  return s === 'offline' ? 'err' : s === 'connecting' ? 'warn' : s === 'receiving' ? 'live' : 'on';
}

/** Long-press (touch) or the small ⓘ button opens the inspector. */
function useLongPress(onLong: () => void) {
  const timer = useRef<number | undefined>(undefined);
  const fired = useRef(false);
  return {
    fired,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.pointerType !== 'touch') return;
        fired.current = false;
        timer.current = window.setTimeout(() => {
          fired.current = true;
          onLong();
          navigator.vibrate?.(20);
        }, 550);
      },
      onPointerUp: () => clearTimeout(timer.current),
      onPointerLeave: () => clearTimeout(timer.current),
      onContextMenu: (e: React.MouseEvent) => {
        e.preventDefault();
        onLong();
      },
    },
  };
}

const OrbNode = memo(function OrbNode({
  room,
  x,
  y,
  size,
  index,
}: {
  room: Room;
  x: number;
  y: number;
  size: number;
  index: number;
}) {
  const info = useRoomInfo(room);
  const inspect = () => useConsole.setState({ inspectRoomId: room.id });
  const lp = useLongPress(inspect);
  const active = info.audible && info.status !== 'offline';
  return (
    <motion.div
      className="absolute"
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: size, translateX: '-50%', translateY: '-50%' }}
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ delay: index * 0.03, type: 'spring', stiffness: 260, damping: 22 }}
    >
      {info.status === 'receiving' && active && (
        <>
          <span
            className="pointer-events-none absolute inset-0 rounded-full border vx-ring"
            style={{ borderColor: room.color }}
          />
          <span
            className="pointer-events-none absolute inset-0 rounded-full border vx-ring"
            style={{ borderColor: room.color, animationDelay: '1.2s' }}
          />
        </>
      )}
      <button
        type="button"
        aria-pressed={info.selected}
        aria-label={`${room.name}: ${STATUS_LABEL[info.status]}${info.selected ? ', selected' : ''}${room.muted ? ', muted' : ''}. Toggle.`}
        onClick={() => {
          if (lp.fired.current) return;
          consoleCtl.toggleRoom(room.id);
        }}
        {...lp.handlers}
        className={cx(
          'group relative flex aspect-square w-full flex-col items-center justify-center rounded-full border-2 text-center transition-all duration-200',
          info.selected ? 'bg-panel' : 'bg-bg/70 opacity-80 hover:opacity-100',
          info.status === 'offline' && 'grayscale',
        )}
        style={{
          borderColor: info.selected ? room.color : `color-mix(in oklab, ${room.color} 30%, transparent)`,
          boxShadow: info.selected
            ? `0 0 ${active ? 26 : 12}px ${room.color}${active ? 'aa' : '55'}, inset 0 0 18px ${room.color}33`
            : 'none',
        }}
      >
        <span
          className="vx-display block w-[86%] truncate text-[11px] font-bold leading-tight"
          style={{ color: info.selected ? room.color : undefined }}
        >
          {room.name}
        </span>
        <span className="mt-1 flex items-center gap-1 vx-mono text-[9.5px] text-muted">
          <span className={cx('vx-dot !h-1.5 !w-1.5', statusDot(info.status))} />
          {info.status === 'offline' ? 'OFF' : info.latency != null ? `${Math.round(info.latency)}ms` : '…'}
        </span>
        {room.muted && <Icon name="mute" size={12} className="mt-0.5 text-red" />}
        {room.solo && !room.muted && <span className="mt-0.5 vx-mono text-[9px] text-amber">SOLO</span>}
        {info.speaking && <Icon name="type" size={11} className="mt-0.5 text-magenta" />}
        <LevelMeter get={() => meters.get(`rx:${room.id}`)} className="mt-1 h-1 w-[55%]" segments={10} />
      </button>
      <button
        type="button"
        onClick={inspect}
        className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-line-strong bg-bg text-muted hover:text-accent"
        aria-label={`Inspect ${room.name}`}
      >
        <Icon name="sliders" size={10} />
      </button>
      {index < 9 && (
        <span className="pointer-events-none absolute -bottom-1 left-1/2 -translate-x-1/2 vx-mono text-[9px] text-faint">
          {index + 1}
        </span>
      )}
    </motion.div>
  );
});

function orbitalLayout(n: number): Array<{ x: number; y: number; ring: number }> {
  const caps = n <= 6 ? [n] : n <= 10 ? [n] : n <= 20 ? [8, n - 8] : [8, 12, n - 20];
  const radii = caps.length === 1 ? [0.36] : caps.length === 2 ? [0.29, 0.43] : [0.25, 0.36, 0.465];
  const out: Array<{ x: number; y: number; ring: number }> = [];
  caps.forEach((cap, ring) => {
    for (let i = 0; i < cap; i++) {
      const a = -Math.PI / 2 + (i / cap) * Math.PI * 2 + (ring % 2 ? Math.PI / cap : 0);
      out.push({ x: 0.5 + Math.cos(a) * radii[ring]!, y: 0.5 + Math.sin(a) * radii[ring]!, ring });
    }
  });
  return out;
}

export function OrbitalView() {
  const rooms = useConsole((s) => s.rooms);
  const selection = useConsole((s) => s.selection);
  const onAir = useConsole((s) => s.talk === 'live' || s.overrideActive);
  const statuses = useConsole(useShallow((s) => s.rooms.map((r) => roomStatus(s, r.id))));
  const anySolo = rooms.some((r) => r.solo && selection.includes(r.id));
  const pos = orbitalLayout(rooms.length);
  const size = rooms.length <= 8 ? 92 : rooms.length <= 14 ? 78 : rooms.length <= 20 ? 66 : 54;
  const radii = [...new Set(pos.map((p) => Math.hypot(p.x - 0.5, p.y - 0.5).toFixed(3)))].map(Number);

  return (
    <div className="relative mx-auto aspect-square h-full max-h-full w-auto max-w-full">
      <svg viewBox="0 0 1000 1000" className="absolute inset-0 h-full w-full" aria-hidden="true">
        <defs>
          <radialGradient id="vx-fade">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.12" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="500" cy="500" r="490" fill="url(#vx-fade)" />
        {radii.map((r) => (
          <circle
            key={r}
            cx="500"
            cy="500"
            r={r * 1000}
            fill="none"
            stroke="var(--line)"
            strokeDasharray="2 8"
          />
        ))}
        <circle cx="500" cy="500" r="495" fill="none" stroke="var(--line)" />
        {/* radar sweep ticks */}
        {Array.from({ length: 72 }, (_, i) => {
          const a = (i / 72) * Math.PI * 2;
          const r1 = i % 6 ? 486 : 476;
          return (
            <line
              key={i}
              x1={500 + Math.cos(a) * r1}
              y1={500 + Math.sin(a) * r1}
              x2={500 + Math.cos(a) * 495}
              y2={500 + Math.sin(a) * 495}
              stroke="var(--line-strong)"
            />
          );
        })}
        {rooms.map((r, i) => {
          const p = pos[i]!;
          const on =
            selection.includes(r.id) && !r.muted && (!anySolo || r.solo) && statuses[i] !== 'offline';
          return (
            <g key={r.id}>
              <line
                x1="500"
                y1="500"
                x2={p.x * 1000}
                y2={p.y * 1000}
                stroke={on ? r.color : 'var(--line)'}
                strokeOpacity={on ? 0.35 : 0.6}
                strokeWidth={on ? 2 : 1}
              />
              {on && (
                <line
                  className="vx-flow"
                  x1="500"
                  y1="500"
                  x2={p.x * 1000}
                  y2={p.y * 1000}
                  stroke={onAir ? 'var(--onair)' : r.color}
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              )}
            </g>
          );
        })}
      </svg>
      <CoreOrb
        onAir={onAir}
        className="absolute top-1/2 left-1/2 h-[46%] w-[46%] -translate-x-1/2 -translate-y-1/2"
      />
      {rooms.map((r, i) => (
        <OrbNode key={r.id} room={r} x={pos[i]!.x} y={pos[i]!.y} size={size} index={i} />
      ))}
    </div>
  );
}

const GridCard = memo(function GridCard({ room, index }: { room: Room; index: number }) {
  const info = useRoomInfo(room);
  const groups = useConsole(useShallow((s) => s.groups.filter((g) => room.groupIds.includes(g.id))));
  const active = info.audible && info.status !== 'offline';
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.02 }}
    >
      <div
        className={cx('vx-glass vx-sm', active && info.status === 'receiving' && 'vx-live')}
        style={{ ['--accent' as string]: room.color }}
      >
        <button
          type="button"
          aria-pressed={info.selected}
          onClick={() => consoleCtl.toggleRoom(room.id)}
          className="flex w-full items-center gap-2 px-3 pt-3 text-left"
        >
          <span
            className={cx('h-9 w-1.5 shrink-0 transition-all', info.selected ? 'opacity-100' : 'opacity-25')}
            style={{ background: room.color, boxShadow: info.selected ? `0 0 12px ${room.color}` : 'none' }}
          />
          <span className="min-w-0 flex-1">
            <span
              className="block truncate vx-display text-xs font-bold"
              style={{ color: info.selected ? room.color : undefined }}
            >
              {index < 9 && <span className="mr-1 text-faint">{index + 1}</span>}
              {room.name}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 vx-mono text-[10px] text-muted">
              <span className={cx('vx-dot !h-1.5 !w-1.5', statusDot(info.status))} />
              {STATUS_LABEL[info.status]}
              {info.latency != null && info.status !== 'offline' && (
                <span>· {Math.round(info.latency)}ms</span>
              )}
              {info.loss != null && info.loss > 0.5 && (
                <span className="text-amber">· {info.loss.toFixed(1)}% loss</span>
              )}
            </span>
          </span>
          <span
            className={cx('vx-switch pointer-events-none')}
            aria-checked={info.selected}
            role="presentation"
          />
        </button>
        {groups.length > 0 && (
          <div className="flex flex-wrap gap-1 px-3 pt-1.5">
            {groups.map((g) => (
              <span
                key={g.id}
                className="vx-mono border px-1 text-[9px] tracking-wider uppercase"
                style={{ borderColor: `${g.color}66`, color: g.color }}
              >
                {g.name}
              </span>
            ))}
          </div>
        )}
        <div className="px-3 pt-2">
          <LevelMeter get={() => meters.get(`rx:${room.id}`)} className="h-1.5 w-full" segments={20} />
        </div>
        <div className="flex items-center gap-1 px-2 py-2">
          <button
            type="button"
            className={cx('vx-btn !min-h-[26px] !px-2 !text-[10px]', room.muted && 'vx-danger vx-on')}
            onClick={() => void consoleCtl.patchRoom(room.id, { muted: !room.muted })}
            aria-pressed={room.muted}
          >
            <Icon name={room.muted ? 'mute' : 'speaker'} size={12} />
            {room.muted ? 'Muted' : 'Mute'}
          </button>
          <button
            type="button"
            className={cx('vx-btn !min-h-[26px] !px-2 !text-[10px]', room.solo && 'vx-warn vx-on')}
            onClick={() => void consoleCtl.patchRoom(room.id, { solo: !room.solo })}
            aria-pressed={room.solo}
          >
            Solo
          </button>
          <button
            type="button"
            className="vx-btn vx-ghost !min-h-[26px] !px-2 !text-[10px]"
            onClick={() => consoleCtl.ping(room.id)}
            disabled={info.status === 'offline'}
          >
            <Icon name="bell" size={12} /> Ping
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="vx-btn vx-ghost vx-icon-btn !min-h-[26px]"
            aria-label={`Inspect ${room.name}`}
            onClick={() => useConsole.setState({ inspectRoomId: room.id })}
          >
            <Icon name="sliders" size={12} />
          </button>
        </div>
      </div>
    </motion.div>
  );
});

export function GridView() {
  const rooms = useConsole((s) => s.rooms);
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] content-start gap-3">
      {rooms.map((r, i) => (
        <GridCard key={r.id} room={r} index={i} />
      ))}
    </div>
  );
}
