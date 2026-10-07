import { AnimatePresence, motion } from 'framer-motion';
import { useConsole } from '../store';
import { Icon } from '../../ui/Icon';

export function Toasts() {
  const toasts = useConsole((s) => s.toasts);
  return (
    <div
      className="pointer-events-none fixed right-3 bottom-3 z-[70] flex w-[min(92vw,380px)] flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ x: 40, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 40, opacity: 0 }}
            className="vx-glass vx-sm pointer-events-auto"
            style={{
              ['--accent' as string]: `var(--${t.kind === 'error' ? 'red' : t.kind === 'warn' ? 'amber' : t.kind === 'success' ? 'green' : 'cyan'})`,
            }}
          >
            <div className="flex items-start gap-2 px-3 py-2.5 text-sm">
              <Icon
                name={
                  t.kind === 'error' || t.kind === 'warn' ? 'alert' : t.kind === 'success' ? 'check' : 'bell'
                }
                className="mt-0.5 shrink-0 text-accent"
              />
              <span>{t.text}</span>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
