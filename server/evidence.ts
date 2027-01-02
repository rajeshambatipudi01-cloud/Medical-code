export type EvidenceStatus = 'verified' | 'partial' | 'missing_evidence';

export interface EvidenceSegment {
  text: string;
  lineNumber: number | null;
  verified: boolean;
}

export interface EvidenceTraceResult {
  status: EvidenceStatus;
  verified: boolean;
  segments: EvidenceSegment[];
  issues: string[];
}

function normalizeForMatch(raw: string): string {
  return raw
    .replace(/\[Page\s+\d+[^\]]*\]/gi, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function buildNormalizedLines(noteText: string): Array<{ lineNumber: number; normalized: string }> {
  return noteText.split(/\r?\n/).map((raw, idx) => ({
    lineNumber: idx + 1,
    normalized: normalizeForMatch(raw),
  }));
}

function locateQuoteLine(
  normalizedFull: string,
  normalizedLines: Array<{ lineNumber: number; normalized: string }>,
  segment: string,
): { found: boolean; lineNumber: number | null } {
  const needle = normalizeForMatch(segment);
  if (!needle) return { found: false, lineNumber: null };

  // Prefer exact single-line match for clean line-level traceability
  const exactLine = normalizedLines.find((l) => l.normalized && l.normalized.includes(needle));
  if (exactLine) {
    return { found: true, lineNumber: exactLine.lineNumber };
  }

  // Fallback for PDF split-line quotes (e.g., "Chronic kidney disease stage 3 b")
  if (normalizedFull.includes(needle)) {
    const prefix = needle.slice(0, Math.min(24, needle.length));
    const approxLine = normalizedLines.find((l) => l.normalized && l.normalized.includes(prefix));
    return { found: true, lineNumber: approxLine?.lineNumber ?? null };
  }

  return { found: false, lineNumber: null };
}

/**
 * Deterministically verifies that a coded diagnosis's verbatim quote(s) exist
 * inside the source clinical note. Combination rules joined by " · " require
 * EVERY constituent evidence segment to be present in the note.
 */
export function verifyDiagnosisEvidence(
  noteText: string,
  verbatimQuote: string,
): EvidenceTraceResult {
  const rawSegments = (verbatimQuote ?? '')
    .split(' · ')
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawSegments.length === 0) {
    return {
      status: 'missing_evidence',
      verified: false,
      segments: [],
      issues: ['No verbatim source quote attached to this code.'],
    };
  }

  const normalizedLines = buildNormalizedLines(noteText);
  const normalizedFull = normalizedLines.map((l) => l.normalized).filter(Boolean).join(' ');

  const segments: EvidenceSegment[] = rawSegments.map((text) => {
    const hit = locateQuoteLine(normalizedFull, normalizedLines, text);
    return { text, lineNumber: hit.lineNumber, verified: hit.found };
  });

  const verifiedCount = segments.filter((s) => s.verified).length;
  if (verifiedCount === segments.length) {
    return {
      status: 'verified',
      verified: true,
      segments,
      issues: [],
    };
  }
  if (verifiedCount > 0) {
    const missing = segments.filter((s) => !s.verified).map((s) => `"${s.text.slice(0, 48)}"`);
    return {
      status: 'partial',
      verified: false,
      segments,
      issues: [`Missing supporting quote segment(s) in note: ${missing.join(', ')}.`],
    };
  }
  return {
    status: 'missing_evidence',
    verified: false,
    segments,
    issues: ['Cited evidence quote was not found verbatim in the source clinical note.'],
  };
}

/**
 * Deterministically verifies an AI-cited quote against the clinical note text.
 * Rejects empty or hallucinated quotes so Gemini can never pass a code without
 * traceable source evidence.
 */
export function verifyQuoteInNote(noteText: string, quote: string): boolean {
  const needle = normalizeForMatch(quote ?? '');
  if (!needle || needle.length < 3) return false;
  const normalizedFull = buildNormalizedLines(noteText)
    .map((l) => l.normalized)
    .filter(Boolean)
    .join(' ');
  return normalizedFull.includes(needle);
}
