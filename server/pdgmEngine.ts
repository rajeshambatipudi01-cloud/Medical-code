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

export interface PdgmAnalysis {
  primaryCode: string | null;
  clinicalGroup: string;
  comorbidityTier: 'None' | 'Low' | 'High';
  sequencingRationale: string;
  questionableEncounterWarning: boolean;
  comorbidityInteractions: string[];
}

const SECONDARY_ONLY_Z_RE = /^Z(?:79|86|87|91|96|99)/;
const UNSPECIFIED_PRIMARY_WARN_CODES = new Set([
  'E11.9',
  'E10.9',
  'I50.9',
  'J44.9',
  'J18.9',
  'I48.91',
  'D64.9',
  'J45.909',
  'N40.0',
  'F32.A',
  'M17.9',
]);

export function classifyPdgmGroup(code: string): string {
  if (/^L89|^L97|^L03/.test(code)) return 'Wounds';
  if (/^I1[123]|^I50|^I48|^I25|^I10/.test(code)) return 'MMTA — Cardiac & Circulatory';
  if (/^J4[0-5]|^J18|^J96/.test(code)) return 'MMTA — Respiratory';
  if (/^E1[01]|^E0[0-7]|^E78/.test(code)) return 'MMTA — Endocrine';
  if (/^A41|^N39/.test(code)) return 'MMTA — Infectious Disease';
  if (/^N1[78]/.test(code)) return 'MMTA — Other (Renal)';
  if (/^Z47|^M1[5-9]/.test(code)) return 'Musculoskeletal Rehabilitation';
  if (/^F3[23]/.test(code)) return 'Behavioral Health';
  if (/^K21/.test(code)) return 'MMTA — GI / GU';
  if (/^Z/.test(code)) return 'Status / History (Secondary Only)';
  return 'MMTA — Other';
}

function getSequencingPriority(code: string, noteLower: string): number {
  if (SECONDARY_ONLY_Z_RE.test(code)) return 5;
  if (code === 'D63.1') return 45; // Manifestation code — CodeFirst underlying N18.x
  if (code.startsWith('I13')) return 95;
  if (code.startsWith('I11')) return 92;
  if (code.startsWith('I12')) return 88;
  if (code === 'J44.1' || code === 'J96.01' || code === 'J18.9') return 94;
  if (code.startsWith('L89') && /wound\s+care|dressing|ulcer\s+care/.test(noteLower)) return 96;
  if (code.startsWith('L89')) return 86;
  if (code === 'Z47.1' && /knee|hip|tka|tha|physical\s+therapy/.test(noteLower)) return 93;
  if (code === 'E11.65' || code === 'E11.649' || code === 'E11.621' || code === 'E10.65' || code === 'E10.621') return 91;
  if (code === 'E11.42' || code === 'E11.43' || code === 'E11.22' || code === 'E10.42' || code === 'E10.43' || code === 'E10.22') return 84;
  if (code.startsWith('I50.2') || code.startsWith('I50.3') || code.startsWith('I50.4')) return 89;
  if (code.startsWith('N18.4') || code.startsWith('N18.5') || code.startsWith('N18.6')) return 83;
  if (code.startsWith('N18.3')) return 78;
  if (code === 'I10') return 72;
  if (code === 'E11.9' || code === 'E10.9') return 70;
  if (code.startsWith('R')) return 30;
  return 60;
}

export function sequenceAndBuildPdgm(
  diagnoses: CodedDiagnosis[],
  noteText: string,
): { sequenced: CodedDiagnosis[]; pdgm: PdgmAnalysis } {
  const noteLower = noteText.toLowerCase();
  const primaryEligible = diagnoses.filter((d) => !SECONDARY_ONLY_Z_RE.test(d.code));
  const secondaryOnly = diagnoses.filter((d) => SECONDARY_ONLY_Z_RE.test(d.code));

  primaryEligible.sort(
    (a, b) =>
      getSequencingPriority(b.code, noteLower) - getSequencingPriority(a.code, noteLower) ||
      b.confidence - a.confidence ||
      a.code.localeCompare(b.code),
  );
  secondaryOnly.sort((a, b) => a.code.localeCompare(b.code));

  const ordered = [...primaryEligible, ...secondaryOnly].map((d, idx) => ({
    ...d,
    role: (idx === 0 && !SECONDARY_ONLY_Z_RE.test(d.code) ? 'M1021 Primary' : 'M1023 Secondary') as CodedDiagnosis['role'],
  }));

  const primary = primaryEligible.length > 0 ? ordered[0] : null;
  const secondaryCodes = primary ? ordered.slice(1).map((d) => d.code) : ordered.map((d) => d.code);

  const interactions: string[] = [];
  const has = (prefix: string) => ordered.some((d) => d.code.startsWith(prefix));
  if ((has('E11.') || has('E10.')) && has('L89.')) {
    interactions.push('Diabetes + Pressure Ulcer (Endocrine / Skin high comorbidity interaction)');
  }
  if (has('I50.') && has('N18.')) {
    interactions.push('Heart Failure + Chronic Kidney Disease (Cardio-renal comorbidity pair)');
  }
  if (has('J44.') && has('I50.')) {
    interactions.push('COPD + Heart Failure (Cardio-pulmonary comorbidity pair)');
  }
  if ((has('E11.22') || has('E10.22')) && has('N18.')) {
    interactions.push('Diabetic CKD combination verified alongside N18.x stage code');
  }
  if (has('Z79.4') || has('Z79.01')) {
    interactions.push('High-risk medication monitoring documented (insulin / anticoagulant Z-code)');
  }

  const comorbidityTier: PdgmAnalysis['comorbidityTier'] =
    interactions.length >= 2 ? 'High' : interactions.length === 1 || secondaryCodes.length >= 3 ? 'Low' : 'None';

  const questionableEncounterWarning = Boolean(
    (!primary && secondaryOnly.length > 0) ||
      (primary && (primary.code.startsWith('R') || UNSPECIFIED_PRIMARY_WARN_CODES.has(primary.code))),
  );

  return {
    sequenced: ordered,
    pdgm: {
      primaryCode: primary?.code ?? null,
      clinicalGroup: primary ? classifyPdgmGroup(primary.code) : secondaryOnly.length > 0 ? 'No primary-eligible diagnosis (secondary Z-codes only)' : 'No primary diagnosis assigned',
      comorbidityTier,
      sequencingRationale: primary
        ? `${primary.code} sequenced first (${classifyPdgmGroup(primary.code)}) based on home-health skilled focus, ICD-10-CM combination priority, and active clinical evidence.`
        : secondaryOnly.length > 0
          ? 'Only secondary-only Z-codes (history/medication/implant/device) were found — a primary M1021 diagnosis is required.'
          : 'No verified billable diagnosis met active-evidence requirements.',
      questionableEncounterWarning,
      comorbidityInteractions: interactions,
    },
  };
}
