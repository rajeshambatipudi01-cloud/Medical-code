import { useState } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import type { BenchmarkResponse } from '../types';

interface CustomCase {
  id: string;
  label: string;
  category: string;
  noteText: string;
  expectedCodes: string[];
  forbiddenCodes: string[];
}

export function BenchmarkView() {
  const [result, setResult] = useState<BenchmarkResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [customCases, setCustomCases] = useState<CustomCase[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newNote, setNewNote] = useState('');
  const [newExpected, setNewExpected] = useState('');
  const [newForbidden, setNewForbidden] = useState('');

  const runSuite = async (casesOverride?: CustomCase[]) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/benchmark/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ custom_cases: casesOverride ?? customCases }),
      });
      if (!res.ok) throw new Error('Benchmark run failed.');
      const data = (await res.json()) as BenchmarkResponse;
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run benchmark.');
    } finally {
      setBusy(false);
    }
  };

  const addCustomCase = () => {
    if (!newLabel.trim() || !newNote.trim() || !newExpected.trim()) return;
    const item: CustomCase = {
      id: `custom-${Date.now()}`,
      label: newLabel.trim(),
      category: 'Custom Ground Truth',
      noteText: newNote.trim(),
      expectedCodes: newExpected.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean),
      forbiddenCodes: newForbidden.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean),
    };
    const next = [...customCases, item];
    setCustomCases(next);
    setNewLabel('');
    setNewNote('');
    setNewExpected('');
    setNewForbidden('');
    setShowAdd(false);
    void runSuite(next);
  };

  const removeCustom = (id: string) => {
    const next = customCases.filter((c) => c.id !== id);
    setCustomCases(next);
    if (result) void runSuite(next);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Home Health Audit Benchmark
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Measure real precision, recall, F1, and Section IV.H / negation safety avoidance against ground-truth Home Health charts.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Test Chart
          </button>
          <button
            type="button"
            onClick={() => void runSuite()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            {busy ? 'Running…' : 'Run Benchmark Suite'}
          </button>
        </div>
      </div>

      {showAdd && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Add Ground-Truth Test Chart</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Chart title (e.g. UTI + DM2)"
              className="rounded-md border border-slate-200 px-3 py-2 text-xs focus:border-teal-700 focus:outline-none"
            />
            <input
              type="text"
              value={newExpected}
              onChange={(e) => setNewExpected(e.target.value)}
              placeholder="Expected codes (e.g. I10, E03.9)"
              className="rounded-md border border-slate-200 px-3 py-2 font-mono text-xs focus:border-teal-700 focus:outline-none"
            />
            <input
              type="text"
              value={newForbidden}
              onChange={(e) => setNewForbidden(e.target.value)}
              placeholder="Forbidden trap codes (optional)"
              className="rounded-md border border-slate-200 px-3 py-2 font-mono text-xs focus:border-teal-700 focus:outline-none"
            />
          </div>
          <textarea
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            rows={4}
            placeholder="Paste synthetic Home Health clinical note…"
            className="w-full rounded-md border border-slate-200 bg-slate-50/50 p-3 font-mono text-xs focus:border-teal-700 focus:bg-white focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={addCustomCase}
              disabled={!newLabel.trim() || !newNote.trim() || !newExpected.trim()}
              className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
            >
              Save &amp; Evaluate
            </button>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </section>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {error}
        </div>
      )}

      {!result && !busy && (
        <section className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center space-y-2">
          <p className="text-sm font-medium text-slate-900">Ready to run live accuracy evaluation</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Click &ldquo;Run Benchmark Suite&rdquo; to execute the live FY2027 coding pipeline against 5 curated Home Health charts (plus any custom ground-truth charts you add).
          </p>
        </section>
      )}

      {result && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Micro Precision</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {result.micro_precision}%
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
                {result.total_tp} TP · {result.total_fp} FP
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Micro Recall</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {result.micro_recall}%
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
                {result.total_tp} TP · {result.total_fn} FN
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Micro F1 Score</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-teal-800">
                {result.micro_f1}%
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">{result.case_count} test charts</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Safety Trap Avoidance</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
                {result.safety_trap_avoidance}%
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
                {result.safety_passed} / {result.safety_checked} avoided
              </p>
            </div>
          </div>

          <p className="text-xs text-slate-500">{result.note}</p>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 font-medium">
                  <tr>
                    <th className="px-4 py-2.5">Test Chart</th>
                    <th className="px-4 py-2.5">Matched</th>
                    <th className="px-4 py-2.5">Missed / Extra</th>
                    <th className="px-4 py-2.5 text-right whitespace-nowrap">Precision / Recall</th>
                    <th className="px-4 py-2.5 text-right whitespace-nowrap">Safety</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.cases.map((c) => {
                    const isCustom = c.id.startsWith('custom-');
                    return (
                      <tr key={c.id} className="align-top">
                        <td className="px-4 py-3">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-medium text-slate-900">{c.label}</p>
                              <p className="text-[11px] text-slate-500">{c.category}</p>
                            </div>
                            {isCustom && (
                              <button
                                type="button"
                                onClick={() => removeCustom(c.id)}
                                className="text-slate-400 hover:text-red-700 cursor-pointer"
                                title="Remove custom chart"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-emerald-700">
                          {c.matched.length > 0 ? c.matched.join(', ') : '—'}
                        </td>
                        <td className="px-4 py-3 space-y-0.5 font-mono">
                          {c.missed.length > 0 && (
                            <p className="text-amber-700">Missed: {c.missed.join(', ')}</p>
                          )}
                          {c.extra.length > 0 && (
                            <p className="text-slate-600">Extra: {c.extra.join(', ')}</p>
                          )}
                          {c.missed.length === 0 && c.extra.length === 0 && (
                            <span className="text-emerald-700">Exact match</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {c.precision}% / {c.recall}%
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <span
                            className={
                              c.forbiddenHit.length === 0
                                ? 'font-medium text-emerald-700'
                                : 'font-medium text-red-700'
                            }
                          >
                            {c.forbiddenHit.length === 0
                              ? 'Pass'
                              : `Hit ${c.forbiddenHit.join(', ')}`}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
