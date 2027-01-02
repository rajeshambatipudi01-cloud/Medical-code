export type AuditorStatus =
  | 'ready'
  | 'pending_ai_verification'
  | 'review_queries'
  | 'blocked'
  | 'india_isolation';

export type AiVerificationVerdict =
  | 'supported'
  | 'needs_specificity'
  | 'questionable'
  | 'unsupported'
  | 'unverified';

export interface AiCandidateCoverage {
  expectedCount: number;
  verifiedCount: number;
  supportedCount: number;
  needsReviewCount: number;
  unsupportedCount: number;
  missingCodes: string[];
  conflictingCodes: string[];
  extraCodes: string[];
  complete: boolean;
  allSupported: boolean;
}

export interface EvidenceSummary {
  total: number;
  verified: number;
  partial: number;
  missing: number;
}

export interface ClientAuditorEvaluation {
  status: AuditorStatus;
  canSignOffCleanly: boolean;
  requiresOverride: boolean;
  summary: string;
  reasons: string[];
  coverage: AiCandidateCoverage | null;
  evidenceSummary: EvidenceSummary;
}

export interface MinimalCode {
  code: string;
  billable: boolean;
  evidenceStatus?: 'verified' | 'partial' | 'missing_evidence';
}

export interface MinimalTabularIssue {
  severity: 'error' | 'warning' | 'info';
  ruleType: string;
  code: string;
}

export interface MinimalAiVerification {
  code: string;
  verdict: AiVerificationVerdict;
  reason: string;
  evidenceQuote: string;
  suggestion: string;
  quoteVerified?: boolean;
}

export interface MinimalAiIssue {
  severity: 'high' | 'medium' | 'low';
  title: string;
}

export interface MinimalAiAnalysis {
  status: 'completed' | 'unconfigured' | 'unavailable' | 'invalid_response';
  codeVerifications?: MinimalAiVerification[];
  issues?: MinimalAiIssue[];
  candidateCoverage?: AiCandidateCoverage;
}

const VERDICT_STRICTNESS: Record<AiVerificationVerdict, number> = {
  supported: 0,
  needs_specificity: 1,
  questionable: 2,
  unverified: 3,
  unsupported: 4,
};

/**
 * Reconciles AI candidate-level verifications against the exact expected candidate code list.
 * Fails closed: any omitted candidate code is explicitly inserted as `unverified`, and
 * duplicate entries with differing verdicts always resolve to the strictest verdict.
 */
export function reconcileCandidateVerifications(
  expectedCodesRaw: string[],
  rawVerifications: MinimalAiVerification[],
): { verifications: MinimalAiVerification[]; coverage: AiCandidateCoverage } {
  const expectedSet = new Set(expectedCodesRaw.map((c) => c.trim().toUpperCase()).filter(Boolean));
  const byCode = new Map<string, MinimalAiVerification>();
  const conflictingSet = new Set<string>();
  const extraSet = new Set<string>();

  for (const item of rawVerifications) {
    const code = item.code.trim().toUpperCase();
    if (!code) continue;
    if (!expectedSet.has(code)) {
      extraSet.add(code);
      continue;
    }
    const existing = byCode.get(code);
    if (!existing) {
      byCode.set(code, { ...item, code });
    } else {
      if (existing.verdict !== item.verdict) {
        conflictingSet.add(code);
      }
      if (VERDICT_STRICTNESS[item.verdict] > VERDICT_STRICTNESS[existing.verdict]) {
        byCode.set(code, { ...item, code });
      }
    }
  }

  const verifications: MinimalAiVerification[] = [];
  const missingCodes: string[] = [];
  let supportedCount = 0;
  let needsReviewCount = 0;
  let unsupportedCount = 0;

  for (const code of expectedSet) {
    const found = byCode.get(code);
    if (!found || found.verdict === 'unverified') {
      missingCodes.push(code);
      verifications.push(
        found ?? {
          code,
          verdict: 'unverified',
          reason: 'Missing from Gemini candidate verification response (fail-closed — manual review required).',
          evidenceQuote: '',
          suggestion: 'Re-run AI Audit or verify this code directly against the clinical note before sign-off.',
        },
      );
      continue;
    }
    verifications.push(found);
    if (found.verdict === 'supported') supportedCount += 1;
    else if (found.verdict === 'unsupported') unsupportedCount += 1;
    else if (found.verdict === 'needs_specificity' || found.verdict === 'questionable') needsReviewCount += 1;
  }

  const expectedCount = expectedSet.size;
  const verifiedCount = expectedCount - missingCodes.length;
  const complete = expectedCount > 0 && missingCodes.length === 0;
  const allSupported = complete && supportedCount === expectedCount && needsReviewCount === 0 && unsupportedCount === 0;

  return {
    verifications,
    coverage: {
      expectedCount,
      verifiedCount,
      supportedCount,
      needsReviewCount,
      unsupportedCount,
      missingCodes,
      conflictingCodes: [...conflictingSet],
      extraCodes: [...extraSet],
      complete,
      allSupported,
    },
  };
}

