import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { RoomReceiver, ReceiverSnapshot } from './receiver';
import { useCanvasLoop } from '../ui/viz';
import { Button, Field, Slider, cx } from '../ui/primitives';
import { Icon } from '../ui/Icon';

function useWakeLock(receiver: RoomReceiver): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (cancelled) return void lock.release();
        setActive(true);
        receiver.wakeLockActive = true;
        lock.addEventListener('release', () => {
          setActive(false);
          receiver.wakeLockActive = false;
        });
      } catch {
        setActive(false);
      }
    };
    void acquire();
    const onVis = () => document.visibilityState === 'visible' && void acquire();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release().catch(() => {});
    };
  }, [receiver]);
  return active;
}

function useClock(): string {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const i = window.setInterval(() => setT(new Date()), 1000);
    return () => clearInterval(i);
  }, []);
  return t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Hypnotic radial visualizer driven by the incoming audio. */
function Visualizer({ receiver, color }: { receiver: RoomReceiver; color: string }) {
  const freq = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const smooth = useRef(0);
  const ref = useCanvasLoop(
    (ctx, w, h, t) => {
      const a = receiver.getAnalyser();
      const cx0 = w / 2;
      const cy0 = h / 2;
      const base = Math.min(w, h) * 0.17;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(5,6,10,0.22)';
      ctx.fillRect(0, 0, w, h);
      let energy = 0;
      const bars = 120;
      const vals = new Array<number>(bars).fill(0);
      if (a) {
        if (!freq.current || freq.current.length !== a.frequencyBinCount)
          freq.current = new Uint8Array(a.frequencyBinCount);
        a.getByteFrequencyData(freq.current);
        const d = freq.current;
        const usable = Math.floor(d.length * 0.45);
        for (let i = 0; i < bars; i++) {
          const idx = Math.floor(Math.pow(i / bars, 1.7) * usable);
          vals[i] = d[idx]! / 255;
          energy += vals[i]!;
        }
        energy /= bars;
      }
      smooth.current += (energy - smooth.current) * 0.15;
      const e = smooth.current;
      const breathe = 0.5 + 0.5 * Math.sin(t / 1600);
      const r = base * (1 + e * 0.9 + breathe * 0.04);

      ctx.globalCompositeOperation = 'lighter';
      // outer halo (outside the core only)
      const g = ctx.createRadialGradient(cx0, cy0, r * 0.9, cx0, cy0, r * 1.9);
      g.addColorStop(0, color + '26');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx0, cy0, r * 1.9, 0, Math.PI * 2);
      ctx.fill();

      // radial bars (mirrored)
      ctx.lineWidth = Math.max(1.5, (Math.PI * 2 * r) / bars / 2.2);
      ctx.lineCap = 'round';
      for (let i = 0; i < bars; i++) {
        const v = vals[i]!;
        const len = 6 + v * base * 1.6;
        for (const side of [1, -1]) {
          const ang = -Math.PI / 2 + side * (i / bars) * Math.PI + t / 9000;
          const x0 = cx0 + Math.cos(ang) * (r + 8);
          const y0 = cy0 + Math.sin(ang) * (r + 8);
          const x1 = cx0 + Math.cos(ang) * (r + 8 + len);
          const y1 = cy0 + Math.sin(ang) * (r + 8 + len);
          ctx.strokeStyle =
            i % 3 === 0
              ? '#ff2bd6' +
                Math.round(80 + v * 175)
                  .toString(16)
                  .padStart(2, '0')
              : color +
                Math.round(60 + v * 195)
                  .toString(16)
                  .padStart(2, '0');
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
      }
      // rotating rings
      for (let k = 0; k < 3; k++) {
        ctx.strokeStyle = (k === 1 ? '#8b5cf6' : color) + '55';
        ctx.lineWidth = 1;
        ctx.setLineDash([4 + k * 6, 10 + k * 4]);
        ctx.lineDashOffset = (t / (30 + k * 20)) * (k % 2 ? -1 : 1);
        ctx.beginPath();
        ctx.arc(cx0, cy0, r * (2.1 + k * 0.45) + e * 30, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.globalCompositeOperation = 'source-over';
      // dark core keeps the room name readable; glowing rim pulses with the audio
      const inner = ctx.createRadialGradient(cx0, cy0, 0, cx0, cy0, r);
      inner.addColorStop(0, 'rgba(5,6,10,0.96)');
      inner.addColorStop(0.85, 'rgba(8,10,18,0.92)');
      inner.addColorStop(1, color + '55');
      ctx.fillStyle = inner;
      ctx.beginPath();
      ctx.arc(cx0, cy0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 + e * 6;
      ctx.shadowColor = color;
      ctx.shadowBlur = 18 + e * 40;
      ctx.beginPath();
      ctx.arc(cx0, cy0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    },
    [receiver, color],
  );
  return <canvas ref={ref} className="absolute inset-0 h-full w-full" aria-hidden="true" />;
}

const fmt = (v: number | null, unit: string, d = 0) =>
  v === null || !Number.isFinite(v) ? '—' : `${v.toFixed(d)}${unit}`;

export function Kiosk({
  snap,
  receiver,
  onLeave,
}: {
  snap: ReceiverSnapshot;
  receiver: RoomReceiver;
  onLeave: () => void;
}) {
  const clock = useClock();
  const wake = useWakeLock(receiver);
  const [panel, setPanel] = useState(false);
  const [sinks, setSinks] = useState<MediaDeviceInfo[]>([]);
  const [flash, setFlash] = useState(false);
  const [idleUi, setIdleUi] = useState(false);
  const color = snap.room?.color ?? '#22e5ff';

  // identify flash
  useEffect(() => {
    if (!snap.identifyAt) return;
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), 2500);
    return () => clearTimeout(t);
  }, [snap.identifyAt]);

  // hide cursor + controls when idle
  useEffect(() => {
    let t: number | undefined;
    const wake2 = () => {
      setIdleUi(false);
      clearTimeout(t);
      t = window.setTimeout(() => setIdleUi(true), 5000);
    };
    wake2();
    window.addEventListener('pointermove', wake2);
    window.addEventListener('pointerdown', wake2);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointermove', wake2);
      window.removeEventListener('pointerdown', wake2);
    };
  }, []);

  const loadSinks = async () => setSinks(await receiver.listSinks());
  useEffect(() => {
    if (panel) void loadSinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  const connected = snap.status === 'open';
  const live = connected && snap.receiving;
  const statusText = !connected
    ? snap.status === 'reconnecting'
      ? 'Reconnecting…'
      : 'Connecting…'
    : snap.speaking
      ? 'Announcement'
      : live
        ? 'Live'
        : snap.consoles.length
          ? 'Standby · ready'
          : 'Standby · waiting for console';

  return (
    <div className={cx('relative h-full w-full overflow-hidden', idleUi && 'cursor-none')}>
      <Visualizer receiver={receiver} color={color} />

      {/* center title */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <motion.div
          className="vx-display font-black uppercase"
          style={{
            color,
            textShadow: `0 0 30px ${color}, 0 0 4px ${color}`,
            fontSize: 'clamp(28px, 7vw, 88px)',
          }}
          animate={{ opacity: live ? 1 : 0.85 }}
        >
          {snap.room?.name}
        </motion.div>
        <div className="mt-3 flex items-center gap-2 vx-label !text-xs">
          <span className={cx('vx-dot', !connected ? 'warn' : live || snap.speaking ? 'live' : 'on')} />
          {statusText}
        </div>
        {!snap.audioUnlocked && connected && (
          <button
            type="button"
            className="pointer-events-auto mt-6 vx-btn vx-warn"
            onClick={() => void receiver.unlock()}
          >
            <Icon name="speaker" /> Audio paused by browser — tap to resume
          </button>
        )}
      </div>

      {/* clock */}
      <div className="absolute top-4 right-5 vx-mono text-lg text-muted/80">{clock}</div>

      {/* diagnostics corner */}
      <button
        type="button"
        onClick={() => setPanel(true)}
        className={cx(
          'absolute bottom-3 left-3 flex flex-wrap items-center gap-x-3 gap-y-1 border border-line bg-bg/60 px-3 py-1.5 text-left vx-mono text-[10.5px] text-muted backdrop-blur transition-opacity',
          idleUi ? 'opacity-40' : 'opacity-100',
        )}
        aria-label="Open receiver settings and diagnostics"
      >
        <span className={cx('vx-dot', connected ? 'on' : 'warn')} />
        <span>{snap.transport === 'none' ? 'no audio link' : snap.transport.toUpperCase()}</span>
        <span>buf {fmt(snap.playoutMs, 'ms')}</span>
        <span>rtt {fmt(snap.serverRttMs, 'ms')}</span>
        <span>loss {snap.packetsLost ?? '—'}</span>
        {snap.battery && (
          <span className={cx(snap.battery.level < 0.2 && !snap.battery.charging && 'text-red')}>
            bat {Math.round(snap.battery.level * 100)}%{snap.battery.charging ? '⚡' : ''}
          </span>
        )}
        <span title="Screen wake lock">{wake ? 'awake' : 'no-wakelock'}</span>
        <Icon name="settings" size={12} />
      </button>

      {/* identify flash */}
      <AnimatePresence>
        {flash && (
          <motion.div
            className="absolute inset-0 flex items-center justify-center"
            style={{ background: color }}
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 1, 0.2, 1, 0.2, 0.9] }}
            exit={{ opacity: 0 }}
            transition={{ duration: 2 }}
          >
            <div className="vx-display text-6xl font-black text-black">{snap.room?.name}</div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* settings drawer */}
      <AnimatePresence>
        {panel && (
          <motion.aside
            className="absolute inset-y-0 right-0 z-20 w-full max-w-sm"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 300, damping: 32 }}
          >
            <div className="vx-glass h-full">
              <div className="flex h-full flex-col gap-5 overflow-y-auto p-5">
                <div className="flex items-center">
                  <div className="vx-label flex-1">Receiver settings</div>
                  <Button variant="ghost" icon="x" aria-label="Close" onClick={() => setPanel(false)} />
                </div>

                <Slider
                  label={snap.volumeLocked ? 'Volume (locked by admin)' : 'Volume'}
                  value={Math.round(snap.volume * 100)}
                  min={0}
                  max={100}
                  onChange={(v) => receiver.setVolume(v / 100)}
                  format={(v) => `${v}%`}
                  disabled={snap.volumeLocked}
                />

                <Field
                  label={snap.sinkLocked ? 'Output device (locked by admin)' : 'Output device'}
                  hint="Pick the headphone / aux output that goes to the room speakers."
                >
                  <select
                    className="vx-input"
                    value={snap.sinkId}
                    disabled={snap.sinkLocked}
                    onChange={(e) =>
                      void receiver
                        .setSink(e.target.value, true)
                        .catch((err) => alert((err as Error).message))
                    }
                  >
                    <option value="">System default</option>
                    {sinks
                      .filter((d) => d.deviceId && d.deviceId !== 'default')
                      .map((d, i) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Output ${i + 1}`}
                        </option>
                      ))}
                  </select>
                </Field>
                {sinks.length > 0 && sinks.every((d) => !d.label) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="eye"
                    onClick={() =>
                      void receiver
                        .revealDeviceNames()
                        .then(loadSinks)
                        .catch(() => alert('Permission denied — device names stay hidden.'))
                    }
                  >
                    Show device names
                  </Button>
                )}

                <div className="grid grid-cols-2 gap-2 vx-mono text-xs">
                  {[
                    ['Transport', snap.transport],
                    ['Server', snap.status],
                    ['Playout buffer', fmt(snap.playoutMs, ' ms')],
                    ['Jitter', fmt(snap.jitterMs, ' ms', 1)],
                    ['Server RTT', fmt(snap.serverRttMs, ' ms')],
                    ['Clock offset', fmt(snap.clockOffsetMs, ' ms')],
                    ['Packets lost', String(snap.packetsLost ?? '—')],
                    ['Bitrate', fmt(snap.bitrateKbps, ' kbps')],
                    ['Latency target', `${snap.latencyMs} ms`],
                    ['Wake lock', wake ? 'active' : 'unavailable'],
                    ['Consoles', String(snap.consoles.length)],
                    ['Battery', snap.battery ? `${Math.round(snap.battery.level * 100)}%` : '—'],
                  ].map(([k, v]) => (
                    <div key={k} className="border border-line px-2 py-1.5">
                      <div className="text-[9px] uppercase tracking-widest text-faint">{k}</div>
                      <div className="text-text">{v}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-auto flex flex-wrap gap-2">
                  <Button icon="speaker" onClick={() => void receiver.playSound('builtin:ding', 0.7)}>
                    Test speakers
                  </Button>
                  <Button
                    icon="monitor"
                    variant="ghost"
                    onClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})}
                  >
                    Fullscreen
                  </Button>
                  <Button
                    icon="logout"
                    variant="danger"
                    onClick={() => confirm('Leave this room on this laptop?') && onLeave()}
                  >
                    Leave room
                  </Button>
                </div>
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
