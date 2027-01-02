import React, { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, ChevronDown, ChevronUp, Copy, Download, ExternalLink, Info, Search, Trash2, X } from 'lucide-react';
import * as ECT from '@whoicd/icd11ect';
import '@whoicd/icd11ect/style.css';
import type { PlaybookEntry, WhoClientConfig, WhoIcdEntityDetails } from '../types.ts';
import { authFetch } from '../lib/authFetch.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';

interface Icd11CodingToolViewProps {
  onAddPlaybook: (entry: PlaybookEntry) => void;
  embedded?: boolean;
  onExpandFull?: () => void;
}

interface SelectedIcd11Item {
  id: string;
  code: string;
  title: string;
  linearizationUri: string;
  foundationUri: string;
  selectedText: string;
  selectedAt: string;
}

const RELEASES = ['2026-01', '2025-01'];
const QUICK_SEARCHES = [
  'type 2 diabetes mellitus',
  'pressure ulcer',
  'essential hypertension',
  'chronic kidney disease',
  'heart failure',
];
const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'fr', label: 'Français' },
  { code: 'pt', label: 'Português' },
  { code: 'de', label: 'Deutsch' },
  { code: 'ar', label: 'العربية' },
  { code: 'zh', label: '中文' },
  { code: 'ru', label: 'Русский' },
];

