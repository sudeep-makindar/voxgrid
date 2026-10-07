import { useState } from 'react';
import { motion } from 'framer-motion';
import { consoleCtl } from '../controller';
import { Button, Field } from '../../ui/primitives';

export function AuthScreen({ mode }: { mode: 'setup' | 'login' }) {
  const [username, setUsername] = useState(mode === 'setup' ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (mode === 'setup' && password !== confirm) return setErr('Passwords do not match');
    setBusy(true);
    try {
      if (mode === 'setup') await consoleCtl.setup(username, password);
      else await consoleCtl.login(username, password);
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center p-4">
      <motion.form
        onSubmit={submit}
        initial={{ y: 24, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        className="vx-glass w-full max-w-md"
      >
        <div className="flex flex-col gap-5 p-7">
          <div>
            <div className="vx-display vx-glow-text text-3xl font-black">VOXGRID</div>
            <div className="vx-label mt-1">
              {mode === 'setup' ? 'First launch · create the admin account' : 'Mission control · sign in'}
            </div>
          </div>
          {mode === 'setup' && (
            <p className="text-sm text-muted">
              This password protects the broadcast console. It is stored as an argon2 hash on this machine —
              there is no default password.
            </p>
          )}
          <Field label="Username">
            <input
              className="vx-input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus={mode === 'login'}
            />
          </Field>
          <Field label="Password" hint={mode === 'setup' ? 'At least 8 characters.' : undefined}>
            <input
              className="vx-input"
              type="password"
              autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus={mode === 'setup'}
            />
          </Field>
          {mode === 'setup' && (
            <Field label="Confirm password">
              <input
                className="vx-input"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </Field>
          )}
          {err && <div className="text-sm text-red">{err}</div>}
          <Button
            type="submit"
            disabled={busy || !username || !password}
            icon={mode === 'setup' ? 'shield' : 'power'}
            className="!min-h-[44px]"
          >
            {busy ? 'Working…' : mode === 'setup' ? 'Create admin & continue' : 'Sign in'}
          </Button>
        </div>
      </motion.form>
    </div>
  );
}
