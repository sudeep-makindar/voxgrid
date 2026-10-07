import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { SOUND_BUILTINS, type Sound } from '@voxgrid/shared';
import { useConsole, toast } from '../store';
import { consoleCtl } from '../controller';
import { meters } from '../audio/meters';
import { api } from '../../lib/api';
import { BUILTIN_LABELS } from '../../lib/sounds';
import { getVoices } from '../../room/receiver';
import { LevelMeter } from '../../ui/viz';
import { Icon, type IconName } from '../../ui/Icon';
import { Badge, Button, Field, Panel, Slider, Switch, cx } from '../../ui/primitives';

type Tab = 'mic' | 'system' | 'player' | 'board' | 'tts';
const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'mic', label: 'Mic', icon: 'mic' },
  { id: 'system', label: 'System', icon: 'monitor' },
  { id: 'player', label: 'Player', icon: 'music' },
  { id: 'board', label: 'Board', icon: 'zap' },
  { id: 'tts', label: 'TTS', icon: 'type' },
];

const fmtDb = (v: number) => (v <= -60 ? '-∞ dB' : `${v > 0 ? '+' : ''}${v.toFixed(0)} dB`);

export function SourcesPanel() {
  const [tab, setTab] = useState<Tab>('mic');
  const systemActive = useConsole((s) => s.systemActive);
  return (
    <Panel title="Sources" icon="wave" className="h-full" bodyClass="flex flex-col gap-3 overflow-hidden">
      <div role="tablist" aria-label="Audio sources" className="grid grid-cols-5 gap-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cx(
              'relative flex flex-col items-center gap-0.5 border-b-2 py-1.5 text-[10px] font-semibold tracking-widest uppercase transition-colors',
              tab === t.id ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-text',
            )}
          >
            <Icon name={t.icon} size={15} />
            {t.label}
            {t.id === 'system' && systemActive && (
              <span className="absolute top-1 right-2 vx-dot live !h-1.5 !w-1.5" />
            )}
          </button>
        ))}
      </div>
      <div className="vx-scroll -mr-3 min-h-0 flex-1 pr-3" role="tabpanel">
        {tab === 'mic' && <MicTab />}
        {tab === 'system' && <SystemTab />}
        {tab === 'player' && <PlayerTab />}
        {tab === 'board' && <BoardTab />}
        {tab === 'tts' && <TtsTab />}
      </div>
    </Panel>
  );
}

function SourceFader({ id, label }: { id: 'mic' | 'system' | 'player' | 'fx'; label: string }) {
  const cs = useConsole((s) => s.consoleState);
  const value = id === 'mic' ? cs.micGainDb : (cs.sourceGains[id] ?? 0);
  return (
    <div className="flex items-end gap-3">
      <div className="flex-1">
        <Slider
          label={label}
          value={value}
          min={-60}
          max={id === 'mic' ? 24 : 12}
          step={1}
          onChange={(v) => consoleCtl.setSourceGain(id, v)}
          format={fmtDb}
        />
      </div>
      <LevelMeter get={() => meters.get(id)} className="mb-2 h-2 w-20" segments={14} />
    </div>
  );
}

