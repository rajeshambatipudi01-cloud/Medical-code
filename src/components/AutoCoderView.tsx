import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  FileText,
  BookmarkPlus,
  ScanText,
  Sparkles,
  Trash2,
  Upload,
  AlertTriangle,
  ShieldCheck,
  Search,
  X,
  Plus,
  MessageSquare,
  Loader2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  AiChatMessage,
  AiChatResponse,
  AiClinicalAnalysis,
  AppMeta,
  CodedDiagnosis,
  CodingResponse,
  ManualCodeValidationResult,
  PlaybookEntry,
  SignedReview,
  WorkflowRunResponse,
} from '../types.ts';
import { SAMPLE_NOTES } from '../lib/sampleNotes.ts';
import { ACCEPTED_DOC_EXTENSIONS, extractTextFromFiles } from '../lib/fileExtract.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';
import { authFetch } from '../lib/authFetch.ts';
import { Icd11CodingToolView } from './Icd11CodingToolView.tsx';
import { AiReviewPanel, type AiPanelMode } from './AiReviewPanel.tsx';
import { WorkflowPipelineBar } from './WorkflowPipelineBar.tsx';
import {
  computeWorkflowInputKey,
  evaluateApprovalPolicy,
  evaluateClientAuditor,
} from '../../server/auditor.ts';

interface AutoCoderViewProps {
  meta: AppMeta | null;
  onSignOff: (review: SignedReview) => void;
  onAddPlaybook: (entry: PlaybookEntry) => void;
  onJumpToExplorer: (query: string) => void;
  onOpenIcd11?: () => void;
}

