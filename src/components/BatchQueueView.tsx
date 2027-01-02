import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type { BulkCodingResponse, CodingResponse, SignedReview } from '../types.ts';
import { extractTextFromFile } from '../lib/fileExtract.ts';
import { downloadTextFile, escapeCsvCell, parseCsvRows } from '../lib/exportUtils.ts';
import { authFetch } from '../lib/authFetch.ts';

interface BatchQueueViewProps {
  onSignOffMany: (reviews: SignedReview[]) => void;
}

interface BatchItem {
  id: string;
  patientRef: string;
  serviceDate: string;
  noteText: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  status: 'pending' | 'done' | 'error';
  result?: CodingResponse;
  error?: string;
}

type StatusFilter = 'all' | 'pending' | 'done' | 'error';

const CHUNK_SIZE = 25;

export function BatchQueueView({ onSignOffMany }: BatchQueueViewProps) {
  const defaultDate = () => new Date().toISOString().slice(0, 10);

  const [bulkText, setBulkText] = useState(
    `Start of Care. Essential hypertension. Type 2 diabetes mellitus with hyperglycemia. Chronic kidney disease stage 3a.\n---\nSkilled nursing wound care. Pressure ulcer of the sacral region, stage 2, without tunneling or signs of infection. COPD with acute exacerbation on 2L supplemental oxygen.`,
  );
  const [jurisdiction, setJurisdiction] = useState<'US' | 'IN'>('US');
  const [items, setItems] = useState<BatchItem[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ label: string; completed: number; total: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastElapsedMs, setLastElapsedMs] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(false);

  const enqueueBulkPaste = () => {
    const chunks = bulkText
      .split(/\n\s*---+\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (chunks.length === 0) return;
    setErrorMsg(null);
    const base = items.length + 1;
    const today = defaultDate();
    const next: BatchItem[] = chunks.map((text, idx) => ({
      id: `batch-${Date.now()}-${idx}-${Math.random().toString(16).slice(2, 6)}`,
      patientRef: `SYN-B${String(base + idx).padStart(3, '0')}`,
      serviceDate: today,
      noteText: text,
      sourceType: 'text',
      status: 'pending',
    }));
    setItems((prev) => [...prev, ...next]);
    setNotice(`Queued ${next.length} chart${next.length === 1 ? '' : 's'} from pasted notes.`);
  };

  const handleBulkFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setErrorMsg(null);
    const today = defaultDate();
    const added: BatchItem[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      setProgress({ label: `Reading ${f.name}`, completed: i, total: files.length });
      try {
        const res = await extractTextFromFile(f, (label, pct) => {
          setProgress({ label: `${f.name}: ${label} (${pct}%)`, completed: i, total: files.length });
        });
        added.push({
          id: `batch-f-${Date.now()}-${i}-${Math.random().toString(16).slice(2, 6)}`,
          patientRef: f.name.replace(/\.[^.]+$/, '').slice(0, 32).toUpperCase(),
          serviceDate: today,
          noteText: res.text,
          sourceType: res.sourceType,
          status: 'pending',
        });
      } catch (err) {
        added.push({
          id: `batch-e-${Date.now()}-${i}`,
          patientRef: f.name.slice(0, 32),
          serviceDate: today,
          noteText: '',
          sourceType: 'text',
          status: 'error',
          error: err instanceof Error ? err.message : 'Unable to extract text',
        });
      }
    }
    setProgress(null);
    setItems((prev) => [...prev, ...added]);
    setNotice(`Added ${added.length} file${added.length === 1 ? '' : 's'} to the bulk queue.`);
  };

  const handleStructuredImport = async (file: File) => {
    setErrorMsg(null);
    setNotice(null);
    const today = defaultDate();
    try {
      const raw = await file.text();
      const added: BatchItem[] = [];
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(raw) as unknown;
        const arr = Array.isArray(parsed)
          ? parsed
          : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { items?: unknown[] }).items)
            ? (parsed as { items: unknown[] }).items
            : [];
        if (arr.length === 0) {
          setErrorMsg('JSON file must contain an array of charts (or { "items": [...] }).');
          return;
        }
        arr.forEach((entry, idx) => {
          const obj = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
          const noteText = String(obj.noteText ?? obj.note_text ?? obj.note ?? obj.text ?? '').trim();
          const patientRef = String(obj.patientRef ?? obj.patient_ref ?? obj.chartId ?? obj.id ?? `JSON-${String(idx + 1).padStart(3, '0')}`).trim();
          const rawDate = String(obj.serviceDate ?? obj.service_date ?? '').trim();
          added.push({
            id: `batch-j-${Date.now()}-${idx}-${Math.random().toString(16).slice(2, 6)}`,
            patientRef: patientRef.slice(0, 40) || `JSON-${idx + 1}`,
            serviceDate: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today,
            noteText,
            sourceType: 'text',
            status: noteText ? 'pending' : 'error',
            error: noteText ? undefined : 'Chart note text is empty.',
          });
        });
      } else {
        const rows = parseCsvRows(raw);
        if (rows.length < 2) {
          setErrorMsg('CSV file must include a header row and at least one chart row.');
          return;
        }
        const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
        const refIdx = headers.findIndex((h) => ['patientref', 'chartid', 'id', 'patient', 'chart'].includes(h));
        const dateIdx = headers.findIndex((h) => ['servicedate', 'date', 'dos', 'socdate'].includes(h));
        const noteIdx = headers.findIndex((h) => ['notetext', 'note', 'clinicalnote', 'text', 'document'].includes(h));
        if (noteIdx === -1) {
          setErrorMsg('CSV header must contain a note column (e.g., note_text, note, or clinical_note).');
          return;
        }
        for (let r = 1; r < rows.length; r += 1) {
          const cols = rows[r];
          const noteText = (cols[noteIdx] ?? '').trim();
          const rawRef = refIdx >= 0 ? (cols[refIdx] ?? '').trim() : '';
          const rawDate = dateIdx >= 0 ? (cols[dateIdx] ?? '').trim() : '';
          added.push({
            id: `batch-c-${Date.now()}-${r}-${Math.random().toString(16).slice(2, 6)}`,
            patientRef: (rawRef || `CSV-${String(r).padStart(3, '0')}`).slice(0, 40),
            serviceDate: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today,
            noteText,
            sourceType: 'text',
            status: noteText ? 'pending' : 'error',
            error: noteText ? undefined : 'Chart note text is empty.',
          });
        }
      }
      setItems((prev) => [...prev, ...added]);
      setNotice(`Imported ${added.length} chart${added.length === 1 ? '' : 's'} from ${file.name}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to parse batch import file.');
    }
  };

  const downloadCsvTemplate = () => {
    const headers = ['patient_ref', 'service_date', 'note_text'];
    const sampleRows = [
      ['SYN-B101', defaultDate(), 'Start of Care. Essential hypertension. Type 2 diabetes mellitus with hyperglycemia. Chronic kidney disease stage 3b.'],
      ['SYN-B102', defaultDate(), 'Skilled nursing wound care. Pressure ulcer of the sacral region, stage 2, without tunneling. COPD with acute exacerbation on 2L supplemental oxygen.'],
    ];
    const csv = [headers.join(','), ...sampleRows.map((row) => row.map(escapeCsvCell).join(','))].join('\n');
    downloadTextFile('bulk-coding-template.csv', csv, 'text/csv;charset=utf-8');
  };

  const runBulkItems = async (targetItems: BatchItem[]) => {
    const runnable = targetItems.filter((it) => it.noteText.trim().length > 0);
    if (runnable.length === 0) {
      setErrorMsg('No charts with clinical note text are ready to run.');
      return;
    }

    cancelRef.current = false;
    setRunning(true);
    setErrorMsg(null);
    setNotice(null);
    const t0 = Date.now();
    const byId = new Map(items.map((it) => [it.id, it]));
    let completed = 0;

    for (let offset = 0; offset < runnable.length; offset += CHUNK_SIZE) {
      if (cancelRef.current) break;
      const chunk = runnable.slice(offset, offset + CHUNK_SIZE);
      setProgress({
        label: `Coding batch ${Math.floor(offset / CHUNK_SIZE) + 1} of ${Math.ceil(runnable.length / CHUNK_SIZE)}`,
        completed,
        total: runnable.length,
      });

      try {
        const resp = await authFetch('/api/code/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jurisdiction,
            serviceDate: defaultDate(),
            items: chunk.map((it) => ({
              id: it.id,
              patientRef: it.patientRef,
              serviceDate: it.serviceDate,
              noteText: it.noteText,
              sourceType: it.sourceType,
            })),
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as BulkCodingResponse & { error?: string };
        if (!resp.ok) {
          for (const it of chunk) {
            byId.set(it.id, { ...it, status: 'error', error: data?.error ?? `HTTP ${resp.status}` });
          }
        } else {
          for (const r of data.results ?? []) {
            const existing = byId.get(r.id);
            if (!existing) continue;
            byId.set(r.id, {
              ...existing,
              status: r.status,
              result: r.result,
              error: r.error,
            });
          }
        }
      } catch {
        for (const it of chunk) {
          byId.set(it.id, { ...it, status: 'error', error: 'Network error during bulk coding' });
        }
      }

      completed += chunk.length;
      setItems(items.map((orig) => byId.get(orig.id) ?? orig));
    }

    const elapsed = Date.now() - t0;
    setLastElapsedMs(elapsed);
    setProgress(null);
    setRunning(false);
    setNotice(
      cancelRef.current
        ? `Bulk coding stopped after ${completed} of ${runnable.length} chart(s).`
        : `Completed bulk coding for ${completed} chart${completed === 1 ? '' : 's'} in ${elapsed}ms.`,
    );
  };

  const handleRunQueue = () => {
    const pendingOrAll = items.some((it) => it.status === 'pending' && it.noteText.trim())
      ? items.filter((it) => it.status === 'pending' && it.noteText.trim())
      : items;
    void runBulkItems(pendingOrAll);
  };

  const handleRetryFailed = () => {
    const failed = items.filter((it) => it.status === 'error' && it.noteText.trim());
    void runBulkItems(failed);
  };

  const handleSignOffAll = () => {
    const done = items.filter((it) => it.status === 'done' && it.result);
    if (done.length === 0) return;
    const reviews: SignedReview[] = done.map((it) => ({
      id: `rev-${Date.now()}-${it.patientRef}-${Math.random().toString(16).slice(2, 5)}`,
      patientRef: it.patientRef,
      serviceDate: it.result!.serviceDate,
      jurisdiction: it.result!.jurisdiction,
      primaryCode: it.result!.pdgmAnalysis.primaryCode,
      clinicalGroup: it.result!.pdgmAnalysis.clinicalGroup,
      codeCount: it.result!.codes.length,
      queryCount: it.result!.clinicianQueries.length,
      codes: it.result!.codes,
      signedAt: new Date().toISOString(),
      noteExcerpt: it.noteText.trim().slice(0, 180),
    }));
    onSignOffMany(reviews);
    setNotice(`Signed off ${reviews.length} chart${reviews.length === 1 ? '' : 's'} into Shift History.`);
  };

  const exportSummaryCsv = () => {
    const headers = ['Chart ID', 'Service Date', 'Jurisdiction', 'M1021 Primary', 'All Codes', 'PDGM Group', 'Queries', 'Conflicts'];
    const rows = items
      .filter((it) => it.status === 'done' && it.result)
      .map((it) => {
        const conflicts = (it.result!.tabularValidationIssues ?? []).filter((x) => x.severity === 'error').length;
        return [
          it.patientRef,
          it.result!.serviceDate,
          it.result!.jurisdiction,
          it.result!.pdgmAnalysis.primaryCode ?? '',
          it.result!.codes.map((c) => c.code).join('; '),
          it.result!.pdgmAnalysis.clinicalGroup,
          it.result!.clinicianQueries.length,
          conflicts,
        ]
          .map(escapeCsvCell)
          .join(',');
      });
    downloadTextFile('bulk-coding-summary.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const exportDetailedCsv = () => {
    const headers = ['Chart ID', 'Service Date', 'Role', 'ICD-10-CM Code', 'Description', 'PDGM Group', 'Confidence', 'Source Location', 'Evidence Quote'];
    const rows: string[] = [];
    for (const it of items) {
      if (it.status !== 'done' || !it.result) continue;
      for (const c of it.result.codes) {
        rows.push(
          [
            it.patientRef,
            it.result.serviceDate,
            c.role,
            c.code,
            c.description,
            c.pdgmGroup,
            c.confidence,
            c.sourceLocation,
            c.verbatimQuote,
          ]
            .map(escapeCsvCell)
            .join(','),
        );
      }
    }
    downloadTextFile('bulk-coding-detailed-codes.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const exportJson = () => {
    const payload = items
      .filter((it) => it.status === 'done' && it.result)
      .map((it) => ({
        patientRef: it.patientRef,
        serviceDate: it.result!.serviceDate,
        jurisdiction: it.result!.jurisdiction,
        primaryCode: it.result!.pdgmAnalysis.primaryCode,
        clinicalGroup: it.result!.pdgmAnalysis.clinicalGroup,
        codes: it.result!.codes,
        clinicianQueries: it.result!.clinicianQueries,
        tabularValidationIssues: it.result!.tabularValidationIssues ?? [],
      }));
    downloadTextFile('bulk-coding-results.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  };

  const stats = useMemo(() => {
    let pending = 0;
    let done = 0;
    let errors = 0;
    let totalCodes = 0;
    let totalQueries = 0;
    let totalConflicts = 0;
    for (const it of items) {
      if (it.status === 'pending') pending += 1;
      else if (it.status === 'error') errors += 1;
      else if (it.status === 'done' && it.result) {
        done += 1;
        totalCodes += it.result.codes.length;
        totalQueries += it.result.clinicianQueries.length;
        totalConflicts += (it.result.tabularValidationIssues ?? []).filter((x) => x.severity === 'error').length;
      }
    }
    return { total: items.length, pending, done, errors, totalCodes, totalQueries, totalConflicts };
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return items.filter((it) => {
      if (statusFilter !== 'all' && it.status !== statusFilter) return false;
      if (!q) return true;
      if (it.patientRef.toLowerCase().includes(q)) return true;
      if (it.result?.codes.some((c) => c.code.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))) return true;
      if (it.noteText.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [items, statusFilter, searchTerm]);

  const hasDone = stats.done > 0;
  const hasRetryableErrors = items.some((it) => it.status === 'error' && it.noteText.trim().length > 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Bulk Coding Queue</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Paste notes separated by <span className="font-mono">---</span>, upload multiple PDFs/images, or import CSV/JSON batches (auto-chunked in groups of {CHUNK_SIZE}).
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-surface-muted p-1 border border-line">
          {(['US', 'IN'] as const).map((j) => (
            <button
              key={j}
              type="button"
              onClick={() => setJurisdiction(j)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                jurisdiction === j ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {j === 'US' ? 'US · ICD-10-CM FY2027' : 'India · ICD-11 (Isolated)'}
            </button>
          ))}
        </div>
      </div>

      {jurisdiction === 'IN' && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          Bulk ICD-10-CM coding is paused for India so US codes never mix with WHO ICD-11 MMS. Use the <strong>WHO ICD-11</strong> tab for interactive MMS lookup (national profile validation required).
        </div>
      )}

      {/* Bulk Input */}
      <section className="rounded-xl border border-line bg-surface p-4 space-y-3">
        <textarea
          value={bulkText}
          onChange={(e) => setBulkText(e.target.value)}
          rows={4}
          placeholder="Chart 1...\n---\nChart 2..."
          className="w-full rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".txt,.md,.pdf,image/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleBulkFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={importRef}
              type="file"
              accept=".csv,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleStructuredImport(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={enqueueBulkPaste}
              className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              Add Pasted Charts
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Files
            </button>
            <button
              type="button"
              onClick={() => importRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Import CSV / JSON
            </button>
            <button
              type="button"
              onClick={downloadCsvTemplate}
              className="rounded-lg px-2.5 py-2 text-xs font-medium text-ink-muted hover:text-ink hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              CSV Template
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasRetryableErrors && !running && (
              <button
                type="button"
                onClick={handleRetryFailed}
                disabled={jurisdiction === 'IN'}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry Failed
              </button>
            )}
            {running ? (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={handleRunQueue}
                disabled={items.length === 0 || jurisdiction === 'IN'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                {stats.pending > 0 ? `Run Bulk (${stats.pending})` : 'Re-run All'}
              </button>
            )}
          </div>
        </div>

        {progress && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span>{progress.label}</span>
              <span className="font-mono tabular-nums">
                {progress.completed} / {progress.total}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
              <div
                className="h-full bg-accent transition-all duration-200"
                style={{ width: `${progress.total ? Math.round((progress.completed / progress.total) * 100) : 0}%` }}
              />
            </div>
          </div>
        )}
        {errorMsg && <p className="text-xs text-red-700 dark:text-red-300">{errorMsg}</p>}
        {!progress && notice && <p className="text-xs text-ink-muted">{notice}</p>}
      </section>

      {/* Summary Metrics + Bulk Exports */}
      {items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
            <span className="text-ink-muted">
              Charts <strong className="font-mono text-ink tabular-nums">{stats.total}</strong>
            </span>
            <span className="text-ink-muted">
              Verified <strong className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">{stats.done}</strong>
            </span>
            {stats.errors > 0 && (
              <span className="text-ink-muted">
                Errors <strong className="font-mono text-red-700 dark:text-red-400 tabular-nums">{stats.errors}</strong>
              </span>
            )}
            <span className="text-ink-muted">
              Codes <strong className="font-mono text-ink tabular-nums">{stats.totalCodes}</strong>
            </span>
            <span className="text-ink-muted">
              Queries <strong className="font-mono text-ink tabular-nums">{stats.totalQueries}</strong>
            </span>
            {stats.totalConflicts > 0 && (
              <span className="text-ink-muted">
                Conflicts <strong className="font-mono text-red-700 dark:text-red-400 tabular-nums">{stats.totalConflicts}</strong>
              </span>
            )}
            {lastElapsedMs !== null && (
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">{lastElapsedMs}ms</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={exportSummaryCsv}
              disabled={!hasDone}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Summary CSV
            </button>
            <button
              type="button"
              onClick={exportDetailedCsv}
              disabled={!hasDone}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Detailed CSV
            </button>
            <button
              type="button"
              onClick={exportJson}
              disabled={!hasDone}
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              JSON
            </button>
            <button
              type="button"
              onClick={handleSignOffAll}
              disabled={!hasDone}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-surface hover:opacity-90 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Sign Off All
            </button>
            <button
              type="button"
              onClick={() => {
                setItems([]);
                setExpandedId(null);
                setLastElapsedMs(null);
                setNotice(null);
              }}
              disabled={running}
              className="rounded-lg px-2 py-1.5 text-xs font-medium text-ink-muted hover:text-red-600 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Filter & Queue Table */}
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        {items.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5 bg-surface-muted/30">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: `All (${stats.total})` },
                  { id: 'pending', label: `Pending (${stats.pending})` },
                  { id: 'done', label: `Verified (${stats.done})` },
                  { id: 'error', label: `Errors (${stats.errors})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    statusFilter === tab.id ? 'bg-surface text-ink shadow-xs border border-line' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter by Chart ID or code..."
                className="w-full rounded-md border border-line bg-surface pl-8 pr-2.5 py-1 text-xs text-ink placeholder:text-ink-muted focus:border-accent"
              />
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-muted/60 text-xs font-medium text-ink-muted">
              <tr>
                <th className="w-8 px-3 py-2.5" aria-label="Expand" />
                <th className="px-3 py-2.5">Chart ID</th>
                <th className="px-3 py-2.5">DOS</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">M1021 Primary</th>
                <th className="px-3 py-2.5">Verified Codes</th>
                <th className="px-3 py-2.5 text-right">Queries</th>
                <th className="px-3 py-2.5 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visibleItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-ink-muted">
                    {items.length === 0
                      ? 'Queue is empty. Add pasted charts, upload multiple PDF/image files, or import a CSV/JSON batch above.'
                      : 'No charts match the current filter.'}
                  </td>
                </tr>
              ) : (
                visibleItems.map((it) => {
                  const isOpen = expandedId === it.id;
                  const conflicts = (it.result?.tabularValidationIssues ?? []).filter((x) => x.severity === 'error');
                  return (
                    <React.Fragment key={it.id}>
                      <tr className="hover:bg-surface-muted/40">
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isOpen ? null : it.id)}
                            aria-label={isOpen ? 'Collapse row' : 'Expand row'}
                            className="rounded p-0.5 text-ink-muted hover:text-ink cursor-pointer"
                          >
                            {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs font-semibold text-ink whitespace-nowrap">
                          {it.patientRef}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs text-ink-muted whitespace-nowrap tabular-nums">
                          {it.serviceDate}
                        </td>
                        <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                          {it.status === 'done' ? (
                            <span className={conflicts.length > 0 ? 'font-medium text-amber-700 dark:text-amber-400' : 'font-medium text-emerald-700 dark:text-emerald-400'}>
                              {conflicts.length > 0 ? `Verified (${conflicts.length} conflict)` : 'Verified'}
                            </span>
                          ) : it.status === 'error' ? (
                            <span className="font-medium text-red-700 dark:text-red-400">Error</span>
                          ) : (
                            <span className="text-ink-muted">Pending</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs font-semibold text-ink tabular-nums">
                          {it.result?.pdgmAnalysis.primaryCode ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs text-ink-secondary">
                          {it.result?.codes.map((c) => c.code).join(', ') || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs text-ink-secondary tabular-nums">
                          {it.result ? it.result.clinicianQueries.length : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => setItems((prev) => prev.filter((x) => x.id !== it.id))}
                            aria-label={`Remove ${it.patientRef}`}
                            className="inline-flex rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-canvas/60">
                          <td colSpan={8} className="px-10 py-3.5 text-xs space-y-2.5">
                            {it.error && (
                              <p className="font-medium text-red-700 dark:text-red-300">Error: {it.error}</p>
                            )}
                            {it.result && (
                              <>
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-muted">
                                  <span>
                                    PDGM Group: <strong className="text-ink">{it.result.pdgmAnalysis.clinicalGroup}</strong>
                                  </span>
                                  <span>
                                    Codes: <strong className="font-mono text-ink tabular-nums">{it.result.codes.length}</strong>
                                  </span>
                                  <span>
                                    Source: <strong className="uppercase text-ink">{it.sourceType}</strong>
                                  </span>
                                </div>
                                {it.result.codes.length > 0 && (
                                  <div className="space-y-1">
                                    {it.result.codes.map((c) => (
                                      <div key={c.code} className="flex flex-wrap items-baseline gap-2">
                                        <span className="font-mono font-semibold text-ink tabular-nums">{c.code}</span>
                                        <span className="text-ink-secondary">{c.description}</span>
                                        <span className="text-[11px] text-ink-muted">({c.role})</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                {it.result.clinicianQueries.length > 0 && (
                                  <div className="space-y-1 text-amber-800 dark:text-amber-300">
                                    <p className="font-semibold">Open clinician queries ({it.result.clinicianQueries.length}):</p>
                                    {it.result.clinicianQueries.map((q) => (
                                      <p key={q.id}>· {q.title} — {q.prompt}</p>
                                    ))}
                                  </div>
                                )}
                                {conflicts.length > 0 && (
                                  <div className="space-y-1 text-red-700 dark:text-red-300">
                                    <p className="font-semibold">Tabular XML conflicts:</p>
                                    {conflicts.map((cf) => (
                                      <p key={cf.id}>· {cf.message}</p>
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                            <p className="font-mono text-[11px] text-ink-muted line-clamp-3">
                              Note excerpt: {it.noteText || '(empty)'}
                            </p>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
