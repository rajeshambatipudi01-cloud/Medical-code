import React, { useRef, useState } from 'react';
import { Download, Play, ShieldCheck, Trash2, Upload } from 'lucide-react';
import type { CodingResponse, SignedReview } from '../types.ts';
import { extractTextFromFile } from '../lib/fileExtract.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';
import { authFetch } from '../lib/authFetch.ts';

interface BatchQueueViewProps {
  onSignOffMany: (reviews: SignedReview[]) => void;
}

interface BatchItem {
  id: string;
  patientRef: string;
  noteText: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  status: 'pending' | 'done' | 'error';
  result?: CodingResponse;
  error?: string;
}

export function BatchQueueView({ onSignOffMany }: BatchQueueViewProps) {
  const [bulkText, setBulkText] = useState(
    `Start of Care. Essential hypertension. Type 2 diabetes mellitus with hyperglycemia. Chronic kidney disease stage 3a.\n---\nSkilled nursing wound care. Pressure ulcer of the sacral region, stage 2, without tunneling or signs of infection. COPD with acute exacerbation on 2L supplemental oxygen.`,
  );
  const [jurisdiction, setJurisdiction] = useState<'US' | 'IN'>('US');
  const [items, setItems] = useState<BatchItem[]>([]);
  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const enqueueBulkPaste = () => {
    const chunks = bulkText
      .split(/\n\s*---+\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (chunks.length === 0) return;
    const base = items.length + 1;
    const next: BatchItem[] = chunks.map((text, idx) => ({
      id: `batch-${Date.now()}-${idx}`,
      patientRef: `SYN-B${String(base + idx).padStart(3, '0')}`,
      noteText: text,
      sourceType: 'text',
      status: 'pending',
    }));
    setItems((prev) => [...prev, ...next]);
    setNotice(`Queued ${next.length} chart${next.length === 1 ? '' : 's'}.`);
  };

  const handleBulkFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const added: BatchItem[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      setProgressText(`Reading ${f.name} (${i + 1}/${files.length})...`);
      try {
        const res = await extractTextFromFile(f, (label, pct) => {
          setProgressText(`${f.name}: ${label} (${pct}%)`);
        });
        added.push({
          id: `batch-f-${Date.now()}-${i}`,
          patientRef: f.name.replace(/\.[^.]+$/, '').slice(0, 28).toUpperCase(),
          noteText: res.text,
          sourceType: res.sourceType,
          status: 'pending',
        });
      } catch (err) {
        added.push({
          id: `batch-e-${Date.now()}-${i}`,
          patientRef: f.name.slice(0, 28),
          noteText: '',
          sourceType: 'text',
          status: 'error',
          error: err instanceof Error ? err.message : 'Unable to extract text',
        });
      }
    }
    setProgressText(null);
    setItems((prev) => [...prev, ...added]);
    setNotice(`Added ${added.length} file${added.length === 1 ? '' : 's'} to queue.`);
  };

  const runBatch = async () => {
    if (items.length === 0) return;
    setRunning(true);
    setNotice(null);
    const serviceDate = new Date().toISOString().slice(0, 10);
    const updated: BatchItem[] = [...items];

    for (let i = 0; i < updated.length; i += 1) {
      const it = updated[i];
      if (!it.noteText.trim()) continue;
      setProgressText(`Coding ${it.patientRef} (${i + 1}/${updated.length})`);
      try {
        const resp = await authFetch('/api/code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            noteText: it.noteText,
            jurisdiction,
            serviceDate,
            patientRef: it.patientRef,
            sourceType: it.sourceType,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as CodingResponse & { error?: string };
        if (!resp.ok) {
          updated[i] = { ...it, status: 'error', error: data?.error ?? `Request failed (HTTP ${resp.status})` };
        } else {
          updated[i] = { ...it, status: 'done', result: data };
        }
      } catch {
        updated[i] = { ...it, status: 'error', error: 'Network error' };
      }
      setItems([...updated]);
    }

    setProgressText(null);
    setRunning(false);
    setNotice('Batch coding completed.');
  };

  const handleSignOffAll = () => {
    const done = items.filter((it) => it.status === 'done' && it.result);
    if (done.length === 0) return;
    const reviews: SignedReview[] = done.map((it) => ({
      id: `rev-${Date.now()}-${it.patientRef}`,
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

  const exportCsv = () => {
    const headers = ['Patient Ref', 'Jurisdiction', 'M1021 Primary', 'All Codes', 'PDGM Group', 'Queries'];
    const rows = items
      .filter((it) => it.status === 'done' && it.result)
      .map((it) =>
        [
          it.patientRef,
          it.result!.jurisdiction,
          it.result!.pdgmAnalysis.primaryCode ?? '',
          it.result!.codes.map((c) => c.code).join('; '),
          it.result!.pdgmAnalysis.clinicalGroup,
          it.result!.clinicianQueries.length,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    downloadTextFile('batch-coding-summary.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Multi-Chart Batch Queue</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Paste multiple notes separated by <span className="font-mono">---</span> or upload PDFs/images for local OCR processing.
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
          Batch ICD-10-CM coding is paused for India so US codes never mix with WHO ICD-11 MMS. Use the <strong>WHO ICD-11</strong> tab for interactive MMS lookup (national profile validation required).
        </div>
      )}

      {/* Bulk Input */}
      <section className="rounded-xl border border-line bg-surface p-4 space-y-3">
        <textarea
          value={bulkText}
          onChange={(e) => setBulkText(e.target.value)}
          rows={5}
          placeholder="Chart 1...\n---\nChart 2..."
          className="w-full rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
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
            <button
              type="button"
              onClick={enqueueBulkPaste}
              className="rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              Add Pasted Charts
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Multiple Files
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={exportCsv}
              disabled={!items.some((i) => i.status === 'done')}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={handleSignOffAll}
              disabled={!items.some((i) => i.status === 'done')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3.5 py-2 text-xs font-medium text-surface hover:opacity-90 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Sign Off All
            </button>
            <button
              type="button"
              onClick={() => void runBatch()}
              disabled={running || items.length === 0 || jurisdiction === 'IN'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              {running ? 'Running...' : 'Run Queue'}
            </button>
          </div>
        </div>
        {(progressText || notice) && (
          <p className="text-xs text-ink-muted">{progressText ?? notice}</p>
        )}
      </section>

      {/* Queue Table */}
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-muted/60 text-xs font-medium text-ink-muted">
              <tr>
                <th className="px-4 py-2.5">Chart ID</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">M1021 Primary</th>
                <th className="px-4 py-2.5">Verified Codes</th>
                <th className="px-4 py-2.5 text-right">Queries</th>
                <th className="px-4 py-2.5 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-ink-muted">
                    Queue is empty. Click “Add Pasted Charts” or upload multiple PDF/image files above.
                  </td>
                </tr>
              ) : (
                items.map((it) => (
                  <tr key={it.id} className="hover:bg-surface-muted/40">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-ink">{it.patientRef}</td>
                    <td className="px-4 py-2.5 text-xs text-ink-secondary">
                      {it.status === 'done' ? 'Verified' : it.status === 'error' ? `Error: ${it.error}` : 'Pending'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-ink tabular-nums">
                      {it.result?.pdgmAnalysis.primaryCode ?? '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-ink-secondary">
                      {it.result?.codes.map((c) => c.code).join(', ') || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-ink-secondary tabular-nums">
                      {it.result ? it.result.clinicianQueries.length : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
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
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
