import { useEffect, useState } from 'react';
import { useConsole, type ModalKind } from '../store';
import { consoleCtl } from '../controller';
import { Icon, type IconName } from '../../ui/Icon';
import { cx } from '../../ui/primitives';

function useNow(ms = 1000): number {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    const i = window.setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(i);
  }, [ms]);
  return t;
}

export function fmtCountdown(ms: number): string {
  const neg = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${neg ? '-' : ''}${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function TopBar() {
  const now = useNow();
  const talk = useConsole((s) => s.talk);
  const override = useConsole((s) => s.overrideActive);
  const socketStatus = useConsole((s) => s.socketStatus);
  const online = useConsole((s) => Object.values(s.presence).filter((p) => p.online).length);
  const total = useConsole((s) => s.rooms.length);
  const consoles = useConsole((s) => s.consoles);
  const user = useConsole((s) => s.user);
  const countdown = useConsole((s) => s.countdown);
  const recording = useConsole((s) => s.recording);
  const view = useConsole((s) => s.settings.view);
  const nextItem = useConsole(
    (s) => s.schedule.filter((x) => x.enabled && x.at > now).sort((a, b) => a.at - b.at)[0],
  );
  const onAir = talk === 'live' || override;
  const open = (m: ModalKind) => useConsole.setState({ modal: m });
  const isOwner = user?.role === 'owner';
  const others = consoles.filter((c) => c.consoleId !== useConsole.getState().consoleId);

  const menu: Array<{ m: ModalKind; icon: IconName; label: string; owner?: boolean }> = [
    { m: 'health', icon: 'activity', label: 'System health' },
    { m: 'schedule', icon: 'clock', label: 'Schedule & countdown' },
    { m: 'recordings', icon: 'record', label: 'Recordings' },
    { m: 'audit', icon: 'list', label: 'Audit log' },
    { m: 'room-editor', icon: 'plus', label: 'Rooms', owner: true },
    { m: 'users', icon: 'users', label: 'Operators', owner: true },
    { m: 'settings', icon: 'settings', label: 'Settings' },
    { m: 'shortcuts', icon: 'keyboard', label: 'Shortcuts (?)' },
  ];

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1">
      <div className="flex items-center gap-3">
        <div className="relative h-8 w-8">
          <span
            className={cx('absolute inset-0 rounded-full border-2', onAir ? 'border-onair' : 'border-accent')}
          />
          <span
            className={cx(
              'absolute inset-2 rounded-full',
              onAir ? 'bg-onair shadow-[0_0_16px_var(--onair)]' : 'bg-accent shadow-[0_0_16px_var(--accent)]',
            )}
          />
        </div>
        <div>
          <div className="vx-display vx-glow-text text-lg leading-none font-black">VOXGRID</div>
          <div className="vx-label !text-[9px]">mission control</div>
        </div>
      </div>

      <div
        className={cx(
          'px-3 py-1 vx-display text-xs font-black tracking-[0.3em]',
          onAir ? 'vx-onair-badge' : 'border border-line text-faint',
        )}
        role="status"
        aria-live="assertive"
      >
        {override ? 'OVERRIDE' : onAir ? 'ON AIR' : 'OFF AIR'}
      </div>
      {recording && (
        <span className="flex items-center gap-1 vx-mono text-xs text-red">
          <span className="vx-dot err animate-pulse" /> REC
        </span>
      )}

      <div className="flex items-center gap-3 vx-mono text-xs text-muted">
        <span className="flex items-center gap-1.5" title="Control link to server">
          <span
            className={cx(
              'vx-dot',
              socketStatus === 'open' ? 'on' : socketStatus === 'stopped' ? 'err' : 'warn',
            )}
          />
          {socketStatus === 'open' ? 'link' : socketStatus}
        </span>
        <span title="Rooms online">
          <span className="text-text">{online}</span>/{total} rooms
        </span>
        {others.length > 0 && (
          <span
            title={others.map((c) => `${c.username}${c.onAir ? ' (on air)' : ''}`).join(', ')}
            className={cx(others.some((c) => c.onAir) && 'text-amber')}
          >
            +{others.length} console{others.length > 1 ? 's' : ''}
          </span>
        )}
      </div>

      <div className="flex-1" />

      {countdown?.endsAt && (
        <button
          type="button"
          onClick={() => open('schedule')}
          className="flex items-baseline gap-2 border border-line px-3 py-1 hover:border-accent"
          title="Event countdown"
        >
          <span className="vx-label !text-[9px]">{countdown.label}</span>
          <span
            className={cx(
              'vx-mono text-base font-semibold',
              countdown.endsAt - now < 600_000 ? 'text-amber' : 'text-accent',
            )}
          >
            {fmtCountdown(countdown.endsAt - now)}
          </span>
        </button>
      )}
      {nextItem && (
        <button
          type="button"
          onClick={() => open('schedule')}
          className="hidden items-baseline gap-2 border border-line px-3 py-1 hover:border-accent xl:flex"
          title="Next scheduled announcement"
        >
          <Icon name="clock" size={12} className="self-center text-muted" />
          <span className="max-w-[140px] truncate text-xs">{nextItem.label}</span>
          <span className="vx-mono text-xs text-muted">in {fmtCountdown(nextItem.at - now)}</span>
        </button>
      )}

      <div className="vx-mono text-sm text-muted">
        {new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
      </div>

      <nav className="flex items-center gap-1" aria-label="Console menu">
        <button
          type="button"
          className="vx-btn vx-ghost vx-icon-btn"
          aria-label={view === 'orbital' ? 'Switch to grid view' : 'Switch to orbital view'}
          title={view === 'orbital' ? 'Grid view' : 'Orbital view'}
          onClick={() => void consoleCtl.updateSettings({ view: view === 'orbital' ? 'grid' : 'orbital' })}
        >
          <Icon name={view === 'orbital' ? 'grid' : 'orbit'} />
        </button>
        {menu
          .filter((x) => !x.owner || isOwner)
          .map((x) => (
            <button
              key={x.label}
              type="button"
              className="vx-btn vx-ghost vx-icon-btn"
              aria-label={x.label}
              title={x.label}
              onClick={() => open(x.m)}
            >
              <Icon name={x.icon} />
            </button>
          ))}
        <button
          type="button"
          className="vx-btn vx-ghost vx-icon-btn"
          aria-label="Sign out"
          title={`Sign out (${user?.username})`}
          onClick={() => confirm('Sign out? Audio stops.') && void consoleCtl.logout()}
        >
          <Icon name="logout" />
        </button>
      </nav>
    </header>
  );
}
