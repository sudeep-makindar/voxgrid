import { useEffect, useState } from 'react';
import type { NetworkInfo } from '@voxgrid/shared';
import { api } from '../../lib/api';
import { BUILTIN_LABELS } from '../../lib/sounds';
import { useConsole, type ModalKind } from '../store';
import { consoleCtl } from '../controller';
import { Button, Field, Kbd, Modal, Switch, cx } from '../../ui/primitives';
import type { IconName } from '../../ui/Icon';
import { GroupsManager, QR, RoomsManager, ShareRoom } from './RoomModals';
import {
  AuditModal,
  CalibrateModal,
  HealthModal,
  RecordingsModal,
  ScheduleModal,
  UsersModal,
} from './OpsModals';

const ACCENTS = ['#22e5ff', '#ff2bd6', '#8b5cf6', '#2bff88', '#ffb020', '#4d7cff'];

function SettingsModal() {
  const settings = useConsole((s) => s.settings);
  const isOwner = useConsole((s) => s.user?.role === 'owner');
  const remoteMode = useConsole((s) => s.remoteMode);
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [motion, setMotion] = useState(() => document.documentElement.dataset.motion === 'reduced');
  useEffect(() => void api<NetworkInfo>('/api/network').then(setNet), []);
  const upd = (p: Partial<typeof settings>) => void consoleCtl.updateSettings(p);

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <div className="vx-label">Appearance</div>
        <div className="flex gap-2">
          <Button size="sm" on={settings.theme === 'dark'} onClick={() => upd({ theme: 'dark' })}>
            Neon dark
          </Button>
          <Button size="sm" on={settings.theme === 'contrast'} onClick={() => upd({ theme: 'contrast' })}>
            High contrast
          </Button>
        </div>
        <Field label="Accent color">
          <div className="flex items-center gap-2">
            {ACCENTS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Accent ${c}`}
                aria-pressed={settings.accent === c}
                onClick={() => upd({ accent: c })}
                className={cx(
                  'h-7 w-7 border-2',
                  settings.accent === c ? 'border-text' : 'border-transparent',
                )}
                style={{ background: c }}
              />
            ))}
            <input
              type="color"
              aria-label="Custom accent"
              value={settings.accent}
              onChange={(e) => upd({ accent: e.target.value })}
              className="h-7 w-9 border border-line bg-transparent"
            />
          </div>
        </Field>
        <Switch
          label="Reduce motion"
          checked={motion}
          onChange={(v) => {
            setMotion(v);
            if (v) document.documentElement.dataset.motion = 'reduced';
            else delete document.documentElement.dataset.motion;
          }}
        />
        <Switch label="UI sound effects" checked={settings.uiSounds} onChange={(v) => upd({ uiSounds: v })} />
        <Switch
          label="Remote (phone) layout"
          checked={remoteMode}
          onChange={(v) => useConsole.setState({ remoteMode: v, modal: null })}
        />
      </section>
      <section className="flex flex-col gap-2">
        <div className="vx-label">Broadcast</div>
        <Switch
          label="Alert when a room drops during a broadcast"
          checked={settings.offlineAlert}
          onChange={(v) => upd({ offlineAlert: v })}
        />
        <Switch
          label="Pre-announcement chime before the mic opens"
          checked={settings.preChime}
          onChange={(v) => upd({ preChime: v })}
        />
        <Field label="Chime sound">
          <select
            className="vx-input"
            value={settings.preChimeSound}
            onChange={(e) => upd({ preChimeSound: e.target.value })}
          >
            {Object.entries(BUILTIN_LABELS)
              .filter(([k]) => k !== 'click')
              .map(([k, v]) => (
                <option key={k} value={`builtin:${k}`}>
                  {v}
                </option>
              ))}
          </select>
        </Field>
        <Button
          size="sm"
          variant="ghost"
          icon="target"
          onClick={() => useConsole.setState({ modal: 'calibrate' })}
        >
          Delay calibration helper
        </Button>
        {!isOwner && (
          <p className="text-xs text-amber">
            Operator: changes apply to this console only and are not saved.
          </p>
        )}
      </section>
      {net && (
        <section className="flex flex-col gap-2">
          <div className="vx-label">Network</div>
          <div className="flex flex-wrap items-center gap-4">
            <QR text={net.roomUrl} size={120} />
            <div className="flex flex-col gap-1 vx-mono text-xs">
              <div>
                <span className="text-faint">Room join page:</span>{' '}
                <span className="text-accent">{net.roomUrl}</span>
              </div>
              <div>
                <span className="text-faint">Admin:</span> {net.adminUrl}
              </div>
              <div>
                <span className="text-faint">LAN IPs:</span> {net.lanIps.join(', ') || '—'}
              </div>
              <a className="text-accent underline" href="/diagnostics" target="_blank" rel="noreferrer">
                Open self-test /diagnostics
              </a>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ['Space (hold)', 'Push to talk'],
  ['L', 'Latch talk on/off'],
  ['1 – 9', 'Toggle room 1–9'],
  ['Shift + 1 – 9', 'Recall scene 1–9'],
  ['A', 'Select all rooms'],
  ['N', 'Select none'],
  ['I', 'Invert selection'],
  ['M', 'Mute / unmute master'],
  ['G', 'Orbital ⟷ grid view'],
  ['Esc', 'Kill all audio'],
  ['?', 'This cheat-sheet'],
];

function ShortcutsModal() {
  return (
    <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {SHORTCUTS.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-3 border-b border-line py-1.5 text-sm">
          <span className="text-muted">{v}</span>
          <span className="flex gap-1">
            {k.split(' + ').map((p) => (
              <Kbd key={p}>{p}</Kbd>
            ))}
          </span>
        </div>
      ))}
      <p className="col-span-full pt-2 text-xs text-muted">
        Emergency override: press and hold the red “ALL ROOMS” button for one second.
      </p>
    </div>
  );
}

const META: Record<Exclude<ModalKind, null>, { title: string; icon: IconName; wide?: boolean }> = {
  'room-editor': { title: 'Rooms', icon: 'grid', wide: true },
  groups: { title: 'Groups / floors', icon: 'layers' },
  schedule: { title: 'Schedule & countdown', icon: 'clock', wide: true },
  recordings: { title: 'Recordings', icon: 'record', wide: true },
  audit: { title: 'Audit log', icon: 'list', wide: true },
  health: { title: 'System health', icon: 'activity', wide: true },
  users: { title: 'Operators & roles', icon: 'users', wide: true },
  settings: { title: 'Settings', icon: 'settings' },
  shortcuts: { title: 'Keyboard shortcuts', icon: 'keyboard' },
  calibrate: { title: 'Delay calibration', icon: 'target' },
  share: { title: 'Room link & QR', icon: 'qr', wide: true },
};

export function Modals() {
  const modal = useConsole((s) => s.modal);
  const close = () => useConsole.setState({ modal: null, modalArg: null });
  const meta = modal ? META[modal] : null;
  return (
    <Modal open={!!modal} onClose={close} title={meta?.title ?? ''} icon={meta?.icon} wide={meta?.wide}>
      {modal === 'room-editor' && <RoomsManager />}
      {modal === 'groups' && <GroupsManager />}
      {modal === 'schedule' && <ScheduleModal />}
      {modal === 'recordings' && <RecordingsModal />}
      {modal === 'audit' && <AuditModal />}
      {modal === 'health' && <HealthModal />}
      {modal === 'users' && <UsersModal />}
      {modal === 'settings' && <SettingsModal />}
      {modal === 'shortcuts' && <ShortcutsModal />}
      {modal === 'calibrate' && <CalibrateModal />}
      {modal === 'share' && <ShareRoom />}
    </Modal>
  );
}
