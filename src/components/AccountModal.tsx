import React, { useEffect, useState } from 'react';
import { LogOut, X } from 'lucide-react';
import type { AuthStatus } from '../types.ts';
import { authFetch } from '../lib/authFetch.ts';

interface AccountModalProps {
  authStatus: AuthStatus;
  onClose: () => void;
  onSignedOut: () => void;
}

export function AccountModal({ authStatus, onClose, onSignedOut }: AccountModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const minLen = authStatus.minPasswordLength || 12;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (newPassword.length < minLen) {
      setMessage({ type: 'err', text: `New password must be at least ${minLen} characters.` });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage({ type: 'err', text: 'New passwords do not match.' });
      return;
    }
    setSaving(true);
    try {
      const resp = await authFetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setMessage({ type: 'err', text: typeof data?.error === 'string' ? data.error : 'Unable to update password.' });
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setMessage({ type: 'ok', text: 'Password updated and other active sessions signed out.' });
    } catch {
      setMessage({ type: 'err', text: 'Network error while updating password.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = async () => {
    await authFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    onSignedOut();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-xl border border-line bg-surface p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line pb-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Account & Session</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Signed in as <span className="font-mono text-ink">{authStatus.username ?? 'admin'}</span>
              {authStatus.expiresAt && (
                <>
                  <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                  Expires {new Date(authStatus.expiresAt).toLocaleDateString()}
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account dialog"
            className="rounded-md p-1 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {authStatus.envConfigured ? (
          <p className="text-xs text-ink-muted leading-relaxed">
            Your login credentials are managed via <span className="font-mono">ADMIN_USERNAME</span> and <span className="font-mono">ADMIN_PASSWORD</span> in Settings → Secrets.
          </p>
        ) : (
          <form onSubmit={handlePasswordChange} className="space-y-3">
            <p className="text-xs font-semibold text-ink">Change password</p>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Current password"
              className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent"
            />
            <input
              type="password"
              required
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={`New password (min ${minLen} characters)`}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent"
            />
            <input
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm new password"
              className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent"
            />
            {message && (
              <p className={`text-xs ${message.type === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                {message.text}
              </p>
            )}
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        )}

        <div className="flex items-center justify-between border-t border-line pt-4">
          <span className="text-xs text-ink-muted">30-day HTTP-only session cookie</span>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-red-600 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}
