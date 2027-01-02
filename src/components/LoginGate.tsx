import React, { useState } from 'react';
import { Eye, EyeOff, Lock, Moon, Sun } from 'lucide-react';
import type { AuthStatus } from '../types.ts';
import { authFetch } from '../lib/authFetch.ts';

interface LoginGateProps {
  authStatus: AuthStatus;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onAuthenticated: (nextStatus: AuthStatus) => void;
}

export function LoginGate({ authStatus, theme, onToggleTheme, onAuthenticated }: LoginGateProps) {
  const isSetup = authStatus.setupRequired;
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const minLen = authStatus.minPasswordLength || 12;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isSetup) {
      if (password.length < minLen) {
        setError(`Choose a password with at least ${minLen} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/login';
      const resp = await authFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'Unable to sign in. Please try again.');
        return;
      }
      onAuthenticated(data as AuthStatus);
    } catch {
      setError('Unable to reach the server. Please refresh and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-ink flex flex-col">
      <header className="flex h-14 items-center justify-between border-b border-line bg-surface px-6">
        <span className="text-[15px] font-semibold tracking-tight text-ink">Homecare Coding</span>
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer"
        >
          {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-xl border border-line bg-surface p-7 space-y-6">
          <div className="space-y-1.5">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
              <Lock className="h-4 w-4" />
            </div>
            <h1 className="pt-2 text-xl font-semibold tracking-tight text-ink">
              {isSetup ? 'Set up admin sign-in' : 'Sign in to Workbench'}
            </h1>
            <p className="text-sm text-ink-muted leading-relaxed">
              {isSetup
                ? `Create the first administrator password (minimum ${minLen} characters). This setup form locks immediately after you claim access.`
                : 'Enter your administrator credentials to access the CDC FY2027 ICD-10-CM coding workbench.'}
            </p>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <label className="block">
              <span className="text-xs font-medium text-ink-secondary">Username</span>
              <input
                type="text"
                name="username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2.5 text-sm text-ink focus:border-accent"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-ink-secondary">
                {isSetup ? `Password (min ${minLen} chars)` : 'Password'}
              </span>
              <div className="relative mt-1">
                <input
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-line bg-canvas pl-3 pr-10 py-2.5 text-sm text-ink focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted hover:text-ink cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>

            {isSetup && (
              <label className="block">
                <span className="text-xs font-medium text-ink-secondary">Confirm password</span>
                <input
                  type={showPassword ? 'text' : 'password'}
                  name="confirmPassword"
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2.5 text-sm text-ink focus:border-accent"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting ? 'Please wait...' : isSetup ? 'Create Admin Account' : 'Sign In'}
            </button>
          </form>

          <p className="border-t border-line pt-4 text-xs text-ink-muted">
            {authStatus.envConfigured
              ? 'Credentials are verified against your server environment settings.'
              : 'Sessions last 30 days using HTTP-only cookies and salted scrypt password hashing.'}
          </p>
        </div>
      </main>
    </div>
  );
}