type ResultTab = 'diagnoses' | 'queries' | 'rules' | 'excluded' | 'ai';
type SourceViewMode = 'edit' | 'evidence';
type DiagnosisFilter = 'all' | 'specific' | 'combination' | 'default' | 'query';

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
  const [sourceMode, setSourceMode] = useState<SourceViewMode>('edit');
  const [diagnosisFilter, setDiagnosisFilter] = useState<DiagnosisFilter>('all');
  const [aiPanelMode, setAiPanelMode] = useState<AiPanelMode>('audit');
  const [chatMessages, setChatMessages] = useState<AiChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [workflowRunId, setWorkflowRunId] = useState<string | null>(null);
  const [caseHash, setCaseHash] = useState<string | null>(null);
  const [verifiedInputKey, setVerifiedInputKey] = useState<string | null>(null);
  const [signedReceipt, setSignedReceipt] = useState<SignedReview | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [reviewerNotes, setReviewerNotes] = useState('');
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [isDraggingNote, setIsDraggingNote] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrInputRef = useRef<HTMLInputElement | null>(null);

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
      const keyForRun = computeWorkflowInputKey({ noteText: textToCode, jurisdiction, serviceDate });
      setResult(data as CodingResponse);
      setWorkflowRunId(null);
      setCaseHash(null);
      setVerifiedInputKey(keyForRun);
      setSignedReceipt(null);
      setApprovalOpen(false);
      setApprovalError(null);
      setOverrideReason('');
      setReviewerNotes('');
      setAiResult(null);
      setChatMessages([]);
      setChatError(null);
      setExtraCodes([]);
      setManualValidation(null);
      setValidationError(null);
      setExpandedCode((data as CodingResponse).codes[0]?.code ?? null);
      setActiveTab('diagnoses');
      setDiagnosisFilter('all');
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

  /**
   * Executes the unified server workflow (Stages 1 → 2 → 3):
   *   Local deterministic FY2027 coding → Candidate-level Gemini verification → Fail-closed Client Auditor.
   * Binds the verification to a server-stored workflowRunId & SHA-256 caseHash required for Stage 4 approval.
   */
  const runAiVerification = async (openAiTab = true) => {
    if (!noteText.trim()) {
      setError('Enter clinical note text before running the review workflow.');
      return;
    }
    const keyForRun = computeWorkflowInputKey({ noteText, jurisdiction, serviceDate });
    setError(null);
    setApprovalError(null);
    setSignedBanner(null);
    setLoadingAi(true);
    if (openAiTab) {
      setAiPanelMode('audit');
      setActiveTab('ai');
    }
    try {
      const resp = await authFetch('/api/workflow/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteText,
          jurisdiction,
          serviceDate,
          patientRef: patientRef.trim() || 'SYN-CHART',
          sourceType,
          pageCount,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data?.error ?? 'Review workflow failed.');
        return;
      }
      const wf = data as WorkflowRunResponse;
      setResult(wf.coding);
      setAiResult(wf.aiAnalysis);
      setWorkflowRunId(wf.workflowRunId);
      setCaseHash(wf.caseHash);
      setVerifiedInputKey(keyForRun);
      setSignedReceipt(null);
      setApprovalOpen(false);
      setOverrideReason('');
      setExpandedCode(wf.coding.codes[0]?.code ?? null);
      if (!openAiTab) {
        const needsAttention =
          wf.aiAnalysis.status !== 'completed' ||
          (wf.aiAnalysis.candidateCoverage?.missingCodes.length ?? 0) > 0 ||
          (wf.aiAnalysis.candidateCoverage?.unsupportedCount ?? 0) > 0 ||
          (wf.aiAnalysis.issues?.length ?? 0) > 0;
        setActiveTab(needsAttention ? 'ai' : 'diagnoses');
        if (needsAttention) setAiPanelMode('audit');
      }
    } catch {
      setError('Network error while running the full verification workflow.');
    } finally {
      setLoadingAi(false);
    }
  };

  const sendChartChat = async (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed || chatLoading) return;
    setChatError(null);
    setAiPanelMode('chat');
    setActiveTab('ai');

    const userMsg: AiChatMessage = {
      id: `chat-u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...chatMessages, userMsg];
    setChatMessages(nextHistory);
    setChatLoading(true);

    try {
      const localCodes = (result?.codes ?? []).map((c) => ({
        code: c.code,
        description: c.description,
        role: c.role,
        method: c.method,
        verbatimQuote: c.verbatimQuote,
        rationale: c.rationale,
      }));
      const resp = await authFetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteText,
          jurisdiction,
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          localCodes,
          tabularIssues: result?.tabularValidationIssues ?? [],
          auditSummary: aiResult?.summary,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as Partial<AiChatResponse>;
      if (!resp.ok || data.status !== 'completed' || !data.reply) {
        setChatError(data.error ?? 'Unable to get a response from AI chart chat.');
        return;
      }
      const assistantMsg: AiChatMessage = {
        id: `chat-a-${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        referencedCodes: data.referencedCodes ?? [],
        actionItems: data.actionItems ?? [],
        followUpPrompts: data.followUpPrompts ?? [],
        createdAt: new Date().toISOString(),
      };
      setChatMessages((prev) => [...prev, assistantMsg]);
    } catch {
      setChatError('Network error while contacting AI chart chat.');
    } finally {
      setChatLoading(false);
    }
  };

  const handleFilesSelected = async (files: File[], options?: { forceOcr?: boolean; append?: boolean }) => {
    if (files.length === 0) return;
    setError(null);
    try {
      setUploadProgress({ label: options?.forceOcr ? 'Preparing OCR scan' : 'Preparing file', percent: 5 });
      const extracted = await extractTextFromFiles(
        files,
        (label, percent) => {
          setUploadProgress({ label, percent });
        },
        { forceOcr: options?.forceOcr },
      );
      const nextText =
        options?.append && noteText.trim()
          ? `${noteText.trim()}\n\n${extracted.text}`
          : extracted.text;
      const nextPages = options?.append && noteText.trim() ? pageCount + extracted.pageCount : extracted.pageCount;
      setNoteText(nextText);
      setSourceType(extracted.sourceType);
      setPageCount(nextPages);
      setSourceMode('edit');
      if (!options?.append || !patientRef.trim()) {
        const baseName = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : `BATCH-${files.length}-FILES`;
        setPatientRef(baseName.slice(0, 32).toUpperCase());
      }
      setUploadProgress(null);
      if (jurisdiction === 'US' && nextText.trim()) {
        await runCoding(nextText, extracted.sourceType, nextPages);
      }
    } catch (err) {
      setUploadProgress(null);
      setError(err instanceof Error ? err.message : 'Unable to read uploaded file.');
    }
  };

  const handlePasteButton = async () => {
    setError(null);
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1] || 'png';
            await handleFilesSelected([new File([blob], `pasted-scan.${ext}`, { type: imgType })], {
              forceOcr: true,
              append: Boolean(noteText.trim()),
            });
            return;
          }
        }
      }
      if (navigator.clipboard?.readText) {
        const pasted = await navigator.clipboard.readText();
        if (pasted.trim()) {
          setNoteText((prev) => (prev.trim() ? `${prev.trim()}\n\n${pasted.trim()}` : pasted));
          setSourceType('text');
          setSourceMode('edit');
          return;
        }
      }
      setError('Clipboard is empty. Copy clinical text or a screenshot, or press Ctrl/⌘+V inside the note box.');
    } catch {
      setError('Browser blocked clipboard access — click inside the note box and press Ctrl/⌘+V to paste text or an image.');
    }
  };

  const handleNotePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (imgFiles.length > 0) {
      e.preventDefault();
      void handleFilesSelected(imgFiles, { forceOcr: true, append: Boolean(noteText.trim()) });
    }
  };

  const handleClearNote = () => {
    setNoteText('');
    setSourceType('text');
    setPageCount(1);
    setSourceMode('edit');
    setResult(null);
    setAiResult(null);
    setSignedBanner(null);
    setSignedReceipt(null);
    setWorkflowRunId(null);
    setCaseHash(null);
    setVerifiedInputKey(null);
    setError(null);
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

  const submitHumanDecision = async (decision: 'approve' | 'approve_with_override' | 'reject') => {
    if (!result) return;
    setApprovalError(null);
    setSubmittingApproval(true);
    try {
      const resp = await authFetch('/api/workflow/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workflowRunId,
          noteText,
          jurisdiction,
          serviceDate,
          patientRef: patientRef.trim() || 'SYN-CHART',
          sourceType,
          pageCount,
          decision,
          overrideReason: overrideReason.trim() || undefined,
          reviewerNotes: reviewerNotes.trim() || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setApprovalError(data?.error ?? 'Unable to record approval decision.');
        return;
      }
      const approval = data.approval as SignedReview;
      setSignedReceipt(approval);
      setApprovalOpen(false);
      setOverrideReason('');
      setReviewerNotes('');
      onSignOff(approval);
      const label =
        approval.outcome === 'approved'
          ? 'Approved cleanly'
          : approval.outcome === 'rejected'
            ? 'Rejected / returned for documentation'
            : 'Approved with documented override';
      setSignedBanner(`${label}: ${approval.patientRef} (${approval.codeCount} codes · saved to server audit trail).`);
    } catch {
      setApprovalError('Network error while recording approval decision.');
    } finally {
      setSubmittingApproval(false);
    }
  };

  const uncoveredAiCount = useMemo(() => {
    if (!aiResult) return 0;
    return aiResult.findings.filter((f) => f.status === 'active' && f.coveredByLocal === false).length;
  }, [aiResult]);

  const currentInputKey = useMemo(
    () => computeWorkflowInputKey({ noteText, jurisdiction, serviceDate }),
    [noteText, jurisdiction, serviceDate],
  );

  const isStale = Boolean(result && verifiedInputKey && currentInputKey !== verifiedInputKey);

  const clientAudit = useMemo(() => {
    if (!result) return null;
    if (isStale) {
      return evaluateClientAuditor({
        jurisdiction: result.jurisdiction,
        codes: result.codes,
        tabularValidationIssues: result.tabularValidationIssues ?? [],
        clinicianQueryCount: result.clinicianQueries.length,
        questionableEncounterWarning: result.pdgmAnalysis.questionableEncounterWarning,
        aiResult: null,
      });
    }
    return evaluateClientAuditor({
      jurisdiction: result.jurisdiction,
      codes: result.codes,
      tabularValidationIssues: result.tabularValidationIssues ?? [],
      clinicianQueryCount: result.clinicianQueries.length,
      questionableEncounterWarning: result.pdgmAnalysis.questionableEncounterWarning,
      aiResult,
    });
  }, [result, aiResult, isStale]);

  const approvalPolicy = useMemo(() => {
    if (!result || !clientAudit) return null;
    return evaluateApprovalPolicy({
      jurisdiction: result.jurisdiction,
      codes: result.codes,
      tabularValidationIssues: result.tabularValidationIssues ?? [],
      clientAudit,
    });
  }, [result, clientAudit]);

  const combinationCount = useMemo(() => {
    if (!result) return 0;
    return result.codes.filter((c) => c.method === 'combination_rule').length;
  }, [result]);

  const filteredDiagnoses = useMemo(() => {
    if (!result) return [];
    if (diagnosisFilter === 'all') return result.codes;
    if (diagnosisFilter === 'specific') return result.codes.filter((c) => c.method === 'clinical_rule' || c.method === 'medication_rule');
    if (diagnosisFilter === 'combination') return result.codes.filter((c) => c.method === 'combination_rule');
    if (diagnosisFilter === 'default') return result.codes.filter((c) => c.method === 'guideline_default');
    return result.codes.filter((c) => Boolean(c.queryHint));
  }, [result, diagnosisFilter]);

  const lineEvidenceMap = useMemo(() => {
    const map = new Map<string, CodedDiagnosis[]>();
    if (!result) return map;
    for (const c of result.codes) {
      const parts = c.verbatimQuote
        .split(' · ')
        .map((p) => p.replace(/\[Page\s+\d+[^\]]*\]/gi, '').trim().toLowerCase())
        .filter(Boolean);
      for (const part of parts) {
        const list = map.get(part) ?? [];
        if (!list.some((existing) => existing.code === c.code)) {
          list.push(c);
          map.set(part, list);
        }
      }
    }
    return map;
  }, [result]);

  const handleCopyAllCodes = () => {
    if (!result || result.codes.length === 0) return;
    void copyText('all-codes', result.codes.map((c) => c.code).join(', '));
  };

  const renderNoteLineWithExclusions = (lineText: string) => {
    if (!result || result.excludedForSafety.length === 0) return lineText;
    const normalizedLine = lineText.replace(/\[Page\s+\d+[^\]]*\]/gi, '').trim().toLowerCase();
    const matchingExcluded = result.excludedForSafety.filter((ex) => {
      const quoteMatch = ex.verbatimQuote.replace(/\[Page\s+\d+[^\]]*\]/gi, '').trim().toLowerCase() === normalizedLine;
      return quoteMatch && ex.phrase.trim().length > 0;
    });
    if (matchingExcluded.length === 0) return lineText;

    const lower = lineText.toLowerCase();
    const ranges: Array<{ start: number; end: number; reason: string; status: string }> = [];
    for (const ex of matchingExcluded) {
      const idx = lower.indexOf(ex.phrase.toLowerCase());
      if (idx !== -1) {
        ranges.push({
          start: idx,
          end: idx + ex.phrase.length,
          reason: ex.reason,
          status: ex.status.replace('_', ' '),
        });
      }
    }
    if (ranges.length === 0) return lineText;
    ranges.sort((a, b) => a.start - b.start);

    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    ranges.forEach((r, i) => {
      if (r.start < cursor) return;
      if (r.start > cursor) nodes.push(lineText.slice(cursor, r.start));
      nodes.push(
        <span
          key={`${r.start}-${i}`}
          title={`Excluded (${r.status}): ${r.reason}`}
          className="rounded-sm bg-amber-100/80 dark:bg-amber-950/50 px-0.5 line-through decoration-amber-600/70 text-ink-muted"
        >
          {lineText.slice(r.start, r.end)}
        </span>,
      );
      cursor = r.end;
    });
    if (cursor < lineText.length) nodes.push(lineText.slice(cursor));
    return nodes;
  };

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
              setSourceMode('edit');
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
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-ink">Source Documentation</span>
              {jurisdiction === 'US' && result && (
                <div className="inline-flex items-center gap-0.5 rounded-md bg-surface-muted p-0.5 border border-line" role="group" aria-label="Source view mode">
                  <button
                    type="button"
                    onClick={() => setSourceMode('edit')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      sourceMode === 'edit' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    Edit Note
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceMode('evidence')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      sourceMode === 'evidence' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    Highlight Evidence
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_DOC_EXTENSIONS}
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) void handleFilesSelected(files);
                  e.target.value = '';
                }}
              />
              <input
                ref={ocrInputRef}
                type="file"
                accept=".pdf,image/*,.tif,.tiff,.bmp,.webp"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) void handleFilesSelected(files, { forceOcr: true });
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => void handlePasteButton()}
                disabled={Boolean(uploadProgress)}
                title="Paste text or a screenshot (runs local OCR)"
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                Paste
              </button>
              <button
                type="button"
                onClick={() => ocrInputRef.current?.click()}
                disabled={Boolean(uploadProgress)}
                title="Run local OCR on scanned PDFs or images"
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ScanText className="h-3.5 w-3.5" />
                OCR Scan
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(uploadProgress)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload PDF / Files
              </button>
              {noteText.trim() && (
                <button
                  type="button"
                  onClick={handleClearNote}
                  title="Clear note"
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-muted hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div
            className={`p-4 space-y-4 transition-colors ${isDraggingNote ? 'bg-accent-soft/25 ring-2 ring-inset ring-accent rounded-b-xl' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isDraggingNote) setIsDraggingNote(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setIsDraggingNote(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingNote(false);
              const dropped = Array.from(e.dataTransfer?.files ?? []);
              if (dropped.length > 0) void handleFilesSelected(dropped);
            }}
          >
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
                    setSourceMode('edit');
                    setChatMessages([]);
                    setChatError(null);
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

            {sourceMode === 'evidence' && result && jurisdiction === 'US' ? (
              <div className="max-h-[420px] overflow-y-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[12.5px] leading-relaxed">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 font-sans text-[11px] text-ink-muted">
                  <span>Click any highlighted code to inspect its rationale</span>
                  <span>
                    <span className="inline-block h-2 w-2 rounded-xs bg-accent/70 mr-1 align-middle" aria-hidden="true" />
                    Active evidence
                    <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                    <span className="inline-block h-2 w-2 rounded-xs bg-amber-400/70 mr-1 align-middle" aria-hidden="true" />
                    Excluded trap
                  </span>
                </div>
                <div className="space-y-1">
                  {noteText.split(/\r?\n/).map((line, idx) => {
                    const key = line.replace(/\[Page\s+\d+[^\]]*\]/gi, '').trim().toLowerCase();
                    const matchedCodes = key ? (lineEvidenceMap.get(key) ?? []) : [];
                    const isFocused = matchedCodes.some((c) => c.code === expandedCode);
                    return (
                      <div
                        key={idx}
                        className={`flex items-start gap-2.5 rounded px-2 py-0.5 transition-colors ${
                          isFocused
                            ? 'bg-accent-soft ring-1 ring-inset ring-accent/40'
                            : matchedCodes.length > 0
                              ? 'bg-accent-soft/45'
                              : ''
                        }`}
                      >
                        <span className="w-6 shrink-0 select-none text-right text-[11px] text-ink-muted tabular-nums">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1 break-words text-ink">
                          {line.trim() ? renderNoteLineWithExclusions(line) : <span className="select-none">&nbsp;</span>}
                          {matchedCodes.length > 0 && (
                            <span className="ml-2 inline-flex flex-wrap items-center gap-x-1.5 align-baseline font-sans text-[11px]">
                              {matchedCodes.map((mc) => (
                                <button
                                  key={mc.code}
                                  type="button"
                                  onClick={() => {
                                    setExpandedCode(mc.code);
                                    setActiveTab('diagnoses');
                                    setDiagnosisFilter('all');
                                  }}
                                  className={`font-mono font-semibold underline underline-offset-2 cursor-pointer ${
                                    expandedCode === mc.code
                                      ? 'text-accent-ink decoration-accent'
                                      : 'text-accent-ink/85 decoration-accent/40 hover:text-ink'
                                  }`}
                                >
                                  {mc.code}
                                </button>
                              ))}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <label className="block">
                <span className="sr-only">Clinical note text</span>
                <textarea
                  value={noteText}
                  onChange={(e) => {
                    setNoteText(e.target.value);
                    setSourceType('text');
                  }}
                  onPaste={handleNotePaste}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && jurisdiction === 'US' && noteText.trim() && !loadingCode) {
                      e.preventDefault();
                      void runCoding();
                    }
                  }}
                  rows={16}
                  placeholder="Paste text or a screenshot (auto-OCR), drag & drop PDF / image / text files here, or choose a sample..."
                  className="w-full resize-y rounded-lg border border-line bg-canvas p-3.5 font-mono text-[13px] leading-relaxed text-ink placeholder:text-ink-muted focus:border-accent"
                />
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-xs text-ink-muted tabular-nums">
                {noteText.trim() ? `${noteText.trim().split(/\s+/).length} words` : 'Empty note'}
                <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                {sourceType.toUpperCase()} · {pageCount} pg
                {jurisdiction === 'US' && sourceMode === 'edit' && (
                  <>
                    <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                    <span className="font-mono text-[11px]">Ctrl/⌘ + Enter to run</span>
                  </>
                )}
              </span>
              <div className="flex items-center gap-2">
                {jurisdiction === 'US' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void runCoding()}
                      disabled={loadingCode || loadingAi || !noteText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      {loadingCode ? 'Coding...' : 'Codes Only'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAiPanelMode('chat');
                        setActiveTab('ai');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Chat
                    </button>
                    <button
                      type="button"
                      onClick={() => void runAiVerification(false)}
                      disabled={loadingAi || loadingCode || !noteText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {loadingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {loadingAi ? 'Verifying...' : 'Run Full Review'}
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
          ) : !result && !loadingCode && !loadingAi && !aiResult && chatMessages.length === 0 && activeTab !== 'ai' ? (
            <div className="rounded-xl border border-line bg-surface px-6 py-14 text-center">
              <FileText className="mx-auto h-8 w-8 text-ink-muted" />
              <h2 className="mt-3 text-base font-semibold text-ink">Run the connected coding workflow</h2>
              <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-muted">
                Choose a synthetic sample or upload a PDF/image on the left, then select <span className="font-medium text-ink">Run Full Review</span> to run FY2027 coding, 1:1 Gemini verification, and the fail-closed Client Auditor before human approval.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void runCoding()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-4 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Codes Only (Fast)
                </button>
                <button
                  type="button"
                  onClick={() => void runAiVerification(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Run Full Review
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAiPanelMode('chat');
                    setActiveTab('ai');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-4 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Open AI Chat
                </button>
              </div>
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
              {/* Connected 4-Stage Workflow Strip */}
              <WorkflowPipelineBar
                loadingCode={loadingCode}
                loadingWorkflow={loadingAi}
                result={result}
                aiResult={aiResult}
                clientAudit={clientAudit}
                approvalPolicy={approvalPolicy}
                signedReceipt={signedReceipt}
                isStale={isStale}
                caseHashShort={caseHash ? caseHash.slice(0, 10) : null}
                onRunFullReview={() => void runAiVerification(false)}
                onOpenApproval={() => {
                  setApprovalError(null);
                  setApprovalOpen(true);
                }}
              />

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
                      <span className="tabular-nums">{combinationCount} combo rule{combinationCount === 1 ? '' : 's'}</span>
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      <span className="tabular-nums">{result.excludedForSafety.length} trap{result.excludedForSafety.length === 1 ? '' : 's'} excluded</span>
                      <span className="mx-2 text-line-strong" aria-hidden="true">·</span>
                      <span
                        className={
                          clientAudit?.status === 'ready'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : clientAudit?.status === 'blocked'
                              ? 'text-red-700 dark:text-red-400 font-medium'
                              : clientAudit?.status === 'review_queries' || clientAudit?.status === 'pending_ai_verification'
                                ? 'text-amber-700 dark:text-amber-400 font-medium'
                                : 'text-ink-muted'
                        }
                      >
                        {clientAudit?.status === 'ready'
                          ? 'Verified — ready for sign-off'
                          : clientAudit?.status === 'blocked'
                            ? 'Blocked — fail-closed'
                            : clientAudit?.status === 'pending_ai_verification'
                              ? 'Pending AI verification'
                              : clientAudit?.status === 'review_queries'
                                ? 'Review required'
                                : 'India isolation active'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleCopyAllCodes}
                        disabled={result.codes.length === 0}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'all-codes' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedKey === 'all-codes' ? 'Copied' : 'Copy Codes'}
                      </button>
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
                        onClick={() => {
                          setApprovalError(null);
                          setApprovalOpen((prev) => !prev);
                        }}
                        disabled={isStale || loadingAi || loadingCode || clientAudit?.status === 'india_isolation'}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-opacity whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          approvalPolicy?.canApproveCleanly && !isStale
                            ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                            : 'bg-ink text-surface hover:opacity-90'
                        }`}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {isStale
                          ? 'Re-verify First'
                          : approvalPolicy?.mode === 'clean_allowed'
                            ? 'Approve Chart'
                            : approvalPolicy?.mode === 'hard_blocked'
                              ? 'Approval Locked'
                              : 'Review / Approve'}
                      </button>
                    </div>
                  </div>
                  {clientAudit && clientAudit.reasons.length > 0 && clientAudit.status !== 'india_isolation' && (
                    <div
                      className={`border-t border-line px-4 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                        clientAudit.status === 'blocked'
                          ? 'bg-red-50/70 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                          : 'bg-amber-50/60 dark:bg-amber-950/25 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      <span>{clientAudit.reasons.join(' · ')}</span>
                      {clientAudit.status === 'pending_ai_verification' && (
                        <button
                          type="button"
                          onClick={() => void runAiVerification(false)}
                          disabled={loadingAi}
                          className="font-semibold underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Run Full Review
                        </button>
                      )}
                    </div>
                  )}

                  {/* Stage 4: Server-Authoritative Human Approval Gate */}
                  {approvalOpen && approvalPolicy && !isStale && (
                    <div className="border-t border-line bg-canvas/80 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold text-ink">Stage 4 — Human Approval Gate</p>
                          <p className="mt-0.5 text-[11px] text-ink-muted">{approvalPolicy.headline}</p>
                          {caseHash && (
                            <p className="mt-0.5 font-mono text-[10px] text-ink-muted">
                              Server case hash: {caseHash.slice(0, 16)}… · Run {workflowRunId?.slice(0, 12) ?? 'not run'}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setApprovalOpen(false)}
                          className="rounded p-1 text-ink-muted hover:text-ink cursor-pointer"
                          aria-label="Close approval gate"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      {approvalPolicy.mode === 'hard_blocked' && (
                        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-200">
                          <span className="font-semibold">Hard blocker — cannot be overridden: </span>
                          {approvalPolicy.hardBlockReasons.join(' ')}
                        </div>
                      )}

                      {approvalPolicy.canApproveWithOverride && (
                        <label className="block">
                          <span className="text-[11px] font-medium text-ink">
                            Override Rationale (required, min {approvalPolicy.minOverrideChars} chars — permanently recorded as OVERRIDE)
                          </span>
                          <textarea
                            value={overrideReason}
                            onChange={(e) => setOverrideReason(e.target.value)}
                            rows={2}
                            placeholder="Document clinical/coding justification for approving despite pending/blocked checks..."
                            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:border-accent"
                          />
                        </label>
                      )}

                      <label className="block">
                        <span className="text-[11px] font-medium text-ink-muted">Reviewer Notes (optional)</span>
                        <input
                          type="text"
                          value={reviewerNotes}
                          onChange={(e) => setReviewerNotes(e.target.value)}
                          placeholder="e.g., Verified M1021 against wound care plan"
                          className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent"
                        />
                      </label>

                      {approvalError && (
                        <p className="text-xs font-medium text-red-700 dark:text-red-300">{approvalError}</p>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void submitHumanDecision('reject')}
                          disabled={submittingApproval}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-surface px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-50/70 dark:hover:bg-red-950/30 disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject / Return
                        </button>
                        {approvalPolicy.canApproveWithOverride && (
                          <button
                            type="button"
                            onClick={() => void submitHumanDecision('approve_with_override')}
                            disabled={submittingApproval || overrideReason.trim().length < approvalPolicy.minOverrideChars}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            {submittingApproval ? 'Saving...' : 'Approve with Override'}
                          </button>
                        )}
                        {approvalPolicy.canApproveCleanly && (
                          <button
                            type="button"
                            onClick={() => void submitHumanDecision('approve')}
                            disabled={submittingApproval}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            {submittingApproval ? 'Saving...' : 'Confirm Clean Approval'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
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
                        ? `AI Audit & Chat (${(aiResult.issues?.length ?? 0) > 0 ? `${aiResult.issues!.length} issue${aiResult.issues!.length === 1 ? '' : 's'}` : `${aiResult.codeVerifications?.length || aiResult.findings.length}`}${uncoveredAiCount ? ` · ${uncoveredAiCount} review` : ''})`
                        : chatMessages.length > 0
                          ? `AI Audit & Chat (${chatMessages.length})`
                          : 'AI Audit & Chat',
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
                    {result.codes.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-canvas/50 px-4 py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-1">
                          {(
                            [
                              { id: 'all', label: 'All', count: result.codes.length },
                              {
                                id: 'specific',
                                label: 'Specific',
                                count: result.codes.filter((c) => c.method === 'clinical_rule' || c.method === 'medication_rule').length,
                              },
                              { id: 'combination', label: 'Combos', count: combinationCount },
                              {
                                id: 'default',
                                label: 'Defaults',
                                count: result.codes.filter((c) => c.method === 'guideline_default').length,
                              },
                              {
                                id: 'query',
                                label: 'Needs query',
                                count: result.codes.filter((c) => Boolean(c.queryHint)).length,
                              },
                            ] as Array<{ id: DiagnosisFilter; label: string; count: number }>
                          ).map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => setDiagnosisFilter(item.id)}
                              className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                                diagnosisFilter === item.id
                                  ? 'bg-surface text-ink shadow-xs ring-1 ring-inset ring-line'
                                  : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
                              }`}
                            >
                              {item.label} <span className="text-ink-muted">{item.count}</span>
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setSourceMode(sourceMode === 'evidence' ? 'edit' : 'evidence')}
                          className="text-[11px] font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {sourceMode === 'evidence' ? 'Back to note editor' : 'Highlight in note'}
                        </button>
                      </div>
                    )}
                    {result.codes.length === 0 ? (
                      <div className="p-8 text-center text-sm text-ink-muted">
                        {result.auditorSummary}
                      </div>
                    ) : filteredDiagnoses.length === 0 ? (
                      <div className="p-8 text-center text-sm text-ink-muted">
                        No codes match the current filter.
                      </div>
                    ) : (
                      filteredDiagnoses.map((c) => {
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
                                  {c.evidenceStatus && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span
                                        className={
                                          c.evidenceStatus === 'verified'
                                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                            : c.evidenceStatus === 'partial'
                                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                                              : 'text-red-700 dark:text-red-400 font-medium'
                                        }
                                      >
                                        {c.evidenceStatus === 'verified'
                                          ? 'Evidence verified'
                                          : c.evidenceStatus === 'partial'
                                            ? 'Partial evidence'
                                            : 'Missing evidence'}
                                      </span>
                                    </>
                                  )}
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
                                {c.evidenceIssues && c.evidenceIssues.length > 0 && (
                                  <div className="text-red-700 dark:text-red-300">
                                    <span className="font-semibold">Traceability warning: </span>
                                    {c.evidenceIssues.join(' ')}
                                  </div>
                                )}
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

                {/* Tab: Upgraded AI Code Verification, Issue Analysis & Chart Chat */}
                {activeTab === 'ai' && (
                  <AiReviewPanel
                    aiModel={meta?.aiModel ?? 'gemini-helium'}
                    noteText={noteText}
                    jurisdiction={jurisdiction}
                    result={result}
                    aiResult={aiResult}
                    loadingAi={loadingAi}
                    onRunAudit={() => void runAiVerification()}
                    chatMessages={chatMessages}
                    chatLoading={chatLoading}
                    chatError={chatError}
                    onSendChat={(prompt) => void sendChartChat(prompt)}
                    onClearChat={() => {
                      setChatMessages([]);
                      setChatError(null);
                    }}
                    panelMode={aiPanelMode}
                    onChangePanelMode={setAiPanelMode}
                    onJumpToExplorer={onJumpToExplorer}
                    onFocusDiagnosis={(code) => {
                      setExpandedCode(code);
                      setActiveTab('diagnoses');
                      setDiagnosisFilter('all');
                    }}
                    onAddPlaybook={onAddPlaybook}
                  />
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
