import React, { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { AppMeta, BenchmarkSummary } from '../types.ts';
import { authFetch } from '../lib/authFetch.ts';

interface AccuracyLabViewProps {
  meta?: AppMeta | null;
}

const CATEGORY_LABELS: Record<BenchmarkSummary['cases'][number]['category'], string> = {
  core_clinical: 'Core clinical',
  combination_sequencing: 'Combo / sequencing',
  false_positive_regression: 'False-positive guard',
};

export function AccuracyLabView({ meta }: AccuracyLabViewProps) {
  const [data, setData] = useState<BenchmarkSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadBenchmark = async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await authFetch('/api/benchmark');
      if (!resp.ok) throw new Error('Unable to run benchmark');
      setData((await resp.json()) as BenchmarkSummary);
    } catch {
      setError('Failed to execute the FY2027 benchmark suite.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBenchmark();
  }, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Accuracy Lab</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Deterministic FY2027 regression suite covering combination rules, evidence traceability, and false-positive diagnosis guards.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBenchmark()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Re-run Suite
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-sm text-red-800 dark:text-red-200">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/25 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{data.scopeNotice}</span>
          </div>

          <div className="rounded-xl border border-line bg-surface grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-line">
            <div className="p-4">
              <p className="text-xs text-ink-muted">Cases Tested</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-ink tabular-nums">{data.caseCount}</p>
            </div>
            <div className="p-4">
              <p className="text-xs text-ink-muted">Micro Precision</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-ink tabular-nums">{data.microPrecision}%</p>
            </div>
            <div className="p-4">
              <p className="text-xs text-ink-muted">Micro Recall / F1</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {data.microF1}%
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-ink-muted">False-Positive Traps Avoided</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-ink tabular-nums">
                {data.safetyPassed} / {data.safetyTotal}
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-ink-muted">Evidence Traceability</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {data.evidenceTraceabilityRate}%
                <span className="ml-1.5 text-xs font-sans font-normal text-ink-muted">
                  ({data.evidenceVerified}/{data.evidenceTotal})
                </span>
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-surface-muted/60 text-xs font-medium text-ink-muted">
                  <tr>
                    <th className="px-4 py-2.5">Case</th>
                    <th className="px-4 py-2.5">Expected vs Actual</th>
                    <th className="px-4 py-2.5">Traps Avoided</th>
                    <th className="px-4 py-2.5">Evidence</th>
                    <th className="px-4 py-2.5 text-right">P / R / F1</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.cases.map((c) => (
                    <tr key={c.id} className="align-top hover:bg-surface-muted/40">
                      <td className="px-4 py-3">
                        <p className="font-medium text-ink">{c.title}</p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          <span className="font-mono">{c.id}</span>
                          <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                          <span>{CATEGORY_LABELS[c.category]}</span>
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs space-y-1">
                        <p className="text-ink-secondary">
                          <span className="font-sans text-ink-muted mr-1.5">Matched:</span>
                          {c.truePositives.join(', ') || (c.expectedCodes.length === 0 && c.falsePositives.length === 0 ? 'None expected (0 emitted)' : '—')}
                        </p>
                        {c.falsePositives.length > 0 && (
                          <p className="text-red-700 dark:text-red-400">
                            <span className="font-sans mr-1.5">Extra:</span>
                            {c.falsePositives.join(', ')}
                          </p>
                        )}
                        {c.falseNegatives.length > 0 && (
                          <p className="text-amber-700 dark:text-amber-400">
                            <span className="font-sans mr-1.5">Missed:</span>
                            {c.falseNegatives.join(', ')}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">
                        {c.safetyTrapsAvoided.length > 0 ? c.safetyTrapsAvoided.join(', ') : '—'}
                        {c.safetyTrapsHit.length > 0 && (
                          <p className="mt-1 font-semibold text-red-700 dark:text-red-400">
                            Hit: {c.safetyTrapsHit.join(', ')}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-ink-secondary whitespace-nowrap">
                        {c.evidenceTotalCount === 0
                          ? '—'
                          : `${c.evidenceVerifiedCount}/${c.evidenceTotalCount}`}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-ink whitespace-nowrap tabular-nums">
                        {c.precision}% / {c.recall}% / <span className="font-semibold text-emerald-700 dark:text-emerald-400">{c.f1}%</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {meta && (
            <div className="rounded-xl border border-line bg-surface p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1">
                <p className="font-semibold text-ink">Official Reference Integrity ({meta.publisher} {meta.release})</p>
                <p className="text-ink-muted tabular-nums">
                  Effective {meta.effectiveFrom} through {meta.effectiveTo} · {(meta.codesWithRules ?? 10100).toLocaleString()} Tabular XML rule entries loaded
                </p>
              </div>
              <div className="space-y-1 font-mono text-[11px] text-ink-muted truncate">
                {meta.orderFileSha256 && <p className="truncate">Order SHA-256: {meta.orderFileSha256}</p>}
                {meta.tabularXmlSha256 && <p className="truncate">Tabular XML SHA-256: {meta.tabularXmlSha256}</p>}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
