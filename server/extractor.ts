export type AssertionStatus = 'active' | 'negated' | 'historical' | 'uncertain' | 'family_history';

export interface ExtractedEvidence {
  id: string;
  category: 'condition' | 'medication' | 'device' | 'symptom' | 'oasis_cue';
  text: string;
  normalized: string;
  status: AssertionStatus;
  laterality: 'left' | 'right' | 'bilateral' | null;
  acuity: 'acute' | 'chronic' | 'acute_on_chronic' | null;
  sourceLocation: string;
  verbatimQuote: string;
  lineIndex: number;
  reason?: string;
}

const NEGATION_BEFORE_RE =
  /(?:^|[\s;,(:])(?:no|not|denies|denied|negative\s+for|without|free\s+(?:of|from)|absent|resolved|rules?\s+out|ruled\s+out|no\s+evidence\s+of|no\s+signs?\s+of|no\s+history\s+of|no\s+personal\s+history\s+of|no\s+known|not\s+consistent\s+with|unlikely\s+to\s+(?:be|have)|does\s+not\s+have|doesn['’]t\s+have)\s+(?:any\s+|further\s+|active\s+|acute\s+|new\s+|significant\s+|current\s+|personal\s+|prior\s+)?$/i;

const LEADING_NEGATION_CLAUSE_RE =
  /^\s*(?:no|denies|denied|negative\s+for|without|free\s+(?:of|from)|no\s+evidence\s+of|no\s+signs?\s+of|no\s+history\s+of)\b/i;

const UNCERTAIN_BEFORE_RE =
  /(?:^|[\s;,(:])(?:possible|probable|suspected|likely|questionable|rule\s*out|r\/o|cannot\s+rule\s+out|can['’]t\s+rule\s+out|evaluate\s+for|eval\s+for|screen(?:ing)?\s+for|concerning\s+for|concern\s+for|concerned\s+for|differential\s+(?:includes?|dx)?|risk\s+(?:of|for)|at\s+risk\s+(?:of|for)|prevent(?:ion\s+of)?|precautions?\s+for|vs\.?|versus|may\s+represent)\s+(?:a\s+|an\s+|the\s+|any\s+|possible\s+)?$/i;

const HISTORICAL_BEFORE_RE =
  /(?:^|[\s;,(:])(?:history\s+of|h\/o|hx\s*(?:of|:)|pmh\s*(?:of|:)|past\s+(?:medical\s+)?history\s*(?:of|:)|former|previous|prior|resolved|status\s+post|s\/p|healed|inactive)\s+(?:a\s+|an\s+|the\s+|prior\s+|previous\s+)?$/i;

const FAMILY_BEFORE_RE =
  /(?:^|[\s;,(:])(?:family\s+(?:history|hx)\s*(?:of|:)|fhx?\s*(?:of|:)|mother\s+(?:with|had)|father\s+(?:with|had)|sister\s+(?:with|had)|brother\s+(?:with|had)|parent\s+(?:with|had)|maternal\s+|paternal\s+)/i;

const TRAILING_NEGATION_RE =
  /^\s*(?:[,;:]?\s*(?:is|are|was|were|has\s+been)?\s*(?:ruled\s+out|excluded|unlikely|absent|negative|neg\b|not\s+present|not\s+confirmed|resolved|healed|closed|inactive|intact\s+skin|precautions?|prevention|screen(?:ing)?|workup|prophylaxis|monitoring|protocol|bundle))\b/i;

const TRAILING_UNCERTAIN_RE =
  /^\s*(?:\?|[,;]?\s*(?:unlikely|suspected|possible|probable|questionable|pending\s+confirmation|not\s+confirmed|vs\.?|versus))\b/i;

const MEDICATION_STOPPED_BEFORE_RE =
  /\b(?:discontinued|d\/c['’]?d?|dc['’]?d?|stopped|stop|held|hold|paused|weaned\s+off|tapered\s+off|off|completed|former|prior|previous|allergic\s+to|allergy\s+to|intolerant\s+to|intolerance\s+to|reaction\s+to|adverse\s+reaction\s+to|refused|non[- ]?adherent|short[- ]term|one[- ]time|single\s+dose)\s+(?:the\s+|a\s+|an\s+|to\s+|on\s+)?$/i;

const MEDICATION_STOPPED_AFTER_RE =
  /^\s*(?:\([^)]{0,24}\)\s*)?(?:[,;:\-—]?\s*(?:discontinued|d\/c['’]?d?|dc['’]?d?|stopped|held|on\s+hold|paused|weaned\s+off|tapered\s+off|completed|ended|finished|allergy|intolerance|bleeding|reaction|prn\s+only|short[- ]term|for\s+\d+\s+days?))\b/i;

const MEDICATION_RULES: Array<{ pattern: RegExp; label: string; zCode: string }> = [
  { pattern: /\b(?:insulin|lantus|humalog|novolog|glargine|lispro|aspart|basaglar|tresiba)\b/i, label: 'Long-term insulin therapy', zCode: 'Z79.4' },
  { pattern: /\b(?:metformin|glipizide|glimepiride|glyburide|empagliflozin|jardiance|dapagliflozin|farxiga|sitagliptin|januvia|semaglutide|ozempic|liraglutide)\b/i, label: 'Long-term oral hypoglycemic / non-insulin antidiabetic', zCode: 'Z79.84' },
  { pattern: /\b(?:warfarin|coumadin|apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban|enoxaparin|lovenox)\b/i, label: 'Long-term anticoagulant therapy', zCode: 'Z79.01' },
  { pattern: /\b(?:clopidogrel|plavix|ticagrelor|brilinta|prasugrel)\b/i, label: 'Long-term antiplatelet therapy', zCode: 'Z79.02' },
  { pattern: /\b(?:aspirin\s+(?:81|daily|qd|low[- ]dose)|asa\s+81|daily\s+aspirin)\b/i, label: 'Long-term aspirin therapy', zCode: 'Z79.82' },
  { pattern: /\b(?:morphine|oxycodone|hydromorphone|fentanyl|methadone|hydrocodone|tramadol|chronic\s+opioid)\b/i, label: 'Long-term opiate analgesic therapy', zCode: 'Z79.891' },
  { pattern: /\b(?:home\s+oxygen|supplemental\s+oxygen|continuous\s+o2|on\s+\d+\s*l(?:\/min|\s*nc|\s*nasal\s*cannula))\b/i, label: 'Dependence on supplemental oxygen', zCode: 'Z99.81' },
];

const OASIS_CUES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:homebound|taxing\s+effort|leaving\s+home\s+requires|confined\s+to\s+home)\b/i, label: 'Homebound status documented' },
  { pattern: /\b(?:skilled\s+nursing|wound\s+care|medication\s+teaching|disease\s+management|physical\s+therapy|occupational\s+therapy|speech\s+therapy)\b/i, label: 'Skilled service need documented' },
  { pattern: /\b(?:plan\s+of\s+care|poc|goals?\s*:|frequency\s*:|start\s+of\s+care|soc)\b/i, label: 'Plan of care / episode framing present' },
  { pattern: /\b(?:fall\s+risk|gait\s+instability|walker|cane|wheelchair|adl|bathing|dressing|transfer)\b/i, label: 'Functional / mobility evidence present' },
  { pattern: /\b(?:face[- ]to[- ]face|f2f|physician\s+certified|primary\s+focus\s+of\s+care)\b/i, label: 'Certification / F2F indicator present' },
];

/**
 * Checks whether the clause surrounding `matchStart..matchEnd` indicates
 * negation, uncertainty, historical/resolved status, or family history.
 * Stops at sentence boundaries and trailing negation clauses so
 * ", without tunneling or signs of infection" never wipes out an earlier
 * confirmed diagnosis, while comma-lists like "No fever, pneumonia, or sepsis"
 * are properly rejected.
 */
export function isPrecededByStatus(
  line: string,
  matchStart: number,
  matchEnd?: number,
): { status: AssertionStatus; reason?: string } {
  const before = line.slice(Math.max(0, matchStart - 95), matchStart);
  // Sentence-level split (keeps comma-lists inside the same sentence!)
  const sentenceParts = before.split(/[.;!?]\s+/);
  const currentSentence = sentenceParts[sentenceParts.length - 1] ?? '';

  // Also check the immediate sub-clause after a trailing negation comma
  const segments = before.split(/[.;!?]\s+|,\s*(?=(?:no|without|denies|negative\s+for|free\s+of|not)\b)/i);
  const localBefore = segments[segments.length - 1] ?? '';

  if (FAMILY_BEFORE_RE.test(localBefore) || /^\s*(?:family\s+(?:history|hx)|fhx?)\s*[:\-]/i.test(currentSentence)) {
    return { status: 'family_history', reason: 'Preceded by family history cue' };
  }
  if (NEGATION_BEFORE_RE.test(localBefore)) {
    return { status: 'negated', reason: 'Preceded by negation cue in same clause' };
  }
  // Propagate leading negation across comma-separated lists like "No fever, pneumonia, or sepsis"
  if (
    LEADING_NEGATION_CLAUSE_RE.test(currentSentence) &&
    !/\b(?:but|however|except|although|with\s+active)\b/i.test(currentSentence)
  ) {
    return { status: 'negated', reason: 'Inside negated list clause' };
  }
  if (UNCERTAIN_BEFORE_RE.test(localBefore) || /^\s*(?:rule\s*out|r\/o|differential(?:\s+diagnosis)?|screen(?:ing)?\s+for)\s*[:\-]/i.test(currentSentence)) {
    return { status: 'uncertain', reason: 'Uncertain / rule-out / screening language (not codable in home health)' };
  }
  if (HISTORICAL_BEFORE_RE.test(localBefore)) {
    return { status: 'historical', reason: 'Historical / resolved condition cue' };
  }

  // Check immediately following status qualifiers when matchEnd is provided
  if (typeof matchEnd === 'number' && matchEnd >= matchStart) {
    const after = line.slice(matchEnd, Math.min(line.length, matchEnd + 42));
    if (TRAILING_NEGATION_RE.test(after)) {
      return { status: 'negated', reason: 'Followed by negation / non-diagnostic qualifier (e.g., ruled out, negative, precautions)' };
    }
    if (TRAILING_UNCERTAIN_RE.test(after)) {
      return { status: 'uncertain', reason: 'Followed by uncertain qualifier' };
    }
  }

  return { status: 'active' };
}

export function detectLaterality(text: string): 'left' | 'right' | 'bilateral' | null {
  if (/\bbilateral(?:ly)?\b/i.test(text)) return 'bilateral';
  if (/\bleft\b/i.test(text)) return 'left';
  if (/\bright\b/i.test(text)) return 'right';
  return null;
}

export function detectAcuity(text: string): 'acute' | 'chronic' | 'acute_on_chronic' | null {
  if (/\bacute\s*(?:on|and)\s*chronic\b/i.test(text)) return 'acute_on_chronic';
  if (/\bchronic\b/i.test(text)) return 'chronic';
  if (/\bacute\b/i.test(text)) return 'acute';
  return null;
}

export interface ParsedLine {
  index: number;
  raw: string;
  clean: string;
  sourceLocation: string;
}

export function parseDocumentLines(noteText: string): ParsedLine[] {
  const rawLines = noteText.split(/\r?\n/);
  const result: ParsedLine[] = [];
  let currentPage: number | null = null;

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const pageMatch = raw.match(/\[Page\s+(\d+)[^\]]*\]/i);
    if (pageMatch) {
      currentPage = Number(pageMatch[1]);
    }
    const clean = raw.replace(/\[Page\s+\d+[^\]]*\]/gi, '').trim();
    if (!clean) continue;
    const sourceLocation = currentPage ? `Page ${currentPage}, Line ${i + 1}` : `Line ${i + 1}`;
    result.push({ index: i, raw, clean, sourceLocation });
  }
  return result;
}

/**
 * Classifies lines belonging to non-active sections (Family History, Differential / Rule-Out,
 * Allergies) so neither diagnosis rules nor medication/therapy Z-codes emit false positives.
 */
export function buildNonActiveSectionMap(
  lines: ParsedLine[],
): Map<number, { status: AssertionStatus; reason: string }> {
  const nonActiveSectionByLine = new Map<number, { status: AssertionStatus; reason: string }>();
  let activeSection: { status: AssertionStatus; reason: string } | null = null;
  for (const line of lines) {
    const t = line.clean.trim();
    if (/^(?:family\s+(?:medical\s+)?history|fhx)\s*:?\s*$/i.test(t)) {
      activeSection = { status: 'family_history', reason: 'Inside Family History section' };
      nonActiveSectionByLine.set(line.index, activeSection);
      continue;
    }
    if (/^(?:differential(?:\s+diagnosis)?|rule\s*out(?:\s+diagnoses)?)\s*:?\s*$/i.test(t)) {
      activeSection = { status: 'uncertain', reason: 'Inside Differential / Rule-Out section' };
      nonActiveSectionByLine.set(line.index, activeSection);
      continue;
    }
    if (/^(?:allergies|medication\s+allergies|drug\s+allergies|adverse\s+reactions?)\s*:?\s*$/i.test(t)) {
      activeSection = { status: 'negated', reason: 'Inside Allergies section' };
      nonActiveSectionByLine.set(line.index, activeSection);
      continue;
    }
    if (/^(?:assessment|diagnoses|diagnosis|problem\s+list|active\s+problems|plan(?:\s+of\s+care)?|assessment\s*(?:and|&|\/)\s*plan|history\s+of\s+present\s+illness|hpi|medications?|current\s+medications?|physical\s+exam|review\s+of\s+systems|ros|wound\s+care|objective|subjective|vital\s+signs|vitals|labs?|start\s+of\s+care|skilled\s+nursing|pmh|past\s+medical\s+history)\s*:?\s*$/i.test(t)) {
      activeSection = null;
      continue;
    }
    if (activeSection) {
      nonActiveSectionByLine.set(line.index, activeSection);
    }
  }
  return nonActiveSectionByLine;
}

export function extractMedicationAndOasisEvidence(noteText: string): {
  medications: Array<ExtractedEvidence & { zCode: string }>;
  oasisCues: ExtractedEvidence[];
  oasisReadinessScore: number;
} {
  const lines = parseDocumentLines(noteText);
  const medications: Array<ExtractedEvidence & { zCode: string }> = [];
  const seenZ = new Set<string>();
  const oasisCues: ExtractedEvidence[] = [];
  const seenCue = new Set<string>();

  const nonActiveSectionByLine = buildNonActiveSectionMap(lines);

  for (const line of lines) {
    const sectionGuard = nonActiveSectionByLine.get(line.index);
    for (const rule of MEDICATION_RULES) {
      if (sectionGuard) continue;
      const m = rule.pattern.exec(line.clean);
      if (!m) continue;
      const matchEnd = m.index + m[0].length;
      const { status, reason } = isPrecededByStatus(line.clean, m.index, matchEnd);
      if (status !== 'active') continue;
      const beforeMed = line.clean.slice(Math.max(0, m.index - 40), m.index);
      const afterMed = line.clean.slice(matchEnd, Math.min(line.clean.length, matchEnd + 42));
      if (MEDICATION_STOPPED_BEFORE_RE.test(beforeMed) || MEDICATION_STOPPED_AFTER_RE.test(afterMed)) {
        continue;
      }
      // Guard oxygen Z99.81 against PRN / room-air / weaning statements
      if (rule.zCode === 'Z99.81' && /\b(?:room\s+air|prn\s+only|wean(?:ing|ed)?|trial\s+off|no\s+longer\s+needs?)\b/i.test(`${beforeMed} ${afterMed}`)) {
        continue;
      }
      // Guard long-term opiate Z79.891 against short-term post-op / PRN-only acute pain meds
      if (rule.zCode === 'Z79.891' && /\b(?:prn|as\s+needed|post[- ]?op|acute|short[- ]term|rescue|breakthrough\s+only)\b/i.test(line.clean)) {
        continue;
      }
      if (seenZ.has(rule.zCode)) continue;
      seenZ.add(rule.zCode);
      medications.push({
        id: `med-${rule.zCode}`,
        category: rule.zCode === 'Z99.81' ? 'device' : 'medication',
        text: rule.label,
        normalized: rule.label.toLowerCase(),
        status: 'active',
        laterality: null,
        acuity: null,
        sourceLocation: line.sourceLocation,
        verbatimQuote: line.clean,
        lineIndex: line.index,
        zCode: rule.zCode,
        reason,
      });
    }

    for (const cue of OASIS_CUES) {
      if (seenCue.has(cue.label)) continue;
      if (cue.pattern.test(line.clean)) {
        seenCue.add(cue.label);
        oasisCues.push({
          id: `oasis-${seenCue.size}`,
          category: 'oasis_cue',
          text: cue.label,
          normalized: cue.label.toLowerCase(),
          status: 'active',
          laterality: null,
          acuity: null,
          sourceLocation: line.sourceLocation,
          verbatimQuote: line.clean,
          lineIndex: line.index,
        });
      }
    }
  }

  return {
    medications,
    oasisCues,
    oasisReadinessScore: Math.min(100, Math.round((oasisCues.length / OASIS_CUES.length) * 100)),
  };
}
