import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bookmark,
  Calculator,
  ChevronDown,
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

interface NavItem {
  id: NavSection;
  label: string;
  shortLabel: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PRIMARY_NAV: NavItem[] = [
  { id: 'coder', label: 'Auto-Coder', shortLabel: 'Auto-Coder', description: 'Single-chart ICD-10-CM coding', icon: Stethoscope },
  { id: 'explorer', label: 'Code Explorer', shortLabel: 'Explorer', description: 'Search FY2027 codes & rules', icon: FileSearch },
  { id: 'icd11', label: 'WHO ICD-11', shortLabel: 'WHO ICD-11', description: 'Embedded ICD-11 coding tool', icon: Globe },
  { id: 'batch', label: 'Batch Queue', shortLabel: 'Batch', description: 'Process multiple charts', icon: Layers },
];

const MORE_NAV: NavItem[] = [
  { id: 'playbook', label: 'Playbook', shortLabel: 'Playbook', description: 'Saved coding notes & tips', icon: Bookmark },
  { id: 'history', label: 'Shift History', shortLabel: 'Shift History', description: 'Signed reviews from this browser', icon: History },
  { id: 'em', label: 'E/M Reference', shortLabel: 'E/M Reference', description: '2023+ AMA MDM & time guide', icon: Calculator },
  { id: 'accuracy', label: 'Accuracy Lab', shortLabel: 'Accuracy Lab', description: 'Benchmark suite & dataset hashes', icon: Activity },
];

const ALL_NAV: NavItem[] = [...PRIMARY_NAV, ...MORE_NAV];

export default function App() {
  const [active, setActive] = useState<NavSection>('coder');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(loadInitialTheme);

  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [meta, setMeta] = useState<AppMeta | null>(null);

  const [explorerSeed, setExplorerSeed] = useState('');
  const [playbook, setPlaybook] = useState<PlaybookEntry[]>(loadPlaybook);
  const [reviews, setReviews] = useState<SignedReview[]>(loadSignedReviews);
  const [toast, setToast] = useState<string | null>(null);

  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [moreMenuOpen]);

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
    if (!IS_STATIC_MODE) {
      authFetch('/api/workflow/approvals')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && Array.isArray(data.approvals)) {
            const serverList = data.approvals as SignedReview[];
            setReviews((prev) => {
              const seen = new Set(serverList.map((item) => item.id));
              const merged = [...serverList, ...prev.filter((item) => !seen.has(item.id))];
              saveSignedReviews(merged);
              return merged;
            });
          }
        })
        .catch(() => {
          // keep local cached reviews on transient failure
        });
    }
  }, [authStatus?.authenticated]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  };

  const navigate = (section: NavSection) => {
    setActive(section);
    setMoreMenuOpen(false);
    setMobileMenuOpen(false);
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

  const handleAddManyPlaybook = (incoming: PlaybookEntry[]) => {
    setPlaybook((prev) => {
      const seen = new Set(prev.map((x) => x.code));
      const additions = incoming.filter((e) => {
        if (seen.has(e.code)) return false;
        seen.add(e.code);
        return true;
      });
      if (additions.length === 0) return prev;
      const next = [...additions, ...prev];
      savePlaybook(next);
      showToast(`Added ${additions.length} code${additions.length === 1 ? '' : 's'} to Playbook.`);
      return next;
    });
  };

  const handleSignOff = (review: SignedReview) => {
    setReviews((prev) => {
      const next = [review, ...prev.filter((x) => x.id !== review.id)];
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
    if (!IS_STATIC_MODE && id.startsWith('apr-')) {
      void authFetch(`/api/workflow/approvals/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {
        // ignore transient delete errors
      });
    }
  };

  const handleClearReviews = () => {
    setReviews([]);
    saveSignedReviews([]);
    if (!IS_STATIC_MODE) {
      void authFetch('/api/workflow/approvals/clear', { method: 'POST' }).catch(() => {
        // ignore transient clear errors
      });
    }
    showToast('Shift history cleared.');
  };

  const jumpToExplorer = (query: string) => {
    setExplorerSeed(query);
    navigate('explorer');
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

  const activeMoreItem = MORE_NAV.find((n) => n.id === active);

  return (
    <div className="min-h-screen bg-canvas text-ink flex flex-col">
      {/* Three-Zone Horizontal Top Navigation */}
      <header className="sticky top-0 z-40 h-16 border-b border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => navigate('coder')}
            className="text-[17px] font-semibold tracking-tight text-ink whitespace-nowrap shrink-0 hover:text-accent transition-colors cursor-pointer"
          >
            Homecare Coding
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links */}
          <nav className="hidden md:flex items-center gap-6 h-full" aria-label="Primary workspace navigation">
            {PRIMARY_NAV.map((item) => {
              const isActive = active === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  className={`relative flex h-full items-center text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive ? 'text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <span>{item.shortLabel}</span>
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
                    />
                  )}
                </button>
              );
            })}

            <div className="relative flex h-full items-center" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setMoreMenuOpen((prev) => !prev)}
                aria-expanded={moreMenuOpen}
                aria-haspopup="menu"
                className={`relative flex h-full items-center gap-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeMoreItem || moreMenuOpen ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span>{activeMoreItem ? activeMoreItem.shortLabel : 'Tools'}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-150 ${moreMenuOpen ? 'rotate-180' : ''}`}
                />
                {activeMoreItem && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
                  />
                )}
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-[calc(100%-6px)] z-50 w-64 rounded-xl border border-line bg-surface p-1.5 shadow-lg"
                >
                  {MORE_NAV.map((item) => {
                    const Icon = item.icon;
                    const isActive = active === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        onClick={() => navigate(item.id)}
                        className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-accent-soft text-accent-ink'
                            : 'text-ink-secondary hover:bg-surface-muted hover:text-ink'
                        }`}
                      >
                        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium leading-tight">{item.label}</p>
                          <p className="mt-0.5 text-xs text-ink-muted leading-snug">{item.description}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </nav>

          {/* Zone 3: Theme Switch & Primary Action */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>

            {IS_STATIC_MODE ? (
              active !== 'coder' && (
                <button
                  type="button"
                  onClick={() => navigate('coder')}
                  className="hidden sm:inline-flex rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  New Chart
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => (active === 'coder' ? setAccountOpen(true) : navigate('coder'))}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {active === 'coder' ? (
                  <>
                    <User className="h-3.5 w-3.5" />
                    <span>Account</span>
                  </>
                ) : (
                  <span>New Chart</span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              className="md:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary hover:bg-surface-muted cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Top-Down Navigation Menu (no left drawer) */}
        {mobileMenuOpen && (
          <div className="md:hidden border-b border-line bg-surface px-4 py-3 shadow-lg">
            <nav className="grid grid-cols-2 gap-1.5" aria-label="Mobile navigation">
              {ALL_NAV.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(item.id)}
                    className={`flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-accent-soft text-accent-ink'
                        : 'text-ink-secondary hover:bg-surface-muted hover:text-ink'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.shortLabel}</span>
                  </button>
                );
              })}
            </nav>
            {!IS_STATIC_MODE && (
              <div className="mt-3 border-t border-line pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setAccountOpen(true);
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted cursor-pointer"
                >
                  <User className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{authStatus.username ?? 'admin'} · Account</span>
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      {/* Full-Width Workspace Viewport */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {active === 'coder' && (
          <AutoCoderView
            meta={meta}
            onSignOff={handleSignOff}
            onAddPlaybook={handleAddPlaybook}
            onJumpToExplorer={jumpToExplorer}
            onOpenIcd11={() => navigate('icd11')}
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
            onAddMany={handleAddManyPlaybook}
            onRemove={handleRemovePlaybook}
            onJumpToExplorer={jumpToExplorer}
          />
        )}
        {active === 'history' && (
          <ShiftHistoryView
            reviews={reviews}
            onRemove={handleRemoveReview}
            onClearAll={handleClearReviews}
          />
        )}
        {active === 'em' && <EmCalculatorView />}
        {active === 'accuracy' && <AccuracyLabView meta={meta} />}
      </main>

      {/* Quiet Reference Footer */}
      <footer className="mt-auto border-t border-line bg-surface">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-4 text-xs text-ink-muted sm:px-6 lg:px-8">
          <p className="tabular-nums">
            CDC {meta?.release ?? 'FY2027'} ICD-10-CM
            <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
            {(meta?.totalRecords ?? 98403).toLocaleString()} codes
            <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
            {(meta?.codesWithRules ?? 10100).toLocaleString()} official rules
          </p>
          {IS_STATIC_MODE ? (
            <p>Static browser mode</p>
          ) : (
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              className="text-ink-secondary hover:text-ink transition-colors cursor-pointer"
            >
              {authStatus.username ?? 'admin'} · Account settings
            </button>
          )}
        </div>
      </footer>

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
