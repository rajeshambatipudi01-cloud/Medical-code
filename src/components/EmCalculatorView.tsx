import React, { useEffect, useState } from 'react';
import { Calculator } from 'lucide-react';
import type { EmResult, MdmLevel } from '../types.ts';
import { authFetch } from '../lib/authFetch.ts';

const LEVELS: Array<{ id: MdmLevel; label: string }> = [
  { id: 'straightforward', label: 'Straightforward' },
  { id: 'low', label: 'Low' },
  { id: 'moderate', label: 'Moderate' },
  { id: 'high', label: 'High' },
];

const AMA_TABLE: Array<{
  mdm: string;
  newCode: string;
  newMin: string;
  estCode: string;
  estMin: string;
}> = [
  { mdm: 'Straightforward', newCode: '99202', newMin: '15–29 min', estCode: '99212', estMin: '10–19 min' },
  { mdm: 'Low', newCode: '99203', newMin: '30–44 min', estCode: '99213', estMin: '20–29 min' },
  { mdm: 'Moderate', newCode: '99204', newMin: '45–59 min', estCode: '99214', estMin: '30–39 min' },
  { mdm: 'High', newCode: '99205', newMin: '60–74 min', estCode: '99215', estMin: '40–54 min' },
];

export function EmCalculatorView() {
  const [patientType, setPatientType] = useState<'new' | 'established'>('established');
  const [problems, setProblems] = useState<MdmLevel>('moderate');
  const [data, setData] = useState<MdmLevel>('low');
  const [risk, setRisk] = useState<MdmLevel>('moderate');
  const [minutes, setMinutes] = useState('');
  const [result, setResult] = useState<EmResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runEstimate = async (opts: {
    patientType: 'new' | 'established';
    problems: MdmLevel;
    data: MdmLevel;
    risk: MdmLevel;
    minutes: string;
  }) => {
    setLoading(true);
    setError(null);
    try {
      const parsedMin = opts.minutes.trim() !== '' ? Number(opts.minutes) : undefined;
      const resp = await authFetch('/api/em', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientType: opts.patientType,
          problems: opts.problems,
          data: opts.data,
          risk: opts.risk,
          totalMinutes:
            parsedMin !== undefined && Number.isFinite(parsedMin) && parsedMin >= 0
              ? parsedMin
              : undefined,
        }),
      });
      const body = (await resp.json().catch(() => ({}))) as EmResult & { error?: string };
      if (!resp.ok) {
        setError(body.error ?? 'Unable to calculate E/M code.');
        return;
      }
      setResult(body);
    } catch {
      setError('Network error while calculating E/M code.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void runEstimate({ patientType, problems, data, risk, minutes });
    }, 150);
    return () => clearTimeout(timer);
  }, [patientType, problems, data, risk, minutes]);

  const handleCalculate = async (e: React.FormEvent) => {
    e.preventDefault();
    await runEstimate({ patientType, problems, data, risk, minutes });
  };

  return (
    <div className="space-y-5">
      <div className="border-b border-line pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Outpatient E/M Reference</h1>
        <p className="mt-1 text-sm text-ink-muted">
          2023+ AMA office/outpatient calculator (2-of-3 MDM elements or total time). Home health episodes use OASIS/PDGM rather than 99202–99215.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <form onSubmit={handleCalculate} className="lg:col-span-7 rounded-xl border border-line bg-surface p-5 space-y-4">
          <div className="flex items-center gap-1 rounded-lg bg-surface-muted p-1 border border-line w-fit">
            {(['established', 'new'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setPatientType(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  patientType === t ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {t === 'established' ? 'Established Patient' : 'New Patient'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-ink-muted">Problems Addressed</span>
              <select
                value={problems}
                onChange={(e) => setProblems(e.target.value as MdmLevel)}
                className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent"
              >
                {LEVELS.map((l) => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-ink-muted">Data Reviewed</span>
              <select
                value={data}
                onChange={(e) => setData(e.target.value as MdmLevel)}
                className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent"
              >
                {LEVELS.map((l) => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-ink-muted">Risk of Complications</span>
              <select
                value={risk}
                onChange={(e) => setRisk(e.target.value as MdmLevel)}
                className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent"
              >
                {LEVELS.map((l) => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            </label>
          </div>

          <label className="block max-w-xs">
            <span className="text-xs font-medium text-ink-muted">Total Date-of-Service Minutes (optional)</span>
            <input
              type="number"
              min={0}
              max={300}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              placeholder="e.g. 32"
              className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink tabular-nums focus:border-accent"
            />
          </label>

          {error && (
            <p className="text-xs text-red-700 dark:text-red-400">{error}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
          >
            <Calculator className="h-3.5 w-3.5" />
            {loading ? 'Calculating...' : 'Estimate E/M Code'}
          </button>
        </form>

        <aside className="lg:col-span-5 rounded-xl border border-line bg-surface p-5">
          {!result ? (
            <div className="py-10 text-center text-sm text-ink-muted">
              Select MDM elements or enter total time, then click Estimate E/M Code.
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-ink-muted">Suggested CPT Reference</p>
              <p className="font-mono text-3xl font-semibold text-ink tabular-nums">{result.cptCode}</p>
              <p className="text-xs text-accent-ink font-medium">
                Selected by {result.chosenBy === 'time' ? 'Total Time' : '2-of-3 MDM'} · MDM level: {result.mdmLevel}
              </p>
              <p className="text-sm text-ink-secondary leading-relaxed">{result.rationale}</p>
              <p className="border-t border-line pt-3 text-xs text-ink-muted">{result.homeHealthNote}</p>
            </div>
          )}
        </aside>
      </div>

      {/* 2023+ AMA Outpatient Time & MDM Reference Table */}
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        <div className="border-b border-line bg-surface-muted/40 px-4 py-2.5">
          <p className="text-xs font-semibold text-ink">2023+ AMA Office / Outpatient Thresholds</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-surface-muted/60 font-medium text-ink-muted">
              <tr>
                <th className="px-4 py-2">MDM Level</th>
                <th className="px-4 py-2">New Patient</th>
                <th className="px-4 py-2">Total Time (New)</th>
                <th className="px-4 py-2">Established Patient</th>
                <th className="px-4 py-2">Total Time (Est.)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {AMA_TABLE.map((row) => {
                const isNewMatch = result?.cptCode === row.newCode;
                const isEstMatch = result?.cptCode === row.estCode;
                return (
                  <tr
                    key={row.mdm}
                    className={isNewMatch || isEstMatch ? 'bg-accent/5' : 'hover:bg-surface-muted/40'}
                  >
                    <td className="px-4 py-2.5 font-medium text-ink">{row.mdm}</td>
                    <td className={`px-4 py-2.5 font-mono tabular-nums ${isNewMatch ? 'font-semibold text-accent-ink' : 'text-ink-secondary'}`}>
                      {row.newCode}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-ink-muted tabular-nums">{row.newMin}</td>
                    <td className={`px-4 py-2.5 font-mono tabular-nums ${isEstMatch ? 'font-semibold text-accent-ink' : 'text-ink-secondary'}`}>
                      {row.estCode}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-ink-muted tabular-nums">{row.estMin}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
