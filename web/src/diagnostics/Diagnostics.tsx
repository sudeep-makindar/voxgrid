import { useState } from 'react';
import { WS_PATH, parseServerMessage } from '@voxgrid/shared';
import { ClockSync } from '../lib/clock';
import { detectBrowser } from '../lib/browser';
import { opusDecodeSupported, opusEncodeSupported } from '../transport/wsAudio';
import { Backdrop } from '../ui/viz';
import { Badge, Button, cx } from '../ui/primitives';

type Status = 'idle' | 'running' | 'pass' | 'warn' | 'fail';
interface Result {
  status: Status;
  detail: string;
  fix?: string;
}
interface Check {
  id: string;
  name: string;
  run: (ctx: AudioContext) => Promise<Result>;
}

const rms = (a: AnalyserNode, ms: number) =>
  new Promise<number>((resolve) => {
    const buf = new Float32Array(a.fftSize);
    let max = 0;
    const end = performance.now() + ms;
    const tick = () => {
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (const v of buf) s += v * v;
      max = Math.max(max, Math.sqrt(s / buf.length));
      if (performance.now() < end) requestAnimationFrame(tick);
      else resolve(max);
    };
    tick();
  });

const CHECKS: Check[] = [
  {
    id: 'browser',
    name: 'Browser',
    run: async () => {
      const b = detectBrowser();
      const chromium = /Chrome|Edge|Opera/.test(b.browser);
      return chromium
        ? { status: 'pass', detail: `${b.browser} on ${b.platform}` }
        : {
            status: 'warn',
            detail: `${b.browser} on ${b.platform}`,
            fix: 'VOXGRID is built for Chrome or Edge. Other browsers work as receivers with reduced features (no output-device selection, no system audio).',
          };
    },
  },
  {
    id: 'secure',
    name: 'Secure context (needed for the microphone)',
    run: async () =>
      window.isSecureContext
        ? { status: 'pass', detail: location.origin }
        : {
            status: 'warn',
            detail: `${location.origin} is not secure`,
            fix: 'Fine for room receivers. For the admin console use http://localhost on the server laptop, or run "npm run cert" and open the https:// address.',
          },
  },
  {
    id: 'server',
    name: 'Server reachable',
    run: async () => {
      const t0 = performance.now();
      const r = await fetch('/healthz', { cache: 'no-store' });
      const j = (await r.json()) as { version: string; roomsOnline: number };
      return {
        status: 'pass',
        detail: `v${j.version}, ${j.roomsOnline} rooms online, ${(performance.now() - t0).toFixed(0)} ms`,
      };
    },
  },
  {
    id: 'ws',
    name: 'WebSocket control link + clock sync',
    run: () =>
      new Promise<Result>((resolve) => {
        const ws = new WebSocket(
          `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${WS_PATH}`,
        );
        const clock = new ClockSync();
        let n = 0;
        const timer = setTimeout(() => {
          ws.close();
          resolve({
            status: 'fail',
            detail: 'no answer within 5 s',
            fix: 'A firewall or proxy is blocking WebSockets. Allow Node.js through Windows Defender Firewall on the server laptop (Private networks).',
          });
        }, 5000);
        ws.onopen = () => ws.send(JSON.stringify({ t: 'time.ping', id: 0, t0: Date.now() }));
        ws.onmessage = (e) => {
          const m = parseServerMessage(String(e.data));
          if (m?.t !== 'time.pong') return;
          clock.add(m.t0, m.t1, m.t2, Date.now());
          if (++n < 8) ws.send(JSON.stringify({ t: 'time.ping', id: n, t0: Date.now() }));
          else {
            clearTimeout(timer);
            ws.close();
            const off = clock.offset ?? 0;
            resolve({
              status: Math.abs(off) > 2000 ? 'warn' : 'pass',
              detail: `rtt ${clock.rtt?.toFixed(1)} ms, clock offset ${off.toFixed(1)} ms, jitter ${clock.jitter?.toFixed(1)} ms`,
              fix:
                Math.abs(off) > 2000
                  ? "This computer's clock differs from the server by more than 2 s. Enable automatic time sync in Windows Settings → Time & language."
                  : undefined,
            });
          }
        };
        ws.onerror = () => {
          clearTimeout(timer);
          resolve({
            status: 'fail',
            detail: 'connection error',
            fix: 'Check that this device can reach the server address and that the server is running.',
          });
        };
      }),
  },
  {
    id: 'audio',
    name: 'Audio output',
    run: async (ctx) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = 0.08;
      o.frequency.value = 660;
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.4);
      const worklet = 'audioWorklet' in ctx;
      const sink = 'setSinkId' in AudioContext.prototype || 'setSinkId' in HTMLMediaElement.prototype;
      return {
        status: ctx.state === 'running' && worklet ? 'pass' : 'warn',
        detail: `context ${ctx.state} @ ${ctx.sampleRate} Hz · base latency ${(ctx.baseLatency * 1000).toFixed(1)} ms · worklets ${worklet ? 'yes' : 'no'} · output picker ${sink ? 'yes' : 'no'} — you should hear a short beep`,
        fix:
          ctx.state !== 'running'
            ? 'Audio is blocked: click on the page and run the test again.'
            : !sink
              ? 'This browser cannot choose the output device; set the aux output as the system default instead.'
              : undefined,
      };
    },
  },
  {
    id: 'mic',
    name: 'Microphone',
    run: async (ctx) => {
      if (!navigator.mediaDevices?.getUserMedia)
        return {
          status: 'fail',
          detail: 'no getUserMedia',
          fix: 'Microphone needs a secure context (https or localhost).',
        };
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        const a = ctx.createAnalyser();
        ctx.createMediaStreamSource(s).connect(a);
        const level = await rms(a, 1500);
        const label = s.getAudioTracks()[0]?.label;
        s.getTracks().forEach((t) => t.stop());
        return level > 0.002
          ? { status: 'pass', detail: `${label} · peak level ${(20 * Math.log10(level)).toFixed(0)} dBFS` }
          : {
              status: 'warn',
              detail: `${label} · silence`,
              fix: 'The mic delivers silence. Check the hardware mute switch, Windows Sound settings → Input, or pick another device.',
            };
      } catch (e) {
        const err = e as DOMException;
        return {
          status: 'fail',
          detail: err.name,
          fix:
            err.name === 'NotAllowedError'
              ? 'Permission denied: click the lock icon left of the address bar → Microphone → Allow, then reload.'
              : err.name === 'NotFoundError'
                ? 'No microphone found. Plug one in.'
                : err.message,
        };
      }
    },
  },
  {
    id: 'display',
    name: 'System / tab audio capture',
    run: async () =>
      navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices
        ? {
            status: 'pass',
            detail: 'getDisplayMedia available (use the System tab in the console to try it)',
            fix: undefined,
          }
        : {
            status: 'warn',
            detail: 'not available',
            fix: 'Only needed on the admin laptop. Use desktop Chrome or Edge.',
          },
  },
  {
    id: 'rtc',
    name: 'WebRTC loopback (Opus)',
    run: async (ctx) => {
      const pc1 = new RTCPeerConnection();
      const pc2 = new RTCPeerConnection();
      const types = new Set<string>();
      pc1.onicecandidate = (e) => {
        if (e.candidate) {
          types.add(`${e.candidate.type}${e.candidate.address?.endsWith('.local') ? '(mDNS)' : ''}`);
          void pc2.addIceCandidate(e.candidate);
        }
      };
      pc2.onicecandidate = (e) => e.candidate && void pc1.addIceCandidate(e.candidate);
      const osc = ctx.createOscillator();
      const dest = ctx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      pc1.addTrack(dest.stream.getAudioTracks()[0]!, dest.stream);
      const got = new Promise<MediaStream>(
        (r) => (pc2.ontrack = (e) => r(e.streams[0] ?? new MediaStream([e.track]))),
      );
      await pc1.setLocalDescription(await pc1.createOffer());
      await pc2.setRemoteDescription(pc1.localDescription!);
      await pc2.setLocalDescription(await pc2.createAnswer());
      await pc1.setRemoteDescription(pc2.localDescription!);
      try {
        const stream = await Promise.race([
          got,
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000)),
        ]);
        const el = new Audio();
        el.muted = true;
        el.srcObject = stream;
        void el.play().catch(() => {});
        const a = ctx.createAnalyser();
        ctx.createMediaStreamSource(stream).connect(a);
        const level = await rms(a, 2000);
        const ok = level > 0.01;
        return {
          status: ok ? 'pass' : 'fail',
          detail: `${ok ? 'audio received' : 'no audio received'} · candidates: ${[...types].join(', ') || 'none'}`,
          fix: ok
            ? undefined
            : 'WebRTC media did not flow even locally. Update the browser; disable VPN/“WebRTC leak protection” extensions.',
        };
      } catch {
        return {
          status: 'fail',
          detail: 'loopback never connected',
          fix: 'Disable VPN / privacy extensions that block WebRTC, or update the browser. VOXGRID will fall back to WebSocket audio.',
        };
      } finally {
        osc.stop();
        pc1.close();
        pc2.close();
      }
    },
  },
  {
    id: 'codecs',
    name: 'WebCodecs Opus (WebSocket fallback)',
    run: async () => {
      const [enc, dec] = await Promise.all([opusEncodeSupported(), opusDecodeSupported()]);
      return enc && dec
        ? { status: 'pass', detail: 'encode + decode available' }
        : {
            status: 'warn',
            detail: `encode ${enc ? 'yes' : 'no'}, decode ${dec ? 'yes' : 'no'}`,
            fix: 'Fallback will use uncompressed PCM (more bandwidth). Fine on a LAN.',
          };
    },
  },
  {
    id: 'wake',
    name: 'Screen wake lock (keeps room laptops awake)',
    run: async () => {
      if (!('wakeLock' in navigator))
        return {
          status: 'warn',
          detail: 'unsupported',
          fix: 'Set the laptop’s power plan to never sleep / never turn off the display while plugged in.',
        };
      try {
        const l = await navigator.wakeLock.request('screen');
        await l.release();
        return { status: 'pass', detail: 'granted' };
      } catch (e) {
        return {
          status: 'warn',
          detail: (e as Error).message,
          fix: 'Wake lock needs a visible tab and (on some browsers) a secure context. Set the power plan to never sleep as a backup.',
        };
      }
    },
  },
];

