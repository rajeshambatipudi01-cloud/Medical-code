import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Download, Search, Trash2 } from 'lucide-react';
import type { SignedReview } from '../types.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';

interface ShiftHistoryViewProps {
  reviews: SignedReview[];
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

export function ShiftHistoryView({ reviews, onRemove, onClearAll }: ShiftHistoryViewProps) {
  const [query, setQuery] = useState('');
  const [jurisdiction, setJurisdiction] = useState<'ALL' | 'US' | 'IN'>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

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

  const stats = useMemo(() => {
    let totalCodes = 0;
    let totalQueries = 0;
    let usCount = 0;
    let inCount = 0;
    for (const r of filtered) {
      totalCodes += r.codeCount;
      totalQueries += r.queryCount;
      if (r.jurisdiction === 'IN') inCount += 1;
      else usCount += 1;
    }
    const avgCodes = filtered.length > 0 ? (totalCodes / filtered.length).toFixed(1) : '0.0';
    return { total: filtered.length, totalCodes, totalQueries, avgCodes, usCount, inCount };
  }, [filtered]);

  const handleCopyCodes = async (review: SignedReview) => {
    if (review.codes.length === 0) return;
    try {
      await navigator.clipboard.writeText(review.codes.map((c) => c.code).join(', '));
      setCopiedId(review.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const exportSummaryCsv = () => {
    const headers = ['Signed At', 'Chart ID', 'Service Date', 'Jurisdiction', 'Outcome', 'Approved By', 'Auditor Status', 'AI Status', 'Case Hash', 'Override Reason', 'M1021 Primary', 'PDGM Group', 'Code Count', 'Codes', 'Queries'];
    const rows = filtered.map((r) =>
      [
        r.signedAt,
        r.patientRef,
        r.serviceDate,
        r.jurisdiction,
        r.outcome ?? 'legacy_local',
        r.approvedBy ?? '',
        r.auditorStatus ?? '',
        r.aiStatus ?? '',
        r.caseHash ?? '',
        r.overrideReason ?? '',
        r.primaryCode ?? '',
        r.clinicalGroup,
        r.codeCount,
        r.codes.map((c) => c.code).join('; '),
        r.queryCount,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    downloadTextFile('shift-history-summary.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const exportDetailedCsv = () => {
    const headers = ['Signed At', 'Chart ID', 'Service Date', 'Role', 'ICD-10-CM Code', 'Description', 'PDGM Group', 'Confidence', 'Source'];
    const rows: string[] = [];
    for (const r of filtered) {
      for (const c of r.codes) {
        rows.push(
          [
            r.signedAt,
            r.patientRef,
            r.serviceDate,
            c.role,
            c.code,
            c.description,
            c.pdgmGroup,
            c.confidence,
            c.sourceLocation,
          ]
            .map(escapeCsvCell)
            .join(','),
        );
      }
    }
    downloadTextFile('shift-history-detailed-codes.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const exportJson = () => {
    downloadTextFile('shift-history.json', JSON.stringify(filtered, null, 2), 'application/json;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Signed-Off Shift History</h1>
          <p className="mt-1 text-sm text-ink-muted tabular-nums">
            {reviews.length} decision{reviews.length === 1 ? '' : 's'} · server audit trail synced with browser cache
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportSummaryCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Summary CSV
          </button>
          <button
            type="button"
            onClick={exportDetailedCsv}
            disabled={!filtered.some((r) => r.codes.length > 0)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Detailed CSV
          </button>
          <button
            type="button"
            onClick={exportJson}
            disabled={filtered.length === 0}
            className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            JSON
          </button>
          {reviews.length > 0 && (
            confirmClear ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onClearAll();
                    setConfirmClear(false);
                    setExpandedId(null);
                  }}
                  className="rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-lg border border-line bg-surface px-2.5 py-2 text-xs font-medium text-ink-muted hover:text-ink whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="rounded-lg px-2.5 py-2 text-xs font-medium text-ink-muted hover:text-red-600 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Clear All
              </button>
            )
          )}
        </div>
      </div>

      {reviews.length > 0 && (
        <div className="rounded-xl border border-line bg-surface grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-line">
          <div className="p-3.5">
            <p className="text-[11px] text-ink-muted">Signed Charts</p>
            <p className="mt-0.5 font-mono text-xl font-semibold text-ink tabular-nums">
              {stats.total}
              <span className="ml-2 text-xs font-sans font-normal text-ink-muted">
                ({stats.usCount} US{stats.inCount > 0 ? ` · ${stats.inCount} IN` : ''})
              </span>
            </p>
          </div>
          <div className="p-3.5">
            <p className="text-[11px] text-ink-muted">Total Verified Codes</p>
            <p className="mt-0.5 font-mono text-xl font-semibold text-ink tabular-nums">{stats.totalCodes}</p>
          </div>
          <div className="p-3.5">
            <p className="text-[11px] text-ink-muted">Avg Codes / Chart</p>
            <p className="mt-0.5 font-mono text-xl font-semibold text-ink tabular-nums">{stats.avgCodes}</p>
          </div>
          <div className="p-3.5">
            <p className="text-[11px] text-ink-muted">Open Clinician Queries</p>
            <p className="mt-0.5 font-mono text-xl font-semibold text-ink tabular-nums">{stats.totalQueries}</p>
          </div>
        </div>
      )}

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
                      {r.outcome && (
                        <span
                          className={`text-[11px] font-semibold ${
                            r.outcome === 'approved'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : r.outcome === 'rejected'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {r.outcome === 'approved'
                            ? 'Approved'
                            : r.outcome === 'rejected'
                              ? 'Rejected'
                              : 'Override'}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                      Service {r.serviceDate}
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      {r.jurisdiction}
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      {r.codeCount} codes
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      {r.queryCount} queries
                      {r.approvedBy && (
                        <>
                          <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                          <span>by {r.approvedBy}</span>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {r.codes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleCopyCodes(r)}
                        aria-label={`Copy codes for ${r.patientRef}`}
                        title="Copy code list"
                        className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                      >
                        {copiedId === r.id ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemove(r.id)}
                      aria-label={`Delete ${r.patientRef}`}
                      className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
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
                    {(r.auditorStatus || r.aiStatus || r.caseHash) && (
                      <p className="text-ink-muted font-mono text-[11px]">
                        {r.auditorStatus ? `Auditor: ${r.auditorStatus}` : ''}
                        {r.aiStatus ? ` · AI: ${r.aiStatus}` : ''}
                        {r.candidateCoverage ? ` (${r.candidateCoverage.verifiedCount}/${r.candidateCoverage.expectedCount} checked)` : ''}
                        {r.caseHash ? ` · Hash: ${r.caseHash.slice(0, 12)}` : ''}
                      </p>
                    )}
                    {r.overrideReason && (
                      <p className="text-amber-800 dark:text-amber-300">
                        <span className="font-semibold">Override rationale: </span>
                        {r.overrideReason}
                      </p>
                    )}
                    {r.reviewerNotes && (
                      <p className="text-ink-secondary">
                        <span className="font-semibold">Reviewer notes: </span>
                        {r.reviewerNotes}
                      </p>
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
