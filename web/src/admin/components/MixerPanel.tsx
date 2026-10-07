import { useConsole } from '../store';
import { consoleCtl } from '../controller';
import { meters } from '../audio/meters';
import { LevelMeter, Spectrum, Waveform } from '../../ui/viz';
import { Badge, Panel, Slider, Switch } from '../../ui/primitives';

const fmtDb = (v: number) => (v <= -60 ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(0)} dB`);

const STRIPS = [
  ['mic', 'MIC'],
  ['system', 'SYS'],
  ['player', 'PLAY'],
  ['fx', 'FX'],
  ['master', 'OUT'],
] as const;

export function MixerPanel() {
  const settings = useConsole((s) => s.settings);
  const ducking = useConsole((s) => s.ducking);
  const monitor = useConsole((s) => s.monitor);
  const recording = useConsole((s) => s.recording);
  const upd = (p: Partial<typeof settings>) => void consoleCtl.updateSettings(p);

  return (
    <Panel
      title="Mixer"
      icon="sliders"
      className="h-full"
      bodyClass="flex flex-col gap-3 overflow-y-auto vx-scroll"
      actions={
        <div className="flex gap-1">
          {ducking && <Badge tone="amber">ducking</Badge>}
          {recording && <Badge tone="red">● rec</Badge>}
        </div>
      }
    >
      <div className="grid grid-cols-5 gap-2">
        {STRIPS.map(([id, label]) => (
          <div key={id} className="flex flex-col items-center gap-1">
            <LevelMeter get={() => meters.get(id)} vertical className="h-20 w-3" segments={18} />
            <span className="vx-mono text-[9px] tracking-widest text-muted">{label}</span>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Spectrum analyser={() => meters.analyser('master')} className="h-16 w-full border border-line" />
        <Waveform analyser={() => meters.analyser('master')} className="h-16 w-full border border-line" />
      </div>
      <Slider
        label="Master"
        value={settings.masterDb}
        min={-60}
        max={6}
        onChange={(v) => upd({ masterDb: v })}
        format={fmtDb}
      />
      <Slider
        label="Limiter threshold"
        value={settings.limiterThresholdDb}
        min={-24}
        max={0}
        onChange={(v) => upd({ limiterThresholdDb: v })}
        format={fmtDb}
      />
      <div className="border-t border-line pt-2">
        <div className="vx-label mb-1">Auto-ducking</div>
        <Slider
          label="Music duck amount"
          value={settings.duckDb}
          min={0}
          max={40}
          onChange={(v) => upd({ duckDb: v })}
          format={(v) => `-${v} dB`}
        />
        <div className="grid grid-cols-2 gap-3">
          <Slider
            label="Attack"
            value={settings.duckAttackMs}
            min={5}
            max={1000}
            step={5}
            onChange={(v) => upd({ duckAttackMs: v })}
            format={(v) => `${v} ms`}
          />
          <Slider
            label="Release"
            value={settings.duckReleaseMs}
            min={50}
            max={4000}
            step={50}
            onChange={(v) => upd({ duckReleaseMs: v })}
            format={(v) => `${v} ms`}
          />
        </div>
      </div>
      <div className="border-t border-line pt-1">
        <Switch
          label="Monitor on this laptop (headphones!)"
          checked={monitor}
          onChange={(v) => consoleCtl.setMonitor(v)}
        />
        <Switch
          label="Record broadcasts"
          checked={settings.recordBroadcasts}
          onChange={(v) => upd({ recordBroadcasts: v })}
        />
      </div>
    </Panel>
  );
}
