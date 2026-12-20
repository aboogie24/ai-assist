'use client';

import { ApiError, PASSWORD_MIN, type User } from '@ai-assist/core';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import { Home } from './home';

type View =
  | { kind: 'loading' }
  | { kind: 'unreachable'; message: string }
  | { kind: 'setup'; code: boolean }
  | { kind: 'login' }
  | { kind: 'home'; user: User };

export default function Page() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const status = await api.authStatus();
      if (status.setupRequired) return setView({ kind: 'setup', code: status.setupCode });
      try {
        setView({ kind: 'home', user: await api.me() });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return setView({ kind: 'login' });
        throw err;
      }
    } catch (err) {
      setView({ kind: 'unreachable', message: err instanceof Error ? err.message : 'Unknown error.' });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(e: FormEvent<HTMLFormElement>, action: 'setup' | 'login') {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password') ?? '');
    setError(null);
    if (action === 'setup' && password !== String(form.get('confirm') ?? '')) {
      return setError('The two passwords do not match.');
    }
    setBusy(true);
    try {
      const session =
        action === 'setup'
          ? await api.setup({ name: String(form.get('name') ?? ''), password, token: String(form.get('token') ?? '') || undefined })
          : await api.login({ password });
      setView({ kind: 'home', user: session.user });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api.logout().catch(() => {});
    setView({ kind: 'login' });
  }

  if (view.kind === 'home') return <Home user={view.user} onSignOut={() => void signOut()} />;

  return (
    <main className="auth">
      <section className="auth-brand" aria-label="Nefertiti">
        <div className="side-brand">
          <span className="orb small" aria-hidden />
          <span className="mark">Nefertiti</span>
        </div>
        <div className="auth-pitch">
          <div className="orb" aria-hidden />
          <p className="auth-line">Your own assistant, on your own server.</p>
          <p className="lede">Your profile, memory, files and history live in your database. Nothing is stored with a third party.</p>
        </div>
        <p className="hint">
          <span className={`dot ${view.kind === 'unreachable' ? 'bad' : view.kind === 'loading' ? '' : 'ok'}`} />
          {view.kind === 'unreachable' ? 'Server not reachable' : view.kind === 'loading' ? 'Looking for the server…' : 'Server reachable'}
        </p>
      </section>
      <section className="auth-form">

      {view.kind === 'loading' && <p className="lede">One moment…</p>}

      {view.kind === 'unreachable' && (
        <>
          <h1>I can&apos;t reach my server.</h1>
          <p className="lede">{view.message}</p>
          <button className="btn" onClick={() => void load()}>
            Try again
          </button>
        </>
      )}

      {view.kind === 'setup' && (
        <>
          <h1>Let&apos;s get acquainted.</h1>
          <p className="lede">This server has no owner yet. Tell me your name and choose a password. Everything stays on this machine.</p>
          <form className="card" onSubmit={(e) => void submit(e, 'setup')}>
            <label>
              What should I call you?
              <input name="name" autoComplete="name" required maxLength={80} autoFocus />
            </label>
            <label>
              Password
              <input name="password" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} />
            </label>
            <label>
              Password again
              <input name="confirm" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} />
            </label>
            <p className="hint">At least {PASSWORD_MIN} characters.</p>
            {view.code && (
              <label>
                Setup code
                <input name="token" type="password" autoComplete="off" required />
                <span className="hint">The SETUP_TOKEN this server was started with. It proves the server is yours to claim.</span>
              </label>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn" disabled={busy}>
              {busy ? 'Setting up…' : 'Claim this server'}
            </button>
          </form>
        </>
      )}

      {view.kind === 'login' && (
        <>
          <h1>Welcome back.</h1>
          <form className="card" onSubmit={(e) => void submit(e, 'login')}>
            <label>
              Password
              <input name="password" type="password" autoComplete="current-password" required autoFocus />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="hint">Forgot it? Set a new one with the server&apos;s set-password command. There is no email recovery, by design.</p>
          </form>
        </>
      )}

      </section>
    </main>
  );
}
