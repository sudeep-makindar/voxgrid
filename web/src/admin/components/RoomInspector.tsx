import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConsole } from '../store';
import { consoleCtl } from '../controller';
import { meters } from '../audio/meters';
import { useRoomInfo } from './RoomMap';
import { LevelMeter } from '../../ui/viz';
import { Badge, Button, Empty, Panel, Slider, Switch, cx } from '../../ui/primitives';

const n = (v: number | null | undefined, unit = '', d = 0) =>
  v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(d)}${unit}`;

function ago(ts: number): string {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}

export function RoomInspector() {
  const roomId = useConsole((s) => s.inspectRoomId);
  const room = useConsole((s) => s.rooms.find((r) => r.id === roomId));
  if (!room) return <RoomsOverview />;
  return <Inspector key={room.id} roomId={room.id} />;
}

/** Shown when no room is inspected: compact live list of every room. */
function RoomsOverview() {
  const rooms = useConsole((s) => s.rooms);
  return (
    <Panel title="Rooms overview" icon="list" className="h-full" bodyClass="overflow-y-auto vx-scroll">
      {!rooms.length && <Empty>No rooms yet.</Empty>}
      <ul className="flex flex-col">
        {rooms.map((r) => (
          <OverviewRow key={r.id} roomId={r.id} />
        ))}
      </ul>
      <p className="pt-3 text-xs text-muted">
        Click a row (or ⚙ on a node, long-press on touch) to inspect and tune a room.
      </p>
    </Panel>
  );
}

function OverviewRow({ roomId }: { roomId: number }) {
  const room = useConsole((s) => s.rooms.find((r) => r.id === roomId))!;
  const info = useRoomInfo(room);
  return (
    <li>
      <button
        type="button"
        onClick={() => useConsole.setState({ inspectRoomId: roomId })}
        className="flex w-full items-center gap-2 border-b border-line py-1.5 text-left hover:bg-accent/5"
      >
        <span
          className="h-6 w-1 shrink-0"
          style={{ background: room.color, opacity: info.selected ? 1 : 0.3 }}
        />
        <span className="min-w-0 flex-1">
          <span className={cx('block truncate text-sm', info.selected ? 'text-text' : 'text-muted')}>
            {room.name}
          </span>
          <span className="flex items-center gap-1 vx-mono text-[10px] text-faint">
            <span
              className={cx(
                'vx-dot !h-1.5 !w-1.5',
                info.status === 'offline'
                  ? 'err'
                  : info.status === 'connecting'
                    ? 'warn'
                    : info.status === 'receiving'
                      ? 'live'
                      : 'on',
              )}
            />
            {info.status}
            {info.latency != null && info.status !== 'offline' && ` · ${Math.round(info.latency)}ms`}
            {room.muted && <span className="text-red"> · muted</span>}
            {room.solo && <span className="text-amber"> · solo</span>}
          </span>
        </span>
        <LevelMeter get={() => meters.get(`rx:${roomId}`)} className="h-1.5 w-16" segments={10} />
      </button>
    </li>
  );
}

function Inspector({ roomId }: { roomId: number }) {
  const room = useConsole((s) => s.rooms.find((r) => r.id === roomId))!;
  const info = useRoomInfo(room);
  const presence = useConsole((s) => s.presence[roomId]);
  const rstats = useConsole((s) => s.roomStats[roomId]?.stats);
  const link = useConsole((s) => s.linkStats[roomId]);
  const isOwner = useConsole((s) => s.user?.role === 'owner');
  const groups = useConsole(useShallow((s) => s.groups.filter((g) => room.groupIds.includes(g.id))));
  const [tone, setTone] = useState(() => consoleCtl.engine?.isTestToneOn(roomId) ?? false);
  const [, force] = useState(0);
  useEffect(() => {
    const i = window.setInterval(() => force((x) => x + 1), 5000);
    return () => clearInterval(i);
  }, []);
  const patch = (p: Parameters<typeof consoleCtl.patchRoom>[1]) => void consoleCtl.patchRoom(roomId, p);
  const online = presence?.online ?? false;

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <span
            className="h-2.5 w-2.5"
            style={{ background: room.color, boxShadow: `0 0 8px ${room.color}` }}
          />
          <span className="text-text">{room.name}</span>
        </span>
      }
      className="h-full"
      bodyClass="flex flex-col gap-3 overflow-y-auto vx-scroll"
      actions={
        <Button
          size="sm"
          variant="ghost"
          icon="x"
          aria-label="Close inspector"
          onClick={() => useConsole.setState({ inspectRoomId: null })}
        />
      }
      live={info.status === 'receiving' && info.audible}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge
          tone={
            info.status === 'offline'
              ? 'red'
              : info.status === 'connecting'
                ? 'amber'
                : info.status === 'receiving'
                  ? 'cyan'
                  : 'green'
          }
        >
          {info.status}
        </Badge>
        <Badge>{info.transport}</Badge>
        {groups.map((g) => (
          <Badge key={g.id}>{g.name}</Badge>
        ))}
        {info.speaking && <Badge tone="magenta">speaking</Badge>}
      </div>

      <div className="flex items-center gap-2">
        <span className="vx-label w-10">OUT</span>
        <LevelMeter get={() => meters.get(`out:${roomId}`)} className="h-2 flex-1" />
      </div>
      <div className="flex items-center gap-2">
        <span className="vx-label w-10">RX</span>
        <LevelMeter get={() => meters.get(`rx:${roomId}`)} className="h-2 flex-1" />
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        <Button size="sm" on={info.selected} onClick={() => consoleCtl.toggleRoom(roomId)}>
          {info.selected ? 'Active' : 'Inactive'}
        </Button>
        <Button
          size="sm"
          variant={room.muted ? 'danger' : 'default'}
          on={room.muted}
          icon={room.muted ? 'mute' : 'speaker'}
          onClick={() => patch({ muted: !room.muted })}
        >
          {room.muted ? 'Muted' : 'Mute'}
        </Button>
        <Button size="sm" variant="warn" on={room.solo} onClick={() => patch({ solo: !room.solo })}>
          Solo
        </Button>
        <Button size="sm" icon="bell" disabled={!online} onClick={() => consoleCtl.ping(roomId)}>
          Ping
        </Button>
        <Button
          size="sm"
          icon="tone"
          on={tone}
          disabled={!online}
          onClick={() => setTone(consoleCtl.testTone(roomId))}
        >
          Tone
        </Button>
        <Button
          size="sm"
          icon="eye"
          disabled={!online}
          onClick={() => consoleCtl.roomCommand([roomId], { k: 'identify' })}
          title="Flash the room's screen and play a ding"
        >
          Identify
        </Button>
      </div>

      <Slider
        label="Volume trim"
        value={room.trimDb}
        min={-30}
        max={12}
        onChange={(v) => patch({ trimDb: v })}
        format={(v) => `${v > 0 ? '+' : ''}${v} dB`}
      />
      <Slider
        label="Delay compensation"
        value={room.delayMs}
        min={0}
        max={500}
        onChange={(v) => patch({ delayMs: v })}
        format={(v) => `${v} ms`}
      />
      <Slider
        label="Stability ⟷ latency (jitter buffer)"
        value={room.latencyMs}
        min={0}
        max={300}
        step={5}
        onChange={(v) => patch({ latencyMs: v })}
        format={(v) => (v === 0 ? 'lowest' : `${v} ms`)}
      />
      <Slider
        label="Room output volume"
        value={Math.round(room.roomVolume * 100)}
        min={0}
        max={100}
        onChange={(v) => patch({ roomVolume: v / 100 })}
        format={(v) => `${v}%`}
      />
      {isOwner && (
        <div className="border-t border-line pt-1">
          <Switch
            label="Lock room volume"
            checked={room.volumeLocked}
            onChange={(v) => patch({ volumeLocked: v })}
          />
          <Switch
            label="Lock output device"
            checked={room.sinkLocked}
            onChange={(v) => patch({ sinkLocked: v })}
          />
        </div>
      )}

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 border-t border-line pt-2 vx-mono text-[11px]">
        {[
          ['Est. delay', n(info.latency, ' ms')],
          ['RTT', n(link?.rttMs, ' ms', 1)],
          ['Jitter', n(link?.jitterMs ?? rstats?.jitterMs, ' ms', 1)],
          ['Loss', info.loss == null ? '—' : `${info.loss.toFixed(2)}%`],
          ['Bitrate', n(link?.bitrateKbps ?? rstats?.bitrateKbps, ' kbps')],
          ['Playout buf', n(rstats?.playoutMs, ' ms')],
          ['ICE', link?.iceState ?? '—'],
          ['Clock Δ', n(link?.offsetMs, ' ms', 1)],
          [
            'Battery',
            rstats?.battery
              ? `${Math.round(rstats.battery.level * 100)}%${rstats.battery.charging ? ' ⚡' : ''}`
              : '—',
          ],
          ['Wake lock', rstats ? (rstats.wakeLock ? 'on' : 'off') : '—'],
          ['Audio', rstats ? (rstats.audioUnlocked ? 'unlocked' : 'NEEDS TAP') : '—'],
          ['Visible', rstats ? (rstats.visible ? 'yes' : 'hidden') : '—'],
          ['Browser', presence?.clientInfo?.browser ?? '—'],
          ['IP', presence?.ip ?? '—'],
          [online ? 'Online' : 'Last seen', ago(presence?.since ?? 0)],
          ['Output', rstats?.sinkLabel ?? 'default'],
        ].map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-faint">{k}</dt>
            <dd className={cx('truncate text-right', v === 'NEEDS TAP' && 'text-red')}>{v}</dd>
          </div>
        ))}
      </dl>
      {link?.candidatePair && (
        <div className="truncate vx-mono text-[10px] text-faint" title={link.candidatePair}>
          {link.candidatePair}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-t border-line pt-2">
        <Button
          size="sm"
          variant="ghost"
          icon="refresh"
          disabled={!online}
          onClick={() => consoleCtl.reconnectRoom(roomId)}
        >
          Re-link
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon="refresh"
          disabled={!online}
          onClick={() =>
            confirm(`Reload the page on ${room.name}?`) && consoleCtl.roomCommand([roomId], { k: 'reload' })
          }
        >
          Reload room
        </Button>
        {isOwner && (
          <>
            <Button
              size="sm"
              variant="ghost"
              icon="edit"
              onClick={() => useConsole.setState({ modal: 'room-editor', modalArg: roomId })}
            >
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="qr"
              onClick={() => useConsole.setState({ modal: 'share', modalArg: roomId })}
            >
              Link / QR
            </Button>
          </>
        )}
      </div>
    </Panel>
  );
}
