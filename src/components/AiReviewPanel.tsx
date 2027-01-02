import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  MessageSquare,
  Paperclip,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ACCEPTED_DOC_EXTENSIONS, extractTextFromFiles } from '../lib/fileExtract.ts';
import type {
  AiAuditIssue,
  AiChatMessage,
  AiClinicalAnalysis,
  AiCodeVerification,
  CodingResponse,
  PlaybookEntry,
} from '../types.ts';

export type AiPanelMode = 'audit' | 'chat';

interface AiReviewPanelProps {
  aiModel: string;
  noteText: string;
  jurisdiction: 'US' | 'IN';
  result: CodingResponse | null;
  aiResult: AiClinicalAnalysis | null;
  loadingAi: boolean;
  onRunAudit: () => void;
  chatMessages: AiChatMessage[];
  chatLoading: boolean;
  chatError: string | null;
  onSendChat: (prompt: string) => void;
  onClearChat: () => void;
  panelMode: AiPanelMode;
  onChangePanelMode: (mode: AiPanelMode) => void;
  onJumpToExplorer: (query: string) => void;
  onFocusDiagnosis: (code: string) => void;
  onAddPlaybook: (entry: PlaybookEntry) => void;
}

const VERDICT_META: Record<AiCodeVerification['verdict'], { label: string; className: string }> = {
  supported: { label: 'Supported', className: 'text-emerald-700 dark:text-emerald-400' },
  needs_specificity: { label: 'Needs specificity', className: 'text-amber-700 dark:text-amber-400' },
  questionable: { label: 'Questionable', className: 'text-amber-700 dark:text-amber-400' },
  unverified: { label: 'Unverified (missing from AI)', className: 'text-red-700 dark:text-red-400' },
  unsupported: { label: 'Unsupported', className: 'text-red-700 dark:text-red-400' },
};

const OVERALL_META: Record<NonNullable<AiClinicalAnalysis['overallVerdict']>, { label: string; className: string; icon: React.ReactNode }> = {
  aligned: {
    label: 'Codes aligned with note',
    className: 'text-emerald-700 dark:text-emerald-400',
    icon: <ShieldCheck className="h-4 w-4 shrink-0" />,
  },
  needs_review: {
    label: 'Review recommended',
    className: 'text-amber-700 dark:text-amber-400',
    icon: <AlertTriangle className="h-4 w-4 shrink-0" />,
  },
  issues_found: {
    label: 'Issues require attention',
    className: 'text-red-700 dark:text-red-400',
    icon: <ShieldAlert className="h-4 w-4 shrink-0" />,
  },
};

const CATEGORY_LABELS: Record<AiAuditIssue['category'], string> = {
  missing_code: 'Missing diagnosis',
  specificity: 'Specificity',
  sequencing: 'Sequencing',
  conflict: 'Rule conflict',
  negation_risk: 'Negation / history trap',
  documentation_gap: 'Documentation gap',
};

const SEVERITY_CLASS: Record<'high' | 'medium' | 'low', string> = {
  high: 'text-red-700 dark:text-red-400',
  medium: 'text-amber-700 dark:text-amber-400',
  low: 'text-ink-muted',
};

const STARTER_PROMPTS = [
  'Verify all assigned codes against the clinical note.',
  'What missing diagnoses, conflicts, or coding issues do you see?',
  'Draft clinician queries for any unspecified or unclear items.',
  'Check M1021 primary sequencing and PDGM impact.',
];

const GENERAL_STARTER_PROMPTS = [
  'When does I12.9 supersede separate I10 and N18.x codes?',
  'How do I separate remote s/p TKA from active aftercare Z47.1?',
  'What makes a code fail evidence-based validation?',
  'Explain FY2027 home-health M1021 primary sequencing rules.',
];

