import { useState, useRef } from 'react';
import type { ChangeEvent } from 'react';
import { FileUp, Download, ArrowRight } from 'lucide-react';
import type { BatchAuditResponse } from '../types';

const SAMPLE_BATCH = `I10
I50.22
N18.31
E11.65
E11
Z79.84
BAD99`;

export function BatchAuditView() {
  const [rawInput, setRawInput] = useState(SAMPLE_BATCH);
  const [result, setResult] = useState<BatchAuditResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const runAudit = async (overrideText?: string) => {
    const text = overrideText ?? rawInput;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/coding/batch-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw_codes: text }),
      });
      if (!res.ok) throw new Error('Batch audit failed.');
      const json = (await res.json()) as BatchAuditResponse;
      setResult(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run batch audit.');
    } finally {
      setBusy(false);
    }
  };

  const replaceInList = (oldCode: string, newCode: string) => {
    const lines = rawInput
      .split(/[\n\r,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const updated = lines.map((line) =>
      line.toUpperCase().replace(/\./g, '') === oldCode.toUpperCase().replace(/\./g, '')
        ? newCode
        : line,
    );
    const nextText = updated.join('\n');
    setRawInput(nextText);
    void runAudit(nextText);
  };

  const addCodeToList = (code: string) => {
    const nextText = `${rawInput.trim()}\n${code}`.trim();
    setRawInput(nextText);
    void runAudit(nextText);
  };

  const handleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    // Extract first column if CSV with headers
    const tokens = text
      .split(/\r?\n/)
      .map((line) => line.split(',')[0]?.trim().replace(/^"|"$/g, '') ?? '')
      .filter((t) => /^[A-Za-z][0-9A-Za-z.]{1,8}$/.test(t));
    const cleaned = tokens.length > 0 ? tokens.join('\n') : text;
    setRawInput(cleaned);
    void runAudit(cleaned);
    e.target.value = '';
  };

  const downloadCsv = () => {
    if (!result) return;
    const header = ['Sequence', 'Input', 'FY2027_Code', 'Found', 'Billable', 'Description', 'Parent'];
    const lines = result.rows.map((r) => [
      r.sequence,
      r.input,
      r.code,
      r.found ? 'Yes' : 'No',
      r.billable ? 'Billable' : r.found ? 'Header' : 'Invalid',
      `"${r.description.replace(/"/g, '""')}"`,
      r.parentCode ?? '',
    ]);
    const csv = [header.join(','), ...lines.map((l) => l.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fy2027-batch-audit.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Batch Code Auditor
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Validate up to 150 ICD-10-CM codes simultaneously against official CDC FY2027 billability, Excludes1 conflicts, Code First notes, and combination rules.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {result && (
            <button
              type="button"
              onClick={downloadCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          )}
        </div>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-slate-700">
            Paste codes separated by new lines, commas, or spaces (position #1 is treated as Primary M1021)
          </p>
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.csv,text/plain,text/csv"
              className="hidden"
              onChange={handleUpload}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              <FileUp className="h-3.5 w-3.5" />
              Upload CSV / TXT
            </button>
            <button
              type="button"
              onClick={() => void runAudit()}
              disabled={busy || !rawInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {busy ? 'Auditing…' : 'Run FY2027 Audit'}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <textarea
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          rows={6}
          className="w-full rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 font-mono text-xs leading-relaxed text-slate-800 focus:border-teal-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-700/15"
        />
        {error && <p className="text-xs font-medium text-red-700">{error}</p>}
      </section>

      {result && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Submitted</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {result.total_submitted}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Valid Billable</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
                {result.billable_count}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Non-Billable Headers</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-700">
                {result.header_count}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Not Found</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-700">
                {result.not_found_count}
              </p>
            </div>
          </div>

          {result.combination_hints.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
              <div className="px-5 py-3">
                <h2 className="text-xs font-semibold text-slate-900">
                  FY2027 Combination Code Suggestions ({result.combination_hints.length})
                </h2>
              </div>
              {result.combination_hints.map((hint) => (
                <div
                  key={hint.id}
                  className="px-5 py-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1 text-xs max-w-2xl">
                    <p className="font-medium text-slate-900">
                      <span className="font-mono font-semibold text-teal-800 mr-1.5">
                        {hint.suggestedCode}
                      </span>
                      {hint.suggestedTitle}
                    </p>
                    <p className="text-slate-600">{hint.reason}</p>
                    <p className="text-[11px] text-slate-400">{hint.guideline}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (hint.replaceCodes.length > 0) {
                        replaceInList(hint.replaceCodes[0], hint.suggestedCode);
                      } else {
                        addCodeToList(hint.suggestedCode);
                      }
                    }}
                    className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {hint.replaceCodes.length > 0
                      ? `Replace ${hint.replaceCodes[0]}`
                      : `Add ${hint.suggestedCode}`}
                  </button>
                </div>
              ))}
            </section>
          )}

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 whitespace-nowrap">#</th>
                    <th className="px-4 py-2.5 whitespace-nowrap">Code</th>
                    <th className="px-4 py-2.5">FY2027 Description &amp; Drill-Down</th>
                    <th className="px-4 py-2.5 whitespace-nowrap text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.rows.map((row) => (
                    <tr key={`${row.sequence}-${row.input}`} className="align-top">
                      <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-400">
                        {row.sequence}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                        {row.code}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 space-y-1.5">
                        <p>{row.description}</p>
                        {row.childSuggestions.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {row.childSuggestions.map((child) => (
                              <button
                                key={child.code}
                                type="button"
                                onClick={() => replaceInList(row.code, child.code)}
                                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 hover:border-teal-700 hover:bg-teal-50 hover:text-teal-900 cursor-pointer transition-colors"
                              >
                                Use <span className="font-mono font-semibold">{child.code}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right text-xs whitespace-nowrap">
                        <span
                          className={
                            !row.found
                              ? 'font-medium text-red-700'
                              : row.billable
                                ? 'font-medium text-emerald-700'
                                : 'font-medium text-amber-700'
                          }
                        >
                          {!row.found ? 'Not found' : row.billable ? 'Billable' : 'Header'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {result.issues.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-2.5">
              <h2 className="text-xs font-semibold text-slate-900">
                Cross-Code FY2027 Rule Findings ({result.issues.length})
              </h2>
              <ul className="divide-y divide-slate-100 text-xs">
                {result.issues.map((issue, idx) => (
                  <li key={`${issue.ruleType}-${issue.code}-${idx}`} className="py-2 flex items-start gap-3">
                    <span
                      className={`shrink-0 font-semibold w-16 ${
                        issue.severity === 'error'
                          ? 'text-red-700'
                          : issue.severity === 'warning'
                            ? 'text-amber-700'
                            : 'text-teal-700'
                      }`}
                    >
                      {issue.severity === 'error'
                        ? 'Conflict'
                        : issue.severity === 'warning'
                          ? 'Warning'
                          : 'Prompt'}
                    </span>
                    <span className="text-slate-700">{issue.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
