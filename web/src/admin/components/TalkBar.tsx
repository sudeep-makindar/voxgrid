import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useConsole } from '../store';
import { consoleCtl } from '../controller';
import { meters } from '../audio/meters';
import { LevelMeter } from '../../ui/viz';
import { Icon } from '../../ui/Icon';
import { cx } from '../../ui/primitives';

/** Press-and-hold for 1 s to fire (emergency). Releasing early cancels. */
export function HoldButton({
  onFire,
  onRelease,
  active,
  children,
  className = '',
  holdMs = 1000,
  label,
}: {
  onFire: () => void;
  onRelease?: () => void;
  active: boolean;
  children: React.ReactNode;
  className?: string;
  holdMs?: number;
  label: string;
}) {
  const [progress, setProgress] = useState(0);
  const raf = useRef(0);
  const start = useRef(0);
  const fired = useRef(false);

  const begin = () => {
    if (active) {
      onRelease?.();
      return;
    }
    fired.current = false;
    start.current = performance.now();
    const tick = () => {
      const p = Math.min(1, (performance.now() - start.current) / holdMs);
      setProgress(p);
      if (p >= 1 && !fired.current) {
        fired.current = true;
        navigator.vibrate?.(60);
        onFire();
        setProgress(0);
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  const cancel = () => {
    cancelAnimationFrame(raf.current);
    setProgress(0);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        begin();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          begin();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
          cancel();
        }
      }}
      className={cx('relative overflow-hidden', className)}
    >
      <span className="absolute inset-y-0 left-0 bg-red/40" style={{ width: `${progress * 100}%` }} />
      <span className="relative flex items-center justify-center gap-2">{children}</span>
    </button>
  );
}

export function TalkBar({ compact = false }: { compact?: boolean }) {
  const talk = useConsole((s) => s.talk);
  const latch = useConsole((s) => s.latch);
  const micState = useConsole((s) => s.micState);
  const override = useConsole((s) => s.overrideActive);
  const selectionCount = useConsole((s) => s.selection.length);
  const holding = useRef(false);
  const live = talk === 'live';

  const down = (e: React.PointerEvent) => {
    if (latch) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    holding.current = true;
    consoleCtl.talk(true);
  };
  const up = () => {
    if (latch || !holding.current) return;
    holding.current = false;
    consoleCtl.talk(false);
  };

  return (
    <div className={cx('flex items-stretch gap-2', compact ? 'flex-col' : 'flex-wrap')}>
      <motion.button
        type="button"
        onPointerDown={down}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={() => latch && consoleCtl.toggleLatch()}
        whileTap={{ scale: 0.98 }}
        disabled={micState !== 'ready'}
        aria-pressed={talk !== 'off'}
        aria-label={latch ? 'Talk (latched) — click to stop' : 'Push to talk — hold (or hold Space)'}
        className={cx(
          'relative flex items-center justify-center gap-3 overflow-hidden border-2 px-5 transition-colors select-none touch-none',
          compact ? 'min-h-[96px]' : 'min-h-[64px] flex-1 basis-56',
          live
            ? 'border-onair bg-onair/25 text-white'
            : talk === 'chime'
              ? 'border-amber bg-amber/15'
              : 'border-accent/50 bg-accent/5 hover:bg-accent/10',
          micState !== 'ready' && 'opacity-40',
        )}
        style={{
          clipPath: 'polygon(14px 0,100% 0,100% calc(100% - 14px),calc(100% - 14px) 100%,0 100%,0 14px)',
        }}
      >
        {live && <span className="absolute inset-0 animate-pulse bg-onair/30" />}
        <Icon name={live ? 'mic' : 'micOff'} size={26} className={live ? 'text-white' : 'text-accent'} />
        <span className="relative text-left">
          <span className="vx-display block text-lg font-black tracking-[0.2em]">
            {live ? 'ON AIR' : talk === 'chime' ? 'CHIME…' : latch ? 'LATCHED' : 'PUSH TO TALK'}
          </span>
          <span className="block vx-mono text-[10px] text-muted">
            {micState !== 'ready'
              ? 'microphone not ready'
              : `${latch ? 'click to stop' : 'hold · or hold Space'} · ${selectionCount} room${selectionCount === 1 ? '' : 's'} selected`}
          </span>
        </span>
        <LevelMeter get={() => meters.get('mic')} vertical className="relative h-10 w-2" segments={12} />
      </motion.button>

      <div className={cx('flex gap-2', compact ? '' : 'flex-col justify-between')}>
        <button
          type="button"
          onClick={() => consoleCtl.toggleLatch()}
          disabled={micState !== 'ready'}
          aria-pressed={latch}
          className={cx('vx-btn flex-1', latch && 'vx-on')}
          title="Latch talk: toggle the mic on/off without holding"
        >
          <Icon name="lock" size={14} /> Latch
        </button>
        <button
          type="button"
          onClick={() => consoleCtl.killAll()}
          className="vx-btn vx-warn flex-1"
          title="Stop all audio (Esc)"
        >
          <Icon name="stop" size={14} /> Kill <span className="vx-mono text-[10px] opacity-70">Esc</span>
        </button>
      </div>

      <HoldButton
        label={
          override
            ? 'Emergency override active — click to end'
            : 'Emergency: all rooms override — press and hold 1 second'
        }
        active={override}
        onFire={() => consoleCtl.emergency(true)}
        onRelease={() => consoleCtl.emergency(false)}
        className={cx(
          'vx-btn vx-danger !text-xs',
          compact ? '!min-h-[52px]' : '!min-h-[64px] basis-40',
          override && 'vx-on vx-onair-badge',
        )}
      >
        <Icon name="alert" size={18} />
        <span className="text-left leading-tight">
          {override ? 'OVERRIDE LIVE' : 'ALL ROOMS'}
          <br />
          <span className="text-[10px] opacity-75">{override ? 'click to end' : 'override · hold 1s'}</span>
        </span>
      </HoldButton>
    </div>
  );
}