export function AiReviewPanel({
  aiModel,
  noteText,
  jurisdiction,
  result,
  aiResult,
  loadingAi,
  onRunAudit,
  chatMessages,
  chatLoading,
  chatError,
  onSendChat,
  onClearChat,
  panelMode,
  onChangePanelMode,
  onJumpToExplorer,
  onFocusDiagnosis,
  onAddPlaybook,
}: AiReviewPanelProps) {
  const [draft, setDraft] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showFindings, setShowFindings] = useState(false);
  const [attachProgress, setAttachProgress] = useState<{ label: string; percent: number } | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [isDraggingChat, setIsDraggingChat] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (panelMode === 'chat' && chatMessages.length > 0) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [panelMode, chatMessages.length, chatLoading]);

  const appendExtractedToDraft = (label: string, extractedText: string) => {
    const cleaned = extractedText.trim();
    if (!cleaned) {
      setAttachError(`No readable text found in ${label}.`);
      return;
    }
    setDraft((prev) => {
      const prefix = prev.trim() ? `${prev.trim()}\n\n` : '';
      return `${prefix}[Attached: ${label}]\n${cleaned}`;
    });
  };

  const handleChatFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachError(null);
    try {
      setAttachProgress({ label: 'Preparing file', percent: 5 });
      const res = await extractTextFromFiles(files, (label, percent) => {
        setAttachProgress({ label, percent });
      });
      const label = files.length === 1 ? files[0].name : `${files.length} files`;
      appendExtractedToDraft(label, res.text);
      setAttachProgress(null);
    } catch (err) {
      setAttachProgress(null);
      setAttachError(err instanceof Error ? err.message : 'Unable to extract text from file.');
    }
  };

  const handleChatPasteButton = async () => {
    setAttachError(null);
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1] || 'png';
            await handleChatFiles([new File([blob], `pasted-image.${ext}`, { type: imgType })]);
            return;
          }
        }
      }
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text.trim()) {
          setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${text}` : text));
          return;
        }
      }
      setAttachError('Clipboard is empty. Copy text or a screenshot, or press Ctrl/⌘+V inside the box.');
    } catch {
      setAttachError('Browser blocked clipboard access — click inside the chat box and press Ctrl/⌘+V.');
    }
  };

  const handleChatTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (imgFiles.length > 0) {
      e.preventDefault();
      void handleChatFiles(imgFiles);
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const askAbout = (prompt: string) => {
    onChangePanelMode('chat');
    onSendChat(prompt);
  };

  const handleSubmitChat = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || chatLoading) return;
    setDraft('');
    onSendChat(cleaned);
  };

  const verifications = aiResult?.codeVerifications ?? [];
  const issues = aiResult?.issues ?? [];
  const suggestions = aiResult?.suggestions ?? [];
  const findings = aiResult?.findings ?? [];

  return (
    <div className="divide-y divide-line">
      {/* Compact AI sub-mode switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-canvas/50 px-4 py-2.5">
        <div className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-muted p-0.5" role="group" aria-label="AI workspace mode">
          <button
            type="button"
            onClick={() => onChangePanelMode('audit')}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              panelMode === 'audit' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Audit &amp; Issues
            {issues.length > 0 && (
              <span className="font-mono text-[11px] text-amber-700 dark:text-amber-400 tabular-nums">{issues.length}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangePanelMode('chat')}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              panelMode === 'chat' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Chart Chat
            {chatMessages.length > 0 && (
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">{chatMessages.length}</span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-ink-muted">
          <span className="font-mono">{aiResult?.model ?? aiModel}</span>
          {panelMode === 'audit' && aiResult && (
            <>
              <span className="text-line-strong" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{(aiResult.elapsedMs / 1000).toFixed(1)}s</span>
              <span className="text-line-strong" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onRunAudit}
                disabled={loadingAi}
                className="inline-flex items-center gap-1 font-medium text-accent-ink hover:underline disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Re-run
              </button>
            </>
          )}
          {panelMode === 'chat' && chatMessages.length > 0 && (
            <>
              <span className="text-line-strong" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onClearChat}
                className="inline-flex items-center gap-1 font-medium text-ink-secondary hover:text-ink whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            </>
          )}
        </div>
      </div>

      {/* Mode 1: Audit, Code Verification, Issue Analysis & Suggestions */}
      {panelMode === 'audit' && (
        <div className="p-4 space-y-5">
          {loadingAi ? (
            <div className="space-y-3 py-8 text-center">
              <Sparkles className="mx-auto h-6 w-6 text-accent animate-pulse" />
              <p className="text-sm font-semibold text-ink">Auditing codes and clinical note ({aiModel})...</p>
              <p className="mx-auto max-w-md text-xs text-ink-muted">
                Verifying each assigned code against verbatim evidence, scanning for missing diagnoses, sequencing risks, and drafting clinician queries.
              </p>
            </div>
          ) : !aiResult ? (
            <div className="py-8 text-center">
              <Sparkles className="mx-auto h-7 w-7 text-ink-muted" />
              <p className="mt-2.5 text-sm font-semibold text-ink">AI Code Verification &amp; Issue Audit</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-ink-muted">
                Cross-check every locally assigned code against the patient note, uncover missing diagnoses or rule conflicts, and generate FY2027-checked suggestions and query drafts.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onRunAudit}
                  disabled={!noteText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Run Full AI Audit
                </button>
                <button
                  type="button"
                  onClick={() => onChangePanelMode('chat')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Ask AI Chat
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Verdict Header */}
              {aiResult.status === 'completed' ? (
                <div className="space-y-2 border-b border-line pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className={`inline-flex items-center gap-1.5 text-sm font-semibold ${OVERALL_META[aiResult.overallVerdict ?? 'needs_review'].className}`}>
                      {OVERALL_META[aiResult.overallVerdict ?? 'needs_review'].icon}
                      <span>{OVERALL_META[aiResult.overallVerdict ?? 'needs_review'].label}</span>
                    </div>
                    <span className="text-xs text-ink-muted tabular-nums">
                      {aiResult.candidateCoverage
                        ? `${aiResult.candidateCoverage.verifiedCount}/${aiResult.candidateCoverage.expectedCount} candidates checked`
                        : `${verifications.length} verified`}
                      <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                      {issues.length} issue{issues.length === 1 ? '' : 's'}
                      <span className="mx-1.5 text-line-strong" aria-hidden="true">·</span>
                      {suggestions.length} suggestion{suggestions.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  {aiResult.candidateCoverage && aiResult.candidateCoverage.missingCodes.length > 0 && (
                    <div className="rounded-md border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-200">
                      Fail-closed: AI omitted {aiResult.candidateCoverage.missingCodes.length} candidate code(s) ({aiResult.candidateCoverage.missingCodes.join(', ')}). This chart cannot pass verification until all candidates are checked.
                    </div>
                  )}
                  {aiResult.candidateCoverage && aiResult.candidateCoverage.conflictingCodes.length > 0 && (
                    <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                      AI returned conflicting verdicts for {aiResult.candidateCoverage.conflictingCodes.join(', ')}; the strictest verdict was applied.
                    </div>
                  )}
                  {aiResult.summary && (
                    <p className="text-xs leading-relaxed text-ink-secondary">{aiResult.summary}</p>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3.5 py-3 text-xs text-red-800 dark:text-red-200 space-y-1">
                  <p className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    AI verification incomplete — fail-closed gate active
                  </p>
                  <p>
                    Status: <span className="font-mono">{aiResult.status}</span>. Outages, missing keys, or malformed AI responses are never treated as a safe coding result.
                  </p>
                </div>
              )}

              {/* Code-by-Code Verification */}
              {verifications.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Code Verification ({verifications.length})
                  </h3>
                  <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                    {verifications.map((v, idx) => {
                      const meta = VERDICT_META[v.verdict];
                      return (
                        <div key={`${v.code}-${idx}`} className="bg-surface px-3.5 py-3 space-y-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <button
                                type="button"
                                onClick={() => onFocusDiagnosis(v.code)}
                                className="font-mono text-xs font-semibold text-ink hover:text-accent cursor-pointer"
                              >
                                {v.code}
                              </button>
                              <span className={`text-xs font-semibold ${meta.className}`}>{meta.label}</span>
                              {typeof v.quoteVerified === 'boolean' && (
                                <span
                                  className={`text-[11px] font-medium ${
                                    v.quoteVerified
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-red-700 dark:text-red-400'
                                  }`}
                                >
                                  {v.quoteVerified ? '· Quote matched' : '· Quote not found in note'}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => askAbout(`Explain your verification of ${v.code} and whether anything in the note supports or contradicts it.`)}
                              className="text-[11px] font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              Discuss
                            </button>
                          </div>
                          <p className="text-xs text-ink-secondary leading-relaxed">{v.reason}</p>
                          {v.evidenceQuote && (
                            <p className="font-mono text-[11px] text-ink-muted">“{v.evidenceQuote}”</p>
                          )}
                          {v.suggestion && (
                            <p className="text-[11px] text-ink-secondary">
                              <span className="font-medium text-ink">Next step:</span> {v.suggestion}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Detected Issues */}
              {issues.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Detected Issues ({issues.length})
                  </h3>
                  <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                    {issues.map((issue) => (
                      <div key={issue.id} className="bg-surface px-3.5 py-3 space-y-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className={`text-[11px] font-semibold uppercase ${SEVERITY_CLASS[issue.severity]}`}>
                              {issue.severity}
                            </span>
                            <span className="text-xs font-semibold text-ink">{issue.title}</span>
                            <span className="text-[11px] text-ink-muted">
                              {CATEGORY_LABELS[issue.category]}
                              {issue.relatedCode ? ` · ${issue.relatedCode}` : ''}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => askAbout(`Help me resolve this issue: "${issue.title}"${issue.relatedCode ? ` (code ${issue.relatedCode})` : ''}. What should I change or query?`)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <MessageSquare className="h-3 w-3" />
                            Ask AI
                          </button>
                        </div>
                        <p className="text-xs text-ink-secondary leading-relaxed">{issue.detail}</p>
                        {issue.evidenceQuote && (
                          <p className="font-mono text-[11px] text-ink-muted">“{issue.evidenceQuote}”</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Suggestions & Query Drafts */}
              {suggestions.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Suggestions &amp; Clinician Queries ({suggestions.length})
                  </h3>
                  <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                    {suggestions.map((sug) => (
                      <div key={sug.id} className="bg-surface px-3.5 py-3 space-y-1.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className={`text-[11px] font-semibold uppercase ${SEVERITY_CLASS[sug.priority]}`}>
                              {sug.priority}
                            </span>
                            <span className="text-xs font-semibold text-ink">{sug.title}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            {sug.suggestedCode && (
                              <button
                                type="button"
                                onClick={() => onJumpToExplorer(sug.suggestedCode!)}
                                className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-accent-ink hover:underline cursor-pointer"
                                title={sug.suggestedCodeDescription ?? 'Open in FY2027 Code Explorer'}
                              >
                                {sug.suggestedCode}
                                <span
                                  className={`font-sans text-[10px] font-medium ${
                                    sug.suggestedCodeStatus === 'billable'
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                  }`}
                                >
                                  ({sug.suggestedCodeStatus === 'billable'
                                    ? 'FY2027 billable'
                                    : sug.suggestedCodeStatus === 'header_only'
                                      ? 'header only'
                                      : 'unverified'})
                                </span>
                              </button>
                            )}
                            {sug.suggestedCode && sug.suggestedCodeStatus === 'billable' && (
                              <button
                                type="button"
                                onClick={() =>
                                  onAddPlaybook({
                                    id: `pb-${sug.suggestedCode}`,
                                    code: sug.suggestedCode!,
                                    description: sug.suggestedCodeDescription ?? sug.title,
                                    tip: sug.action,
                                    createdAt: new Date().toISOString(),
                                  })
                                }
                                title="Save suggestion to Playbook"
                                className="rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                              >
                                <BookmarkPlus className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-xs text-ink-secondary leading-relaxed">{sug.action}</p>
                        {sug.suggestedCodeDescription && (
                          <p className="text-[11px] text-ink-muted">
                            FY2027 index: {sug.suggestedCodeDescription}
                          </p>
                        )}
                        {sug.queryDraft && (
                          <div className="flex items-start justify-between gap-2 rounded-md bg-canvas px-3 py-2 border border-line text-xs">
                            <p className="text-ink-secondary leading-relaxed">
                              <span className="font-medium text-ink">Query draft:</span> {sug.queryDraft}
                            </p>
                            <button
                              type="button"
                              onClick={() => void copyText(sug.id, sug.queryDraft!)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {copiedKey === sug.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                              {copiedKey === sug.id ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Collapsible Raw Evidence Findings */}
              {findings.length > 0 && (
                <div className="border-t border-line pt-3">
                  <button
                    type="button"
                    onClick={() => setShowFindings((prev) => !prev)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-ink-secondary hover:text-ink cursor-pointer"
                  >
                    {showFindings ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    Extracted Clinical Evidence ({findings.length})
                  </button>
                  {showFindings && (
                    <div className="mt-2.5 divide-y divide-line border border-line rounded-lg overflow-hidden">
                      {findings.map((f, idx) => (
                        <div key={`${f.concept}-${idx}`} className="p-3 space-y-1 bg-surface">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="text-xs font-medium text-ink">{f.concept}</span>
                              <span className="text-[11px] text-ink-muted">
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
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Search className="h-3 w-3" />
                                Lookup
                              </button>
                            )}
                          </div>
                          {f.evidence[0] && (
                            <p className="font-mono text-[11px] text-ink-muted">
                              {f.evidence[0].pageOrLine ? `[${f.evidence[0].pageOrLine}] ` : ''}“{f.evidence[0].exactText}”
                            </p>
                          )}
                          {f.codingQuestions.map((q, qIdx) => (
                            <p key={qIdx} className="text-[11px] text-amber-800 dark:text-amber-300">
                              Question: {q}
                            </p>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Limitations / Errors */}
              <div className="space-y-1 text-[11px] text-ink-muted">
                {aiResult.limitations.map((lim, i) => (
                  <p key={i}>{lim}</p>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Mode 2: Multi-Turn Grounded Patient Chart Chat */}
      {panelMode === 'chat' && (
        <div
          className={`flex flex-col transition-colors ${isDraggingChat ? 'ring-2 ring-inset ring-accent bg-accent-soft/20' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDraggingChat) setIsDraggingChat(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDraggingChat(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingChat(false);
            const dropped = Array.from(e.dataTransfer?.files ?? []);
            if (dropped.length > 0) void handleChatFiles(dropped);
          }}
        >
          <div className="max-h-[460px] min-h-[260px] overflow-y-auto p-4 space-y-4">
            {chatMessages.length === 0 ? (
              <div className="space-y-4 py-4">
                <div className="text-center space-y-1">
                  <MessageSquare className="mx-auto h-6 w-6 text-ink-muted" />
                  <p className="text-sm font-semibold text-ink">
                    {noteText.trim() ? 'Chat with this Patient Chart' : 'Chat with AI Coding Assistant'}
                  </p>
                  <p className="mx-auto max-w-md text-xs text-ink-muted">
                    {noteText.trim()
                      ? `Ask questions grounded in the current synthetic note${result ? ` and its ${result.codes.length} coded diagnos${result.codes.length === 1 ? 'is' : 'es'}` : ''}.`
                      : 'Ask any FY2027 ICD-10-CM, PDGM, OASIS, or coding guideline question—or load a note on the left for chart-grounded verification.'}
                    {jurisdiction === 'IN' ? ' US ICD-10-CM codes remain isolated.' : ' Referenced codes are checked against FY2027.'}
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(noteText.trim() ? STARTER_PROMPTS : GENERAL_STARTER_PROMPTS).map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => onSendChat(prompt)}
                      disabled={chatLoading}
                      className="rounded-lg border border-line bg-canvas px-3 py-2.5 text-left text-xs text-ink-secondary hover:border-accent hover:text-ink disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
                >
                  <div
                    className={
                      msg.role === 'user'
                        ? 'max-w-[85%] rounded-lg bg-accent px-3.5 py-2.5 text-xs leading-relaxed text-white whitespace-pre-wrap'
                        : 'w-full rounded-lg border border-line bg-canvas px-3.5 py-3 text-xs leading-relaxed text-ink space-y-2.5'
                    }
                  >
                    {msg.role === 'assistant' ? (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <div className="whitespace-pre-wrap text-ink">{msg.content}</div>
                          <button
                            type="button"
                            onClick={() => void copyText(msg.id, msg.content)}
                            title="Copy reply"
                            className="rounded p-1 text-ink-muted hover:bg-surface-muted hover:text-ink shrink-0 cursor-pointer"
                          >
                            {copiedKey === msg.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                          </button>
                        </div>

                        {msg.referencedCodes && msg.referencedCodes.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line pt-2 text-[11px]">
                            <span className="text-ink-muted font-medium">FY2027 refs:</span>
                            {msg.referencedCodes.map((ref) => (
                              <button
                                key={ref.code}
                                type="button"
                                onClick={() => onJumpToExplorer(ref.code)}
                                title={ref.shortDesc ?? 'Lookup in FY2027 Explorer'}
                                className="font-mono font-semibold text-accent-ink hover:underline cursor-pointer"
                              >
                                {ref.code}
                                <span
                                  className={`ml-1 font-sans text-[10px] font-medium ${
                                    ref.status === 'billable'
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                  }`}
                                >
                                  {ref.status === 'billable' ? 'billable' : ref.status === 'header_only' ? 'header' : 'unverified'}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}

                        {msg.actionItems && msg.actionItems.length > 0 && (
                          <div className="border-t border-line pt-2 space-y-1">
                            <p className="text-[11px] font-semibold text-ink-muted">Suggested next steps</p>
                            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-ink-secondary">
                              {msg.actionItems.map((item, i) => (
                                <li key={i}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {msg.followUpPrompts && msg.followUpPrompts.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2">
                            {msg.followUpPrompts.map((fp) => (
                              <button
                                key={fp}
                                type="button"
                                disabled={chatLoading}
                                onClick={() => onSendChat(fp)}
                                className="rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-ink-secondary hover:border-accent hover:text-ink disabled:opacity-50 cursor-pointer"
                              >
                                {fp}
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      msg.content
                    )}
                  </div>
                </div>
              ))
            )}

            {chatLoading && (
              <div className="flex justify-start">
                <div className="rounded-lg border border-line bg-canvas px-3.5 py-2.5 text-xs text-ink-muted">
                  Reviewing chart evidence...
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {chatError && (
            <div className="mx-4 mb-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-200">
              {chatError}
            </div>
          )}

          {attachProgress && (
            <div className="mx-3 mb-2 space-y-1 rounded-lg border border-line bg-canvas px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-ink-secondary">
                <span>{attachProgress.label}</span>
                <span className="font-mono tabular-nums">{attachProgress.percent}%</span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-surface-muted">
                <div
                  className="h-full bg-accent transition-[width] duration-150"
                  style={{ width: `${attachProgress.percent}%` }}
                />
              </div>
            </div>
          )}

          {attachError && (
            <div className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
              <span>{attachError}</span>
              <button
                type="button"
                onClick={() => setAttachError(null)}
                className="font-semibold underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <form onSubmit={handleSubmitChat} className="border-t border-line bg-canvas/40 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={chatFileInputRef}
                  type="file"
                  accept={ACCEPTED_DOC_EXTENSIONS}
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const selected = Array.from(e.target.files ?? []);
                    if (selected.length > 0) void handleChatFiles(selected);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => chatFileInputRef.current?.click()}
                  disabled={Boolean(attachProgress)}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Paperclip className="h-3 w-3" />
                  Upload PDF / OCR Image
                </button>
                <button
                  type="button"
                  onClick={() => void handleChatPasteButton()}
                  disabled={Boolean(attachProgress)}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ClipboardPaste className="h-3 w-3" />
                  Paste Text / Image
                </button>
              </div>
              <span className="text-[11px] text-ink-muted">
                {isDraggingChat ? 'Drop PDF, image, or text file' : 'Drop files or paste screenshots for local OCR'}
              </span>
            </div>

            <div className="flex items-end gap-2">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onPaste={handleChatTextareaPaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmitChat();
                  }
                }}
                rows={2}
                aria-label="Message AI coding assistant"
                placeholder={
                  noteText.trim()
                    ? 'Ask about code accuracy, missing diagnoses, sequencing, or paste/upload a PDF or screenshot...'
                    : 'Ask a coding question, paste a screenshot (OCR), or upload a PDF...'
                }
                className="flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={!draft.trim() || chatLoading || Boolean(attachProgress)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                {chatLoading ? 'Sending...' : 'Send'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
