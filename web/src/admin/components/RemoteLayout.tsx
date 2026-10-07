import { useState } from 'react';
import type { Room } from '@voxgrid/shared';
import { useConsole, type ModalKind } from '../store';
import { consoleCtl } from '../controller';
import { meters } from '../audio/meters';
import { LevelMeter } from '../../ui/viz';
import { Icon, type IconName } from '../../ui/Icon';
import { Button, Panel, Slider, cx } from '../../ui/primitives';
import { useRoomInfo } from './RoomMap';
import { SelectionBar } from './SelectionBar';
import { TalkBar } from './TalkBar';
import { SourcesPanel } from './SourcesPanel';
import { MixerPanel } from './MixerPanel';
import { RoomInspector } from './RoomInspector';
import { fmtCountdown } from './TopBar';

function RemoteRoom({ room }: { room: Room }) {
  const info = useRoomInfo(room);
  return (
    <div
      className={cx(
        'flex items-stretch border transition-colors',
        info.selected ? 'bg-panel' : 'border-line opacity-80',
      )}
      style={{ borderColor: info.selected ? room.color : undefined }}
    >
      <button
        type="button"
        aria-pressed={info.selected}
        onClick={() => consoleCtl.toggleRoom(room.id)}
        className="flex min-h-[60px] min-w-0 flex-1 flex-col justify-center px-3 text-left"
      >
        <span
          className="truncate vx-display text-[13px] font-bold"
          style={{ color: info.selected ? room.color : undefined }}
        >
          {room.name}
        </span>
        <span className="flex items-center gap-1.5 vx-mono text-[10px] text-muted">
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
        </span>
        <LevelMeter get={() => meters.get(`rx:${room.id}`)} className="mt-1 h-1 w-full" segments={16} />
      </button>
      <button
        type="button"
        aria-label={room.muted ? `Unmute ${room.name}` : `Mute ${room.name}`}
        onClick={() => void consoleCtl.patchRoom(room.id, { muted: !room.muted })}
        className={cx(
          'flex w-12 items-center justify-center border-l border-line',
          room.muted ? 'bg-red/20 text-red' : 'text-muted',
        )}
      >
        <Icon name={room.muted ? 'mute' : 'speaker'} size={18} />
      </button>
      <button
        type="button"
        aria-label={`Inspect ${room.name}`}
        onClick={() => useConsole.setState({ inspectRoomId: room.id })}
        className="flex w-10 items-center justify-center border-l border-line text-muted"
      >
        <Icon name="sliders" size={15} />
      </button>
    </div>
  );
}

export function RemoteLayout() {
  const rooms = useConsole((s) => s.rooms);
  const talk = useConsole((s) => s.talk);
  const override = useConsole((s) => s.overrideActive);
  const online = useConsole((s) => Object.values(s.presence).filter((p) => p.online).length);
  const settings = useConsole((s) => s.settings);
  const countdown = useConsole((s) => s.countdown);
  const inspect = useConsole((s) => s.inspectRoomId);
  const isOwner = useConsole((s) => s.user?.role === 'owner');
  const remoteMode = useConsole((s) => s.remoteMode);
  const [section, setSection] = useState<'rooms' | 'sources' | 'mixer'>('rooms');
  const [menu, setMenu] = useState(false);
  const onAir = talk === 'live' || override;
  const open = (m: ModalKind) => {
    setMenu(false);
    useConsole.setState({ modal: m });
  };

  const items: Array<[ModalKind, IconName, string, boolean?]> = [
    ['health', 'activity', 'Health'],
    ['schedule', 'clock', 'Schedule'],
    ['recordings', 'record', 'Recordings'],
    ['audit', 'list', 'Audit log'],
    ['room-editor', 'plus', 'Rooms', true],
    ['users', 'users', 'Operators', true],
    ['settings', 'settings', 'Settings'],
  ];

  return (
    <div className="flex min-h-full flex-col gap-3 p-3 pb-24">
      <header className="flex items-center gap-3">
        <div className="vx-display vx-glow-text text-base font-black">VOXGRID</div>
        <div
          className={cx(
            'px-2 py-0.5 vx-display text-[10px] font-black tracking-[0.25em]',
            onAir ? 'vx-onair-badge' : 'border border-line text-faint',
          )}
        >
          {override ? 'OVERRIDE' : onAir ? 'ON AIR' : 'OFF AIR'}
        </div>
        <span className="vx-mono text-xs text-muted">
          {online}/{rooms.length}
        </span>
        <div className="flex-1" />
        {countdown?.endsAt && (
          <span className="vx-mono text-sm text-accent">{fmtCountdown(countdown.endsAt - Date.now())}</span>
        )}
        {remoteMode && (
          <Button
            variant="ghost"
            icon="monitor"
            aria-label="Desktop layout"
            onClick={() => useConsole.setState({ remoteMode: false })}
          />
        )}
        <Button variant="ghost" icon="list" aria-label="Menu" onClick={() => setMenu(!menu)} />
      </header>

      {menu && (
        <div className="grid grid-cols-3 gap-2">
          {items
            .filter(([, , , owner]) => !owner || isOwner)
            .map(([m, icon, label]) => (
              <Button key={label} size="sm" icon={icon} onClick={() => open(m)}>
                {label}
              </Button>
            ))}
          <Button
            size="sm"
            icon="logout"
            variant="danger"
            onClick={() => confirm('Sign out?') && void consoleCtl.logout()}
          >
            Sign out
          </Button>
        </div>
      )}

      <TalkBar compact />

      <Slider
        label="Master"
        value={settings.masterDb}
        min={-60}
        max={6}
        onChange={(v) => void consoleCtl.updateSettings({ masterDb: v })}
        format={(v) => `${v} dB`}
      />

      <div role="tablist" className="grid grid-cols-3 gap-1">
        {(['rooms', 'sources', 'mixer'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={section === s}
            onClick={() => setSection(s)}
            className={cx(
              'border-b-2 py-2 text-xs font-semibold tracking-widest uppercase',
              section === s ? 'border-accent text-accent' : 'border-line text-muted',
            )}
          >
            {s}
          </button>
        ))}
      </div>

      {section === 'rooms' && (
        <>
          <SelectionBar />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {rooms.map((r) => (
              <RemoteRoom key={r.id} room={r} />
            ))}
          </div>
        </>
      )}
      {section === 'sources' && (
        <div className="h-[70vh]">
          <SourcesPanel />
        </div>
      )}
      {section === 'mixer' && (
        <div className="h-[75vh]">
          <MixerPanel />
        </div>
      )}

      {inspect !== null && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
          onClick={(e) => e.target === e.currentTarget && useConsole.setState({ inspectRoomId: null })}
        >
          <div className="absolute inset-x-0 bottom-0 h-[78vh] p-2">
            <RoomInspector />
          </div>
        </div>
      )}
      {!inspect && (
        <Panel small className="fixed inset-x-2 bottom-2 z-30" bodyClass="!p-2">
          <div className="flex items-center gap-2">
            <LevelMeter get={() => meters.get('master')} className="h-2 flex-1" />
            <Button size="sm" variant="warn" icon="stop" onClick={() => consoleCtl.killAll()}>
              Kill
            </Button>
          </div>
        </Panel>
      )}
    </div>
  );
}
