import { useEffect, useState } from 'react';
import { useConsole } from '../store';
import { consoleCtl } from '../controller';
import { Panel } from '../../ui/primitives';
import { ErrorBoundary } from '../../ui/ErrorBoundary';
import { TopBar } from './TopBar';
import { OrbitalView, GridView } from './RoomMap';
import { SelectionBar } from './SelectionBar';
import { TalkBar } from './TalkBar';
import { SourcesPanel } from './SourcesPanel';
import { MixerPanel } from './MixerPanel';
import { RoomInspector } from './RoomInspector';
import { RemoteLayout } from './RemoteLayout';
import { Modals } from '../modals/Modals';

const isTyping = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return (
    !!t &&
    (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
  );
};

/** Global keyboard shortcuts. Space = push-to-talk (hold). */
function useShortcuts() {
  useEffect(() => {
    let spaceHeld = false;
    const down = (e: KeyboardEvent) => {
      const s = useConsole.getState();
      if (e.key === 'Escape' && !s.modal) {
        consoleCtl.killAll();
        return;
      }
      if (isTyping(e) || s.modal || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat && !spaceHeld && !s.latch) {
          spaceHeld = true;
          consoleCtl.talk(true);
        }
        return;
      }
      if (e.repeat) return;
      const digit = e.code.match(/^Digit([1-9])$/)?.[1];
      if (digit) {
        const i = Number(digit) - 1;
        if (e.shiftKey) {
          const sc = s.scenes[i];
          if (sc) consoleCtl.applyScene(sc.id);
        } else {
          const r = s.rooms[i];
          if (r) consoleCtl.toggleRoom(r.id);
        }
        e.preventDefault();
        return;
      }
      switch (e.key.toLowerCase()) {
        case 'a':
          consoleCtl.selectAll();
          break;
        case 'n':
          consoleCtl.selectNone();
          break;
        case 'i':
          consoleCtl.invertSelection();
          break;
        case 'm':
          consoleCtl.toggleMasterMute();
          break;
        case 'l':
          consoleCtl.toggleLatch();
          break;
        case 'g':
          void consoleCtl.updateSettings({ view: s.settings.view === 'orbital' ? 'grid' : 'orbital' });
          break;
        case '?':
          useConsole.setState({ modal: 'shortcuts' });
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space' && spaceHeld) {
        spaceHeld = false;
        if (!useConsole.getState().latch) consoleCtl.talk(false);
      }
    };
    // releasing Space while the window lost focus must not leave the mic open
    const blur = () => {
      if (spaceHeld) {
        spaceHeld = false;
        if (!useConsole.getState().latch) consoleCtl.talk(false);
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);
}

/** Keep the admin laptop's screen (and therefore the broadcast) from sleeping. */
function useAdminWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || lock) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (cancelled) void lock.release();
        lock.addEventListener('release', () => (lock = null));
      } catch {
        /* denied / unsupported */
      }
    };
    void acquire();
    const onVis = () => void acquire();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release().catch(() => {});
    };
  }, []);
}

function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1023px)').matches);
  useEffect(() => {
    const mq = matchMedia('(max-width: 1023px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function Dashboard() {
  useShortcuts();
  useAdminWakeLock();
  const view = useConsole((s) => s.settings.view);
  const onAir = useConsole((s) => s.talk === 'live' || s.overrideActive);
  const remoteMode = useConsole((s) => s.remoteMode);
  const narrow = useIsNarrow();

  if (narrow || remoteMode)
    return (
      <ErrorBoundary label="Remote console" fullscreen>
        <RemoteLayout />
        <Modals />
      </ErrorBoundary>
    );

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <TopBar />
      <div className="grid min-h-0 flex-1 grid-cols-[300px_minmax(0,1fr)_330px] gap-3 2xl:grid-cols-[340px_minmax(0,1fr)_370px]">
        <ErrorBoundary label="Sources">
          <SourcesPanel />
        </ErrorBoundary>
        <div className="flex min-h-0 flex-col gap-3">
          <Panel
            title={view === 'orbital' ? 'Orbital map' : 'Room grid'}
            icon={view === 'orbital' ? 'orbit' : 'grid'}
            className="min-h-0 flex-1"
            bodyClass={
              view === 'orbital'
                ? 'flex items-center justify-center overflow-hidden'
                : 'overflow-y-auto vx-scroll'
            }
            onAir={onAir}
          >
            <ErrorBoundary label="Room map">
              {view === 'orbital' ? <OrbitalView /> : <GridView />}
            </ErrorBoundary>
          </Panel>
          <Panel small bodyClass="flex flex-col gap-3 pt-3">
            <ErrorBoundary label="Controls">
              <SelectionBar />
              <TalkBar />
            </ErrorBoundary>
          </Panel>
        </div>
        <div className="grid min-h-0 grid-rows-[minmax(0,1.15fr)_minmax(0,1fr)] gap-3">
          <ErrorBoundary label="Inspector">
            <RoomInspector />
          </ErrorBoundary>
          <ErrorBoundary label="Mixer">
            <MixerPanel />
          </ErrorBoundary>
        </div>
      </div>
      <ErrorBoundary label="Dialog">
        <Modals />
      </ErrorBoundary>
    </div>
  );
}
