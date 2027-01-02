import { authFetch } from '../lib/authFetch';
import { useEffect, useMemo, useState, useRef } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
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
  ArrowUp,
  ArrowDown,
  Trash2,
  BookmarkCheck,
  BookmarkPlus,
  ClipboardCheck,
  History,
  Plus,
  Search,
} from 'lucide-react';
import { SYNTHETIC_CASES } from '../data/syntheticCases';
import { loadPlaybookRules, matchNoteAgainstPlaybook, saveRuleToPlaybook } from '../lib/playbook';
import type { PersonalRule } from '../lib/playbook';
import { extractTextFromImageFile, isSupportedImageFile } from '../lib/ocr';
import {
  loadSavedReviews,
  saveReviewSnapshot,
  deleteSavedReview,
  clearSavedReviews,
  buildShiftCsv,
} from '../lib/reviewHistory';
import type { SavedReviewRecord } from '../lib/reviewHistory';
import type { AiClinicalAnalysis, IcdSearchResult, Jurisdiction, PipelineCodeRow, PipelineResponse } from '../types';

interface AutoCoderViewProps {
  onLogAudit: (action: string, detail: string, jurisdiction: Jurisdiction) => void;
}

type OutputTab = 'codes' | 'evidence' | 'pdgm' | 'auditor' | 'queries' | 'emr';

interface HighlightSpan {
  start: number;
  end: number;
  kind: 'active' | 'safety' | 'trigger';
  label: string;
}

