import { GoogleGenAI } from '@google/genai';
import type { Icd10CmIndexCore, TabularValidationIssue } from './icdIndexCore.ts';
import {
  reconcileCandidateVerifications,
  type AiCandidateCoverage,
  type AiVerificationVerdict,
} from './auditor.ts';
import { verifyQuoteInNote } from './evidence.ts';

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
  verdict: AiVerificationVerdict;
  reason: string;
  evidenceQuote: string;
  suggestion: string;
  quoteVerified?: boolean;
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

export interface LocalCodeContextItem {
  code: string;
  description: string;
  role?: string;
  method?: string;
  verbatimQuote?: string;
  rationale?: string;
}

export interface AiChatInputMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiVerifiedCodeRef {
  code: string;
  status: 'billable' | 'header_only' | 'unknown';
  shortDesc?: string;
}

export interface AiChatResponse {
  provider: 'gemini';
  model: string;
  status: 'completed' | 'unconfigured' | 'unavailable' | 'invalid_response';
  reply: string;
  referencedCodes: AiVerifiedCodeRef[];
  actionItems: string[];
  followUpPrompts: string[];
  elapsedMs: number;
  error?: string;
}

const DEFAULT_MODEL = 'gemini-helium';
const MAX_INPUT_CHARS = 100_000;
const MAX_CHAT_HISTORY = 16;
const MAX_CHAT_MSG_CHARS = 4_000;

const ALLOWED_STATUSES = new Set([
  'active',
  'historical',
  'negated',
  'uncertain',
  'symptom',
  'intervention',
  'medication',
  'other',
]);

const ALLOWED_VERDICTS = new Set([
  'supported',
  'needs_specificity',
  'questionable',
  'unsupported',
]);

const ALLOWED_OVERALL = new Set(['aligned', 'needs_review', 'issues_found']);
const ALLOWED_SEVERITIES = new Set(['high', 'medium', 'low']);
const ALLOWED_CATEGORIES = new Set([
  'missing_code',
  'specificity',
  'sequencing',
  'conflict',
  'negation_risk',
  'documentation_gap',
]);

const AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    overall_verdict: { type: 'string', enum: ['aligned', 'needs_review', 'issues_found'] },
    summary: { type: 'string' },
    code_verifications: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          code: { type: 'string' },
          verdict: { type: 'string', enum: ['supported', 'needs_specificity', 'questionable', 'unsupported'] },
          reason: { type: 'string' },
          evidence_quote: { type: 'string' },
          suggestion: { type: 'string' },
        },
        required: ['code', 'verdict', 'reason', 'evidence_quote', 'suggestion'],
      },
    },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          category: {
            type: 'string',
            enum: ['missing_code', 'specificity', 'sequencing', 'conflict', 'negation_risk', 'documentation_gap'],
          },
          title: { type: 'string' },
          detail: { type: 'string' },
          related_code: { type: 'string' },
          evidence_quote: { type: 'string' },
        },
        required: ['severity', 'category', 'title', 'detail', 'evidence_quote'],
      },
    },
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          priority: { type: 'string', enum: ['high', 'medium', 'low'] },
          title: { type: 'string' },
          action: { type: 'string' },
          suggested_code: { type: 'string' },
          query_draft: { type: 'string' },
        },
        required: ['priority', 'title', 'action'],
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          concept: { type: 'string' },
          normalized_concept: { type: 'string' },
          status: {
            type: 'string',
            enum: ['active', 'historical', 'negated', 'uncertain', 'symptom', 'intervention', 'medication', 'other'],
          },
          attributes: {
            type: 'object',
            properties: {
              anatomical_site: { type: 'string' },
              stage: { type: 'string' },
              laterality: { type: 'string' },
              severity: { type: 'string' },
              date: { type: 'string' },
            },
          },
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                page_or_line: { type: 'string' },
                exact_text: { type: 'string' },
              },
              required: ['page_or_line', 'exact_text'],
            },
          },
          coding_questions: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['concept', 'normalized_concept', 'status', 'evidence', 'coding_questions'],
      },
    },
  },
  required: ['overall_verdict', 'summary', 'code_verifications', 'issues', 'suggestions', 'findings'],
};

