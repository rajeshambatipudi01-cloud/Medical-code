import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Search, Trash2 } from 'lucide-react';
import type { SignedReview } from '../types.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';

interface ShiftHistoryViewProps {
  reviews: SignedReview[];
  onRemove: (id: string) => void;
}

export function ShiftHistoryView({ reviews, onRemove }: ShiftHistoryViewProps) {
  const [query, setQuery] = useState('');
  const [jurisdiction, setJurisdiction] = useState<'ALL' | 'US' | 'IN'>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return reviews.filter((r) => {
      if (jurisdiction !== 'ALL' && r.jurisdiction !== jurisdiction) return false;
      if (!q) return true;
      return (
        r.patientRef.toLowerCase().includes(q) ||
        (r.primaryCode ?? '').toLowerCase().includes(q) ||
        r.clinicalGroup.toLowerCase().includes(q) ||
        r.codes.some((c) => c.code.toLowerCase().includes(q))
      );
    });
  }, [reviews, query, jurisdiction]);

  const exportAllCsv = () => {
    const headers = ['Signed At', 'Chart ID', 'Service Date', 'Jurisdiction', 'M1021 Primary', 'PDGM Group', 'Code Count', 'Codes', 'Queries'];
    const rows = filtered.map((r) =>
      [
        r.signedAt,
        r.patientRef,
        r.serviceDate,
        r.jurisdiction,
        r.primaryCode ?? '',
        r.clinicalGroup,
        r.codeCount,
        r.codes.map((c) => c.code).join('; '),
        r.queryCount,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    downloadTextFile('shift-history.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Signed-Off Shift History</h1>
          <p className="mt-1 text-sm text-ink-muted tabular-nums">
            {reviews.length} signed chart{reviews.length === 1 ? '' : 's'} stored locally
          </p>
        </div>
        <button
          type="button"
          onClick={exportAllCsv}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Export Shift CSV
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by chart ID, code, or PDGM group..."
            className="w-full rounded-lg border border-line bg-surface pl-9 pr-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-accent"
          />
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-surface-muted p-1 border border-line">
          {(['ALL', 'US', 'IN'] as const).map((j) => (
            <button
              key={j}
              type="button"
              onClick={() => setJurisdiction(j)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                jurisdiction === j ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {j === 'ALL' ? 'All' : j}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-line bg-surface divide-y divide-line">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-ink-muted">
            {reviews.length === 0
              ? 'No signed-off reviews yet. Complete a chart in Auto-Coder or Batch Queue and click “Sign Off”.'
              : 'No signed reviews match your search.'}
          </div>
        ) : (
          filtered.map((r) => {
            const isOpen = expandedId === r.id;
            return (
              <div key={r.id}>
                <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 hover:bg-surface-muted/40">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : r.id)}
                    aria-label={isOpen ? 'Collapse review' : 'Expand review'}
                    className="rounded p-0.5 text-ink-muted hover:text-ink cursor-pointer"
                  >
                    {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <span className="font-mono text-sm font-semibold text-ink">{r.patientRef}</span>
                      <span className="font-mono text-xs text-accent-ink tabular-nums">
                        {r.primaryCode ?? '—'}
                      </span>
                      <span className="text-xs text-ink-secondary">{r.clinicalGroup}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                      Service {r.serviceDate}
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      {r.jurisdiction}
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      {r.codeCount} codes
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      {r.queryCount} queries
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemove(r.id)}
                    aria-label={`Delete ${r.patientRef}`}
                    className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {isOpen && (
                  <div className="border-t border-line bg-canvas/60 px-11 py-3 space-y-2 text-xs">
                    {r.codes.length > 0 ? (
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                        {r.codes.map((c) => (
                          <span key={c.code} className="text-ink-secondary">
                            <span className="font-mono font-semibold text-ink mr-1">{c.code}</span>
                            {c.shortDescription}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-ink-muted">No US codes attached (India isolation review).</p>
                    )}
                    <p className="text-ink-muted">Excerpt: {r.noteExcerpt}...</p>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
