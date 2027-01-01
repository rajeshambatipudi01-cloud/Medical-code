import { useState, useRef } from 'react';
import type { ChangeEvent } from 'react';
import {
  FileUp,
  ArrowRight,
  Download,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  FileCode2,
  Copy,
  Check,
} from 'lucide-react';
import { SYNTHETIC_CASES } from '../data/syntheticCases';
import type { Jurisdiction, PipelineResponse } from '../types';

interface AutoCoderViewProps {
  onLogAudit: (action: string, detail: string, jurisdiction: Jurisdiction) => void;
}

export function AutoCoderView({ onLogAudit }: AutoCoderViewProps) {
  const [noteText, setNoteText] = useState(SYNTHETIC_CASES[0].noteText);
  const [jurisdiction, setJurisdiction] = useState<Jurisdiction>('US');
  const [serviceDate, setServiceDate] = useState('2027-01-01');
  const [patientRef, setPatientRef] = useState(SYNTHETIC_CASES[0].patientRef);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PipelineResponse | null>(null);
  const [outputTab, setOutputTab] = useState<'codes' | 'auditor' | 'queries' | 'emr'>('codes');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const copyQueryText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const runPipeline = async (payload: { note_text?: string; pdf_base64?: string }) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/pipeline/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          jurisdiction,
          service_date: serviceDate,
          patient_ref: patientRef,
        }),
      });
      const json = (await res.json()) as PipelineResponse & { error?: string };
      if (!res.ok) throw new Error(json.error ?? 'Could not analyze clinical chart.');
      setResult(json);
      if (json.extracted_text) setNoteText(json.extracted_text);
      setOutputTab('codes');
      onLogAudit(
        `pipeline.${json.auditorStatus.toLowerCase()}`,
        `${json.sourceType.toUpperCase()} (${json.pageCount}p) → ${json.codes.length} FY2027 codes · E/M ${json.emEstimate?.code ?? 'n/a'}`,
        json.jurisdiction,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pipeline failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setUploadedFileName(file.name);
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    if (isPdf) {
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = typeof reader.result === 'string' ? reader.result : '';
        void runPipeline({ pdf_base64: base64 });
      };
      reader.onerror = () => setError('Failed to read uploaded PDF file.');
      reader.readAsDataURL(file);
    } else {
      const text = await file.text();
      setNoteText(text);
      void runPipeline({ note_text: text });
    }
    e.target.value = '';
  };

  const downloadJson = (data: unknown, filename: string) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadCsv = () => {
    if (!result) return;
    const header = ['Sequence', 'OASIS_Slot', 'ICD10CM_FY2027', 'Billable', 'Description', 'Origin', 'Source_Location', 'Evidence'];
    const rows = result.codes.map((r) => [
      r.sequence,
      `"${r.oasisSlot}"`,
      r.code,
      r.billable ? 'Yes' : 'No',
      `"${r.title.replace(/"/g, '""')}"`,
      r.origin,
      `"${r.sourceLocation.replace(/"/g, '""')}"`,
      `"${r.evidenceText.replace(/"/g, '""')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${patientRef}-auditor-report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Auto-Code &amp; Client Auditor
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload a PDF or paste a clinical note to generate sequenced FY2027 ICD-10-CM codes, run the 9-point client auditor check, and export EMR/EHR calculator bundles.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {SYNTHETIC_CASES.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => {
                setPatientRef(sc.patientRef);
                setJurisdiction(sc.jurisdiction);
                setServiceDate(sc.serviceDate);
                setNoteText(sc.noteText);
                setUploadedFileName(null);
                setResult(null);
                setError('');
              }}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer transition-colors"
            >
              {sc.patientRef}
            </button>
          ))}
        </div>
      </div>

      {/* Input Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
              Case Ref
              <input
                type="text"
                value={patientRef}
                onChange={(e) => setPatientRef(e.target.value)}
                className="w-32 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
              Jurisdiction
              <select
                value={jurisdiction}
                onChange={(e) => setJurisdiction(e.target.value as Jurisdiction)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              >
                <option value="US">US (ICD-10-CM FY2027)</option>
                <option value="IN">IN (ICD-11 MMS · Isolated)</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
              Service Date
              <input
                type="date"
                value={serviceDate}
                onChange={(e) => setServiceDate(e.target.value)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.txt,.md,application/pdf,text/plain"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
            >
              <FileUp className="h-3.5 w-3.5" />
              Upload PDF / TXT
            </button>
            <button
              type="button"
              onClick={() => void runPipeline({ note_text: noteText })}
              disabled={busy || !noteText.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
            >
              {busy ? 'Analyzing…' : 'Analyze, Code & Audit'}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {uploadedFileName && (
          <p className="text-xs text-slate-500">
            Loaded file: <span className="font-mono text-slate-800">{uploadedFileName}</span>
            {result?.sourceType === 'pdf' ? ` · ${result.pageCount} page(s) extracted` : ''}
          </p>
        )}

        <textarea
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          rows={8}
          placeholder="Paste a clinical progress note, discharge summary, or referral here — or click Upload PDF / TXT above…"
          className="w-full rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 font-mono text-xs leading-relaxed text-slate-800 focus:border-teal-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-700/15"
        />

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
            {error}
          </div>
        )}
      </section>

      {/* Output */}
      {result && (
        <div className="space-y-5">
          {/* Auditor Determination Strip */}
          <section
            className={`rounded-xl border p-5 flex flex-col gap-4 md:flex-row md:items-center md:justify-between ${
              result.auditorStatus === 'PASS'
                ? 'border-emerald-200 bg-emerald-50/60'
                : result.auditorStatus === 'PASS_WITH_REVIEW'
                  ? 'border-amber-200 bg-amber-50/60'
                  : 'border-red-200 bg-red-50/60'
            }`}
          >
            <div className="flex items-start gap-3">
              {result.auditorStatus === 'PASS' ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
              ) : result.auditorStatus === 'PASS_WITH_REVIEW' ? (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              ) : (
                <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
              )}
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  Client Auditor Status:{' '}
                  <span
                    className={
                      result.auditorStatus === 'PASS'
                        ? 'text-emerald-800'
                        : result.auditorStatus === 'PASS_WITH_REVIEW'
                          ? 'text-amber-900'
                          : 'text-red-800'
                    }
                  >
                    {result.auditorStatus === 'PASS'
                      ? 'PASS'
                      : result.auditorStatus === 'PASS_WITH_REVIEW'
                        ? 'PASS WITH REVIEW NOTES'
                        : result.auditorStatus === 'BLOCKED'
                          ? 'BLOCKED (JURISDICTION ISOLATION)'
                          : 'FAIL — REQUIRES CORRECTION'}
                  </span>
                </p>
                <p className="mt-0.5 text-xs text-slate-700">{result.auditorSummary}</p>
              </div>
            </div>

            {result.codes.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={downloadCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </button>
                {result.fhirBundle && (
                  <button
                    type="button"
                    onClick={() => downloadJson(result.fhirBundle, `${patientRef}-fhir-r4-bundle.json`)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    Export FHIR R4
                  </button>
                )}
              </div>
            )}
          </section>

          {/* Output Tabs */}
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {(
              [
                ['codes', `Diagnoses (${result.codes.length})`],
                ['auditor', `Auditor Checklist (${result.auditorChecks.length})`],
                ['queries', `Clinician Queries (${result.clinicianQueries?.length ?? 0})`],
                ['emr', 'EMR / EHR Calculators'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setOutputTab(id)}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  outputTab === id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Tab 1: Sequenced Diagnoses */}
          {outputTab === 'codes' && (
            <div className="space-y-4">
              {result.codes.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5 whitespace-nowrap">OASIS Slot</th>
                          <th className="px-4 py-2.5 whitespace-nowrap">FY2027 Code</th>
                          <th className="px-4 py-2.5">Official Description &amp; Evidence Citation</th>
                          <th className="px-4 py-2.5 whitespace-nowrap">Origin</th>
                          <th className="px-4 py-2.5 whitespace-nowrap text-right">Validity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.codes.map((row) => (
                          <tr key={`${row.sequence}-${row.code}`} className="align-top">
                            <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                              {row.oasisSlot}
                            </td>
                            <td className="px-4 py-3 font-mono text-sm font-semibold tabular-nums text-teal-800 whitespace-nowrap">
                              {row.code}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-900 space-y-1">
                              <p className="font-medium leading-relaxed">
                                {row.title}
                                {row.specificityFlag && (
                                  <span className="ml-2 font-normal text-amber-700">
                                    · Consider higher specificity
                                  </span>
                                )}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {row.sourceLocation} · &ldquo;{row.evidenceText}&rdquo;
                              </p>
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                              {row.origin === 'combination_rule'
                                ? 'Combination rule'
                                : row.origin === 'companion_z_code'
                                  ? 'Medication Z-code'
                                  : 'Chart extraction'}
                            </td>
                            <td className="px-4 py-3 text-right text-xs whitespace-nowrap">
                              <span
                                className={
                                  row.billable ? 'font-medium text-emerald-700' : 'font-medium text-red-700'
                                }
                              >
                                {row.billable ? 'Billable' : 'Header'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {result.excludedForSafety.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Excluded for Safety ({result.excludedForSafety.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Negated or historical phrases detected in the chart and intentionally withheld from auto-coding:
                  </p>
                  <ul className="divide-y divide-slate-100 text-xs">
                    {result.excludedForSafety.map((ex, i) => (
                      <li key={i} className="py-1.5 flex flex-wrap items-baseline gap-2">
                        <span className="font-medium text-slate-800">{ex.text}</span>
                        <span className="text-red-700">{ex.flags.join(', ').replace(/_/g, ' ')}</span>
                        <span className="text-slate-400">· {ex.sourceLocation}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {result.unmatchedConditions.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Flagged for Manual Coder Review ({result.unmatchedConditions.length})
                  </h3>
                  <ul className="divide-y divide-slate-100 text-xs">
                    {result.unmatchedConditions.map((u, i) => (
                      <li key={i} className="py-2 space-y-1">
                        <p className="font-medium text-slate-900">
                          {u.text} <span className="text-slate-400 font-normal">· {u.sourceLocation}</span>
                        </p>
                        {u.suggestions.length > 0 && (
                          <p className="text-slate-600">
                            Near matches:{' '}
                            {u.suggestions
                              .map((s) => `${s.code} (${s.title})`)
                              .join(' · ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Client Auditor Checklist */}
          {outputTab === 'auditor' && (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
              {result.auditorChecks.map((check) => (
                <div
                  key={check.id}
                  className="px-5 py-3.5 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-900">{check.label}</p>
                    <p className="text-xs text-slate-600 mt-0.5">{check.detail}</p>
                  </div>
                  <span
                    className={`shrink-0 text-xs font-semibold uppercase tracking-wide ${
                      check.status === 'pass'
                        ? 'text-emerald-700'
                        : check.status === 'review'
                          ? 'text-amber-700'
                          : 'text-red-700'
                    }`}
                  >
                    {check.status}
                  </span>
                </div>
              ))}
              {result.appliedGuidelines.length > 0 && (
                <div className="px-5 py-4 bg-slate-50/70 space-y-1.5">
                  <p className="text-xs font-semibold text-slate-800">Applied Official Guidelines</p>
                  {result.appliedGuidelines.map((g, i) => (
                    <p key={i} className="text-xs text-slate-600">
                      {g}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Compliant Non-Leading Clinician Queries */}
          {outputTab === 'queries' && (
            <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
              {(!result.clinicianQueries || result.clinicianQueries.length === 0) ? (
                <div className="px-5 py-10 text-center">
                  <p className="text-sm font-medium text-slate-900">No clinician queries needed</p>
                  <p className="mt-1 text-xs text-slate-500">
                    All assigned diagnoses are specific, billable, and clear of Section IV.H uncertain-diagnosis wording or acute 7th-character flags.
                  </p>
                </div>
              ) : (
                result.clinicianQueries.map((q) => (
                  <div key={q.id} className="px-5 py-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-xs font-semibold text-slate-900">
                          <span className="font-mono text-teal-800 mr-2">{q.code}</span>
                          {q.reason === 'uncertain_diagnosis'
                            ? 'Home Health Section IV.H Confirmation Query'
                            : q.reason === 'seventh_char_aftercare'
                              ? '7th-Character Aftercare Query (A vs D/S)'
                              : q.reason === 'laterality_missing'
                                ? 'Laterality Specificity Query'
                                : 'Clinical Specificity Query'}
                        </p>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-700 max-w-3xl">
                          {q.prompt}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyQueryText(q.id, q.prompt)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedId === q.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-700" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            Copy Query
                          </>
                        )}
                      </button>
                    </div>
                    {q.options.length > 0 && (
                      <div className="text-[11px] text-slate-500">
                        Specific FY2027 options:{' '}
                        {q.options.map((o, idx) => (
                          <span key={o.code}>
                            {idx > 0 ? ' · ' : ''}
                            <span className="font-mono font-semibold text-slate-700">{o.code}</span>{' '}
                            {o.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 4: EMR / EHR Calculators (E/M + OASIS-E2 + FHIR R4) */}
          {outputTab === 'emr' && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
              <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Auto-Estimated E/M Complexity
                  </h3>
                  <p className="text-xs text-slate-500">
                    Derived transparently from the uploaded chart (established patient MDM 2-of-3)
                  </p>
                </div>

                {result.emEstimate ? (
                  <>
                    <div className="flex items-baseline justify-between border-y border-slate-100 py-4">
                      <div>
                        <p className="text-xs text-slate-500">Suggested Office/Outpatient CPT</p>
                        <p className="mt-1 font-mono text-3xl font-semibold tabular-nums text-slate-900">
                          {result.emEstimate.code}
                        </p>
                      </div>
                      <div className="text-right text-xs text-slate-600">
                        <p className="capitalize font-medium text-teal-800">
                          {result.emEstimate.mdm_level} MDM
                        </p>
                        <p className="font-mono tabular-nums mt-0.5">
                          {result.emEstimate.typical_time_range_minutes} min
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-3 text-xs">
                      <div>
                        <p className="text-slate-400">Problems</p>
                        <p className="font-medium capitalize text-slate-900 mt-0.5">
                          {result.emEstimate.inferredProblems}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-400">Data</p>
                        <p className="font-medium capitalize text-slate-900 mt-0.5">
                          {result.emEstimate.inferredData}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-400">Risk</p>
                        <p className="font-medium capitalize text-slate-900 mt-0.5">
                          {result.emEstimate.inferredRisk}
                        </p>
                      </div>
                    </div>

                    <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                      {result.emEstimate.basis.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      {result.emEstimate.disclaimer}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-slate-500">No active diagnosis codes to estimate E/M complexity.</p>
                )}
              </div>

              <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      HL7 FHIR R4 Bundle (EMR/EHR Ready)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Patient, ICD-10-CM FY2027 Conditions, MedicationStatements &amp; Vital Observations
                    </p>
                  </div>
                  {result.fhirBundle && (
                    <button
                      type="button"
                      onClick={() => downloadJson(result.fhirBundle, `${patientRef}-fhir-r4-bundle.json`)}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                    >
                      Download JSON
                    </button>
                  )}
                </div>

                <pre className="max-h-96 overflow-auto rounded-lg bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
                  {result.fhirBundle
                    ? JSON.stringify(result.fhirBundle, null, 2)
                    : '// No FHIR bundle generated for blocked jurisdiction.'}
                </pre>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