function MicTab() {
  const micState = useConsole((s) => s.micState);
  const micError = useConsole((s) => s.micError);
  const micLabel = useConsole((s) => s.micLabel);
  const devices = useConsole((s) => s.inputDevices);
  const cs = useConsole((s) => s.consoleState);
  const settings = useConsole((s) => s.settings);
  const isOwner = useConsole((s) => s.user?.role === 'owner');
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span
          className={cx(
            'vx-dot',
            micState === 'ready' ? 'on' : micState === 'acquiring' ? 'warn' : micState === 'off' ? '' : 'err',
          )}
        />
        <span className="flex-1 truncate text-sm">
          {micState === 'ready'
            ? micLabel
            : micState === 'acquiring'
              ? 'Requesting microphone…'
              : micState === 'off'
                ? 'Microphone off'
                : 'Microphone problem'}
        </span>
        {micState === 'ready' ? (
          <Button size="sm" variant="ghost" icon="power" onClick={() => consoleCtl.stopMic()}>
            Off
          </Button>
        ) : (
          <Button size="sm" icon="mic" onClick={() => void consoleCtl.startMic()}>
            {micState === 'off' ? 'Enable' : 'Retry'}
          </Button>
        )}
      </div>
      {micError && (
        <div className="border border-red/40 bg-red/10 px-3 py-2 text-xs text-red">{micError}</div>
      )}
      <Field label="Input device">
        <select
          className="vx-input"
          value={cs.micDeviceId ?? ''}
          onChange={(e) => void consoleCtl.setMicDevice(e.target.value || null)}
        >
          <option value="">System default</option>
          {devices
            .filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
            .map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Microphone ${i + 1}`}
              </option>
            ))}
        </select>
      </Field>
      <SourceFader id="mic" label="Input gain" />
      <div className="border-t border-line pt-2">
        <Switch
          label="Noise suppression"
          checked={cs.micProcessing.noiseSuppression}
          onChange={(v) => void consoleCtl.setMicProcessing({ noiseSuppression: v })}
        />
        <Switch
          label="Echo cancellation"
          checked={cs.micProcessing.echoCancellation}
          onChange={(v) => void consoleCtl.setMicProcessing({ echoCancellation: v })}
        />
        <Switch
          label="Auto gain control"
          checked={cs.micProcessing.autoGainControl}
          onChange={(v) => void consoleCtl.setMicProcessing({ autoGainControl: v })}
        />
        <Switch
          label="Pre-announcement chime"
          checked={settings.preChime}
          disabled={!isOwner}
          onChange={(v) => void consoleCtl.updateSettings({ preChime: v })}
        />
      </div>
      <p className="text-xs text-muted">
        Hold <Badge>Space</Badge> or the big button to talk. <b>Latch</b> keeps the mic open. Music ducks
        automatically while you speak.
      </p>
    </div>
  );
}

function SystemTab() {
  const active = useConsole((s) => s.systemActive);
  const label = useConsole((s) => s.systemLabel);
  return (
    <div className="flex flex-col gap-3">
      {active ? (
        <div className="flex items-center gap-2 border border-green/40 bg-green/10 px-3 py-2 text-sm">
          <span className="vx-dot live" />
          <span className="flex-1 truncate">{label}</span>
          <Button size="sm" variant="danger" icon="stop" onClick={() => consoleCtl.stopSystemAudio()}>
            Stop
          </Button>
        </div>
      ) : (
        <Button icon="monitor" onClick={() => void consoleCtl.startSystemAudio()} className="!min-h-[44px]">
          Share system / tab audio
        </Button>
      )}
      <SourceFader id="system" label="System gain" />
      <ol className="list-decimal space-y-1.5 pl-5 text-xs text-muted">
        <li>
          Click <b>Share system / tab audio</b>.
        </li>
        <li>
          <b>Spotify / YouTube in a browser tab:</b> choose the <b>Chrome tab</b> and make sure{' '}
          <b>“Also share tab audio”</b> is on.
        </li>
        <li>
          <b>Desktop apps (Spotify app, VLC…):</b> choose <b>Entire screen</b> and turn on{' '}
          <b>“Also share system audio”</b> (Windows/ChromeOS only — macOS can only share tab audio).
        </li>
        <li>Press Share. Music auto-ducks while you talk.</li>
      </ol>
      <p className="text-xs text-amber">
        Tip: mute the admin laptop speakers, otherwise system audio may also play locally.
      </p>
    </div>
  );
}

// ───────────────────────────── media player ─────────────────────────────

interface Track {
  id: string;
  name: string;
  url: string;
}
interface PlayerState {
  tracks: Track[];
  index: number;
  loop: 'off' | 'one' | 'all';
  set: (p: Partial<PlayerState>) => void;
}
const usePlayer = create<PlayerState>()((set) => ({
  tracks: [],
  index: -1,
  loop: 'off',
  set: (p) => set(p),
}));

function fmtTime(s: number): string {
  if (!Number.isFinite(s)) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

function PlayerTab() {
  const { tracks, index, loop, set } = usePlayer();
  const [time, setTime] = useState({ cur: 0, dur: 0, paused: true });
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const el = consoleCtl.engine?.player;

  useEffect(() => {
    if (!el) return;
    const upd = () => setTime({ cur: el.currentTime, dur: el.duration, paused: el.paused });
    const ended = () => {
      const s = usePlayer.getState();
      if (s.loop === 'one') return void el.play();
      const next = s.index + 1;
      if (next < s.tracks.length) play(next);
      else if (s.loop === 'all' && s.tracks.length) play(0);
    };
    el.addEventListener('timeupdate', upd);
    el.addEventListener('play', upd);
    el.addEventListener('pause', upd);
    el.addEventListener('loadedmetadata', upd);
    el.addEventListener('ended', ended);
    return () => {
      el.removeEventListener('timeupdate', upd);
      el.removeEventListener('play', upd);
      el.removeEventListener('pause', upd);
      el.removeEventListener('loadedmetadata', upd);
      el.removeEventListener('ended', ended);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el]);

  const add = (files: FileList | File[]) => {
    const audio = [...files].filter(
      (f) => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus)$/i.test(f.name),
    );
    if (!audio.length) return toast('Drop audio files (mp3, wav, ogg, m4a, flac…)', 'warn');
    const next = [
      ...usePlayer.getState().tracks,
      ...audio.map((f) => ({
        id: crypto.randomUUID(),
        name: f.name.replace(/\.[^.]+$/, ''),
        url: URL.createObjectURL(f),
      })),
    ];
    set({ tracks: next });
    if (usePlayer.getState().index < 0) set({ index: 0 });
  };

  const play = (i: number) => {
    const t = usePlayer.getState().tracks[i];
    if (!t || !el || !consoleCtl.engine) return;
    set({ index: i });
    if (el.src !== t.url) el.src = t.url;
    consoleCtl.engine.playerFade.gain.value = 1;
    void el.play();
  };

  const toggle = () => {
    if (!el) return;
    if (el.paused) {
      if (!el.src && tracks.length) return play(index < 0 ? 0 : index);
      void el.play();
    } else el.pause();
  };

  const fadeIn = async () => {
    if (!el || !consoleCtl.engine) return;
    consoleCtl.engine.playerFade.gain.value = 0;
    if (el.paused) {
      if (!el.src && tracks.length) {
        const t = tracks[index < 0 ? 0 : index]!;
        el.src = t.url;
        set({ index: index < 0 ? 0 : index });
      }
      await el.play();
    }
    await consoleCtl.engine.fadePlayer(1, 3);
  };
  const fadeOut = async () => {
    if (!el || !consoleCtl.engine) return;
    await consoleCtl.engine.fadePlayer(0, 3);
    el.pause();
    consoleCtl.engine.playerFade.gain.value = 1;
  };

  const remove = (i: number) => {
    const t = tracks[i];
    if (!t) return;
    if (i === index && el) {
      el.pause();
      el.removeAttribute('src');
    }
    URL.revokeObjectURL(t.url);
    set({
      tracks: tracks.filter((_, j) => j !== i),
      index: i < index ? index - 1 : i === index ? -1 : index,
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          add(e.dataTransfer.files);
        }}
        onClick={() => fileInput.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && fileInput.current?.click()}
        role="button"
        tabIndex={0}
        className={cx(
          'flex cursor-pointer flex-col items-center gap-1 border border-dashed px-3 py-4 text-center text-xs transition-colors',
          drag ? 'border-accent bg-accent/10' : 'border-line-strong text-muted hover:border-accent',
        )}
      >
        <Icon name="upload" size={18} />
        Drop audio files here or click to browse
        <input
          ref={fileInput}
          type="file"
          accept="audio/*"
          multiple
          hidden
          onChange={(e) => e.target.files && add(e.target.files)}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="truncate text-sm">
          {tracks[index]?.name ?? <span className="text-muted">No track</span>}
        </div>
        <input
          type="range"
          className="vx-range"
          aria-label="Seek"
          min={0}
          max={time.dur || 0}
          step={0.1}
          value={time.cur}
          style={{ ['--fill' as string]: `${time.dur ? (time.cur / time.dur) * 100 : 0}%` }}
          onChange={(e) => el && (el.currentTime = Number(e.target.value))}
        />
        <div className="flex justify-between vx-mono text-[10px] text-muted">
          <span>{fmtTime(time.cur)}</span>
          <span>{fmtTime(time.dur)}</span>
        </div>
        <div className="flex items-center justify-center gap-1.5">
          <Button
            icon="prev"
            aria-label="Previous"
            onClick={() => play(Math.max(0, index - 1))}
            disabled={!tracks.length}
          />
          <Button
            icon={time.paused ? 'play' : 'pause'}
            aria-label={time.paused ? 'Play' : 'Pause'}
            on={!time.paused}
            onClick={toggle}
            disabled={!tracks.length}
            className="!min-w-[52px]"
          />
          <Button
            icon="next"
            aria-label="Next"
            onClick={() => play(Math.min(tracks.length - 1, index + 1))}
            disabled={!tracks.length}
          />
          <Button
            icon="repeat"
            aria-label={`Loop: ${loop}`}
            on={loop !== 'off'}
            onClick={() => set({ loop: loop === 'off' ? 'all' : loop === 'all' ? 'one' : 'off' })}
            title={`Loop: ${loop}`}
          >
            {loop === 'one' ? '1' : loop === 'all' ? 'All' : ''}
          </Button>
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" className="flex-1" onClick={() => void fadeIn()} disabled={!tracks.length}>
            Fade in
          </Button>
          <Button size="sm" className="flex-1" onClick={() => void fadeOut()} disabled={time.paused}>
            Fade out
          </Button>
        </div>
      </div>

      <SourceFader id="player" label="Player gain" />

      <ul className="flex flex-col">
        {tracks.map((t, i) => (
          <li
            key={t.id}
            className={cx(
              'group flex items-center gap-2 border-b border-line py-1 text-xs',
              i === index && 'text-accent',
            )}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              onClick={() => play(i)}
            >
              <span className="vx-mono w-5 text-faint">{i + 1}</span>
              <span className="truncate">{t.name}</span>
            </button>
            <button
              type="button"
              aria-label={`Remove ${t.name}`}
              className="text-muted opacity-0 group-hover:opacity-100 hover:text-red focus:opacity-100"
              onClick={() => remove(i)}
            >
              <Icon name="x" size={12} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────────────────────────── soundboard ─────────────────────────────

function BoardTab() {
  const sounds = useConsole((s) => s.sounds);
  const [edit, setEdit] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newSource, setNewSource] = useState<string>('builtin:chime');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const addBuiltin = async () => {
    const label =
      newLabel.trim() || BUILTIN_LABELS[newSource.slice(8) as keyof typeof BUILTIN_LABELS] || 'Sound';
    await api('/api/sounds', { body: { label, source: newSource } }).catch((e: Error) =>
      toast(e.message, 'error'),
    );
    setNewLabel('');
  };
  const upload = async (f: File) => {
    setBusy(true);
    try {
      const { url } = await api<{ url: string }>('/api/uploads', {
        method: 'POST',
        raw: f,
        contentType: f.type || 'audio/mpeg',
      });
      await api('/api/sounds', {
        body: {
          label: (newLabel.trim() || f.name.replace(/\.[^.]+$/, '')).slice(0, 40),
          source: url,
          color: '#ff2bd6',
        },
      });
      setNewLabel('');
      toast('Sound uploaded', 'success');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const del = (s: Sound) =>
    confirm(`Delete "${s.label}"?`) && void api(`/api/sounds/${s.id}`, { method: 'DELETE' });

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        {sounds.map((s) => (
          <div key={s.id} className="relative">
            <button
              type="button"
              onClick={() => void consoleCtl.playSound(s)}
              className="vx-btn !min-h-[56px] w-full !justify-start !text-left !text-xs !normal-case"
              style={{ ['--accent' as string]: s.color }}
            >
              <span
                className="h-6 w-1 shrink-0"
                style={{ background: s.color, boxShadow: `0 0 10px ${s.color}` }}
              />
              <span className="line-clamp-2">{s.label}</span>
            </button>
            {edit && (
              <button
                type="button"
                aria-label={`Delete ${s.label}`}
                onClick={() => del(s)}
                className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-red bg-bg text-red"
              >
                <Icon name="x" size={10} />
              </button>
            )}
          </div>
        ))}
      </div>
      <SourceFader id="fx" label="Soundboard gain" />
      <div className="flex gap-2">
        <Button size="sm" variant="ghost" icon="stop" onClick={() => consoleCtl.engine?.stopFx()}>
          Stop sounds
        </Button>
        <Button size="sm" variant="ghost" icon="edit" on={edit} onClick={() => setEdit(!edit)}>
          {edit ? 'Done' : 'Edit'}
        </Button>
      </div>
      {edit && (
        <div className="flex flex-col gap-2 border border-line p-3">
          <Field label="Label">
            <input
              className="vx-input"
              value={newLabel}
              maxLength={40}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="e.g. Lunch bell"
            />
          </Field>
          <div className="flex gap-2">
            <select
              className="vx-input flex-1"
              value={newSource}
              onChange={(e) => setNewSource(e.target.value)}
              aria-label="Built-in sound"
            >
              {SOUND_BUILTINS.map((b) => (
                <option key={b} value={`builtin:${b}`}>
                  {BUILTIN_LABELS[b]}
                </option>
              ))}
            </select>
            <Button size="sm" icon="plus" onClick={() => void addBuiltin()}>
              Add
            </Button>
          </div>
          <Button
            size="sm"
            variant="ghost"
            icon="upload"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            {busy ? 'Uploading…' : 'Upload audio file'}
          </Button>
          <input
            ref={file}
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
          />
        </div>
      )}
    </div>
  );
}

// ───────────────────────────── TTS ─────────────────────────────

const TEMPLATES = [
  'Attention please. Lunch is now being served in the cafeteria.',
  'Hackers, one hour remaining. Please start preparing your submissions.',
  'Judging will begin in fifteen minutes. Please be ready at your tables.',
  'Mentors are available on floor two for anyone who needs help.',
];

export function TtsTab() {
  const [text, setText] = useState('');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState('');
  const [rate, setRate] = useState(1);
  const [chime, setChime] = useState(true);
  const audible = useConsole((s) => {
    const sel = new Set(s.selection);
    const anySolo = s.rooms.some((r) => r.solo && sel.has(r.id));
    return s.rooms.filter((r) => sel.has(r.id) && !r.muted && (!anySolo || r.solo)).length;
  });

  useEffect(() => {
    void getVoices().then((v) => {
      setVoices(v);
      setVoice((cur) => cur || v.find((x) => x.default)?.name || v[0]?.name || '');
    });
  }, []);

  const v = voices.find((x) => x.name === voice);
  const preview = () => {
    if (!text.trim()) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (v) u.voice = v;
    u.rate = rate;
    speechSynthesis.speak(u);
  };

  return (
    <div className="flex flex-col gap-3">
      <Field label="Announcement text">
        <textarea
          className="vx-input"
          value={text}
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type an announcement…"
        />
      </Field>
      <div className="flex flex-wrap gap-1">
        {TEMPLATES.map((t) => (
          <button
            key={t}
            type="button"
            className="border border-line px-2 py-0.5 text-left text-[11px] text-muted hover:border-accent hover:text-text"
            onClick={() => setText(t)}
          >
            {t.slice(0, 34)}…
          </button>
        ))}
      </div>
      <Field
        label="Voice"
        hint="Rooms use the same voice name if installed, otherwise a voice in the same language."
      >
        <select className="vx-input" value={voice} onChange={(e) => setVoice(e.target.value)}>
          {voices.map((x) => (
            <option key={x.name} value={x.name}>
              {x.name} ({x.lang})
            </option>
          ))}
        </select>
      </Field>
      <Slider
        label="Rate"
        value={rate}
        min={0.6}
        max={1.6}
        step={0.05}
        onChange={setRate}
        format={(x) => `${x.toFixed(2)}×`}
      />
      <Switch label="Chime before" checked={chime} onChange={setChime} />
      <div className="flex gap-2">
        <Button variant="ghost" icon="eye" onClick={preview} disabled={!text.trim()}>
          Preview
        </Button>
        <Button
          className="flex-1"
          icon="speaker"
          disabled={!text.trim() || !audible}
          onClick={() => consoleCtl.speak(text.trim(), { voice: v?.name, lang: v?.lang, rate, chime })}
        >
          Announce → {audible} room{audible === 1 ? '' : 's'}
        </Button>
      </div>
      <p className="text-xs text-muted">
        Speech is synthesized on each room laptop (browsers can’t stream text-to-speech); music ducks while
        rooms speak.
      </p>
    </div>
  );
}
