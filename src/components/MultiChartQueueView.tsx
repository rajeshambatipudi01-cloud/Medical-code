import { authFetch } from '../lib/authFetch';
import { Fragment, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  FileUp,
  Play,
  Download,
  Trash2,
  Search,
  FileCode2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  CheckCircle2,
  X,
} from 'lucide-react';
import { SYNTHETIC_CASES } from '../data/syntheticCases';
import { extractTextFromImageFile, isSupportedImageFile } from '../lib/ocr';
import { saveReviewSnapshot } from '../lib/reviewHistory';
import type { Jurisdiction, PipelineResponse } from '../types';

interface QueueItem {
  id: string;
  fileName: string;
  patientRef: string;
  jurisdiction: Jurisdiction;
  serviceDate: string;
  noteText?: string;
  pdfBase64?: string;
  imageFile?: File;
  status: 'queued' | 'processing' | 'done' | 'error';
  error?: string;
  result?: PipelineResponse;
  signedOff?: boolean;
}

interface BatchProgress {
  current: number;
  total: number;
  patientRef: string;
  stageLabel: string;
  ocrPercent?: number;
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function splitBulkNotes(raw: string): string[] {
  return raw
    .split(/^\s*(?:---+|===+)\s*$/m)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
}

interface MultiChartQueueViewProps {
  onLogAudit: (action: string, detail: string, jurisdiction: Jurisdiction) => void;
}

export function MultiChartQueueView({ onLogAudit }: MultiChartQueueViewProps) {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [running, setRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null);
  const [uploadJurisdiction, setUploadJurisdiction] = useState<Jurisdiction>('US');
  const [defaultServiceDate, setDefaultServiceDate] = useState('2027-01-15');
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkPrefix, setBulkPrefix] = useState('BULK');
  const [signOffNotice, setSignOffNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pass' | 'review' | 'fail'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const parsedBulkChunks = splitBulkNotes(bulkText);

  const loadSampleBatch = () => {
    const sampleItems: QueueItem[] = SYNTHETIC_CASES.map((sc) => ({
      id: `${sc.id}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      fileName: `${sc.patientRef}.txt`,
      patientRef: sc.patientRef,
      jurisdiction: sc.jurisdiction,
      serviceDate: sc.serviceDate,
      noteText: sc.noteText,
      status: 'queued',
    }));
    setItems((prev) => [...sampleItems, ...prev]);
    setSignOffNotice(null);
  };

  const handleAddBulkPaste = () => {
    if (parsedBulkChunks.length === 0) return;
    const prefix = bulkPrefix.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 14) || 'BULK';
    const stamp = Date.now();
    const added: QueueItem[] = parsedBulkChunks.map((text, idx) => {
      const ref = `${prefix}-${String(idx + 1).padStart(2, '0')}`;
      return {
        id: `${ref}-${stamp}-${idx}`,
        fileName: `${ref}.txt (pasted)`,
        patientRef: ref,
        jurisdiction: uploadJurisdiction,
        serviceDate: defaultServiceDate || '2027-01-15',
        noteText: text,
        status: 'queued',
      };
    });
    setItems((prev) => [...added, ...prev]);
    setBulkText('');
    setShowBulkPaste(false);
    setSignOffNotice(null);
    onLogAudit('queue.bulk_paste', `Queued ${added.length} pasted chart(s) (${uploadJurisdiction})`, uploadJurisdiction);
  };

  const handleFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    const added: QueueItem[] = [];
    for (const file of files) {
      const baseRef = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24) || 'CHART';
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const isImage = isSupportedImageFile(file);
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
          jurisdiction: uploadJurisdiction,
          serviceDate: defaultServiceDate || '2027-01-15',
          pdfBase64: base64,
          status: 'queued',
        });
      } else if (isImage) {
        added.push({
          id: `${baseRef}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: `${file.name} (OCR)`,
          patientRef: baseRef,
          jurisdiction: uploadJurisdiction,
          serviceDate: defaultServiceDate || '2027-01-15',
          imageFile: file,
          status: 'queued',
        });
      } else {
        const text = await file.text();
        added.push({
          id: `${baseRef}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          patientRef: baseRef,
          jurisdiction: uploadJurisdiction,
          serviceDate: defaultServiceDate || '2027-01-15',
          noteText: text,
          status: 'queued',
        });
      }
    }
    setItems((prev) => [...added, ...prev]);
    setSignOffNotice(null);
    e.target.value = '';
  };

  const runQueue = async () => {
    const pending = items.filter((i) => i.status === 'queued' || i.status === 'error');
    if (pending.length === 0) return;
    setRunning(true);
    setSignOffNotice(null);

    let completedCount = 0;
    for (let idx = 0; idx < pending.length; idx += 1) {
      const item = pending[idx];
      setBatchProgress({
        current: idx + 1,
        total: pending.length,
        patientRef: item.patientRef,
        stageLabel: item.imageFile ? 'Running local OCR…' : 'Auditing chart…',
        ocrPercent: item.imageFile ? 5 : undefined,
      });
      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, status: 'processing', error: undefined } : row)),
      );
      try {
        let resolvedNoteText = item.noteText ?? '';
        let ocrCompleted = false;

        if (item.imageFile) {
          resolvedNoteText = await extractTextFromImageFile(item.imageFile, (label, percent) => {
            setBatchProgress({
              current: idx + 1,
              total: pending.length,
              patientRef: item.patientRef,
              stageLabel: `OCR: ${label}`,
              ocrPercent: percent,
            });
          });
          ocrCompleted = true;
          setItems((prev) =>
            prev.map((row) =>
              row.id === item.id ? { ...row, noteText: resolvedNoteText, imageFile: undefined } : row,
            ),
          );
          setBatchProgress({
            current: idx + 1,
            total: pending.length,
            patientRef: item.patientRef,
            stageLabel: 'Auditing extracted OCR text…',
          });
        }

        const res = await authFetch('/api/pipeline/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(item.pdfBase64 && !ocrCompleted
              ? { pdf_base64: item.pdfBase64 }
              : { note_text: resolvedNoteText }),
            jurisdiction: item.jurisdiction,
            service_date: item.serviceDate,
            patient_ref: item.patientRef,
          }),
        });
        const json = (await res.json()) as PipelineResponse & { error?: string };
        if (!res.ok) throw new Error(json.error ?? 'Chart processing failed.');
        completedCount += 1;
        setItems((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? { ...row, status: 'done', result: json, signedOff: false }
              : row,
          ),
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

    onLogAudit(
      'queue.completed',
      `Processed ${completedCount}/${pending.length} charts in multi-chart queue`,
      uploadJurisdiction,
    );
    setBatchProgress(null);
    setRunning(false);
  };

  const handleRemoveItem = (id: string) => {
    setItems((prev) => prev.filter((row) => row.id !== id));
    if (expandedId === id) setExpandedId(null);
  };

  const handleBulkSignOff = () => {
    const eligible = items.filter((i) => i.status === 'done' && i.result && !i.signedOff);
    if (eligible.length === 0) return;

    for (const item of eligible) {
      saveReviewSnapshot({
        patientRef: item.patientRef,
        serviceDate: item.serviceDate,
        result: item.result!,
      });
    }

    const signedIds = new Set(eligible.map((e) => e.id));
    setItems((prev) =>
      prev.map((row) => (signedIds.has(row.id) ? { ...row, signedOff: true } : row)),
    );
    setSignOffNotice(
      `Saved ${eligible.length} completed chart${eligible.length === 1 ? '' : 's'} to Signed-Off Shift History.`,
    );
    onLogAudit(
      'queue.bulk_signoff',
      `Signed off ${eligible.length} chart(s) to Shift History`,
      uploadJurisdiction,
    );
  };

  const doneItems = items.filter((i) => i.status === 'done' && i.result);
  const unsignedDoneCount = doneItems.filter((i) => !i.signedOff).length;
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
            escapeCsvCell(item.patientRef),
            escapeCsvCell(item.fileName),
            escapeCsvCell(r.jurisdiction),
            escapeCsvCell(r.auditorStatus),
            escapeCsvCell(r.pdgmAnalysis?.clinicalGroup ?? 'Blocked'),
            escapeCsvCell(r.pdgmAnalysis?.comorbidityAdjustment ?? 'None'),
            '',
            '',
            '',
            escapeCsvCell('No billable codes generated'),
            escapeCsvCell(r.emEstimate?.code ?? ''),
          ].join(','),
        );
      } else {
        for (const c of r.codes) {
          rows.push(
            [
              escapeCsvCell(item.patientRef),
              escapeCsvCell(item.fileName),
              escapeCsvCell(r.jurisdiction),
              escapeCsvCell(r.auditorStatus),
              escapeCsvCell(r.pdgmAnalysis?.clinicalGroup ?? ''),
              escapeCsvCell(r.pdgmAnalysis?.comorbidityAdjustment ?? 'None'),
              String(c.sequence),
              escapeCsvCell(c.oasisSlot),
              escapeCsvCell(c.code),
              escapeCsvCell(c.title),
              escapeCsvCell(r.emEstimate?.code ?? ''),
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
    <div className="space-y-6 hc-fade-up">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Multi-Chart Audit Queue
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload multiple PDF, TXT, or chart photo (OCR) files, or bulk paste notes separated by <span className="font-mono text-slate-800">---</span> to auto-code, classify PDGM groups, sign off in bulk, and export EMR bundles.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
            {(['US', 'IN'] as const).map((jur) => (
              <button
                key={jur}
                type="button"
                disabled={running}
                onClick={() => setUploadJurisdiction(jur)}
                className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  uploadJurisdiction === jur
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {jur}
              </button>
            ))}
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".pdf,.txt,.md,.png,.jpg,.jpeg,.webp,.bmp,application/pdf,text/plain,image/*"
            className="hidden"
            onChange={handleFiles}
          />
          <button
            type="button"
            onClick={loadSampleBatch}
            disabled={running}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            Load 3 Samples
          </button>
          <button
            type="button"
            onClick={() => setShowBulkPaste((v) => !v)}
            disabled={running}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50 whitespace-nowrap cursor-pointer ${
              showBulkPaste
                ? 'border-teal-700 bg-teal-50 text-teal-900'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            Bulk Paste
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <FileUp className="h-3.5 w-3.5" />
            Add Files / Photos
          </button>
          <button
            type="button"
            onClick={() => void runQueue()}
            disabled={running || items.filter((i) => i.status === 'queued' || i.status === 'error').length === 0}
            className="hc-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            {running ? 'Processing…' : 'Run Queue'}
          </button>
        </div>
      </div>

      {/* Live Batch Progress Bar */}
      {batchProgress && (
        <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-teal-950">
              Processing {batchProgress.current} / {batchProgress.total}:{' '}
              <span className="font-mono">{batchProgress.patientRef}</span>
            </span>
            <span className="font-mono text-[11px] tabular-nums text-teal-800">
              {batchProgress.stageLabel}
              {typeof batchProgress.ocrPercent === 'number' ? ` (${batchProgress.ocrPercent}%)` : ''}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-teal-100">
            <div
              className="h-full rounded-full bg-teal-700 transition-all duration-200"
              style={{
                width: `${Math.min(
                  100,
                  Math.max(
                    4,
                    Math.round(
                      ((batchProgress.current - 1 +
                        (typeof batchProgress.ocrPercent === 'number'
                          ? batchProgress.ocrPercent / 100
                          : 0.5)) /
                        batchProgress.total) *
                        100,
                    ),
                  ),
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Bulk Sign-Off Confirmation */}
      {signOffNotice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            {signOffNotice}
          </span>
          <button
            type="button"
            onClick={() => setSignOffNotice(null)}
            className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
            aria-label="Dismiss notice"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Bulk Paste Panel */}
      {showBulkPaste && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Bulk Paste Clinical Notes</h2>
              <p className="text-[11px] text-slate-500">
                Separate each chart with a line containing <span className="font-mono font-semibold text-slate-700">---</span>. All pasted notes use jurisdiction{' '}
                <span className="font-mono font-semibold text-teal-800">{uploadJurisdiction}</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBulkPaste(false)}
              className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-[11px] font-medium text-slate-600">
              Case Ref Prefix
              <input
                type="text"
                value={bulkPrefix}
                onChange={(e) => setBulkPrefix(e.target.value)}
                placeholder="BULK"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </label>
            <label className="block text-[11px] font-medium text-slate-600">
              Service Date
              <input
                type="date"
                value={defaultServiceDate}
                onChange={(e) => setDefaultServiceDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </label>
          </div>
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            rows={7}
            placeholder={'Chart 1 clinical note text...\n---\nChart 2 clinical note text...\n---\nChart 3 clinical note text...'}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 font-mono tabular-nums">
              {parsedBulkChunks.length} chart{parsedBulkChunks.length === 1 ? '' : 's'} detected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setBulkText('')}
                disabled={!bulkText}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Clear Text
              </button>
              <button
                type="button"
                onClick={handleAddBulkPaste}
                disabled={parsedBulkChunks.length === 0}
                className="hc-btn-primary rounded-lg px-4 py-1.5 text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                Queue {parsedBulkChunks.length || ''} Chart{parsedBulkChunks.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="hc-kpi hc-kpi-sky p-4">
          <p className="text-xs font-medium text-sky-700">Queued / Audited</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {doneItems.length}/{items.length}
          </p>
        </div>
        <div className="hc-kpi hc-kpi-emerald p-4">
          <p className="text-xs font-medium text-emerald-700">Pass / Review</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {passCount} <span className="text-sm font-normal text-amber-700">/ {reviewCount}</span>
          </p>
        </div>
        <div className="hc-kpi hc-kpi-rose p-4">
          <p className="text-xs font-medium text-rose-700">Blocked / Error</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-rose-700">
            {failCount}
          </p>
        </div>
        <div className="hc-kpi hc-kpi-violet p-4">
          <p className="text-xs font-medium text-violet-700">Open Clinician Queries</p>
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
                onClick={handleBulkSignOff}
                disabled={unsignedDoneCount === 0 || running}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {unsignedDoneCount > 0 ? `Sign Off All (${unsignedDoneCount})` : 'All Signed Off'}
              </button>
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
                setSignOffNotice(null);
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
              Upload multiple PDF, TXT, or chart photo (OCR) files above, use <span className="font-medium text-slate-700">Bulk Paste</span> for multi-chart text separated by <span className="font-mono">---</span>, or load the 3 synthetic sample charts.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={loadSampleBatch}
                className="hc-btn-primary rounded-lg px-4 py-2 text-xs font-medium cursor-pointer"
              >
                Load 3 Sample Charts
              </button>
              <button
                type="button"
                onClick={() => setShowBulkPaste(true)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Bulk Paste Notes
              </button>
            </div>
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
                          <div className="flex items-center gap-1.5">
                            <p className="font-mono font-semibold text-slate-900">{item.patientRef}</p>
                            {item.signedOff && (
                              <span
                                title="Saved to Shift History"
                                className="inline-flex items-center text-emerald-700"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 truncate max-w-[220px]">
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
                          <div className="inline-flex items-center justify-end gap-2">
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
                              <span className="text-red-700 text-[11px] max-w-[180px] truncate" title={item.error}>
                                {item.error}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                            <button
                              type="button"
                              disabled={running}
                              onClick={() => handleRemoveItem(item.id)}
                              className="text-slate-400 hover:text-red-700 disabled:opacity-40 cursor-pointer"
                              aria-label={`Remove ${item.patientRef}`}
                              title="Remove chart from queue"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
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
