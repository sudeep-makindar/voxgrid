import { useEffect, useState } from 'react';
import type { Countdown, Recording, ScheduleAction, ScheduleItem, User } from '@voxgrid/shared';
import { api } from '../../lib/api';
import { BUILTIN_LABELS } from '../../lib/sounds';
import { getVoices } from '../../room/receiver';
import { roomStatus, toast, useConsole } from '../store';
import { consoleCtl } from '../controller';
import { Badge, Button, Empty, Field, Slider, Switch, cx } from '../../ui/primitives';
import { RoomPicker } from './RoomModals';
import { fmtCountdown } from '../components/TopBar';

const toLocalInput = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const roomNames = (ids: number[]) => {
  const rooms = useConsole.getState().rooms;
  return ids.length
    ? ids.map((id) => rooms.find((r) => r.id === id)?.name ?? `#${id}`).join(', ')
    : 'all rooms';
};

// ───────────────────────────── schedule + countdown ─────────────────────────────

export function ScheduleModal() {
  const schedule = useConsole((s) => s.schedule);
  const sounds = useConsole((s) => s.sounds);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [label, setLabel] = useState('');
  const [at, setAt] = useState(() => toLocalInput(Date.now() + 30 * 60_000));
  const [kind, setKind] = useState<'tts' | 'sound'>('tts');
  const [text, setText] = useState('');
  const [voice, setVoice] = useState('');
  const [source, setSource] = useState('builtin:chime');
  const [roomIds, setRoomIds] = useState<number[]>([]);
  const [chime, setChime] = useState(true);
  const [repeat, setRepeat] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    void getVoices().then(setVoices);
    const i = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = voices.find((x) => x.name === voice);
    const action: ScheduleAction =
      kind === 'tts'
        ? { kind: 'tts', text: text.trim(), voice: v?.name, lang: v?.lang }
        : { kind: 'sound', source };
    try {
      await api('/api/schedule', {
        body: {
          label: label.trim() || (kind === 'tts' ? text.slice(0, 40) : 'Sound'),
          at: new Date(at).getTime(),
          roomIds,
          action,
          chime,
          repeatDaily: repeat,
          enabled: true,
        },
      });
      setLabel('');
      setText('');
      toast('Scheduled', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <CountdownEditor />
      <section className="flex flex-col gap-3">
        <div className="vx-label">Scheduled announcements</div>
        {!schedule.length && <Empty>Nothing scheduled.</Empty>}
        <ul className="flex flex-col gap-1">
          {schedule.map((s: ScheduleItem) => (
            <li
              key={s.id}
              className={cx(
                'flex flex-wrap items-center gap-2 border border-line px-3 py-2 text-sm',
                !s.enabled && 'opacity-50',
              )}
            >
              <span className="vx-mono text-accent">
                {new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {s.label} <span className="text-xs text-muted">→ {roomNames(s.roomIds)}</span>
              </span>
              {s.enabled && s.at > now && (
                <span className="vx-mono text-xs text-muted">in {fmtCountdown(s.at - now)}</span>
              )}
              {s.repeatDaily && <Badge>daily</Badge>}
              <Badge tone={s.action.kind === 'tts' ? 'magenta' : 'cyan'}>{s.action.kind}</Badge>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void api(`/api/schedule/${s.id}/fire`, { body: {} }).then(() => toast('Fired', 'success'))
                }
              >
                Fire now
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void api(`/api/schedule/${s.id}`, {
                    method: 'PATCH',
                    body: {
                      enabled: !s.enabled,
                      ...(s.at < now && !s.enabled
                        ? { at: s.at + Math.ceil((now - s.at) / 86400000) * 86400000 }
                        : {}),
                    },
                  })
                }
              >
                {s.enabled ? 'Disable' : 'Enable'}
              </Button>
              <Button
                size="sm"
                variant="danger"
                icon="trash"
                aria-label="Delete"
                onClick={() => void api(`/api/schedule/${s.id}`, { method: 'DELETE' })}
              />
            </li>
          ))}
        </ul>
        <form onSubmit={add} className="flex flex-col gap-3 border border-line p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Label">
              <input
                className="vx-input"
                value={label}
                maxLength={80}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Lunch announcement"
              />
            </Field>
            <Field label="Time">
              <input
                className="vx-input"
                type="datetime-local"
                value={at}
                onChange={(e) => setAt(e.target.value)}
                required
              />
            </Field>
          </div>
          <div className="flex gap-2">
            <Button size="sm" on={kind === 'tts'} onClick={() => setKind('tts')}>
              Text-to-speech
            </Button>
            <Button size="sm" on={kind === 'sound'} onClick={() => setKind('sound')}>
              Sound / clip
            </Button>
          </div>
          {kind === 'tts' ? (
            <>
              <textarea
                className="vx-input"
                value={text}
                maxLength={2000}
                required
                onChange={(e) => setText(e.target.value)}
                placeholder="Lunch is served in the cafeteria on floor 1."
              />
              <select
                className="vx-input"
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
                aria-label="Voice"
              >
                <option value="">Default voice</option>
                {voices.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </>
          ) : (
            <select
              className="vx-input"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              aria-label="Sound"
            >
              {sounds.map((s) => (
                <option key={s.id} value={s.source}>
                  {s.label}
                </option>
              ))}
              {Object.entries(BUILTIN_LABELS).map(([k, v]) => (
                <option key={k} value={`builtin:${k}`}>
                  Built-in: {v}
                </option>
              ))}
            </select>
          )}
          <Field label="Rooms">
            <RoomPicker value={roomIds} onChange={setRoomIds} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Switch label="Chime before (TTS)" checked={chime} onChange={setChime} />
            <Switch label="Repeat daily" checked={repeat} onChange={setRepeat} />
          </div>
          <Button type="submit" icon="plus" disabled={kind === 'tts' && !text.trim()}>
            Schedule
          </Button>
          <p className="text-xs text-muted">
            Scheduled items are executed by the server on the room laptops — they fire even if this console is
            closed.
          </p>
        </form>
      </section>
    </div>
  );
}

function CountdownEditor() {
  const cd = useConsole((s) => s.countdown);
  const [draft, setDraft] = useState<Countdown | null>(cd);
  const [end, setEnd] = useState(() => toLocalInput(cd?.endsAt ?? Date.now() + 24 * 3600_000));
  const [now, setNow] = useState(Date.now());
  useEffect(() => setDraft(cd), [cd]);
  useEffect(() => {
    const i = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);
  if (!draft) return null;
  const save = (p: Partial<Countdown>) =>
    void api('/api/countdown', { method: 'PUT', body: p })
      .then(() => toast('Countdown saved', 'success', 1500))
      .catch((e: Error) => toast(e.message, 'error'));

  return (
    <section className="flex flex-col gap-3 border border-line p-3">
      <div className="flex items-center gap-3">
        <div className="vx-label flex-1">Event countdown</div>
        {cd?.endsAt && (
          <span className="vx-mono text-2xl text-accent vx-glow-text">{fmtCountdown(cd.endsAt - now)}</span>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Label">
          <input
            className="vx-input"
            value={draft.label}
            maxLength={80}
            onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          />
        </Field>
        <Field label="Ends at">
          <input
            className="vx-input"
            type="datetime-local"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </Field>
      </div>
      <Switch
        label="Announce milestones via TTS in rooms"
        checked={draft.announce}
        onChange={(v) => setDraft({ ...draft, announce: v })}
      />
      <Field label="Announce at (minutes left, comma separated)">
        <input
          className="vx-input vx-mono"
          defaultValue={draft.announceAt.join(', ')}
          onBlur={(e) =>
            setDraft({
              ...draft,
              announceAt: e.target.value
                .split(/[,\s]+/)
                .map(Number)
                .filter((n) => Number.isInteger(n) && n > 0),
            })
          }
        />
      </Field>
      <Field
        label="Message template"
        hint="{left} becomes e.g. “1 hour”, “30 minutes”; {label} is the countdown label."
      >
        <input
          className="vx-input"
          value={draft.template}
          maxLength={200}
          onChange={(e) => setDraft({ ...draft, template: e.target.value })}
        />
      </Field>
      <Field label="Rooms">
        <RoomPicker value={draft.roomIds} onChange={(roomIds) => setDraft({ ...draft, roomIds })} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          icon="check"
          onClick={() =>
            save({
              label: draft.label,
              endsAt: new Date(end).getTime(),
              announce: draft.announce,
              announceAt: draft.announceAt,
              template: draft.template,
              roomIds: draft.roomIds,
            })
          }
        >
          Start / update countdown
        </Button>
        {cd?.endsAt && (
          <Button variant="ghost" onClick={() => save({ endsAt: null })}>
            Stop countdown
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() =>
            consoleCtl.speak(
              draft.template.replaceAll('{left}', '30 minutes').replaceAll('{label}', draft.label),
              { chime: true },
            )
          }
        >
          Test announcement
        </Button>
      </div>
    </section>
  );
}

// ───────────────────────────── recordings ─────────────────────────────

export function RecordingsModal() {
  const recs = useConsole((s) => s.recordings);
  const [urls, setUrls] = useState<Record<number, string>>({});
  useEffect(() => () => Object.values(urls).forEach((u) => URL.revokeObjectURL(u)), [urls]);
  const load = async (r: Recording) => {
    const blob = await api<Blob>(`/api/recordings/${r.id}/file`);
    setUrls((u) => ({ ...u, [r.id]: URL.createObjectURL(blob) }));
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted">
        Enable “Record broadcasts” in the mixer to capture every on-air session (program mix, webm/opus).
      </p>
      {!recs.length && <Empty>No recordings yet.</Empty>}
      {recs.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 border border-line p-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="vx-mono">{new Date(r.startedAt).toLocaleString()}</span>
            <Badge>{Math.round(r.durationMs / 1000)} s</Badge>
            <Badge>{(r.bytes / 1024 / 1024).toFixed(1)} MB</Badge>
            <span className="text-xs text-muted">
              by {r.createdBy} → {roomNames(r.roomIds)}
            </span>
            <span className="flex-1" />
            {!urls[r.id] && (
              <Button size="sm" icon="play" onClick={() => void load(r)}>
                Load
              </Button>
            )}
            <Button
              size="sm"
              variant="danger"
              icon="trash"
              aria-label="Delete"
              onClick={() =>
                confirm('Delete recording?') && void api(`/api/recordings/${r.id}`, { method: 'DELETE' })
              }
            />
          </div>
          {urls[r.id] && (
            <div className="flex items-center gap-2">
              <audio controls src={urls[r.id]} className="h-8 flex-1" />
              <a
                className="vx-btn vx-ghost !min-h-[28px] !text-[11px]"
                href={urls[r.id]}
                download={r.filename}
              >
                Download
              </a>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ───────────────────────────── audit ─────────────────────────────

export function AuditModal() {
  const audit = useConsole((s) => s.audit);
  const [q, setQ] = useState('');
  useEffect(() => void consoleCtl.refetch('audit'), []);
  const rows = audit.filter(
    (a) =>
      !q ||
      `${a.actor} ${a.action} ${a.target ?? ''} ${JSON.stringify(a.details ?? {})}`
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  const tone = (action: string) =>
    action.includes('emergency') || action.includes('failed')
      ? 'red'
      : action.startsWith('broadcast')
        ? 'magenta'
        : action.includes('password')
          ? 'amber'
          : action.startsWith('room.join')
            ? 'green'
            : 'muted';
  return (
    <div className="flex flex-col gap-3">
      <input
        className="vx-input"
        placeholder="Filter (e.g. broadcast, Room 2, password)…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="overflow-x-auto">
        <table className="w-full vx-mono text-[11px]">
          <thead className="text-left text-faint">
            <tr>
              <th className="py-1 pr-3 font-normal">Time</th>
              <th className="pr-3 font-normal">Who</th>
              <th className="pr-3 font-normal">Action</th>
              <th className="pr-3 font-normal">Target</th>
              <th className="font-normal">Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} className="border-t border-line align-top">
                <td className="py-1 pr-3 whitespace-nowrap text-muted">
                  {new Date(a.ts).toLocaleTimeString()}
                </td>
                <td className="pr-3 whitespace-nowrap">
                  {a.actor.startsWith('room:')
                    ? (useConsole.getState().rooms.find((r) => `room:${r.id}` === a.actor)?.name ?? a.actor)
                    : a.actor}
                </td>
                <td className="pr-3 whitespace-nowrap">
                  <Badge tone={tone(a.action)}>{a.action}</Badge>
                </td>
                <td className="pr-3">{a.target}</td>
                <td className="text-muted break-all">
                  {a.details
                    ? Object.entries(a.details)
                        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
                        .join(' · ')
                    : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <Empty>No entries.</Empty>}
      </div>
    </div>
  );
}

// ───────────────────────────── health ─────────────────────────────

export function HealthModal() {
  const s = useConsole();
  const rows = s.rooms.map((r) => {
    const status = roomStatus(s, r.id);
    const link = s.linkStats[r.id];
    const rs = s.roomStats[r.id];
    const p = s.presence[r.id];
    const loss =
      link?.fractionLost != null
        ? link.fractionLost * 100
        : rs?.stats.packetsLost != null && rs.stats.packetsReceived
          ? (rs.stats.packetsLost / (rs.stats.packetsLost + rs.stats.packetsReceived)) * 100
          : null;
    const rtt = link?.rttMs ?? null;
    const problems: string[] = [];
    if (status === 'offline') problems.push('offline');
    if (rs && !rs.stats.audioUnlocked) problems.push('needs tap');
    if (rs && !rs.stats.visible) problems.push('tab hidden');
    if (loss != null && loss > 2) problems.push('packet loss');
    if (rtt != null && rtt > 150) problems.push('high RTT');
    if (rs?.stats.battery && rs.stats.battery.level < 0.2 && !rs.stats.battery.charging)
      problems.push('low battery');
    if (status !== 'offline' && link?.transport && link.transport !== 'webrtc')
      problems.push('fallback transport');
    return { r, status, link, rs, p, loss, rtt, problems };
  });
  const grade = (problems: string[], status: string) =>
    status === 'offline' || problems.includes('needs tap') ? 'red' : problems.length ? 'amber' : 'green';
  const n = (v: number | null | undefined, d = 0) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2 vx-mono text-xs">
        <Badge tone="green">
          {rows.filter((x) => grade(x.problems, x.status) === 'green').length} healthy
        </Badge>
        <Badge tone="amber">
          {rows.filter((x) => grade(x.problems, x.status) === 'amber').length} degraded
        </Badge>
        <Badge tone="red">{rows.filter((x) => grade(x.problems, x.status) === 'red').length} down</Badge>
        <Badge>server link: {s.socketStatus}</Badge>
        <Badge>server rtt: {n(consoleCtl.socket?.clock.lastRtt, 0)} ms</Badge>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full vx-mono text-[11px]">
          <thead className="text-left text-faint">
            <tr>
              {[
                'Room',
                'Status',
                'Transport',
                'ICE',
                'RTT',
                'Jitter',
                'Loss %',
                'kbps',
                'Buffer',
                'Seen',
                'Alerts',
                '',
              ].map((h) => (
                <th key={h} className="py-1 pr-3 font-normal whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ r, status, link, rs, p, loss, rtt, problems }) => (
              <tr key={r.id} className="border-t border-line">
                <td className="py-1.5 pr-3 whitespace-nowrap">
                  <span
                    className={cx(
                      'vx-dot mr-2 inline-block',
                      { red: 'err', amber: 'warn', green: 'on' }[grade(problems, status)],
                    )}
                  />
                  {r.name}
                </td>
                <td className="pr-3">{status}</td>
                <td className="pr-3">{rs?.stats.transport ?? link?.transport ?? '—'}</td>
                <td className="pr-3">{link?.iceState ?? '—'}</td>
                <td className={cx('pr-3', rtt != null && rtt > 150 && 'text-amber')}>{n(rtt, 1)}</td>
                <td className="pr-3">{n(link?.jitterMs ?? rs?.stats.jitterMs, 1)}</td>
                <td className={cx('pr-3', loss != null && loss > 2 && 'text-amber')}>{n(loss, 2)}</td>
                <td className="pr-3">{n(link?.bitrateKbps ?? rs?.stats.bitrateKbps)}</td>
                <td className="pr-3">{n(rs?.stats.playoutMs)}</td>
                <td className="pr-3 whitespace-nowrap">
                  {p?.online
                    ? rs
                      ? `${Math.round((Date.now() - rs.at) / 1000)}s`
                      : 'now'
                    : p?.since
                      ? new Date(p.since).toLocaleTimeString()
                      : 'never'}
                </td>
                <td className="pr-3 text-amber">{problems.join(', ')}</td>
                <td>
                  {p?.online && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="refresh"
                      aria-label={`Re-link ${r.name}`}
                      onClick={() => consoleCtl.reconnectRoom(r.id)}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">
        “needs tap”: the room laptop’s browser blocked audio — someone must tap its screen once. “fallback
        transport”: WebRTC couldn’t connect (UDP blocked or client isolation); audio flows over WebSocket
        instead. See docs/NETWORK.md.
      </p>
    </div>
  );
}

// ───────────────────────────── operators ─────────────────────────────

export function UsersModal() {
  const users = useConsole((s) => s.users);
  const me = useConsole((s) => s.user);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'operator' | 'owner'>('operator');
  const [allowed, setAllowed] = useState<number[]>([]);
  useEffect(() => void consoleCtl.refetch('users'), []);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/users', {
        body: { username, password, role, allowedRoomIds: allowed.length ? allowed : null },
      });
      setUsername('');
      setPassword('');
      setAllowed([]);
      toast('Account created', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        Operators can broadcast and adjust live room controls, but only to their allowed rooms. Owners manage
        rooms, passwords and accounts.
      </p>
      <ul className="flex flex-col gap-2">
        {users.map((u: User) => (
          <li key={u.id} className="flex flex-col gap-2 border border-line p-3">
            <div className="flex items-center gap-2">
              <span className="flex-1 font-semibold">{u.username}</span>
              <Badge tone={u.role === 'owner' ? 'magenta' : 'cyan'}>{u.role}</Badge>
              {u.id !== me?.id && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const pw = prompt(`New password for ${u.username} (min 8 chars):`);
                      if (pw)
                        void api(`/api/users/${u.id}`, { method: 'PATCH', body: { password: pw } }).then(
                          () => toast('Password changed', 'success'),
                          (e: Error) => toast(e.message, 'error'),
                        );
                    }}
                  >
                    Reset password
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    icon="trash"
                    aria-label="Delete"
                    onClick={() =>
                      confirm(`Delete ${u.username}?`) &&
                      void api(`/api/users/${u.id}`, { method: 'DELETE' }).catch((e: Error) =>
                        toast(e.message, 'error'),
                      )
                    }
                  />
                </>
              )}
            </div>
            {u.role === 'operator' && (
              <RoomPicker
                value={u.allowedRoomIds ?? []}
                emptyLabel="All rooms"
                onChange={(ids) =>
                  void api(`/api/users/${u.id}`, {
                    method: 'PATCH',
                    body: { allowedRoomIds: ids.length ? ids : null },
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={create} className="flex flex-col gap-3 border border-line p-3">
        <div className="vx-label">New account</div>
        <div className="grid gap-3 sm:grid-cols-3">
          <input
            className="vx-input"
            placeholder="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            minLength={2}
            autoComplete="off"
          />
          <input
            className="vx-input"
            placeholder="password (8+)"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
          />
          <select
            className="vx-input"
            value={role}
            onChange={(e) => setRole(e.target.value as 'operator' | 'owner')}
            aria-label="Role"
          >
            <option value="operator">operator</option>
            <option value="owner">owner</option>
          </select>
        </div>
        {role === 'operator' && (
          <Field label="Allowed rooms">
            <RoomPicker value={allowed} onChange={setAllowed} />
          </Field>
        )}
        <Button type="submit" icon="plus">
          Create
        </Button>
      </form>
    </div>
  );
}

// ───────────────────────────── calibration ─────────────────────────────

export function CalibrateModal() {
  const rooms = useConsole((s) => s.rooms);
  const [ids, setIds] = useState<number[]>(() => useConsole.getState().selection.slice(0, 2));
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        For spaces where two rooms are heard at once (hallways, open doors): stand where both are audible,
        play the click train and raise the delay on the room that sounds <b>earlier</b> until the clicks merge
        into one.
      </p>
      <RoomPicker value={ids} onChange={setIds} emptyLabel="(pick rooms)" />
      <Button icon="target" disabled={!ids.length} onClick={() => consoleCtl.calibrationClicks(ids)}>
        Play 8 clicks (1/s)
      </Button>
      {rooms
        .filter((r) => ids.includes(r.id))
        .map((r) => (
          <Slider
            key={r.id}
            label={`${r.name} delay`}
            value={r.delayMs}
            min={0}
            max={500}
            onChange={(v) => void consoleCtl.patchRoom(r.id, { delayMs: v })}
            format={(v) => `${v} ms`}
          />
        ))}
    </div>
  );
}
