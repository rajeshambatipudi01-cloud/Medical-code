import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  BookmarkPlus,
  Sparkles,
  Upload,
  AlertTriangle,
  ShieldCheck,
  Search,
  X,
  Plus,
} from 'lucide-react';
import type {
  AiClinicalAnalysis,
  AppMeta,
  CodedDiagnosis,
  CodingResponse,
  ManualCodeValidationResult,
  PlaybookEntry,
  SignedReview,
} from '../types.ts';
import { SAMPLE_NOTES } from '../lib/sampleNotes.ts';
import { extractTextFromFile } from '../lib/fileExtract.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';
import { authFetch } from '../lib/authFetch.ts';
import { Icd11CodingToolView } from './Icd11CodingToolView.tsx';

interface AutoCoderViewProps {
  meta: AppMeta | null;
  onSignOff: (review: SignedReview) => void;
  onAddPlaybook: (entry: PlaybookEntry) => void;
  onJumpToExplorer: (query: string) => void;
  onOpenIcd11?: () => void;
}

type ResultTab = 'diagnoses' | 'queries' | 'rules' | 'excluded' | 'ai';

const METHOD_LABELS: Record<CodedDiagnosis['method'], string> = {
  clinical_rule: 'Specific clinical rule',
  combination_rule: 'ICD-10-CM combination',
  guideline_default: 'Guideline default',
  medication_rule: 'Medication / therapy Z-code',
};

