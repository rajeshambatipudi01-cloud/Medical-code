import type { Icd10CmIndex } from './icdIndex.ts';

export interface SupportedClinicalCode {
  code: string;
  evidenceText: string;
  sourceSnippet: string;
  sourceLocation: string;
}

/**
 * Narrow, explicit phrase-to-code rules for high-risk home-health concepts.
 * Every target is looked up in the pinned local FY2027 index before use.
 * Ambiguous wording is deliberately not inferred.
 */
export function resolveSupportedClinicalCodes(
  index: Icd10CmIndex,
  noteText: string,
): SupportedClinicalCode[] {
  const results: SupportedClinicalCode[] = [];
  const lines = noteText.split(/\r?\n/);
  const add = (code: string, phrase: string, line: string, lineNo: number) => {
    const detail = index.getByCode(code);
    if (!detail || !detail.record.billable) return;
    if (results.some((item) => item.code === code)) return;
    results.push({
      code: detail.record.code,
      evidenceText: phrase,
      sourceSnippet: line.trim().slice(0, 320),
      sourceLocation: (line.match(/^\[(Page \d+)/)?.[1] ?? `Line ${lineNo + 1}`),
    });
  };

  lines.forEach((line, lineNo) => {
    const clean = line.replace(/^\[Page \d+(?: · OCR)?\]\s*/i, '').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    const hasNegation = /\b(?:no|denies|without|negative for|ruled out|not present|no history of)\b/i.test(lower);
    const hasUncertainty = /\b(?:possible|probable|suspected|questionable|rule out|r\/o|likely|differential)\b/i.test(lower);
    const hasHistorical = /\b(?:history of|past medical history|previously|prior|resolved|remote history)\b/i.test(lower);
    if (hasNegation || hasUncertainty || hasHistorical) return;

    if (/\btype 2 diabetes mellitus with hyperglycemia\b/i.test(clean)) {
      add('E11.65', 'type 2 diabetes mellitus with hyperglycemia', clean, lineNo);
    }
    if (/\bchronic systolic(?: \(congestive\))? heart failure\b/i.test(clean)) {
      add('I50.22', 'chronic systolic heart failure', clean, lineNo);
    }
    // PDF text extraction can split a clinical phrase across visual lines.
    // Normalize whitespace across the full note so "stage 3b" is not reduced to stage 3.
    const normalizedNote = noteText.replace(/\s+/g, ' ');
    const ckd = normalizedNote.match(/\bchronic kidney disease\s+stage\s+3\s*([ab])?\b/i);
    if (ckd) {
      const phrase = ckd[0];
      const matchIndex = ckd.index ?? normalizedNote.indexOf(phrase);
      const contextStart = Math.max(0, matchIndex - 120);
      const context = normalizedNote.slice(contextStart, matchIndex + phrase.length);
      const contextIsUnsafe = /\b(?:no|denies|without|negative for|ruled out|not present|no history of|possible|probable|suspected|questionable|rule out|r\/o|likely|differential|history of|past medical history|previously|prior|resolved|remote history)\b/i.test(context);
      if (!contextIsUnsafe) {
        const stageCode = ckd[1]?.toLowerCase() === 'a' ? 'N18.31' : ckd[1]?.toLowerCase() === 'b' ? 'N18.32' : 'N18.30';
        add(stageCode, phrase, clean, lineNo);
      }
    }

    const sacralStage = clean.match(/\bpressure ulcer of the sacral region\s*,?\s*stage\s*(1|2|3|4|unstageable|deep tissue pressure damage)\b/i)
      ?? clean.match(/\bpressure ulcer of sacral region\s*,?\s*stage\s*(1|2|3|4|unstageable|deep tissue pressure damage)\b/i);
    if (sacralStage) {
      const stage = sacralStage[1].toLowerCase();
      const code = stage === '1' ? 'L89.151' : stage === '2' ? 'L89.152' : stage === '3' ? 'L89.153' : stage === '4' ? 'L89.154' : stage === 'unstageable' ? 'L89.150' : 'L89.156';
      add(code, sacralStage[0], clean, lineNo);
    }
  });
  return results;
}
