import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { APP_VERSION } from '@voxgrid/shared';
import { useConsole } from '../store';
import { consoleCtl } from '../controller';
import { opusEncodeSupported } from '../../transport/wsAudio';
import { cx } from '../../ui/primitives';

type Status = 'ok' | 'warn' | 'fail' | 'pending';
interface Line {
  label: string;
  status: Status;
  detail: string;
}

const pad = (s: string) => s.padEnd(30, '.');

async function micPermission(): Promise<PermissionState | 'unknown'> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state;
  } catch {
    return 'unknown';
  }
}

export function BootSequence() {
  const [lines, setLines] = useState<Line[]>([]);
  const [done, setDone] = useState(false);
  const [engaging, setEngaging] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    let cancelled = false;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, reduced ? 0 : ms));
    const push = (l: Line) => !cancelled && setLines((x) => [...x, l]);
    (async () => {
      await wait(250);
      push({
        label: 'secure context',
        ...(window.isSecureContext
          ? { status: 'ok', detail: location.protocol.replace(':', '') }
          : { status: 'fail', detail: 'mic blocked — use https:// or localhost' }),
      });
      await wait(180);
      const hasAudio = typeof AudioContext !== 'undefined' && 'audioWorklet' in AudioContext.prototype;
      push({
        label: 'audio engine',
        status: hasAudio ? 'ok' : 'fail',
        detail: hasAudio ? 'web audio + worklets' : 'unsupported browser',
      });
      await wait(180);
      const perm = await micPermission();
      push({
        label: 'microphone access',
        status: perm === 'granted' ? 'ok' : perm === 'denied' ? 'fail' : 'warn',
        detail:
          perm === 'granted'
            ? 'granted'
            : perm === 'denied'
              ? 'denied — fix in site settings'
              : 'will ask on engage',
      });
      await wait(180);
      push({
        label: 'webrtc stack',
        status: typeof RTCPeerConnection !== 'undefined' ? 'ok' : 'fail',
        detail: 'opus 48k stereo',
      });
      await wait(160);
      const opus = await opusEncodeSupported();
      push({
        label: 'webcodecs fallback',
        status: opus ? 'ok' : 'warn',
        detail: opus ? 'opus over websocket' : 'pcm over websocket',
      });
      await wait(160);
      push({
        label: 'display capture',
        status: navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices ? 'ok' : 'warn',
        detail: 'system / tab audio',
      });
      // wait for control link
      for (let i = 0; i < 30 && useConsole.getState().socketStatus !== 'open'; i++) await wait(100);
      const s = useConsole.getState();
      const rtt = consoleCtl.socket?.clock.rtt;
      push({
        label: 'control link',
        status: s.socketStatus === 'open' ? 'ok' : 'warn',
        detail: s.socketStatus === 'open' ? `online · rtt ${rtt?.toFixed(0) ?? '?'} ms` : s.socketStatus,
      });
      await wait(200);
      const online = Object.values(useConsole.getState().presence).filter((p) => p.online).length;
      push({
        label: 'rooms online',
        status: online ? 'ok' : 'warn',
        detail: `${online} / ${useConsole.getState().rooms.length}`,
      });
      await wait(250);
      if (!cancelled) setDone(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [reduced]);

  useEffect(() => {
    if (done) btn.current?.focus();
  }, [done]);

  const engage = async () => {
    if (engaging) return;
    setEngaging(true);
    try {
      await consoleCtl.engage();
    } catch (e) {
      setEngaging(false);
      alert(`Audio engine failed to start: ${(e as Error).message}`);
    }
  };

  return (
    <div className="flex h-full items-center justify-center p-4">
      <div className="vx-glass w-full max-w-2xl">
        <div className="p-6 sm:p-8">
          <div className="vx-display vx-glow-text text-2xl font-black sm:text-3xl">VOXGRID</div>
          <div className="vx-label mt-1">mission control · boot</div>
          <pre
            className="vx-mono mt-6 min-h-[260px] text-[12.5px] leading-6 whitespace-pre-wrap text-muted"
            aria-live="polite"
          >
            <span className="text-text">{`> initializing VOXGRID core v${APP_VERSION}...`}</span>
            {'\n'}
            {lines.map((l, i) => (
              <motion.span key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                {`> ${pad(l.label)} `}
                <span
                  className={cx(
                    l.status === 'ok' && 'text-green',
                    l.status === 'warn' && 'text-amber',
                    l.status === 'fail' && 'text-red',
                  )}
                >
                  {l.status === 'ok' ? '[ OK ]' : l.status === 'warn' ? '[WARN]' : '[FAIL]'}
                </span>{' '}
                {l.detail}
                {'\n'}
              </motion.span>
            ))}
            {!done && <span className="animate-pulse text-accent">█</span>}
            {done && <span className="text-text">{'> all systems nominal. awaiting operator.'}</span>}
          </pre>
          <div className="mt-6 flex flex-col items-center gap-2">
            <motion.button
              ref={btn}
              type="button"
              onClick={() => void engage()}
              disabled={engaging}
              initial={{ opacity: 0.4 }}
              animate={{ opacity: done ? 1 : 0.6 }}
              whileTap={{ scale: 0.97 }}
              className="vx-btn vx-on !min-h-[56px] w-full max-w-sm !text-lg !tracking-[0.3em]"
            >
              {engaging ? 'ENGAGING…' : 'ENGAGE'}
            </motion.button>
            <div className="text-xs text-muted">
              Starts the audio engine (browsers need a click for audio). Press Enter.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
