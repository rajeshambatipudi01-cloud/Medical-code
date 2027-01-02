import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bookmark,
  Calculator,
  FileSearch,
  Globe,
  History,
  Layers,
  Menu,
  Moon,
  Stethoscope,
  Sun,
  User,
  X,
} from 'lucide-react';
import type { AppMeta, AuthStatus, NavSection, PlaybookEntry, SignedReview } from './types.ts';
import { AutoCoderView } from './components/AutoCoderView.tsx';
import { CodeExplorerView } from './components/CodeExplorerView.tsx';
import { Icd11CodingToolView } from './components/Icd11CodingToolView.tsx';
import { BatchQueueView } from './components/BatchQueueView.tsx';
import { PlaybookView } from './components/PlaybookView.tsx';
import { ShiftHistoryView } from './components/ShiftHistoryView.tsx';
import { EmCalculatorView } from './components/EmCalculatorView.tsx';
import { AccuracyLabView } from './components/AccuracyLabView.tsx';
import { LoginGate } from './components/LoginGate.tsx';
import { AccountModal } from './components/AccountModal.tsx';
import { IS_STATIC_MODE, authFetch, setUnauthorizedHandler } from './lib/authFetch.ts';
import {
  loadInitialTheme,
  loadPlaybook,
  loadSignedReviews,
  savePlaybook,
  saveSignedReviews,
  saveTheme,
} from './lib/storage.ts';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'coder', label: 'Auto-Coder', icon: Stethoscope },
  { id: 'explorer', label: 'Code Explorer', icon: FileSearch },
  { id: 'icd11', label: 'WHO ICD-11', icon: Globe },
  { id: 'batch', label: 'Batch Queue', icon: Layers },
  { id: 'playbook', label: 'Playbook', icon: Bookmark },
  { id: 'history', label: 'Shift History', icon: History },
  { id: 'em', label: 'E/M Reference', icon: Calculator },
  { id: 'accuracy', label: 'Accuracy Lab', icon: Activity },
];

