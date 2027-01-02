import { GoogleGenAI } from '@google/genai';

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

const DEFAULT_MODEL = 'gemini-helium';
const MAX_INPUT_CHARS = 120_000;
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

const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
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
  required: ['findings'],
};

function getResolvedModel(): string {
  const configured = process.env.CLINICAL_AI_MODEL?.trim();
  return configured || DEFAULT_MODEL;
}

/**
 * Checks whether an AI-extracted active finding is already represented
 * by at least one locally verified ICD-10-CM code description.
 */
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

export async function analyzeClinicalDocumentWithAi(
  noteText: string,
  localDescriptions: string[] = [],
): Promise<AiClinicalAnalysis> {
  const t0 = Date.now();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = getResolvedModel();

  if (!apiKey) {
    return {
      provider: 'gemini',
      model,
      status: 'unconfigured',
      findings: [],
      elapsedMs: Date.now() - t0,
      limitations: [
        'Cloud AI is not configured. Add GEMINI_API_KEY in Settings → Secrets to enable AI evidence verification.',
      ],
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const systemInstruction = [
    'You are a clinical-document evidence extraction assistant for a human medical coder.',
    'Analyze the supplied document line by line. Do not diagnose, infer undocumented facts, recommend treatment, or assign ICD/CPT codes.',
    'Preserve exact source wording; distinguish active from historical, negated, and uncertain;',
    'do not treat symptoms as confirmed diagnoses; do not infer stage, laterality, acuity, or causal relationships;',
    'cite every finding to exact verbatim text and page/line; if unclear, state a concise coding question instead of guessing.',
    'Limit output to 100 findings.',
  ].join(' ');

  try {
    const interaction = await ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: `DOCUMENT:\n${noteText.slice(0, MAX_INPUT_CHARS)}`,
      generation_config: { thinking_level: 'low' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: FINDINGS_SCHEMA,
      },
    });

    const raw = (interaction.output_text ?? '').trim();
    if (!raw) {
      return {
        provider: 'gemini',
        model,
        status: 'invalid_response',
        findings: [],
        elapsedMs: Date.now() - t0,
        limitations: ['Cloud AI returned an empty response; local verified codes were retained.'],
      };
    }

    const parsed = JSON.parse(raw) as { findings?: unknown };
    if (!Array.isArray(parsed.findings)) {
      return {
        provider: 'gemini',
        model,
        status: 'invalid_response',
        findings: [],
        elapsedMs: Date.now() - t0,
        limitations: ['Cloud AI response format was unexpected; local verified codes were retained.'],
      };
    }

    const cleaned: AiClinicalFinding[] = parsed.findings
      .slice(0, 100)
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
      }));

    return {
      provider: 'gemini',
      model,
      status: 'completed',
      findings: markLocalCoverage(cleaned, localDescriptions),
      elapsedMs: Date.now() - t0,
      limitations: [
        'AI findings assist human review and never directly assign billing codes.',
        'Use synthetic or de-identified text unless an approved compliance agreement covers cloud processing.',
      ],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Cloud AI request failed';
    const isUnavailable = /\b(404|429|500|502|503|504|fetch|timeout|network)\b/i.test(message);
    return {
      provider: 'gemini',
      model,
      status: isUnavailable ? 'unavailable' : 'invalid_response',
      findings: [],
      elapsedMs: Date.now() - t0,
      limitations: [`${message} (local verified codes retained).`],
    };
  }
}
