import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Icon, type IconName } from './Icon';

export function cx(...c: Array<string | false | null | undefined>): string {
  return c.filter(Boolean).join(' ');
}

export function Panel({
  title,
  icon,
  actions,
  children,
  className = '',
  bodyClass = '',
  live,
  onAir,
  small,
}: {
  title?: ReactNode;
  icon?: IconName;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  live?: boolean;
  onAir?: boolean;
  small?: boolean;
}) {
  return (
    <section
      className={cx(
        'vx-glass flex flex-col min-h-0',
        small && 'vx-sm',
        live && 'vx-live',
        onAir && 'vx-onair',
        className,
      )}
    >
      {(title || actions) && (
        <header className="flex items-center gap-2 px-4 pt-3 pb-2">
          {icon && <Icon name={icon} size={14} className="text-accent" />}
          <h2 className="vx-label flex-1 truncate">{title}</h2>
          {actions}
        </header>
      )}
      <div className={cx('min-h-0 flex-1 px-4 pb-4', bodyClass)}>{children}</div>
    </section>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: IconName;
  variant?: 'default' | 'ghost' | 'danger' | 'warn';
  on?: boolean;
  size?: 'sm' | 'md';
};

export function Button({
  icon,
  variant = 'default',
  on,
  size = 'md',
  className = '',
  children,
  ...rest
}: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'vx-btn',
        variant === 'ghost' && 'vx-ghost',
        variant === 'danger' && 'vx-danger',
        variant === 'warn' && 'vx-warn',
        on && 'vx-on',
        !children && 'vx-icon-btn',
        size === 'sm' && '!min-h-[28px] !text-[11px] !px-2',
        className,
      )}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 13 : 15} />}
      {children}
    </button>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cx(
        'flex items-center justify-between gap-3 py-1 text-sm select-none',
        disabled ? 'opacity-50' : 'cursor-pointer',
      )}
    >
      <span className="text-muted">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className="vx-switch"
        onClick={() => onChange(!checked)}
      />
    </label>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  disabled,
}: {
  label?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  disabled?: boolean;
}) {
  const id = useId();
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className={cx('flex flex-col gap-0.5', disabled && 'opacity-50')}>
      {label && (
        <div className="flex items-baseline justify-between text-xs">
          <label htmlFor={id} className="text-muted uppercase tracking-wider">
            {label}
          </label>
          <span className="vx-mono text-text/90">{format ? format(value) : value}</span>
        </div>
      )}
      <input
        id={id}
        type="range"
        className="vx-range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        style={{ ['--fill' as string]: `${fill}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(Math.min(max, Math.max(min, 0)))}
      />
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="vx-label !text-[10px]">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Modal({
  open,
  onClose,
  title,
  icon,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: IconName;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.setTimeout(
      () => ref.current?.querySelector<HTMLElement>('input,select,textarea,button')?.focus(),
      50,
    );
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-3 pt-[6vh] backdrop-blur-sm sm:p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ y: 24, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 12, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            className={cx('vx-glass w-full', wide ? 'max-w-4xl' : 'max-w-lg')}
          >
            <header className="flex items-center gap-2 border-b border-line px-5 py-3">
              {icon && <Icon name={icon} className="text-accent" />}
              <h2 className="vx-display flex-1 text-sm uppercase">{title}</h2>
              <Button variant="ghost" icon="x" aria-label="Close" onClick={onClose} />
            </header>
            <div className="max-h-[78vh] overflow-y-auto p-5">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="vx-mono inline-flex min-w-[22px] items-center justify-center border border-line-strong bg-bg2 px-1.5 text-[11px] text-text">
      {children}
    </kbd>
  );
}

export function Badge({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'muted' | 'cyan' | 'green' | 'amber' | 'red' | 'magenta';
}) {
  const c = {
    muted: 'text-muted border-line',
    cyan: 'text-cyan border-cyan/40',
    green: 'text-green border-green/40',
    amber: 'text-amber border-amber/40',
    red: 'text-red border-red/50',
    magenta: 'text-magenta border-magenta/40',
  }[tone];
  return (
    <span
      className={cx(
        'vx-mono inline-flex items-center gap-1 border px-1.5 py-px text-[10px] uppercase tracking-wider',
        c,
      )}
    >
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-6 text-center text-sm text-muted">{children}</div>;
}
