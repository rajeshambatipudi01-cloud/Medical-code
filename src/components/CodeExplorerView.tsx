import React, { useEffect, useState } from 'react';
import { BookmarkPlus, Check, Copy, Download, Search, X } from 'lucide-react';
import type { AppMeta, EffectiveTabularRules, IcdRecord, PlaybookEntry } from '../types.ts';
import { authFetch } from '../lib/authFetch.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';

const QUICK_FAMILIES = [
  { code: 'E11', label: 'T2DM' },
  { code: 'I13', label: 'HTN+CKD+HF' },
  { code: 'I50', label: 'Heart failure' },
  { code: 'N18', label: 'CKD' },
  { code: 'L89', label: 'Pressure ulcer' },
  { code: 'J44', label: 'COPD' },
  { code: 'Z79', label: 'Long-term meds' },
];

const RECENT_KEY = 'hc_explorer_recent_v1';

function loadRecentCodes(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}

interface CodeExplorerViewProps {
  meta: AppMeta | null;
  initialQuery?: string;
  onAddPlaybook: (entry: PlaybookEntry) => void;
}

interface CodeDetail {
  record: IcdRecord;
  ancestors: IcdRecord[];
  children: IcdRecord[];
  moreSpecificSiblings: IcdRecord[];
  rules?: EffectiveTabularRules;
}

