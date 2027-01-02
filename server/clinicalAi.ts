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

const MODEL = process.env.CLINICAL_AI_MODEL?.trim() || 'gemini-2.5-flash';
const MAX_INPUT_CHARS = 120_000;

/**
 * Optional cloud clinical-document interpretation.
 * The model extracts concepts and evidence only. It never invents or directly
 * assigns billing codes; the local, versioned terminology and validation engine
 * remains authoritative for code lookup and rule checks.
 */
export async function analyzeClinicalDocumentWithAi(noteText: string): Promise<AiClinicalAnalysis> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      provider: 'gemini',
      model: MODEL,
      status: 'unconfigured',
      findings: [],
      limitations: ['Cloud AI is not configured. Local extraction and deterministic coding validation remain available.'],
    };
  }

  const prompt = `You are a clinical-document evidence extraction assistant for a human medical coder.
Analyze the supplied document line by line. Do not diagnose, infer undocumented facts, recommend treatment, or assign ICD/CPT codes.
Return ONLY JSON with this shape:
{"findings":[{"concept":"verbatim clinical concept","normalized_concept":"plain-language normalized concept","status":"active|historical|negated|uncertain|symptom|intervention|medication|other","attributes":{"anatomical_site":"...","stage":"...","laterality":"...","severity":"...","date":"..."},"evidence":[{"page_or_line":"Page 1, line 4","exact_text":"verbatim supporting text"}],"coding_questions":["..."]}]}
Rules: preserve exact source wording; distinguish active from history, negation and uncertainty; do not treat symptoms as confirmed diagnoses; do not infer stage, laterality, acuity or causal relationships; cite every finding to exact text and page/line where possible; if unclear, state a question instead of guessing. Limit output to 150 findings.
DOCUMENT:
${noteText.slice(0, MAX_INPUT_CHARS)}`;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
        }),
        signal: AbortSignal.timeout(45_000),
      },
    );
    if (!response.ok) {
      return {
        provider: 'gemini', model: MODEL, status: 'unavailable', findings: [],
        limitations: [`Cloud AI request failed with HTTP ${response.status}; local analysis was retained.`],
      };
    }
    const payload = await response.json() as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const raw = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
    const parsed = JSON.parse(raw) as { findings?: unknown };
    if (!Array.isArray(parsed.findings)) throw new Error('AI response did not contain a findings array.');
    const findings = parsed.findings.slice(0, 150).filter((item): item is AiClinicalFinding => {
      if (!item || typeof item !== 'object') return false;
      const finding = item as Record<string, unknown>;
      return typeof finding.concept === 'string' &&
        typeof finding.normalized_concept === 'string' &&
        ['active', 'historical', 'negated', 'uncertain', 'symptom', 'intervention', 'medication', 'other'].includes(String(finding.status)) &&
        Array.isArray(finding.evidence);
    });
    return {
      provider: 'gemini', model: MODEL, status: 'completed', findings,
      limitations: [
        'AI findings are suggestions and require human review.',
        'AI output does not assign codes or override the official local coding reference and validation rules.',
        'Only synthetic or appropriately de-identified data should be sent to a cloud model unless an approved privacy and compliance arrangement is in place.',
      ],
    };
  } catch (error) {
    return {
      provider: 'gemini', model: MODEL, status: 'invalid_response', findings: [],
      limitations: [error instanceof Error ? error.message : 'Cloud AI analysis failed; local analysis was retained.'],
    };
  }
}
