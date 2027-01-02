import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Icd10CmIndexCore } from './icdIndexCore.ts';
import { runFullCodingPipeline, type PipelineResponse } from './pipeline.ts';
import { analyzeClinicalDocumentWithAi, type AiClinicalAnalysis } from './clinicalAi.ts';
import {
  evaluateApprovalPolicy,
  evaluateClientAuditor,
  type AiCandidateCoverage,
  type ApprovalPolicyEvaluation,
  type AuditorStatus,
  type ClientAuditorEvaluation,
} from './auditor.ts';
import type { CodedDiagnosis } from './pdgmEngine.ts';

export type ApprovalOutcome = 'approved' | 'approved_with_override' | 'rejected';
export type ApprovalDecision = 'approve' | 'approve_with_override' | 'reject';

export interface WorkflowRunRecord {
  workflowRunId: string;
  caseHash: string;
  patientRef: string;
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  createdAt: string;
  createdBy: string;
  coding: PipelineResponse;
  aiAnalysis: AiClinicalAnalysis;
  clientAudit: ClientAuditorEvaluation;
  approvalPolicy: ApprovalPolicyEvaluation;
}

export interface WorkflowApprovalRecord {
  id: string;
  workflowRunId: string | null;
  caseHash: string;
  patientRef: string;
  serviceDate: string;
  jurisdiction: 'US' | 'IN';
  outcome: ApprovalOutcome;
  auditorStatus: AuditorStatus;
  aiStatus: AiClinicalAnalysis['status'] | 'not_run';
  aiModel: string | null;
  candidateCoverage: AiCandidateCoverage | null;
  overrideReason?: string;
  reviewerNotes?: string;
  blockerReasons: string[];
  primaryCode: string | null;
  clinicalGroup: string;
  codeCount: number;
  queryCount: number;
  codes: CodedDiagnosis[];
  approvedBy: string;
  signedAt: string;
  noteExcerpt: string;
}

interface PersistedWorkflowState {
  runs: WorkflowRunRecord[];
  approvals: WorkflowApprovalRecord[];
}

const MAX_STORED_RUNS = 200;
const MAX_STORED_APPROVALS = 500;

function writeJsonAtomic(filePath: string, payload: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore chmod restrictions on virtual fs
  }
}

/**
 * Cryptographic SHA-256 hash binding a workflow run and approval record to the exact
 * normalized clinical note, jurisdiction, service date, and deterministic FY2027 code list.
 */