const CHAT_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    referenced_codes: {
      type: 'array',
      items: { type: 'string' },
    },
    action_items: {
      type: 'array',
      items: { type: 'string' },
    },
    follow_up_prompts: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['reply', 'referenced_codes', 'action_items', 'follow_up_prompts'],
};

function getResolvedModel(): string {
  const configured = process.env.CLINICAL_AI_MODEL?.trim();
  return configured || DEFAULT_MODEL;
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function formatCodeStatus(codeRaw: string, icdIndex?: Icd10CmIndexCore): AiVerifiedCodeRef {
  const normalized = codeRaw.trim().toUpperCase();
  if (!icdIndex) {
    return { code: normalized, status: 'unknown' };
  }
  const rec = icdIndex.getByCode(normalized);
  if (!rec) return { code: normalized, status: 'unknown' };
  return {
    code: rec.code,
    status: rec.billable ? 'billable' : 'header_only',
    shortDesc: rec.shortDesc,
  };
}

function markLocalCoverage(findings: AiClinicalFinding[], localDescriptions: string[]): AiClinicalFinding[] {
  const haystack = localDescriptions.map((d) => d.toLowerCase()).join(' | ');
  if (!haystack) return findings;

  return findings.map((f) => {
    const words = `${f.normalizedConcept} ${f.concept}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !['with', 'without', 'stage', 'chronic', 'acute', 'disease', 'disorder', 'unspecified'].includes(w));
    const covered = words.length > 0 && words.some((w) => haystack.includes(w));
    return { ...f, coveredByLocal: covered };
  });
}

function buildLocalCodesBlock(localCodes: LocalCodeContextItem[], localDescriptions: string[]): string {
  if (localCodes.length > 0) {
    return localCodes
      .slice(0, 60)
      .map(
        (c) =>
          `- ${c.code}${c.role ? ` [${c.role}]` : ''}: ${c.description}` +
          (c.method ? ` (method: ${c.method})` : '') +
          (c.verbatimQuote ? ` | quote: "${c.verbatimQuote.slice(0, 180)}"` : ''),
      )
      .join('\n');
  }
  if (localDescriptions.length > 0) {
    return localDescriptions.slice(0, 60).map((d) => `- ${d}`).join('\n');
  }
  return '(None assigned yet)';
}

function buildTabularIssuesBlock(issues: TabularValidationIssue[]): string {
  if (issues.length === 0) return '(None flagged)';
  return issues
    .slice(0, 30)
    .map((i) => `- [${i.severity.toUpperCase()} ${i.ruleType}] ${i.code}${i.relatedCode ? ` ↔ ${i.relatedCode}` : ''}: ${i.message}`)
    .join('\n');
}

function classifyError(error: unknown): { status: 'unavailable' | 'invalid_response'; message: string } {
  const raw = error instanceof Error ? error.message : 'Cloud AI request failed';
  const isUnavailable = /\b(403|404|429|500|502|503|504|fetch|timeout|network|RESOURCE_EXHAUSTED|PERMISSION_DENIED)\b/i.test(raw);
  if (/\b(PERMISSION_DENIED|API_KEY_INVALID)\b/i.test(raw)) {
    return {
      status: 'unavailable',
      message: 'API key rejected or missing permissions. Check your key in Settings → Secrets.',
    };
  }
  if (/\b(429|RESOURCE_EXHAUSTED)\b/i.test(raw)) {
    return {
      status: 'unavailable',
      message: 'AI quota limit reached. Wait a moment or check your billing key in Settings → Secrets.',
    };
  }
  return { status: isUnavailable ? 'unavailable' : 'invalid_response', message: raw };
}

export interface AnalyzeClinicalOptions {
  localDescriptions?: string[];
  localCodes?: LocalCodeContextItem[];
  tabularIssues?: TabularValidationIssue[];
  jurisdiction?: 'US' | 'IN';
  icdIndex?: Icd10CmIndexCore;
}

export async function analyzeClinicalDocumentWithAi(
  noteText: string,
  localDescriptionsOrOptions: string[] | AnalyzeClinicalOptions = [],
): Promise<AiClinicalAnalysis> {
  const opts: AnalyzeClinicalOptions = Array.isArray(localDescriptionsOrOptions)
    ? { localDescriptions: localDescriptionsOrOptions }
    : localDescriptionsOrOptions;

  const localCodes = opts.localCodes ?? [];
  const localDescriptions =
    opts.localDescriptions && opts.localDescriptions.length > 0
      ? opts.localDescriptions
      : localCodes.map((c) => `${c.code} ${c.description}`);
  const tabularIssues = opts.tabularIssues ?? [];
  const jurisdiction = opts.jurisdiction === 'IN' ? 'IN' : 'US';

  const t0 = Date.now();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = getResolvedModel();

  if (!apiKey) {
    return {
      provider: 'gemini',
      model,
      status: 'unconfigured',
      findings: [],
      codeVerifications: [],
      issues: [],
      suggestions: [],
      elapsedMs: Date.now() - t0,
      limitations: [
        'Cloud AI is not configured. Add GEMINI_API_KEY in Settings → Secrets to enable AI code verification and issue analysis.',
      ],
    };
  }

  const ai = createGeminiClient(apiKey);
  const systemInstruction = [
    'You are a senior home-health medical coding auditor assisting a human coder.',
    jurisdiction === 'IN'
      ? 'Jurisdiction is INDIA (WHO ICD-11 MMS). Do NOT suggest or assign US ICD-10-CM billing codes.'
      : 'Jurisdiction is US (CDC FY2027 ICD-10-CM, PDGM/OASIS home health).',
    'Review the supplied synthetic clinical note together with the locally assigned codes and Tabular XML issues.',
    `1) In code_verifications, you MUST return EXACTLY ONE entry for EVERY single code in LOCALLY ASSIGNED CODES (${localCodes.length > 0 ? localCodes.length : 'all'} candidate code(s) — no omissions and no duplicates). Verify each as supported, needs_specificity, questionable, or unsupported using ONLY facts verbatim in the note.`,
    '2) In issues, surface concrete problems: missing documented conditions, unspecified codes that could be more specific, M1021 sequencing/PDGM risks, Excludes1/rule conflicts, negation/historical traps, or documentation gaps.',
    '3) In suggestions, provide concise actionable steps and ready-to-send clinician query drafts. Only populate suggested_code when an exact ICD-10-CM code is appropriate for US mode (never invent codes; leave blank if uncertain or in IN mode).',
    '4) In findings, extract key active, negated, historical, uncertain, symptom, and medication concepts with exact verbatim quotes.',
    'Never fabricate undocumented diagnoses, stages, laterality, or lab results. Keep output crisp, factual, and coder-ready.',
    'Limits: max 60 code_verifications, 25 issues, 15 suggestions, 60 findings.',
  ].join(' ');

  const promptInput = [
    `JURISDICTION: ${jurisdiction}`,
    '',
    'LOCALLY ASSIGNED CODES:',
    buildLocalCodesBlock(localCodes, localDescriptions),
    '',
    'CDC TABULAR XML RULE ISSUES:',
    buildTabularIssuesBlock(tabularIssues),
    '',
    'CLINICAL NOTE:',
    noteText.slice(0, MAX_INPUT_CHARS),
  ].join('\n');

  try {
    const interaction = await ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: promptInput,
      generation_config: { thinking_level: 'low' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: AUDIT_SCHEMA,
      },
    });

    const raw = (interaction.output_text ?? '').trim();
    if (!raw) {
      return {
        provider: 'gemini',
        model,
        status: 'invalid_response',
        findings: [],
        codeVerifications: [],
        issues: [],
        suggestions: [],
        elapsedMs: Date.now() - t0,
        limitations: ['Cloud AI returned an empty response; local verified codes were retained.'],
      };
    }

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const overallVerdict = ALLOWED_OVERALL.has(String(parsed.overall_verdict))
      ? (String(parsed.overall_verdict) as AiClinicalAnalysis['overallVerdict'])
      : 'needs_review';
    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 1200) : '';

    const rawVerifications: AiCodeVerification[] = Array.isArray(parsed.code_verifications)
      ? parsed.code_verifications
          .slice(0, 60)
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .filter((v) => typeof v.code === 'string' && ALLOWED_VERDICTS.has(String(v.verdict)) && typeof v.reason === 'string')
          .map((v) => {
            const rawVerdict = String(v.verdict) as AiCodeVerification['verdict'];
            const evidenceQuote = typeof v.evidence_quote === 'string' ? v.evidence_quote.trim() : '';
            const quoteVerified = evidenceQuote.length >= 3 ? verifyQuoteInNote(noteText, evidenceQuote) : false;
            // AI suggests; deterministic rules validate: never trust 'supported' if quote isn't verbatim in the note
            if (rawVerdict === 'supported' && !quoteVerified) {
              return {
                code: String(v.code).trim().toUpperCase(),
                verdict: 'questionable' as const,
                reason: `${String(v.reason).trim()} [Deterministic check: cited quote was not found verbatim in the note — human review required.]`,
                evidenceQuote,
                suggestion: typeof v.suggestion === 'string' && v.suggestion.trim() ? v.suggestion.trim() : 'Verify this code directly against the source clinical note before approval.',
                quoteVerified: false,
              };
            }
            return {
              code: String(v.code).trim().toUpperCase(),
              verdict: rawVerdict,
              reason: String(v.reason).trim(),
              evidenceQuote,
              suggestion: typeof v.suggestion === 'string' ? v.suggestion.trim() : '',
              quoteVerified,
            };
          })
      : [];

    const expectedCandidateCodes = localCodes.map((c) => c.code);
    const reconciled =
      expectedCandidateCodes.length > 0
        ? reconcileCandidateVerifications(expectedCandidateCodes, rawVerifications)
        : { verifications: rawVerifications, coverage: undefined };
    const codeVerifications = reconciled.verifications;
    const candidateCoverage = reconciled.coverage;

    // Never allow Gemini to claim 'aligned' if any candidate code is missing, unsupported, questionable, or needs specificity
    const adjustedOverallVerdict: AiClinicalAnalysis['overallVerdict'] =
      candidateCoverage && (candidateCoverage.missingCodes.length > 0 || candidateCoverage.unsupportedCount > 0)
        ? 'issues_found'
        : candidateCoverage && candidateCoverage.needsReviewCount > 0
          ? overallVerdict === 'issues_found'
            ? 'issues_found'
            : 'needs_review'
          : overallVerdict;

    const issues: AiAuditIssue[] = Array.isArray(parsed.issues)
      ? parsed.issues
          .slice(0, 25)
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .filter(
            (i) =>
              typeof i.title === 'string' &&
              typeof i.detail === 'string' &&
              ALLOWED_SEVERITIES.has(String(i.severity)) &&
              ALLOWED_CATEGORIES.has(String(i.category)),
          )
          .map((i, idx) => ({
            id: `ai-issue-${idx + 1}`,
            severity: String(i.severity) as AiAuditIssue['severity'],
            category: String(i.category) as AiAuditIssue['category'],
            title: String(i.title).trim(),
            detail: String(i.detail).trim(),
            relatedCode:
              typeof i.related_code === 'string' && i.related_code.trim()
                ? i.related_code.trim().toUpperCase()
                : undefined,
            evidenceQuote: typeof i.evidence_quote === 'string' ? i.evidence_quote.trim() : '',
          }))
      : [];

    const suggestions: AiAuditSuggestion[] = Array.isArray(parsed.suggestions)
      ? parsed.suggestions
          .slice(0, 15)
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .filter((s) => typeof s.title === 'string' && typeof s.action === 'string' && ALLOWED_SEVERITIES.has(String(s.priority)))
          .map((s, idx) => {
            const rawSuggested =
              jurisdiction === 'US' && typeof s.suggested_code === 'string' ? s.suggested_code.trim().toUpperCase() : '';
            const verifiedRef = rawSuggested ? formatCodeStatus(rawSuggested, opts.icdIndex) : undefined;
            return {
              id: `ai-sug-${idx + 1}`,
              priority: String(s.priority) as AiAuditSuggestion['priority'],
              title: String(s.title).trim(),
              action: String(s.action).trim(),
              suggestedCode: verifiedRef?.code,
              suggestedCodeStatus: verifiedRef?.status,
              suggestedCodeDescription: verifiedRef?.shortDesc,
              queryDraft: typeof s.query_draft === 'string' && s.query_draft.trim() ? s.query_draft.trim() : undefined,
            };
          })
      : [];

    const findings: AiClinicalFinding[] = Array.isArray(parsed.findings)
      ? parsed.findings
          .slice(0, 60)
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .filter(
            (f) =>
              typeof f.concept === 'string' &&
              typeof f.normalized_concept === 'string' &&
              ALLOWED_STATUSES.has(String(f.status)) &&
              Array.isArray(f.evidence),
          )
          .map((f) => ({
            concept: String(f.concept),
            normalizedConcept: String(f.normalized_concept),
            status: String(f.status) as AiClinicalFinding['status'],
            attributes:
              f.attributes && typeof f.attributes === 'object' && !Array.isArray(f.attributes)
                ? Object.fromEntries(
                    Object.entries(f.attributes as Record<string, unknown>).filter(
                      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0,
                    ),
                  )
                : {},
            evidence: (f.evidence as Array<unknown>)
              .filter((ev): ev is Record<string, unknown> => Boolean(ev) && typeof ev === 'object')
              .map((ev) => ({
                pageOrLine: typeof ev.page_or_line === 'string' ? ev.page_or_line : '',
                exactText: typeof ev.exact_text === 'string' ? ev.exact_text : '',
              }))
              .filter((ev) => ev.exactText.trim().length > 0),
            codingQuestions: Array.isArray(f.coding_questions)
              ? f.coding_questions.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
              : [],
          }))
      : [];

    return {
      provider: 'gemini',
      model,
      status: 'completed',
      overallVerdict: adjustedOverallVerdict,
      summary,
      codeVerifications,
      candidateCoverage,
      issues,
      suggestions,
      findings: markLocalCoverage(findings, localDescriptions),
      elapsedMs: Date.now() - t0,
      limitations: [
        'AI audits assist human review. Every candidate code is reconciled 1:1 against Gemini verification and fail-closed if missing or unsupported.',
        'Every suggested code is cross-checked against the official CDC FY2027 index; verify final billing codes before submission.',
        'Use synthetic or de-identified text unless an approved compliance agreement covers cloud processing.',
      ],
    };
  } catch (error) {
    const info = classifyError(error);
    return {
      provider: 'gemini',
      model,
      status: info.status,
      findings: [],
      codeVerifications: [],
      issues: [],
      suggestions: [],
      elapsedMs: Date.now() - t0,
      limitations: [`${info.message} (local verified codes retained).`],
    };
  }
}

export interface ChatWithClinicalAiParams {
  noteText: string;
  messages: AiChatInputMessage[];
  localCodes?: LocalCodeContextItem[];
  tabularIssues?: TabularValidationIssue[];
  auditSummary?: string;
  jurisdiction?: 'US' | 'IN';
  icdIndex?: Icd10CmIndexCore;
}

export async function chatWithClinicalAi(params: ChatWithClinicalAiParams): Promise<AiChatResponse> {
  const t0 = Date.now();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = getResolvedModel();
  const jurisdiction = params.jurisdiction === 'IN' ? 'IN' : 'US';

  if (!apiKey) {
    return {
      provider: 'gemini',
      model,
      status: 'unconfigured',
      reply: '',
      referencedCodes: [],
      actionItems: [],
      followUpPrompts: [],
      elapsedMs: Date.now() - t0,
      error: 'Cloud AI is not configured. Add GEMINI_API_KEY in Settings → Secrets to enable chart chat.',
    };
  }

  const sanitizedHistory = params.messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-MAX_CHAT_HISTORY)
    .map((m) => ({
      role: m.role,
      content: m.content.trim().slice(0, MAX_CHAT_MSG_CHARS),
    }));

  if (sanitizedHistory.length === 0 || sanitizedHistory[sanitizedHistory.length - 1].role !== 'user') {
    return {
      provider: 'gemini',
      model,
      status: 'invalid_response',
      reply: '',
      referencedCodes: [],
      actionItems: [],
      followUpPrompts: [],
      elapsedMs: Date.now() - t0,
      error: 'Send a user message to chat with the AI coding assistant.',
    };
  }

  const hasChartNote = params.noteText.trim().length > 0;
  const ai = createGeminiClient(apiKey);
  const systemInstruction = [
    hasChartNote
      ? 'You are an expert medical coding assistant chatting with a human coder about the supplied synthetic patient chart.'
      : 'You are an expert medical coding assistant chatting with a human coder. No patient chart note is currently loaded in the workbench.',
    jurisdiction === 'IN'
      ? 'Jurisdiction is INDIA (WHO ICD-11 MMS). Keep US ICD-10-CM codes isolated — do NOT assign US ICD-10-CM billing codes.'
      : 'Jurisdiction is US (CDC FY2027 ICD-10-CM, home-health PDGM/OASIS).',
    hasChartNote
      ? 'Ground every claim in the supplied chart text, assigned codes, and CDC Tabular XML issues below.'
      : 'Answer general ICD-10-CM / PDGM / OASIS / E/M coding guideline questions accurately, or analyze any snippet the user pastes into chat. Never fabricate patient chart evidence or claim a chart was verified.',
    'Cite exact verbatim phrases from the note when discussing chart evidence, flag missing documentation or contradictions clearly, and remind the coder that AI suggests while deterministic rules and human reviewers make the final decision.',
    'Return structured JSON with: reply (clear, concise markdown-free plain text or short hyphen bullets), referenced_codes (only exact ICD-10-CM codes actually discussed; empty array in IN mode), action_items (0–4 crisp next steps), and follow_up_prompts (2–3 helpful short follow-up questions the coder might ask next).',
    '',
    '--- ACTIVE CHART CONTEXT ---',
    `JURISDICTION: ${jurisdiction}`,
    '',
    'ASSIGNED CODES:',
    buildLocalCodesBlock(params.localCodes ?? [], []),
    '',
    'CDC TABULAR XML ISSUES:',
    buildTabularIssuesBlock(params.tabularIssues ?? []),
    params.auditSummary ? `\nPRIOR AI AUDIT SUMMARY:\n${params.auditSummary.slice(0, 1000)}` : '',
    '',
    'CLINICAL NOTE:',
    hasChartNote ? params.noteText.slice(0, MAX_INPUT_CHARS) : '(No clinical note loaded yet — general coding chat mode.)',
  ].join('\n');

  const inputSteps = sanitizedHistory.map((m) =>
    m.role === 'user'
      ? { type: 'user_input' as const, content: [{ type: 'text' as const, text: m.content }] }
      : { type: 'model_output' as const, content: [{ type: 'text' as const, text: m.content }] },
  );

  try {
    const interaction = await ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: inputSteps,
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CHAT_SCHEMA,
      },
    });

    const raw = (interaction.output_text ?? '').trim();
    if (!raw) {
      return {
        provider: 'gemini',
        model,
        status: 'invalid_response',
        reply: '',
        referencedCodes: [],
        actionItems: [],
        followUpPrompts: [],
        elapsedMs: Date.now() - t0,
        error: 'Cloud AI returned an empty reply. Please try again.',
      };
    }

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
    if (!reply) {
      return {
        provider: 'gemini',
        model,
        status: 'invalid_response',
        reply: '',
        referencedCodes: [],
        actionItems: [],
        followUpPrompts: [],
        elapsedMs: Date.now() - t0,
        error: 'Cloud AI reply format was unexpected. Please try again.',
      };
    }

    const seenCodes = new Set<string>();
    const referencedCodes: AiVerifiedCodeRef[] =
      jurisdiction === 'US' && Array.isArray(parsed.referenced_codes)
        ? parsed.referenced_codes
            .filter((c): c is string => typeof c === 'string' && c.trim().length >= 3)
            .slice(0, 12)
            .map((c) => c.trim().toUpperCase())
            .filter((c) => {
              if (seenCodes.has(c)) return false;
              seenCodes.add(c);
              return true;
            })
            .map((c) => formatCodeStatus(c, params.icdIndex))
        : [];

    const actionItems = Array.isArray(parsed.action_items)
      ? parsed.action_items.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 5)
      : [];

    const followUpPrompts = Array.isArray(parsed.follow_up_prompts)
      ? parsed.follow_up_prompts.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 3)
      : [];

    return {
      provider: 'gemini',
      model,
      status: 'completed',
      reply,
      referencedCodes,
      actionItems,
      followUpPrompts,
      elapsedMs: Date.now() - t0,
    };
  } catch (error) {
    const info = classifyError(error);
    return {
      provider: 'gemini',
      model,
      status: info.status,
      reply: '',
      referencedCodes: [],
      actionItems: [],
      followUpPrompts: [],
      elapsedMs: Date.now() - t0,
      error: info.message,
    };
  }
}
