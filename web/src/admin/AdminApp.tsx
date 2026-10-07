import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useConsole } from './store';
import { consoleCtl } from './controller';
import { Backdrop } from '../ui/viz';
import { AuthScreen } from './components/AuthScreen';
import { BootSequence } from './components/BootSequence';
import { Dashboard } from './components/Dashboard';
import { Toasts } from './components/Toasts';

export default function AdminApp() {
  const phase = useConsole((s) => s.phase);

  useEffect(() => {
    document.title = 'VOXGRID · Mission Control';
    void consoleCtl.init();
  }, []);

  return (
    <div className="relative h-full">
      <Backdrop />
      <AnimatePresence mode="wait">
        <motion.div
          key={phase === 'console' ? 'console' : phase}
          className="relative z-10 h-full"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25 }}
        >
          {phase === 'loading' && (
            <div className="flex h-full items-center justify-center">
              <div className="vx-label animate-pulse">Contacting server…</div>
            </div>
          )}
          {(phase === 'setup' || phase === 'login') && <AuthScreen mode={phase} />}
          {phase === 'boot' && <BootSequence />}
          {phase === 'console' && <Dashboard />}
        </motion.div>
      </AnimatePresence>
      <Toasts />
    </div>
  );
}
