export type EvidenceCategory =
  | 'condition_candidate'
  | 'intervention_candidate'
  | 'symptom_candidate'
  | 'medication_candidate'
  | 'vital_sign_candidate'
  | 'date_candidate';

export interface ExtractedEvidence {
  id: string;
  category: EvidenceCategory;
  candidate_text: string;
  source_location: string;
  source_snippet: string;
  review_status: 'needs_review';
  context_flags: string[];
  extractor: 'legacy_8_term' | 'expanded_homecare';
}

const MAX_CANDIDATES = 200;
const MAX_SNIPPET_CHARS = 320;

// Exact 8 terms from rajeshambatipudi01-cloud/homecare-coding-v2 clinical_evidence.py
const LEGACY_CONDITION_TERMS = [
  'diabetes',
  'hypertension',
  'heart failure',
  'chronic obstructive pulmonary disease',
  'copd',
  'wound',
  'fracture',
  'stroke',
];

// Expanded homecare clinical lexicon (specific phrases ordered before generic)
const EXPANDED_CONDITION_TERMS = [
  'type 2 diabetes mellitus with hyperglycemia',
  'type 2 diabetes mellitus with diabetic neuropathy',
  'type 2 diabetes mellitus without complications',
  'type 2 diabetes mellitus',
  'type 1 diabetes mellitus',
  'diabetes mellitus',
  'diabetes',
  'essential primary hypertension',
  'essential hypertension',
  'hypertensive heart disease',
  'hypertension',
  'acute on chronic systolic heart failure',
  'chronic systolic heart failure',
  'chronic diastolic heart failure',
  'congestive heart failure',
  'heart failure',
  'chronic obstructive pulmonary disease with acute exacerbation',
  'chronic obstructive pulmonary disease',
  'copd with acute exacerbation',
  'copd',
  'chronic kidney disease stage 3a',
  'chronic kidney disease stage 3b',
  'chronic kidney disease stage 3',
  'chronic kidney disease stage 4',
  'chronic kidney disease stage 5',
  'chronic kidney disease',
  'pressure ulcer of sacral region',
  'pressure ulcer of heel',
  'pressure ulcer',
  'diabetic foot ulcer',
  'venous leg ulcer',
  'surgical wound',
  'wound',
  'urinary tract infection',
  'community acquired pneumonia',
  'pneumonia',
  'atrial fibrillation',
  'deep vein thrombosis',
  'cerebral infarction',
  'stroke',
  'parkinson disease',
  'alzheimer disease',
  'dementia',
  'cellulitis',
  'sepsis',
  'anemia',
  'hypothyroidism',
  'osteoarthritis',
  'osteomyelitis',
  'asthma',
  'fracture of neck of femur',
  'hip fracture',
  'fracture',
  'peripheral vascular disease',
  'coronary artery disease',
  'gastroesophageal reflux',
  'depression',
  'anxiety disorder',
  'dysphagia',
  'malnutrition',
];

const INTERVENTION_TERMS = [
  'physical therapy',
  'occupational therapy',
  'speech therapy',
  'wound care',
  'dressing change',
  'skilled nursing',
  'medication management',
  'infusion',
  'catheter care',
  'oxygen therapy',
];

const SYMPTOM_TERMS = [
  'shortness of breath',
  'dyspnea',
  'cough',
  'fatigue',
  'fever',
  'pain',
  'weakness',
  'dizziness',
  'edema',
  'confusion',
  'nausea',
];

const NEGATION_CUES = [
  /\bno\b/,
  /\bdenies\b/,
  /\bwithout\b/,
  /\bnegative for\b/,
  /\bruled out\b/,
  /\bnot present\b/,
];

const HISTORICAL_CUES = [
  /\bhistory of\b/,
  /\bpast medical history\b/,
  /\bpreviously\b/,
  /\bprior\b/,
  /\bresolved\b/,
  /\bremote history\b/,
  /\bfamily history of\b/,
  /\bfamily hx of\b/,
];

// ICD-10-CM Section IV.H (Outpatient / Home Health): never code probable, suspected,
// questionable, rule-out, or uncertain diagnoses as confirmed conditions.
const UNCERTAIN_CUES = [
  /\bprobable\b/,
  /\bsuspected\b/,
  /\bsuspect\b/,
  /\bquestionable\b/,
  /\brule out\b/,
  /\br\/o\b/,
  /\bpossible\b/,
  /\blikely\b/,
  /\bconsistent with\b/,
  /\bconcerning for\b/,
  /\bdifferential\b/,
];