/**
 * Shared fail-closed Client Auditor used by both server pipeline and UI.
 * Never returns 'ready' when codes are empty, errors exist, AI audit has not run,
 * AI audit failed/timed out/is unconfigured, or any candidate code lacks a 'supported' verdict.
 */
export function evaluateClientAuditor(params: {
  jurisdiction: 'US' | 'IN';
  codes: MinimalCode[];
  tabularValidationIssues: MinimalTabularIssue[];
  clinicianQueryCount: number;
  questionableEncounterWarning?: boolean;
  aiResult?: MinimalAiAnalysis | null;
}): ClientAuditorEvaluation {
  const emptyEvidence: EvidenceSummary = { total: 0, verified: 0, partial: 0, missing: 0 };
  if (params.jurisdiction === 'IN') {
    return {
      status: 'india_isolation',
      canSignOffCleanly: false,
      requiresOverride: true,
      summary: 'India mode active — US ICD-10-CM codes are withheld.',
      reasons: ['US ICD-10-CM verification is isolated from India WHO ICD-11 workflows.'],
      coverage: null,
      evidenceSummary: emptyEvidence,
    };
  }

  const evidenceSummary: EvidenceSummary = {
    total: params.codes.length,
    verified: params.codes.filter((c) => c.evidenceStatus === 'verified').length,
    partial: params.codes.filter((c) => c.evidenceStatus === 'partial').length,
    missing: params.codes.filter((c) => !c.evidenceStatus || c.evidenceStatus === 'missing_evidence').length,
  };

  const blockers: string[] = [];
  const warnings: string[] = [];

  if (params.codes.length === 0) {
    blockers.push('No active FY2027 billable diagnoses were extracted from the note.');
  }

  const nonBillable = params.codes.filter((c) => !c.billable).map((c) => c.code);
  if (nonBillable.length > 0) {
    blockers.push(`Non-billable code(s) present: ${nonBillable.join(', ')}.`);
  }

  const missingEvidenceCodes = params.codes
    .filter((c) => !c.evidenceStatus || c.evidenceStatus === 'missing_evidence')
    .map((c) => c.code);
  if (missingEvidenceCodes.length > 0) {
    warnings.push(`Missing or unvalidated source evidence for ${missingEvidenceCodes.join(', ')} — human review required.`);
  }
  const partialEvidenceCodes = params.codes.filter((c) => c.evidenceStatus === 'partial').map((c) => c.code);
  if (partialEvidenceCodes.length > 0) {
    warnings.push(`Incomplete combination-rule evidence for ${partialEvidenceCodes.join(', ')} — verify all linked clauses.`);
  }

  const excludesErrors = params.tabularValidationIssues.filter((i) => i.severity === 'error');
  if (excludesErrors.length > 0) {
    blockers.push(`${excludesErrors.length} Excludes1 / Tabular XML error(s) must be resolved.`);
  }

  const tabularWarnings = params.tabularValidationIssues.filter((i) => i.severity === 'warning');
  if (tabularWarnings.length > 0) {
    warnings.push(`${tabularWarnings.length} Tabular XML rule warning(s) require review.`);
  }

  if (params.clinicianQueryCount > 0) {
    warnings.push(`${params.clinicianQueryCount} open specificity quer${params.clinicianQueryCount === 1 ? 'y' : 'ies'} recommended.`);
  }

  if (params.questionableEncounterWarning) {
    warnings.push('PDGM questionable encounter warning — verify primary focus of care (M1021).');
  }

  const ai = params.aiResult ?? null;
  let coverage: AiCandidateCoverage | null = null;

  if (!ai) {
    if (blockers.length > 0) {
      return {
        status: 'blocked',
        canSignOffCleanly: false,
        requiresOverride: true,
        summary: blockers[0],
        reasons: [...blockers, ...warnings],
        coverage: null,
        evidenceSummary,
      };
    }
    return {
      status: warnings.length > 0 ? 'review_queries' : 'pending_ai_verification',
      canSignOffCleanly: false,
      requiresOverride: true,
      summary:
        warnings.length > 0
          ? `${warnings.length} review item(s) detected — run candidate-level AI Audit before sign-off.`
          : `Deterministic FY2027 checks passed for ${params.codes.length} code${params.codes.length === 1 ? '' : 's'} — run AI Audit to verify each candidate before sign-off.`,
      reasons: [...warnings, 'Candidate-level AI verification has not been run yet.'],
      coverage: null,
      evidenceSummary,
    };
  }

  // AI result exists — fail closed on any outage, unconfigured key, or malformed response
  if (ai.status !== 'completed') {
    blockers.push(
      ai.status === 'unconfigured'
        ? 'AI verification is unconfigured (missing server API key) — fail-closed gate active.'
        : ai.status === 'unavailable'
          ? 'AI verification service was unavailable or timed out — outage cannot be treated as safe.'
          : 'AI verification returned an incomplete or invalid response — fail-closed gate active.',
    );
  } else {
    const reconciled = reconcileCandidateVerifications(
      params.codes.map((c) => c.code),
      ai.codeVerifications ?? [],
    );
    coverage = reconciled.coverage;

    if (coverage.missingCodes.length > 0) {
      blockers.push(
        `AI verification is incomplete: missing verdict for ${coverage.missingCodes.join(', ')}.`,
      );
    }
    if (coverage.unsupportedCount > 0) {
      const bad = reconciled.verifications.filter((v) => v.verdict === 'unsupported').map((v) => v.code);
      blockers.push(`AI flagged unsupported code(s): ${bad.join(', ')}.`);
    }
    if (coverage.conflictingCodes.length > 0) {
      warnings.push(`AI returned conflicting verdicts for ${coverage.conflictingCodes.join(', ')} (strictest verdict applied).`);
    }
    if (coverage.needsReviewCount > 0) {
      const rev = reconciled.verifications
        .filter((v) => v.verdict === 'needs_specificity' || v.verdict === 'questionable')
        .map((v) => v.code);
      warnings.push(`AI flagged ${rev.join(', ')} for specificity or accuracy review.`);
    }
    const unverifiedAiQuotes = reconciled.verifications
      .filter((v) => v.verdict === 'supported' && v.quoteVerified !== true)
      .map((v) => v.code);
    if (unverifiedAiQuotes.length > 0) {
      warnings.push(`AI quote(s) not verified verbatim in note for ${unverifiedAiQuotes.join(', ')} — manual review required.`);
    }
    const highIssues = (ai.issues ?? []).filter((i) => i.severity === 'high');
    if (highIssues.length > 0) {
      blockers.push(`${highIssues.length} high-severity AI audit issue(s) require resolution.`);
    }
    if (!coverage.complete && coverage.missingCodes.length === 0) {
      blockers.push('AI candidate verification coverage is incomplete — fail-closed gate active.');
    }
    if (!coverage.allSupported && blockers.length === 0 && warnings.length === 0) {
      blockers.push('Not all candidate codes received a supported AI verdict — fail-closed gate active.');
    }
  }

  if (blockers.length > 0) {
    return {
      status: 'blocked',
      canSignOffCleanly: false,
      requiresOverride: true,
      summary: blockers[0],
      reasons: [...blockers, ...warnings],
      coverage,
      evidenceSummary,
    };
  }

  if (warnings.length > 0) {
    return {
      status: 'review_queries',
      canSignOffCleanly: false,
      requiresOverride: true,
      summary: `${warnings.length} review item(s) remain before clean sign-off.`,
      reasons: warnings,
      coverage,
      evidenceSummary,
    };
  }

  // Final belt-and-suspenders gate: never pass without complete evidence validation
  if (evidenceSummary.total === 0 || evidenceSummary.verified < evidenceSummary.total) {
    return {
      status: 'review_queries',
      canSignOffCleanly: false,
      requiresOverride: true,
      summary: 'Evidence validation is incomplete — human review required.',
      reasons: ['Every assigned code must pass verbatim evidence verification before clean approval.'],
      coverage,
      evidenceSummary,
    };
  }

  return {
    status: 'ready',
    canSignOffCleanly: true,
    requiresOverride: false,
    summary: `All ${params.codes.length} candidate FY2027 code${params.codes.length === 1 ? '' : 's'} passed deterministic rules, evidence traceability, and 1:1 AI verification.`,
    reasons: [],
    coverage,
    evidenceSummary,
  };
}

