import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ROOM_COLORS, type MagicToken, type NetworkInfo, type Room } from '@voxgrid/shared';
import { api } from '../../lib/api';
import { useConsole, toast } from '../store';
import { Badge, Button, Empty, Field, cx } from '../../ui/primitives';
import { Icon } from '../../ui/Icon';

export function QR({ text, size = 200 }: { text: string; size?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    void QRCode.toDataURL(text, {
      margin: 1,
      width: size * 2,
      color: { dark: '#05060a', light: '#ffffff' },
      errorCorrectionLevel: 'M',
    }).then(setUrl);
  }, [text, size]);
  return url ? (
    <img src={url} width={size} height={size} alt={`QR code for ${text}`} className="border-4 border-white" />
  ) : (
    <div style={{ width: size, height: size }} />
  );
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).then(
    () => toast('Copied', 'success', 1200),
    () => prompt('Copy this:', text),
  );
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {ROOM_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={`Color ${c}`}
          aria-pressed={value === c}
          onClick={() => onChange(c)}
          className={cx(
            'h-6 w-6 border-2 transition-transform',
            value === c ? 'scale-110 border-text' : 'border-transparent',
          )}
          style={{ background: c, boxShadow: value === c ? `0 0 10px ${c}` : 'none' }}
        />
      ))}
      <input
        type="color"
        aria-label="Custom color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-6 w-8 cursor-pointer border border-line bg-transparent"
      />
    </div>
  );
}

export function RoomPicker({
  value,
  onChange,
  emptyLabel = 'All rooms',
}: {
  value: number[];
  onChange: (v: number[]) => void;
  emptyLabel?: string;
}) {
  const rooms = useConsole((s) => s.rooms);
  const sel = new Set(value);
  return (
    <div className="flex flex-wrap gap-1">
      <button
        type="button"
        className={cx(
          'border px-2 py-1 text-xs',
          value.length === 0 ? 'border-accent text-accent' : 'border-line text-muted',
        )}
        onClick={() => onChange([])}
      >
        {emptyLabel}
      </button>
      {rooms.map((r) => (
        <button
          key={r.id}
          type="button"
          aria-pressed={sel.has(r.id)}
          onClick={() => onChange(sel.has(r.id) ? value.filter((x) => x !== r.id) : [...value, r.id])}
          className={cx('border px-2 py-1 text-xs', sel.has(r.id) ? 'text-text' : 'border-line text-muted')}
          style={sel.has(r.id) ? { borderColor: r.color, background: `${r.color}22` } : undefined}
        >
          {r.name}
        </button>
      ))}
    </div>
  );
}

function PasswordReveal({ password, room }: { password: string; room: Room }) {
  return (
    <div className="flex flex-col gap-2 border border-green/50 bg-green/10 p-3">
      <div className="text-xs text-green">New password for {room.name} — shown only now:</div>
      <div className="flex items-center gap-2">
        <code className="vx-mono flex-1 text-lg text-text select-all">{password}</code>
        <Button size="sm" icon="copy" onClick={() => copy(password)}>
          Copy
        </Button>
      </div>
    </div>
  );
}

