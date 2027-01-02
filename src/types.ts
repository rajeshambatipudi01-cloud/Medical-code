export type NavSection =
  | 'coder'
  | 'explorer'
  | 'icd11'
  | 'batch'
  | 'playbook'
  | 'history'
  | 'em'
  | 'accuracy';

export interface AuthStatus {
  authenticated: boolean;
  setupRequired: boolean;
  envConfigured: boolean;
  username: string | null;
  expiresAt: string | null;
  minPasswordLength: number;
}

export interface IcdRecord {
  code: string;
  rawCode: string;
  billable: boolean;
  shortDesc: string;
  longDesc: string;
  chapter: string;
  parentCode: string | null;
}

export interface IcdChapterMeta {
  id: string;
  label: string;
  range: string;
  count: number;
  billableCount: number;
}

export interface EffectiveTabularRules {
  code: string;
  inheritedFrom: string[];
  excludes1: string[];
  excludes2: string[];
  codeFirst: string[];
  useAdditionalCode: string[];
  codeAlso: string[];
  includes: string[];
}

export interface TabularValidationIssue {
  id: string;
  code: string;
  relatedCode?: string;
  severity: 'error' | 'warning' | 'info';
  ruleType: 'Excludes1' | 'CodeFirst' | 'UseAdditionalCode' | 'CodeAlso';
  message: string;
}

export interface AppMeta {
  release: string;
  codeSystem: string;
  publisher: string;
  effectiveFrom: string;
  effectiveTo: string;
  orderFileSha256: string;
  tabularXmlSha256: string;
  totalRecords: number;
  billableRecords: number;
  headerRecords: number;
  codesWithRules: number;
  chapters: IcdChapterMeta[];
  aiConfigured: boolean;
  aiModel: string;
  whoConfigured: boolean;
}

export interface CodedDiagnosis {
  code: string;
  description: string;
  shortDescription: string;
  billable: boolean;
  role: 'M1021 Primary' | 'M1023 Secondary';
  method: 'clinical_rule' | 'combination_rule' | 'guideline_default' | 'medication_rule';
  confidence: number;
  chapter: string;
  sourceLocation: string;
  verbatimQuote: string;
  rationale: string;
  pdgmGroup: string;
  queryHint?: string;
  moreSpecificOptions?: Array<{ code: string; shortDesc: string }>;
  evidenceStatus?: 'verified' | 'partial' | 'missing_evidence';
  evidenceIssues?: string[];
  evidenceSegments?: Array<{ text: string; lineNumber: number | null; verified: boolean }>;
}

export interface ExcludedFinding {
  phrase: string;
  status: 'active' | 'negated' | 'historical' | 'uncertain' | 'family_history';
  reason: string;
  sourceLocation: string;
  verbatimQuote: string;
}

export interface ClinicianQuery {
  id: string;
  code: string;
  priority: 'high' | 'medium';
  title: string;
  prompt: string;
  sourceQuote: string;
}

export interface OasisCue {
  id: string;
  text: string;
  sourceLocation: string;
  verbatimQuote: string;
}

export interface PdgmAnalysis {
  primaryCode: string | null;
  clinicalGroup: string;
  comorbidityTier: 'None' | 'Low' | 'High';
  sequencingRationale: string;
  questionableEncounterWarning: boolean;
  comorbidityInteractions: string[];
}

export interface CodingResponse {
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  codeSystem: string;
  release: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  pageCount: number;
  codes: CodedDiagnosis[];
  excludedForSafety: ExcludedFinding[];
  clinicianQueries: ClinicianQuery[];
  tabularValidationIssues: TabularValidationIssue[];
  oasisCues: OasisCue[];
  oasisReadinessScore: number;
  pdgmAnalysis: PdgmAnalysis;
  auditorStatus: 'ready' | 'pending_ai_verification' | 'review_queries' | 'blocked' | 'india_isolation';
  auditorSummary: string;
  fhirBundle: Record<string, unknown>;
}

export interface AiClinicalFinding {
  concept: string;
  normalizedConcept: string;
  status: 'active' | 'historical' | 'negated' | 'uncertain' | 'symptom' | 'intervention' | 'medication' | 'other';
  attributes: Record<string, string>;
  evidence: Array<{ pageOrLine: string; exactText: string }>;
  codingQuestions: string[];
  coveredByLocal?: boolean;
}

export interface AiCodeVerification {
  code: string;
  verdict: 'supported' | 'needs_specificity' | 'questionable' | 'unsupported' | 'unverified';
  reason: string;
  evidenceQuote: string;
  suggestion: string;
  quoteVerified?: boolean;
}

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

export interface AiAuditIssue {
  id: string;
  severity: 'high' | 'medium' | 'low';
  category: 'missing_code' | 'specificity' | 'sequencing' | 'conflict' | 'negation_risk' | 'documentation_gap';
  title: string;
  detail: string;
  relatedCode?: string;
  evidenceQuote: string;
}

export interface AiAuditSuggestion {
  id: string;
  priority: 'high' | 'medium' | 'low';
  title: string;
  action: string;
  suggestedCode?: string;
  suggestedCodeStatus?: 'billable' | 'header_only' | 'unknown';
  suggestedCodeDescription?: string;
  queryDraft?: string;
}

