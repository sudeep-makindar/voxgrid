import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import type { PublicRoom, RoomAuthResponse } from '@voxgrid/shared';
import { api, ApiError } from '../lib/api';
import { storage } from '../lib/storage';
import { Backdrop } from '../ui/viz';
import { Button, Field } from '../ui/primitives';
import { Icon } from '../ui/Icon';
import { RoomReceiver, type ReceiverSnapshot } from './receiver';
import { Kiosk } from './Kiosk';

const SESSION_KEY = 'voxgrid.room.session';
interface RoomSession {
  token: string;
  room: PublicRoom;
}

type Phase = 'login' | 'joining' | 'unlock' | 'kiosk';

export default function RoomApp() {
  const { slug } = useParams();
  const loc = useLocation();
  const nav = useNavigate();
  const [session, setSession] = useState<RoomSession | null>(() =>
    storage.get<RoomSession | null>(SESSION_KEY, null),
  );
  const [phase, setPhase] = useState<Phase>(session ? 'joining' : 'login');
  const [notice, setNotice] = useState<string | null>(null);
  const [snap, setSnap] = useState<ReceiverSnapshot | null>(null);
  const receiver = useRef<RoomReceiver | null>(null);

  useEffect(() => {
    document.title = session ? `${session.room.name} · VOXGRID` : 'Join room · VOXGRID';
  }, [session]);

  const signOut = useCallback((reason: string | null) => {
    receiver.current?.destroy();
    receiver.current = null;
    storage.remove(SESSION_KEY);
    setSession(null);
    setSnap(null);
    setPhase('login');
    setNotice(reason);
  }, []);

  // magic link: /room/join#magic=TOKEN
  useEffect(() => {
    const m = loc.hash.match(/magic=([A-Za-z0-9_-]+)/);
    if (!m) return;
    history.replaceState(null, '', '/room/join');
    setPhase('joining');
    api<RoomAuthResponse>('/api/room-auth/magic', { body: { token: m[1] }, auth: 'none' })
      .then((r) => {
        storage.set(SESSION_KEY, r);
        setSession(r);
        nav(`/room/${r.room.slug}`, { replace: true });
      })
      .catch((e: Error) => {
        setPhase('login');
        setNotice(e.message);
      });
  }, [loc.hash, nav]);

  // session → receiver
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setPhase('joining');
    (async () => {
      try {
        await api('/api/room-auth/me', { auth: { bearer: session.token } });
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          if (!cancelled)
            signOut('Your room session is no longer valid (password changed?). Please sign in again.');
          return;
        }
        // server unreachable: continue, the socket keeps retrying
      }
      if (cancelled) return;
      const r = new RoomReceiver(session.token, (reason) => signOut(reason));
      receiver.current = r;
      (window as unknown as { __vxReceiver: RoomReceiver }).__vxReceiver = r; // debug / e2e handle
      r.subscribe(setSnap);
      r.start();
      const auto = await r.tryAutoUnlock();
      if (!cancelled) setPhase(auto ? 'kiosk' : 'unlock');
    })();
    return () => {
      cancelled = true;
      receiver.current?.destroy();
      receiver.current = null;
    };
  }, [session, signOut]);

  const activate = async () => {
    try {
      await receiver.current?.unlock();
      void document.documentElement.requestFullscreen?.().catch(() => {});
      setPhase('kiosk');
    } catch (e) {
      setNotice(`Audio could not start: ${(e as Error).message}`);
    }
  };

  return (
    <div className="relative h-full overflow-hidden">
      <Backdrop />
      <AnimatePresence mode="wait">
        {phase === 'login' && (
          <motion.div key="login" className="relative z-10 h-full" exit={{ opacity: 0 }}>
            <RoomLogin
              initialSlug={slug}
              notice={notice}
              onJoined={(s) => {
                storage.set(SESSION_KEY, s);
                setNotice(null);
                setSession(s);
                if (slug !== s.room.slug) nav(`/room/${s.room.slug}`, { replace: true });
              }}
            />
          </motion.div>
        )}
        {phase === 'joining' && (
          <motion.div
            key="joining"
            className="relative z-10 flex h-full items-center justify-center"
            exit={{ opacity: 0 }}
          >
            <div className="vx-label animate-pulse">Linking to VOXGRID…</div>
          </motion.div>
        )}
        {phase === 'unlock' && session && (
          <motion.button
            key="unlock"
            type="button"
            className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-8 text-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 1.05 }}
            onClick={() => void activate()}
            autoFocus
          >
            <div className="vx-label">{session.room.name}</div>
            <div className="relative flex h-56 w-56 items-center justify-center">
              <span className="absolute inset-0 rounded-full border-2 border-accent/60 vx-ring" />
              <span
                className="absolute inset-0 rounded-full border border-magenta/40 vx-ring"
                style={{ animationDelay: '1.2s' }}
              />
              <span className="flex h-40 w-40 items-center justify-center rounded-full bg-accent/10 shadow-[0_0_60px_var(--accent)]">
                <Icon name="speaker" size={64} className="text-accent" />
              </span>
            </div>
            <div className="vx-display vx-glow-text text-3xl font-black sm:text-5xl">
              TAP TO ACTIVATE AUDIO
            </div>
            <div className="max-w-md px-6 text-sm text-muted">
              Browsers only allow sound after a tap. Once activated this screen stays in a calm kiosk mode and
              reconnects by itself.
            </div>
          </motion.button>
        )}
        {phase === 'kiosk' && snap && receiver.current && (
          <motion.div
            key="kiosk"
            className="relative z-10 h-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <Kiosk snap={snap} receiver={receiver.current} onLeave={() => signOut(null)} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function RoomLogin({
  initialSlug,
  notice,
  onJoined,
}: {
  initialSlug?: string;
  notice: string | null;
  onJoined: (s: RoomSession) => void;
}) {
  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  const [slug, setSlug] = useState(initialSlug ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let t: number | undefined;
    const load = () =>
      api<PublicRoom[]>('/api/public/rooms', { auth: 'none' })
        .then((r) => {
          setRooms(r);
          setErr(null);
          setSlug((s) => s || r[0]?.slug || '');
        })
        .catch(() => {
          setErr(
            'Cannot reach the VOXGRID server. Check that this laptop is on the same network — retrying…',
          );
          t = window.setTimeout(load, 3000);
        });
    load();
    return () => clearTimeout(t);
  }, []);

  const room = rooms?.find((r) => r.slug === slug);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<RoomAuthResponse>('/api/room-auth/login', {
        body: { slug: room.slug, password },
        auth: 'none',
      });
      onJoined(r);
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center p-4">
      <motion.form
        onSubmit={submit}
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        className="vx-glass w-full max-w-md"
      >
        <div className="flex flex-col gap-5 p-7">
          <div>
            <div className="vx-display vx-glow-text text-2xl font-black">VOXGRID</div>
            <div className="vx-label mt-1">Room receiver · join</div>
          </div>
          {notice && (
            <div className="border border-amber/50 bg-amber/10 px-3 py-2 text-sm text-amber">{notice}</div>
          )}
          <Field label="Room">
            <select
              className="vx-input"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              disabled={!rooms}
            >
              {!rooms && <option>Loading rooms…</option>}
              {rooms?.map((r) => (
                <option key={r.id} value={r.slug}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
          {room?.passwordEnabled !== false && (
            <Field label="Room password" hint="Ask the organizer, or scan the room's QR magic link.">
              <input
                className="vx-input vx-mono"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="e.g. ember-falcon-4821"
                autoFocus
              />
            </Field>
          )}
          {err && <div className="text-sm text-red">{err}</div>}
          <Button type="submit" disabled={!room || busy} icon="link" className="!min-h-[44px]">
            {busy ? 'Joining…' : 'Join room'}
          </Button>
        </div>
      </motion.form>
    </div>
  );
}