export function CodeExplorerView({ meta, initialQuery = '', onAddPlaybook }: CodeExplorerViewProps) {
  const [query, setQuery] = useState(initialQuery || 'E11');
  const [chapter, setChapter] = useState('ALL');
  const [billableOnly, setBillableOnly] = useState(false);
  const [results, setResults] = useState<IcdRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<CodeDetail | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recentCodes, setRecentCodes] = useState<string[]>(loadRecentCodes);

  const inspectCode = async (code: string) => {
    try {
      const resp = await authFetch(`/api/code/${encodeURIComponent(code)}`);
      if (!resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? `Unable to load details for ${code}.`);
        return;
      }
      const data = (await resp.json()) as CodeDetail;
      setSelected(data);
      setError(null);
      setRecentCodes((prev) => {
        const next = [data.record.code, ...prev.filter((c) => c !== data.record.code)].slice(0, 6);
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        return next;
      });
    } catch {
      setError(`Network error while loading details for ${code}.`);
    }
  };

  const handleExportResults = () => {
    if (results.length === 0) return;
    const headers = ['Code', 'Billable', 'Short Description', 'Long Description', 'Chapter'];
    const rows = results.map((r) =>
      [r.code, r.billable ? 'Yes' : 'Header', r.shortDesc, r.longDesc, r.chapter]
        .map(escapeCsvCell)
        .join(','),
    );
    const safeSlug = (query || 'all').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32);
    downloadTextFile(`icd10cm-fy2027-${safeSlug}.csv`, [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  useEffect(() => {
    if (!initialQuery) return;
    setQuery(initialQuery);
    if (/^[A-Za-z]\d{2}(?:\.[A-Za-z0-9]{1,4})?$/.test(initialQuery.trim())) {
      void inspectCode(initialQuery.trim().toUpperCase());
    }
  }, [initialQuery]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          q: query,
          billableOnly: String(billableOnly),
          chapter,
          limit: '80',
        });
        const resp = await authFetch(`/api/search?${params.toString()}`, { signal: controller.signal });
        if (!resp.ok) {
          const data = (await resp.json().catch(() => ({}))) as { error?: string };
          setError(data.error ?? 'Unable to search the FY2027 ICD-10-CM index.');
          return;
        }
        const data = await resp.json();
        setResults((data.results ?? []) as IcdRecord[]);
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Unable to reach the FY2027 ICD-10-CM index.');
        }
      } finally {
        setLoading(false);
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, chapter, billableOnly]);

  const handleCopy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 1400);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-5">
      <div className="border-b border-line pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-ink">FY2027 ICD-10-CM Explorer</h1>
        <p className="mt-1 text-sm text-ink-muted tabular-nums">
          {(meta?.totalRecords ?? 98403).toLocaleString()} total records
          <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
          {(meta?.billableRecords ?? 74879).toLocaleString()} billable
          <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
          {(meta?.headerRecords ?? 23524).toLocaleString()} non-billable headers
        </p>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by code (L89.152) or clinical phrase (diabetic polyneuropathy)..."
            className="w-full rounded-lg border border-line bg-surface pl-9 pr-9 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-accent"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <select
          value={chapter}
          onChange={(e) => setChapter(e.target.value)}
          aria-label="Filter by chapter"
          className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-accent"
        >
          <option value="ALL">All chapters</option>
          {(meta?.chapters ?? []).map((ch) => (
            <option key={ch.id} value={ch.id}>
              {ch.range} — {ch.label}
            </option>
          ))}
        </select>

        <label className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={billableOnly}
            onChange={(e) => setBillableOnly(e.target.checked)}
            className="accent-[var(--accent-primary)]"
          />
          Billable only
        </label>

        <button
          type="button"
          onClick={handleExportResults}
          disabled={results.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </button>
      </div>

      {/* Quick Family Shortcuts & Recent Lookups */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-ink-muted mr-1">Common:</span>
          {QUICK_FAMILIES.map((f) => (
            <button
              key={f.code}
              type="button"
              onClick={() => {
                setQuery(f.code);
                void inspectCode(f.code);
              }}
              className="rounded-md px-2 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span className="font-mono text-ink">{f.code}</span> {f.label}
            </button>
          ))}
        </div>

        {recentCodes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-ink-muted mr-1">Recent:</span>
            {recentCodes.map((rc) => (
              <button
                key={rc}
                type="button"
                onClick={() => {
                  setQuery(rc);
                  void inspectCode(rc);
                }}
                className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-[11px] text-ink-secondary hover:border-accent hover:text-ink whitespace-nowrap shrink-0 cursor-pointer"
              >
                {rc}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-sm text-red-800 dark:text-red-200">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Table */}
        <div className="xl:col-span-8 rounded-xl border border-line bg-surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface-muted/60 text-xs font-medium text-ink-muted">
                <tr>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>
                      <td className="px-4 py-3"><div className="h-4 w-16 animate-pulse rounded bg-surface-muted" /></td>
                      <td className="px-4 py-3"><div className="h-4 w-3/4 animate-pulse rounded bg-surface-muted" /></td>
                      <td className="px-4 py-3"><div className="h-4 w-14 animate-pulse rounded bg-surface-muted" /></td>
                      <td className="px-4 py-3" />
                    </tr>
                  ))
                ) : results.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-sm text-ink-muted">
                      No FY2027 codes matched “{query}”. Try a shorter term or switch chapters.
                    </td>
                  </tr>
                ) : (
                  results.map((rec) => {
                    const isSelected = selected?.record.code === rec.code;
                    return (
                      <tr
                        key={rec.code}
                        onClick={() => void inspectCode(rec.code)}
                        className={`cursor-pointer transition-colors ${isSelected ? 'bg-accent-soft/70' : 'hover:bg-surface-muted/50'}`}
                      >
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold text-ink whitespace-nowrap tabular-nums">
                          {rec.code}
                        </td>
                        <td className="px-4 py-2.5 text-ink-secondary">{rec.longDesc}</td>
                        <td className={`px-4 py-2.5 text-xs whitespace-nowrap ${rec.billable ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-ink-muted'}`}>
                          {rec.billable ? 'Billable' : 'Header'}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => void handleCopy(rec.code)}
                            aria-label={`Copy ${rec.code}`}
                            className="inline-flex rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                          >
                            {copiedCode === rec.code ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onAddPlaybook({
                                id: `pb-${rec.code}`,
                                code: rec.code,
                                description: rec.shortDesc,
                                tip: rec.longDesc,
                                createdAt: new Date().toISOString(),
                              })
                            }
                            aria-label={`Save ${rec.code} to Playbook`}
                            className="ml-1 inline-flex rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                          >
                            <BookmarkPlus className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Hierarchy Inspector */}
        <aside className="xl:col-span-4 rounded-xl border border-line bg-surface p-5 space-y-4">
          {!selected ? (
            <div className="py-10 text-center text-sm text-ink-muted">
              Select any row to view its ICD-10-CM parent hierarchy, billable children, and specificity alternatives.
            </div>
          ) : (
            <>
              <div>
                <p className="font-mono text-lg font-semibold text-ink tabular-nums">{selected.record.code}</p>
                <p className="mt-1 text-sm text-ink-secondary">{selected.record.longDesc}</p>
                <p className="mt-2 text-xs text-ink-muted">
                  {selected.record.billable ? 'Valid billable code' : 'Non-billable category header'}
                  <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                  Chapter {selected.record.chapter}
                </p>
              </div>

              {selected.ancestors.length > 0 && (
                <div className="border-t border-line pt-3">
                  <p className="text-xs font-semibold text-ink mb-2">Parent Hierarchy</p>
                  <div className="space-y-1.5">
                    {selected.ancestors.map((a) => (
                      <button
                        key={a.code}
                        type="button"
                        onClick={() => void inspectCode(a.code)}
                        className="block w-full rounded-md px-2 py-1 text-left text-xs text-ink-secondary hover:bg-surface-muted cursor-pointer"
                      >
                        <span className="font-mono font-medium text-ink mr-2">{a.code}</span>
                        {a.shortDesc}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selected.children.length > 0 && (
                <div className="border-t border-line pt-3">
                  <p className="text-xs font-semibold text-ink mb-2">Child Subcodes ({selected.children.length})</p>
                  <div className="max-h-64 overflow-y-auto space-y-1">
                    {selected.children.map((ch) => (
                      <button
                        key={ch.code}
                        type="button"
                        onClick={() => void inspectCode(ch.code)}
                        className="flex w-full items-baseline justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-surface-muted cursor-pointer"
                      >
                        <span className="truncate text-ink-secondary">
                          <span className="font-mono font-medium text-ink mr-2">{ch.code}</span>
                          {ch.shortDesc}
                        </span>
                        <span className="text-[11px] text-ink-muted shrink-0">{ch.billable ? 'Billable' : 'Header'}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selected.moreSpecificSiblings.length > 0 && (
                <div className="border-t border-line pt-3">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-2">
                    More Specific Alternatives
                  </p>
                  <div className="max-h-48 overflow-y-auto space-y-1">
                    {selected.moreSpecificSiblings.map((sib) => (
                      <button
                        key={sib.code}
                        type="button"
                        onClick={() => void inspectCode(sib.code)}
                        className="block w-full rounded-md px-2 py-1 text-left text-xs text-ink-secondary hover:bg-surface-muted cursor-pointer"
                      >
                        <span className="font-mono font-medium text-ink mr-2">{sib.code}</span>
                        {sib.shortDesc}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selected.rules && (
                selected.rules.excludes1.length > 0 ||
                selected.rules.excludes2.length > 0 ||
                selected.rules.codeFirst.length > 0 ||
                selected.rules.useAdditionalCode.length > 0 ||
                selected.rules.codeAlso.length > 0 ||
                selected.rules.includes.length > 0
              ) && (
                <div className="border-t border-line pt-3 space-y-3 text-xs">
                  <p className="font-semibold text-ink">
                    Official CDC Tabular Rules
                    {selected.rules.inheritedFrom.length > 0 && (
                      <span className="ml-1.5 font-normal text-ink-muted">
                        (inherited from {selected.rules.inheritedFrom.join(', ')})
                      </span>
                    )}
                  </p>
                  {[
                    { label: 'Excludes1 (never together)', items: selected.rules.excludes1, cls: 'text-red-700 dark:text-red-400' },
                    { label: 'Code First', items: selected.rules.codeFirst, cls: 'text-amber-700 dark:text-amber-400' },
                    { label: 'Use Additional Code', items: selected.rules.useAdditionalCode, cls: 'text-accent-ink' },
                    { label: 'Code Also', items: selected.rules.codeAlso, cls: 'text-ink' },
                    { label: 'Excludes2 (not included here)', items: selected.rules.excludes2, cls: 'text-ink' },
                    { label: 'Includes', items: selected.rules.includes, cls: 'text-ink' },
                  ]
                    .filter((g) => g.items.length > 0)
                    .map((g) => (
                      <div key={g.label} className="space-y-1">
                        <p className={`font-medium ${g.cls}`}>{g.label}</p>
                        <ul className="space-y-0.5 text-ink-secondary leading-relaxed">
                          {g.items.slice(0, 8).map((line, i) => (
                            <li key={i}>• {line}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