function RoomRow({
  room,
  index,
  count,
  focus,
}: {
  room: Room;
  index: number;
  count: number;
  focus: boolean;
}) {
  const groups = useConsole((s) => s.groups);
  const rooms = useConsole((s) => s.rooms);
  const [open, setOpen] = useState(focus);
  const [name, setName] = useState(room.name);
  const [custom, setCustom] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const patch = (p: Partial<Room>) =>
    api(`/api/rooms/${room.id}`, { method: 'PATCH', body: p }).catch((e: Error) => toast(e.message, 'error'));

  const pw = async (
    body: { mode: 'generate' } | { mode: 'custom'; password: string } | { mode: 'disable' },
  ) => {
    if (
      body.mode !== 'generate' &&
      !confirm(
        `${body.mode === 'disable' ? 'Disable' : 'Change'} the password for ${room.name}? The room laptop will be signed out.`,
      )
    )
      return;
    try {
      const r = await api<{ password: string | null }>(`/api/rooms/${room.id}/password`, { body });
      setRevealed(r.password);
      setCustom('');
      toast(
        body.mode === 'disable'
          ? 'Password disabled — anyone can join this room'
          : 'Password rotated — room signed out',
        'success',
      );
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const move = (dir: -1 | 1) => {
    const ids = rooms.map((r) => r.id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    void api('/api/rooms/reorder', { body: { ids } });
  };

  return (
    <li className="border border-line">
      <div className="flex items-center gap-2 px-3 py-2">
        <span className="h-3 w-3 shrink-0" style={{ background: room.color }} />
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-sm"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {room.name} <span className="vx-mono text-[11px] text-faint">/room/{room.slug}</span>
        </button>
        {!room.passwordEnabled && <Badge tone="amber">no password</Badge>}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Move up"
          disabled={index === 0}
          onClick={() => move(-1)}
        >
          ↑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Move down"
          disabled={index === count - 1}
          onClick={() => move(1)}
        >
          ↓
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon="chevron"
          aria-label="Expand"
          onClick={() => setOpen(!open)}
          className={open ? 'rotate-90' : ''}
        />
      </div>
      {open && (
        <div className="flex flex-col gap-3 border-t border-line p-3">
          <div className="flex gap-2">
            <input
              className="vx-input flex-1"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              aria-label="Room name"
            />
            <Button
              size="sm"
              disabled={!name.trim() || name === room.name}
              onClick={() => void patch({ name: name.trim() })}
            >
              Rename
            </Button>
          </div>
          <ColorPicker value={room.color} onChange={(c) => void patch({ color: c })} />
          {groups.length > 0 && (
            <Field label="Groups / floors">
              <div className="flex flex-wrap gap-1">
                {groups.map((g) => {
                  const on = room.groupIds.includes(g.id);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        void patch({
                          groupIds: on ? room.groupIds.filter((x) => x !== g.id) : [...room.groupIds, g.id],
                        })
                      }
                      className={cx('border px-2 py-1 text-xs', on ? 'text-text' : 'border-line text-muted')}
                      style={on ? { borderColor: g.color, background: `${g.color}22` } : undefined}
                    >
                      {g.name}
                    </button>
                  );
                })}
              </div>
            </Field>
          )}
          <Field label="Password">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon="refresh" onClick={() => void pw({ mode: 'generate' })}>
                {room.passwordEnabled ? 'Rotate (generate)' : 'Generate'}
              </Button>
              <input
                className="vx-input vx-mono !min-h-[28px] !w-44 !text-xs"
                placeholder="custom password"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
              <Button
                size="sm"
                disabled={custom.length < 4}
                onClick={() => void pw({ mode: 'custom', password: custom })}
              >
                Set
              </Button>
              {room.passwordEnabled && (
                <Button size="sm" variant="warn" onClick={() => void pw({ mode: 'disable' })}>
                  Disable
                </Button>
              )}
            </div>
          </Field>
          {revealed && <PasswordReveal password={revealed} room={room} />}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              icon="qr"
              onClick={() => useConsole.setState({ modal: 'share', modalArg: room.id })}
            >
              Magic link / QR
            </Button>
            <span className="flex-1" />
            <Button
              size="sm"
              variant="danger"
              icon="trash"
              onClick={() =>
                confirm(`Delete ${room.name}? Its laptop will be disconnected.`) &&
                void api(`/api/rooms/${room.id}`, { method: 'DELETE' })
              }
            >
              Delete
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function RoomsManager() {
  const rooms = useConsole((s) => s.rooms);
  const focusId = useConsole((s) => s.modalArg);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ room: Room; password: string } | null>(null);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      setCreated(await api<{ room: Room; password: string }>('/api/rooms', { body: { name: name.trim() } }));
      setName('');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={create} className="flex gap-2">
        <input
          className="vx-input flex-1"
          placeholder="New room name (e.g. Lab 204)"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" icon="plus" disabled={!name.trim()}>
          Add room
        </Button>
      </form>
      {created && <PasswordReveal password={created.password} room={created.room} />}
      <ul className="flex flex-col gap-2">
        {rooms.map((r, i) => (
          <RoomRow key={r.id} room={r} index={i} count={rooms.length} focus={r.id === focusId} />
        ))}
      </ul>
      <div className="flex justify-end">
        <Button variant="ghost" icon="layers" onClick={() => useConsole.setState({ modal: 'groups' })}>
          Edit groups / floors
        </Button>
      </div>
    </div>
  );
}

export function GroupsManager() {
  const groups = useConsole((s) => s.groups);
  const [name, setName] = useState('');
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await api('/api/groups', { body: { name: name.trim() } }).catch((err: Error) =>
      toast(err.message, 'error'),
    );
    setName('');
  };
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={create} className="flex gap-2">
        <input
          className="vx-input flex-1"
          placeholder='New group (e.g. "Floor 2")'
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" icon="plus" disabled={!name.trim()}>
          Add group
        </Button>
      </form>
      {!groups.length && (
        <Empty>
          No groups yet. Groups let you toggle a whole floor with one click. A room can be in several groups.
        </Empty>
      )}
      {groups.map((g) => (
        <div key={g.id} className="flex flex-col gap-2 border border-line p-3">
          <div className="flex items-center gap-2">
            <input
              className="vx-input !min-h-[30px] flex-1"
              defaultValue={g.name}
              aria-label="Group name"
              onBlur={(e) =>
                e.target.value.trim() &&
                e.target.value !== g.name &&
                void api(`/api/groups/${g.id}`, { method: 'PATCH', body: { name: e.target.value.trim() } })
              }
            />
            <Button
              size="sm"
              variant="danger"
              icon="trash"
              aria-label={`Delete ${g.name}`}
              onClick={() =>
                confirm(`Delete group ${g.name}?`) && void api(`/api/groups/${g.id}`, { method: 'DELETE' })
              }
            />
          </div>
          <ColorPicker
            value={g.color}
            onChange={(c) => void api(`/api/groups/${g.id}`, { method: 'PATCH', body: { color: c } })}
          />
          <RoomPicker
            value={g.roomIds}
            emptyLabel="(none)"
            onChange={(roomIds) => void api(`/api/groups/${g.id}`, { method: 'PATCH', body: { roomIds } })}
          />
        </div>
      ))}
    </div>
  );
}

export function ShareRoom() {
  const roomId = useConsole((s) => s.modalArg);
  const rooms = useConsole((s) => s.rooms);
  const room = rooms.find((r) => r.id === roomId) ?? rooms[0];
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [tokens, setTokens] = useState<MagicToken[]>([]);
  const [magic, setMagic] = useState<string | null>(null);
  const [hours, setHours] = useState(72);

  useEffect(() => {
    void api<NetworkInfo>('/api/network').then(setNet);
  }, []);
  const loadTokens = () => room && void api<MagicToken[]>(`/api/rooms/${room.id}/tokens`).then(setTokens);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(loadTokens, [room?.id]);

  if (!room) return <Empty>No rooms.</Empty>;
  const roomUrl = net ? `${net.roomUrl}/${room.slug}` : '';

  const create = async () => {
    try {
      const r = await api<{ url: string }>(`/api/rooms/${room.id}/tokens`, {
        body: { label: room.name, expiresInHours: hours },
      });
      setMagic(r.url);
      loadTokens();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <select
        className="vx-input"
        value={room.id}
        onChange={(e) => useConsole.setState({ modalArg: Number(e.target.value) })}
        aria-label="Room"
      >
        {rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="vx-label">Room page (needs password)</div>
          {roomUrl && <QR text={roomUrl} size={170} />}
          <button
            type="button"
            className="vx-mono text-xs break-all text-accent"
            onClick={() => copy(roomUrl)}
          >
            {roomUrl}
          </button>
        </div>
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="vx-label">One-time magic link (no password)</div>
          {magic ? (
            <>
              <QR text={magic} size={170} />
              <button
                type="button"
                className="vx-mono text-[10px] break-all text-accent"
                onClick={() => copy(magic)}
              >
                {magic}
              </button>
            </>
          ) : (
            <div className="flex h-[170px] flex-col items-center justify-center gap-2">
              <select
                className="vx-input !w-auto"
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
                aria-label="Expiry"
              >
                <option value={1}>expires in 1 hour</option>
                <option value={24}>expires in 24 hours</option>
                <option value={72}>expires in 3 days</option>
                <option value={0}>never expires</option>
              </select>
              <Button icon="link" onClick={() => void create()}>
                Create magic link
              </Button>
            </div>
          )}
          <p className="text-xs text-muted">
            Scan on the room laptop: it joins {room.name} instantly. Each link works once.
          </p>
        </div>
      </div>
      {tokens.length > 0 && (
        <div>
          <div className="vx-label mb-1">Issued links</div>
          <ul className="flex flex-col gap-1 vx-mono text-[11px]">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-2 border-b border-line py-1">
                <span className="flex-1 text-muted">
                  #{t.id} · {new Date(t.createdAt).toLocaleString()}
                </span>
                {t.revoked ? (
                  <Badge tone="red">revoked</Badge>
                ) : t.usedAt ? (
                  <Badge tone="green">used</Badge>
                ) : t.expiresAt && t.expiresAt < Date.now() ? (
                  <Badge>expired</Badge>
                ) : (
                  <Badge tone="cyan">active</Badge>
                )}
                {!t.revoked && !t.usedAt && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void api(`/api/tokens/${t.id}`, { method: 'DELETE' }).then(loadTokens)}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="flex items-center gap-1 text-xs text-muted">
        <Icon name="alert" size={12} /> Room laptops must be on the same network as this server.
      </p>
    </div>
  );
}