const VITAL_PATTERN =
  /\b(?:blood pressure|bp|heart rate|hr|pulse|respiratory rate|rr|temperature|temp|oxygen saturation|spo2|o2 sat|weight)\s*[:=]?\s*\d{1,3}(?:\.\d+)?(?:\s*\/\s*\d{1,3}(?:\.\d+)?)?\s*(?:°\s*[cf]|[cf]|%|bpm|mmhg|kg|lbs?)?(?![a-z0-9])/gi;

const DATE_PATTERN = /(?<!\d)(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})(?!\d)/g;

const PAGE_PATTERN = /^\[(Page \d+(?: · OCR)?|Frame \d+)\]\s*/;

const DIAGNOSIS_HEADER_PATTERN =
  /^(?:primary diagnosis|secondary diagnosis|diagnoses|diagnosis|dx|assessment|impression|active problems|problem list)\s*:\s*(.+)$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function snippet(line: string, start: number, end: number): string {
  const left = Math.max(0, start - 90);
  const right = Math.min(line.length, end + 90);
  return line.slice(left, right).slice(0, MAX_SNIPPET_CHARS);
}

function contextSegment(line: string, start: number, end: number): string {
  const leftStop = Math.max(
    line.lastIndexOf('.', start - 1),
    line.lastIndexOf('!', start - 1),
    line.lastIndexOf('?', start - 1),
  );
  const sentenceStart = leftStop + 1;
  const stops = ['.', '!', '?']
    .map((m) => line.indexOf(m, end))
    .filter((pos) => pos >= 0);
  const sentenceEnd = stops.length > 0 ? Math.min(...stops) + 1 : line.length;
  const sentence = line.slice(sentenceStart, sentenceEnd);
  const relStart = start - sentenceStart;
  const relEnd = end - sentenceStart;

  let left = 0;
  let right = sentence.length;
  const boundaryRe = /;|\bbut\b|\bhowever\b/gi;
  let match: RegExpExecArray | null;
  while ((match = boundaryRe.exec(sentence)) !== null) {
    if (match.index + match[0].length <= relStart) {
      left = match.index + match[0].length;
    } else if (match.index >= relEnd) {
      right = match.index;
      break;
    }
  }
  return sentence.slice(left, right).toLowerCase();
}

function contextFlags(line: string, start: number, end: number): string[] {
  const seg = contextSegment(line, start, end);
  const flags: string[] = [];
  if (NEGATION_CUES.some((re) => re.test(seg))) flags.push('possible_negated');
  if (HISTORICAL_CUES.some((re) => re.test(seg))) flags.push('possible_historical');
  if (UNCERTAIN_CUES.some((re) => re.test(seg))) flags.push('possible_uncertain');
  return flags;
}

