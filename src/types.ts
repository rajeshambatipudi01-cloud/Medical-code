export type Jurisdiction = 'US' | 'IN';
export type NavView = 'auto' | 'queue' | 'workbench' | 'browser' | 'batch' | 'benchmark' | 'gates' | 'em' | 'playbook';
export type ReviewDecision = 'pending' | 'approved' | 'edited' | 'rejected';

export interface ManifestResponse {
  us: {
    jurisdiction: string;
    code_system: string;
    release: string;
    publisher: string;
    effective_from: string;
    effective_to: string;
    source_artifact: string;
    source_zip_sha256: string;
    order_file_sha256: string;
    tabular_xml_file?: string;
    tabular_xml_sha256?: string;
    codes_with_rules?: number;
    total_records: number;
    billable_records: number;
    header_records: number;
    note: string;
    assessment_standard: string;
    assessment_effective_from: string;
  };
  india: {
    jurisdiction: string;
    code_system: string;
    release: string;
    configured?: boolean;
    endpoint?: string;
    effective_from: string | null;
    effective_to: string | null;
    national_profile_validated: boolean;
    note: string;
  };
}

export interface RuleNoteItem {
  sourceCode: string;
  text: string;
}

export interface EffectiveRules {
  includes: RuleNoteItem[];
  excludes1: RuleNoteItem[];
  excludes2: RuleNoteItem[];
  codeFirst: RuleNoteItem[];
  useAdditionalCode: RuleNoteItem[];
  codeAlso: RuleNoteItem[];
  notes: RuleNoteItem[];
  seventhChar: RuleNoteItem[];
}

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'info';
  ruleType:
    | 'excludes1_conflict'
    | 'non_billable'
    | 'duplicate_code'
    | 'code_first_primary'
    | 'code_first'
    | 'use_additional_code'
    | 'code_also'
    | 'seventh_char_required';
  code: string;
  relatedCode?: string;
  sourceRuleCode?: string;
  message: string;
}

export interface EvidenceItem {
  id: string;
  category:
    | 'condition_candidate'
    | 'intervention_candidate'
    | 'symptom_candidate'
    | 'medication_candidate'
    | 'vital_sign_candidate'
    | 'date_candidate';
  candidate_text: string;
  source_location: string;
  source_snippet: string;
  review_status: 'needs_review';
  context_flags: string[];
  extractor: 'legacy_8_term' | 'expanded_homecare';
}

export interface ReviewState {
  decision: ReviewDecision;
  reviewed_text: string;
  rationale: string;
  selected_code?: string;
  selected_title?: string;
}

export interface CodeMatch {
  code: string;
  rawCode: string;
  title: string;
  shortDesc: string;
  billable: boolean;
  score: number;
  matchMethod: string;
  parentCode: string | null;
}

export interface IcdSearchResult {
  code: string;
  rawCode: string;
  billable: boolean;
  shortDesc: string;
  longDesc: string;
  parentCode: string | null;
}

export interface IcdDetailResult {
  code: string;
  rawCode: string;
  billable: boolean;
  shortDesc: string;
  longDesc: string;
  parent: { code: string; longDesc: string; billable: boolean } | null;
  children: Array<{ code: string; longDesc: string; shortDesc: string; billable: boolean }>;
  rules?: EffectiveRules;
}

export interface GateConfig {
  codingEnabled: boolean;
  validationMode: 'strict_exact' | 'token_assisted';
  enforceEffectiveDate: boolean;
  includeHeaders: boolean;
  indiaProfileValidated: boolean;
  allowUnreviewed: boolean;
  extractorMode: 'legacy_8_term' | 'expanded_homecare';
}

export interface CodingCandidate {
  evidence_id: string;
  evidence_text: string;
  code: string;
  title: string;
  billable: boolean;
  parentCode: string | null;
  score: number;
  matchMethod: string;
  source_location: string;
  source_snippet: string;
  context_flags: string[];
  requires_coder_confirmation: boolean;
}

export interface CodingEvaluateResponse {
  jurisdiction: Jurisdiction;
  code_system: string;
  reference_version: string;
  service_date: string;
  status: string;
  coding_status: string;
  blocked_reasons: Array<{ gate: string; sourceRef: string; message: string }>;
  code_candidates: CodingCandidate[];
  ambiguous_matches: Array<{
    evidence_id: string;
    phrase: string;
    reason: string;
    options: CodeMatch[];
  }>;
  unmatched_items: Array<{
    evidence_id: string;
    phrase: string;
    reason: string;
  }>;
  validation_issues?: ValidationIssue[];
  combination_hints?: CombinationHint[];
  eligible_evidence_count: number;
  reference_sha256: string | null;
}

export interface CombinationHint {
  id: string;
  kind: 'combination_swap' | 'add_companion';
  guideline: string;
  reason: string;
  replaceCodes: string[];
  suggestedCode: string;
  suggestedTitle: string;
  billable: boolean;
  triggerSource: string;
}

export interface BatchAuditRow {
  sequence: number;
  input: string;
  code: string;
  found: boolean;
  billable: boolean;
  description: string;
  parentCode: string | null;
  childSuggestions: Array<{ code: string; longDesc: string }>;
  hasExcludes1: boolean;
  hasCodeFirst: boolean;
  hasUseAdditional: boolean;
}