export interface AiClinicalAnalysis {
  provider: 'gemini';
  model: string;
  status: 'completed' | 'unconfigured' | 'unavailable' | 'invalid_response';
  overallVerdict?: 'aligned' | 'needs_review' | 'issues_found';
  summary?: string;
  codeVerifications?: AiCodeVerification[];
  candidateCoverage?: AiCandidateCoverage;
  issues?: AiAuditIssue[];
  suggestions?: AiAuditSuggestion[];
  findings: AiClinicalFinding[];
  limitations: string[];
  elapsedMs: number;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  referencedCodes?: Array<{
    code: string;
    status: 'billable' | 'header_only' | 'unknown';
    shortDesc?: string;
  }>;
  actionItems?: string[];
  followUpPrompts?: string[];
  createdAt: string;
}

export interface AiChatResponse {
  provider: 'gemini';
  model: string;
  status: 'completed' | 'unconfigured' | 'unavailable' | 'invalid_response';
  reply: string;
  referencedCodes: Array<{
    code: string;
    status: 'billable' | 'header_only' | 'unknown';
    shortDesc?: string;
  }>;
  actionItems: string[];
  followUpPrompts: string[];
  elapsedMs: number;
  error?: string;
}

export interface BenchmarkCaseResult {
  id: string;
  title: string;
  category: 'core_clinical' | 'combination_sequencing' | 'false_positive_regression';
  expectedCodes: string[];
  actualCodes: string[];
  truePositives: string[];
  falsePositives: string[];
  falseNegatives: string[];
  safetyTrapsAvoided: string[];
  safetyTrapsHit: string[];
  evidenceVerifiedCount: number;
  evidenceTotalCount: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface BenchmarkSummary {
  caseCount: number;
  totalTp: number;
  totalFp: number;
  totalFn: number;
  microPrecision: number;
  microRecall: number;
  microF1: number;
  safetyPassed: number;
  safetyTotal: number;
  evidenceVerified: number;
  evidenceTotal: number;
  evidenceTraceabilityRate: number;
  scopeNotice: string;
  cases: BenchmarkCaseResult[];
}

export interface PlaybookEntry {
  id: string;
  code: string;
  description: string;
  tip: string;
  createdAt: string;
}

export type ApprovalOutcome = 'approved' | 'approved_with_override' | 'rejected';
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

export interface EvidenceSummary {
  total: number;
  verified: number;
  partial: number;
  missing: number;
}

export interface ClientAuditorEvaluation {
  status: 'ready' | 'pending_ai_verification' | 'review_queries' | 'blocked' | 'india_isolation';
  canSignOffCleanly: boolean;
  requiresOverride: boolean;
  summary: string;
  reasons: string[];
  coverage: AiCandidateCoverage | null;
  evidenceSummary: EvidenceSummary;
}

export interface WorkflowRunResponse {
  workflowRunId: string;
  caseHash: string;
  patientRef: string;
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  createdAt: string;
  createdBy: string;
  coding: CodingResponse;
  aiAnalysis: AiClinicalAnalysis;
  clientAudit: ClientAuditorEvaluation;
  approvalPolicy: ApprovalPolicyEvaluation;
}

export interface SignedReview {
  id: string;
  patientRef: string;
  serviceDate: string;
  jurisdiction: 'US' | 'IN';
  primaryCode: string | null;
  clinicalGroup: string;
  codeCount: number;
  queryCount: number;
  codes: CodedDiagnosis[];
  signedAt: string;
  noteExcerpt: string;
  workflowRunId?: string | null;
  caseHash?: string;
  outcome?: ApprovalOutcome;
  auditorStatus?: CodingResponse['auditorStatus'];
  aiStatus?: AiClinicalAnalysis['status'] | 'not_run';
  aiModel?: string | null;
  candidateCoverage?: AiCandidateCoverage | null;
  overrideReason?: string;
  reviewerNotes?: string;
  blockerReasons?: string[];
  approvedBy?: string;
}

export type MdmLevel = 'straightforward' | 'low' | 'moderate' | 'high';

export interface EmResult {
  cptCode: string;
  mdmLevel: MdmLevel;
  chosenBy: 'mdm' | 'time';
  timeLevel: MdmLevel | null;
  rationale: string;
  homeHealthNote: string;
}

export interface WhoClientConfig {
  apiServerUrl: string;
  apiSecured: boolean;
  mode: 'production_oauth' | 'custom_container' | 'developer_test';
  releaseId: string;
  linearization: string;
  oauthConfigured: boolean;
  warning?: string;
}

export interface ManualCodeCheckItem {
  input: string;
  code: string;
  status: 'valid_billable' | 'header_only' | 'unknown';
  description?: string;
  billable: boolean;
}

export interface ManualCodeValidationResult {
  allValid: boolean;
  checkedCodes: ManualCodeCheckItem[];
  unknownCodes: string[];
  headerCodes: string[];
  issues: TabularValidationIssue[];
  errorCount: number;
  warningCount: number;
}

export interface WhoIcdEntityDetails {
  entityUri: string | null;
  code: string | null;
  title: string | null;
  fullySpecifiedName: string | null;
  definition: string | null;
  releaseId: string | null;
  releaseDate: string | null;
  classKind: string | null;
  isCodeBearing: boolean;
  synonyms: string[];
  inclusionTerms: string[];
  exclusionTerms: string[];
  codingNotes: string[];
  codingHints: string[];
  browserUrl: string | null;
}

export interface BulkChartResult {
  id: string;
  patientRef: string;
  status: 'done' | 'error';
  result?: CodingResponse;
  error?: string;
}

export interface BulkCodingSummary {
  total: number;
  succeeded: number;
  failed: number;
  totalCodes: number;
  totalQueries: number;
  totalConflicts: number;
  elapsedMs: number;
}

export interface BulkCodingResponse {
  jurisdiction: 'US' | 'IN';
  results: BulkChartResult[];
  summary: BulkCodingSummary;
}