export function AutoCoderView({
  meta,
  onSignOff,
  onAddPlaybook,
  onJumpToExplorer,
  onOpenIcd11,
}: AutoCoderViewProps) {
  const [noteText, setNoteText] = useState(SAMPLE_NOTES[0].text);
  const [patientRef, setPatientRef] = useState(SAMPLE_NOTES[0].patientRef);
  const [jurisdiction, setJurisdiction] = useState<'US' | 'IN'>('US');
  const [serviceDate, setServiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [sourceType, setSourceType] = useState<'text' | 'pdf' | 'ocr'>('text');
  const [pageCount, setPageCount] = useState(1);

  const [result, setResult] = useState<CodingResponse | null>(null);
  const [aiResult, setAiResult] = useState<AiClinicalAnalysis | null>(null);
  const [loadingCode, setLoadingCode] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ label: string; percent: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ResultTab>('diagnoses');
  const [expandedCode, setExpandedCode] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [signedBanner, setSignedBanner] = useState<string | null>(null);
  const [extraCodeInput, setExtraCodeInput] = useState('');
  const [extraCodes, setExtraCodes] = useState<string[]>([]);
  const [manualValidation, setManualValidation] = useState<ManualCodeValidationResult | null>(null);
  const [validatingCodes, setValidatingCodes] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const runCoding = async (overrideText?: string, overrideSource?: 'text' | 'pdf' | 'ocr', overridePages?: number) => {
    const textToCode = overrideText ?? noteText;
    if (!textToCode.trim()) {
      setError('Enter or upload a clinical note before running coding.');
      return;
    }
    setError(null);
    setSignedBanner(null);
    setLoadingCode(true);
    try {
      const resp = await authFetch('/api/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteText: textToCode,
          jurisdiction,
          serviceDate,
          patientRef: patientRef.trim() || 'SYN-CHART',
          sourceType: overrideSource ?? sourceType,
          pageCount: overridePages ?? pageCount,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data?.error ?? 'Unable to process clinical note.');
        return;
      }
      setResult(data as CodingResponse);
      setAiResult(null);
      setExtraCodes([]);
      setManualValidation(null);
      setValidationError(null);
      setExpandedCode((data as CodingResponse).codes[0]?.code ?? null);
      setActiveTab('diagnoses');
    } catch {
      setError('Network error while connecting to the coding server.');
    } finally {
      setLoadingCode(false);
    }
  };

  const runManualValidation = async (overrideExtra?: string[]) => {
    if (!result) return;
    const extras = overrideExtra ?? extraCodes;
    const combined = [...result.codes.map((c) => c.code), ...extras];
    if (combined.length === 0) {
      setManualValidation(null);
      return;
    }
    setValidatingCodes(true);
    setValidationError(null);
    try {
      const resp = await authFetch('/api/validate-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codes: combined }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setValidationError(data?.error ?? 'Unable to validate code set.');
        return;
      }
      setManualValidation(data as ManualCodeValidationResult);
    } catch {
      setValidationError('Network error while validating code set.');
    } finally {
      setValidatingCodes(false);
    }
  };

  const handleAddExtraCodes = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = extraCodeInput
      .split(/[\s,;]+/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    if (parsed.length === 0) return;
    const next = [...new Set([...extraCodes, ...parsed])];
    setExtraCodes(next);
    setExtraCodeInput('');
    void runManualValidation(next);
  };

  const handleRemoveExtraCode = (code: string) => {
    const next = extraCodes.filter((c) => c !== code);
    setExtraCodes(next);
    if (next.length === 0) {
      setManualValidation(null);
      setValidationError(null);
    } else {
      void runManualValidation(next);
    }
  };

  const runAiVerification = async () => {
    if (!noteText.trim()) {
      setError('Enter clinical note text before running AI evidence verification.');
      return;
    }
    setError(null);
    setLoadingAi(true);
    setActiveTab('ai');
    try {
      const localDescriptions = (result?.codes ?? []).map((c) => `${c.code} ${c.description}`);
      const resp = await authFetch('/api/ai/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteText, localDescriptions }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data?.error ?? 'AI verification failed.');
        return;
      }
      setAiResult(data as AiClinicalAnalysis);
    } catch {
      setError('Network error while running AI evidence verification.');
    } finally {
      setLoadingAi(false);
    }
  };

  const handleFileSelected = async (file: File) => {
    setError(null);
    try {
      setUploadProgress({ label: 'Preparing file', percent: 5 });
      const extracted = await extractTextFromFile(file, (label, percent) => {
        setUploadProgress({ label, percent });
      });
      setNoteText(extracted.text);
      setSourceType(extracted.sourceType);
      setPageCount(extracted.pageCount);
      setPatientRef(file.name.replace(/\.[^.]+$/, '').slice(0, 32).toUpperCase());
      setUploadProgress(null);
      await runCoding(extracted.text, extracted.sourceType, extracted.pageCount);
    } catch (err) {
      setUploadProgress(null);
      setError(err instanceof Error ? err.message : 'Unable to read uploaded file.');
    }
  };

  const handleExportCsv = () => {
    if (!result || result.codes.length === 0) return;
    const headers = ['Patient Ref', 'Service Date', 'Role', 'Code', 'Short Description', 'PDGM Group', 'Method', 'Confidence', 'Source Quote'];
    const rows = result.codes.map((c) =>
      [
        patientRef,
        result.serviceDate,
        c.role,
        c.code,
        c.shortDescription,
        c.pdgmGroup,
        METHOD_LABELS[c.method],
        `${c.confidence}%`,
        c.verbatimQuote,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    downloadTextFile(`${patientRef || 'chart'}-fy2027-codes.csv`, [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const handleExportFhir = () => {
    if (!result) return;
    downloadTextFile(`${patientRef || 'chart'}-fhir-r4.json`, JSON.stringify(result.fhirBundle, null, 2), 'application/json');
  };

  const handleSignOff = () => {
    if (!result) return;
    const review: SignedReview = {
      id: `rev-${Date.now()}`,
      patientRef: patientRef.trim() || 'SYN-CHART',
      serviceDate: result.serviceDate,
      jurisdiction: result.jurisdiction,
      primaryCode: result.pdgmAnalysis.primaryCode,
      clinicalGroup: result.pdgmAnalysis.clinicalGroup,
      codeCount: result.codes.length,
      queryCount: result.clinicianQueries.length,
      codes: result.codes,
      signedAt: new Date().toISOString(),
      noteExcerpt: noteText.trim().slice(0, 180),
    };
    onSignOff(review);
    setSignedBanner(`Saved ${review.patientRef} to Shift History (${review.codeCount} codes).`);
  };

  const uncoveredAiCount = useMemo(() => {
    if (!aiResult) return 0;
    return aiResult.findings.filter((f) => f.status === 'active' && f.coveredByLocal === false).length;
  }, [aiResult]);

  return (
    <div className="space-y-5">
      {/* Compact Workspace Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Clinical Note Auto-Coder</h1>
          {jurisdiction === 'US' ? (
            <p className="mt-1 text-sm text-ink-muted">
              US: CDC {meta?.release ?? 'FY2027'} ICD-10-CM
              <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
              {(meta?.billableRecords ?? 74879).toLocaleString()} billable codes
              <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
              Synthetic charts only
            </p>
          ) : (
            <p className="mt-1 text-sm text-ink-muted">
              India: WHO ICD-11 MMS
              <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
              Separate from US ICD-10-CM
              <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
              National profile validation required
            </p>
          )}
        </div>

        {/* Interactive Jurisdiction Segmented Control */}
        <div className="flex items-center gap-1 rounded-lg bg-surface-muted p-1 border border-line" role="group" aria-label="Coding system jurisdiction">
          <button
            type="button"
            onClick={() => {
              setJurisdiction('US');
              setError(null);
              if (result?.jurisdiction === 'IN') setResult(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              jurisdiction === 'US'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            US · ICD-10-CM {meta?.release ?? 'FY2027'}
          </button>
          <button
            type="button"
            onClick={() => {
              setJurisdiction('IN');
              setError(null);
              setSignedBanner(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              jurisdiction === 'IN'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            India · WHO ICD-11 MMS
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-sm text-red-800 dark:text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {signedBanner && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{signedBanner}</span>
        </div>
      )}

      {/* Split Workbench */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left Pane: Input & Evidence Source */}
        <section className="xl:col-span-5 rounded-xl border border-line bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
            <span className="text-sm font-semibold text-ink">Source Documentation</span>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md,.pdf,image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFileSelected(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload PDF / Image
              </button>
            </div>
          </div>

          <div className="p-4 space-y-4">
            {/* Quick metadata inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs font-medium text-ink-muted">Synthetic Chart ID</span>
                <input
                  type="text"
                  value={patientRef}
                  onChange={(e) => setPatientRef(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent"
                  placeholder="SYN-1042"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-ink-muted">Service Date</span>
                <input
                  type="date"
                  value={serviceDate}
                  onChange={(e) => setServiceDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink tabular-nums focus:border-accent"
                />
              </label>
            </div>

            {/* Sample loader */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ink-muted mr-1">Samples:</span>
              {SAMPLE_NOTES.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => {
                    setNoteText(sample.text);
                    setPatientRef(sample.patientRef);
                    setSourceType('text');
                    setPageCount(1);
                    setSignedBanner(null);
                  }}
                  className="rounded-md px-2 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {sample.label}
                </button>
              ))}
            </div>

            {uploadProgress && (
              <div className="space-y-1.5 rounded-lg border border-line bg-canvas p-3">
                <div className="flex items-center justify-between text-xs text-ink-secondary">
                  <span>{uploadProgress.label}</span>
                  <span className="font-mono tabular-nums">{uploadProgress.percent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    className="h-full bg-accent transition-[width] duration-150"
                    style={{ width: `${uploadProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            <label className="block">
              <span className="sr-only">Clinical note text</span>
              <textarea
                value={noteText}
                onChange={(e) => {
                  setNoteText(e.target.value);
                  setSourceType('text');
                }}
                rows={16}
                placeholder="Paste synthetic home-health assessment, medication list, wound notes, or plan of care..."
                className="w-full resize-y rounded-lg border border-line bg-canvas p-3.5 font-mono text-[13px] leading-relaxed text-ink placeholder:text-ink-muted focus:border-accent"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-xs text-ink-muted tabular-nums">
                {noteText.trim() ? `${noteText.trim().split(/\s+/).length} words` : 'Empty note'}
                <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                {sourceType.toUpperCase()} · {pageCount} pg
              </span>
              <div className="flex items-center gap-2">
                {jurisdiction === 'US' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void runAiVerification()}
                      disabled={loadingAi || !noteText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {loadingAi ? 'Verifying...' : 'Verify with AI'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void runCoding()}
                      disabled={loadingCode || !noteText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      {loadingCode ? 'Analyzing...' : 'Generate Codes'}
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-ink-muted">
                    US FY2027 rules paused · Search WHO ICD-11 MMS on the right
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Right Pane: Separate US ICD-10-CM FY2027 vs India WHO ICD-11 MMS */}
        <section className="xl:col-span-7 space-y-4">
          {jurisdiction === 'IN' ? (
            <Icd11CodingToolView
              embedded
              onAddPlaybook={onAddPlaybook}
              onExpandFull={onOpenIcd11}
            />
          ) : !result && !loadingCode && !loadingAi && !aiResult ? (
            <div className="rounded-xl border border-line bg-surface px-6 py-14 text-center">
              <FileText className="mx-auto h-8 w-8 text-ink-muted" />
              <h2 className="mt-3 text-base font-semibold text-ink">Ready to verify your note</h2>
              <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-muted">
                Choose a synthetic sample or upload a PDF/image on the left, then select <span className="font-medium text-ink">Generate Codes</span> to run deterministic FY2027 validation, PDGM sequencing, and query checks.
              </p>
              <button
                type="button"
                onClick={() => void runCoding()}
                className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Generate Codes for Current Note
              </button>
            </div>
          ) : loadingCode ? (
            <div className="rounded-xl border border-line bg-surface p-5 space-y-3">
              <div className="h-5 w-48 animate-pulse rounded bg-surface-muted" />
              <div className="h-12 w-full animate-pulse rounded bg-surface-muted" />
              <div className="h-12 w-full animate-pulse rounded bg-surface-muted" />
              <div className="h-12 w-full animate-pulse rounded bg-surface-muted" />
            </div>
          ) : (
            <>
              {/* PDGM & Audit Summary Row (flat hairline stats, zero nested cards) */}
              {result && (
                <div className="rounded-xl border border-line bg-surface">
                  <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-line">
                    <div className="p-4">
                      <p className="text-xs text-ink-muted">M1021 Primary</p>
                      <p className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                        {result.pdgmAnalysis.primaryCode ?? '—'}
                      </p>
                    </div>
                    <div className="p-4">
                      <p className="text-xs text-ink-muted">Verified Codes</p>
                      <p className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                        {result.codes.length}
                      </p>
                    </div>
                    <div className="p-4">
                      <p className="text-xs text-ink-muted">Open Queries</p>
                      <p className={`mt-1 font-mono text-lg font-semibold tabular-nums ${result.clinicianQueries.length > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                        {result.clinicianQueries.length}
                      </p>
                    </div>
                    <div className="p-4">
                      <p className="text-xs text-ink-muted">OASIS Readiness</p>
                      <p className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                        {result.oasisReadinessScore}%
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs">
                    <div className="text-ink-secondary">
                      <span className="font-medium text-ink">{result.pdgmAnalysis.clinicalGroup}</span>
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      <span>Comorbidity tier: {result.pdgmAnalysis.comorbidityTier}</span>
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      <span className={result.auditorStatus === 'ready' ? 'text-emerald-700 dark:text-emerald-400 font-medium' : result.auditorStatus === 'review_queries' ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-ink-muted'}>
                        {result.auditorStatus === 'ready'
                          ? 'Ready for sign-off'
                          : result.auditorStatus === 'review_queries'
                            ? 'Queries recommended'
                            : 'India isolation active'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={result.codes.length === 0}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        CSV
                      </button>
                      <button
                        type="button"
                        onClick={handleExportFhir}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        FHIR R4
                      </button>
                      <button
                        type="button"
                        onClick={handleSignOff}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-surface hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Sign Off Chart
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Results Tab Strip & Content */}
              <div className="rounded-xl border border-line bg-surface">
                <div className="flex items-center gap-1 overflow-x-auto border-b border-line px-3 py-2">
                  {[
                    { id: 'diagnoses' as ResultTab, label: `Diagnoses (${result?.codes.length ?? 0})` },
                    { id: 'queries' as ResultTab, label: `Queries (${result?.clinicianQueries.length ?? 0})` },
                    { id: 'rules' as ResultTab, label: `Tabular Rules (${result?.tabularValidationIssues?.length ?? 0})` },
                    { id: 'excluded' as ResultTab, label: `Excluded (${result?.excludedForSafety.length ?? 0})` },
                    {
                      id: 'ai' as ResultTab,
                      label: aiResult
                        ? `AI Evidence (${aiResult.findings.length}${uncoveredAiCount ? ` · ${uncoveredAiCount} review` : ''})`
                        : 'AI Evidence',
                    },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                        activeTab === tab.id
                          ? 'bg-accent-soft text-accent-ink'
                          : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Tab: Verified Diagnoses */}
                {activeTab === 'diagnoses' && result && (
                  <div className="divide-y divide-line">
                    {result.codes.length === 0 ? (
                      <div className="p-8 text-center text-sm text-ink-muted">
                        {result.auditorSummary}
                      </div>
                    ) : (
                      result.codes.map((c) => {
                        const isOpen = expandedCode === c.code;
                        return (
                          <div key={c.code} className="transition-colors hover:bg-surface-muted/40">
                            <div className="flex items-start gap-3 px-4 py-3.5">
                              <button
                                type="button"
                                onClick={() => setExpandedCode(isOpen ? null : c.code)}
                                aria-label={isOpen ? 'Collapse details' : 'Expand details'}
                                className="mt-1 rounded p-0.5 text-ink-muted hover:text-ink cursor-pointer"
                              >
                                {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              </button>

                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedCode(isOpen ? null : c.code)}
                                    className="font-mono text-sm font-semibold text-ink tabular-nums hover:text-accent cursor-pointer"
                                  >
                                    {c.code}
                                  </button>
                                  <span className="text-sm font-medium text-ink">{c.description}</span>
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-ink-muted">
                                  <span className={c.role === 'M1021 Primary' ? 'font-semibold text-accent-ink' : ''}>
                                    {c.role}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{METHOD_LABELS[c.method]}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums">{c.confidence}% confidence</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{c.sourceLocation}</span>
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void copyText(c.code, c.code)}
                                  title="Copy ICD-10-CM code"
                                  className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                                >
                                  {copiedKey === c.code ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onAddPlaybook({
                                      id: `pb-${c.code}`,
                                      code: c.code,
                                      description: c.shortDescription,
                                      tip: c.rationale,
                                      createdAt: new Date().toISOString(),
                                    })
                                  }
                                  title="Save to Personal Playbook"
                                  className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                                >
                                  <BookmarkPlus className="h-4 w-4" />
                                </button>
                              </div>
                            </div>

                            {isOpen && (
                              <div className="border-t border-line bg-canvas/60 px-11 py-3.5 space-y-2.5 text-xs">
                                <div>
                                  <span className="font-medium text-ink">Evidence quote: </span>
                                  <span className="font-mono text-ink-secondary">“{c.verbatimQuote}”</span>
                                </div>
                                <div>
                                  <span className="font-medium text-ink">Coding rationale: </span>
                                  <span className="text-ink-secondary">{c.rationale}</span>
                                </div>
                                <div>
                                  <span className="font-medium text-ink">PDGM group: </span>
                                  <span className="text-ink-secondary">{c.pdgmGroup}</span>
                                </div>
                                {c.queryHint && (
                                  <div className="text-amber-800 dark:text-amber-300">
                                    <span className="font-medium">Specificity note: </span>
                                    {c.queryHint}
                                  </div>
                                )}
                                {c.moreSpecificOptions && c.moreSpecificOptions.length > 0 && (
                                  <div className="pt-1">
                                    <span className="font-medium text-ink">More specific FY2027 siblings: </span>
                                    <div className="mt-1.5 flex flex-wrap gap-2">
                                      {c.moreSpecificOptions.map((opt) => (
                                        <button
                                          key={opt.code}
                                          type="button"
                                          onClick={() => onJumpToExplorer(opt.code)}
                                          className="rounded-md border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink-secondary hover:border-accent hover:text-ink cursor-pointer"
                                        >
                                          {opt.code} — {opt.shortDesc}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}

                    {result.pdgmAnalysis.comorbidityInteractions.length > 0 && (
                      <div className="bg-canvas/50 px-4 py-3 text-xs text-ink-secondary">
                        <span className="font-semibold text-ink">Comorbidity interactions detected: </span>
                        {result.pdgmAnalysis.comorbidityInteractions.join(' · ')}
                      </div>
                    )}
                  </div>
                )}

                {/* Tab: Clinician Queries */}
                {activeTab === 'queries' && result && (
                  <div className="divide-y divide-line">
                    {result.clinicianQueries.length === 0 ? (
                      <div className="p-8 text-center text-sm text-ink-muted">
                        No open specificity queries for this chart. All verified codes meet specificity rules.
                      </div>
                    ) : (
                      result.clinicianQueries.map((q) => (
                        <div key={q.id} className="p-4 space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="text-sm font-semibold text-ink">{q.title}</p>
                              <p className="mt-0.5 text-xs text-ink-muted">
                                Priority: {q.priority === 'high' ? 'High' : 'Medium'}
                                <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                                Code <span className="font-mono">{q.code}</span>
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void copyText(q.id, q.prompt)}
                              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {copiedKey === q.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                              Copy query
                            </button>
                          </div>
                          <p className="text-sm text-ink-secondary">{q.prompt}</p>
                          <p className="font-mono text-xs text-ink-muted">Source: “{q.sourceQuote}”</p>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Tab: CDC Tabular XML Rules Validation + Manual Recheck */}
                {activeTab === 'rules' && result && (
                  <div className="divide-y divide-line">
                    <div className="bg-canvas/50 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-ink">Recheck code set with extra ICD-10-CM code(s)</p>
                          <p className="text-[11px] text-ink-muted">
                            Verify existence, billability (non-header), and FY2027 Excludes1 conflicts before sign-off.
                          </p>
                        </div>
                        {manualValidation && (
                          <span
                            className={`text-xs font-semibold ${
                              manualValidation.allValid
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {manualValidation.allValid
                              ? 'All checked codes valid & billable'
                              : `${manualValidation.errorCount} issue(s) found`}
                          </span>
                        )}
                      </div>

                      <form onSubmit={handleAddExtraCodes} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={extraCodeInput}
                          onChange={(e) => setExtraCodeInput(e.target.value)}
                          placeholder="Add code(s) to test (e.g., E10.65, E11, Z99.999)..."
                          className="flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent"
                        />
                        <button
                          type="submit"
                          disabled={validatingCodes || !extraCodeInput.trim()}
                          className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {validatingCodes ? 'Checking...' : 'Validate'}
                        </button>
                      </form>

                      {extraCodes.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-ink-muted mr-1">Added for recheck:</span>
                          {extraCodes.map((c) => {
                            const status = manualValidation?.checkedCodes.find((x) => x.code === c)?.status;
                            return (
                              <span
                                key={c}
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                                  status === 'unknown' || status === 'header_only'
                                    ? 'border-red-300 dark:border-red-800 bg-red-50/70 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                                    : 'border-line bg-surface text-ink'
                                }`}
                              >
                                {c}
                                {status === 'unknown' && <span className="font-sans text-[10px]">(unknown)</span>}
                                {status === 'header_only' && <span className="font-sans text-[10px]">(header)</span>}
                                <button
                                  type="button"
                                  onClick={() => handleRemoveExtraCode(c)}
                                  aria-label={`Remove ${c} from recheck`}
                                  className="hover:text-red-600 cursor-pointer"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {validationError && (
                        <p className="text-xs text-red-700 dark:text-red-300">{validationError}</p>
                      )}

                      {manualValidation && (manualValidation.unknownCodes.length > 0 || manualValidation.headerCodes.length > 0) && (
                        <div className="space-y-1 text-xs text-red-700 dark:text-red-300">
                          {manualValidation.unknownCodes.length > 0 && (
                            <p>
                              <span className="font-semibold">Unknown in FY2027 index:</span>{' '}
                              <span className="font-mono">{manualValidation.unknownCodes.join(', ')}</span>
                            </p>
                          )}
                          {manualValidation.headerCodes.length > 0 && (
                            <p>
                              <span className="font-semibold">Non-billable header code(s):</span>{' '}
                              <span className="font-mono">{manualValidation.headerCodes.join(', ')}</span> — select a more specific child code.
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {(() => {
                      const activeIssues = manualValidation ? manualValidation.issues : (result.tabularValidationIssues ?? []);
                      if (activeIssues.length === 0) {
                        return (
                          <div className="p-8 text-center text-sm text-ink-muted">
                            Zero Excludes1 conflicts or missing Tabular XML notes flagged for this code set.
                          </div>
                        );
                      }
                      return activeIssues.map((issue) => (
                        <div key={issue.id} className="p-4 space-y-1">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span
                              className={`text-xs font-semibold ${
                                issue.severity === 'error'
                                  ? 'text-red-700 dark:text-red-400'
                                  : issue.severity === 'warning'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-accent-ink'
                              }`}
                            >
                              {issue.ruleType}
                            </span>
                            <button
                              type="button"
                              onClick={() => onJumpToExplorer(issue.code)}
                              className="font-mono text-xs font-semibold text-ink hover:text-accent cursor-pointer"
                            >
                              {issue.code}
                            </button>
                            {issue.relatedCode && (
                              <span className="font-mono text-xs text-ink-muted">↔ {issue.relatedCode}</span>
                            )}
                          </div>
                          <p className="text-xs text-ink-secondary leading-relaxed">{issue.message}</p>
                        </div>
                      ));
                    })()}
                  </div>
                )}

                {/* Tab: Excluded Safety Traps */}
                {activeTab === 'excluded' && result && (
                  <div className="divide-y divide-line">
                    {result.excludedForSafety.length === 0 ? (
                      <div className="p-8 text-center text-sm text-ink-muted">
                        No negated, historical, or rule-out diagnoses were excluded from this note.
                      </div>
                    ) : (
                      result.excludedForSafety.map((ex, idx) => (
                        <div key={`${ex.phrase}-${idx}`} className="p-4">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="text-sm font-semibold text-ink">{ex.phrase}</span>
                            <span className="text-xs text-ink-muted">
                              Excluded ({ex.status.replace('_', ' ')}) · {ex.sourceLocation}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-ink-secondary">{ex.reason}</p>
                          <p className="mt-1 font-mono text-xs text-ink-muted">“{ex.verbatimQuote}”</p>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Tab: Optional Gemini AI Evidence Verification */}
                {activeTab === 'ai' && (
                  <div className="p-4">
                    {loadingAi ? (
                      <div className="space-y-3 py-6 text-center">
                        <p className="text-sm font-medium text-ink">Running AI evidence verification ({meta?.aiModel ?? 'gemini-helium'})...</p>
                        <p className="text-xs text-ink-muted">Extracting line-by-line clinical facts, negations, and coding questions without assigning codes.</p>
                      </div>
                    ) : !aiResult ? (
                      <div className="py-8 text-center">
                        <Sparkles className="mx-auto h-7 w-7 text-ink-muted" />
                        <p className="mt-2.5 text-sm font-semibold text-ink">Cross-check local rules with Gemini AI</p>
                        <p className="mx-auto mt-1 max-w-md text-xs text-ink-muted">
                          AI extracts verbatim active, negated, historical, and uncertain findings so you can spot anything missed by deterministic rules.
                        </p>
                        <button
                          type="button"
                          onClick={() => void runAiVerification()}
                          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          Run AI Evidence Check
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                          <span>
                            Status: <span className="font-medium text-ink">{aiResult.status}</span>
                            <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                            Model: <span className="font-mono">{aiResult.model}</span>
                            <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{(aiResult.elapsedMs / 1000).toFixed(1)}s</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void runAiVerification()}
                            className="text-accent-ink hover:underline cursor-pointer"
                          >
                            Re-run
                          </button>
                        </div>

                        {aiResult.findings.length > 0 && (
                          <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                            {aiResult.findings.map((f, idx) => (
                              <div key={`${f.concept}-${idx}`} className="p-3.5 space-y-1.5 bg-surface">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-baseline gap-2">
                                    <span className="text-sm font-medium text-ink">{f.concept}</span>
                                    <span className="text-xs text-ink-muted">
                                      {f.status}
                                      {f.status === 'active' && f.coveredByLocal === true && ' · Matched locally'}
                                      {f.status === 'active' && f.coveredByLocal === false && (
                                        <span className="text-amber-700 dark:text-amber-400 font-medium"> · Review in FY2027</span>
                                      )}
                                    </span>
                                  </div>
                                  {f.status === 'active' && f.coveredByLocal === false && (
                                    <button
                                      type="button"
                                      onClick={() => onJumpToExplorer(f.normalizedConcept)}
                                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent-ink hover:bg-accent-soft whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <Search className="h-3 w-3" />
                                      Lookup
                                    </button>
                                  )}
                                </div>
                                {f.evidence[0] && (
                                  <p className="font-mono text-xs text-ink-muted">
                                    {f.evidence[0].pageOrLine ? `[${f.evidence[0].pageOrLine}] ` : ''}“{f.evidence[0].exactText}”
                                  </p>
                                )}
                                {f.codingQuestions.map((q, qIdx) => (
                                  <p key={qIdx} className="text-xs text-amber-800 dark:text-amber-300">
                                    Question: {q}
                                  </p>
                                ))}
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="space-y-1 text-xs text-ink-muted">
                          {aiResult.limitations.map((lim, i) => (
                            <p key={i}>{lim}</p>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
