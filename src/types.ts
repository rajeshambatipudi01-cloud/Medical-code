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
  auditorStatus: 'ready' | 'review_queries' | 'india_isolation';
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

export interface AiClinicalAnalysis {
  provider: 'gemini';
  model: string;
  status: 'completed' | 'unconfigured' | 'unavailable' | 'invalid_response';
  findings: AiClinicalFinding[];
  limitations: string[];
  elapsedMs: number;
}

export interface BenchmarkCaseResult {
  id: string;
  title: string;
  expectedCodes: string[];
  actualCodes: string[];
  truePositives: string[];
  falsePositives: string[];
  falseNegatives: string[];
  safetyTrapsAvoided: string[];
  safetyTrapsHit: string[];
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
  cases: BenchmarkCaseResult[];
}

export interface PlaybookEntry {
  id: string;
  code: string;
  description: string;
  tip: string;
  createdAt: string;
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
