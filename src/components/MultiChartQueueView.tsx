import { Fragment, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { FileUp, Play, Download, Trash2, Search, FileCode2, ChevronDown, ChevronUp } from 'lucide-react';
import { SYNTHETIC_CASES } from '../data/syntheticCases';
import type { Jurisdiction, PipelineResponse } from '../types';

interface QueueItem {
  id: string;
  fileName: string;
  patientRef: string;
  jurisdiction: Jurisdiction;
  serviceDate: string;
  noteText?: string;
  pdfBase64?: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  error?: string;
  result?: PipelineResponse;
}

interface MultiChartQueueViewProps {
  onLogAudit: (action: string, detail: string, jurisdiction: Jurisdiction) => void;
}

export function MultiChartQueueView({ onLogAudit }: MultiChartQueueViewProps) {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [running, setRunning] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pass' | 'review' | 'fail'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadSampleBatch = () => {
    const sampleItems: QueueItem[] = SYNTHETIC_CASES.map((sc) => ({
      id: `${sc.id}-${Date.now()}`,
      fileName: `${sc.patientRef}.txt`,
      patientRef: sc.patientRef,
      jurisdiction: sc.jurisdiction,
      serviceDate: sc.serviceDate,
      noteText: sc.noteText,
      status: 'queued',
    }));
    setItems((prev) => [...sampleItems, ...prev]);
  };

  const handleFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    const added: QueueItem[] = [];
    for (const file of files) {
      const baseRef = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24) || 'CHART';
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => reject(new Error('Failed to read PDF'));
          reader.readAsDataURL(file);
        });
        added.push({
          id: `${baseRef}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          patientRef: baseRef,
          jurisdiction: 'US',
          serviceDate: '2027-01-15',
          pdfBase64: base64,
          status: 'queued',
        });
      } else {
        const text = await file.text();
        added.push({
          id: `${baseRef}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          patientRef: baseRef,
          jurisdiction: 'US',
          serviceDate: '2027-01-15',
          noteText: text,
          status: 'queued',
        });
      }
    }
    setItems((prev) => [...added, ...prev]);
    e.target.value = '';
  };

  const runQueue = async () => {
    const pending = items.filter((i) => i.status === 'queued' || i.status === 'error');
    if (pending.length === 0) return;
    setRunning(true);

    let completedCount = 0;
    for (const item of pending) {
      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, status: 'processing', error: undefined } : row)),
      );
      try {
        const res = await fetch('/api/pipeline/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(item.pdfBase64 ? { pdf_base64: item.pdfBase64 } : { note_text: item.noteText ?? '' }),
            jurisdiction: item.jurisdiction,
            service_date: item.serviceDate,
            patient_ref: item.patientRef,
          }),
        });
        const json = (await res.json()) as PipelineResponse & { error?: string };
        if (!res.ok) throw new Error(json.error ?? 'Chart processing failed.');
        completedCount += 1;
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? { ...row, status: 'done', result: json } : row)),
        );
      } catch (err) {
        setItems((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? { ...row, status: 'error', error: err instanceof Error ? err.message : 'Failed' }
              : row,
          ),
        );
      }
    }

    onLogAudit('queue.completed', `Processed ${completedCount}/${pending.length} charts in multi-chart queue`, 'US');
    setRunning(false);
  };

  const doneItems = items.filter((i) => i.status === 'done' && i.result);
  const passCount = doneItems.filter((i) => i.result?.auditorStatus === 'PASS').length;
  const reviewCount = doneItems.filter((i) => i.result?.auditorStatus === 'PASS_WITH_REVIEW').length;
  const failCount = doneItems.filter(
    (i) => i.result?.auditorStatus === 'FAIL_REQUIRES_FIX' || i.result?.auditorStatus === 'BLOCKED',
  ).length;
  const openQueriesTotal = doneItems.reduce((acc, i) => acc + (i.result?.clinicianQueries?.length ?? 0), 0);

  const filtered = items.filter((item) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      item.patientRef.toLowerCase().includes(q) ||
      item.fileName.toLowerCase().includes(q) ||
      (item.result?.codes.some((c) => c.code.toLowerCase().includes(q) || c.title.toLowerCase().includes(q)) ?? false);
    if (!matchesSearch) return false;
    if (statusFilter === 'all') return true;
    const st = item.result?.auditorStatus;
    if (statusFilter === 'pass') return st === 'PASS';
    if (statusFilter === 'review') return st === 'PASS_WITH_REVIEW';
    if (statusFilter === 'fail') return st === 'FAIL_REQUIRES_FIX' || st === 'BLOCKED' || item.status === 'error';
    return true;
  });

  const exportAllCsv = () => {
    if (doneItems.length === 0) return;
    const header = [
      'Case_Ref',
      'File',
      'Jurisdiction',
      'Auditor_Status',
      'PDGM_Group',
      'Comorbidity_Tier',
      'Sequence',
      'OASIS_Slot',
      'ICD10CM_FY2027',
      'Description',
      'EM_CPT',
    ];
    const rows: string[] = [];
    for (const item of doneItems) {
      const r = item.result!;
      if (r.codes.length === 0) {
        rows.push(
          [
            item.patientRef,
            `"${item.fileName}"`,
            r.jurisdiction,
            r.auditorStatus,
            `"${r.pdgmAnalysis?.clinicalGroup ?? 'Blocked'}"`,
            r.pdgmAnalysis?.comorbidityAdjustment ?? 'None',
            '',
            '',
            '',
            '"No billable codes generated"',
            r.emEstimate?.code ?? '',
          ].join(','),
        );
      } else {
        for (const c of r.codes) {
          rows.push(
            [
              item.patientRef,
              `"${item.fileName}"`,
              r.jurisdiction,
              r.auditorStatus,
              `"${r.pdgmAnalysis?.clinicalGroup ?? ''}"`,
              r.pdgmAnalysis?.comorbidityAdjustment ?? 'None',
              String(c.sequence),
              `"${c.oasisSlot}"`,
              c.code,
              `"${c.title.replace(/"/g, '""')}"`,
              r.emEstimate?.code ?? '',
            ].join(','),
          );
        }
      }
    }
    const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `homecare-multi-chart-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportAllFhir = () => {
    if (doneItems.length === 0) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      notice: 'Synthetic testing only — not for real patient PHI',
      charts: doneItems.map((i) => ({
        patientRef: i.patientRef,
        fileName: i.fileName,
        auditorStatus: i.result?.auditorStatus,
        pdgmClinicalGroup: i.result?.pdgmAnalysis?.clinicalGroup ?? null,
        bundle: i.result?.fhirBundle ?? null,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `homecare-fhir-batch-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Multi-Chart Audit Queue
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Drop multiple PDF or TXT clinical charts to auto-code, classify Home Health PDGM groups, surface clinician queries, and export batch EMR bundles.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".pdf,.txt,.md,application/pdf,text/plain"
            className="hidden"
            onChange={handleFiles}
          />
          <button
            type="button"
            onClick={loadSampleBatch}
            disabled={running}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            Load 3 Sample Charts
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <FileUp className="h-3.5 w-3.5" />
            Add PDF / TXT Files
          </button>
          <button
            type="button"
            onClick={() => void runQueue()}
            disabled={running || items.filter((i) => i.status === 'queued' || i.status === 'error').length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            {running ? 'Processing…' : 'Run Queue'}
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Queued / Audited</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {doneItems.length}/{items.length}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Pass / Review</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {passCount} <span className="text-sm font-normal text-amber-700">/ {reviewCount}</span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Blocked / Error</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-700">
            {failCount}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Open Clinician Queries</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {openQueriesTotal}
          </p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter case, file, or code…"
              className="w-56 rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {(
              [
                ['all', 'All'],
                ['pass', 'Pass'],
                ['review', 'Review'],
                ['fail', 'Blocked / Fail'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setStatusFilter(id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
                  statusFilter === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {doneItems.length > 0 && (
            <>
              <button
                type="button"
                onClick={exportAllCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Export All CSV
              </button>
              <button
                type="button"
                onClick={exportAllFhir}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                Export All FHIR
              </button>
            </>
          )}
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setItems([]);
                setExpandedId(null);
              }}
              disabled={running}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Queue Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {items.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900">No charts in queue</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Upload multiple text-selectable PDF or TXT clinical notes above, or load the 3 synthetic sample charts to run a full batch audit.
            </p>
            <button
              type="button"
              onClick={loadSampleBatch}
              className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
            >
              Load 3 Sample Charts
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-slate-500">
            No charts match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 whitespace-nowrap">Case Ref / File</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Status</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">M1021</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">PDGM Group</th>
                  <th className="px-4 py-2.5 whitespace-nowrap text-right">Codes</th>
                  <th className="px-4 py-2.5 whitespace-nowrap text-right">Queries</th>
                  <th className="px-4 py-2.5 whitespace-nowrap text-right">E/M</th>
                  <th className="px-4 py-2.5 whitespace-nowrap text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((item) => {
                  const res = item.result;
                  const expanded = expandedId === item.id;
                  const statusLabel =
                    item.status === 'queued'
                      ? 'Queued'
                      : item.status === 'processing'
                        ? 'Processing…'
                        : item.status === 'error'
                          ? 'Error'
                          : res?.auditorStatus === 'PASS'
                            ? 'PASS'
                            : res?.auditorStatus === 'PASS_WITH_REVIEW'
                              ? 'REVIEW'
                              : res?.auditorStatus === 'BLOCKED'
                                ? 'BLOCKED'
                                : 'FAIL';
                  const statusClass =
                    item.status === 'error' || res?.auditorStatus === 'FAIL_REQUIRES_FIX' || res?.auditorStatus === 'BLOCKED'
                      ? 'text-red-700 font-semibold'
                      : res?.auditorStatus === 'PASS'
                        ? 'text-emerald-700 font-semibold'
                        : res?.auditorStatus === 'PASS_WITH_REVIEW'
                          ? 'text-amber-700 font-semibold'
                          : 'text-slate-500';
                  return (
                    <Fragment key={item.id}>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <p className="font-mono font-semibold text-slate-900">{item.patientRef}</p>
                          <p className="text-[11px] text-slate-500 truncate max-w-[200px]">
                            {item.fileName} · {item.jurisdiction}
                          </p>
                        </td>
                        <td className={`px-4 py-3 whitespace-nowrap ${statusClass}`}>{statusLabel}</td>
                        <td className="px-4 py-3 font-mono font-semibold tabular-nums text-teal-800 whitespace-nowrap">
                          {res?.codes[0]?.code ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                          {res?.pdgmAnalysis?.clinicalGroupShort ?? (res?.jurisdiction === 'IN' ? 'Isolated (IN)' : '—')}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800">
                          {res ? res.codes.length : '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800">
                          {res ? (res.clinicianQueries?.length ?? 0) : '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800">
                          {res?.emEstimate?.code ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {res ? (
                            <button
                              type="button"
                              onClick={() => setExpandedId(expanded ? null : item.id)}
                              className="inline-flex items-center gap-1 text-teal-800 hover:underline font-medium cursor-pointer"
                            >
                              {expanded ? 'Hide' : 'Inspect'}
                              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            </button>
                          ) : item.error ? (
                            <span className="text-red-700 text-[11px]">{item.error}</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                      {expanded && res && (
                        <tr key={`${item.id}-detail`} className="bg-slate-50/70">
                          <td colSpan={8} className="px-5 py-4 space-y-3">
                            <p className="text-xs text-slate-700">{res.auditorSummary}</p>
                            {res.codes.length > 0 && (
                              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                                {res.codes.map((c) => (
                                  <span key={`${item.id}-${c.code}`} className="text-slate-700">
                                    <span className="font-mono font-semibold text-teal-800">{c.code}</span>{' '}
                                    {c.oasisSlot === 'M1021 Primary' ? '(M1021)' : ''}
                                  </span>
                                ))}
                              </div>
                            )}
                            {(res.clinicianQueries?.length ?? 0) > 0 && (
                              <div className="border-t border-slate-200 pt-2.5 space-y-1">
                                <p className="text-[11px] font-semibold text-slate-800">Open Clinician Queries:</p>
                                {res.clinicianQueries!.map((q) => (
                                  <p key={q.id} className="text-[11px] text-slate-600">
                                    <span className="font-mono font-semibold text-slate-800">{q.code}</span> · {q.prompt}
                                  </p>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