export interface BatchAuditResponse {
  total_submitted: number;
  valid_found: number;
  billable_count: number;
  header_count: number;
  not_found_count: number;
  rows: BatchAuditRow[];
  issues: ValidationIssue[];
  combination_hints: CombinationHint[];
  reference_sha256: string;
}

export interface SyntheticCase {
  id: string;
  patientRef: string;
  label: string;
  jurisdiction: Jurisdiction;
  serviceDate: string;
  setting: string;
  noteText: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  action: string;
  detail: string;
  jurisdiction: Jurisdiction;
}

export interface AuditorCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'review' | 'fail';
  detail: string;
}

export interface PipelineCodeRow {
  sequence: number;
  oasisSlot: string;
  code: string;
  title: string;
  billable: boolean;
  parentCode: string | null;
  matchMethod: string;
  score: number;
  evidenceText: string;
  sourceLocation: string;
  sourceSnippet: string;
  origin: 'extracted' | 'combination_rule' | 'companion_z_code' | 'coder_selected';
  specificityFlag: boolean;
  hasExcludes1: boolean;
  hasCodeFirst: boolean;
  hasUseAdditional: boolean;
}

export interface AiClinicalFinding {
  concept: string;
  normalized_concept: string;
  status: 'active' | 'historical' | 'negated' | 'uncertain' | 'symptom' | 'intervention' | 'medication' | 'other';
  attributes: Record<string, string>;
  evidence: Array<{ page_or_line: string; exact_text: string }>;
  coding_questions: string[];
}

export interface AiClinicalAnalysis {
  provider: 'gemini';
  model: string;
  status: 'completed' | 'unconfigured' | 'unavailable' | 'invalid_response';
  findings: AiClinicalFinding[];
  limitations: string[];
}

export interface PipelineResponse {\n  aiClinicalAnalysis?: AiClinicalAnalysis;
  jurisdiction: Jurisdiction;
  serviceDate: string;
  codeSystem: string;
  release: string;
  sourceType: 'text' | 'pdf';
  pageCount: number;
  auditorStatus: 'PASS' | 'PASS_WITH_REVIEW' | 'FAIL_REQUIRES_FIX' | 'BLOCKED';
  auditorSummary: string;
  auditorChecks: AuditorCheckItem[];
  codes: PipelineCodeRow[];
  validationIssues: ValidationIssue[];
  clinicianQueries?: ClinicianQuery[];
  excludedForSafety: Array<{
    text: string;
    flags: string[];
    sourceLocation: string;
    sourceSnippet: string;
  }>;
  unmatchedConditions: Array<{
    text: string;
    sourceLocation: string;
    suggestions: Array<{ code: string; title: string; score: number }>;
  }>;
  extractedEvidence: EvidenceItem[];
  appliedGuidelines: string[];
  emEstimate: {
    code: string;
    family: string;
    patient_status: 'new' | 'established';
    mdm_level: string | null;
    typical_time_range_minutes: string;
    rationale: string;
    disclaimer: string;
    inferredProblems: string;
    inferredData: string;
    inferredRisk: string;
    basis: string[];
  } | null;
  pdgmAnalysis?: PdgmAnalysis | null;
  fhirBundle: Record<string, unknown> | null;
  referenceSha256: string | null;
  tabularXmlSha256: string | null;
  extracted_text: string;
}

export interface PdgmComorbidityPair {
  id: string;
  label: string;
  severity: 'high' | 'low';
  codes: string[];
  rationale: string;
}

export interface OasisReadinessItem {
  id: string;
  label: string;
  found: boolean;
  detail: string;
}

export interface PdgmAnalysis {
  primaryCode: string | null;
  clinicalGroup: string;
  clinicalGroupShort: string;
  groupRationale: string;
  m1021Acceptable: boolean;
  m1021Issue: string | null;
  comorbidityAdjustment: 'None' | 'Low' | 'High';
  comorbidityPairs: PdgmComorbidityPair[];
  oasisReadiness: OasisReadinessItem[];
  readinessFoundCount: number;
  readinessTotalCount: number;
  disclaimer: string;
}

export interface ClinicianQuery {
  id: string;
  code: string;
  reason: 'unspecified_code' | 'laterality_missing' | 'seventh_char_aftercare' | 'uncertain_diagnosis';
  prompt: string;
  options: Array<{ code: string; label: string }>;
}

export interface BenchmarkCaseResult {
  id: string;
  label: string;
  category: string;
  auditorStatus: string;
  expectedCodes: string[];
  predictedCodes: string[];
  matched: string[];
  missed: string[];
  extra: string[];
  forbiddenHit: string[];
  precision: number;
  recall: number;
  f1: number;
}

export interface BenchmarkResponse {
  case_count: number;
  total_tp: number;
  total_fp: number;
  total_fn: number;
  micro_precision: number;
  micro_recall: number;
  micro_f1: number;
  safety_trap_avoidance: number;
  safety_passed: number;
  safety_checked: number;
  note: string;
  cases: BenchmarkCaseResult[];
}