export default function Diagnostics() {
  const [results, setResults] = useState<Record<string, Result>>({});
  const [running, setRunning] = useState(false);

  const runAll = async () => {
    setRunning(true);
    setResults({});
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.resume().catch(() => {});
    for (const c of CHECKS) {
      setResults((r) => ({ ...r, [c.id]: { status: 'running', detail: '…' } }));
      let res: Result;
      try {
        res = await c.run(ctx);
      } catch (e) {
        res = { status: 'fail', detail: (e as Error).message };
      }
      setResults((r) => ({ ...r, [c.id]: res }));
    }
    void ctx.close();
    setRunning(false);
  };

  const tone = (s: Status) =>
    s === 'pass' ? 'green' : s === 'warn' ? 'amber' : s === 'fail' ? 'red' : 'muted';
  const summary = Object.values(results);

  return (
    <div className="relative min-h-full">
      <Backdrop />
      <div className="relative z-10 mx-auto flex max-w-3xl flex-col gap-4 p-4 sm:p-8">
        <div>
          <div className="vx-display vx-glow-text text-2xl font-black">VOXGRID · SELF-TEST</div>
          <p className="mt-1 text-sm text-muted">
            Run this on the admin laptop and on every room laptop before the event. Each check explains how to
            fix problems.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button icon="activity" onClick={() => void runAll()} disabled={running} className="!min-h-[44px]">
            {running ? 'Running…' : 'Run all checks'}
          </Button>
          {summary.length > 0 && !running && (
            <span className="flex gap-2">
              <Badge tone="green">{summary.filter((r) => r.status === 'pass').length} pass</Badge>
              <Badge tone="amber">{summary.filter((r) => r.status === 'warn').length} warn</Badge>
              <Badge tone="red">{summary.filter((r) => r.status === 'fail').length} fail</Badge>
            </span>
          )}
          <span className="flex-1" />
          <a className="vx-btn vx-ghost" href="/room">
            Room page
          </a>
          <a className="vx-btn vx-ghost" href="/admin">
            Admin
          </a>
        </div>
        <ul className="flex flex-col gap-2">
          {CHECKS.map((c) => {
            const r = results[c.id];
            return (
              <li key={c.id} className="vx-glass vx-sm">
                <div className="flex flex-col gap-1 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span
                      className={cx(
                        'vx-dot',
                        r?.status === 'pass'
                          ? 'on'
                          : r?.status === 'warn'
                            ? 'warn'
                            : r?.status === 'fail'
                              ? 'err'
                              : r?.status === 'running'
                                ? 'live'
                                : '',
                      )}
                    />
                    <span className="flex-1 font-semibold">{c.name}</span>
                    {r && <Badge tone={tone(r.status)}>{r.status}</Badge>}
                  </div>
                  {r && <div className="vx-mono text-xs text-muted">{r.detail}</div>}
                  {r?.fix && <div className="text-sm text-amber">→ {r.fix}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
