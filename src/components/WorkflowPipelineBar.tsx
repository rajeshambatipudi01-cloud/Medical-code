import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  AiClinicalAnalysis,
  ApprovalPolicyEvaluation,
  ClientAuditorEvaluation,
  CodingResponse,
  SignedReview,
} from '../types.ts';

interface WorkflowPipelineBarProps {
  loadingCode: boolean;
  loadingWorkflow: boolean;
  result: CodingResponse | null;
  aiResult: AiClinicalAnalysis | null;
  clientAudit: ClientAuditorEvaluation | null;
  approvalPolicy: ApprovalPolicyEvaluation | null;
  signedReceipt: SignedReview | null;
  isStale: boolean;
  caseHashShort: string | null;
  onRunFullReview: () => void;
  onOpenApproval: () => void;
}

type StageTone = 'idle' | 'active' | 'done' | 'warn' | 'error';

function toneIcon(tone: StageTone, loading = false) {
  if (loading) return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />;
  if (tone === 'done') return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (tone === 'warn') return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  if (tone === 'error') return <ShieldAlert className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />;
  if (tone === 'active') return <Circle className="h-4 w-4 shrink-0 text-accent" />;
  return <Circle className="h-4 w-4 shrink-0 text-ink-muted/60" />;
}

function toneTextClass(tone: StageTone) {
  if (tone === 'done') return 'text-emerald-700 dark:text-emerald-400';
  if (tone === 'warn') return 'text-amber-700 dark:text-amber-400';
  if (tone === 'error') return 'text-red-700 dark:text-red-400';
  if (tone === 'active') return 'text-accent-ink';
  return 'text-ink-muted';
}

