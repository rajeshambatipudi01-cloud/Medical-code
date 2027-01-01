import { useEffect, useState } from 'react';
import { ClipboardCheck, BookOpen, ShieldCheck, Calculator, ListChecks, FileCheck2, Target, Layers, BookmarkCheck, LogOut, KeyRound, X, Eye, EyeOff } from 'lucide-react';
import { AutoCoderView } from './components/AutoCoderView';
import { MultiChartQueueView } from './components/MultiChartQueueView';
import { PersonalCodesView } from './components/PersonalCodesView';
import { WorkbenchView } from './components/WorkbenchView';
import { CodeBrowserView } from './components/CodeBrowserView';
import { BatchAuditView } from './components/BatchAuditView';
import { BenchmarkView } from './components/BenchmarkView';
import { GatesAuditView } from './components/GatesAuditView';
import { EmCalculatorView } from './components/EmCalculatorView';
import { LoginGate } from './components/LoginGate';
import { authFetch, setAuthToken, setOnUnauthorized } from './lib/authFetch';
import type { AuditEntry, GateConfig, Jurisdiction, ManifestResponse, NavView } from './types';

const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';

const GATES_STORAGE_KEY = 'hc_workbench_gates_v1';
const AUDIT_STORAGE_KEY = 'hc_workbench_audit_v1';

const DEFAULT_GATES: GateConfig = {
  codingEnabled: true,
  validationMode: 'token_assisted',
  enforceEffectiveDate: true,
  includeHeaders: false,
  indiaProfileValidated: false,
  allowUnreviewed: false,
  extractorMode: 'expanded_homecare',
};

const NAV_ITEMS: Array<{ id: NavView; label: string; icon: typeof ClipboardCheck; accent: string }> = [
  { id: 'playbook', label: 'My Playbook', icon: BookmarkCheck, accent: 'text-amber-300' },
  { id: 'auto', label: 'Auto-Code & Audit', icon: FileCheck2, accent: 'text-teal-300' },
  { id: 'queue', label: 'Multi-Chart Queue', icon: Layers, accent: 'text-sky-300' },
  { id: 'workbench', label: 'Manual Review', icon: ClipboardCheck, accent: 'text-emerald-300' },
  { id: 'browser', label: 'FY2027 Code Browser', icon: BookOpen, accent: 'text-indigo-300' },
  { id: 'batch', label: 'Batch Auditor', icon: ListChecks, accent: 'text-violet-300' },
  { id: 'benchmark', label: 'HH Benchmark', icon: Target, accent: 'text-orange-300' },
  { id: 'gates', label: 'Gates & Audit', icon: ShieldCheck, accent: 'text-rose-300' },
  { id: 'em', label: 'E/M Calculator', icon: Calculator, accent: 'text-cyan-300' },
];