export function computeServerCaseHash(params: {
  noteText: string;
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  codes: string[];
}): string {
  const normalizedNote = params.noteText.replace(/\r\n/g, '\n').trim();
  const sortedCodes = [...new Set(params.codes.map((c) => c.trim().toUpperCase()))].sort().join(',');
  const payload = `${params.jurisdiction}\n${params.serviceDate}\n${sortedCodes}\n${normalizedNote}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export class WorkflowStore {
  private readonly filePath: string;
  private state: PersistedWorkflowState;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'workflow-store.json');
    this.state = this.load();
  }

  private load(): PersistedWorkflowState {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { runs: [], approvals: [] };
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedWorkflowState>;
      return {
        runs: Array.isArray(parsed.runs) ? parsed.runs.slice(0, MAX_STORED_RUNS) : [],
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals.slice(0, MAX_STORED_APPROVALS) : [],
      };
    } catch {
      return { runs: [], approvals: [] };
    }
  }

  private persist() {
    writeJsonAtomic(this.filePath, this.state);
  }

  saveRun(run: WorkflowRunRecord): WorkflowRunRecord {
    this.state.runs = [run, ...this.state.runs.filter((r) => r.workflowRunId !== run.workflowRunId)].slice(
      0,
      MAX_STORED_RUNS,
    );
    this.persist();
    return run;
  }

  getRun(workflowRunId: string): WorkflowRunRecord | null {
    return this.state.runs.find((r) => r.workflowRunId === workflowRunId) ?? null;
  }

  recordApproval(approval: WorkflowApprovalRecord): WorkflowApprovalRecord {
    this.state.approvals = [approval, ...this.state.approvals].slice(0, MAX_STORED_APPROVALS);
    this.persist();
    return approval;
  }

  listApprovals(): WorkflowApprovalRecord[] {
    return this.state.approvals;
  }

  deleteApproval(id: string): boolean {
    const before = this.state.approvals.length;
    this.state.approvals = this.state.approvals.filter((a) => a.id !== id);
    if (this.state.approvals.length === before) return false;
    this.persist();
    return true;
  }

  clearApprovals(): void {
    this.state.approvals = [];
    this.persist();
  }
}

export interface RunWorkflowInput {
  noteText: string;
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  patientRef: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  pageCount: number;
  createdBy: string;
}

/**
 * Orchestrates Stages 1 → 2 → 3 atomically on the server:
 *   1) Local deterministic CDC FY2027 coding + Tabular XML + PDGM sequencing
 *   2) Candidate-level Gemini verification bound to the exact candidate list
 *   3) Fail-closed Client Auditor + Approval Policy evaluation
 * Persists a verifiable WorkflowRunRecord keyed by workflowRunId and SHA-256 caseHash.
 */
export async function executeReviewWorkflow(
  icdIndex: Icd10CmIndexCore,
  store: WorkflowStore,
  input: RunWorkflowInput,
): Promise<WorkflowRunRecord> {
  const coding = runFullCodingPipeline(icdIndex, {
    noteText: input.noteText,
    jurisdiction: input.jurisdiction,
    serviceDate: input.serviceDate,
    patientRef: input.patientRef,
    sourceType: input.sourceType,
    pageCount: input.pageCount,
  });

  const caseHash = computeServerCaseHash({
    noteText: input.noteText,
    jurisdiction: input.jurisdiction,
    serviceDate: input.serviceDate,
    codes: coding.codes.map((c) => c.code),
  });

  let aiAnalysis: AiClinicalAnalysis;
  if (input.jurisdiction === 'IN') {
    aiAnalysis = {
      provider: 'gemini',
      model: process.env.CLINICAL_AI_MODEL?.trim() || 'gemini-helium',
      status: 'unconfigured',
      overallVerdict: 'needs_review',
      summary: 'India mode active — US ICD-10-CM verification is isolated from WHO ICD-11 workflows.',
      codeVerifications: [],
      issues: [],
      suggestions: [],
      findings: [],
      limitations: ['US ICD-10-CM AI code verification is paused in India WHO ICD-11 mode.'],
      elapsedMs: 0,
    };
  } else {
    aiAnalysis = await analyzeClinicalDocumentWithAi(input.noteText, {
      localCodes: coding.codes.map((c) => ({
        code: c.code,
        description: c.description,
        role: c.role,
        method: c.method,
        verbatimQuote: c.verbatimQuote,
        rationale: c.rationale,
      })),
      localDescriptions: coding.codes.map((c) => `${c.code} ${c.description}`),
      tabularIssues: coding.tabularValidationIssues,
      jurisdiction: input.jurisdiction,
      icdIndex,
    });
  }

  const clientAudit = evaluateClientAuditor({
    jurisdiction: coding.jurisdiction,
    codes: coding.codes,
    tabularValidationIssues: coding.tabularValidationIssues,
    clinicianQueryCount: coding.clinicianQueries.length,
    questionableEncounterWarning: coding.pdgmAnalysis.questionableEncounterWarning,
    aiResult: input.jurisdiction === 'IN' ? null : aiAnalysis,
  });

  const approvalPolicy = evaluateApprovalPolicy({
    jurisdiction: coding.jurisdiction,
    codes: coding.codes,
    tabularValidationIssues: coding.tabularValidationIssues,
    clientAudit,
  });

  const record: WorkflowRunRecord = {
    workflowRunId: `wf-${crypto.randomUUID()}`,
    caseHash,
    patientRef: input.patientRef.trim() || 'SYN-CHART',
    jurisdiction: input.jurisdiction,
    serviceDate: input.serviceDate,
    createdAt: new Date().toISOString(),
    createdBy: input.createdBy,
    coding: {
      ...coding,
      auditorStatus: clientAudit.status,
      auditorSummary: clientAudit.summary,
    },
    aiAnalysis,
    clientAudit,
    approvalPolicy,
  };

  return store.saveRun(record);
}

export interface ApprovalAttemptInput {
  workflowRunId?: string;
  noteText: string;
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  patientRef: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  pageCount: number;
  decision: ApprovalDecision;
  overrideReason?: string;
  reviewerNotes?: string;
  approvedBy: string;
}

export interface ApprovalAttemptResult {
  ok: boolean;
  httpStatus: number;
  error?: string;
  approval?: WorkflowApprovalRecord;
  clientAudit?: ClientAuditorEvaluation;
  approvalPolicy?: ApprovalPolicyEvaluation;
}

/**
 * Server-authoritative Human Approval Gate (Stage 4).
 * Re-runs deterministic coding from noteText, matches stored workflowRunId against SHA-256
 * caseHash (never trusting client-submitted AI verdicts), enforces fail-closed Client Auditor
 * and override rationale requirements, and persists an immutable audit record.
 */
export function submitWorkflowApproval(
  icdIndex: Icd10CmIndexCore,
  store: WorkflowStore,
  input: ApprovalAttemptInput,
): ApprovalAttemptResult {
  const coding = runFullCodingPipeline(icdIndex, {
    noteText: input.noteText,
    jurisdiction: input.jurisdiction,
    serviceDate: input.serviceDate,
    patientRef: input.patientRef,
    sourceType: input.sourceType,
    pageCount: input.pageCount,
  });

  const currentCaseHash = computeServerCaseHash({
    noteText: input.noteText,
    jurisdiction: input.jurisdiction,
    serviceDate: input.serviceDate,
    codes: coding.codes.map((c) => c.code),
  });

  const storedRun = input.workflowRunId ? store.getRun(input.workflowRunId) : null;

  // Reject stale verification when the caller presents a runId bound to a different note/code set
  if (input.workflowRunId && storedRun && storedRun.caseHash !== currentCaseHash) {
    return {
      ok: false,
      httpStatus: 409,
      error: 'The clinical note, date, or code set changed after AI verification. Re-run Full Review before approving.',
    };
  }

  const matchedRun = storedRun && storedRun.caseHash === currentCaseHash ? storedRun : null;
  const aiResult = matchedRun ? matchedRun.aiAnalysis : null;

  const clientAudit = evaluateClientAuditor({
    jurisdiction: coding.jurisdiction,
    codes: coding.codes,
    tabularValidationIssues: coding.tabularValidationIssues,
    clinicianQueryCount: coding.clinicianQueries.length,
    questionableEncounterWarning: coding.pdgmAnalysis.questionableEncounterWarning,
    aiResult,
  });

  const approvalPolicy = evaluateApprovalPolicy({
    jurisdiction: coding.jurisdiction,
    codes: coding.codes,
    tabularValidationIssues: coding.tabularValidationIssues,
    clientAudit,
  });

  const overrideReason = (input.overrideReason ?? '').trim().slice(0, 1000);
  const reviewerNotes = (input.reviewerNotes ?? '').trim().slice(0, 1000);

  // Human rejection is always permitted and recorded in the audit trail
  if (input.decision === 'reject') {
    const approval = store.recordApproval({
      id: `apr-${crypto.randomUUID()}`,
      workflowRunId: matchedRun?.workflowRunId ?? null,
      caseHash: currentCaseHash,
      patientRef: input.patientRef.trim() || 'SYN-CHART',
      serviceDate: input.serviceDate,
      jurisdiction: input.jurisdiction,
      outcome: 'rejected',
      auditorStatus: clientAudit.status,
      aiStatus: aiResult?.status ?? 'not_run',
      aiModel: aiResult?.model ?? null,
      candidateCoverage: clientAudit.coverage,
      overrideReason: overrideReason || undefined,
      reviewerNotes: reviewerNotes || undefined,
      blockerReasons: clientAudit.reasons,
      primaryCode: coding.pdgmAnalysis.primaryCode,
      clinicalGroup: coding.pdgmAnalysis.clinicalGroup,
      codeCount: coding.codes.length,
      queryCount: coding.clinicianQueries.length,
      codes: coding.codes,
      approvedBy: input.approvedBy,
      signedAt: new Date().toISOString(),
      noteExcerpt: input.noteText.trim().slice(0, 200),
    });
    return { ok: true, httpStatus: 201, approval, clientAudit, approvalPolicy };
  }

  if (approvalPolicy.mode === 'india_isolation') {
    return {
      ok: false,
      httpStatus: 400,
      error: 'US ICD-10-CM approval is disabled in India WHO ICD-11 mode.',
      clientAudit,
      approvalPolicy,
    };
  }

  if (approvalPolicy.mode === 'hard_blocked') {
    return {
      ok: false,
      httpStatus: 422,
      error: `Cannot approve chart with hard coding error(s): ${approvalPolicy.hardBlockReasons.join(' ')}`,
      clientAudit,
      approvalPolicy,
    };
  }

  if (input.decision === 'approve') {
    if (!approvalPolicy.canApproveCleanly) {
      return {
        ok: false,
        httpStatus: 409,
        error:
          clientAudit.status === 'pending_ai_verification'
            ? 'Clean approval requires completed 1:1 Gemini verification. Run Full Review first, or submit an explicit override with rationale.'
            : `Clean approval blocked (${clientAudit.status}): ${clientAudit.summary}`,
        clientAudit,
        approvalPolicy,
      };
    }

    const approval = store.recordApproval({
      id: `apr-${crypto.randomUUID()}`,
      workflowRunId: matchedRun?.workflowRunId ?? null,
      caseHash: currentCaseHash,
      patientRef: input.patientRef.trim() || 'SYN-CHART',
      serviceDate: input.serviceDate,
      jurisdiction: input.jurisdiction,
      outcome: 'approved',
      auditorStatus: clientAudit.status,
      aiStatus: aiResult?.status ?? 'not_run',
      aiModel: aiResult?.model ?? null,
      candidateCoverage: clientAudit.coverage,
      reviewerNotes: reviewerNotes || undefined,
      blockerReasons: [],
      primaryCode: coding.pdgmAnalysis.primaryCode,
      clinicalGroup: coding.pdgmAnalysis.clinicalGroup,
      codeCount: coding.codes.length,
      queryCount: coding.clinicianQueries.length,
      codes: coding.codes,
      approvedBy: input.approvedBy,
      signedAt: new Date().toISOString(),
      noteExcerpt: input.noteText.trim().slice(0, 200),
    });
    return { ok: true, httpStatus: 201, approval, clientAudit, approvalPolicy };
  }

  // decision === 'approve_with_override'
  if (overrideReason.length < approvalPolicy.minOverrideChars) {
    return {
      ok: false,
      httpStatus: 400,
      error: `Override rationale must be at least ${approvalPolicy.minOverrideChars} characters describing why this chart is approved despite pending/blocked checks.`,
      clientAudit,
      approvalPolicy,
    };
  }

  const approval = store.recordApproval({
    id: `apr-${crypto.randomUUID()}`,
    workflowRunId: matchedRun?.workflowRunId ?? null,
    caseHash: currentCaseHash,
    patientRef: input.patientRef.trim() || 'SYN-CHART',
    serviceDate: input.serviceDate,
    jurisdiction: input.jurisdiction,
    outcome: 'approved_with_override',
    auditorStatus: clientAudit.status,
    aiStatus: aiResult?.status ?? 'not_run',
    aiModel: aiResult?.model ?? null,
    candidateCoverage: clientAudit.coverage,
    overrideReason,
    reviewerNotes: reviewerNotes || undefined,
    blockerReasons: clientAudit.reasons,
    primaryCode: coding.pdgmAnalysis.primaryCode,
    clinicalGroup: coding.pdgmAnalysis.clinicalGroup,
    codeCount: coding.codes.length,
    queryCount: coding.clinicianQueries.length,
    codes: coding.codes,
    approvedBy: input.approvedBy,
    signedAt: new Date().toISOString(),
    noteExcerpt: input.noteText.trim().slice(0, 200),
  });
  return { ok: true, httpStatus: 201, approval, clientAudit, approvalPolicy };
}