export type ApprovalMode = 'clean_allowed' | 'override_required' | 'hard_blocked' | 'india_isolation';

export interface ApprovalPolicyEvaluation {
  mode: ApprovalMode;
  canApproveCleanly: boolean;
  canApproveWithOverride: boolean;
  canReject: boolean;
  minOverrideChars: number;
  hardBlockReasons: string[];
  headline: string;
}

/**
 * Pure deterministic input fingerprint used by the browser to detect immediately
 * when the clinical note, jurisdiction, or service date has changed since the last
 * coding/AI verification run (server additionally computes cryptographic SHA-256).
 */
export function computeWorkflowInputKey(params: {
  noteText: string;
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
}): string {
  const normalized = `${params.jurisdiction}|${params.serviceDate}|${params.noteText.replace(/\r\n/g, '\n').trim()}`;
  let h1 = 0xdeadbeef ^ normalized.length;
  let h2 = 0x41c6ce57 ^ normalized.length;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}-${normalized.length}`;
}

/**
 * Shared human approval gate policy used by both the server POST /api/workflow/approve
 * endpoint and the workbench UI.
 *
 * - Hard structural errors (0 codes, non-billable header codes, Excludes1 conflicts)
 *   cannot be approved even with an override — they must be corrected first.
 * - AI outages, unconfigured key, incomplete coverage, unsupported verdicts, or high AI
 *   issues block clean approval and require an explicit documented override (min 20 chars).
 * - Open clinician queries or pending AI verification require an override (min 15 chars).
 * - Only status === 'ready' permits clean one-click human approval.
 */
export function evaluateApprovalPolicy(params: {
  jurisdiction: 'US' | 'IN';
  codes: MinimalCode[];
  tabularValidationIssues: MinimalTabularIssue[];
  clientAudit: ClientAuditorEvaluation;
}): ApprovalPolicyEvaluation {
  if (params.jurisdiction === 'IN') {
    return {
      mode: 'india_isolation',
      canApproveCleanly: false,
      canApproveWithOverride: false,
      canReject: true,
      minOverrideChars: 0,
      hardBlockReasons: ['India WHO ICD-11 mode is isolated from US ICD-10-CM approval.'],
      headline: 'India isolation active — US sign-off disabled.',
    };
  }

  const hardBlockReasons: string[] = [];
  if (params.codes.length === 0) {
    hardBlockReasons.push('No billable FY2027 diagnoses were extracted.');
  }
  const nonBillable = params.codes.filter((c) => !c.billable).map((c) => c.code);
  if (nonBillable.length > 0) {
    hardBlockReasons.push(`Non-billable code(s) present: ${nonBillable.join(', ')}.`);
  }
  const excludesErrors = params.tabularValidationIssues.filter((i) => i.severity === 'error');
  if (excludesErrors.length > 0) {
    hardBlockReasons.push(`${excludesErrors.length} Excludes1 / Tabular XML error(s) must be resolved.`);
  }

  if (hardBlockReasons.length > 0) {
    return {
      mode: 'hard_blocked',
      canApproveCleanly: false,
      canApproveWithOverride: false,
      canReject: true,
      minOverrideChars: 0,
      hardBlockReasons,
      headline: 'Hard coding error — fix before approval.',
    };
  }

  if (params.clientAudit.status === 'ready') {
    return {
      mode: 'clean_allowed',
      canApproveCleanly: true,
      canApproveWithOverride: false,
      canReject: true,
      minOverrideChars: 0,
      hardBlockReasons: [],
      headline: 'All deterministic checks and 1:1 Gemini verification passed — clean approval enabled.',
    };
  }

  if (params.clientAudit.status === 'blocked') {
    return {
      mode: 'override_required',
      canApproveCleanly: false,
      canApproveWithOverride: true,
      canReject: true,
      minOverrideChars: 20,
      hardBlockReasons: [],
      headline: 'Clean approval blocked — documented exception override (20+ chars) required.',
    };
  }

  return {
    mode: 'override_required',
    canApproveCleanly: false,
    canApproveWithOverride: true,
    canReject: true,
    minOverrideChars: 15,
    hardBlockReasons: [],
    headline: 'Review or AI verification pending — run Full Review or provide override rationale (15+ chars).',
  };
}