export default function App() {
  const [view, setView] = useState<NavView>(IS_STATIC_MODE ? 'playbook' : 'auto');
  const [manifest, setManifest] = useState<ManifestResponse | null>(null);
  const [gates, setGates] = useState<GateConfig>(() => {
    try {
      const saved = localStorage.getItem(GATES_STORAGE_KEY);
      if (saved) return { ...DEFAULT_GATES, ...(JSON.parse(saved) as Partial<GateConfig>) };
    } catch {
      // ignore invalid localStorage
    }
    return DEFAULT_GATES;
  });

  const [auditLog, setAuditLog] = useState<AuditEntry[]>(() => {
    try {
      const saved = localStorage.getItem(AUDIT_STORAGE_KEY);
      if (saved) return JSON.parse(saved) as AuditEntry[];
    } catch {
      // ignore
    }
    return [];
  });

  const [authLoading, setAuthLoading] = useState(!IS_STATIC_MODE);
  const [authenticated, setAuthenticated] = useState(IS_STATIC_MODE);
  const [setupRequired, setSetupRequired] = useState(false);
  const [envConfigured, setEnvConfigured] = useState(false);
  const [minPasswordLength, setMinPasswordLength] = useState(12);
  const [authUser, setAuthUser] = useState<string | null>(null);
  const [showPwModal, setShowPwModal] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmNewPw, setConfirmNewPw] = useState('');
  const [showModalPw, setShowModalPw] = useState(false);
  const [pwStatus, setPwStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    if (IS_STATIC_MODE) return;
    const refreshAuthState = () => {
      fetch('/api/auth/me', { credentials: 'same-origin' })
        .then((res) => res.json())
        .then((data: { authenticated?: boolean; setupRequired?: boolean; envConfigured?: boolean; username?: string | null; minPasswordLength?: number }) => {
          setSetupRequired(Boolean(data.setupRequired));
          setEnvConfigured(Boolean(data.envConfigured));
          if (typeof data.minPasswordLength === 'number') setMinPasswordLength(data.minPasswordLength);
          setAuthenticated(Boolean(data.authenticated));
          setAuthUser(data.username ?? null);
        })
        .catch(() => {
          setAuthenticated(false);
        })
        .finally(() => setAuthLoading(false));
    };

    setOnUnauthorized(() => {
      setAuthenticated(false);
      setAuthUser(null);
      setManifest(null);
      refreshAuthState();
    });

    refreshAuthState();
    return () => setOnUnauthorized(null);
  }, []);

  useEffect(() => {
    if (IS_STATIC_MODE || !authenticated) return;
    authFetch('/api/manifest')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ManifestResponse | null) => {
        if (data) setManifest(data);
      })
      .catch(() => setManifest(null));
  }, [authenticated]);

  const handleLogout = async () => {
    try {
      await authFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network errors on logout
    }
    setAuthToken(null);
    setAuthenticated(false);
    setAuthUser(null);
    setManifest(null);
    setShowPwModal(false);
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwStatus(null);
    if (newPw.length < minPasswordLength) {
      setPwStatus({ ok: false, msg: `New password must be at least ${minPasswordLength} characters long.` });
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwStatus({ ok: false, msg: 'New passwords do not match.' });
      return;
    }
    setPwBusy(true);
    try {
      const res = await authFetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: currentPw, newPassword: newPw }),
      });
      const data = (await res.json()) as { ok?: boolean; token?: string; message?: string; error?: string };
      if (!res.ok || !data.ok) {
        setPwStatus({ ok: false, msg: data.error ?? 'Could not update password.' });
        return;
      }
      if (data.token) setAuthToken(data.token);
      setCurrentPw('');
      setNewPw('');
      setConfirmNewPw('');
      setPwStatus({ ok: true, msg: data.message ?? 'Password updated.' });
    } catch {
      setPwStatus({ ok: false, msg: 'Request failed.' });
    } finally {
      setPwBusy(false);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem(GATES_STORAGE_KEY, JSON.stringify(gates));
    } catch {
      // ignore
    }
  }, [gates]);

  useEffect(() => {
    try {
      localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(auditLog.slice(0, 100)));
    } catch {
      // ignore
    }
  }, [auditLog]);

  const logAudit = (action: string, detail: string, jurisdiction: Jurisdiction) => {
    setAuditLog((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
        action,
        detail,
        jurisdiction,
      },
      ...prev.slice(0, 99),
    ]);
  };

  const handleChangeGates = (next: GateConfig) => {
    setGates(next);
    logAudit(
      'gates.updated',
      `codingEnabled=${next.codingEnabled}, mode=${next.validationMode}, extractor=${next.extractorMode}`,
      'US',
    );
  };

  const visibleNavItems = IS_STATIC_MODE
    ? NAV_ITEMS.filter((n) => n.id === 'playbook')
    : NAV_ITEMS;
  const activeNav = visibleNavItems.find((n) => n.id === view) ?? visibleNavItems[0];

  if (!IS_STATIC_MODE && authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-600">
        Verifying session…
      </div>
    );
  }

  if (!IS_STATIC_MODE && !authenticated) {
    return (
      <LoginGate
        setupRequired={setupRequired}
        envConfigured={envConfigured}
        minPasswordLength={minPasswordLength}
        onRequireSetup={() => {
          setSetupRequired(true);
          setEnvConfigured(false);
        }}
        onAlreadyConfigured={(isEnv) => {
          setSetupRequired(false);
          setEnvConfigured(isEnv);
        }}
        onAuthenticated={(user, _expiresAt, isEnv) => {
          setAuthUser(user);
          setEnvConfigured(isEnv);
          setSetupRequired(false);
          setAuthenticated(true);
        }}
      />
    );
  }

  return (
    <div className="flex min-h-screen text-slate-900">
      {/* Sidebar */}
      <aside className="hc-sidebar hidden md:flex md:w-64 md:flex-col text-white shrink-0 shadow-xl">
        <div className="flex h-14 items-center border-b border-white/10 px-5">
          <span className="text-sm font-semibold tracking-tight text-white whitespace-nowrap">
            Homecare Coding
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap cursor-pointer transition-all duration-150 ${
                  active
                    ? 'bg-gradient-to-r from-teal-500/30 to-sky-500/25 text-white border border-teal-300/35 shadow-sm'
                    : 'text-slate-200/80 border border-transparent hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-white' : item.accent}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-4 text-[11px] leading-relaxed text-slate-200/80">
          <p className="font-semibold text-white">
            {IS_STATIC_MODE ? 'GitHub Pages Static Mode' : 'Synthetic Testing Mode'}
          </p>
          <p className="mt-1">
            {IS_STATIC_MODE
              ? 'My Playbook runs 100% locally in your browser.'
              : manifest
                ? `CDC FY2027 · ${manifest.us.billable_records.toLocaleString()} billable codes`
                : 'Loading FY2027 index…'}
          </p>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex flex-1 flex-col min-w-0">
        <header className="hc-header-bar sticky top-0 z-20 flex h-14 items-center justify-between gap-4 px-4 md:px-8 shrink-0">
          <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
            <span className="font-semibold text-teal-800 md:hidden whitespace-nowrap">
              Homecare Coding
            </span>
            <span className="hidden md:inline whitespace-nowrap text-slate-500">Homecare Coding</span>
            <span aria-hidden="true" className="text-slate-300">/</span>
            <span className="truncate font-semibold text-slate-900">{activeNav.label}</span>
          </div>

          <div className="flex items-center gap-1.5 md:hidden overflow-x-auto">
            {visibleNavItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  view === item.id
                    ? 'bg-gradient-to-r from-teal-600 to-sky-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {item.label.split(' ')[0]}
              </button>
            ))}
            {!IS_STATIC_MODE && !envConfigured && (
              <button
                type="button"
                onClick={() => {
                  setPwStatus(null);
                  setShowPwModal(true);
                }}
                className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 shrink-0 cursor-pointer"
                aria-label="Change password"
              >
                <KeyRound className="h-3.5 w-3.5" />
              </button>
            )}
            {!IS_STATIC_MODE && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-red-50 hover:text-red-700 shrink-0 cursor-pointer"
                aria-label="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="hidden md:flex items-center gap-3 text-xs text-slate-600 shrink-0">
            <span className="whitespace-nowrap font-medium">
              {IS_STATIC_MODE ? 'Personal Playbook · Browser Local' : 'US ICD-10-CM FY2027 · OASIS-E2'}
            </span>
            {!IS_STATIC_MODE && (
              <>
                <span aria-hidden="true" className="text-slate-300">|</span>
                <span className="font-medium text-slate-800 whitespace-nowrap">{authUser ?? 'admin'}</span>
                {!envConfigured && (
                  <button
                    type="button"
                    onClick={() => {
                      setPwStatus(null);
                      setShowPwModal(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                    title="Change password"
                  >
                    <KeyRound className="h-3 w-3" />
                    Password
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200 cursor-pointer whitespace-nowrap"
                >
                  <LogOut className="h-3 w-3" />
                  Sign Out
                </button>
              </>
            )}
          </div>
        </header>

        {showPwModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
            <form
              onSubmit={handleChangePassword}
              className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Change Admin Password</h2>
                <button
                  type="button"
                  onClick={() => setShowPwModal(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                  aria-label="Close modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {pwStatus && (
                <p className={`rounded-lg px-3 py-2 text-xs font-medium ${pwStatus.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
                  {pwStatus.msg}
                </p>
              )}
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Current Password</span>
                <div className="relative">
                  <input
                    type={showModalPw ? 'text' : 'password'}
                    autoComplete="current-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={currentPw}
                    onChange={(e) => setCurrentPw(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-9 text-sm focus:border-teal-700 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowModalPw((p) => !p)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label={showModalPw ? 'Hide passwords' : 'Show passwords'}
                  >
                    {showModalPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </label>
              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">New Password (min {minPasswordLength} chars)</span>
                  <span className={`font-mono text-[11px] tabular-nums ${newPw.length >= minPasswordLength ? 'text-emerald-700' : 'text-slate-400'}`}>
                    {newPw.length}/{minPasswordLength}
                  </span>
                </div>
                <input
                  type={showModalPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Confirm New Password</span>
                <input
                  type={showModalPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={confirmNewPw}
                  onChange={(e) => setConfirmNewPw(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
                {confirmNewPw.length > 0 && confirmNewPw !== newPw && (
                  <span className="block text-[11px] text-red-700">Passwords do not match yet.</span>
                )}
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPwModal(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={pwBusy}
                  className="hc-btn-primary rounded-lg px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-60"
                >
                  {pwBusy ? 'Updating…' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        )}

        <main className="flex-1 p-4 md:p-8 max-w-6xl w-full mx-auto">
          {view === 'playbook' && <PersonalCodesView />}
          {view === 'auto' && <AutoCoderView onLogAudit={logAudit} />}
          {view === 'queue' && <MultiChartQueueView onLogAudit={logAudit} />}
          {view === 'workbench' && (
            <WorkbenchView
              gates={gates}
              onChangeGates={handleChangeGates}
              onOpenGates={() => setView('gates')}
              onLogAudit={logAudit}
            />
          )}
          {view === 'browser' && <CodeBrowserView manifest={manifest} />}
          {view === 'batch' && <BatchAuditView />}
          {view === 'benchmark' && <BenchmarkView />}
          {view === 'gates' && (
            <GatesAuditView
              gates={gates}
              onChangeGates={handleChangeGates}
              manifest={manifest}
              auditLog={auditLog}
              onClearAudit={() => setAuditLog([])}
            />
          )}
          {view === 'em' && <EmCalculatorView />}
        </main>
      </div>
    </div>
  );
}
