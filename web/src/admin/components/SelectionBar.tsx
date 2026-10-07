import { useState } from 'react';
import { useConsole } from '../store';
import { consoleCtl } from '../controller';
import { api } from '../../lib/api';
import { Icon } from '../../ui/Icon';
import { cx } from '../../ui/primitives';

export function SelectionBar() {
  const groups = useConsole((s) => s.groups);
  const scenes = useConsole((s) => s.scenes);
  const selection = useConsole((s) => s.selection);
  const roomCount = useConsole((s) => s.rooms.length);
  const isOwner = useConsole((s) => s.user?.role === 'owner');
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const sel = new Set(selection);

  const chip = 'vx-btn !min-h-[28px] !px-2.5 !text-[11px]';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="vx-label mr-1">Select</span>
        <button type="button" className={chip} onClick={() => consoleCtl.selectAll()} title="Select all (A)">
          All <span className="vx-mono opacity-60">A</span>
        </button>
        <button
          type="button"
          className={chip}
          onClick={() => consoleCtl.selectNone()}
          title="Select none (N)"
        >
          None <span className="vx-mono opacity-60">N</span>
        </button>
        <button
          type="button"
          className={chip}
          onClick={() => consoleCtl.invertSelection()}
          title="Invert selection (I)"
        >
          Invert <span className="vx-mono opacity-60">I</span>
        </button>
        <span className="ml-1 vx-mono text-[11px] text-muted">
          {selection.length}/{roomCount}
        </span>
        {groups.length > 0 && <span className="mx-1 h-5 w-px bg-line" />}
        {groups.map((g) => {
          const all = g.roomIds.length > 0 && g.roomIds.every((id) => sel.has(id));
          const some = g.roomIds.some((id) => sel.has(id));
          return (
            <button
              key={g.id}
              type="button"
              aria-pressed={all}
              onClick={() => consoleCtl.toggleGroup(g.id)}
              className={cx(chip, all && 'vx-on', !all && some && 'border-dashed')}
              style={{ ['--accent' as string]: g.color }}
              title={`Toggle all rooms in ${g.name}`}
            >
              <span className="h-2 w-2" style={{ background: g.color }} />
              {g.name}
              <span className="vx-mono opacity-60">{g.roomIds.length}</span>
            </button>
          );
        })}
        {isOwner && (
          <button
            type="button"
            className={cx(chip, 'vx-ghost')}
            onClick={() => useConsole.setState({ modal: 'groups' })}
            title="Edit groups / floors"
          >
            <Icon name="layers" size={12} /> Groups
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="vx-label mr-1">Scenes</span>
        {scenes.map((s, i) => {
          const match = s.roomIds.length === selection.length && s.roomIds.every((id) => sel.has(id));
          return (
            <span key={s.id} className="group relative">
              <button
                type="button"
                className={cx(chip, match && 'vx-on')}
                onClick={() => consoleCtl.applyScene(s.id)}
                title={i < 9 ? `Recall (Shift+${i + 1})` : 'Recall'}
              >
                {s.name}
                {i < 9 && <span className="vx-mono opacity-60">⇧{i + 1}</span>}
              </button>
              <button
                type="button"
                className="absolute -top-1.5 -right-1.5 hidden h-4 w-4 items-center justify-center rounded-full border border-line-strong bg-bg text-muted group-hover:flex hover:text-red"
                aria-label={`Delete scene ${s.name}`}
                onClick={() =>
                  confirm(`Delete scene "${s.name}"?`) &&
                  void api(`/api/scenes/${s.id}`, { method: 'DELETE' })
                }
              >
                <Icon name="x" size={9} />
              </button>
            </span>
          );
        })}
        {naming ? (
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void consoleCtl.saveScene(name.trim());
              setName('');
              setNaming(false);
            }}
          >
            <input
              className="vx-input !min-h-[28px] !w-40 !text-xs"
              autoFocus
              placeholder="Scene name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => !name && setNaming(false)}
              onKeyDown={(e) => e.key === 'Escape' && setNaming(false)}
            />
            <button type="submit" className={chip}>
              Save
            </button>
          </form>
        ) : (
          <button
            type="button"
            className={cx(chip, 'vx-ghost')}
            onClick={() => setNaming(true)}
            disabled={!selection.length}
            title="Save the current selection as a scene"
          >
            <Icon name="plus" size={12} /> Save scene
          </button>
        )}
      </div>
    </div>
  );
}