export function extractEvidenceFromText(
  text: string,
  mode: 'legacy_8_term' | 'expanded_homecare' = 'expanded_homecare',
): ExtractedEvidence[] {
  const candidates: ExtractedEvidence[] = [];
  const seen = new Set<string>();
  const conditionSpansByLine = new Map<string, Array<[number, number]>>();

  const add = (
    category: EvidenceCategory,
    value: string,
    location: string,
    srcSnippet: string,
    flags: string[],
  ) => {
    const clean = value.trim();
    if (!clean) return;
    const key = `${category}|${clean.toLowerCase()}|${location}|${srcSnippet.toLowerCase()}|${flags.join(',')}`;
    if (seen.has(key) || candidates.length >= MAX_CANDIDATES) return;
    seen.add(key);
    candidates.push({
      id: `ev-${candidates.length + 1}`,
      category,
      candidate_text: clean,
      source_location: location,
      source_snippet: srcSnippet,
      review_status: 'needs_review',
      context_flags: flags,
      extractor: mode,
    });
  };

  let location = 'Line 1';
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line) continue;

    const pageMatch = PAGE_PATTERN.exec(line);
    if (pageMatch) {
      location = pageMatch[1];
      line = line.slice(pageMatch[0].length).trim();
      if (!line) continue;
    } else if (!location.startsWith('Page') && !location.startsWith('Frame')) {
      location = `Line ${i + 1}`;
    }

    const lineKey = `${i}:${location}`;
    const usedSpans: Array<[number, number]> = [];
    conditionSpansByLine.set(lineKey, usedSpans);

    const isOverlapping = (s: number, e: number) =>
      usedSpans.some(([us, ue]) => s < ue && e > us);

    // Structured section header extraction (expanded mode only)
    if (mode === 'expanded_homecare') {
      const headerMatch = DIAGNOSIS_HEADER_PATTERN.exec(line);
      if (headerMatch) {
        const body = headerMatch[1];
        const parts = body
          .split(/[;•|]+|\.\s+(?=[A-Z])/)
          .map((p) => p.trim())
          .filter(Boolean);
        for (const part of parts) {
          const cleaned = part.replace(/^\d+[.)]\s*/, '').replace(/\.$/, '').trim();
          // Skip full negated/non-diagnosis trailing sentences captured after a diagnosis line
          if (/^(?:denies|no |patient |vitals|plan|medication|negative for)\b/i.test(cleaned)) {
            continue;
          }
          if (cleaned.length >= 3 && cleaned.length <= 140) {
            const idx = line.indexOf(cleaned);
            const start = idx >= 0 ? idx : 0;
            const end = start + cleaned.length;
            add(
              'condition_candidate',
              cleaned,
              location,
              snippet(line, start, end),
              contextFlags(line, start, end),
            );
            usedSpans.push([start, end]);
          }
        }
      }
    }

    const condTerms =
      mode === 'legacy_8_term' ? LEGACY_CONDITION_TERMS : EXPANDED_CONDITION_TERMS;
    for (const term of condTerms) {
      const re = new RegExp(`\\b${escapeRegex(term)}\\b`, 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        const s = m.index;
        const e = s + m[0].length;
        if (mode === 'expanded_homecare' && isOverlapping(s, e)) continue;
        usedSpans.push([s, e]);
        add(
          'condition_candidate',
          m[0],
          location,
          snippet(line, s, e),
          contextFlags(line, s, e),
        );
      }
    }

    for (const term of INTERVENTION_TERMS) {
      const re = new RegExp(`\\b${escapeRegex(term)}\\b`, 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        add(
          'intervention_candidate',
          m[0],
          location,
          snippet(line, m.index, m.index + m[0].length),
          contextFlags(line, m.index, m.index + m[0].length),
        );
      }
    }

    for (const term of SYMPTOM_TERMS) {
      const re = new RegExp(`\\b${escapeRegex(term)}\\b`, 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        add(
          'symptom_candidate',
          m[0],
          location,
          snippet(line, m.index, m.index + m[0].length),
          contextFlags(line, m.index, m.index + m[0].length),
        );
      }
    }

    const medRe = /\b(?:medication|medicine|drug|meds)\s*:\s*([^.;,|]+)/gi;
    let medMatch: RegExpExecArray | null;
    while ((medMatch = medRe.exec(line)) !== null) {
      add(
        'medication_candidate',
        medMatch[1].trim(),
        location,
        snippet(line, medMatch.index, medMatch.index + medMatch[0].length),
        contextFlags(line, medMatch.index, medMatch.index + medMatch[0].length),
      );
    }

    VITAL_PATTERN.lastIndex = 0;
    let vitalMatch: RegExpExecArray | null;
    while ((vitalMatch = VITAL_PATTERN.exec(line)) !== null) {
      add(
        'vital_sign_candidate',
        vitalMatch[0].trim(),
        location,
        snippet(line, vitalMatch.index, vitalMatch.index + vitalMatch[0].length),
        contextFlags(line, vitalMatch.index, vitalMatch.index + vitalMatch[0].length),
      );
    }

    DATE_PATTERN.lastIndex = 0;
    let dateMatch: RegExpExecArray | null;
    while ((dateMatch = DATE_PATTERN.exec(line)) !== null) {
      add(
        'date_candidate',
        dateMatch[0],
        location,
        snippet(line, dateMatch.index, dateMatch.index + dateMatch[0].length),
        contextFlags(line, dateMatch.index, dateMatch.index + dateMatch[0].length),
      );
    }
  }

  return candidates;
}
