import { useState } from 'react';
import type { FormEvent } from 'react';
import { Lock, ShieldCheck, Eye, EyeOff, KeyRound } from 'lucide-react';
import { setAuthToken } from '../lib/authFetch';

interface LoginGateProps {
  setupRequired: boolean;
  envConfigured: boolean;
  minPasswordLength: number;
  onRequireSetup?: () => void;
  onAlreadyConfigured?: (envConfigured: boolean) => void;
  onAuthenticated: (username: string, expiresAt: string | null, envConfigured: boolean) => void;
}

export function LoginGate({
  setupRequired,
  envConfigured,
  minPasswordLength,
  onRequireSetup,
  onAlreadyConfigured,
  onAuthenticated,
}: LoginGateProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (setupRequired) {
      if (password.length < minPasswordLength) {
        setError(`Choose a password with at least ${minPasswordLength} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!password) {
      setError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = setupRequired ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ username: username.trim() || 'admin', password }),
      });
      const data = (await res.json()) as {
        authenticated?: boolean;
        token?: string;
        username?: string;
        expiresAt?: string;
        envConfigured?: boolean;
        setupRequired?: boolean;
        error?: string;
      };
      if (data.setupRequired && !setupRequired && onRequireSetup) {
        onRequireSetup();
        setPassword('');
        setConfirmPassword('');
        setError('Server reset — please create your admin password below to continue.');
        return;
      }
      if (res.status === 409 && data.setupRequired === false && setupRequired && onAlreadyConfigured) {
        onAlreadyConfigured(Boolean(data.envConfigured));
        setConfirmPassword('');
        setError(data.error ?? 'Admin password is already set. Sign in below.');
        return;
      }
      if (!res.ok || !data.authenticated || !data.token) {
        setError(data.error ?? 'Sign-in failed. Please try again.');
        return;
      }
      setAuthToken(data.token);
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(data.username ?? 'admin', data.expiresAt ?? null, Boolean(data.envConfigured));
    } catch {
      setError('Could not reach the authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6 hc-fade-up">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-600 to-indigo-700 text-white shadow-lg">
            {setupRequired ? <KeyRound className="h-6 w-6" /> : <Lock className="h-6 w-6" />}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Homecare Coding Workbench
          </h1>
          <p className="text-sm text-slate-600">
            {setupRequired
              ? 'First-run admin setup — claim this workbench with a strong password.'
              : 'Sign in to access FY2027 ICD-10-CM coding, auditing, and WHO lookup.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="rounded-2xl border border-slate-200 bg-white/95 p-6 shadow-xl space-y-4">
          {error && (
            <p className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-medium text-red-800">
              {error}
            </p>
          )}

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Admin Username</span>
            <input
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700">
                {setupRequired ? `New Admin Password (min ${minPasswordLength} chars)` : 'Password'}
              </span>
              {setupRequired && (
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    password.length >= minPasswordLength ? 'text-emerald-700 font-medium' : 'text-slate-400'
                  }`}
                >
                  {password.length}/{minPasswordLength}
                </span>
              )}
            </div>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete={setupRequired ? 'new-password' : 'current-password'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={setupRequired ? 'Create a strong password…' : 'Enter password…'}
                className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-3 pr-10 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>

          {setupRequired && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Confirm Password</span>
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password…"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
              {confirmPassword.length > 0 && confirmPassword !== password && (
                <span className="block text-[11px] text-red-700">Passwords do not match yet.</span>
              )}
            </label>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="hc-btn-primary w-full rounded-lg py-2.5 text-sm font-semibold cursor-pointer disabled:opacity-60"
          >
            {submitting
              ? setupRequired
                ? 'Creating Admin Access…'
                : 'Signing In…'
              : setupRequired
                ? 'Claim Admin & Enter Workbench'
                : 'Sign In'}
          </button>

          <div className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2.5 text-[11px] leading-relaxed text-slate-600">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-700" />
            <span>
              {setupRequired
                ? 'Saved securely on the server (salted scrypt hash). Stays signed in on this browser until you click Sign Out.'
                : envConfigured
                  ? 'Protected by ADMIN_PASSCODE with lockout (5 attempts / 15 min). Stays signed in on this browser via a secure HttpOnly cookie until you sign out.'
                  : 'Protected with salted scrypt hashing and lockout (5 attempts / 15 min). Stays signed in on this browser via a secure HttpOnly cookie until you sign out.'}
            </span>
          </div>
        </form>
      </div>
    </div>
  );
}