export function Icd11CodingToolView({
  onAddPlaybook,
  embedded = false,
  onExpandFull,
}: Icd11CodingToolViewProps) {
  const ino = embedded ? '2' : '1';
  const [config, setConfig] = useState<WhoClientConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [releaseId, setReleaseId] = useState('2026-01');
  const [language, setLanguage] = useState('en');
  const [postcoordination, setPostcoordination] = useState(true);
  const [selected, setSelected] = useState<SelectedIcd11Item[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [ectReady, setEctReady] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [entityDetails, setEntityDetails] = useState<Record<string, WhoIcdEntityDetails>>({});
  const [loadingEntityId, setLoadingEntityId] = useState<string | null>(null);
  const [entityError, setEntityError] = useState<Record<string, string>>({});

  const inputRef = useRef<HTMLInputElement | null>(null);
  const configuredKeyRef = useRef<string | null>(null);
  const boundRef = useRef(false);
  const appliedReleaseRef = useRef<string | null>(null);
  const appliedLanguageRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    authFetch('/api/who/config')
      .then(async (r) => {
        if (!r.ok) throw new Error('Unable to load WHO ICD-11 configuration.');
        return (await r.json()) as WhoClientConfig;
      })
      .then((cfg) => {
        if (!active) return;
        setConfig(cfg);
        setReleaseId(cfg.releaseId || '2026-01');
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load WHO ICD-11 configuration.');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!config) return;
    // Only re-configure & bind when endpoint, auth mode, or post-coordination changes.
    // Release and language updates use ECT 1.8 runtime methods below.
    const key = `${config.apiServerUrl}|${config.apiSecured}|${postcoordination}`;
    if (configuredKeyRef.current === key && boundRef.current) return;
    configuredKeyRef.current = key;
    appliedReleaseRef.current = releaseId;
    appliedLanguageRef.current = language;
    setLoadError(null);

    try {
      const callbacks: ECT.EctCallbacks = {
        selectedEntityFunction: (entity: {
          code?: string;
          title?: string;
          bestMatchText?: string;
          selectedText?: string;
          linearizationUri?: string;
          foundationUri?: string;
          uri?: string;
        }) => {
          const code = String(entity.code ?? '').trim();
          const title = String(entity.title ?? entity.bestMatchText ?? entity.selectedText ?? '').trim();
          if (!code && !title) return;
          const item: SelectedIcd11Item = {
            id: `icd11-${code || Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
            code: code || 'Post-coord',
            title: title || 'Selected ICD-11 entity',
            linearizationUri: String(entity.linearizationUri ?? entity.uri ?? ''),
            foundationUri: String(entity.foundationUri ?? ''),
            selectedText: String(entity.selectedText ?? entity.bestMatchText ?? ''),
            selectedAt: new Date().toISOString(),
          };
          setSelected((prev) => {
            if (item.code !== 'Post-coord' && prev.some((p) => p.code === item.code && p.title === item.title)) {
              return prev;
            }
            return [item, ...prev];
          });
        },
      };

      if (config.apiSecured) {
        callbacks.getNewTokenFunction = async () => {
          const resp = await authFetch('/api/who/token');
          const data = (await resp.json().catch(() => ({}))) as { token?: string; error?: string };
          if (!resp.ok || !data.token) {
            const message = data.error || 'Unable to obtain WHO ICD-11 access token.';
            setLoadError(message);
            throw new Error(message);
          }
          setLoadError(null);
          return data.token;
        };
      }

      ECT.Handler.configure(
        {
          apiServerUrl: config.apiServerUrl,
          apiSecured: config.apiSecured,
          autoBind: false,
          source: config.linearization || 'mms',
          minorVersion: releaseId,
          language,
          popupMode: false,
          includePostcoordination: postcoordination,
          flexisearchAvailable: true,
          wordsAvailable: true,
          searchByCodeOrURI: true,
          height: '520px',
          enableKeyboardShortcuts: true,
        },
        callbacks,
      );
      ECT.Handler.bind(ino);
      boundRef.current = true;
      setEctReady(true);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to initialize WHO Embedded Coding Tool.');
    }
  }, [config, postcoordination, ino]);

  useEffect(() => {
    if (!boundRef.current || appliedReleaseRef.current === releaseId) return;
    appliedReleaseRef.current = releaseId;
    try {
      ECT.Handler.changeMinorVersion(ino, releaseId);
    } catch {
      // ignore runtime update error if widget is resetting
    }
  }, [releaseId, ino]);

  useEffect(() => {
    if (!boundRef.current || appliedLanguageRef.current === language) return;
    appliedLanguageRef.current = language;
    try {
      ECT.Handler.changeLanguage(ino, language);
    } catch {
      // ignore runtime update error if widget is resetting
    }
  }, [language, ino]);

  const handleRunSearch = (query?: string) => {
    const term = (query ?? inputRef.current?.value ?? '').trim();
    if (!term) {
      inputRef.current?.focus();
      return;
    }
    if (inputRef.current) inputRef.current.value = term;
    try {
      ECT.Handler.search(ino, term);
    } catch {
      // ignore if widget is still initializing
    }
  };

  const handleClearSearch = () => {
    try {
      ECT.Handler.clear(ino);
    } catch {
      // ignore
    }
    if (inputRef.current) inputRef.current.value = '';
    inputRef.current?.focus();
  };

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleExportCsv = () => {
    if (selected.length === 0) return;
    const headers = ['ICD-11 Code', 'Title', 'Release', 'Language', 'Linearization URI', 'Foundation URI'];
    const rows = selected.map((s) =>
      [s.code, s.title, releaseId, language, s.linearizationUri, s.foundationUri]
        .map(escapeCsvCell)
        .join(','),
    );
    downloadTextFile(`who-icd11-${releaseId}-codes.csv`, [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const handleToggleDetails = async (item: SelectedIcd11Item) => {
    if (expandedId === item.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.id);
    if (entityDetails[item.id]) return;

    const uri = item.linearizationUri || item.foundationUri;
    if (!uri) {
      setEntityError((prev) => ({ ...prev, [item.id]: 'No WHO entity URI available for this selection.' }));
      return;
    }

    setLoadingEntityId(item.id);
    setEntityError((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      const resp = await authFetch('/api/who/entity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uri, language }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setEntityError((prev) => ({ ...prev, [item.id]: data?.error ?? 'Unable to load WHO entity details.' }));
        return;
      }
      setEntityDetails((prev) => ({ ...prev, [item.id]: data as WhoIcdEntityDetails }));
    } catch {
      setEntityError((prev) => ({ ...prev, [item.id]: 'Network error while loading WHO entity details.' }));
    } finally {
      setLoadingEntityId(null);
    }
  };

  const modeLabel =
    config?.mode === 'production_oauth'
      ? 'Production OAuth (id.who.int)'
      : config?.mode === 'custom_container'
        ? 'Custom ICD-API container'
        : 'WHO developer test server';

  return (
    <div className={embedded ? 'space-y-4' : 'space-y-5'}>
      {embedded ? (
        <div className="rounded-xl border border-line bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">WHO ICD-11 MMS Coding Tool (India Workspace)</h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                Separate from US FY2027 ICD-10-CM
                <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                Release {releaseId} MMS
                {config && (
                  <>
                    <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                    <span>{modeLabel}</span>
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={releaseId}
                onChange={(e) => setReleaseId(e.target.value)}
                aria-label="ICD-11 release version"
                className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink focus:border-accent"
              >
                {RELEASES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                aria-label="ICD-11 language"
                className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink focus:border-accent"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>{l.label}</option>
                ))}
              </select>
              {onExpandFull && (
                <button
                  type="button"
                  onClick={onExpandFull}
                  className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Full view
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
          <p className="text-xs text-amber-800 dark:text-amber-300">
            India national profile validation is still required before submitting ICD-11 MMS codes in production.
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">WHO ICD-11 Embedded Coding Tool</h1>
            <p className="mt-1 text-sm text-ink-muted">
              India MMS coding system (separate from US FY2027 ICD-10-CM)
              <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
              Release {releaseId} MMS
              {config && (
                <>
                  <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                  <span>{modeLabel}</span>
                </>
              )}
            </p>
            <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
              National profile validation is still required before production submission.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={releaseId}
              onChange={(e) => setReleaseId(e.target.value)}
              aria-label="ICD-11 release version"
              className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus:border-accent"
            >
              {RELEASES.map((r) => (
                <option key={r} value={r}>Release {r}</option>
              ))}
            </select>

            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              aria-label="ICD-11 language"
              className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus:border-accent"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>{l.label}</option>
              ))}
            </select>

            <label className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={postcoordination}
                onChange={(e) => setPostcoordination(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              Post-coordination
            </label>
          </div>
        </div>
      )}

      {config?.mode === 'developer_test' && (
        <p className="text-xs text-ink-muted">
          Connected to WHO’s public developer test server (no credentials needed for testing).
          <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
          For production <span className="font-mono">id.who.int</span>, add{' '}
          <span className="font-mono">WHO_ICD_CLIENT_ID</span> / <span className="font-mono">WHO_ICD_CLIENT_SECRET</span> in{' '}
          <strong>Settings → Secrets</strong> (keys at{' '}
          <a
            href="https://icd.who.int/icdapi/Account/Login"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:text-ink"
          >
            icd.who.int/icdapi
          </a>
          ).
        </p>
      )}

      {config?.warning && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          {config.warning}
        </div>
      )}

      {loadError && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-sm text-red-800 dark:text-red-200">
          {loadError}
        </div>
      )}

      <div className={embedded ? 'space-y-4' : 'grid grid-cols-1 xl:grid-cols-12 gap-5 items-start'}>
        {/* Left: Official WHO Embedded Coding Tool */}
        <section className={`${embedded ? '' : 'xl:col-span-8 '}rounded-xl border border-line bg-surface p-4 space-y-3`}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleRunSearch();
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
              <input
                ref={inputRef}
                type="text"
                className="ctw-input w-full rounded-lg border border-line bg-canvas pl-9 pr-3 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-accent"
                autoComplete="off"
                data-ctw-ino={ino}
                placeholder="Search WHO ICD-11 (e.g., type 2 diabetes mellitus, pressure ulcer)..."
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-accent px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Search
            </button>
            <button
              type="button"
              onClick={handleClearSearch}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-2.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              Clear
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-ink-muted mr-0.5">Quick lookup:</span>
            {QUICK_SEARCHES.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => handleRunSearch(term)}
                className="rounded-md px-2 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {term}
              </button>
            ))}
          </div>

          {!ectReady && !loadError && (
            <p className="py-6 text-center text-xs text-ink-muted">Connecting to WHO ICD-11 Coding Tool...</p>
          )}

          {/* WHO Embedded Coding Tool results container (kept in light surface for official WHO widget contrast) */}
          <div
            className={`ctw-window rounded-lg border border-line bg-white text-slate-900 overflow-auto ${embedded ? 'min-h-[340px]' : 'min-h-[420px]'}`}
            data-ctw-ino={ino}
          />
        </section>

        {/* Right: Selected ICD-11 Entities */}
        <aside className={`${embedded ? '' : 'xl:col-span-4 '}rounded-xl border border-line bg-surface`}>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="text-sm font-semibold text-ink tabular-nums">Selected ICD-11 ({selected.length})</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={selected.length === 0}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
              <button
                type="button"
                onClick={() => setSelected([])}
                disabled={selected.length === 0}
                className="rounded-md px-2 py-1 text-xs font-medium text-ink-muted hover:bg-surface-muted hover:text-ink disabled:opacity-40 cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="divide-y divide-line">
            {selected.length === 0 ? (
              <div className="p-8 text-center text-xs text-ink-muted leading-relaxed">
                Search for a diagnosis on the left and click any result to add its ICD-11 code, title, and Foundation URI here. Codes remain separate from US FY2027 ICD-10-CM billing.
              </div>
            ) : (
              selected.map((item) => (
                <div key={item.id} className="p-4 space-y-2 hover:bg-surface-muted/40">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-semibold text-ink tabular-nums">{item.code}</p>
                      <p className="mt-0.5 text-xs text-ink-secondary leading-snug">{item.title}</p>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopy(item.id, item.code)}
                        aria-label={`Copy ${item.code}`}
                        className="rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                      >
                        {copiedId === item.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onAddPlaybook({
                            id: `pb-icd11-${item.code}`,
                            code: `ICD-11: ${item.code}`,
                            description: item.title,
                            tip: `WHO ICD-11 ${releaseId} MMS${item.linearizationUri ? ` · ${item.linearizationUri}` : ''}`,
                            createdAt: new Date().toISOString(),
                          })
                        }
                        aria-label={`Save ${item.code} to Playbook`}
                        className="rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                      >
                        <BookmarkPlus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelected((prev) => prev.filter((x) => x.id !== item.id))}
                        aria-label={`Remove ${item.code}`}
                        className="rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {item.linearizationUri && /^https?:\/\//i.test(item.linearizationUri) && (
                      <a
                        href={item.linearizationUri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-ink hover:underline truncate max-w-[200px]"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" />
                        <span className="truncate">{item.linearizationUri}</span>
                      </a>
                    )}
                    {(item.linearizationUri || item.foundationUri) && (
                      <button
                        type="button"
                        onClick={() => void handleToggleDetails(item)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-secondary hover:text-ink cursor-pointer ml-auto"
                      >
                        <Info className="h-3 w-3" />
                        {expandedId === item.id ? 'Hide details' : 'Inspect details'}
                        {expandedId === item.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      </button>
                    )}
                  </div>

                  {expandedId === item.id && (
                    <div className="mt-2 rounded-lg border border-line bg-canvas/70 p-3 text-[11px] space-y-2 text-ink-secondary">
                      {loadingEntityId === item.id && (
                        <p className="text-ink-muted">Loading WHO JSON-LD metadata...</p>
                      )}
                      {entityError[item.id] && (
                        <p className="text-red-700 dark:text-red-300">{entityError[item.id]}</p>
                      )}
                      {entityDetails[item.id] && (() => {
                        const d = entityDetails[item.id];
                        return (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-muted">
                              {d.classKind && <span className="capitalize">{d.classKind}</span>}
                              {d.releaseId && <span>· Release {d.releaseId}</span>}
                              <span>· {d.isCodeBearing ? 'Code-bearing entity' : 'Hierarchy node (non-codable)'}</span>
                            </div>
                            {d.definition && (
                              <p className="leading-relaxed text-ink">
                                <span className="font-semibold">Definition: </span>
                                {d.definition}
                              </p>
                            )}
                            {d.synonyms.length > 0 && (
                              <p>
                                <span className="font-semibold text-ink">Synonyms: </span>
                                {d.synonyms.slice(0, 5).join('; ')}
                              </p>
                            )}
                            {d.inclusionTerms.length > 0 && (
                              <p>
                                <span className="font-semibold text-ink">Inclusions: </span>
                                {d.inclusionTerms.slice(0, 5).join('; ')}
                              </p>
                            )}
                            {d.exclusionTerms.length > 0 && (
                              <p>
                                <span className="font-semibold text-amber-800 dark:text-amber-300">Exclusions: </span>
                                {d.exclusionTerms.slice(0, 5).join('; ')}
                              </p>
                            )}
                            {d.codingNotes.length > 0 && (
                              <p>
                                <span className="font-semibold text-ink">Coding notes: </span>
                                {d.codingNotes.slice(0, 3).join(' ')}
                              </p>
                            )}
                            {!d.definition && d.synonyms.length === 0 && d.inclusionTerms.length === 0 && d.exclusionTerms.length === 0 && d.codingNotes.length === 0 && (
                              <p className="text-ink-muted">No additional WHO definition or coding notes published for this entity.</p>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