function buildHighlightedNote(text: string, result: PipelineResponse): ReactNode[] {
  if (!text) return [];
  const rawSpans: HighlightSpan[] = [];
  const lower = text.toLowerCase();

  const addMatches = (phrase: string, kind: HighlightSpan['kind'], label: string) => {
    const clean = phrase.trim();
    if (!clean || clean.length < 3) return;
    if (/^I\d{2}\s*\+|^E\d{2}\./i.test(clean)) return;
    const target = clean.toLowerCase();
    let idx = lower.indexOf(target);
    while (idx !== -1) {
      rawSpans.push({ start: idx, end: idx + clean.length, kind, label });
      idx = lower.indexOf(target, idx + clean.length);
    }
  };

  for (const ex of result.excludedForSafety) {
    addMatches(ex.text, 'safety', `Excluded: ${ex.flags.join(', ').replace(/_/g, ' ')}`);
  }
  for (const row of result.codes) {
    if (row.origin === 'companion_z_code') {
      addMatches(row.evidenceText, 'trigger', `${row.code} trigger`);
    } else if (row.origin === 'extracted') {
      addMatches(row.evidenceText, 'active', `${row.code} (${row.oasisSlot})`);
    }
  }

  rawSpans.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const merged: HighlightSpan[] = [];
  let cursor = 0;
  for (const s of rawSpans) {
    if (s.start < cursor) continue;
    merged.push(s);
    cursor = s.end;
  }

  const out: ReactNode[] = [];
  let pos = 0;
  merged.forEach((s, idx) => {
    if (s.start > pos) {
      out.push(text.slice(pos, s.start));
    }
    const cls =
      s.kind === 'active'
        ? 'bg-emerald-100/80 text-emerald-950 rounded px-0.5'
        : s.kind === 'safety'
          ? 'bg-red-100/80 text-red-950 line-through rounded px-0.5'
          : 'bg-teal-100/80 text-teal-950 rounded px-0.5';
    out.push(
      <mark key={`${idx}-${s.start}`} title={s.label} className={cls}>
        {text.slice(s.start, s.end)}
      </mark>,
    );
    pos = s.end;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

export function AutoCoderView({ onLogAudit }: AutoCoderViewProps) {
  const [noteText, setNoteText] = useState(SYNTHETIC_CASES[0].noteText);
  const [jurisdiction, setJurisdiction] = useState<Jurisdiction>('US');
  const [serviceDate, setServiceDate] = useState('2027-01-01');
  const [useAi, setUseAi] = useState(false);
  const [patientRef, setPatientRef] = useState(SYNTHETIC_CASES[0].patientRef);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PipelineResponse | null>(null);
  const [outputTab, setOutputTab] = useState<OutputTab>('codes');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedCodeToast, setSavedCodeToast] = useState<string | null>(null);
  const [ocrStatus, setOcrStatus] = useState<{ label: string; percent: number } | null>(null);
  const [playbookRules, setPlaybookRules] = useState<PersonalRule[]>(() => loadPlaybookRules());
  const [savedReviews, setSavedReviews] = useState<SavedReviewRecord[]>(() => loadSavedReviews());
  const [signedToast, setSignedToast] = useState(false);
  const [addQuery, setAddQuery] = useState('');
  const [addHits, setAddHits] = useState<IcdSearchResult[]>([]);
  const [addSearching, setAddSearching] = useState(false);

  useEffect(() => {
    const q = addQuery.trim();
    if (!q || !result || result.jurisdiction !== 'US') {
      setAddHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setAddSearching(true);
      try {
        const params = new URLSearchParams({ q, limit: '6', billableOnly: 'true' });
        const res = await authFetch(`/api/codes/search?${params.toString()}`);
        if (!res.ok) return;
        const data = (await res.json()) as { results?: IcdSearchResult[] };
        setAddHits(Array.isArray(data.results) ? data.results : []);
      } catch {
        setAddHits([]);
      } finally {
        setAddSearching(false);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [addQuery, result]);

  const addOfficialCode = (hit: IcdSearchResult) => {
    if (!result || result.jurisdiction !== 'US') return;
    if (result.codes.some((c) => c.code.toUpperCase() === hit.code.toUpperCase())) return;
    const nextRow: PipelineCodeRow = {
      sequence: result.codes.length + 1,
      oasisSlot: result.codes.length === 0 ? 'M1021' : `M1023-${result.codes.length}`,
      code: hit.code,
      title: hit.longDesc,
      billable: hit.billable,
      parentCode: hit.parentCode,
      matchMethod: 'coder_selected',
      score: 100,
      evidenceText: `Added by coder: ${hit.code}`,
      sourceLocation: 'Manual coder entry',
      sourceSnippet: hit.longDesc,
      origin: 'coder_selected',
      specificityFlag: /\bunspecified\b/i.test(hit.longDesc),
      hasExcludes1: false,
      hasCodeFirst: false,
      hasUseAdditional: false,
    };
    setAddQuery('');
    setAddHits([]);
    void recheckCodes([...result.codes, nextRow], `Added ${hit.code} (${hit.shortDesc})`);
  };

  // Interactive PDGM reference profile inputs
  const [admissionSource, setAdmissionSource] = useState<'community' | 'institutional'>('community');
  const [episodeTiming, setEpisodeTiming] = useState<'early' | 'late'>('early');
  const [functionalLevel, setFunctionalLevel] = useState<'low' | 'medium' | 'high'>('medium');

  const playbookMatches = useMemo(() => {
    const activeText = result?.extracted_text || noteText;
    return matchNoteAgainstPlaybook(activeText, playbookRules);
  }, [result, noteText, playbookRules]);

  const fileRef = useRef<HTMLInputElement | null>(null);

  const copyText = async (id: string, text: string) => {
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
      const res = await authFetch('/api/pipeline/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          jurisdiction,
          service_date: serviceDate,
          patient_ref: patientRef,
          use_ai: useAi,
        }),
      });
      const json = (await res.json()) as PipelineResponse & { error?: string };
      if (!res.ok) throw new Error(json.error ?? 'Could not analyze clinical chart.');
      setResult(json);
      if (json.extracted_text) setNoteText(json.extracted_text);
      setOutputTab('codes');
      onLogAudit(
        `pipeline.${json.auditorStatus.toLowerCase()}`,
        `${json.sourceType.toUpperCase()} (${json.pageCount}p) → ${json.codes.length} FY2027 codes · PDGM ${json.pdgmAnalysis?.clinicalGroupShort ?? 'n/a'}`,
        json.jurisdiction,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pipeline failed.');
    } finally {
      setBusy(false);
    }
  };

  const recheckCodes = async (nextCodes: PipelineCodeRow[], logLabel: string) => {
    if (!result || result.jurisdiction !== 'US') return;
    setRechecking(true);
    setError('');
    try {
      const res = await authFetch('/api/pipeline/recheck', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          codes: nextCodes.map((c) => ({
            code: c.code,
            evidenceText: c.evidenceText,
            sourceLocation: c.sourceLocation,
            sourceSnippet: c.sourceSnippet,
            origin: c.origin,
          })),
          note_text: noteText,
          service_date: serviceDate,
          patient_ref: patientRef,
          excluded_for_safety: result.excludedForSafety,
          unmatched_conditions: result.unmatchedConditions,
          applied_guidelines: result.appliedGuidelines,
        }),
      });
      const json = (await res.json()) as PipelineResponse & { error?: string };
      if (!res.ok) throw new Error(json.error ?? 'Failed to re-audit edited code sequence.');
      setResult({ ...json, aiClinicalAnalysis: result.aiClinicalAnalysis });
      onLogAudit('pipeline.rechecked', logLabel, 'US');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Re-audit failed.');
    } finally {
      setRechecking(false);
    }
  };

  const moveCode = (index: number, delta: number) => {
    if (!result) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= result.codes.length) return;
    const copy = [...result.codes];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    void recheckCodes(copy, `Moved ${moved.code} to position ${nextIdx + 1}`);
  };

  const promotePrimary = (index: number) => {
    if (!result || index === 0) return;
    const copy = [...result.codes];
    const [picked] = copy.splice(index, 1);
    copy.unshift(picked);
    void recheckCodes(copy, `Set ${picked.code} as M1021 Primary`);
  };

  const removeCode = (index: number) => {
    if (!result) return;
    const removed = result.codes[index];
    const copy = result.codes.filter((_, idx) => idx !== index);
    void recheckCodes(copy, `Removed ${removed.code} from sequence`);
  };

  const applyQueryReplacement = (oldCode: string, newCode: string) => {
    if (!result) return;
    const copy = result.codes.map((row) =>
      row.code === oldCode
        ? { ...row, code: newCode, origin: 'coder_selected' as const }
        : row,
    );
    void recheckCodes(copy, `Replaced ${oldCode} → ${newCode} from clinician query`);
  };

  const applyPlaybookRule = (rule: PersonalRule, matchedPhrase: string) => {
    if (!result || result.jurisdiction !== 'US') return;
    const existing = new Set(result.codes.map((c) => c.code.toUpperCase()));
    const toAdd = [rule.primaryCode, ...rule.secondaryCodes]
      .map((c) => c.trim().toUpperCase())
      .filter((c) => c && !existing.has(c));
    if (toAdd.length === 0) return;
    const additions: PipelineCodeRow[] = toAdd.map((code, i) => ({
      sequence: result.codes.length + i + 1,
      oasisSlot: `M1023-${result.codes.length + i}`,
      code,
      title: rule.note || 'Added from personal playbook',
      billable: true,
      parentCode: null,
      matchMethod: 'personal_playbook',
      score: 100,
      evidenceText: matchedPhrase,
      sourceLocation: 'My Playbook',
      sourceSnippet: matchedPhrase,
      origin: 'coder_selected',
      specificityFlag: false,
      hasExcludes1: false,
      hasCodeFirst: false,
      hasUseAdditional: false,
    }));
    void recheckCodes([...result.codes, ...additions], `Applied My Playbook rule: ${toAdd.join(', ')}`);
  };

  const saveRowToPlaybook = (row: PipelineCodeRow) => {
    const res = saveRuleToPlaybook({
      trigger: row.evidenceText || row.title,
      primaryCode: row.code,
      system: result?.jurisdiction === 'IN' ? 'ICD-11 MMS' : 'ICD-10-CM',
      category: 'General',
      note: row.title,
    });
    if (res.saved) {
      setPlaybookRules(loadPlaybookRules());
      setSavedCodeToast(`Saved ${row.code} to My Playbook`);
    } else if (res.duplicate) {
      setSavedCodeToast(`${row.code} is already in My Playbook`);
    } else {
      setSavedCodeToast('Could not save rule locally');
    }
    window.setTimeout(() => setSavedCodeToast(null), 2200);
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setUploadedFileName(file.name);
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    if (isSupportedImageFile(file)) {
      setBusy(true);
      try {
        const text = await extractTextFromImageFile(file, (label, percent) => {
          setOcrStatus({ label, percent });
        });
        setNoteText(text);
        onLogAudit('ocr.extracted', `${file.name} (${text.length} chars via local browser OCR)`, jurisdiction);
        await runPipeline({ note_text: text });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'OCR failed on that image.');
      } finally {
        setOcrStatus(null);
        setBusy(false);
      }
    } else if (isPdf) {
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

  const handleSignOffAndSave = () => {
    if (
      !result ||
      result.auditorStatus !== 'PASS' ||
      (result.clinicianQueries?.length ?? 0) > 0 ||
      result.unmatchedConditions.length > 0 ||
      result.pdgmAnalysis?.m1021Acceptable === false ||
      result.auditorChecks.some((check) => check.status !== 'pass')
    ) return;
    const next = saveReviewSnapshot({ patientRef, serviceDate, result });
    setSavedReviews(next);
    setSignedToast(true);
    onLogAudit(
      'review.signed_off',
      `${patientRef} · ${result.codes.length} code(s) · ${result.auditorStatus}`,
      result.jurisdiction,
    );
    window.setTimeout(() => setSignedToast(false), 2000);
  };

  const downloadShiftCsv = () => {
    if (savedReviews.length === 0) return;
    const blob = new Blob([buildShiftCsv(savedReviews)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `homecare-shift-reviews-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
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
    const header = [
      'Sequence',
      'OASIS_Slot',
      'ICD10CM_FY2027',
      'Billable',
      'Description',
      'Origin',
      'PDGM_Group',
      'Source_Location',
      'Evidence',
    ];
    const rows = result.codes.map((r) => [
      r.sequence,
      `"${r.oasisSlot}"`,
      r.code,
      r.billable ? 'Yes' : 'No',
      `"${r.title.replace(/"/g, '""')}"`,
      r.origin,
      `"${result.pdgmAnalysis?.clinicalGroup ?? ''}"`,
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

  const buildOasisSummaryText = () => {
    if (!result) return '';
    const lines = [
      `Case: ${patientRef} | Service Date: ${serviceDate} | Auditor: ${result.auditorStatus}`,
      `PDGM Clinical Group (Ref): ${result.pdgmAnalysis?.clinicalGroup ?? 'N/A'} | Comorbidity: ${result.pdgmAnalysis?.comorbidityAdjustment ?? 'None'}`,
      `E/M Estimate: ${result.emEstimate ? `${result.emEstimate.code} (${result.emEstimate.mdm_level} MDM)` : 'N/A'}`,
      '',
      'ICD-10-CM FY2027 Sequence:',
      ...result.codes.map((c) => `  ${c.oasisSlot}: ${c.code} — ${c.title}`),
    ];
    if ((result.clinicianQueries?.length ?? 0) > 0) {
      lines.push('', `Open Clinician Queries (${result.clinicianQueries!.length}):`);
      result.clinicianQueries!.forEach((q, idx) => lines.push(`  ${idx + 1}. [${q.code}] ${q.prompt}`));
    }
    return lines.join('\n');
  };

  const hippsPreview = (() => {
    const pos1 = admissionSource === 'community' ? (episodeTiming === 'early' ? '1' : '2') : episodeTiming === 'early' ? '3' : '4';
    const funcDigit = functionalLevel === 'low' ? 'A' : functionalLevel === 'medium' ? 'B' : 'C';
    const comorbDigit =
      result?.pdgmAnalysis?.comorbidityAdjustment === 'High'
        ? '3'
        : result?.pdgmAnalysis?.comorbidityAdjustment === 'Low'
          ? '2'
          : '1';
    return `${pos1} · ${result?.pdgmAnalysis?.clinicalGroupShort ?? 'Group'} · ${funcDigit} · ${comorbDigit}`;
  })();

  return (
    <div className="space-y-6 hc-fade-up">
      <div className="hc-hero-band rounded-2xl p-6 text-white flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            Auto-Code &amp; Client Auditor
          </h1>
          <p className="mt-1.5 text-sm text-sky-50/90 max-w-2xl">
            Upload a PDF or paste a clinical note to generate sequenced FY2027 codes, inspect inline evidence, review Home Health PDGM grouping, resolve queries live, and export FHIR R4 bundles.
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
              className="rounded-lg border border-white/25 bg-white/15 px-2.5 py-1.5 font-mono text-xs text-white hover:bg-white/25 backdrop-blur-sm whitespace-nowrap cursor-pointer transition-colors"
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
              accept=".pdf,.txt,.md,.png,.jpg,.jpeg,.webp,.bmp,application/pdf,text/plain,image/png,image/jpeg,image/webp,image/bmp"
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
              Upload PDF / TXT / Image
            </button>
            {import.meta.env.VITE_STATIC_MODE !== 'true' && (
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={useAi} onChange={(event) => setUseAi(event.target.checked)} />
                Send this note to Gemini (only with approved, synthetic/de-identified data)
              </label>
            )}
            <button
              type="button"
              onClick={() => void runPipeline({ note_text: noteText })}
              disabled={busy || !noteText.trim()}
              className="hc-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {busy ? (ocrStatus ? 'Reading OCR…' : 'Analyzing…') : 'Analyze, Code & Audit'}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {ocrStatus && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-sky-900">
              <span>{ocrStatus.label} (runs locally in your browser)</span>
              <span className="font-mono tabular-nums">{ocrStatus.percent}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-sky-200/70">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-600 to-sky-600 transition-all duration-150"
                style={{ width: `${ocrStatus.percent}%` }}
              />
            </div>
          </div>
        )}

        {uploadedFileName && (
          <p className="text-xs text-slate-500">
            Loaded file: <span className="font-mono text-slate-800">{uploadedFileName}</span>
            {result?.sourceType === 'pdf' ? ` · ${result.pageCount} page(s) extracted` : ''}
          </p>
        )}

        <textarea
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          rows={7}
          placeholder="Paste a clinical progress note, discharge summary, or referral here — or click Upload PDF / TXT / Image (local OCR) above…"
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
                  {rechecking && (
                    <span className="ml-2 text-xs font-normal text-slate-600">· Re-checking…</span>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-slate-700">
                  {result.auditorSummary}
                  {result.pdgmAnalysis ? ` · PDGM: ${result.pdgmAnalysis.clinicalGroupShort} (${result.pdgmAnalysis.comorbidityAdjustment} comorbidity)` : ''}
                </p>
              </div>
            </div>

            {result.codes.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleSignOffAndSave}
                  disabled={result.auditorStatus !== 'PASS' || (result.clinicianQueries?.length ?? 0) > 0 || result.unmatchedConditions.length > 0 || result.pdgmAnalysis?.m1021Acceptable === false || result.auditorChecks.some((check) => check.status !== 'pass')}
                  title="Sign-off is available only when all audit checks pass and no coding queries or unmatched diagnoses remain."
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-100 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {signedToast ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <ClipboardCheck className="h-3.5 w-3.5" />}
                  {signedToast ? 'Saved to History' : 'Sign Off & Save'}
                </button>
                <button
                  type="button"
                  onClick={() => void copyText('oasis-summary', buildOasisSummaryText())}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                >
                  {copiedId === 'oasis-summary' ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === 'oasis-summary' ? 'Copied' : 'Copy Summary'}
                </button>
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

          {/* AI Clinical Evidence — model findings are separate from deterministic code decisions. */}
          {result.aiClinicalAnalysis && (
            <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">AI Clinical Evidence</h2>
                  <p className="text-[11px] text-slate-500">Provider: {result.aiClinicalAnalysis.provider} · Model: {result.aiClinicalAnalysis.model}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  result.aiClinicalAnalysis.status === 'completed'
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'bg-amber-50 text-amber-800'
                }`}>
                  {result.aiClinicalAnalysis.status === 'completed'
                    ? 'AI analysis completed'
                    : result.aiClinicalAnalysis.status === 'unconfigured'
                      ? 'AI not configured — local fallback'
                      : result.aiClinicalAnalysis.status === 'unavailable'
                        ? 'AI unavailable — local fallback'
                        : 'AI response invalid — local fallback'}
                </span>
              </div>
              {result.aiClinicalAnalysis.status === 'completed' && result.aiClinicalAnalysis.findings.length > 0 ? (
                <div className="space-y-2">
                  {result.aiClinicalAnalysis.findings.map((finding, index) => (
                    <article key={`${index}-${finding.normalized_concept}`} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900">{finding.normalized_concept}</span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-slate-600">{finding.status}</span>
                      </div>
                      <p className="text-[11px] text-slate-600">Source concept: {finding.concept}</p>
                      {finding.evidence.map((evidence, evidenceIndex) => (
                        <blockquote key={evidenceIndex} className="border-l-2 border-teal-500 pl-2 text-xs text-slate-700">
                          “{evidence.exact_text}”
                          <span className="block text-[10px] text-slate-500">Model-reported location: {evidence.page_or_line || 'Not supplied'}</span>
                        </blockquote>
                      ))}
                      {Object.keys(finding.attributes || {}).length > 0 && (
                        <p className="text-[10px] text-slate-500">Attributes: {Object.entries(finding.attributes).map(([key, value]) => `${key}: ${value}`).join(' · ')}</p>
                      )}
                      {finding.coding_questions.length > 0 && (
                        <ul className="list-disc pl-4 text-[11px] text-amber-800">{finding.coding_questions.map((question, qIndex) => <li key={qIndex}>{question}</li>)}</ul>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-600">
                  {result.aiClinicalAnalysis.status === 'completed'
                    ? 'AI returned no validated evidence findings.'
                    : 'AI findings are unavailable. The deterministic local extraction and coding workflow remains separate; results must not be labelled AI-generated.'}
                </p>
              )}
              {result.aiClinicalAnalysis.limitations.map((limitation, index) => (
                <p key={index} className="text-[10px] leading-relaxed text-slate-500">• {limitation}</p>
              ))}
            </section>
          )}

          {/* Output Tabs */}
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {(
              [
                ['codes', `Diagnoses (${result.codes.length})`],
                ['evidence', 'Evidence Map'],
                ['pdgm', 'PDGM & OASIS'],
                ['auditor', `Auditor (${result.auditorChecks.length})`],
                ['queries', `Queries (${result.clinicianQueries?.length ?? 0})`],
                ['emr', 'E/M & FHIR'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setOutputTab(id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-all ${
                  outputTab === id
                    ? 'bg-gradient-to-r from-teal-600 to-sky-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Tab 1: Sequenced Diagnoses (Interactive M1021 / M1023 Editing) */}
          {outputTab === 'codes' && (
            <div className="space-y-4">
              {savedCodeToast && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                  {savedCodeToast}
                </p>
              )}

              {playbookMatches.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <BookmarkCheck className="h-4 w-4 text-amber-700" />
                      <h3 className="text-xs font-semibold text-slate-900">
                        My Playbook Matches ({playbookMatches.length})
                      </h3>
                    </div>
                    <span className="text-[11px] text-slate-600">Matched locally in browser</span>
                  </div>
                  <div className="space-y-2">
                    {playbookMatches.map((m) => {
                      const codeList = [m.rule.primaryCode, ...m.rule.secondaryCodes];
                      const existingSet = new Set(result.codes.map((c) => c.code.toUpperCase()));
                      const hasMissing =
                        result.jurisdiction === 'US' &&
                        m.rule.system === 'ICD-10-CM' &&
                        codeList.some((c) => !existingSet.has(c.toUpperCase()));
                      return (
                        <div
                          key={m.rule.id}
                          className="flex flex-col gap-2 rounded-lg border border-amber-200/80 bg-white px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-teal-900 tabular-nums">
                                {codeList.join(', ')}
                              </span>
                              <span className="text-[11px] text-slate-500">({m.rule.system})</span>
                              {m.cautions.length > 0 && (
                                <span className="text-[11px] font-medium text-amber-800">
                                  Review: {m.cautions.join(', ')}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-600">
                              Matched &ldquo;{m.matchedPhrase}&rdquo;{m.rule.note ? ` · ${m.rule.note}` : ''}
                            </p>
                          </div>
                          {result.jurisdiction === 'US' && m.rule.system === 'ICD-10-CM' && (
                            <button
                              type="button"
                              disabled={!hasMissing || rechecking}
                              onClick={() => applyPlaybookRule(m.rule, m.matchedPhrase)}
                              className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              {hasMissing ? 'Apply to Code Set' : 'Already Applied'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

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
                          <th className="px-4 py-2.5 whitespace-nowrap text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.codes.map((row, idx) => (
                          <tr key={`${row.sequence}-${row.code}`} className="align-top">
                            <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                              {row.oasisSlot}
                            </td>
                            <td className="px-4 py-3 font-mono text-sm font-semibold tabular-nums text-teal-800 whitespace-nowrap">
                              {row.code}
                              <span
                                className={`block text-[11px] font-sans font-normal ${
                                  row.billable ? 'text-emerald-700' : 'text-red-700'
                                }`}
                              >
                                {row.billable ? 'Billable' : 'Header'}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-900 space-y-1">
                              <p className="font-medium leading-relaxed">
                                {row.title}
                                {row.specificityFlag && row.code !== 'I12.9' && row.code !== 'I13.0' && (
                                  <span className="ml-2 font-normal text-amber-700">
                                    · Specificity review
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
                                  ? 'Status / Med Z-code'
                                  : row.origin === 'coder_selected'
                                    ? 'Coder edited'
                                    : 'Chart extraction'}
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {idx > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => promotePrimary(idx)}
                                    disabled={rechecking}
                                    title="Set as M1021 Primary"
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                                  >
                                    M1021
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => moveCode(idx, -1)}
                                  disabled={idx === 0 || rechecking}
                                  title="Move up"
                                  aria-label={`Move ${row.code} up`}
                                  className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowUp className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveCode(idx, 1)}
                                  disabled={idx === result.codes.length - 1 || rechecking}
                                  title="Move down"
                                  aria-label={`Move ${row.code} down`}
                                  className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowDown className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => saveRowToPlaybook(row)}
                                  title="Save to My Playbook"
                                  aria-label={`Save ${row.code} to My Playbook`}
                                  className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:text-amber-700 hover:border-amber-200 cursor-pointer"
                                >
                                  <BookmarkPlus className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeCode(idx)}
                                  disabled={rechecking}
                                  title="Remove code"
                                  aria-label={`Remove ${row.code}`}
                                  className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:text-red-700 hover:border-red-200 disabled:opacity-30 cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {result.jurisdiction === 'US' && (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Add Official FY2027 Code to Sequence
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Re-runs M1021, Excludes1, PDGM &amp; OASIS live
                    </span>
                  </div>
                  <label className="relative block">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={addQuery}
                      onChange={(e) => setAddQuery(e.target.value)}
                      placeholder="Search billable FY2027 code or diagnosis (e.g. Z79.4, atrial fibrillation, hypoxia)…"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50/60 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>
                  {addSearching && (
                    <p className="text-[11px] text-slate-500">Searching FY2027 index…</p>
                  )}
                  {!addSearching && addHits.length > 0 && (
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                      {addHits.map((hit) => {
                        const already = result.codes.some(
                          (c) => c.code.toUpperCase() === hit.code.toUpperCase(),
                        );
                        return (
                          <div
                            key={hit.rawCode}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-slate-50"
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-semibold tabular-nums text-teal-800 mr-2">
                                {hit.code}
                              </span>
                              <span className="text-slate-700">{hit.longDesc}</span>
                            </div>
                            <button
                              type="button"
                              disabled={already || rechecking}
                              onClick={() => addOfficialCode(hit)}
                              className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              <Plus className="h-3 w-3" />
                              {already ? 'Added' : 'Add'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {result.excludedForSafety.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Excluded for Safety ({result.excludedForSafety.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Negated, historical, or uncertain (Section IV.H) phrases detected in the chart and withheld from auto-coding:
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
                            {u.suggestions.map((s) => `${s.code} (${s.title})`).join(' · ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Inline Evidence Map */}
          {outputTab === 'evidence' && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Annotated Chart Evidence Map</h3>
                  <p className="text-xs text-slate-500">
                    Hover any highlighted phrase to verify how it mapped to a code, safety exclusion, or Z-code rule.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded bg-emerald-200" />
                    Active coded dx
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded bg-teal-200" />
                    Status / Med Z-code
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded bg-red-200" />
                    Excluded (Negated / IV.H)
                  </span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 font-mono text-xs leading-7 text-slate-800 whitespace-pre-wrap">
                {buildHighlightedNote(noteText, result)}
              </div>
            </div>
          )}

          {/* Tab 3: Home Health PDGM & OASIS-E2 */}
          {outputTab === 'pdgm' && result.pdgmAnalysis && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="hc-kpi hc-kpi-sky p-4 space-y-1">
                  <p className="text-xs font-medium text-sky-700">PDGM Clinical Grouping</p>
                  <p className="text-base font-semibold text-slate-900">
                    {result.pdgmAnalysis.clinicalGroupShort}
                  </p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {result.pdgmAnalysis.groupRationale}
                  </p>
                </div>

                <div className="hc-kpi hc-kpi-violet p-4 space-y-1">
                  <p className="text-xs font-medium text-violet-700">Comorbidity Adjustment Tier</p>
                  <p className="text-base font-semibold text-slate-900">
                    {result.pdgmAnalysis.comorbidityAdjustment}
                  </p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {result.pdgmAnalysis.comorbidityPairs.length} interaction pair(s) identified across M1021/M1023.
                  </p>
                </div>

                <div className="hc-kpi hc-kpi-emerald p-4 space-y-1">
                  <p className="text-xs font-medium text-emerald-700">OASIS-E2 Readiness Signals</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-slate-900">
                    {result.pdgmAnalysis.readinessFoundCount} / {result.pdgmAnalysis.readinessTotalCount}
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {result.pdgmAnalysis.m1021Acceptable
                      ? `M1021 (${result.pdgmAnalysis.primaryCode}) acceptable primary`
                      : result.pdgmAnalysis.m1021Issue}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
                <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Detected Comorbidity Interaction Pairs
                    </h3>
                    <p className="text-xs text-slate-500">
                      High-impact secondary diagnosis pairings commonly audited under Home Health PDGM
                    </p>
                  </div>
                  {result.pdgmAnalysis.comorbidityPairs.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">
                      No multi-condition comorbidity interaction pairs detected in the current sequence.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {result.pdgmAnalysis.comorbidityPairs.map((pair) => (
                        <li key={pair.id} className="py-3 space-y-1">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-xs font-semibold text-slate-900">{pair.label}</p>
                            <span
                              className={`text-[11px] font-semibold uppercase ${
                                pair.severity === 'high' ? 'text-teal-800' : 'text-slate-600'
                              }`}
                            >
                              {pair.severity}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-slate-700">{pair.codes.join(' + ')}</p>
                          <p className="text-xs text-slate-600">{pair.rationale}</p>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="border-t border-slate-100 pt-4 space-y-3">
                    <p className="text-xs font-semibold text-slate-900">
                      Interactive PDGM Case-Mix Profile (Reference Only)
                    </p>
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <label className="space-y-1">
                        <span className="text-slate-500">Admission</span>
                        <select
                          value={admissionSource}
                          onChange={(e) => setAdmissionSource(e.target.value as 'community' | 'institutional')}
                          className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900"
                        >
                          <option value="community">Community</option>
                          <option value="institutional">Institutional</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-slate-500">Timing</span>
                        <select
                          value={episodeTiming}
                          onChange={(e) => setEpisodeTiming(e.target.value as 'early' | 'late')}
                          className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900"
                        >
                          <option value="early">Early (1st 30d)</option>
                          <option value="late">Late (30d+)</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-slate-500">Functional</span>
                        <select
                          value={functionalLevel}
                          onChange={(e) => setFunctionalLevel(e.target.value as 'low' | 'medium' | 'high')}
                          className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900"
                        >
                          <option value="low">Low</option>
                          <option value="medium">Medium</option>
                          <option value="high">High</option>
                        </select>
                      </label>
                    </div>
                    <p className="font-mono text-xs text-teal-900 bg-slate-50 rounded-lg px-3 py-2">
                      Structure: {hippsPreview}
                    </p>
                  </div>
                </div>

                <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                  <div className="px-5 py-4">
                    <h3 className="text-sm font-semibold text-slate-900">
                      OASIS-E2 Documentation Readiness
                    </h3>
                    <p className="text-xs text-slate-500">
                      Medicare Home Health coverage &amp; chart-defensibility cues checked in the note
                    </p>
                  </div>
                  {result.pdgmAnalysis.oasisReadiness.map((item) => (
                    <div key={item.id} className="px-5 py-3 flex items-start justify-between gap-4">
                      <div>
                        <p className="text-xs font-medium text-slate-900">{item.label}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{item.detail}</p>
                      </div>
                      <span
                        className={`shrink-0 text-[11px] font-semibold uppercase ${
                          item.found ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {item.found ? 'Present' : 'Missing'}
                      </span>
                    </div>
                  ))}
                  <p className="px-5 py-3 text-[11px] text-slate-500 leading-relaxed bg-slate-50/70">
                    {result.pdgmAnalysis.disclaimer}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Tab 4: Client Auditor Checklist */}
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

          {/* Tab 5: Compliant Non-Leading Clinician Queries (with one-click resolution) */}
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
                  <div key={q.id} className="px-5 py-4 space-y-3">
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
                        onClick={() => void copyText(q.id, q.prompt)}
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
                      <div className="flex flex-wrap items-center gap-2">
                        {q.options.map((o) => (
                          <button
                            key={o.code}
                            type="button"
                            disabled={rechecking}
                            onClick={() => applyQueryReplacement(q.code, o.code)}
                            title={o.label}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50/70 px-2.5 py-1.5 text-[11px] font-medium text-teal-900 hover:bg-teal-100/80 disabled:opacity-50 cursor-pointer"
                          >
                            Apply <span className="font-mono font-semibold">{o.code}</span>
                          </button>
                        ))}
                        <span className="text-[11px] text-slate-500">
                          Click only after clinician confirms in addendum
                        </span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 6: E/M & FHIR R4 */}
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
                        <p className="mt-0.5 text-[10px] text-slate-400">Typical time range (not recorded visit time)</p>
                        <p className="font-mono tabular-nums">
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
                  <p className="text-xs text-slate-500">No office/outpatient E/M estimate is produced for home-health or residence encounters, or when the documentation is insufficient.</p>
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

      {savedReviews.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-semibold text-slate-900">
                Signed-Off Shift History ({savedReviews.length})
              </h2>
              <span className="text-[11px] text-slate-500">Saved locally in browser</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={downloadShiftCsv}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Download className="h-3 w-3" />
                Export Shift CSV
              </button>
              <button
                type="button"
                onClick={() => {
                  clearSavedReviews();
                  setSavedReviews([]);
                }}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-red-700 hover:border-red-200 cursor-pointer whitespace-nowrap"
              >
                Clear
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 text-[11px] font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-2 whitespace-nowrap">Signed (UTC)</th>
                  <th className="px-4 py-2 whitespace-nowrap">Ref</th>
                  <th className="px-4 py-2 whitespace-nowrap">Status</th>
                  <th className="px-4 py-2">Codes</th>
                  <th className="px-4 py-2 whitespace-nowrap">PDGM / OASIS</th>
                  <th className="px-4 py-2 text-right whitespace-nowrap">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {savedReviews.map((rev) => (
                  <tr key={rev.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {rev.signedAt}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className="font-mono font-medium text-slate-900">{rev.patientRef}</span>
                      <span className="ml-1.5 text-slate-400">{rev.jurisdiction}</span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap font-medium">
                      <span
                        className={
                          rev.auditorStatus === 'PASS'
                            ? 'text-emerald-700'
                            : rev.auditorStatus === 'PASS_WITH_REVIEW'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {rev.auditorStatus}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-800">
                      {rev.codes.join(', ') || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {rev.pdgmGroup ? `${rev.pdgmGroup} · ${rev.oasisReady ?? '—'}` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSavedReviews(deleteSavedReview(rev.id))}
                        aria-label={`Delete review ${rev.patientRef}`}
                        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