export default function App() {
  const [active, setActive] = useState<NavSection>('coder');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(loadInitialTheme);

  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [meta, setMeta] = useState<AppMeta | null>(null);

  const [explorerSeed, setExplorerSeed] = useState('');
  const [playbook, setPlaybook] = useState<PlaybookEntry[]>(loadPlaybook);
  const [reviews, setReviews] = useState<SignedReview[]>(loadSignedReviews);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    saveTheme(theme);
  }, [theme]);

  const checkSession = async () => {
    if (IS_STATIC_MODE) {
      setAuthStatus({
        authenticated: true,
        setupRequired: false,
        envConfigured: false,
        username: 'local-browser',
        expiresAt: null,
        minPasswordLength: 12,
      });
      setAuthChecking(false);
      return;
    }
    setAuthChecking(true);
    try {
      const resp = await fetch('/api/auth/me', { credentials: 'include' });
      if (resp.ok) {
        const status = (await resp.json()) as AuthStatus;
        setAuthStatus(status);
      } else {
        setAuthStatus({
          authenticated: false,
          setupRequired: false,
          envConfigured: false,
          username: null,
          expiresAt: null,
          minPasswordLength: 12,
        });
      }
    } catch {
      setAuthStatus({
        authenticated: false,
        setupRequired: false,
        envConfigured: false,
        username: null,
        expiresAt: null,
        minPasswordLength: 12,
      });
    } finally {
      setAuthChecking(false);
    }
  };

  useEffect(() => {
    void checkSession();
  }, []);

  useEffect(() => {
    if (IS_STATIC_MODE) return;
    setUnauthorizedHandler(() => {
      setAuthStatus((prev) =>
        prev ? { ...prev, authenticated: false, username: null, expiresAt: null } : null,
      );
      setAccountOpen(false);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!authStatus?.authenticated) {
      setMeta(null);
      return;
    }
    authFetch('/api/meta')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setMeta(data as AppMeta);
      })
      .catch(() => {
        // ignore meta fetch error
      });
  }, [authStatus?.authenticated]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  };

  const handleAddPlaybook = (entry: PlaybookEntry) => {
    setPlaybook((prev) => {
      if (prev.some((x) => x.code === entry.code)) {
        showToast(`${entry.code} is already in your Playbook.`);
        return prev;
      }
      const next = [entry, ...prev];
      savePlaybook(next);
      showToast(`Saved ${entry.code} to Playbook.`);
      return next;
    });
  };

  const handleRemovePlaybook = (id: string) => {
    setPlaybook((prev) => {
      const next = prev.filter((x) => x.id !== id);
      savePlaybook(next);
      return next;
    });
  };

  const handleSignOff = (review: SignedReview) => {
    setReviews((prev) => {
      const next = [review, ...prev];
      saveSignedReviews(next);
      return next;
    });
  };

  const handleSignOffMany = (incoming: SignedReview[]) => {
    setReviews((prev) => {
      const next = [...incoming, ...prev];
      saveSignedReviews(next);
      return next;
    });
  };

  const handleRemoveReview = (id: string) => {
    setReviews((prev) => {
      const next = prev.filter((x) => x.id !== id);
      saveSignedReviews(next);
      return next;
    });
  };

  const jumpToExplorer = (query: string) => {
    setExplorerSeed(query);
    setActive('explorer');
  };

  if (authChecking || !authStatus) {
    return (
      <div className="min-h-screen bg-canvas text-ink flex items-center justify-center">
        <p className="text-sm text-ink-muted">Checking session...</p>
      </div>
    );
  }

  if (!authStatus.authenticated) {
    return (
      <LoginGate
        authStatus={authStatus}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
        onAuthenticated={(next) => setAuthStatus(next)}
      />
    );
  }

  const activeLabel = NAV_ITEMS.find((n) => n.id === active)?.label ?? 'Auto-Coder';

  return (
    <div className="min-h-screen bg-canvas text-ink flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[248px] lg:shrink-0 lg:flex-col border-r border-line bg-surface">
        <div className="flex h-14 items-center px-5 border-b border-line">
          <span className="text-[15px] font-semibold tracking-tight text-ink whitespace-nowrap">
            Homecare Coding
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Workspace sections">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActive(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-accent-soft text-accent-ink'
                    : 'text-ink-secondary hover:bg-surface-muted hover:text-ink'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-line px-4 py-3 space-y-2">
          <div className="px-1 text-xs text-ink-muted space-y-0.5">
            <p className="font-medium text-ink-secondary">CDC {meta?.release ?? 'FY2027'} Reference</p>
            <p className="tabular-nums">
              {(meta?.totalRecords ?? 98403).toLocaleString()} codes · {(meta?.codesWithRules ?? 10100).toLocaleString()} rules
            </p>
          </div>
          {IS_STATIC_MODE ? (
            <p className="px-1 text-[11px] text-ink-muted">Static browser mode</p>
          ) : (
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer"
            >
              <User className="h-4 w-4 shrink-0" />
              <span className="truncate">{authStatus.username ?? 'admin'} · Account</span>
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 flex w-64 max-w-[80vw] flex-col bg-surface border-r border-line">
            <div className="flex h-14 items-center justify-between px-4 border-b border-line">
              <span className="text-[15px] font-semibold text-ink">Homecare Coding</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActive(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium whitespace-nowrap cursor-pointer ${
                      isActive ? 'bg-accent-soft text-accent-ink' : 'text-ink-secondary hover:bg-surface-muted'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-line p-3">
              {IS_STATIC_MODE ? (
                <p className="px-2 text-xs text-ink-muted">Static browser mode</p>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setAccountOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted cursor-pointer"
                >
                  <User className="h-4 w-4 shrink-0" />
                  <span className="truncate">{authStatus.username ?? 'admin'} · Account</span>
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-line bg-surface/95 backdrop-blur px-4 lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden rounded-md p-1.5 text-ink-secondary hover:bg-surface-muted cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-ink-muted hidden sm:inline">Workbench</span>
              <span className="text-line-strong hidden sm:inline" aria-hidden="true">/</span>
              <span className="font-semibold text-ink truncate">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
            {!(IS_STATIC_MODE && active === 'coder') && (
              <button
                type="button"
                onClick={() => (active === 'coder' ? setAccountOpen(true) : setActive('coder'))}
                className="rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {active === 'coder' ? 'Account' : 'New Chart'}
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 lg:px-8">
          {active === 'coder' && (
            <AutoCoderView
              meta={meta}
              onSignOff={handleSignOff}
              onAddPlaybook={handleAddPlaybook}
              onJumpToExplorer={jumpToExplorer}
            />
          )}
          {active === 'explorer' && (
            <CodeExplorerView
              meta={meta}
              initialQuery={explorerSeed}
              onAddPlaybook={handleAddPlaybook}
            />
          )}
          {active === 'icd11' && (
            <Icd11CodingToolView onAddPlaybook={handleAddPlaybook} />
          )}
          {active === 'batch' && (
            <BatchQueueView onSignOffMany={handleSignOffMany} />
          )}
          {active === 'playbook' && (
            <PlaybookView
              entries={playbook}
              onAdd={handleAddPlaybook}
              onRemove={handleRemovePlaybook}
              onJumpToExplorer={jumpToExplorer}
            />
          )}
          {active === 'history' && (
            <ShiftHistoryView reviews={reviews} onRemove={handleRemoveReview} />
          )}
          {active === 'em' && <EmCalculatorView />}
          {active === 'accuracy' && <AccuracyLabView meta={meta} />}
        </main>
      </div>

      {!IS_STATIC_MODE && accountOpen && (
        <AccountModal
          authStatus={authStatus}
          onClose={() => setAccountOpen(false)}
          onSignedOut={() => {
            setAccountOpen(false);
            setAuthStatus((prev) =>
              prev ? { ...prev, authenticated: false, username: null, expiresAt: null } : null,
            );
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 rounded-lg border border-line bg-ink px-4 py-2.5 text-xs font-medium text-surface shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