export function WorkflowPipelineBar({
  loadingCode,
  loadingWorkflow,
  result,
  aiResult,
  clientAudit,
  approvalPolicy,
  signedReceipt,
  isStale,
  caseHashShort,
  onRunFullReview,
  onOpenApproval,
}: WorkflowPipelineBarProps) {
  // Stage 1: Local deterministic FY2027 coding
  let s1Tone: StageTone = 'idle';
  let s1Sub = 'Not run yet';
  if (loadingCode || (loadingWorkflow && !result)) {
    s1Tone = 'active';
    s1Sub = 'Running FY2027 rules...';
  } else if (isStale && result) {
    s1Tone = 'warn';
    s1Sub = 'Note modified — stale';
  } else if (result) {
    const hardErrors = (result.tabularValidationIssues ?? []).filter((i) => i.severity === 'error').length;
    if (result.codes.length === 0 || hardErrors > 0) {
      s1Tone = 'error';
      s1Sub = result.codes.length === 0 ? '0 billable codes' : `${hardErrors} Excludes1 error${hardErrors === 1 ? '' : 's'}`;
    } else {
      s1Tone = 'done';
      s1Sub = `${result.codes.length} code${result.codes.length === 1 ? '' : 's'} · ${result.clinicianQueries.length} quer${result.clinicianQueries.length === 1 ? 'y' : 'ies'}`;
    }
  }

  // Stage 2: Candidate-level Gemini verification
  let s2Tone: StageTone = 'idle';
  let s2Sub = 'Awaiting review';
  if (loadingWorkflow) {
    s2Tone = 'active';
    s2Sub = 'Verifying candidates...';
  } else if (isStale && aiResult) {
    s2Tone = 'warn';
    s2Sub = 'Stale — re-run required';
  } else if (aiResult) {
    if (aiResult.status !== 'completed') {
      s2Tone = 'error';
      s2Sub =
        aiResult.status === 'unconfigured'
          ? 'Unconfigured (no key)'
          : aiResult.status === 'unavailable'
            ? 'Outage / unavailable'
            : 'Invalid response';
    } else {
      const cov = aiResult.candidateCoverage;
      if (cov && cov.missingCodes.length > 0) {
        s2Tone = 'error';
        s2Sub = `Incomplete (${cov.verifiedCount}/${cov.expectedCount})`;
      } else if (cov && cov.unsupportedCount > 0) {
        s2Tone = 'error';
        s2Sub = `${cov.unsupportedCount} unsupported`;
      } else if (cov && cov.needsReviewCount > 0) {
        s2Tone = 'warn';
        s2Sub = `${cov.supportedCount}/${cov.expectedCount} supported`;
      } else if (cov && cov.allSupported) {
        s2Tone = 'done';
        s2Sub = `${cov.verifiedCount}/${cov.expectedCount} verified`;
      } else {
        s2Tone = 'done';
        s2Sub = 'Completed';
      }
    }
  }

  // Stage 3: Fail-closed Client Auditor
  let s3Tone: StageTone = 'idle';
  let s3Sub = 'Not evaluated';
  if (loadingWorkflow || loadingCode) {
    s3Tone = 'active';
    s3Sub = 'Pending stage 2...';
  } else if (isStale && result) {
    s3Tone = 'warn';
    s3Sub = 'Invalidated by edit';
  } else if (clientAudit) {
    if (clientAudit.status === 'ready') {
      s3Tone = 'done';
      s3Sub = 'Ready for approval';
    } else if (clientAudit.status === 'blocked') {
      s3Tone = 'error';
      s3Sub = 'Blocked (fail-closed)';
    } else if (clientAudit.status === 'review_queries') {
      s3Tone = 'warn';
      s3Sub = 'Review required';
    } else if (clientAudit.status === 'pending_ai_verification') {
      s3Tone = 'warn';
      s3Sub = 'Pending AI audit';
    } else {
      s3Tone = 'idle';
      s3Sub = 'India isolation';
    }
  }

  // Stage 4: Human Approval
  let s4Tone: StageTone = 'idle';
  let s4Sub = 'Waiting';
  if (signedReceipt && !isStale) {
    if (signedReceipt.outcome === 'approved') {
      s4Tone = 'done';
      s4Sub = `Approved · ${signedReceipt.approvedBy ?? 'coder'}`;
    } else if (signedReceipt.outcome === 'approved_with_override') {
      s4Tone = 'warn';
      s4Sub = `Override · ${signedReceipt.approvedBy ?? 'coder'}`;
    } else if (signedReceipt.outcome === 'rejected') {
      s4Tone = 'error';
      s4Sub = `Rejected · ${signedReceipt.approvedBy ?? 'coder'}`;
    } else {
      s4Tone = 'done';
      s4Sub = 'Signed off';
    }
  } else if (isStale && result) {
    s4Tone = 'warn';
    s4Sub = 'Re-verify to approve';
  } else if (approvalPolicy) {
    if (approvalPolicy.mode === 'clean_allowed') {
      s4Tone = 'active';
      s4Sub = 'Clean sign-off ready';
    } else if (approvalPolicy.mode === 'hard_blocked') {
      s4Tone = 'error';
      s4Sub = 'Locked (hard error)';
    } else if (approvalPolicy.mode === 'override_required') {
      s4Tone = 'warn';
      s4Sub = 'Override required';
    }
  }

  const stages: Array<{ step: number; label: string; sub: string; tone: StageTone; loading: boolean }> = [
    { step: 1, label: 'Local FY2027', sub: s1Sub, tone: s1Tone, loading: loadingCode || (loadingWorkflow && !result) },
    { step: 2, label: 'Gemini Verify', sub: s2Sub, tone: s2Tone, loading: loadingWorkflow },
    { step: 3, label: 'Client Auditor', sub: s3Sub, tone: s3Tone, loading: false },
    { step: 4, label: 'Human Approval', sub: s4Sub, tone: s4Tone, loading: false },
  ];

  return (
    <div className="rounded-xl border border-line bg-surface overflow-hidden">
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-line">
        {stages.map((st) => (
          <div key={st.step} className="px-3.5 py-2.5">
            <div className="flex items-center gap-1.5">
              {toneIcon(st.tone, st.loading)}
              <span className="text-[11px] font-semibold text-ink truncate">
                {st.step}. {st.label}
              </span>
            </div>
            <p className={`mt-0.5 pl-5 text-[11px] truncate tabular-nums ${toneTextClass(st.tone)}`}>{st.sub}</p>
          </div>
        ))}
      </div>

      {(isStale && result) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-amber-50/70 dark:bg-amber-950/30 px-4 py-2 text-[11px] text-amber-800 dark:text-amber-200">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            Chart text, date, or jurisdiction changed — previous AI verification and approval eligibility are invalidated.
          </span>
          <button
            type="button"
            onClick={onRunFullReview}
            disabled={loadingWorkflow}
            className="font-semibold underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            Re-run Full Review
          </button>
        </div>
      )}

      {signedReceipt && !isStale && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-[11px] ${
            signedReceipt.outcome === 'approved'
              ? 'bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
              : signedReceipt.outcome === 'rejected'
                ? 'bg-red-50/70 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                : 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
            {signedReceipt.outcome === 'approved' ? (
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            ) : signedReceipt.outcome === 'rejected' ? (
              <XCircle className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <UserCheck className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="font-semibold">
              {signedReceipt.outcome === 'approved'
                ? 'Approved cleanly'
                : signedReceipt.outcome === 'rejected'
                  ? 'Rejected / returned'
                  : 'Approved with override'}
            </span>
            <span aria-hidden="true">·</span>
            <span>by {signedReceipt.approvedBy ?? 'coder'}</span>
            {signedReceipt.caseHash && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">hash {signedReceipt.caseHash.slice(0, 10)}</span>
              </>
            )}
            {signedReceipt.overrideReason && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate max-w-[320px]">“{signedReceipt.overrideReason}”</span>
              </>
            )}
          </div>
          {caseHashShort && (
            <button
              type="button"
              onClick={onOpenApproval}
              className="font-medium underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Record new decision
            </button>
          )}
        </div>
      )}
    </div>
  );
}
